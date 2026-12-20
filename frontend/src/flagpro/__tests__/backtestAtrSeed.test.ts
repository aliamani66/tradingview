import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { buildSeedHtfFromM1, HtfSeedMap } from '../backtest/asOfSlicer';
import { runBacktestSync } from '../backtest/runner';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { buildCausalAtrSeries, simulateTimelineTrades } from '../backtest/tradePass';
import { calculateHistoricalAtr } from '../engine/tradeStopLoss';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;
const WEEK_MS = 604_800_000;

describe('buildCausalAtrSeries uses carried HTF seed bars (E-08)', () => {
  const seedBase = Math.floor(1_700_000_000_000 / WEEK_MS) * WEEK_MS;
  // 30 weekly seed bars with TR ~10, ending well before the 1m window starts.
  const seedBars: Candle[] = [];
  for (let i = 0; i < 30; i++) {
    seedBars.push({
      timestamp: seedBase + i * WEEK_MS,
      open: 2000,
      high: 2005,
      low: 1995,
      close: 2000,
      volume: 0,
    });
  }
  const m1Start = seedBase + 40 * WEEK_MS;
  // 3 weeks of 1m bars with TR ~2: far too short for weekly ATR(14) on its own.
  const m1: Candle[] = [];
  for (let i = 0; i < 3 * 10080; i++) {
    const base = 2000 + (i % 5) * 0.2;
    m1.push({
      timestamp: m1Start + i * M1_MS,
      open: base,
      high: base + 1,
      low: base - 1,
      close: base,
      volume: 100,
    });
  }
  const asOfMs = m1Start + Math.floor(2.5 * WEEK_MS);
  const seedHtf: HtfSeedMap = { '1W': seedBars };

  it('joins a split bucket and excludes seed bars that were still forming at the ATR cut', () => {
    const split = 120;
    const seed = buildSeedHtfFromM1(m1, m1[split].timestamp, 'epoch');
    seed['1W']![0].high = 3000;
    const rest = m1.slice(split);
    expect(buildCausalAtrSeries(rest, '1W', 'epoch', asOfMs, 14, seed)[0].high).toBe(3000);
    expect(buildCausalAtrSeries(rest, '1W', 'epoch', m1[60].timestamp, 14, seed)).toEqual([]);
  });

  it('merges weekly seed bars in front of the built series when the 1m window is too short', () => {
    const bare = buildCausalAtrSeries(m1, '1W', 'epoch', asOfMs, 14);
    expect(bare.length).toBeLessThan(10); // premise: 1m window alone holds only ~2 weekly bars

    const merged = buildCausalAtrSeries(m1, '1W', 'epoch', asOfMs, 14, seedHtf);
    expect(merged.length).toBeGreaterThanOrEqual(30);
    expect(merged[0].timestamp).toBe(seedBase);
    // No future leak: the merged series ends at the same last closed bucket as before.
    expect(merged[merged.length - 1].timestamp).toBe(bare[bare.length - 1].timestamp);
  });

  it('ATR over the merged series reflects the seed-bar ranges, not the short-window average', () => {
    const bareAtr = calculateHistoricalAtr(
      buildCausalAtrSeries(m1, '1W', 'epoch', asOfMs, 14),
      asOfMs,
      14,
    );
    const mergedAtr = calculateHistoricalAtr(
      buildCausalAtrSeries(m1, '1W', 'epoch', asOfMs, 14, seedHtf),
      asOfMs,
      14,
    );
    expect(mergedAtr).toBeGreaterThan(bareAtr * 2); // seed TRs ~10 vs built TRs ~2
  });
});

describe('insufficient ATR history is flagged, not silently substituted (E-08)', () => {
  it('trades carry atrInsufficient on a short window, and false once seed HTF is provided', () => {
    const s = buildOriginScenario({ prependWarmupBars: 480, onlyOneNode: true, pullbackBox1: 'before_reg' });
    const spec: BacktestRunSpec = {
      id: 'run_atr_seed',
      symbol: 'XAUUSD',
      fromMs: s.tB,
      toMs: s.tEnd,
      stepSec: 60,
      spreadPips: 0,
      htfAlignment: 'epoch',
      warmupMs: DEFAULT_WARMUP_MS,
      runoffMs: DEFAULT_RUNOFF_MS,
      pointSize: 0.01,
      digits: 2,
      // Oversized ATR period so the short window is provably insufficient.
      settings: buildBacktestSettings({ ...scenarioSettings(), slAtrPeriod: 400 }),
    };

    const full = runBacktestSync({ spec, m1: s.candles1m });
    expect(full.trades.length).toBeGreaterThan(0);
    const onlyNodeKeys = new Set(full.trades.map((t) => t.nodeKey));

    // Same timelines, but the 1m window only covers the scenario plus one day.
    const shortM1 = s.candles1m.filter((c) => c.timestamp >= spec.fromMs - 24 * 60 * M1_MS);
    const flagged = simulateTimelineTrades({ timelines: full.timelines ?? [], m1: shortM1, spec, onlyNodeKeys });
    expect(flagged.length).toBeGreaterThan(0);
    expect(flagged.some((t) => t.atrInsufficient === true)).toBe(true);

    // With 120 days of pre-window HTF history carried in, the same nodes are no longer flagged.
    const histEndMs = shortM1[0].timestamp;
    const hist: Candle[] = [];
    for (let ts = histEndMs - 120 * 86_400_000; ts < histEndMs; ts += M1_MS) {
      const base = 2000 + ((ts / M1_MS) % 5) * 0.2;
      hist.push({ timestamp: ts, open: base, high: base + 1, low: base - 1, close: base, volume: 0 });
    }
    const seedHtf = buildSeedHtfFromM1(hist, histEndMs, 'epoch');
    const seeded = simulateTimelineTrades({ timelines: full.timelines ?? [], m1: shortM1, spec, onlyNodeKeys, seedHtf });
    expect(seeded.length).toBe(flagged.length);
    expect(seeded.every((t) => t.atrInsufficient === false)).toBe(true);

    // Regression: runBacktestSync itself must forward seedHtf to finalizeSegmentsSync too.
    const syncSeeded = runBacktestSync({ spec, m1: shortM1, seedHtf });
    expect(syncSeeded.trades.length).toBeGreaterThan(0);
    expect(syncSeeded.trades.every((t) => t.atrInsufficient === false)).toBe(true);
  }, 120_000);
});
