import { describe, expect, it } from 'vitest';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import {
  extractStrategyCategories,
  extractTopStrategies,
  OptimizerDebug,
  OptimizerProfile,
  pickDefaultCategory,
  sortCategoryProfiles,
  StrategyCategories,
} from '../dashboard/backtestAnalyzer';
import { classifyRisk, DEFAULT_RISK_THRESHOLDS, RiskClass } from '../dashboard/riskClasses';
import {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
} from '../types';

function makeSlMode(
  mode: StopLossMode,
  hitTP: number,
  isClosed: boolean,
  exitTimeMs: number,
  riskPips = 10,
  maeR = 0.2,
  overrides: Partial<SingleSlModeOutcome> = {}
): SingleSlModeOutcome {
  const scaleOutAvgR =
    hitTP >= 4 ? 2.5 : hitTP === 3 ? 2.0 : hitTP === 2 ? 1.25 : hitTP === 1 ? 0.25 : isClosed ? -1 : 0;
  return {
    mode,
    slPrice: 1990,
    riskPrice: riskPips * 0.1,
    riskPips,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: hitTP > 0 ? 2010 : 1990,
    standardR: isClosed && hitTP < 4 ? -1 : hitTP === 4 ? 4 : 0,
    scaleOutHitTP: hitTP,
    scaleOutAvgR,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : isClosed ? 'Loss_SL' : 'Open_Trade',
    maeR,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: exitTimeMs,
    scaleOutMaeR: maeR,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: exitTimeMs,
    beOnlyMaeR: maeR,
    tpTimes: [
      hitTP >= 1 ? exitTimeMs : 0,
      hitTP >= 2 ? exitTimeMs : 0,
      hitTP >= 3 ? exitTimeMs : 0,
      hitTP >= 4 ? exitTimeMs : 0,
    ],
    maeBeforeTp: [0, 0, 0, 0],
    stoppedOut: isClosed && hitTP < 4,
    ...overrides,
  };
}

