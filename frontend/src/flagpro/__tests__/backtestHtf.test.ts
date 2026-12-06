import { describe, expect, it } from 'vitest';
import {
  bucketStartMs,
  buildHtfFromM1,
  compareWithReference,
} from '../backtest/htfBuilder';
import { resampleCandles } from '../engine/mtfDataManager';
import { Candle } from '../../types/chart';
import { FlagProTimeframe } from '../types';

const MIN = 60_000;
const HOUR = 3_600_000;

/** Continuous 1m candles in [startMs, endMs) with deterministic, varying prices. */
function makeM1(startMs: number, endMs: number): Candle[] {
  const out: Candle[] = [];
  for (let ts = startMs, i = 0; ts < endMs; ts += MIN, i++) {
    const base = 1.1 + Math.sin(i / 37) * 0.01 + (i % 11) * 0.0001;
    out.push({
      timestamp: ts,
      open: base,
      high: base + 0.0005 + (i % 7) * 0.00001,
      low: base - 0.0004 - (i % 5) * 0.00001,
      close: base + ((i % 3) - 1) * 0.0002,
      volume: 1 + (i % 4),
      spread: 12,
    });
  }
  return out;
}

function withoutSpread(list: Candle[]): Candle[] {
  return list.map(({ spread: _spread, ...rest }) => rest);
}

describe('bucketStartMs', () => {
  it('ny_close day opens at 22:00 UTC in winter', () =>
    expect(bucketStartMs(Date.UTC(2024, 0, 10, 12), '1D', 'ny_close')).toBe(Date.UTC(2024, 0, 9, 22)));

  it('ny_close day opens at 21:00 UTC in summer', () =>
    expect(bucketStartMs(Date.UTC(2024, 6, 10, 12), '1D', 'ny_close')).toBe(Date.UTC(2024, 6, 9, 21)));

  it('4h buckets count from the day open', () =>
    expect(bucketStartMs(Date.UTC(2024, 0, 10, 3, 30), '4h', 'ny_close')).toBe(Date.UTC(2024, 0, 10, 2)));

  it('week opens Sunday 17:00 New York', () =>
    expect(bucketStartMs(Date.UTC(2024, 0, 10, 12), '1W', 'ny_close')).toBe(Date.UTC(2024, 0, 7, 22)));

  it('a bar just before the day open belongs to the previous trading day', () => {
    // Winter: 21:59Z is 16:59 New York -> day opened yesterday 22:00Z
    expect(bucketStartMs(Date.UTC(2024, 0, 10, 21, 59), '1D', 'ny_close')).toBe(Date.UTC(2024, 0, 9, 22));
    expect(bucketStartMs(Date.UTC(2024, 0, 10, 22, 0), '1D', 'ny_close')).toBe(Date.UTC(2024, 0, 10, 22));
    // Summer: 21:00Z is already 17:00 New York
    expect(bucketStartMs(Date.UTC(2024, 6, 10, 21, 0), '1D', 'ny_close')).toBe(Date.UTC(2024, 6, 10, 21));
    expect(bucketStartMs(Date.UTC(2024, 6, 10, 20, 59), '1D', 'ny_close')).toBe(Date.UTC(2024, 6, 9, 21));
  });

  it('spring-forward Sunday: the day opens at 21:00 UTC, the previous one at 22:00 UTC', () => {
    // DST starts 2024-03-10 02:00 New York
    expect(bucketStartMs(Date.UTC(2024, 2, 10, 12), '1D', 'ny_close')).toBe(Date.UTC(2024, 2, 9, 22));
    expect(bucketStartMs(Date.UTC(2024, 2, 10, 21, 0), '1D', 'ny_close')).toBe(Date.UTC(2024, 2, 10, 21));
    expect(bucketStartMs(Date.UTC(2024, 2, 10, 21, 0), '1W', 'ny_close')).toBe(Date.UTC(2024, 2, 10, 21));
    // 23-hour trading day: last 4h slice is 18:00Z..21:00Z
    expect(bucketStartMs(Date.UTC(2024, 2, 10, 20, 59), '4h', 'ny_close')).toBe(Date.UTC(2024, 2, 10, 18));
  });

  it('fall-back Sunday: the day opens at 22:00 UTC, the previous one at 21:00 UTC', () => {
    // DST ends 2024-11-03 02:00 New York
    expect(bucketStartMs(Date.UTC(2024, 10, 3, 12), '1D', 'ny_close')).toBe(Date.UTC(2024, 10, 2, 21));
    expect(bucketStartMs(Date.UTC(2024, 10, 3, 21, 30), '1D', 'ny_close')).toBe(Date.UTC(2024, 10, 2, 21));
    expect(bucketStartMs(Date.UTC(2024, 10, 3, 22, 0), '1D', 'ny_close')).toBe(Date.UTC(2024, 10, 3, 22));
    expect(bucketStartMs(Date.UTC(2024, 10, 3, 22, 0), '1W', 'ny_close')).toBe(Date.UTC(2024, 10, 3, 22));
    // 25-hour trading day: the extra hour 21:00Z..22:00Z is its own short 4h slice
    expect(bucketStartMs(Date.UTC(2024, 10, 3, 21, 30), '4h', 'ny_close')).toBe(Date.UTC(2024, 10, 3, 21));
    expect(bucketStartMs(Date.UTC(2024, 10, 3, 20, 59), '4h', 'ny_close')).toBe(Date.UTC(2024, 10, 3, 17));
  });

  it('a Sunday bar before the week open belongs to the previous week', () => {
    // Sunday 2024-01-14 21:30Z = 16:30 New York -> week opened 2024-01-07 22:00Z
    expect(bucketStartMs(Date.UTC(2024, 0, 14, 21, 30), '1W', 'ny_close')).toBe(Date.UTC(2024, 0, 7, 22));
    // Saturday also belongs to the previous week
    expect(bucketStartMs(Date.UTC(2024, 0, 13, 12), '1W', 'ny_close')).toBe(Date.UTC(2024, 0, 7, 22));
  });

  it('1m returns the minute and epoch alignment floors on the timeframe', () => {
    const ts = Date.UTC(2024, 0, 10, 3, 30, 15);
    expect(bucketStartMs(ts, '1m', 'ny_close')).toBe(Date.UTC(2024, 0, 10, 3, 30));
    expect(bucketStartMs(ts, '4h', 'epoch')).toBe(Date.UTC(2024, 0, 10, 0));
    expect(bucketStartMs(ts, '1D', 'epoch')).toBe(Date.UTC(2024, 0, 10, 0));
  });
});

