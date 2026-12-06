import { describe, it, expect, vi } from 'vitest';
import {
  runWalkForwardValidation,
  FixedMarketFilter,
  ValidationLabConfig,
  DEFAULT_VALIDATION_LAB_CONFIG,
  DAY_MS,
} from '../dashboard/validationLab';
import { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import { OptimizerProfile } from '../dashboard/backtestAnalyzer';

vi.mock('../dashboard/backtestAnalyzer', async () => {
  const actual = await vi.importActual<typeof import('../dashboard/backtestAnalyzer')>(
    '../dashboard/backtestAnalyzer'
  );
  return {
    ...actual,
    extractStrategyCategories: vi.fn(),
    loadAnalyzerRules: vi.fn(() => ({
      excludeH4Plus: true,
      minSample: 2,
      minStopPips: 0,
      autoRunSmart: true,
      lockOptimizerToSelectedModels: false,
      preferredGoal: 'min_dd',
      risk: DEFAULT_RISK_THRESHOLDS,
    })),
  };
});
vi.mock('../dashboard/BacktestAnalyzerView', () => ({
  buildRuleFromProfile: vi.fn((prof: OptimizerProfile) => ({
    id: `rule_${prof.rank}`,
    label: 'rule',
    allowedTfs: ['M5'],
    allowedHours: [],
    side: prof.side,
    selectedZoneKeys: [...prof.selectedZoneKeys],
    grouping: 'exact',
    slMode: prof.slMode,
    exitModel: prof.exitModel,
    profileKeys: [`rule_${prof.rank}`],
  })),
}));

import { extractStrategyCategories } from '../dashboard/backtestAnalyzer';

const MIN = Date.UTC(2024, 0, 1);

function makeSetup(
  id: string,
  opts: {
    entryTimeMs: number;
    nodeTypeKey?: string;
    tfTag?: string;
    hour?: number;
    isBuy?: boolean;
    hitTP?: number;
    exitMs?: number;
  }
): SimulatedTradeSetup {
  const {
    entryTimeMs,
    nodeTypeKey = 'M5 ▲ Origin(H4)',
    tfTag = 'M5',
    hour = new Date(entryTimeMs).getUTCHours(),
    isBuy = true,
    hitTP = 2,
    exitMs = entryTimeMs + 600_000,
  } = opts;
  const modes: StopLossMode[] = ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'];
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of modes) {
    const o: SingleSlModeOutcome = {
      mode: m,
      slPrice: 1995,
      riskPrice: 5,
      riskPips: 50,
      hitTP,
      isClosed: true,
      exitTimeMs: exitMs,
      exitPrice: 2000,
      standardR: hitTP > 0 ? hitTP : -1,
      scaleOutHitTP: hitTP,
      scaleOutAvgR: hitTP > 0 ? 1.25 : -1,
      scaleOutClosed: true,
      scaleOutExitTimeMs: exitMs,
      beOnlyHitTP: hitTP,
      beOnlyClosed: true,
      beOnlyExitTimeMs: exitMs,
      outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
      tpTimes: [entryTimeMs + 600_000, entryTimeMs + 600_000, 0, 0, 0, 0],
    };
    slModes[m] = o;
  }
  return {
    id,
    boxId: `box_${id}`,
    boxName: `Box ${id}`,
    roleTag: isBuy ? 'Origin-BU' : 'LS-BE',
    conciseRole: 'Origin',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag,
    isBuy,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.8,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    hitTP,
    isClosed: true,
    exitTimeMs: exitMs,
    realizedR: hitTP > 0 ? 2 : -1,
    scaleOutAvgR: 1.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: nodeTypeKey,
    slModes,
    color: '#00e676',
  } as SimulatedTradeSetup;
}

const ZONE_A = 'M5 ▲ Origin(H4)';
const ZONE_C = 'M5 ▲ Flag(H1)';

const MARKET: FixedMarketFilter = {
  allowedTfs: ['M5'],
  allowedHours: [10],
  side: 'ALL',
  grouping: 'exact',
  slMode: 'fixed_pips',
  exitModel: 'fixed_2r',
};

const MONEY: DashboardMoneyConfig = {
  startingBalance: 200,
  lotSize: 0.01,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'fixed_2r',
};

function cfg(over: Partial<ValidationLabConfig> = {}): ValidationLabConfig {
  return {
    ...DEFAULT_VALIDATION_LAB_CONFIG,
    trainDays: 60,
    stepDays: 30,
    minTrainTrades: 2,
    minTrainPf: 1.05,
    ...over,
  };
}

