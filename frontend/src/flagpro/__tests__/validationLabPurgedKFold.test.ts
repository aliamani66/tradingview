import { describe, it, expect } from 'vitest';
import {
  runPurgedKFoldValidation,
  buildZoneStabilityRows,
  buildBasketRuleFromStableZones,
  FixedMarketFilter,
  ValidationLabConfig,
  DEFAULT_VALIDATION_LAB_CONFIG,
  DAY_MS,
  ValidationSliceRow,
  SliceEvalSummary,
} from '../dashboard/validationLab';
import { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';
import { DashboardMoneyConfig, EvaluatedMoneyTrade } from '../dashboard/analyticsEngine';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';

const MIN = Date.UTC(2024, 0, 1);

function makeSetup(
  id: string,
  opts: {
    entryTimeMs: number;
    nodeTypeKey?: string;
    tfTag?: string;
    isBuy?: boolean;
    hitTP?: number;
    exitMs?: number;
  }
): SimulatedTradeSetup {
  const {
    entryTimeMs,
    nodeTypeKey = 'M5 ▲ Origin(H4)',
    tfTag = 'M5',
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
    kFolds: 4,
    minTrainTrades: 2,
    minTrainPf: 1.05,
    ...over,
  };
}

/** 4 equal 30-day folds; zone A wins once per fold; a boundary trade leaks into fold 1's start. */
function makeFourFoldPool(): SimulatedTradeSetup[] {
  const pool: SimulatedTradeSetup[] = [];
  for (let m = 0; m < 4; m++) {
    pool.push(
      makeSetup(`a${m}`, {
        entryTimeMs: MIN + (5 + m * 30) * DAY_MS + 10 * 3_600_000,
        nodeTypeKey: ZONE_A,
      })
    );
  }
  // boundary: entry inside fold 0's test window, exit overlapping fold 1's start
  pool.push(
    makeSetup('boundary', {
      entryTimeMs: MIN + 25 * DAY_MS + 10 * 3_600_000,
      nodeTypeKey: ZONE_C,
      exitMs: MIN + 30 * DAY_MS + 3_600_000,
      hitTP: 0,
    })
  );
  return pool;
}

describe('runPurgedKFoldValidation (4 folds, 120 days)', () => {
  const pool = makeFourFoldPool();
  const res = runPurgedKFoldValidation({
    pool,
    minTimeMs: MIN,
    maxTimeMs: MIN + 120 * DAY_MS - 1,
    market: MARKET,
    moneyCfg: MONEY,
    config: cfg({ stableMinOosTrades: 1 }),
    excludeH4Plus: true,
    riskThresholds: DEFAULT_RISK_THRESHOLDS,
  });

  it('splits [min, max+1) into kFolds equal disjoint OOS slices', () => {
    expect(res.status).toBe('ready');
    expect(res.folds).toHaveLength(4);
    res.folds.forEach((f, i) => {
      expect(f.testStartMs).toBe(MIN + i * 30 * DAY_MS);
      expect(f.testEndMs).toBe(MIN + (i + 1) * 30 * DAY_MS);
      if (i > 0) expect(f.testStartMs).toBeGreaterThanOrEqual(res.folds[i - 1].testEndMs);
    });
    expect(res.folds[3].testEndMs).toBe(MIN + 120 * DAY_MS);
  });

  it('purges the boundary-overlapping trade in fold 1 and counts it', () => {
    expect(res.folds[1].purgedCount).toBe(1);
    expect(res.totalPurged).toBeGreaterThanOrEqual(1);
    // fold 1 OOS is only its own zone-A trade — the boundary trade must not leak in
    expect(res.folds[1].strategy.trades).toBe(1);
  });

  it('aggregates non-overlapping OOS results across all K folds', () => {
    expect(res.totalFolds).toBe(4);
    expect(res.profitableFolds).toBe(4);
    const sumStrat = res.folds.reduce((acc, f) => acc + f.strategy.netMoney, 0);
    expect(res.oosSim.kpis.totalTrades).toBe(4);
    expect(res.oosSim.kpis.netProfit).toBeCloseTo(sumStrat, 6);
    expect(res.oosSim.kpis.netProfit).toBeCloseTo(40, 6);
    // baseline is all-zones: fold 0's test also contains the boundary trade → 5 trades
    expect(res.baselineSim.kpis.totalTrades).toBe(5);
    const sumBase = res.folds.reduce((acc, f) => acc + f.baseline.netMoney, 0);
    expect(res.baselineSim.kpis.netProfit).toBeCloseTo(sumBase, 6);
    expect(res.summaryLinesFa.length).toBeGreaterThan(0);
  });

  it('builds stability rows and stable basket keys across folds', () => {
    expect(res.stabilityRows).toHaveLength(1);
    expect(res.stabilityRows[0].zoneKey).toBe(ZONE_A);
    expect(res.stabilityRows[0].selectedCount).toBe(4);
    expect(res.stableZoneKeys).toContain(ZONE_A);
  });
});

// --- hand-built slices for buildZoneStabilityRows ---

function sliceSummary(
  entries: { setupId: string; zoneKey: string; netMoney: number }[]
): SliceEvalSummary {
  const evaluatedTrades = entries.map((e) => {
    const setup = makeSetup(e.setupId, { entryTimeMs: MIN, nodeTypeKey: e.zoneKey, hitTP: e.netMoney > 0 ? 2 : 0 });
    return {
      setup,
      effectiveR: e.netMoney > 0 ? 2 : -1,
      riskPips: 50,
      riskMoney: 5,
      grossMoney: e.netMoney,
      commissionMoney: 0,
      netMoney: e.netMoney,
      isWin: e.netMoney > 0,
      hitTP: e.netMoney > 0 ? 2 : 0,
    } as EvaluatedMoneyTrade;
  });
  const setupToZoneKey = new Map(entries.map((e) => [e.setupId, e.zoneKey]));
  const trades = entries.length;
  const wins = entries.filter((e) => e.netMoney > 0).length;
  const netMoney = entries.reduce((a, e) => a + e.netMoney, 0);
  return {
    trades,
    wins,
    losses: trades - wins,
    winRate: trades ? (100 * wins) / trades : 0,
    profitFactor: trades - wins === 0 ? Infinity : 0,
    netMoney,
    maxDdPct: 0,
    evaluatedTrades,
    setupToZoneKey,
  };
}

function makeSlice(
  index: number,
  selectedZoneKeys: string[],
  entries: { setupId: string; zoneKey: string; netMoney: number }[]
): ValidationSliceRow {
  const stepMs = 30 * DAY_MS;
  return {
    index,
    label: `${index + 1}`,
    trainStartMs: MIN + index * stepMs,
    trainEndMs: MIN + (index + 1) * stepMs,
    testStartMs: MIN + index * stepMs,
    testEndMs: MIN + (index + 1) * stepMs,
    trainTrades: 10,
    purgedCount: 0,
    selectedZoneKeys,
    strategy: sliceSummary(entries),
    baseline: sliceSummary([]),
    lowSample: false,
  };
}

describe('buildZoneStabilityRows', () => {
  it('excludes 0-trade OOS slices from activeSelectedOosCount (2 active +money → 100%, not 50%)', () => {
    // zone A selected in all 4 slices but traded only in slices 0 and 1, +money both times
    const slices = [
      makeSlice(0, [ZONE_A], [{ setupId: 'a0', zoneKey: ZONE_A, netMoney: 10 }]),
      makeSlice(1, [ZONE_A], [{ setupId: 'a1', zoneKey: ZONE_A, netMoney: 10 }]),
      makeSlice(2, [ZONE_A], []),
      makeSlice(3, [ZONE_A], []),
    ];
    const rows = buildZoneStabilityRows(slices, cfg({ stableMinOosTrades: 1 }));
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.selectedCount).toBe(4);
    expect(r.totalSlices).toBe(4);
    expect(r.selectedPct).toBe(100);
    expect(r.activeSelectedOosCount).toBe(2);
    expect(r.profitableOosCount).toBe(2);
    expect(r.oosWinSlicesPct).toBe(100);
    expect(r.oosTrades).toBe(2);
    expect(r.oosWinRate).toBe(100);
    expect(r.oosNetMoney).toBeCloseTo(20, 6);
    expect(r.status).toBe('stable');
  });

  it('unstable when activeSelectedOosCount < 2 (selected in only 1 slice)', () => {
    const slices = [
      makeSlice(0, [ZONE_A], [{ setupId: 'a0', zoneKey: ZONE_A, netMoney: 10 }]),
      makeSlice(1, [], []),
      makeSlice(2, [], []),
      makeSlice(3, [], []),
    ];
    const rows = buildZoneStabilityRows(slices, cfg({ stableMinOosTrades: 1 }));
    expect(rows[0].status).toBe('unstable');
    expect(rows[0].activeSelectedOosCount).toBe(1);
  });

  it('enforces oosTrades >= config.stableMinOosTrades (default 5)', () => {
    const slices = [
      makeSlice(0, [ZONE_A], [{ setupId: 'a0', zoneKey: ZONE_A, netMoney: 10 }]),
      makeSlice(1, [ZONE_A], [{ setupId: 'a1', zoneKey: ZONE_A, netMoney: 10 }]),
      makeSlice(2, [ZONE_A], [{ setupId: 'a2', zoneKey: ZONE_A, netMoney: 10 }]),
      makeSlice(3, [ZONE_A], []),
    ];
    const rows = buildZoneStabilityRows(slices, cfg()); // default stableMinOosTrades = 5
    expect(rows[0].activeSelectedOosCount).toBe(3);
    expect(rows[0].oosTrades).toBe(3);
    expect(rows[0].status).toBe('unstable');
  });

  it('mixed when sample gates pass but win-slice pct is below threshold', () => {
    const slices = [
      makeSlice(0, [ZONE_A, ZONE_C], [
        { setupId: 'a0', zoneKey: ZONE_A, netMoney: 10 },
        { setupId: 'c0', zoneKey: ZONE_C, netMoney: 10 },
      ]),
      makeSlice(1, [ZONE_A, ZONE_C], [
        { setupId: 'a1', zoneKey: ZONE_A, netMoney: 10 },
        { setupId: 'c1', zoneKey: ZONE_C, netMoney: -5 },
      ]),
    ];
    const rows = buildZoneStabilityRows(
      slices,
      cfg({ stableMinOosTrades: 2, stableMinOosWinPct: 60 })
    );
    const byKey = new Map(rows.map((r) => [r.zoneKey, r]));
    expect(byKey.get(ZONE_A)?.status).toBe('stable'); // 2/2 profitable = 100%
    expect(byKey.get(ZONE_C)?.status).toBe('mixed'); // 1/2 profitable = 50% < 60%
    expect(byKey.get(ZONE_C)?.oosWinSlicesPct).toBe(50);
  });
});

