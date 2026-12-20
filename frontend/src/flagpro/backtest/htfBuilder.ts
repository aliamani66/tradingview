import { Candle } from '../../types/chart';
import { FLAGPRO_TF_SECONDS, FlagProTimeframe } from '../types';

/**
 * How higher-timeframe buckets are placed on the clock.
 * - `ny_close`: `4h`, `1D`, `1W` follow the forex session (day opens 17:00 America/New_York,
 *   `4h` slices count from that open, week opens Sunday 17:00 New York).
 * - `epoch`: every timeframe uses `Math.floor(ts / tfMs) * tfMs` (same as `resampleCandles`).
 * `5m`, `15m`, `1h` always use epoch buckets.
 */
export type HtfAlignment = 'ny_close' | 'epoch';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const H4_MS = 4 * HOUR_MS;

let nyFormatter: Intl.DateTimeFormat | null = null;

function getNyFormatter(): Intl.DateTimeFormat {
  if (!nyFormatter) {
    nyFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }
  return nyFormatter;
}

/** New York UTC offset in ms at `utcMs` (e.g. -5h in winter, -4h in summer). */
function nyOffsetMs(utcMs: number): number {
  const parts: Record<string, number> = {};
  for (const p of getNyFormatter().formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return wallAsUtc - Math.floor(utcMs / 1000) * 1000;
}

// UTC day index -> the 17:00 New York instant on that date (always 21:00Z or 22:00Z of the same UTC day)
const dayOpenCache = new Map<number, number>();

/**
 * 17:00 New York on the calendar date of UTC day `utcDay`. The offset is read at 21:00Z, which is
 * after the 02:00 New York daylight-saving switch and still on the same New York date.
 */
function nyDayOpenForUtcDay(utcDay: number): number {
  const hit = dayOpenCache.get(utcDay);
  if (hit !== undefined) return hit;
  const dayStart = utcDay * DAY_MS;
  const open = dayStart + 17 * HOUR_MS - nyOffsetMs(dayStart + 21 * HOUR_MS);
  dayOpenCache.set(utcDay, open);
  return open;
}

/** Start of the New York trading day (opened at 17:00 New York) that contains `tsMs`. */
function nyTradingDayStart(tsMs: number): number {
  const utcDay = Math.floor(tsMs / DAY_MS);
  const open = nyDayOpenForUtcDay(utcDay);
  return tsMs >= open ? open : nyDayOpenForUtcDay(utcDay - 1);
}

/** Start time of the `tf` bucket that contains `tsMs`. */
export function bucketStartMs(tsMs: number, tf: FlagProTimeframe, alignment: HtfAlignment): number {
  const tfMs = FLAGPRO_TF_SECONDS[tf] * 1000;
  if (alignment === 'epoch' || tfMs < H4_MS) {
    return Math.floor(tsMs / tfMs) * tfMs;
  }

  const dayStart = nyTradingDayStart(tsMs);
  if (tf === '1D') return dayStart;
  if (tf === '4h') {
    // Daylight-saving days are 23h/25h long: the last slice is shorter, never overlapping the next day
    return dayStart + Math.floor((tsMs - dayStart) / H4_MS) * H4_MS;
  }

  // 1W: walk back to the Sunday trading day (the open's UTC date equals its New York date)
  const openUtcDay = Math.floor(dayStart / DAY_MS);
  const weekday = (((openUtcDay + 4) % 7) + 7) % 7;
  return nyDayOpenForUtcDay(openUtcDay - weekday);
}

/**
 * Builds `tf` candles from sorted 1m candles. A bucket with no 1m bar produces no bar;
 * the `spread` field is not carried over.
 */
export function buildHtfFromM1(m1: Candle[], tf: FlagProTimeframe, alignment: HtfAlignment): Candle[] {
  if (tf === '1m') return m1;

  const out: Candle[] = [];
  let cur: Candle | null = null;

  for (const c of m1) {
    const bucket = bucketStartMs(c.timestamp, tf, alignment);
    if (!cur || bucket !== cur.timestamp) {
      if (cur) out.push(cur);
      cur = {
        timestamp: bucket,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume || 0,
      };
    } else {
      if (c.high > cur.high) cur.high = c.high;
      if (c.low < cur.low) cur.low = c.low;
      cur.close = c.close;
      cur.volume += c.volume || 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export interface AlignmentMismatch {
  timestampMs: number;
  field: 'missing' | 'open' | 'high' | 'low' | 'close';
  built: number;
  reference: number;
}

const PRICE_FIELDS = ['open', 'high', 'low', 'close'] as const;

/**
 * Compares built bars with reference bars (e.g. from the backend) by timestamp.
 * Every reference bar is compared; a bar counts as one mismatch when it is missing from `built`
 * (sample `built: NaN`, `reference: <reference close>`) or when its first price field differs by more than `priceTol`.
 * Volume is not compared.
 */
export function compareWithReference(
  built: Candle[],
  reference: Candle[],
  priceTol: number,
  maxSamples = 20
): { compared: number; mismatches: number; samples: AlignmentMismatch[] } {
  const byTs = new Map<number, Candle>();
  for (const c of built) byTs.set(c.timestamp, c);

  let mismatches = 0;
  const samples: AlignmentMismatch[] = [];
  const record = (m: AlignmentMismatch) => {
    mismatches++;
    if (samples.length < maxSamples) samples.push(m);
  };

  for (const ref of reference) {
    const b = byTs.get(ref.timestamp);
    if (!b) {
      record({ timestampMs: ref.timestamp, field: 'missing', built: NaN, reference: ref.close });
      continue;
    }
    for (const field of PRICE_FIELDS) {
      if (Math.abs(b[field] - ref[field]) > priceTol) {
        record({ timestampMs: ref.timestamp, field, built: b[field], reference: ref[field] });
        break;
      }
    }
  }

  return { compared: reference.length, mismatches, samples };
}
