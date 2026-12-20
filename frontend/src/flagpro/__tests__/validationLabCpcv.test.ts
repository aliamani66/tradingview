import { describe, it, expect } from 'vitest';
import {
  runCpcvValidation,
  runWalkForwardValidation,
  purgeTrainingSetupsMultiBlock,
  DEFAULT_VALIDATION_LAB_CONFIG,
  ValidationLabConfig,
  FixedMarketFilter,
  DAY_MS,
} from '../dashboard/validationLab';
import {
  BoxNodePassport,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
  ZoneFilterRule,
} from '../types';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';

const MIN = Date.UTC(2024, 0, 1);

const MARKET: FixedMarketFilter = {
  allowedTfs: ['M5'],
  allowedHours: [],
  side: 'ALL',
  grouping: 'exact',
  slMode: 'fixed_pips',
  exitModel: 'scale_out_be',
};

const MONEY: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.06,
  sizingMode: 'fixed_lot',
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'fixed_pips',
};

function makePassport(
  fractalParents?: Array<{ tfTag: string; role: string; aligned: boolean }>
): BoxNodePassport {
  return {
    fractalParents,
    reactions: [],
  } as unknown as BoxNodePassport;
}

function makeSetup(
  id: string,
  opts: {
    entryTimeMs: number;
    nodeTypeKey?: string;
    conciseRole?: string;
    isBuy?: boolean;
    hitTP?: number;
    exitMs?: number;
    slModeTP?: Partial<Record<StopLossMode, number>>;
    fractalParents?: Array<{ tfTag: string; role: string; aligned: boolean }>;
  }
): SimulatedTradeSetup {
  const {
    entryTimeMs,
    nodeTypeKey = 'M5 ▲ Origin(H4)',
    conciseRole = 'Origin',
    isBuy = true,
    hitTP = 2,
    exitMs = entryTimeMs + 3_600_000,
    slModeTP = {},
    fractalParents,
  } = opts;
  const modes: StopLossMode[] = ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'];
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of modes) {
    const tp = slModeTP[m] ?? hitTP;
    const isWin = tp > 0;
    const o: SingleSlModeOutcome = {
      mode: m,
      slPrice: 1995,
      riskPrice: 5,
      riskPips: 50,
      hitTP: tp,
      isClosed: true,
      exitTimeMs: exitMs,
      exitPrice: 2000,
      standardR: isWin ? tp : -1,
      scaleOutHitTP: tp,
      scaleOutAvgR: isWin ? 1.25 : -1,
      scaleOutClosed: true,
      scaleOutExitTimeMs: exitMs,
      beOnlyHitTP: tp,
      beOnlyClosed: true,
      beOnlyExitTimeMs: exitMs,
      outcomeLabel: isWin ? `Win_1:${tp}` : 'Loss_SL',
      tpTimes: [
        isWin ? exitMs - 500_000 : 0,
        tp >= 2 ? exitMs - 400_000 : 0,
        tp >= 3 ? exitMs - 300_000 : 0,
        tp >= 4 ? exitMs - 200_000 : 0,
        tp >= 5 ? exitMs - 100_000 : 0,
        tp >= 6 ? exitMs : 0,
      ],
    };
    slModes[m] = o;
  }
  return {
    id,
    boxId: `box_${id}`,
    boxName: `Box ${id}`,
    roleTag: isBuy ? `${conciseRole}-BU` : `${conciseRole}-BE`,
    conciseRole,
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.5,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: 0,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP,
    isClosed: true,
    exitTimeMs: exitMs,
    realizedR: hitTP > 0 ? 2 : -1,
    scaleOutAvgR: hitTP > 0 ? 1.25 : -1,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    color: '#26a69a',
    nodeTypeKey,
    passport: makePassport(fractalParents),
    slModes,
  };
}

