import { Candle } from '../../types/chart';
import { FlagProTimeframe, MtfCandleMap, TF_TOP_DOWN_ORDER } from '../types';
import { bucketStartMs, buildHtfFromM1, HtfAlignment } from './htfBuilder';

const M1_MS = 60_000;

export type HtfSeedTimeframe = '5m' | '15m' | '1h' | '4h' | '1D' | '1W';
export type HtfSeedMap = Partial<Record<HtfSeedTimeframe, Candle[]>>;
const SEED_TFS: readonly HtfSeedTimeframe[] = ['1W', '1D', '4h', '1h', '15m', '5m'];

/** Maximum number of bars kept per timeframe (oldest bars are dropped first). */
export const DEFAULT_BAR_CAPS: Record<FlagProTimeframe, number> = {
  '1m': 5000,
  '5m': 5000,
  '15m': 4000,
  '1h': 3000,
  '4h': 2000,
  '1D': 1500,
  '1W': 500,
};

/**
 * Every timeframe (including `1m`) as it was visible at `tMs`.
 * The arrays are owned by the slicer: treat them as read-only, valid until the next `advanceTo`.
 */
export interface AsOfView {
  tMs: number;
  mtfCandles: MtfCandleMap;
}

interface TfSeries {
  tf: FlagProTimeframe;
  cap: number;
  bars: Candle[];
  /** The newest bar of this series (still forming while its bucket is open); mutated in place */
  last: Candle | null;
  seedFloorBucketMs: number;
  seedLastClosed: boolean;
}

function upperBoundTs(candles: Candle[], beforeTs: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid].timestamp < beforeTs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function trimToCap(bars: Candle[], cap: number): Candle[] {
  if (bars.length <= cap) return bars.map((b) => ({ ...b }));
  return bars.slice(bars.length - cap).map((b) => ({ ...b }));
}

/**
 * Builds compact `1h/4h/1D/1W` seed bars from `m1` strictly before `beforeM1Ts`,
 * optionally chaining an earlier `priorSeed` (whose trailing bucket may already be closed).
 */
export function buildSeedHtfFromM1(
  m1: Candle[],
  beforeM1Ts: number,
  alignment: HtfAlignment,
  priorSeed?: HtfSeedMap,
  priorSeedLastClosed = false,
): HtfSeedMap {
  const cutoffIdx = upperBoundTs(m1, beforeM1Ts);
  const prefix = cutoffIdx > 0 ? m1.slice(0, cutoffIdx) : [];
  const out: HtfSeedMap = {};

  for (const tf of SEED_TFS) {
    const cap = DEFAULT_BAR_CAPS[tf];
    const prior = priorSeed?.[tf] ?? [];
    const built = prefix.length > 0 ? buildHtfFromM1(prefix, tf, alignment) : [];

    if (prior.length === 0) {
      if (built.length > 0) out[tf] = trimToCap(built, cap);
      continue;
    }
    if (built.length === 0) {
      out[tf] = trimToCap(prior, cap);
      continue;
    }

    const priorLastTs = prior[prior.length - 1].timestamp;
    let merged: Candle[];
    if (priorSeedLastClosed) {
      const newer = built.filter((b) => b.timestamp > priorLastTs);
      merged = [...prior, ...newer];
    } else {
      const firstBuiltTs = built[0].timestamp;
      const older = prior.filter((b) => b.timestamp < firstBuiltTs);
      if (priorLastTs === firstBuiltTs) {
        const p = prior[prior.length - 1];
        const b = built[0];
        const combined: Candle = {
          timestamp: p.timestamp,
          open: p.open,
          high: Math.max(p.high, b.high),
          low: Math.min(p.low, b.low),
          close: b.close,
          volume: (p.volume || 0) + (b.volume || 0),
        };
        merged = [...older, combined, ...built.slice(1)];
      } else {
        merged = [...older, ...built];
      }
    }
    out[tf] = trimToCap(merged, cap);
  }

  return out;
}

/** Extracts compact `1h/4h/1D/1W` carry bars from an `AsOfView` for chunk persistence / resumption. */
export function exportHtfCarry(
  view: AsOfView,
  barCaps?: Partial<Record<HtfSeedTimeframe, number>>,
): HtfSeedMap {
  const out: HtfSeedMap = {};
  for (const tf of SEED_TFS) {
    const src = view.mtfCandles[tf];
    if (!src || src.length === 0) continue;
    const cap = barCaps?.[tf] ?? DEFAULT_BAR_CAPS[tf];
    out[tf] = trimToCap(src, cap);
  }
  return out;
}

/**
 * Prepares `htfCarry` from a prior chunk (already complete through the prior chunk end)
 * for a new chunk whose `1m` slice starts at `nextChunkM1StartMs`.
 */
