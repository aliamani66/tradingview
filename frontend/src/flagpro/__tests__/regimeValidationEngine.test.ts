import { describe, it, expect } from 'vitest';
import { analyzeMarketRegimePerformance } from '../dashboard/regimeValidationEngine';
import { EvaluatedMoneyTrade } from '../dashboard/analyticsEngine';
import { EntryMarketContext, EntryTrendAlignment, SimulatedTradeSetup, SwingTrendDir } from '../types';
import { DAY_MS } from '../dashboard/validationLab';

const BASE_MS = Date.UTC(2024, 0, 1);

function makeRegimeTrade(
  id: string,
  dayOffset: number,
  opts: {
    h1Trend: SwingTrendDir;
    trendAlignment: EntryTrendAlignment;
    riskPips: number;
    netMoney: number;
  }
): EvaluatedMoneyTrade {
  const entryTimeMs = BASE_MS + dayOffset * DAY_MS;
  const ctx: EntryMarketContext = {
    h1Trend: opts.h1Trend,
    m15Trend: opts.h1Trend,
    trendAlignment: opts.trendAlignment,
    approachSpeed: 'normal',
    launchedFromHtfTf: null,
    launchedFromHtfRole: null,
    opposingWallTf: null,
    opposingWallRole: null,
    wallDistPrice: null,
    roomPips: null,
    roomR: null,
    roomBucket: 'open_3r_plus',
    summaryFa: '',
  };
  return {
    setup: {
      id,
      entryTimeMs,
      riskPips: opts.riskPips,
      entryContext: ctx,
    } as SimulatedTradeSetup,
    effectiveR: opts.netMoney > 0 ? 2 : -1,
    riskPips: opts.riskPips,
    riskMoney: 10,
    grossMoney: opts.netMoney,
    commissionMoney: 0,
    netMoney: opts.netMoney,
    isWin: opts.netMoney > 0,
    hitTP: opts.netMoney > 0 ? 2 : 0,
    outcomeLabel: opts.netMoney > 0 ? 'Win_1:2' : 'Loss_SL',
    isClosed: true,
    exitTimeMs: entryTimeMs + 3_600_000,
  };
}

describe('analyzeMarketRegimePerformance', () => {
  it('flags range-vulnerable strategies as regime_vulnerable', () => {
    const trades: EvaluatedMoneyTrade[] = [];
    for (let i = 0; i < 8; i++) {
      trades.push(
        makeRegimeTrade(`up_${i}`, i * 2, {
          h1Trend: 'up',
          trendAlignment: 'aligned',
          riskPips: 30 + (i % 3) * 10,
          netMoney: 20,
        })
      );
      trades.push(
        makeRegimeTrade(`range_${i}`, i * 2 + 1, {
          h1Trend: 'range',
          trendAlignment: 'neutral',
          riskPips: 30 + (i % 3) * 10,
          netMoney: -15,
        })
      );
    }

    const res = analyzeMarketRegimePerformance({ trades, minRegimeTrades: 5 });
    expect(res.verdict).toBe('regime_vulnerable');
    const rangeRow = res.directionRegimes.find((r) => r.id === 'range');
    const upRow = res.directionRegimes.find((r) => r.id === 'up');
    expect(upRow?.netMoney).toBeGreaterThan(0);
    expect(rangeRow?.netMoney).toBeLessThan(0);
    expect(rangeRow?.isWeak).toBe(true);
    expect(res.weakRegimeLabels.length).toBeGreaterThan(0);
  });

  it('recognizes consistent profitability across trend/range and volatility regimes as all_weather', () => {
    const trades: EvaluatedMoneyTrade[] = [];
    const trends: SwingTrendDir[] = ['up', 'down', 'range'];
    const pips = [15, 30, 60];
    for (let i = 0; i < 30; i++) {
      trades.push(
        makeRegimeTrade(`aw_${i}`, i, {
          h1Trend: trends[i % 3],
          trendAlignment: i % 3 === 2 ? 'neutral' : 'aligned',
          riskPips: pips[i % 3],
          netMoney: 12,
        })
      );
    }
    const res = analyzeMarketRegimePerformance({ trades, minRegimeTrades: 5 });
    expect(res.verdict).toBe('all_weather');
    expect(res.weakRegimeLabels).toEqual([]);
  });

  it('classifies volatility terciles strictly causally: late-year spike must NOT alter earlier trades', () => {
    const baseTrades: EvaluatedMoneyTrade[] = [];
    for (let i = 0; i < 20; i++) {
      baseTrades.push(
        makeRegimeTrade(`b_${i}`, i, {
          h1Trend: 'up',
          trendAlignment: 'aligned',
          riskPips: 10 + (i % 5) * 10, // 10, 20, 30, 40, 50
          netMoney: 10,
        })
      );
    }
    const withLateSpikes = [
      ...baseTrades,
      ...Array.from({ length: 15 }, (_, k) =>
        makeRegimeTrade(`spike_${k}`, 200 + k, {
          h1Trend: 'up',
          trendAlignment: 'aligned',
          riskPips: 500 + k * 20,
          netMoney: 10,
        })
      ),
    ];

    const rBase = analyzeMarketRegimePerformance({ trades: baseTrades, minRegimeTrades: 3 });
    const rSpike = analyzeMarketRegimePerformance({ trades: withLateSpikes, minRegimeTrades: 3 });

    // Every early trade (first 20) must retain its exact causal volatility classification
    for (let i = 0; i < 20; i++) {
      expect(rSpike.causalVolatilityByTradeId.get(`b_${i}`)).toBe(
        rBase.causalVolatilityByTradeId.get(`b_${i}`)
      );
    }
  });
});