function cfg(over: Partial<ValidationLabConfig> = {}): ValidationLabConfig {
  return {
    ...DEFAULT_VALIDATION_LAB_CONFIG,
    testKind: 'cpcv',
    evalTarget: 'discover_stable',
    kFolds: 6,
    embargoHours: 24,
    minTrainTrades: 6,
    minTrainPf: 1.05,
    stableMinSelectPct: 50,
    stableMinOosWinPct: 55,
    stableMinOosTrades: 4,
    maxStagnationDays: 0,
    stableMinProfitableMonthsPct: 0,
    ...over,
  };
}

describe('purgeTrainingSetupsMultiBlock', () => {
  it('purges train trades whose exit overlaps any test block and trades entering inside post-test embargo', () => {
    const b1Start = MIN + 30 * DAY_MS;
    const b1End = MIN + 60 * DAY_MS;
    const b2Start = MIN + 90 * DAY_MS;
    const b2End = MIN + 120 * DAY_MS;
    const embargoMs = 24 * 3_600_000;

    const cleanBefore = makeSetup('clean_before', {
      entryTimeMs: MIN + 10 * DAY_MS,
      exitMs: MIN + 10 * DAY_MS + 3_600_000,
    });
    const leakIntoB1 = makeSetup('leak_b1', {
      entryTimeMs: b1Start - 3_600_000,
      exitMs: b1Start + 1_800_000,
    });
    const insideEmbargoAfterB1 = makeSetup('embargo_b1', {
      entryTimeMs: b1End + 2 * 3_600_000,
      exitMs: b1End + 4 * 3_600_000,
    });
    const cleanMiddle = makeSetup('clean_mid', {
      entryTimeMs: b1End + 5 * DAY_MS,
      exitMs: b1End + 5 * DAY_MS + 3_600_000,
    });
    const inTestB2 = makeSetup('test_b2', {
      entryTimeMs: b2Start + DAY_MS,
      exitMs: b2Start + DAY_MS + 3_600_000,
    });

    const res = purgeTrainingSetupsMultiBlock({
      pool: [cleanBefore, leakIntoB1, insideEmbargoAfterB1, cleanMiddle, inTestB2],
      testBlocks: [
        { startMs: b1Start, endMs: b1End },
        { startMs: b2Start, endMs: b2End },
      ],
      embargoMs,
      checkAllModels: true,
      slMode: 'fixed_pips',
      exitModel: 'scale_out_be',
    });

    expect(res.test.map((t) => t.id)).toEqual(['test_b2']);
    expect(res.train.map((t) => t.id)).toEqual(['clean_before', 'clean_mid']);
    expect(res.purgedCount).toBe(2);
  });
});

