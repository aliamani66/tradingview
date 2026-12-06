import { describe, expect, it } from 'vitest';
import {
  AsOfMtfSlicer,
  buildSeedHtfFromM1,
  sliceSeedHtfForM1Start,
  HtfSeedMap,
} from '../backtest/asOfSlicer';
import { walkSegmentWithStats } from '../backtest/runner';
import { BacktestRunSpec, buildBacktestSettings } from '../backtest/runSettings';
import { Candle } from '../../types/chart';
import { FlagProSettings, TF_TOP_DOWN_ORDER } from '../types';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;

/** Flat candles; `i` controls the tiny deterministic wiggle. */
function flatCandle(ts: number, i: number): Candle {
  const base = 2000 + (i % 5) * 0.2;
  return { timestamp: ts, open: base, high: base + 1, low: base - 1, close: base, volume: 100 };
}

/** `n` flat 1m candles starting at `startTs`. */
function flatM1(startTs: number, n: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) out.push(flatCandle(startTs + i * M1_MS, i));
  return out;
}

/** A distinctive future candle: a huge far-away spike that must never be seen at earlier T. */
function spikeCandle(ts: number): Candle {
  return { timestamp: ts, open: 2000, high: 5000, low: 1000, close: 5000, volume: 1_000_000 };
}

function makeSpec(s: ReturnType<typeof buildOriginScenario>): BacktestRunSpec {
  const base = scenarioSettings();
  const settings: FlagProSettings = {
    ...base,
    timeframes: {
      ...base.timeframes,
      '1m': { ...base.timeframes['1m'], showBoxes: true },
    },
  };
  return {
    id: 'causality',
    symbol: 'XAUUSD',
    fromMs: s.tB,
    toMs: s.tEnd,
    stepSec: 60,
    spreadPips: 0,
    htfAlignment: 'epoch',
    warmupMs: 0,
    runoffMs: 0,
    pointSize: 0.01,
    digits: 2,
    settings: buildBacktestSettings(settings),
  };
}

// Wednesday 2024-01-10 00:00Z, 8 hours of flat 1m bars
const BASE = Date.UTC(2024, 0, 10);

describe('F-02 — no look-ahead / causality', () => {
  it('(a,d) AsOfMtfSlicer: a future spike candle never changes any timeframe view at earlier T', () => {
    const n = 8 * 60;
    const t = BASE + 3 * 60 * M1_MS; // mid-series as-of time
    const clean = flatM1(BASE, n);
    const spiked = [...clean];
    // boundary candle closing exactly at T gets a distinctive close in BOTH series (must be visible)
    clean[3 * 60 - 1] = { ...clean[3 * 60 - 1], high: 4000, close: 4000 };
    spiked[3 * 60 - 1] = { ...spiked[3 * 60 - 1], high: 4000, close: 4000 };
    // huge spike 2h after T (in the same forming week bucket but far after T), only in the spiked series
    spiked[3 * 60 + 120] = spikeCandle(BASE + (3 * 60 + 120) * M1_MS);
    const openedAtT = spikeCandle(BASE + 3 * 60 * M1_MS); // closes at T+1m -> not visible

    const a = new AsOfMtfSlicer(clean, 'epoch').advanceTo(t);
    const b = new AsOfMtfSlicer(spiked.concat([openedAtT]), 'epoch').advanceTo(t);
    for (const tf of TF_TOP_DOWN_ORDER) {
      expect(b.mtfCandles[tf], `${tf} at T with future data present`).toEqual(a.mtfCandles[tf]);
    }
    // the candle that DID close at T is the last visible one, with its spiked close
    const m1 = b.mtfCandles['1m']!;
    expect(m1[m1.length - 1].timestamp).toBe(t - M1_MS);
    expect(m1[m1.length - 1].close).toBe(4000);
    expect(m1.some((c) => c.timestamp >= t)).toBe(false);
  });

  it('(a) buildSeedHtfFromM1: seed bars exclude the cutoff candle itself and anything after it', () => {
    const n = 6 * 60;
    const cutoff = BASE + 3 * 60 * M1_MS;
    const clean = flatM1(BASE, n);
    const spiked = [...clean];
    spiked[3 * 60] = spikeCandle(cutoff); // timestamp == cutoff (not yet closed at cutoff)
    spiked[3 * 60 + 1] = spikeCandle(cutoff + M1_MS);

    const a = buildSeedHtfFromM1(clean, cutoff, 'epoch');
    const b = buildSeedHtfFromM1(spiked, cutoff, 'epoch');
    expect(b).toEqual(a);
    // premise: the cutoff candle itself is strictly excluded (flat highs ~2001, spike high 5000)
    expect(a['1h']!.every((c) => c.high < 3000)).toBe(true);
  });

  it('(a) sliceSeedHtfForM1Start: carry bars after the next chunk start bucket are dropped', () => {
    const m1 = flatM1(BASE, 24 * 60);
    const seed = buildSeedHtfFromM1(m1, BASE + 24 * 60 * M1_MS, 'epoch') as HtfSeedMap;
    const nextStart = BASE + 24 * 60 * M1_MS;
    // inject a future carry bar (bucket after the chunk start) into every seed TF
    const carry: HtfSeedMap = {};
    for (const [tf, bars] of Object.entries(seed) as [keyof HtfSeedMap, Candle[]][]) {
      carry[tf] = [...bars, spikeCandle(nextStart + 2 * 60 * M1_MS)];
    }
    const { seedHtf } = sliceSeedHtfForM1Start(carry, nextStart, 'epoch');
    for (const tf of Object.keys(seedHtf!) as (keyof HtfSeedMap)[]) {
      expect(seedHtf![tf]!.every((c) => c.timestamp <= nextStart), `${tf} carries no future bucket`).toBe(true);
      expect(seedHtf![tf]!.every((c) => c.high < 3000), `${tf} carries no spiked values`).toBe(true);
    }
  });

  it('(b,c) walkSegmentWithStats: nodes, breaks and timelines are unchanged by candles after the segment end', () => {
    const s = buildOriginScenario({ prependWarmupBars: 480, onlyOneNode: true, mouthAtBreak: true });
    const spec = makeSpec(s);
    const segFromMs = s.tBreakA! - 120 * M1_MS;
    const segToMs = s.tBreakA! + 120 * M1_MS;

    const clean = walkSegmentWithStats({ spec, m1: s.candles1m, segFromMs, segToMs });
    // inject a huge spike well after the segment end (but inside the loaded series)
    const spikedM1 = [...s.candles1m];
    const spikeTs = segToMs + 90 * M1_MS;
    const idx = spikedM1.findIndex((c) => c.timestamp === spikeTs);
    expect(idx, 'spike target exists in series').toBeGreaterThan(0);
    spikedM1[idx] = spikeCandle(spikeTs);
    const spiked = walkSegmentWithStats({ spec, m1: spikedM1, segFromMs, segToMs });

    expect(JSON.stringify(spiked.timelines)).toBe(JSON.stringify(clean.timelines));
  }, 120_000);
});