describe('buildHtfFromM1', () => {
  it('1m returns the input', () => {
    const m1 = makeM1(Date.UTC(2024, 0, 10, 0), Date.UTC(2024, 0, 10, 1));
    expect(buildHtfFromM1(m1, '1m', 'ny_close')).toBe(m1);
  });

  it('ny_close alignment equals chart resampleCandles', () => {
    const m1 = makeM1(Date.UTC(2024, 0, 8, 0), Date.UTC(2024, 0, 11, 0));
    const built = buildHtfFromM1(m1, '4h', 'ny_close');
    expect(built).toEqual(withoutSpread(resampleCandles(m1, '4h')));
    expect(built.length).toBe(19); // partial first NY day + 3 full days of 6 slices
    for (const bar of built) expect('spread' in bar).toBe(false);
  });

  it('5m/15m/1h ignore the alignment', () => {
    const m1 = makeM1(Date.UTC(2024, 2, 9, 20), Date.UTC(2024, 2, 10, 23));
    const tfs: FlagProTimeframe[] = ['5m', '15m', '1h'];
    for (const tf of tfs) {
      const ny = buildHtfFromM1(m1, tf, 'ny_close');
      expect(ny).toEqual(buildHtfFromM1(m1, tf, 'epoch'));
      expect(ny).toEqual(withoutSpread(resampleCandles(m1, tf)));
    }
  });

  it('aggregates open/high/low/close/volume of a bucket', () => {
    const m1 = makeM1(Date.UTC(2024, 0, 9, 22), Date.UTC(2024, 0, 10, 2));
    const [bar] = buildHtfFromM1(m1, '4h', 'ny_close');
    expect(bar).toEqual({
      timestamp: Date.UTC(2024, 0, 9, 22),
      open: m1[0].open,
      high: Math.max(...m1.map((c) => c.high)),
      low: Math.min(...m1.map((c) => c.low)),
      close: m1[m1.length - 1].close,
      volume: m1.reduce((s, c) => s + c.volume, 0),
    });
  });

  it('builds no bar for a bucket without 1m candles (weekend gap)', () => {
    const m1 = [
      ...makeM1(Date.UTC(2024, 0, 12, 21), Date.UTC(2024, 0, 12, 22)),
      ...makeM1(Date.UTC(2024, 0, 14, 22), Date.UTC(2024, 0, 14, 23)),
    ];
    for (const alignment of ['ny_close', 'epoch'] as const) {
      const h1 = buildHtfFromM1(m1, '1h', alignment);
      expect(h1.map((c) => c.timestamp)).toEqual([Date.UTC(2024, 0, 12, 21), Date.UTC(2024, 0, 14, 22)]);
    }
    // ny_close: Friday's last hour closes the week, Sunday's first hour opens the next one
    const w1 = buildHtfFromM1(m1, '1W', 'ny_close');
    expect(w1.map((c) => c.timestamp)).toEqual([Date.UTC(2024, 0, 7, 22), Date.UTC(2024, 0, 14, 22)]);
    const d1 = buildHtfFromM1(m1, '1D', 'ny_close');
    expect(d1.map((c) => c.timestamp)).toEqual([Date.UTC(2024, 0, 11, 22), Date.UTC(2024, 0, 14, 22)]);
  });

  it('the daylight-saving switch day has no overlapping or missing bucket', () => {
    const cases: Array<[number, number]> = [
      [Date.UTC(2024, 2, 8), Date.UTC(2024, 2, 12)], // spring forward 2024-03-10
      [Date.UTC(2024, 10, 1), Date.UTC(2024, 10, 5)], // fall back 2024-11-03
    ];
    for (const [from, to] of cases) {
      const m1 = makeM1(from, to);
      for (const tf of ['4h', '1D'] as const) {
        const built = buildHtfFromM1(m1, tf, 'ny_close');
        for (let i = 1; i < built.length; i++) {
          expect(built[i].timestamp).toBeGreaterThan(built[i - 1].timestamp);
        }
        // Every 1m bar falls in exactly one bucket: [start_i, start_{i+1})
        const starts = built.map((c) => c.timestamp);
        let k = 0;
        for (const c of m1) {
          while (k + 1 < starts.length && starts[k + 1] <= c.timestamp) k++;
          expect(starts[k]).toBeLessThanOrEqual(c.timestamp);
          expect(bucketStartMs(c.timestamp, tf, 'ny_close')).toBe(starts[k]);
        }
        expect(built.reduce((s, c) => s + c.volume, 0)).toBe(m1.reduce((s, c) => s + c.volume, 0));
      }
      // No 4h bucket is longer than 4 hours
      const h4 = buildHtfFromM1(m1, '4h', 'ny_close');
      for (let i = 1; i < h4.length; i++) {
        expect(h4[i].timestamp - h4[i - 1].timestamp).toBeLessThanOrEqual(4 * HOUR);
      }
    }
  });
});

