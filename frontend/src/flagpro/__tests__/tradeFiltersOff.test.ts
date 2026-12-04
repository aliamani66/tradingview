import { describe, expect, it } from 'vitest';
import { runFlagProPipeline } from '../engine/pipeline';
import { DEFAULT_FLAGPRO_SETTINGS, FlagProSettings } from '../types';
import { XAUUSD_1M_2026_11_20 } from './fixtures/xauusd1m20261120';

describe('kings-only lock and anti-SL filters are switched off for now', () => {
  it('no entered trade is rejected, even with every filter and the kings lock ticked in saved settings', () => {
    const d = DEFAULT_FLAGPRO_SETTINGS;
    const settings: FlagProSettings = {
      ...d,
      smartDisplayMode: false,
      historyDaysBack: 0,
      minStopPips: 0,
      onlyTradeKings: true,
      allowedKingsCsv: 'NoSuchRole|M1',
      filterNightHours: true,
      filterPreLondonHunt: true,
      filterToxicPatterns: true,
      filterSingleLS: true,
      filterPureFlags: true,
      filterLowRewardVsFriction: true,
      minNetProfitRatioTP1: 1000,
      timeframes: {
        ...d.timeframes,
        '4h': { ...d.timeframes['4h'], useAsIndepPivot: false },
        '1m': { ...d.timeframes['1m'], showBoxes: true },
      },
    };
    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: XAUUSD_1M_2026_11_20,
      mtfCandles: { '1m': XAUUSD_1M_2026_11_20 },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    expect(snap.allEvaluatedTrades.length).toBeGreaterThan(0);
    expect(snap.allEvaluatedTrades.filter((t) => t.rejectedByChartFilter)).toEqual([]);
    expect(snap.trades.length).toBe(snap.allEvaluatedTrades.filter((t) => t.passesRoleFilter).length);
  });

  it('enforces configurable minStopPips (default 2.2) in both open and zone-locked chart trades while keeping raw setups', () => {
    const d = DEFAULT_FLAGPRO_SETTINGS;
    const baseSettings: FlagProSettings = {
      ...d,
      smartDisplayMode: false,
      historyDaysBack: 0,
      minStopPips: 0,
      timeframes: {
        ...d.timeframes,
        '4h': { ...d.timeframes['4h'], useAsIndepPivot: false },
        '1m': { ...d.timeframes['1m'], showBoxes: true },
      },
    };
    const rawSnap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: XAUUSD_1M_2026_11_20,
      mtfCandles: { '1m': XAUUSD_1M_2026_11_20 },
      settings: baseSettings,
      pointSize: 0.01,
      digits: 2,
    });
    const smallTrade = rawSnap.trades.find((t) => t.riskPips < 15) ?? rawSnap.trades[0];
    expect(smallTrade).toBeDefined();
    const threshold = Number((smallTrade.riskPips + 0.5).toFixed(1));

    const filteredSnap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: XAUUSD_1M_2026_11_20,
      mtfCandles: { '1m': XAUUSD_1M_2026_11_20 },
      settings: { ...baseSettings, minStopPips: threshold },
      pointSize: 0.01,
      digits: 2,
    });
    expect(filteredSnap.allEvaluatedTrades.length).toBe(rawSnap.allEvaluatedTrades.length);
    expect(filteredSnap.trades.every((t) => t.riskPips >= threshold)).toBe(true);
    expect(filteredSnap.trades.some((t) => t.id === smallTrade.id)).toBe(false);

    const lockedSnap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: XAUUSD_1M_2026_11_20,
      mtfCandles: { '1m': XAUUSD_1M_2026_11_20 },
      settings: {
        ...baseSettings,
        minStopPips: threshold,
        zoneLock: {
          allowedTfs: ['M1'],
          allowedHours: Array.from({ length: 24 }, (_, i) => i),
          side: 'ALL',
          selectedZoneKeys: [],
          grouping: 'exact',
          exitModel: 'scale_out_be',
          appliedAtMs: 1,
        },
      },
      pointSize: 0.01,
      digits: 2,
    });
    expect(lockedSnap.trades.every((t) => t.riskPips >= threshold)).toBe(true);
    expect(lockedSnap.trades.some((t) => t.id === smallTrade.id)).toBe(false);
  });
});
