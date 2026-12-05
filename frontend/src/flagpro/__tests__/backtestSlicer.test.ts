import { describe, expect, it } from 'vitest';
import {
  AsOfMtfSlicer,
  buildSeedHtfFromM1,
  DEFAULT_BAR_CAPS,
  exportHtfCarry,
  HtfSeedMap,
} from '../backtest/asOfSlicer';
import { buildHtfFromM1, HtfAlignment } from '../backtest/htfBuilder';
import { Candle } from '../../types/chart';
import { FlagProTimeframe, TF_TOP_DOWN_ORDER } from '../types';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Deterministic pseudo-random generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function candleAt(ts: number, i: number): Candle {
  const base = 1.1 + Math.sin(i / 37) * 0.01 + (i % 11) * 0.0001;
  return {
    timestamp: ts,
    open: base,
    high: base + 0.0005 + (i % 7) * 0.00001,
    low: base - 0.0004 - (i % 5) * 0.00001,
    close: base + ((i % 3) - 1) * 0.0002,
    volume: 1 + (i % 4),
    spread: 12,
  };
}

/** 1m candles in [startMs, endMs), skipping Friday 22:00Z .. Sunday 22:00Z (weekend gap). */
function makeM1(startMs: number, endMs: number): Candle[] {
  const out: Candle[] = [];
  let i = 0;
  for (let ts = startMs; ts < endMs; ts += MIN) {
    const d = new Date(ts);
    const dow = d.getUTCDay();
    const h = d.getUTCHours();
    const weekend = (dow === 5 && h >= 22) || dow === 6 || (dow === 0 && h < 22);
    if (weekend) continue;
    out.push(candleAt(ts, i++));
  }
  return out;
}

function reference(
  m1: Candle[],
  tMs: number,
  alignment: HtfAlignment,
  caps: Record<FlagProTimeframe, number>
): Partial<Record<FlagProTimeframe, Candle[]>> {
  const vis = m1.filter((c) => c.timestamp + MIN <= tMs);
  const out: Partial<Record<FlagProTimeframe, Candle[]>> = {};
  for (const tf of TF_TOP_DOWN_ORDER) {
    const built = buildHtfFromM1(vis, tf, alignment);
    out[tf] = built.slice(Math.max(0, built.length - caps[tf]));
  }
  return out;
}

// Sunday 2024-03-03 22:00Z .. Saturday 2024-03-23: three trading weeks, New York DST switch on 2024-03-10
const START = Date.UTC(2024, 2, 3, 22);
const END = Date.UTC(2024, 2, 23);
const M1_3W = makeM1(START, END);

