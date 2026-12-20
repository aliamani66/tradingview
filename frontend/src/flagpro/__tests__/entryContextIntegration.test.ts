import { describe, expect, it } from 'vitest';
import { runBacktestSync } from '../backtest/runner';
import { BacktestRunSpec, buildBacktestSettings } from '../backtest/runSettings';
import { BACKTEST_ENGINE_VERSION } from '../backtest/chunkedRunner';
import { StoredRun } from '../backtest/backtestApi';
import { runToSnapshot } from '../dashboard/dataSource';
import { computePortfolioSimulation } from '../dashboard/analyticsEngine';
import { buildDashboardJournalCsv } from '../dashboard/FlagProDashboardApp';
import { buildFlagProTradesCsv } from '../engine/tradeSimulator';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';

describe('C-03 entryContext integration', () => {
  it('populates entryContext in runBacktestSync, preserves it through runToSnapshot, and exports it in CSVs', () => {
    expect(BACKTEST_ENGINE_VERSION).toBeGreaterThanOrEqual(2);

    const scenario = buildOriginScenario({
      prependWarmupBars: 480,
      pullbackBox1: 'after_reg',
      pullbackBox2: 'after_break',
    });
    const spec: BacktestRunSpec = {
      id: 'entry-ctx-int',
      symbol: 'XAUUSD',
      fromMs: scenario.candles1m[0].timestamp,
      toMs: scenario.candles1m[scenario.candles1m.length - 1].timestamp,
      stepSec: 300,
      spreadPips: 0.8,
      htfAlignment: 'epoch',
      warmupMs: 0,
      runoffMs: 0,
      pointSize: 0.01,
      digits: 2,
      settings: buildBacktestSettings(scenarioSettings()),
    };

    const bt = runBacktestSync({ spec, m1: scenario.candles1m });
    expect(bt.trades.length).toBeGreaterThan(0);
    const first = bt.trades[0];
    expect(first.entryContext).toBeDefined();
    expect(['up', 'down', 'range']).toContain(first.entryContext!.h1Trend);
    expect(['up', 'down', 'range']).toContain(first.entryContext!.m15Trend);
    expect(['blocked_lt_1r', 'tight_1_to_2r', 'good_2_to_3r', 'open_3r_plus']).toContain(
      first.entryContext!.roomBucket
    );
    expect(first.entryContext!.summaryFa.length).toBeGreaterThan(5);

    const storedRun: StoredRun = {
      id: spec.id,
      symbol: spec.symbol,
      fromMs: spec.fromMs,
      toMs: spec.toMs,
      stepSec: spec.stepSec,
      spreadPips: spec.spreadPips,
      htfAlignment: spec.htfAlignment,
      tradesCount: bt.trades.length,
      createdAtMs: Date.now(),
      meta: { digits: 2, pointSize: 0.01, settings: spec.settings },
      trades: bt.trades,
    };

    const snap = runToSnapshot(storedRun);
    expect(snap.allEvaluatedTrades[0].entryContext).toEqual(first.entryContext);

    const sim = computePortfolioSimulation(snap.allEvaluatedTrades, {
      startingBalance: 1000,
      lotSize: 0.1,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      exitModel: 'scale_out_be',
    });

    const dashCsv = buildDashboardJournalCsv('XAUUSD', sim.evaluatedTrades, 2);
    const dashLines = dashCsv.trim().split('\n');
    expect(dashLines[0]).toContain('OpposingWallTF');
    expect(dashLines[0]).toContain('RoomR');
    expect(dashLines[0]).toContain('LaunchedFromHTF');
    expect(dashLines[0]).toContain('H1_Trend');
    expect(dashLines[1]).toContain(first.entryContext!.h1Trend);

    const simCsv = buildFlagProTradesCsv('XAUUSD', snap.allEvaluatedTrades, 2);
    expect(simCsv.split('\n')[0]).toContain('OpposingWallTF');
    expect(simCsv.split('\n')[0]).toContain('RoomR');
    expect(simCsv.split('\n')[0]).toContain('LaunchedFromHTF');
    expect(simCsv.split('\n')[0]).toContain('H1_Trend');
  });
});
