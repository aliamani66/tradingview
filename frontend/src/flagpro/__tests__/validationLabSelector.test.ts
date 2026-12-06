import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  selectSliceStrategy,
  evaluateSliceFilter,
  FixedMarketFilter,
  DEFAULT_VALIDATION_LAB_CONFIG,
  ValidationLabConfig,
} from '../dashboard/validationLab';
import { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode, ZoneFilterFields } from '../types';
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
      minSample: 4,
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

function makeSetup(
  id: string,
  opts: {
    hour?: number;
    tfTag?: string;
    nodeTypeKey?: string;
    isBuy?: boolean;
    hitTP?: number;
    isClosed?: boolean;
    exitTimeMs?: number;
  } = {}
): SimulatedTradeSetup {
  const {
    hour = 10,
    tfTag = 'M5',
    nodeTypeKey = 'M5 Origin(H4) BU',
    isBuy = true,
    hitTP = 2,
    isClosed = true,
    exitTimeMs = 0,
  } = opts;
  const entryTimeMs = Date.UTC(2024, 0, 1, hour, 0, 0);
  const modes: StopLossMode[] = ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'];
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of modes) {
    const o: SingleSlModeOutcome = {
      mode: m,
      slPrice: 1995,
      riskPrice: 5,
      riskPips: 50,
      hitTP,
      isClosed,
      exitTimeMs: exitTimeMs || entryTimeMs + 600_000,
      exitPrice: 2000,
      standardR: hitTP > 0 ? hitTP : -1,
      scaleOutHitTP: hitTP,
      scaleOutAvgR: isClosed ? (hitTP > 0 ? 1 : -1) : 0,
      scaleOutClosed: isClosed,
      scaleOutExitTimeMs: exitTimeMs || entryTimeMs + 600_000,
      beOnlyHitTP: hitTP,
      beOnlyClosed: isClosed,
      beOnlyExitTimeMs: exitTimeMs || entryTimeMs + 600_000,
      outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : isClosed ? 'Loss_SL' : 'Open_Trade',
      tpTimes: [entryTimeMs + 600_000, entryTimeMs + 600_000, 0, 0, 0, 0],
    };
    slModes[m] = o;
  }
  return {
    id,
    boxId: `box_${id}`,
    boxName: `Box ${id}`,
    roleTag: isBuy ? 'Origin-BU' : 'LS-BE',
    conciseRole: isBuy ? 'Origin' : 'LS',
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
    isClosed,
    exitTimeMs: exitTimeMs || entryTimeMs + 600_000,
    realizedR: hitTP > 0 ? 2 : -1,
    scaleOutAvgR: 1.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey,
    slModes,
    color: '#00e676',
  } as SimulatedTradeSetup;
}

const MARKET: FixedMarketFilter = {
  allowedTfs: ['M5'],
  allowedHours: [10, 11],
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
  return { ...DEFAULT_VALIDATION_LAB_CONFIG, minTrainTrades: 2, minTrainPf: 1.1, ...over };
}

const ZONE_A = 'M5 Origin(H4) BU';
const ZONE_B = 'M5 LS(H4) BE';

function makeTrainPool() {
  // zone A: 3 winning trades (qualifies), 1 extra at a disallowed hour
  const a = [1, 2, 3].map((i) =>
    makeSetup(`a${i}`, { hour: 10, nodeTypeKey: ZONE_A, hitTP: 2 })
  );
  const aOffHour = makeSetup('a_off', { hour: 20, nodeTypeKey: ZONE_A, hitTP: 2 });
  // zone B: 3 losing trades (pf/net fail)
  const b = [1, 2, 3].map((i) =>
    makeSetup(`b${i}`, { hour: 10, nodeTypeKey: ZONE_B, isBuy: false, hitTP: 0 })
  );
  // zone C: 1 winning trade (below minTrainTrades)
  const c = makeSetup('c1', { hour: 11, nodeTypeKey: 'M5 Flag(H1) BU', hitTP: 2 });
  // other TF: excluded by allowedTfs
  const otherTf = makeSetup('h1t', { hour: 10, tfTag: 'H1', nodeTypeKey: 'H1 Flag(H4) BU', hitTP: 2 });
  return [...a, aOffHour, ...b, c, otherTf];
}