export function sliceSeedHtfForM1Start(
  htfCarry: HtfSeedMap | undefined,
  nextChunkM1StartMs: number,
  alignment: HtfAlignment,
): { seedHtf?: HtfSeedMap; seedLastClosed: boolean } {
  if (!htfCarry) return { seedHtf: undefined, seedLastClosed: false };
  const out: HtfSeedMap = {};
  let any = false;
  for (const tf of SEED_TFS) {
    const src = htfCarry[tf];
    if (!src || src.length === 0) continue;
    const startBucket = bucketStartMs(nextChunkM1StartMs, tf, alignment);
    const kept = src.filter((b) => b.timestamp <= startBucket);
    if (kept.length > 0) {
      out[tf] = trimToCap(kept, DEFAULT_BAR_CAPS[tf]);
      any = true;
    }
  }
  return { seedHtf: any ? out : undefined, seedLastClosed: true };
}

/**
 * Incremental "as of T" view of all timeframes, built from sorted 1m candles without look-ahead.
 *
 * At `T` the `1m` series holds the bars with `timestamp + 60_000 <= T`. Each higher timeframe holds
 * the bars built from those visible 1m bars: complete buckets plus, when the bucket containing `T - 1`
 * is still open and has a visible 1m bar, one forming bar. This always equals
 * `buildHtfFromM1(visible1m, tf, alignment)` trimmed to the cap, because a bucket's bar only depends
 * on its own 1m bars; so bucket ends never need to be computed (they are irregular on daylight-saving
 * days with `ny_close`).
 *
 * Each `advanceTo` costs time proportional to the newly visible 1m bars: a cursor walks the 1m input,
 * the newest bar of each series is mutated in place and the arrays are reused.
 */
export class AsOfMtfSlicer {
  private readonly m1: Candle[];
  private readonly alignment: HtfAlignment;
  private readonly series: TfSeries[];
  private readonly mtfCandles: MtfCandleMap = {};
  private cursor = 0;
  private lastTMs = -Infinity;

  constructor(
    m1: Candle[],
    alignment: HtfAlignment,
    barCaps?: Partial<Record<FlagProTimeframe, number>>,
    seedHtf?: HtfSeedMap,
    seedLastClosed = false,
  ) {
    this.m1 = m1;
    this.alignment = alignment;
    this.series = TF_TOP_DOWN_ORDER.map((tf) => {
      const cap = barCaps?.[tf] ?? DEFAULT_BAR_CAPS[tf];
      const seeded =
        tf !== '1m'
          ? seedHtf?.[tf as HtfSeedTimeframe]
          : undefined;
      const bars: Candle[] =
        seeded && seeded.length > 0 ? trimToCap(seeded, cap) : [];
      const last = bars.length > 0 ? bars[bars.length - 1] : null;
      this.mtfCandles[tf] = bars;
      return {
        tf,
        cap,
        bars,
        last,
        seedFloorBucketMs: last ? last.timestamp : -Infinity,
        seedLastClosed: Boolean(last && seedLastClosed),
      };
    });
  }

  /** Moves the clock to `tMs` (must not go backwards) and returns the view at that time. */
  advanceTo(tMs: number): AsOfView {
    if (tMs < this.lastTMs) {
      throw new Error(`AsOfMtfSlicer: time went backwards (${tMs} < ${this.lastTMs})`);
    }
    this.lastTMs = tMs;

    const m1 = this.m1;
    while (this.cursor < m1.length && m1[this.cursor].timestamp + M1_MS <= tMs) {
      const c = m1[this.cursor++];
      for (const s of this.series) this.ingest(s, c);
    }
    return { tMs, mtfCandles: this.mtfCandles };
  }

  private ingest(s: TfSeries, c: Candle): void {
    if (s.tf === '1m') {
      this.push(s, c);
      return;
    }

    const bucket = bucketStartMs(c.timestamp, s.tf, this.alignment);
    if (s.seedFloorBucketMs !== -Infinity) {
      if (bucket < s.seedFloorBucketMs) return;
      if (s.seedLastClosed && bucket === s.seedFloorBucketMs) return;
    }

    const cur = s.last;
    if (cur && cur.timestamp === bucket) {
      if (c.high > cur.high) cur.high = c.high;
      if (c.low < cur.low) cur.low = c.low;
      cur.close = c.close;
      cur.volume += c.volume || 0;
      return;
    }
    this.push(s, {
      timestamp: bucket,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume || 0,
    });
  }

  private push(s: TfSeries, bar: Candle): void {
    s.last = bar;
    s.bars.push(bar);
    // Normally one bar over the cap; shift() is O(1) in V8 for arrays of this size
    while (s.bars.length > s.cap) s.bars.shift();
  }
}