function makeSetup(opts: {
  id: string;
  tfTag?: 'M1' | 'M5' | 'M15' | 'H1' | 'H4';
  nodeTypeKey?: string;
  isBuy?: boolean;
  entryTimeMs: number;
  slModes: Record<StopLossMode, SingleSlModeOutcome>;
}): SimulatedTradeSetup {
  const tfMap = { M1: '1m', M5: '5m', M15: '15m', H1: '1h', H4: '4h' } as const;
  const tfTag = opts.tfTag ?? 'M5';
  const tf = tfMap[tfTag];
  const active = opts.slModes.atr_buffer;
  return {
    id: opts.id,
    boxId: `box_${opts.id}`,
    boxName: `Box ${opts.id}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf,
    tfTag,
    isBuy: opts.isBuy ?? true,
    boxStartTimeMs: opts.entryTimeMs - 600_000,
    confirmTimeMs: opts.entryTimeMs - 300_000,
    entryTimeMs: opts.entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: active.slPrice,
    risk: active.riskPrice,
    riskPips: active.riskPips,
    spreadPips: 1,
    tp1: 2010,
    tp2: 2020,
    tp3: 2030,
    tp4: 2040,
    tp1TimeMs: active.tpTimes?.[0] ?? 0,
    tp2TimeMs: active.tpTimes?.[1] ?? 0,
    tp3TimeMs: active.tpTimes?.[2] ?? 0,
    tp4TimeMs: active.tpTimes?.[3] ?? 0,
    hitTP: active.hitTP,
    isClosed: active.isClosed,
    exitTimeMs: active.exitTimeMs,
    realizedR: active.standardR,
    scaleOutAvgR: active.scaleOutAvgR,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: opts.nodeTypeKey ?? `${tfTag} Origin(H4) BU`,
    slModes: opts.slModes,
    color: '#38bdf8',
  };
}

const BASE_MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 100,
  lotSize: 0.04,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};


const WEEK1_MS = Date.UTC(2026, 0, 5); // a Monday
const DAY_MS = 86_400_000;

function allModes(
  entry: number,
  hitTP: number,
  isClosed: boolean
): Record<StopLossMode, SingleSlModeOutcome> {
  const out = {} as Record<StopLossMode, SingleSlModeOutcome>;
  for (const m of STOP_LOSS_MODES_ORDER) out[m] = makeSlMode(m, hitTP, isClosed, entry + 300_000);
  return out;
}

function tradeAt(
  id: string,
  week: number,
  dayOfWeek: number,
  hitTP: number,
  zone: 'A' | 'B',
  minute = 0
): SimulatedTradeSetup {
  const entry = WEEK1_MS + (week * 7 + dayOfWeek) * DAY_MS + 13 * 3_600_000 + minute * 60_000;
  return makeSetup({
    id,
    tfTag: zone === 'A' ? 'M5' : 'M15',
    nodeTypeKey: zone === 'A' ? 'M5 Origin(H4) BU' : 'M15 Origin(H4) BU',
    entryTimeMs: entry,
    slModes: allModes(entry, hitTP, true),
  });
}

/** Zone A: steady (win, win, loss, win every week). Zone B: lumpy (loss, loss, big win every week). */
function steadyAndLumpy(): SimulatedTradeSetup[] {
  const out: SimulatedTradeSetup[] = [];
  const aOutcomes = [1, 1, 0, 1];
  const bOutcomes = [0, 0, 4];
  for (let w = 0; w < 8; w++) {
    aOutcomes.forEach((hit, d) => out.push(tradeAt(`a_${w}_${d}`, w, d, hit, 'A')));
    bOutcomes.forEach((hit, d) => out.push(tradeAt(`b_${w}_${d}`, w, d, hit, 'B', 30)));
  }
  return out;
}

const BASE_PARAMS = {
  moneyCfg: BASE_MONEY_CFG,
  excludeH4AndAbove: true,
  minSample: 3,
  riskThresholds: DEFAULT_RISK_THRESHOLDS,
};

function run(setups: SimulatedTradeSetup[], extra: Record<string, unknown> = {}) {
  return extractStrategyCategories({ ...BASE_PARAMS, rawSetups: setups, ...extra });
}

describe('extractStrategyCategories', () => {
  it('is deterministic', () => {
    const s = steadyAndLumpy();
    expect(run(s)).toEqual(run(s));
  });

  it('every row obeys its category', () => {
    const c = run(steadyAndLumpy());
    for (const p of c.low) {
      expect(p.winRate).toBeGreaterThanOrEqual(60);
      expect(p.maxEquityDdPct).toBeLessThanOrEqual(5);
      expect(p.activeWeeks).toBeGreaterThanOrEqual(3);
      expect(p.riskClass).toBe('low');
    }
    for (const p of c.medium) expect(p.riskClass).toBe('medium');
    for (const p of c.high) expect(p.riskClass).toBe('high');
  });

  it('the steady zone is found as low risk', () => {
    const c = run(steadyAndLumpy());
    expect(c.low.length).toBeGreaterThan(0);
    for (const p of c.low) expect(p.selectedZoneKeys).toEqual(['M5 Origin(H4) BU']);
  });

  it('weekly fields are filled', () => {
    const c = run(steadyAndLumpy());
    expect(c.low[0].totalWeeks).toBe(8);
    expect(c.low[0].activeWeeks).toBe(8);
    expect(c.low[0].profitableWeeks).toBe(8);
    expect(c.low[0].profitableWeeksPct).toBe(100);
    expect(c.low[0].worstWeekMoney).toBeGreaterThan(0);
    expect(c.totalWeeks).toBe(8);
  });

  it('most profitable is ordered by money only', () => {
    const c = run(steadyAndLumpy());
    expect(c.topProfit.length).toBeGreaterThan(0);
    for (let i = 1; i < c.topProfit.length; i++) {
      expect(c.topProfit[i - 1].netProfit).toBeGreaterThanOrEqual(c.topProfit[i].netProfit);
    }
    for (const list of [c.low, c.medium, c.high]) {
      for (const p of list) expect(c.topProfit[0].netProfit).toBeGreaterThanOrEqual(p.netProfit);
    }
  });

  it('ranks restart per list', () => {
    const c = run(steadyAndLumpy());
    for (const list of [c.low, c.medium, c.high, c.topProfit]) {
      expect(list.map((p: OptimizerProfile) => p.rank)).toEqual(list.map((_, i) => i + 1));
    }
  });

  it('quota lists exist and stage 2 is not heavier', () => {
    const debug: OptimizerDebug = {};
    run(steadyAndLumpy(), { debug });
    expect(debug.stage1Lists?.byLowRisk?.length).toBeGreaterThan(0);
    for (const c of debug.stage1Lists!.byLowRisk!) expect(c.winRate).toBeGreaterThanOrEqual(60);
    expect(debug.stage2Candidates!.length).toBeLessThanOrEqual(105);
  });

  it('byMedRisk is a band: 50 <= win rate < 60, and shares no candidate with byLowRisk', () => {
    // Zone C: 9 trades a week, win, loss, win, loss, ... (5 of 9 = 55.6% win rate), TP2 wins keep it profitable on scale-out models, earning less than the steady zone.
    const setups = steadyAndLumpy();
    const cOutcomes = [2, 0, 2, 0, 2, 0, 2, 0, 2];
    for (let w = 0; w < 8; w++) {
      cOutcomes.forEach((hit, i) => {
        const day = i % 7;
        const entry = WEEK1_MS + (w * 7 + day) * DAY_MS + 8 * 3_600_000 + Math.floor(i / 7) * 3_600_000;
        setups.push(
          makeSetup({
            id: `c_${w}_${i}`,
            tfTag: 'M1',
            nodeTypeKey: 'M1 Band BU',
            entryTimeMs: entry,
            slModes: allModes(entry, hit, true),
          })
        );
      });
    }
    const debug: OptimizerDebug = {};
    run(setups, { debug });
    const med = debug.stage1Lists!.byMedRisk!;
    const low = debug.stage1Lists!.byLowRisk!;
    expect(med.length).toBeGreaterThan(0);
    for (const c of med) {
      expect(c.winRate).toBeGreaterThanOrEqual(50);
      expect(c.winRate).toBeLessThan(60);
    }
    const id = (c: (typeof med)[number]) =>
      [c.slMode, c.exitModel, c.sessionId, c.side, c.allowedTfs.join(','), c.selectedZoneKeys.join(',')].join('|');
    const lowIds = new Set(low.map(id));
    for (const c of med) expect(lowIds.has(id(c))).toBe(false);
  });

  it('limits move rows between categories', () => {
    const c = run(steadyAndLumpy(), {
      riskThresholds: { ...DEFAULT_RISK_THRESHOLDS, lowMinWinRate: 99, medMinWinRate: 99 },
    });
    expect(c.low).toEqual([]);
    expect(c.medium).toEqual([]);
    expect(c.high.length).toBeGreaterThan(0);
  });

  it('one active week is high risk', () => {
    const setups: SimulatedTradeSetup[] = [];
    for (let d = 0; d < 6; d++) setups.push(tradeAt(`w1_${d}`, 0, d, 2, 'A'));
    const c = run(setups);
    expect(c.low).toEqual([]);
    expect(c.medium).toEqual([]);
    expect(c.high.length).toBeGreaterThan(0);
    for (const p of c.high) {
      expect(p.activeWeeks).toBe(1);
      expect(p.totalWeeks).toBe(1);
    }
  });

  it('lists are ordered by their own rule', () => {
    const setups = steadyAndLumpy();
    for (let w = 0; w < 8; w++) {
      [2, 2, 0, 2].forEach((hit, d) => {
        const entry = WEEK1_MS + (w * 7 + d) * DAY_MS + 9 * 3_600_000 + 15 * 60_000;
        setups.push(
          makeSetup({
            id: `a2_${w}_${d}`,
            tfTag: 'M5',
            nodeTypeKey: 'M5 Steady2 BU',
            entryTimeMs: entry,
            slModes: allModes(entry, hit, true),
          })
        );
      });
    }
    const c = run(setups);
    const pctDesc = (list: OptimizerProfile[]) => {
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1].profitableWeeksPct;
        const b = list[i].profitableWeeksPct;
        if (b === null) continue;
        expect(a === null ? -1 : a).toBeGreaterThanOrEqual(b);
      }
    };
    const oosFirst = (list: OptimizerProfile[]) => {
      const flags = list.map((p) => (p.oosConsistent ? 1 : 0));
      expect(flags).toEqual([...flags].sort((x, y) => y - x));
    };
    expect(c.low.length).toBeGreaterThanOrEqual(2);
    oosFirst(c.low);
    for (const oos of [true, false]) pctDesc(c.low.filter((p) => p.oosConsistent === oos));
    oosFirst(c.medium);
    for (let i = 1; i < c.high.length; i++) {
      expect(c.high[i - 1].netProfit).toBeGreaterThanOrEqual(c.high[i].netProfit);
    }
  });

  it('topNPerCategory 1 gives one row with rank 1 per non-empty list', () => {
    const c = run(steadyAndLumpy(), { topNPerCategory: 1 });
    for (const list of [c.low, c.medium, c.high, c.topProfit]) {
      if (list.length === 0) continue;
      expect(list.length).toBe(1);
      expect(list[0].rank).toBe(1);
    }
    expect(c.low.length).toBe(1);
  });

  it('quota proof: a steady small zone among 40 bigger zones is found as low risk', () => {
    // 40 bigger zones (win, loss, win, loss) compete with one steady small zone (one small win a week).
    // Not provable against the old function: extractTopStrategies still returns this zone (index 18 of 20) in every
    // fixture tried, so only the new guarantee is asserted.
    const setups: SimulatedTradeSetup[] = [];
    const mkKey = (tf: 'M1' | 'M5' | 'M15', k: number) => `${tf} Zone${k} BU`;
    for (let k = 0; k < 40; k++) {
      const tf = (['M1', 'M5', 'M15'] as const)[k % 3];
      for (let w = 0; w < 8; w++) {
        [4, 0, 4, 0].forEach((hit, d) => {
          const entry = WEEK1_MS + (w * 7 + d) * DAY_MS + (1 + (k % 20)) * 3_600_000 + k * 60_000;
          setups.push(
            makeSetup({ id: `big_${k}_${w}_${d}`, tfTag: tf, nodeTypeKey: mkKey(tf, k), entryTimeMs: entry, slModes: allModes(entry, hit, true) })
          );
        });
      }
    }
    for (let w = 0; w < 8; w++) {
      for (let d = 0; d < 1; d++) {
        const entry = WEEK1_MS + (w * 7 + d) * DAY_MS + 22 * 3_600_000;
        setups.push(
          makeSetup({ id: `small_${w}_${d}`, tfTag: 'M5', nodeTypeKey: 'M5 Small BU', entryTimeMs: entry, slModes: allModes(entry, 1, true) })
        );
      }
    }
    const c = run(setups);
    const newHasSmall = c.low.some((p) => p.selectedZoneKeys.length === 1 && p.selectedZoneKeys[0] === 'M5 Small BU');
    expect(newHasSmall).toBe(true);
  });

  it('empty input', () => {
    expect(run([])).toEqual({ low: [], medium: [], high: [], topProfit: [], totalWeeks: 0 });
  });

  it('extractTopStrategies also fills the new fields', () => {
    const list = extractTopStrategies({
      rawSetups: steadyAndLumpy(),
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(list.length).toBeGreaterThan(0);
    for (const p of list) {
      expect(p.riskClass).toBeDefined();
      expect(p.totalWeeks).toBe(8);
    }
  });

  // M-04: extractTopStrategies used to ignore the user's risk limits (always the defaults).
  describe('extractTopStrategies risk limits', () => {
    const STRICT = {
      ...DEFAULT_RISK_THRESHOLDS,
      lowMinWinRate: 99,
      lowMaxEquityDdPct: 0.1,
      lowMinActiveWeeks: 8,
      medMinWinRate: 98,
      medMaxEquityDdPct: 0.2,
      medMinActiveWeeks: 8,
    };
    const topParams = () => ({
      rawSetups: steadyAndLumpy(),
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
      topN: 50,
    });

    it('without limits the result is the same as with the defaults', () => {
      expect(extractTopStrategies(topParams())).toEqual(
        extractTopStrategies({ ...topParams(), riskThresholds: DEFAULT_RISK_THRESHOLDS })
      );
    });

    it('riskClass of each profile follows the limits that were passed', () => {
      const byDefault = extractTopStrategies(topParams());
      expect(byDefault.some((p) => p.riskClass === 'low')).toBe(true);

      const strict = extractTopStrategies({ ...topParams(), riskThresholds: STRICT });
      expect(strict.length).toBeGreaterThan(0);
      for (const p of strict) {
        expect(p.riskClass).toBe(
          classifyRisk(
            {
              winRate: p.winRate,
              maxDdPct: p.maxEquityDdPct,
              activeWeeks: p.activeWeeks ?? 0,
              accountWiped: p.accountWiped,
            },
            STRICT
          )
        );
      }
      expect(strict.some((p) => p.riskClass === 'low')).toBe(false);
    });

    it('agrees with extractStrategyCategories for the same limits', () => {
      const cats = extractStrategyCategories({ ...topParams(), riskThresholds: STRICT });
      expect(cats.low).toEqual([]);
      const top = extractTopStrategies({ ...topParams(), riskThresholds: STRICT });
      const keyOf = (p: OptimizerProfile) =>
        [p.slMode, p.exitModel, p.side, p.allowedTfs.join(','), p.allowedHours.join(','), p.selectedZoneKeys.join('|')].join(';');
      const catClass = new Map<string, RiskClass | null>();
      for (const list of [cats.low, cats.medium, cats.high, cats.topProfit]) {
        for (const p of list) catClass.set(keyOf(p), p.riskClass);
      }
      let compared = 0;
      for (const p of top) {
        const c = catClass.get(keyOf(p));
        if (c !== undefined) {
          expect(p.riskClass).toBe(c);
          compared++;
        }
      }
      expect(compared).toBeGreaterThan(0);
    });
  });

  describe('high-risk thresholds and dollar drawdown limits', () => {
    it('excludes strategies below high-risk limits from high tab while keeping them in topProfit', () => {
      const c = run(steadyAndLumpy(), {
        riskThresholds: {
          ...DEFAULT_RISK_THRESHOLDS,
          lowMinWinRate: 90,
          medMinWinRate: 80,
          highMinWinRate: 50, // Zone B (33.3%) fails high, Zone A (75%) passes high
        },
      });
      expect(c.low).toEqual([]);
      expect(c.medium).toEqual([]);
      expect(c.high.length).toBeGreaterThan(0);
      for (const p of c.high) {
        expect(p.winRate).toBeGreaterThanOrEqual(50);
        expect(p.riskClass).toBe('high');
      }
      // Zone B (33.3% win rate) still appears in topProfit with riskClass === null
      const unclassedTop = c.topProfit.filter((p) => p.winRate < 50);
      expect(unclassedTop.length).toBeGreaterThan(0);
      for (const p of unclassedTop) expect(p.riskClass).toBeNull();
    });

    it('drops wiped-account strategies from high when highMaxEquityDdPct < 100 while keeping them in topProfit', () => {
      // Zone B alone with heavy lot (0.6 -> 1R = $60 on $100 start): 2 losses wipe the account (100% DD) before the 4R win recovers profit.
      const setups: SimulatedTradeSetup[] = [];
      for (let w = 0; w < 8; w++) {
        [0, 0, 4].forEach((hit, d) => setups.push(tradeAt(`wipe_${w}_${d}`, w, d, hit, 'B', 30)));
      }
      const bigMoneyCfg: DashboardMoneyConfig = { ...BASE_MONEY_CFG, lotSize: 0.6 };
      const c = extractStrategyCategories({
        rawSetups: setups,
        moneyCfg: bigMoneyCfg,
        excludeH4AndAbove: true,
        minSample: 3,
        riskThresholds: {
          ...DEFAULT_RISK_THRESHOLDS,
          lowMinWinRate: 95,
          medMinWinRate: 90,
          highMinWinRate: 20,
          highMaxEquityDdPct: 80,
        },
      });
      expect(c.high.some((p) => p.accountWiped)).toBe(false);
      expect(c.topProfit.some((p) => p.accountWiped && p.riskClass === null)).toBe(true);
    });

    it('classifies categories by dollar drawdown when ddUnit is usd', () => {
      const setups = steadyAndLumpy();
      // Zone A maxEquityDdMoney is small (~$4); Zone B is larger (~$8)
      const baseCats = run(setups);
      const zoneA = baseCats.low[0];
      expect(zoneA).toBeDefined();
      const capUsd = Number((zoneA.maxEquityDdMoney + 0.5).toFixed(2));
      const tightUsd = Number(Math.max(0.1, zoneA.maxEquityDdMoney - 0.5).toFixed(2));

      const passed = run(setups, {
        riskThresholds: {
          ...DEFAULT_RISK_THRESHOLDS,
          lowDdUnit: 'usd',
          lowMaxEquityDdPct: 0.1, // tiny pct would fail if pct were used
          lowMaxEquityDdMoney: capUsd,
          medDdUnit: 'usd',
          medMaxEquityDdMoney: capUsd * 2,
          highDdUnit: 'usd',
          highMaxEquityDdMoney: capUsd * 3,
        },
      });
      expect(passed.low.length).toBeGreaterThan(0);

      const failed = run(setups, {
        riskThresholds: {
          ...DEFAULT_RISK_THRESHOLDS,
          lowDdUnit: 'usd',
          lowMaxEquityDdPct: 100, // huge pct would pass if pct were used
          lowMaxEquityDdMoney: tightUsd,
          medDdUnit: 'usd',
          medMaxEquityDdMoney: tightUsd,
          highDdUnit: 'usd',
          highMaxEquityDdMoney: tightUsd,
        },
      });
      expect(failed.low.every((p) => p.maxEquityDdMoney <= tightUsd)).toBe(true);
      expect(failed.high.every((p) => p.maxEquityDdMoney <= tightUsd)).toBe(true);
    });
  });
});

function prof(over: Partial<OptimizerProfile>): OptimizerProfile {
  return {
    rank: 1,
    compositeScore: 0,
    netProfit: 0,
    activeWeeks: 0,
    profitableWeeksPct: null,
    worstWeekMoney: 0,
    ...over,
  } as OptimizerProfile;
}

function cats(sizes: [number, number, number, number]): StrategyCategories {
  const mk = (n: number) => Array.from({ length: n }, (_, i) => prof({ rank: i + 1 }));
  return { low: mk(sizes[0]), medium: mk(sizes[1]), high: mk(sizes[2]), topProfit: mk(sizes[3]), totalWeeks: 0 };
}

describe('pickDefaultCategory', () => {
  it('returns low when it has rows', () => {
    expect(pickDefaultCategory(cats([2, 1, 0, 3]))).toBe('low');
  });
  it('skips an empty low tab', () => {
    expect(pickDefaultCategory(cats([0, 1, 0, 3]))).toBe('medium');
  });
  it('returns null when all are empty', () => {
    expect(pickDefaultCategory(cats([0, 0, 0, 0]))).toBeNull();
  });
});

describe('sortCategoryProfiles', () => {
  it('weekly_consistency: pct desc, null last, then active weeks desc', () => {
    const list = [
      prof({ rank: 1, profitableWeeksPct: 50, activeWeeks: 4 }),
      prof({ rank: 2, profitableWeeksPct: null, activeWeeks: 0 }),
      prof({ rank: 3, profitableWeeksPct: 100, activeWeeks: 2 }),
      prof({ rank: 4, profitableWeeksPct: 100, activeWeeks: 6 }),
    ];
    expect(sortCategoryProfiles(list, 'weekly_consistency').map((p) => p.activeWeeks)).toEqual([6, 2, 4, 0]);
  });
  it('worst_week: least negative first', () => {
    const list = [-12, 3, -1].map((w, i) => prof({ rank: i + 1, worstWeekMoney: w }));
    expect(sortCategoryProfiles(list, 'worst_week').map((p) => p.worstWeekMoney)).toEqual([3, -1, -12]);
  });
  it('category_default: by rank, input not mutated', () => {
    const list = [3, 1, 2].map((r) => prof({ rank: r }));
    expect(sortCategoryProfiles(list, 'category_default').map((p) => p.rank)).toEqual([1, 2, 3]);
    expect(list.map((p) => p.rank)).toEqual([3, 1, 2]);
  });
  it('composite: stable in the last 30% first, then score, then rank', () => {
    const list = [
      prof({ rank: 1, compositeScore: 90, oosConsistent: false }),
      prof({ rank: 2, compositeScore: 50, oosConsistent: true }),
      prof({ rank: 3, compositeScore: 70, oosConsistent: true }),
      prof({ rank: 4, compositeScore: 70, oosConsistent: true }),
    ];
    expect(sortCategoryProfiles(list, 'composite').map((p) => p.rank)).toEqual([3, 4, 2, 1]);
  });
  it('net_profit still orders by net profit desc', () => {
    const list = [5, 20, 10].map((n, i) => prof({ rank: i + 1, netProfit: n }));
    expect(sortCategoryProfiles(list, 'net_profit').map((p) => p.netProfit)).toEqual([20, 10, 5]);
  });
});

describe('extractStrategyCategories deduplication & stage-1 diversity', () => {
  const scopeSig = (p: OptimizerProfile) =>
    `${p.side}|${p.allowedTfs.slice().sort().join(',')}|${p.allowedHours.slice().sort((a, b) => a - b).join(',')}|${p.selectedZoneKeys.slice().sort().join(',')}`;

  it('keeps at most one row per trade scope inside each category, picking the highest netProfit variant', () => {
    const setups: SimulatedTradeSetup[] = [];
    for (let w = 0; w < 6; w++) {
      [1, 1, 0, 1].forEach((hit, d) => {
        const entry = WEEK1_MS + (w * 7 + d) * DAY_MS + 13 * 3_600_000;
        const slModes: Record<StopLossMode, SingleSlModeOutcome> = {
          atr_buffer: makeSlMode('atr_buffer', hit ? 3 : 0, true, entry + 300_000, 12),
          fixed_pips: makeSlMode('fixed_pips', hit ? 1 : 0, true, entry + 300_000, 10),
          pure_atr: makeSlMode('pure_atr', hit ? 1 : 0, true, entry + 300_000, 8),
          box_percent: makeSlMode('box_percent', hit ? 2 : 0, true, entry + 300_000, 10),
        };
        setups.push(
          makeSetup({
            id: `dedup_${w}_${d}`,
            tfTag: 'M15',
            nodeTypeKey: 'M15 ▼ Swap1[Origin]',
            entryTimeMs: entry,
            slModes,
          })
        );
      });
    }
    const c = run(setups);
    for (const list of [c.low, c.medium, c.high, c.topProfit]) {
      const scopes = list.map(scopeSig);
      expect(new Set(scopes).size).toBe(scopes.length);
    }
    expect(c.low).toHaveLength(1);
    expect(c.low[0].slMode).toBe('atr_buffer');
    expect(c.low[0].exitModel).toBe('scale_25_tp1_75_tp3');
  });

  it('still deduplicates identical zone/session combos when minStopPips drops some trades on one SL mode', () => {
    const setups: SimulatedTradeSetup[] = [];
    for (let w = 0; w < 5; w++) {
      for (let d = 0; d < 4; d++) {
        const entry = WEEK1_MS + (w * 7 + d) * DAY_MS + 13 * 3_600_000;
        const hit = d === 3 ? 0 : 2;
        const smallBoxRisk = d < 2 ? 1.5 : 10;
        setups.push(
          makeSetup({
            id: `minstop_${w}_${d}`,
            tfTag: 'M15',
            nodeTypeKey: 'M15 ▼ MinStopTest',
            entryTimeMs: entry,
            slModes: {
              atr_buffer: makeSlMode('atr_buffer', hit, true, entry + 300_000, 10),
              box_percent: makeSlMode('box_percent', hit, true, entry + 300_000, smallBoxRisk),
              fixed_pips: makeSlMode('fixed_pips', hit, true, entry + 300_000, 10),
              pure_atr: makeSlMode('pure_atr', hit, true, entry + 300_000, 10),
            },
          })
        );
      }
    }
    const c = extractStrategyCategories({
      ...BASE_PARAMS,
      moneyCfg: { ...BASE_MONEY_CFG, minStopPips: 2.2 },
      rawSetups: setups,
    });
    expect(c.low).toHaveLength(1);
    expect(c.low[0].trades).toBe(20);
  });

  it('preserves low-risk winner in low tab while letting higher-profit high-risk variant win topProfit', () => {
    const setups: SimulatedTradeSetup[] = [];
    // 8 weeks * 4 trades/week = 32 trades:
    // fixed_pips: 24 wins (hitTP=1) + 8 losses => 75% WR, steady low DD -> low risk
    // pure_atr: 12 huge wins (hitTP=6 => 10R) + 20 losses => 37.5% WR, higher profit, high DD -> topProfit / high
    for (let w = 0; w < 8; w++) {
      for (let d = 0; d < 4; d++) {
        const entry = WEEK1_MS + (w * 7 + d) * DAY_MS + 13 * 3_600_000;
        const fixedHit = d === 3 ? 0 : 1;
        const pureHit = d === 0 || (d === 1 && w % 2 === 0) ? 6 : 0;
        setups.push(
          makeSetup({
            id: `cross_${w}_${d}`,
            tfTag: 'M5',
            nodeTypeKey: 'M5 SplitRisk BU',
            entryTimeMs: entry,
            slModes: {
              fixed_pips: makeSlMode('fixed_pips', fixedHit, true, entry + 300_000, 10, fixedHit ? 0.1 : 1),
              pure_atr: makeSlMode('pure_atr', pureHit, true, entry + 300_000, 10, pureHit ? 0.1 : 1, {
                standardR: pureHit === 6 ? 10 : -1,
                scaleOutAvgR: pureHit === 6 ? 3.4 : -1,
                beOnlyHitTP: pureHit,
              }),
              atr_buffer: makeSlMode('atr_buffer', fixedHit, true, entry + 300_000, 8, fixedHit ? 0.1 : 1),
              box_percent: makeSlMode('box_percent', fixedHit, true, entry + 300_000, 8, fixedHit ? 0.1 : 1),
            },
          })
        );
      }
    }
    const c = run(setups);
    expect(c.low).toHaveLength(1);
    expect(c.low[0].slMode).toBe('fixed_pips');
    expect(c.topProfit).toHaveLength(1);
    expect(c.topProfit[0].slMode).toBe('pure_atr');
    expect(c.topProfit[0].netProfit).toBeGreaterThan(c.low[0].netProfit);
  });

  it('stage-1 diversity keeps multiple distinct low-risk zones instead of letting one dominant zone fill all slots', () => {
    const setups: SimulatedTradeSetup[] = [];
    // One dominant low-risk zone (high riskPips=10 => max DD 4% <= 5%, huge profit on all SL/exit combos)
    for (let w = 0; w < 6; w++) {
      [4, 4, 4, 0].forEach((hit, d) => {
        const entry = WEEK1_MS + (w * 7 + d) * DAY_MS + 13 * 3_600_000;
        setups.push(
          makeSetup({
            id: `dom_${w}_${d}`,
            tfTag: 'M5',
            nodeTypeKey: 'M5 Dominant BU',
            entryTimeMs: entry,
            slModes: {
              atr_buffer: makeSlMode('atr_buffer', hit, true, entry + 300_000, 10),
              fixed_pips: makeSlMode('fixed_pips', hit, true, entry + 300_000, 9.5),
              pure_atr: makeSlMode('pure_atr', hit, true, entry + 300_000, 9),
              box_percent: makeSlMode('box_percent', hit, true, entry + 300_000, 8.5),
            },
          })
        );
      });
    }
    // 4 distinct smaller steady low-risk zones across separate TFs/hours (DD 2% <= 5%, smaller profit)
    const others: Array<{ tf: 'M1' | 'M15' | 'H1'; hour: number; name: string }> = [
      { tf: 'M1', hour: 5, name: 'M1 Steady0 BU' },
      { tf: 'M15', hour: 9, name: 'M15 Steady1 BU' },
      { tf: 'H1', hour: 17, name: 'H1 Steady2 BU' },
      { tf: 'M1', hour: 19, name: 'M1 Steady3 BU' },
    ];
    for (const o of others) {
      for (let w = 0; w < 6; w++) {
        [1, 1, 1, 0].forEach((hit, d) => {
          const entry = WEEK1_MS + (w * 7 + d) * DAY_MS + o.hour * 3_600_000;
          setups.push(
            makeSetup({
              id: `${o.name}_${w}_${d}`,
              tfTag: o.tf,
              nodeTypeKey: o.name,
              entryTimeMs: entry,
              slModes: allModes(entry, hit, true).atr_buffer
                ? {
                    atr_buffer: makeSlMode('atr_buffer', hit, true, entry + 300_000, 5),
                    fixed_pips: makeSlMode('fixed_pips', hit, true, entry + 300_000, 5),
                    pure_atr: makeSlMode('pure_atr', hit, true, entry + 300_000, 5),
                    box_percent: makeSlMode('box_percent', hit, true, entry + 300_000, 5),
                  }
                : allModes(entry, hit, true),
            })
          );
        });
      }
    }
    const debug: OptimizerDebug = {};
    const c = run(setups, { debug });
    const lowUniqueZones = new Set(c.low.map((p) => p.selectedZoneKeys.join(',')));
    expect(lowUniqueZones.size).toBeGreaterThanOrEqual(4);
    expect(c.low.length).toBe(lowUniqueZones.size);

    const countByScope = (arr: NonNullable<OptimizerDebug['stage1Lists']>['byScore']) => {
      const counts = new Map<string, number>();
      for (const item of arr) {
        const k = `${item.side}|${item.sessionId}|${item.selectedZoneKeys.join(',')}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      return Math.max(0, ...counts.values());
    };
    expect(countByScope(debug.stage1Lists!.byScore)).toBeLessThanOrEqual(1);
    expect(countByScope(debug.stage1Lists!.byProfit)).toBeLessThanOrEqual(1);
    expect(countByScope(debug.stage1Lists!.byLowRisk!)).toBeLessThanOrEqual(2);
  });
});