describe('selectSliceStrategy pure_zones', () => {
  it('selects only zones meeting total/pf/net thresholds under the market filter', () => {
    const res = selectSliceStrategy({
      trainPool: makeTrainPool(),
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg(),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.selectedZoneKeys).toEqual([ZONE_A]);
    expect(res.filter).not.toBeNull();
    expect(res.filter!.selectedZoneKeys).toEqual([ZONE_A]);
    expect(res.filter!.allowedTfs).toEqual(['M5']);
    expect(res.filter!.allowedHours).toEqual([10, 11]);
    expect(res.filter!.side).toBe('ALL');
    expect(res.filter!.grouping).toBe('exact');
    expect(res.effectiveSlMode).toBe('fixed_pips');
    expect(res.effectiveExitModel).toBe('fixed_2r');
  });

  it('side filter: SELL market drops the BUY-only zone → no fallback to all zones', () => {
    const res = selectSliceStrategy({
      trainPool: makeTrainPool(),
      market: { ...MARKET, side: 'SELL' },
      moneyCfg: MONEY,
      config: cfg(),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.selectedZoneKeys).toEqual([]);
    expect(res.filter).toBeNull();
  });
});

describe('evaluateSliceFilter', () => {
  it('null filter → 0 trades, $0 netMoney, never falls back to all zones', () => {
    const s = evaluateSliceFilter({
      testPool: makeTrainPool(),
      filter: null,
      market: MARKET,
      moneyCfg: MONEY,
      slMode: 'fixed_pips',
      exitModel: 'fixed_2r',
    });
    expect(s.trades).toBe(0);
    expect(s.netMoney).toBe(0);
    expect(s.evaluatedTrades).toEqual([]);
    expect(s.setupToZoneKey.size).toBe(0);
    expect(s.wins).toBe(0);
    expect(s.losses).toBe(0);
  });

  it('non-null filter → market+zone filtered summary via computePortfolioSimulation', () => {
    const testPool = [
      makeSetup('w1', { hour: 10, nodeTypeKey: ZONE_A, hitTP: 2 }),
      makeSetup('w2', { hour: 11, nodeTypeKey: ZONE_A, hitTP: 2 }),
      makeSetup('off_hour', { hour: 20, nodeTypeKey: ZONE_A, hitTP: 2 }),
      makeSetup('l1', { hour: 10, nodeTypeKey: ZONE_B, isBuy: false, hitTP: 0 }),
    ];
    const filter: ZoneFilterFields = {
      allowedTfs: ['M5'],
      allowedHours: [10, 11],
      side: 'ALL',
      selectedZoneKeys: [ZONE_A],
      grouping: 'exact',
    };
    const s = evaluateSliceFilter({
      testPool,
      filter,
      market: MARKET,
      moneyCfg: MONEY,
      slMode: 'fixed_pips',
      exitModel: 'fixed_2r',
    });
    expect(s.trades).toBe(2);
    expect(s.wins).toBe(2);
    expect(s.losses).toBe(0);
    expect(s.winRate).toBe(100);
    expect(s.profitFactor).toBeGreaterThan(1.1);
    // each win = 2R x 50 pips x $10 x 0.01 = $10
    expect(s.netMoney).toBeCloseTo(20, 6);
    expect(s.maxDdPct).toBeGreaterThanOrEqual(0);
    expect(s.evaluatedTrades).toHaveLength(2);
    expect([...s.setupToZoneKey.values()]).toEqual([ZONE_A, ZONE_A]);
    expect(s.setupToZoneKey.get('w1')).toBe(ZONE_A);
  });

  it('empty selectedZoneKeys (baseline style) evaluates all market-matching trades', () => {
    const testPool = [
      makeSetup('w1', { hour: 10, nodeTypeKey: ZONE_A, hitTP: 2 }),
      makeSetup('l1', { hour: 10, nodeTypeKey: ZONE_B, isBuy: false, hitTP: 0 }),
    ];
    const filter: ZoneFilterFields = {
      allowedTfs: ['M5'],
      allowedHours: [10, 11],
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
    };
    const s = evaluateSliceFilter({
      testPool,
      filter,
      market: MARKET,
      moneyCfg: MONEY,
      slMode: 'fixed_pips',
      exitModel: 'fixed_2r',
    });
    expect(s.trades).toBe(2);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.setupToZoneKey.get('l1')).toBe(ZONE_B);
  });
});

describe('selectSliceStrategy smart_analyzer', () => {
  beforeEach(() => {
    vi.mocked(extractStrategyCategories).mockReset();
  });

  function wipeProfile(): OptimizerProfile {
    return {
      rank: 1,
      slMode: 'atr_buffer',
      exitModel: 'fixed_2r',
      allowedTfs: ['M5'],
      allowedHours: [10],
      side: 'ALL',
      selectedZoneKeys: ['WIPED'],
      accountWiped: true,
    } as OptimizerProfile;
  }

  function goodProfile(): OptimizerProfile {
    return {
      rank: 2,
      slMode: 'box_percent',
      exitModel: 'scale_out_be',
      allowedTfs: ['M5'],
      allowedHours: [11],
      side: 'BUY',
      selectedZoneKeys: [ZONE_A],
      accountWiped: false,
    } as OptimizerProfile;
  }

  it('uses extractStrategyCategories + pickDefaultCategory, ignores accountWiped, builds rule filter', () => {
    vi.mocked(extractStrategyCategories).mockImplementation((p: { rawSetups: SimulatedTradeSetup[]; minSample: number }) => {
      expect(p.rawSetups.every((s) => s.tfTag === 'M5')).toBe(true); // never peeks outside market-filtered trainPool
      expect(p.minSample).toBe(4);
      return {
        low: [wipeProfile()],
        medium: [goodProfile()],
        high: [],
        topProfit: [],
        totalWeeks: 1,
      };
    });
    const res = selectSliceStrategy({
      trainPool: makeTrainPool(),
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({ selectionMode: 'smart_analyzer', lockSmartToMarketFilter: false }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(extractStrategyCategories).toHaveBeenCalled();
    expect(res.filter).not.toBeNull();
    expect(res.filter!.selectedZoneKeys).toEqual([ZONE_A]);
    expect(res.effectiveSlMode).toBe('box_percent');
    expect(res.effectiveExitModel).toBe('scale_out_be');
  });

  it('honors lockSmartToMarketFilter: locked slMode/exitModel passed, effective models stay market', () => {
    const cfgLocked = cfg({ selectionMode: 'smart_analyzer', lockSmartToMarketFilter: true });
    vi.mocked(extractStrategyCategories).mockImplementation((p: { lockedSlMode?: StopLossMode; minSample: number }) => {
      expect(p.lockedSlMode).toBe('fixed_pips');
      expect(p.minSample).toBe(4);
      return {
        low: [],
        medium: [goodProfile()],
        high: [],
        topProfit: [],
        totalWeeks: 1,
      };
    });
    const res = selectSliceStrategy({
      trainPool: makeTrainPool(),
      market: MARKET,
      moneyCfg: MONEY,
      config: cfgLocked,
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.effectiveSlMode).toBe('fixed_pips');
    expect(res.effectiveExitModel).toBe('fixed_2r');
  });

  it('only accountWiped profiles → filter null, no fallback', () => {
    vi.mocked(extractStrategyCategories).mockImplementation(() => ({
      low: [wipeProfile()],
      medium: [],
      high: [],
      topProfit: [],
      totalWeeks: 1,
    }));
    const res = selectSliceStrategy({
      trainPool: makeTrainPool(),
      market: MARKET,
      moneyCfg: MONEY,
      config: cfg({ selectionMode: 'smart_analyzer' }),
      excludeH4Plus: true,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(res.selectedZoneKeys).toEqual([]);
    expect(res.filter).toBeNull();
    expect(res.effectiveSlMode).toBe('fixed_pips');
  });
});