describe('compareWithReference', () => {
  it('reports no mismatch for identical series', () => {
    const m1 = makeM1(Date.UTC(2024, 0, 8, 0), Date.UTC(2024, 0, 9, 0));
    const built = buildHtfFromM1(m1, '4h', 'ny_close');
    expect(compareWithReference(built, built, 1e-9)).toEqual({ compared: built.length, mismatches: 0, samples: [] });
  });

  it('respects the price tolerance', () => {
    const m1 = makeM1(Date.UTC(2024, 0, 8, 0), Date.UTC(2024, 0, 9, 0));
    const built = buildHtfFromM1(m1, '4h', 'ny_close');
    const reference = built.map((c, i) => (i === 2 ? { ...c, high: c.high + 0.00005 } : c));
    expect(compareWithReference(built, reference, 0.0001).mismatches).toBe(0);
    const res = compareWithReference(built, reference, 0.00001);
    expect(res.mismatches).toBe(1);
    expect(res.samples[0]).toEqual({
      timestampMs: built[2].timestamp,
      field: 'high',
      built: built[2].high,
      reference: reference[2].high,
    });
  });

  it('compareWithReference reports a shifted series', () => {
    const m1 = makeM1(Date.UTC(2024, 0, 8, 0), Date.UTC(2024, 0, 11, 0));
    const reference = buildHtfFromM1(m1, '4h', 'epoch');
    const built = buildHtfFromM1(m1, '4h', 'ny_close');
    const res = compareWithReference(built, reference, 1e-9, 5);
    expect(res.compared).toBe(reference.length);
    expect(res.mismatches).toBeGreaterThan(0);
    expect(res.samples.length).toBeLessThanOrEqual(5);
    expect(res.samples[0].field).toBe('missing');
    expect(res.samples[0].timestampMs).toBe(reference[0].timestamp);
  });
});