describe('runCpcvValidation combinatorics & PBO classification', () => {
  it('generates C(6,2)=15 splits and 5 non-overlapping reconstructed full-timeline paths', () => {
    const pool: SimulatedTradeSetup[] = [];
    for (let b = 0; b < 6; b++) {
      const bStart = MIN + b * 30 * DAY_MS;
      for (let i = 0; i < 4; i++) {
        pool.push(
          makeSetup(`good_${b}_${i}`, {
            entryTimeMs: bStart + (2 + i * 5) * DAY_MS,
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            hitTP: 3,
          })
        );
        pool.push(
          makeSetup(`bad_${b}_${i}`, {
            entryTimeMs: bStart + (3 + i * 5) * DAY_MS,
            nodeTypeKey: 'M5 ▼ RS(M15)',
            conciseRole: 'RS',
            isBuy: false,
            hitTP: 0,
          })
        );
      }
    }

    const res = runCpcvValidation({
      pool,
      minTimeMs: MIN,
      maxTimeMs: MIN + 180 * DAY_MS - 1,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({ kFolds: 6 }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      evalTarget: 'discover_stable',
    });

    expect(res.status).toBe('ready');
    expect(res.totalSplits).toBe(15);
    expect(res.splits).toHaveLength(15);
    expect(res.paths).toHaveLength(5);
    for (const p of res.paths) {
      // Every path must cover all 6 blocks for the winning zone (6 * 4 = 24 trades)
      expect(p.sim.kpis.totalTrades).toBe(24);
      expect(p.sim.kpis.netProfit).toBeGreaterThan(0);
    }
    expect(res.profitablePaths).toBe(5);
    expect(res.pboPct).toBeLessThan(25);
    expect(res.pboVerdict).toBe('low_risk');
  });

  it('detects high PBO (> 45% high_risk) when random per-split lucky zones overfit IS and fail OOS', () => {
    const pool: SimulatedTradeSetup[] = [];
    // 6 blocks, 4 zones. In each block b, only zone (b % 4) wins big in most other blocks?
    // Construct inverse correlation: in any 4-block train split, one trap zone scores highest in train
    // by having huge wins ONLY inside blocks 0,1,2 and catastrophic losses in blocks 3,4,5,
    // while another trap does the reverse -> OOS degrades below median / negative on >50% splits.
    for (let b = 0; b < 6; b++) {
      const bStart = MIN + b * 30 * DAY_MS;
      for (let z = 0; z < 4; z++) {
        // Each zone wins strongly in 3 adjacent blocks and loses catastrophically in the other 3 blocks
        const winSet =
          z === 0 ? b < 3 :
          z === 1 ? b >= 3 :
          z === 2 ? (b % 2 === 0) :
                    (b % 2 === 1);
        for (let i = 0; i < 3; i++) {
          pool.push(
            makeSetup(`trap_${z}_${b}_${i}`, {
              entryTimeMs: bStart + (2 + z * 5 + i) * DAY_MS,
              nodeTypeKey: `M5 ▲ Flag_${z}`,
              conciseRole: 'Flag',
              hitTP: winSet ? 4 : 0,
            })
          );
        }
      }
    }

    const res = runCpcvValidation({
      pool,
      minTimeMs: MIN,
      maxTimeMs: MIN + 180 * DAY_MS - 1,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({ kFolds: 6, minTrainTrades: 6, minTrainPf: 1.0 }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      evalTarget: 'discover_stable',
    });

    expect(res.status).toBe('ready');
    expect(res.pboPct).toBeGreaterThan(45);
    expect(res.pboVerdict).toBe('high_risk');
  });
});

describe('Sub-chain discovery + 36-model optimization without look-ahead', () => {
  function buildSubChainPool(poisonFutureBlock6 = false): SimulatedTradeSetup[] {
    const pool: SimulatedTradeSetup[] = [];
    for (let b = 0; b < 6; b++) {
      const bStart = MIN + b * 30 * DAY_MS;
      for (let i = 0; i < 4; i++) {
        // M5 Flag inside aligned H1 parent: wins big ONLY on box_percent SL + TP3 runner!
        // On default fixed_pips SL it loses (hitTP: 0) -> proves 36-model per-candidate scan works!
        const hitOnBoxPct = poisonFutureBlock6 && b === 5 ? 0 : 4;
        pool.push(
          makeSetup(`sub_good_${b}_${i}`, {
            entryTimeMs: bStart + (2 + i * 5) * DAY_MS,
            nodeTypeKey: 'M5 ▲ Flag',
            conciseRole: 'Flag',
            fractalParents: [{ tfTag: 'H1', role: 'Origin-BU', aligned: true }],
            hitTP: 0,
            slModeTP: { box_percent: hitOnBoxPct, fixed_pips: 0, atr_buffer: 0, pure_atr: 0 },
          })
        );
        // Naked M5 Flag without aligned H1 parent: loses in ALL SL modes -> pulls base M5 Flag down!
        pool.push(
          makeSetup(`naked_bad_${b}_${i}`, {
            entryTimeMs: bStart + (3 + i * 5) * DAY_MS,
            nodeTypeKey: 'M5 ▲ Flag',
            conciseRole: 'Flag',
            fractalParents: [],
            hitTP: 0,
            slModeTP: { box_percent: 0, fixed_pips: 0, atr_buffer: 0, pure_atr: 0 },
          })
        );
      }
    }
    return pool;
  }

  it('discovers recurring nested sub-chain + best per-row (slMode, exitModel) with zero look-ahead', () => {
    const cleanPool = buildSubChainPool(false);
    const poisonedPool = buildSubChainPool(true);

    const wfClean = runWalkForwardValidation({
      pool: cleanPool,
      minTimeMs: MIN,
      maxTimeMs: MIN + 180 * DAY_MS - 1,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({
        testKind: 'walk_forward',
        evalTarget: 'discover_stable',
        lockSlExitModels: false,
        trainDays: 90,
        stepDays: 30,
        minTrainTrades: 6,
        stableMinOosTrades: 4,
      }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      evalTarget: 'discover_stable',
    });

    const wfPoisoned = runWalkForwardValidation({
      pool: poisonedPool,
      minTimeMs: MIN,
      maxTimeMs: MIN + 180 * DAY_MS - 1,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({
        testKind: 'walk_forward',
        evalTarget: 'discover_stable',
        lockSlExitModels: false,
        trainDays: 90,
        stepDays: 30,
        minTrainTrades: 6,
        stableMinOosTrades: 4,
      }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      evalTarget: 'discover_stable',
    });

    expect(wfClean.status).toBe('ready');
    // Look-ahead guard: step 0 trains on days [0, 90) and tests [90, 120), completely before poisoned block 5 [150, 180).
    // Its selections and SL/exit model must be strictly identical!
    expect(wfClean.rolling.steps[0].selectedZoneKeys).toEqual(
      wfPoisoned.rolling.steps[0].selectedZoneKeys
    );
    expect(wfClean.rolling.steps[0].strategy.netMoney).toBeCloseTo(
      wfPoisoned.rolling.steps[0].strategy.netMoney,
      6
    );

    const subRow = wfClean.rolling.stabilityRows.find((r) => Boolean(r.requiredMotif));
    expect(subRow).toBeDefined();
    expect(subRow!.status).toBe('stable');
    expect(subRow!.recommendedSlMode).toBe('box_percent');
    expect(subRow!.oosNetMoney).toBeGreaterThan(0);
    // Naked losing M5 Flag trades must NOT dilute the OOS count: 3 OOS steps * 4 sub-chain trades = 12
    expect(subRow!.oosTrades).toBe(12);
  });

  it('evaluates fixed active_basket rules across WF & CPCV without modification', () => {
    const pool = buildSubChainPool(false);
    const basketRule: ZoneFilterRule = {
      id: 'user_rule_1',
      label: 'سبد تست فلگ',
      allowedTfs: ['M5'],
      allowedHours: Array.from({ length: 24 }, (_, h) => h),
      side: 'ALL',
      selectedZoneKeys: ['M5 ▲ Flag'],
      grouping: 'exact',
      slMode: 'box_percent',
      exitModel: 'scale_25_tp1_75_tp3',
      requiredMotif: {
        id: 'P:H1:1',
        labelFa: 'داخل باکس هم‌جهت H1',
        parentConstraints: [{ tfTag: 'H1', aligned: true }],
      },
    };

    const wf = runWalkForwardValidation({
      pool,
      minTimeMs: MIN,
      maxTimeMs: MIN + 180 * DAY_MS - 1,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({
        testKind: 'walk_forward',
        evalTarget: 'active_basket',
        trainDays: 90,
        stepDays: 30,
        stableMinOosTrades: 4,
      }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      evalTarget: 'active_basket',
      basketRules: [basketRule],
    });

    expect(wf.status).toBe('ready');
    expect(wf.rolling.oosSim.kpis.totalTrades).toBe(12);
    expect(wf.rolling.oosSim.kpis.netProfit).toBeGreaterThan(0);

    const cpcv = runCpcvValidation({
      pool,
      minTimeMs: MIN,
      maxTimeMs: MIN + 180 * DAY_MS - 1,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({ evalTarget: 'active_basket', kFolds: 6 }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      evalTarget: 'active_basket',
      basketRules: [basketRule],
    });

    expect(cpcv.status).toBe('ready');
    expect(cpcv.paths).toHaveLength(5);
    expect(cpcv.profitablePaths).toBe(5);
    expect(cpcv.pboVerdict).toBe('low_risk');
  });

  it('N-27: rejects one-half lucky trap single zones via anti-luck shield while keeping selective 12-trade sub-chains when minTrainTrades=15', () => {
    const pool: SimulatedTradeSetup[] = [];
    // 150-day span: trainDays = 90 (days 0..90), stepDays = 30 (OOS days 90..120, 120..150)
    // 1) Trap single zone: wins huge ONLY in first 5 weeks (H1 of train) and loses in weeks 5..11 (H2 of train)
    // Overall train PF >= 1.15, H2 < 0 -> must be rejected by H1/H2 + CI95 shield!
    for (let w = 0; w < 12; w++) {
      const dayBase = w * 7 + 1;
      for (let j = 0; j < 2; j++) {
        const isFirstHalf = w < 5;
        pool.push(
          makeSetup(`trap_single_${w}_${j}`, {
            entryTimeMs: MIN + (dayBase + j) * DAY_MS,
            nodeTypeKey: 'M5 ▼ RS(M15)',
            conciseRole: 'RS',
            isBuy: false,
            hitTP: isFirstHalf ? 4 : 0,
          })
        );
      }
    }
    for (let d = 95; d < 145; d += 10) {
      pool.push(
        makeSetup(`trap_oos_${d}`, {
          entryTimeMs: MIN + d * DAY_MS,
          nodeTypeKey: 'M5 ▼ RS(M15)',
          conciseRole: 'RS',
          isBuy: false,
          hitTP: 0,
        })
      );
    }

    // 2) Selective sub-chain: 12 winning trades inside 90-day train (12 weeks, H1: 6 trades, H2: 6 trades) + 4 OOS wins.
    // Even with minTrainTrades = 15, sub-chain (12 >= subMinTotal=10) must still be discovered!
    for (let k = 0; k < 12; k++) {
      const day = 4 + k * 7; // days 4..81 across 12 distinct weeks inside [0..90)
      pool.push(
        makeSetup(`sub_selective_${k}`, {
          entryTimeMs: MIN + day * DAY_MS,
          nodeTypeKey: 'M5 ▲ Flag',
          conciseRole: 'Flag',
          fractalParents: [{ tfTag: 'H1', role: 'Origin-BU', aligned: true }],
          hitTP: 3,
        })
      );
      // Naked M5 Flag losing trades so uplift >= +0.15R
      pool.push(
        makeSetup(`naked_flag_loss_${k}`, {
          entryTimeMs: MIN + (day + 1) * DAY_MS,
          nodeTypeKey: 'M5 ▲ Flag',
          conciseRole: 'Flag',
          fractalParents: [],
          hitTP: 0,
        })
      );
    }
    for (let d = 95; d <= 140; d += 12) {
      pool.push(
        makeSetup(`sub_selective_oos_${d}`, {
          entryTimeMs: MIN + d * DAY_MS,
          nodeTypeKey: 'M5 ▲ Flag',
          conciseRole: 'Flag',
          fractalParents: [{ tfTag: 'H1', role: 'Origin-BU', aligned: true }],
          hitTP: 3,
        })
      );
    }

    const wf = runWalkForwardValidation({
      pool,
      minTimeMs: MIN,
      maxTimeMs: MIN + 150 * DAY_MS - 1,
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({
        testKind: 'walk_forward',
        evalTarget: 'discover_stable',
        trainDays: 90,
        stepDays: 30,
        minTrainTrades: 15,
        minTrainPf: 1.1,
        stableMinOosTrades: 2,
      }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      evalTarget: 'discover_stable',
    });

    expect(wf.status).toBe('ready');
    expect(wf.rolling.steps[0].selectedZoneKeys).not.toContain('M5 ▼ RS(M15)');
    const subRow = wf.rolling.stabilityRows.find((r) => Boolean(r.requiredMotif));
    expect(subRow).toBeDefined();
    expect(subRow!.oosNetMoney).toBeGreaterThan(0);
  });
});