/** 5 x 30-day months: zone A has 1 winner per month at hour 10; zone C exists only in Month 1. */
function makeFiveMonthPool(): SimulatedTradeSetup[] {
  const pool: SimulatedTradeSetup[] = [];
  for (let m = 0; m < 5; m++) {
    pool.push(
      makeSetup(`a${m}`, {
        entryTimeMs: MIN + (5 + m * 30) * DAY_MS + 10 * 3_600_000,
        nodeTypeKey: ZONE_A,
      })
    );
  }
  for (const d of [6, 11, 16]) {
    pool.push(
      makeSetup(`c${d}`, { entryTimeMs: MIN + d * DAY_MS + 10 * 3_600_000, nodeTypeKey: ZONE_C })
    );
  }
  return pool;
}

describe('runWalkForwardValidation insufficient_data', () => {
  it('returns insufficient_data cleanly when span < trainDays + stepDays', () => {
    const pool = makeFiveMonthPool();
    const res = runWalkForwardValidation({
      pool,
      minTimeMs: MIN,
      maxTimeMs: MIN + (60 + 30) * DAY_MS - 1,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg(),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.status).toBe('insufficient_data');
    expect(res.reasonFa).toBeTruthy();
    expect(res.rolling.steps).toHaveLength(0);
    expect(res.anchored.steps).toHaveLength(0);
    // no state mutation of the input pool
    expect(pool).toHaveLength(8);
    expect(pool.every((s) => s.entryTimeMs >= MIN)).toBe(true);
  });

  it('returns insufficient_data cleanly on empty pool', () => {
    const res = runWalkForwardValidation({
      pool: [],
      minTimeMs: MIN,
      maxTimeMs: MIN + 150 * DAY_MS,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg(),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.status).toBe('insufficient_data');
    expect(res.reasonFa).toBeTruthy();
    expect(res.rolling.steps).toHaveLength(0);
  });
});

describe('runWalkForwardValidation rolling vs anchored (5-month dataset)', () => {
  const pool = makeFiveMonthPool();
  const res = runWalkForwardValidation({
    pool,
    minTimeMs: MIN,
    maxTimeMs: MIN + 150 * DAY_MS,
    market: MARKET,
    moneyCfg: MONEY,
    config: cfg(),
    excludeH4Plus: true,
    riskThresholds: DEFAULT_RISK_THRESHOLDS,
  });

  it('produces 3 disjoint OOS steps for both series', () => {
    expect(res.status).toBe('ready');
    for (const kind of ['rolling', 'anchored'] as const) {
      const steps = res[kind].steps;
      expect(steps).toHaveLength(3);
      expect(res.oosStartMs).toBe(MIN + 60 * DAY_MS);
      expect(res.oosEndMs).toBe(MIN + 150 * DAY_MS);
      steps.forEach((s, i) => {
        expect(s.testStartMs).toBe(MIN + (60 + i * 30) * DAY_MS);
        expect(s.testEndMs).toBe(MIN + (90 + i * 30) * DAY_MS);
        if (i > 0) expect(s.testStartMs).toBeGreaterThanOrEqual(steps[i - 1].testEndMs);
      });
    }
  });

  it('rolling drops the Month-1-only zone once it leaves the 60d window; anchored retains it', () => {
    // step 0: both include ZONE_C (still inside the window/history)
    expect(res.rolling.steps[0].selectedZoneKeys).toContain(ZONE_C);
    expect(res.anchored.steps[0].selectedZoneKeys).toContain(ZONE_C);
    // steps 1-2: rolling train = [t-60d, t) no longer contains Month-1 trades
    expect(res.rolling.steps[1].selectedZoneKeys).not.toContain(ZONE_C);
    expect(res.rolling.steps[2].selectedZoneKeys).not.toContain(ZONE_C);
    // anchored train = [min, t) keeps it
    expect(res.anchored.steps[1].selectedZoneKeys).toContain(ZONE_C);
    expect(res.anchored.steps[2].selectedZoneKeys).toContain(ZONE_C);
    // zone A (present in every month) selected everywhere
    for (const s of res.rolling.steps) expect(s.selectedZoneKeys).toContain(ZONE_A);
    // each OOS step trades exactly the one zone-A winner → $10 (2R x 50 pips x $10 x 0.01)
    for (const s of res.rolling.steps) {
      expect(s.strategy.trades).toBe(1);
      expect(s.strategy.netMoney).toBeCloseTo(10, 6);
    }
  });

  it('stitches oosSim across steps once, matching the exact sum, fairly vs baselineSim', () => {
    const r = res.rolling;
    const sumStrat = r.steps.reduce((acc, s) => acc + s.strategy.netMoney, 0);
    expect(r.totalSteps).toBe(3);
    expect(r.oosSim.kpis.totalTrades).toBe(3);
    expect(r.oosSim.kpis.netProfit).toBeCloseTo(sumStrat, 6);
    expect(r.oosSim.kpis.netProfit).toBeCloseTo(30, 6);
    // baseline over the same [oosStartMs, oosEndMs) windows (all zones): the same 3 trades
    expect(res.baselineSim.kpis.totalTrades).toBe(3);
    const sumBase = r.steps.reduce((acc, s) => acc + s.baseline.netMoney, 0);
    expect(res.baselineSim.kpis.netProfit).toBeCloseTo(sumBase, 6);
    // anchored stitched matches too
    const sumA = res.anchored.steps.reduce((acc, s) => acc + s.strategy.netMoney, 0);
    expect(res.anchored.oosSim.kpis.netProfit).toBeCloseTo(sumA, 6);
    expect(res.summaryLinesFa.length).toBeGreaterThan(0);
  });
});

describe('boundary trade purge in walk-forward', () => {
  it('purges a training trade whose exit overlaps testStartMs and counts it in purgedCount', () => {
    const testStart = MIN + 60 * DAY_MS;
    const pool = [
      makeSetup('w1', { entryTimeMs: MIN + 5 * DAY_MS + 10 * 3_600_000, nodeTypeKey: ZONE_A }),
      makeSetup('w2', { entryTimeMs: MIN + 10 * DAY_MS + 10 * 3_600_000, nodeTypeKey: ZONE_A }),
      // still-open-style trade: entry before the test window, exit lands exactly on testStartMs
      makeSetup('boundary', {
        entryTimeMs: testStart - 3_600_000,
        nodeTypeKey: ZONE_C,
        exitMs: testStart,
        hitTP: 0,
      }),
      makeSetup('oos1', {
        entryTimeMs: testStart + 5 * DAY_MS + 10 * 3_600_000,
        nodeTypeKey: ZONE_A,
      }),
    ];
    const res = runWalkForwardValidation({
      pool,
      minTimeMs: MIN,
      maxTimeMs: MIN + 90 * DAY_MS,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg(),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.status).toBe('ready');
    expect(res.rolling.steps).toHaveLength(1);
    expect(res.rolling.steps[0].purgedCount).toBe(1);
    // only the in-window trade is OOS; the boundary trade must not leak into it
    expect(res.rolling.steps[0].strategy.trades).toBe(1);
    expect(res.rolling.oosSim.kpis.totalTrades).toBe(1);
    expect(res.rolling.totalPurged).toBe(1);
  });
});

describe('runWalkForwardValidation smart_analyzer per-trade specs', () => {
  it('stitched oosSim honors per-step swapped slMode/exitModel (exact sum match)', () => {
    vi.mocked(extractStrategyCategories).mockImplementation(() => ({
      low: [],
      medium: [
        {
          rank: 1,
          slMode: 'box_percent',
          exitModel: 'scale_out_be',
          allowedTfs: ['M5'],
          allowedHours: [10],
          side: 'ALL',
          selectedZoneKeys: [ZONE_A],
          accountWiped: false,
        } as OptimizerProfile,
      ],
      high: [],
      topProfit: [],
      totalWeeks: 1,
    }));
    const res = runWalkForwardValidation({
      pool: makeFiveMonthPool(),
      minTimeMs: MIN,
      maxTimeMs: MIN + 150 * DAY_MS,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({ selectionMode: 'smart_analyzer' }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.status).toBe('ready');
    const r = res.rolling;
    const sumStrat = r.steps.reduce((acc, s) => acc + s.strategy.netMoney, 0);
    // scale_out_be on this fixture yields 1.25R = $6.25 per trade (differs from fixed_2r $10)
    expect(r.steps[0].strategy.netMoney).toBeCloseTo(6.25, 6);
    // stitched sim must re-evaluate each OOS trade under its own step's swapped models
    expect(r.oosSim.kpis.netProfit).toBeCloseTo(sumStrat, 6);
    expect(r.oosSim.kpis.netProfit).not.toBeCloseTo(r.totalSteps * 10, 2);
    expect(r.oosSim.kpis.totalTrades).toBe(3);
  });
});