describe('AsOfMtfSlicer', () => {
  for (const alignment of ['ny_close', 'epoch'] as HtfAlignment[]) {
    it(`matches a from-scratch reference at 200 random times (${alignment})`, () => {
      const rand = rng(alignment === 'ny_close' ? 7 : 11);
      const lo = START - 30 * MIN;
      const hi = END + 30 * MIN;
      const times: number[] = [];
      for (let k = 0; k < 200; k++) times.push(lo + Math.floor((rand() * (hi - lo)) / MIN) * MIN);
      // Make sure the DST week, the weekend gap and the day/week boundaries are hit
      times.push(
        Date.UTC(2024, 2, 10, 21),
        Date.UTC(2024, 2, 10, 21, 1),
        Date.UTC(2024, 2, 10, 22),
        Date.UTC(2024, 2, 11, 1),
        Date.UTC(2024, 2, 11, 21),
        Date.UTC(2024, 2, 8, 22),
        Date.UTC(2024, 2, 9, 12)
      );
      times.sort((a, b) => a - b);

      const slicer = new AsOfMtfSlicer(M1_3W, alignment);
      for (const t of times) {
        const view = slicer.advanceTo(t);
        expect(view.tMs).toBe(t);
        const ref = reference(M1_3W, t, alignment, DEFAULT_BAR_CAPS);
        for (const tf of TF_TOP_DOWN_ORDER) {
          const got = view.mtfCandles[tf]!;
          const want = ref[tf]!;
          const at = `${tf} at ${new Date(t).toISOString()}`;
          if (tf === '1m') {
            // 1m bars are the input objects themselves: identity is stricter and much cheaper than deep-equal
            expect(got.length, at).toBe(want.length);
            expect(got.every((c, i) => c === want[i]), at).toBe(true);
          } else {
            expect(got, at).toEqual(want);
          }
        }
      }
      // The from-scratch reference rebuilds every timeframe 207 times (~3s); the slicer itself is cheap
    }, 30_000);
  }

  it('never exposes a 1m bar that has not closed', () => {
    const m1 = makeM1(Date.UTC(2024, 0, 8), Date.UTC(2024, 0, 9));
    const slicer = new AsOfMtfSlicer(m1, 'ny_close');
    for (let t = Date.UTC(2024, 0, 8); t <= Date.UTC(2024, 0, 9); t += MIN) {
      const bars = slicer.advanceTo(t).mtfCandles['1m']!;
      if (bars.length) expect(bars[bars.length - 1].timestamp + MIN).toBeLessThanOrEqual(t);
      // The newest 1m bar that has closed is shown
      if (t > Date.UTC(2024, 0, 8)) expect(bars[bars.length - 1].timestamp).toBe(t - MIN);
    }
  });

  it('forming bar grows minute by minute and becomes the closed bar', () => {
    const m1 = makeM1(Date.UTC(2024, 0, 8), Date.UTC(2024, 0, 8, 1));
    const bucket = Date.UTC(2024, 0, 8, 0, 10);
    const inBucket = m1.filter((c) => c.timestamp >= bucket && c.timestamp < bucket + 5 * MIN);
    const slicer = new AsOfMtfSlicer(m1, 'epoch');

    for (let k = 1; k <= 5; k++) {
      const t = bucket + k * MIN;
      const bars = slicer.advanceTo(t).mtfCandles['5m']!;
      const last = bars[bars.length - 1];
      const seen = inBucket.slice(0, k);
      expect(last.timestamp).toBe(bucket);
      expect(last.open).toBe(seen[0].open);
      expect(last.high).toBe(Math.max(...seen.map((c) => c.high)));
      expect(last.low).toBe(Math.min(...seen.map((c) => c.low)));
      expect(last.close).toBe(seen[k - 1].close);
      expect(last.volume).toBe(seen.reduce((s, c) => s + c.volume, 0));
    }
    const built = buildHtfFromM1(m1, '5m', 'epoch').find((c) => c.timestamp === bucket);
    const bars = slicer.advanceTo(bucket + 5 * MIN).mtfCandles['5m']!;
    expect(bars[bars.length - 1]).toEqual(built);
  });

  it('no forming bar across a weekend gap', () => {
    const slicer = new AsOfMtfSlicer(M1_3W, 'ny_close');
    const saturdayNoon = Date.UTC(2024, 2, 9, 12);
    const h1 = slicer.advanceTo(saturdayNoon).mtfCandles['1h']!;
    const last = h1[h1.length - 1];
    // Data stops Friday 22:00Z: the last 1h bar is the Friday 21:00Z one, complete
    expect(last.timestamp).toBe(Date.UTC(2024, 2, 8, 21));
    expect(last).toEqual(buildHtfFromM1(M1_3W, '1h', 'ny_close').find((c) => c.timestamp === last.timestamp));
    expect(slicer.advanceTo(saturdayNoon + HOUR).mtfCandles['1h']!.length).toBe(h1.length);
  });

  it('throws when time goes backwards', () => {
    const slicer = new AsOfMtfSlicer(M1_3W, 'ny_close');
    slicer.advanceTo(START + DAY);
    expect(() => slicer.advanceTo(START + DAY)).not.toThrow();
    expect(() => slicer.advanceTo(START + DAY - MIN)).toThrow();
  });

  it('respects caps', () => {
    const slicer = new AsOfMtfSlicer(M1_3W, 'ny_close', { '1m': 100 });
    const t = START + 2 * DAY;
    const bars = slicer.advanceTo(t).mtfCandles['1m']!;
    const vis = M1_3W.filter((c) => c.timestamp + MIN <= t);
    expect(bars.length).toBe(100);
    expect(bars).toEqual(vis.slice(vis.length - 100));
    // Other timeframes keep their defaults
    expect(new AsOfMtfSlicer(M1_3W, 'ny_close').advanceTo(END).mtfCandles['1m']!.length).toBe(DEFAULT_BAR_CAPS['1m']);
  });

  it('advancing 100 000 steps takes under 3 seconds', () => {
    const start = Date.UTC(2024, 0, 7, 22);
    const m1: Candle[] = [];
    for (let i = 0; i < 100_000; i++) m1.push(candleAt(start + i * MIN, i));
    const slicer = new AsOfMtfSlicer(m1, 'ny_close');
    const t0 = performance.now();
    for (let i = 1; i <= 100_000; i++) slicer.advanceTo(start + i * MIN);
    const elapsedMs = performance.now() - t0;
    expect(slicer.advanceTo(start + 100_000 * MIN).mtfCandles['1m']!.length).toBe(DEFAULT_BAR_CAPS['1m']);
    expect(elapsedMs).toBeLessThan(3000);
  });

  for (const alignment of ['ny_close', 'epoch'] as HtfAlignment[]) {
    it(`pre-seeded slicer matches full-history slicer at any split point (${alignment})`, () => {
      const base = Date.UTC(2024, 0, 1);
      const m1Full = makeM1(base, base + 90 * DAY);
      const splitTs = base + 40 * DAY + 13 * HOUR + 37 * MIN; // mid-week, mid-day, mid-hour split
      const targetTs = base + 75 * DAY;

      const slicerA = new AsOfMtfSlicer(m1Full, alignment);
      const viewA = slicerA.advanceTo(targetTs);

      const seedHtf: HtfSeedMap = buildSeedHtfFromM1(m1Full, splitTs, alignment);
      const m1Tail = m1Full.filter((c) => c.timestamp >= splitTs);
      const slicerB = new AsOfMtfSlicer(m1Tail, alignment, undefined, seedHtf);
      const viewB = slicerB.advanceTo(targetTs);

      for (const tf of ['1h', '4h', '1D', '1W'] as const) {
        expect(viewB.mtfCandles[tf], `${tf} parity`).toEqual(viewA.mtfCandles[tf]);
      }

      const carry = exportHtfCarry(viewB);
      expect(carry['1h']?.length).toBe(viewB.mtfCandles['1h']?.length);
      expect(carry['1W']?.length).toBe(viewB.mtfCandles['1W']?.length);
    });
  }
});
