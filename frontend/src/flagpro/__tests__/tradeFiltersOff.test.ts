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
});
