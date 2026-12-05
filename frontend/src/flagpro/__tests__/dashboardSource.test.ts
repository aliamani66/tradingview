import { describe, expect, it } from 'vitest';
import { StoredRun } from '../backtest/backtestApi';
import { BacktestTrade } from '../backtest/tradePass';
import {
  buildAntiSlFilterAudit,
  buildChainAnalytics,
  buildFourSlModeBattle,
  buildPatternKingsLeaderboard,
  buildPeriodBreakdowns,
  buildScaleOutComparison,
  computePortfolioSimulation,
  DashboardMoneyConfig,
} from '../dashboard/analyticsEngine';
import {
  describeRun,
  isBacktestSnapshot,
  runToSnapshot,
} from '../dashboard/dataSource';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

function makeStoredTrade(overrides: Partial<BacktestTrade> = {}): BacktestTrade {
  return {
    id: 'bt_1',
    boxId: 'box_1',
    boxName: 'M5_1',
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: 1_700_000_000_000,
    confirmTimeMs: 1_700_000_600_000,
    entryTimeMs: 1_700_001_200_000,
    waitBarsToEntry: 2,
    entryPrice: 2010,
    slPrice: 2005,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.8,
    tp1: 2015,
    tp2: 2020,
    tp3: 2025,
    tp4: 2030,
    tp1TimeMs: 1_700_001_800_000,
    tp2TimeMs: 1_700_002_400_000,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: 1_700_003_000_000,
    realizedR: 2,
    scaleOutAvgR: 1.25,
    smartScore: 60,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeName: 'M5 Origin(H4) BU',
    nodeTypeKey: 'M5 Origin(H4) BU',
    identity: {
      tf: '5m',
      tfTag: 'M5',
      roles: ['Origin'],
      lsRefTfTag: '',
      originRefTfTag: 'H4',
      dpRefTfTag: '',
      mouthParentTfTag: '',
      swapSourceRole: '',
      swapGeneration: 0,
      isBullish: true,
    },
    slModes: {
      fixed_pips: {
        mode: 'fixed_pips',
        slPrice: 2005,
        riskPrice: 5,
        riskPips: 50,
        hitTP: 2,
        isClosed: true,
        exitTimeMs: 1_700_003_000_000,
        exitPrice: 2015,
        standardR: 2,
        scaleOutHitTP: 2,
        scaleOutAvgR: 1.25,
        outcomeLabel: 'Win_1:2',
      },
      atr_buffer: {
        mode: 'atr_buffer',
        slPrice: 2005,
        riskPrice: 5,
        riskPips: 50,
        hitTP: 2,
        isClosed: true,
        exitTimeMs: 1_700_003_000_000,
        exitPrice: 2015,
        standardR: 2,
        scaleOutHitTP: 2,
        scaleOutAvgR: 1.25,
        outcomeLabel: 'Win_1:2',
      },
      pure_atr: {
        mode: 'pure_atr',
        slPrice: 2005,
        riskPrice: 5,
        riskPips: 50,
        hitTP: 2,
        isClosed: true,
        exitTimeMs: 1_700_003_000_000,
        exitPrice: 2015,
        standardR: 2,
        scaleOutHitTP: 2,
        scaleOutAvgR: 1.25,
        outcomeLabel: 'Win_1:2',
      },
      box_percent: {
        mode: 'box_percent',
        slPrice: 2005,
        riskPrice: 5,
        riskPips: 50,
        hitTP: 2,
        isClosed: true,
        exitTimeMs: 1_700_003_000_000,
        exitPrice: 2015,
        standardR: 2,
        scaleOutHitTP: 2,
        scaleOutAvgR: 1.25,
        outcomeLabel: 'Win_1:2',
      },
    },
    color: '#00e676',
    nodeKey: '5m|100|200',
    labelFirstSeenMs: 1_700_000_900_000,
    isOpen: false,
    dpBreakDir: null,
    mouthBreakDir: null,
    mouthParentTfTag: '',
    boxGeometry: {
      t1Ms: 1_700_000_000_000,
      t2Ms: 1_700_000_600_000,
      top: 2010,
      bottom: 2005,
      confirmationTimeMs: 1_700_000_600_000,
    },
    ...overrides,
  };
}