describe('buildBasketRuleFromStableZones', () => {
  it('builds a valid ZoneFilterRule matching the market filter and stable keys', () => {
    const rule = buildBasketRuleFromStableZones({
      stableZoneKeys: [ZONE_A, ZONE_C],
      market: MARKET,
      sourceLabel: 'سبد پایدار',
    });
    expect(rule).not.toBeNull();
    expect(rule!.selectedZoneKeys).toEqual([ZONE_A, ZONE_C]);
    expect(rule!.allowedTfs).toEqual(MARKET.allowedTfs);
    expect(rule!.allowedHours).toEqual(MARKET.allowedHours);
    expect(rule!.side).toBe(MARKET.side);
    expect(rule!.grouping).toBe(MARKET.grouping);
    expect(rule!.slMode).toBe(MARKET.slMode);
    expect(rule!.exitModel).toBe(MARKET.exitModel);
    expect(rule!.label).toBe('سبد پایدار');
    expect(rule!.id.length).toBeGreaterThan(0);
  });

  it('returns null when stableZoneKeys is empty', () => {
    expect(
      buildBasketRuleFromStableZones({ stableZoneKeys: [], market: MARKET, sourceLabel: 'x' })
    ).toBeNull();
  });
});

describe('runPurgedKFoldValidation degenerate inputs', () => {
  it('returns empty status cleanly on an empty pool', () => {
    const res = runPurgedKFoldValidation({
      pool: [],
      minTimeMs: MIN,
      maxTimeMs: MIN + 120 * DAY_MS,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg(),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.status).toBe('empty');
    expect(res.reasonFa).toBeTruthy();
    expect(res.folds).toHaveLength(0);
  });

  it('returns insufficient_data cleanly when maxTimeMs <= minTimeMs', () => {
    const res = runPurgedKFoldValidation({
      pool: makeFourFoldPool(),
      minTimeMs: MIN,
      maxTimeMs: MIN,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg(),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.status).toBe('insufficient_data');
    expect(res.reasonFa).toBeTruthy();
    expect(res.folds).toHaveLength(0);
  });
});