function makeRun(trades: BacktestTrade[], meta: Record<string, unknown> = {}): StoredRun {
  return {
    id: 'run_1',
    symbol: 'XAUUSD',
    fromMs: Date.UTC(2026, 7, 1),
    toMs: Date.UTC(2026, 10, 1),
    stepSec: 60,
    spreadPips: 0.8,
    htfAlignment: 'ny_close',
    tradesCount: trades.length,
    createdAtMs: Date.UTC(2026, 11, 1),
    meta: { settings: DEFAULT_FLAGPRO_SETTINGS, ...meta },
    trades,
  };
}

const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 100,
  lotSize: 0.04,
  pipValuePerStdLot: 10,
  commissionPerLot: 6,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

describe('dashboard dataSource conversion and backwards compatibility', () => {
  it('runToSnapshot exposes all trades and filters rejected ones out of trades', () => {
    const clean = makeStoredTrade({ id: 'bt_clean', rejectedByChartFilter: null });
    const rejected = makeStoredTrade({
      id: 'bt_rej',
      rejectedByChartFilter: 'ساعت کم‌نقدینگی',
    });
    const snap = runToSnapshot(makeRun([clean, rejected]));
    expect(snap.allEvaluatedTrades).toHaveLength(2);
    expect(snap.trades).toHaveLength(1);
    expect(snap.trades[0].id).toBe('bt_clean');
  });

  it('stats count closed trades only', () => {
    const w1 = makeStoredTrade({ id: 'w1', realizedR: 2, scaleOutAvgR: 1.25, isClosed: true, isOpen: false });
    const w2 = makeStoredTrade({ id: 'w2', realizedR: 1, scaleOutAvgR: 0.25, isClosed: true, isOpen: false });
    const l1 = makeStoredTrade({ id: 'l1', realizedR: -1, scaleOutAvgR: -1, hitTP: 0, isClosed: true, isOpen: false });
    const op = makeStoredTrade({ id: 'op', realizedR: 0, scaleOutAvgR: 0, hitTP: 0, isClosed: false, isOpen: true });

    const snap = runToSnapshot(makeRun([w1, w2, l1, op]));
    expect(snap.stats.wins).toBe(2);
    expect(snap.stats.losses).toBe(1);
    expect(snap.stats.openTrades).toBe(1);
    expect(snap.stats.winRate).toBe(66.7);
  });

  it('D-07: stats treat R = 0 as break-even (not a loss) and net R sums closed trades on the dashboard R', () => {
    const w = makeStoredTrade({ id: 'w', realizedR: 2, scaleOutAvgR: 1.25, isClosed: true, isOpen: false });
    const be = makeStoredTrade({ id: 'be', realizedR: 1, scaleOutAvgR: 0, hitTP: 1, isClosed: true, isOpen: false });
    const l = makeStoredTrade({ id: 'l', realizedR: -1, scaleOutAvgR: -1, hitTP: 0, isClosed: true, isOpen: false });
    const op = makeStoredTrade({ id: 'op', realizedR: 0, scaleOutAvgR: 0, hitTP: 0, isClosed: false, isOpen: true });

    const { stats } = runToSnapshot(makeRun([w, be, l, op]));
    expect(stats.wins).toBe(1);
    expect(stats.losses).toBe(1);
    expect(stats.openTrades).toBe(1);
    expect(stats.totalTrades).toBe(4);
    expect(stats.winRate).toBe(50);
    expect(stats.netR).toBe(0.25);
  });

  it('M-01/M-02: an open trade in profit is neither win nor net R; netR uses scaleOutAvgR', () => {
    const w = makeStoredTrade({ id: 'w', realizedR: 10, scaleOutAvgR: 2.5, isClosed: true, isOpen: false });
    const l = makeStoredTrade({ id: 'l', realizedR: -1, scaleOutAvgR: -1, hitTP: 0, isClosed: true, isOpen: false });
    const be = makeStoredTrade({ id: 'be', realizedR: 1, scaleOutAvgR: 0, isClosed: true, isOpen: false });
    const op = makeStoredTrade({ id: 'op', realizedR: 1, scaleOutAvgR: 1.2, hitTP: 1, isClosed: false, isOpen: true });
    const { stats } = runToSnapshot(makeRun([w, l, be, op]));
    expect(stats.wins).toBe(1);
    expect(stats.losses).toBe(1);
    expect(stats.openTrades).toBe(1);
    expect(stats.winRate).toBe(50);
    expect(stats.netR).toBe(1.5);
    expect(stats.totalTrades).toBe(4);
  });

  it('an old run without meta.settings, slModes or isOpen still converts', () => {
    const legacyRecord = {
      id: 'old_1',
      tf: '5m',
      tfTag: 'M5',
      isBuy: true,
      entryTimeMs: 1_700_001_000_000,
      entryPrice: 2000,
      slPrice: 1995,
      riskPips: 50,
      isClosed: false,
    } as unknown as BacktestTrade;

    const snap = runToSnapshot({
      id: 'run_old',
      symbol: 'XAUUSD',
      fromMs: 1000,
      toMs: 2000,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 1,
      createdAtMs: 3000,
      meta: {},
      trades: [legacyRecord],
    });

    expect(snap.activeSettings).toBeDefined();
    expect((snap.allEvaluatedTrades[0] as BacktestTrade).isOpen).toBe(true);
    expect(snap.allEvaluatedTrades[0].slModes).toBeUndefined();
  });

  it('every existing analytics function accepts the converted snapshot (with and without slModes/passport)', () => {
    const withFull = makeStoredTrade({ id: 'full_1' });
    const withoutExtras = makeStoredTrade({ id: 'partial_1' });
    delete (withoutExtras as Partial<BacktestTrade>).slModes;
    delete (withoutExtras as Partial<BacktestTrade>).passport;

    const snap = runToSnapshot(makeRun([withFull, withoutExtras], {}));
    const sim = computePortfolioSimulation(snap.allEvaluatedTrades, MONEY_CFG);
    expect(() => buildPatternKingsLeaderboard(sim.evaluatedTrades)).not.toThrow();
    expect(() => buildFourSlModeBattle(snap.allEvaluatedTrades, MONEY_CFG)).not.toThrow();
    expect(() => buildScaleOutComparison(snap.allEvaluatedTrades, MONEY_CFG)).not.toThrow();
    expect(() => buildAntiSlFilterAudit(snap.allEvaluatedTrades, MONEY_CFG)).not.toThrow();
    expect(() => buildPeriodBreakdowns(sim.evaluatedTrades)).not.toThrow();
    expect(() => buildChainAnalytics(sim.evaluatedTrades)).not.toThrow();
  });

  it('isBacktestSnapshot distinguishes the two sources', () => {
    const btSnap = runToSnapshot(makeRun([]));
    expect(isBacktestSnapshot(btSnap)).toBe(true);
    expect(isBacktestSnapshot({ ...btSnap, chartTf: '5m' })).toBe(false);
    expect(isBacktestSnapshot(null)).toBe(false);
  });

  it('describeRun formats dates in UTC and the trade count', () => {
    const run = makeRun([]);
    run.tradesCount = 1234;
    expect(describeRun(run)).toBe('XAUUSD · 2026-08-01 → 2026-11-01 · 1m · 1,234 معامله');
  });

  it('normalizeStoredTrade preserves tp5, tp6, tp5TimeMs, tp6TimeMs, mfeR, and mfeTimeMs', () => {
    const raw = makeStoredTrade({
      id: 'bt_tp6',
      tp5: 2040,
      tp6: 2060,
      tp5TimeMs: 1_700_004_000_000,
      tp6TimeMs: 1_700_005_000_000,
      mfeR: 10.8,
      mfeTimeMs: 1_700_005_100_000,
    });
    const snap = runToSnapshot(makeRun([raw]));
    const tr = snap.allEvaluatedTrades[0];
    expect(tr.tp5).toBe(2040);
    expect(tr.tp6).toBe(2060);
    expect(tr.tp5TimeMs).toBe(1_700_004_000_000);
    expect(tr.tp6TimeMs).toBe(1_700_005_000_000);
    expect(tr.mfeR).toBe(10.8);
    expect(tr.mfeTimeMs).toBe(1_700_005_100_000);
  });

  it('runToSnapshot clamps maxTimeMs to completedUntilMs on incomplete runs for accurate 70/30 splits', () => {
    const jan1 = Date.UTC(2026, 0, 1);
    const jul1 = Date.UTC(2026, 6, 1);
    const dec31 = Date.UTC(2026, 11, 31);

    const pausedRun: StoredRun = {
      ...makeRun([]),
      fromMs: jan1,
      toMs: dec31,
      status: 'paused',
      completedUntilMs: jul1,
      chunksDone: 6,
      chunksTotal: 12,
    };
    const partialSnap = runToSnapshot(pausedRun);
    expect(partialSnap.minTimeMs).toBe(jan1);
    expect(partialSnap.maxTimeMs).toBe(jul1);
    expect(describeRun(pausedRun)).toContain('ناتمام');

    const completedRun: StoredRun = {
      ...pausedRun,
      status: 'completed',
    };
    expect(runToSnapshot(completedRun).maxTimeMs).toBe(dec31);
  });
});
