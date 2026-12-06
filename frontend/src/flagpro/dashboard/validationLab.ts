import {
  ExitStrategyModel,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  ZoneFilterFields,
  ZoneFilterRule,
} from '../types';
import { NodeGroupingMode, buildNodeTypeTable, nodeGroupKeyOf } from './nodeTypeTable';
import { resolveEffectiveRForExitModel } from '../engine/exitModelEvaluator';
import { computePortfolioSimulation, DashboardMoneyConfig, EvaluatedMoneyTrade } from './analyticsEngine';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';
import { extractStrategyCategories, loadAnalyzerRules, OptimizerProfile, pickDefaultCategory, StrategyCategories } from './backtestAnalyzer';
import { buildRuleFromProfile } from './BacktestAnalyzerView';
import { RiskThresholds } from './riskClasses';

export const LS_VALIDATION_LAB_CONFIG_KEY = 'flagpro_validation_lab_config_v1';

export type ValidationTestKind = 'walk_forward' | 'purged_kfold';
export type ValidationSelectionMode = 'pure_zones' | 'smart_analyzer';
export type WalkForwardSeriesKind = 'rolling' | 'anchored';

export interface ValidationLabConfig {
  testKind: ValidationTestKind;
  selectionMode: ValidationSelectionMode;
  trainDays: number;
  stepDays: number;
  kFolds: number;
  embargoHours: number;
  minTrainTrades: number;
  minTrainPf: number;
  stableMinSelectPct: number;
  stableMinOosWinPct: number;
  stableMinOosTrades: number;
  grouping: NodeGroupingMode;
  lockSmartToMarketFilter: boolean;
  activeWfSeries: WalkForwardSeriesKind;
}

export const DEFAULT_VALIDATION_LAB_CONFIG: ValidationLabConfig = {
  testKind: 'walk_forward',
  selectionMode: 'pure_zones',
  trainDays: 14,
  stepDays: 7,
  kFolds: 5,
  embargoHours: 24,
  minTrainTrades: 10,
  minTrainPf: 1.1,
  stableMinSelectPct: 50,
  stableMinOosWinPct: 50,
  stableMinOosTrades: 5,
  grouping: 'exact',
  lockSmartToMarketFilter: false,
  activeWfSeries: 'rolling',
};

const GROUPING_MODES: NodeGroupingMode[] = ['exact', 'role_family', 'tf_role_family'];

function num(raw: unknown, def: number, min: number, max = Infinity): number {
  const v = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(v)) return def;
  return Math.min(max, Math.max(min, v));
}

export function sanitizeValidationConfig(raw: unknown): ValidationLabConfig {
  const d = DEFAULT_VALIDATION_LAB_CONFIG;
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const grouping = GROUPING_MODES.includes(o.grouping as NodeGroupingMode)
    ? (o.grouping as NodeGroupingMode)
    : d.grouping;
  return {
    testKind: o.testKind === 'purged_kfold' ? 'purged_kfold' : 'walk_forward',
    selectionMode: o.selectionMode === 'smart_analyzer' ? 'smart_analyzer' : 'pure_zones',
    trainDays: num(o.trainDays, d.trainDays, 1),
    stepDays: num(o.stepDays, d.stepDays, 1),
    kFolds: num(o.kFolds, d.kFolds, 2),
    embargoHours: num(o.embargoHours, d.embargoHours, 0),
    minTrainTrades: num(o.minTrainTrades, d.minTrainTrades, 0),
    minTrainPf: num(o.minTrainPf, d.minTrainPf, 1),
    stableMinSelectPct: num(o.stableMinSelectPct, d.stableMinSelectPct, 0, 100),
    stableMinOosWinPct: num(o.stableMinOosWinPct, d.stableMinOosWinPct, 0, 100),
    stableMinOosTrades: num(o.stableMinOosTrades, d.stableMinOosTrades, 0),
    grouping,
    lockSmartToMarketFilter: o.lockSmartToMarketFilter === true,
    activeWfSeries: o.activeWfSeries === 'anchored' ? 'anchored' : 'rolling',
  };
}

function getLocalStorage(): Storage | null {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    return ls && typeof ls.getItem === 'function' ? ls : null;
  } catch {
    return null;
  }
}

export function loadValidationConfig(): ValidationLabConfig {
  const ls = getLocalStorage();
  if (!ls) return sanitizeValidationConfig(undefined);
  try {
    const raw = ls.getItem(LS_VALIDATION_LAB_CONFIG_KEY);
    if (!raw) return sanitizeValidationConfig(undefined);
    return sanitizeValidationConfig(JSON.parse(raw));
  } catch {
    return sanitizeValidationConfig(undefined);
  }
}

export function saveValidationConfig(cfg: ValidationLabConfig): void {
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(LS_VALIDATION_LAB_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    /* storage full / unavailable */
  }
}

export interface FixedMarketFilter {
  allowedTfs: string[];
  allowedHours: number[];
  side: 'ALL' | 'BUY' | 'SELL';
  grouping: NodeGroupingMode;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
}

export function resolveTradeExitMs(
  setup: SimulatedTradeSetup,
  mode: ValidationSelectionMode,
  slMode: StopLossMode,
  exitModel: ExitStrategyModel
): number {
  if (mode === 'pure_zones') {
    const r = resolveEffectiveRForExitModel(setup, exitModel, slMode);
    return r.effectiveIsClosed ? r.effectiveExitTimeMs : Infinity;
  }
  let maxExit = 0;
  for (const sm of STOP_LOSS_MODES_ORDER) {
    const r = resolveEffectiveRForExitModel(setup, exitModel, sm);
    if (!r.effectiveIsClosed) return Infinity;
    maxExit = Math.max(maxExit, r.effectiveExitTimeMs);
  }
  return maxExit;
}

export function purgeTrainingSetups(params: {
  pool: SimulatedTradeSetup[];
  trainStartMs: number;
  testStartMs: number;
  testEndMs: number;
  kind: ValidationTestKind;
  embargoMs?: number;
  selectionMode: ValidationSelectionMode;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
}): { train: SimulatedTradeSetup[]; test: SimulatedTradeSetup[]; purgedCount: number } {
  const { pool, testStartMs, testEndMs, kind, selectionMode, slMode, exitModel } = params;
  const embargoMs = Math.max(0, params.embargoMs ?? 0);
  const train: SimulatedTradeSetup[] = [];
  const test: SimulatedTradeSetup[] = [];
  let purgedCount = 0;
  for (const t of pool) {
    if (t.entryTimeMs >= testStartMs && t.entryTimeMs < testEndMs) {
      test.push(t);
      continue;
    }
    if (t.entryTimeMs >= testEndMs && kind === 'walk_forward') continue;
    const exitMs = resolveTradeExitMs(t, selectionMode, slMode, exitModel);
    if (t.entryTimeMs < testStartMs) {
      // train trade leaking forward into the test window (or still open)
      if (exitMs >= testStartMs) {
        purgedCount++;
        continue;
      }
      train.push(t);
      continue;
    }
    // post-test trade (purged_kfold only): purge if it falls inside the embargo window
    if (exitMs < testEndMs + embargoMs) {
      purgedCount++;
      continue;
    }
    train.push(t);
  }
  return { train, test, purgedCount };
}

/** Market-only test-pool filter (TF / entry-hour / side). Baseline evaluation uses this alone. */
export function filterTestSetupsByMarket(
  setups: SimulatedTradeSetup[],
  market: FixedMarketFilter
): SimulatedTradeSetup[] {
  const tfSet = new Set(market.allowedTfs);
  const hourSet = new Set(market.allowedHours);
  return setups.filter((s) => {
    if (tfSet.size > 0 && !tfSet.has(s.tfTag || '')) return false;
    if (hourSet.size > 0 && !hourSet.has(new Date(s.entryTimeMs).getUTCHours())) return false;
    if (market.side === 'BUY' && !s.isBuy) return false;
    if (market.side === 'SELL' && s.isBuy) return false;
    return true;
  });
}

function marketMoneyCfg(moneyCfg: DashboardMoneyConfig, market: FixedMarketFilter): DashboardMoneyConfig {
  return {
    ...moneyCfg,
    exitModel: market.exitModel,
    slModeOverride: market.slMode,
    zoneFilter: null,
    usePerRuleModels: false,
  };
}

export interface SliceEvalSummary {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  netMoney: number;
  maxDdPct: number;
  evaluatedTrades: EvaluatedMoneyTrade[];
  setupToZoneKey: Map<string, string>;
}

const EMPTY_SLICE_SUMMARY: SliceEvalSummary = {
  trades: 0,
  wins: 0,
  losses: 0,
  winRate: 0,
  profitFactor: 0,
  netMoney: 0,
  maxDdPct: 0,
  evaluatedTrades: [],
  setupToZoneKey: new Map(),
};

export function selectSliceStrategy(params: {
  trainPool: SimulatedTradeSetup[];
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
}): {
  selectedZoneKeys: string[];
  filter: ZoneFilterFields | null;
  effectiveSlMode: StopLossMode;
  effectiveExitModel: ExitStrategyModel;
} {
  const { trainPool, market, moneyCfg, config, excludeH4Plus, riskThresholds } = params;
  const train = filterTestSetupsByMarket(trainPool, market);
  const fallback = {
    selectedZoneKeys: [] as string[],
    filter: null,
    effectiveSlMode: market.slMode,
    effectiveExitModel: market.exitModel,
  };

  if (config.selectionMode === 'smart_analyzer') {
    const rules = loadAnalyzerRules();
    const cats = extractStrategyCategories({
      rawSetups: train,
      moneyCfg,
      excludeH4AndAbove: excludeH4Plus,
      minSample: rules.minSample,
      riskThresholds,
      ...(config.lockSmartToMarketFilter
        ? { lockedSlMode: market.slMode, lockedExitModel: market.exitModel }
        : {}),
    });
    // accountWiped profiles can never be applied — drop before picking the default category.
    const cleaned: StrategyCategories = {
      ...cats,
      low: cats.low.filter((p: OptimizerProfile) => !p.accountWiped),
      medium: cats.medium.filter((p: OptimizerProfile) => !p.accountWiped),
      high: cats.high.filter((p: OptimizerProfile) => !p.accountWiped),
      topProfit: cats.topProfit.filter((p: OptimizerProfile) => !p.accountWiped),
    };
    const catId = pickDefaultCategory(cleaned);
    const prof = catId ? cleaned[catId][0] : undefined;
    if (!prof) return fallback;
    const filter = buildRuleFromProfile(prof, `اعتبارسنجی #${prof.rank}`);
    return {
      selectedZoneKeys: [...prof.selectedZoneKeys],
      filter,
      effectiveSlMode: config.lockSmartToMarketFilter ? market.slMode : prof.slMode,
      effectiveExitModel: config.lockSmartToMarketFilter ? market.exitModel : prof.exitModel,
    };
  }

  // pure_zones: group the market-filtered train trades and keep profitable, well-sampled zones.
  const sim = computePortfolioSimulation(train, marketMoneyCfg(moneyCfg, market));
  const rows = buildNodeTypeTable(sim.evaluatedTrades, {
    minSample: Math.max(2, config.minTrainTrades),
    grouping: market.grouping,
    slMode: market.slMode,
    moneyCfg: marketMoneyCfg(moneyCfg, market),
    riskThresholds,
    evaluatedTrades: sim.evaluatedTrades,
  });
  const keys = rows
    .filter(
      (r) =>
        r.total >= config.minTrainTrades &&
        (r.profitFactor ?? Infinity) >= config.minTrainPf &&
        r.netMoney > 0
    )
    .map((r) => r.key);
  if (keys.length === 0) return fallback;
  return {
    selectedZoneKeys: keys,
    filter: {
      allowedTfs: [...market.allowedTfs],
      allowedHours: [...market.allowedHours],
      side: market.side,
      selectedZoneKeys: keys,
      grouping: market.grouping,
    },
    effectiveSlMode: market.slMode,
    effectiveExitModel: market.exitModel,
  };
}

export const DAY_MS = 86_400_000;

export type PortfolioSimulationResult = ReturnType<typeof computePortfolioSimulation>;

export function evaluateSliceFilter(params: {
  testPool: SimulatedTradeSetup[];
  /** null = the slice selected nothing → 0 trades, never a fallback to all zones. */
  filter: ZoneFilterFields | null;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
}): SliceEvalSummary {
  const { testPool, filter, market, moneyCfg, slMode, exitModel } = params;
  if (!filter) return EMPTY_SLICE_SUMMARY;
  let setups = filterTestSetupsByMarket(testPool, market);
  if (filter.selectedZoneKeys.length > 0) {
    // market gating already applied above; only zone keys/grouping come from the slice filter
    setups = setups.filter((s) =>
      tradeMatchesZoneFilter(s, {
        ...filter,
        allowedTfs: market.allowedTfs,
        allowedHours: market.allowedHours,
        side: market.side,
      })
    );
  }
  const sim = computePortfolioSimulation(setups, {
    ...moneyCfg,
    exitModel,
    slModeOverride: slMode,
    zoneFilter: null,
    usePerRuleModels: false,
  });
  const k = sim.kpis;
  const setupToZoneKey = new Map<string, string>(
    sim.evaluatedTrades.map((t) => [t.setup.id, nodeGroupKeyOf(t.setup, filter.grouping)])
  );
  return {
    trades: k.totalTrades,
    wins: k.wins,
    losses: k.losses,
    winRate: k.winRate,
    profitFactor: k.profitFactor,
    netMoney: k.netProfit,
    maxDdPct: k.maxDdPct,
    evaluatedTrades: sim.evaluatedTrades,
    setupToZoneKey,
  };
}

// ---------------------------------------------------------------------------
// Walk-Forward engine (rolling & anchored) — Task 3
// ---------------------------------------------------------------------------

export interface ValidationSliceRow {
  index: number;
  label: string;
  trainStartMs: number;
  trainEndMs: number;
  testStartMs: number;
  testEndMs: number;
  trainTrades: number;
  purgedCount: number;
  selectedZoneKeys: string[];
  strategy: SliceEvalSummary;
  baseline: SliceEvalSummary;
  lowSample: boolean;
}

export type ZoneStabilityStatus = 'stable' | 'mixed' | 'unstable';

export interface ZoneStabilityRow {
  zoneKey: string;
  selectedCount: number;
  totalSlices: number;
  selectedPct: number;
  activeSelectedOosCount: number;
  profitableOosCount: number;
  oosWinSlicesPct: number;
  oosTrades: number;
  oosWinRate: number;
  oosProfitFactor: number;
  oosNetMoney: number;
  status: ZoneStabilityStatus;
}

/**
 * Cross-slice zone stability: a slice where the zone was selected but produced 0 closed
 * OOS trades does NOT count in activeSelectedOosCount, so quiet windows never mark a
 * low-frequency zone unstable.
 */
export function buildZoneStabilityRows(
  slices: ValidationSliceRow[],
  config: ValidationLabConfig
): ZoneStabilityRow[] {
  const keys = new Set<string>();
  for (const s of slices) for (const k of s.selectedZoneKeys) keys.add(k);
  const rows: ZoneStabilityRow[] = [];
  for (const zoneKey of keys) {
    let selectedCount = 0;
    let active = 0;
    let profitable = 0;
    let trades = 0;
    let wins = 0;
    let losses = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let netMoney = 0;
    for (const s of slices) {
      if (!s.selectedZoneKeys.includes(zoneKey)) continue;
      selectedCount++;
      let sliceTrades = 0;
      let sliceNet = 0;
      for (const et of s.strategy.evaluatedTrades) {
        if (s.strategy.setupToZoneKey.get(et.setup.id) !== zoneKey) continue;
        sliceTrades++;
        trades++;
        sliceNet += et.netMoney;
        netMoney += et.netMoney;
        if (et.isWin) {
          wins++;
          grossWin += et.grossMoney;
        } else {
          losses++;
          grossLoss += Math.abs(et.grossMoney);
        }
      }
      if (sliceTrades > 0) {
        active++;
        if (sliceNet > 0) profitable++;
      }
    }
    const selectedPct = slices.length > 0 ? (100 * selectedCount) / slices.length : 0;
    const oosWinSlicesPct = active > 0 ? (100 * profitable) / active : 0;
    const oosWinRate = wins + losses > 0 ? (100 * wins) / (wins + losses) : 0;
    const oosProfitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0;
    const minOosTrades = Math.max(0, config.stableMinOosTrades);
    const sampleOk =
      selectedCount >= 2 && active >= 2 && trades >= minOosTrades && slices.length > 0;
    let status: ZoneStabilityStatus;
    if (!sampleOk) status = 'unstable';
    else if (
      selectedPct >= config.stableMinSelectPct &&
      oosWinSlicesPct >= config.stableMinOosWinPct &&
      oosWinRate >= config.stableMinOosWinPct
    )
      status = 'stable';
    else status = 'mixed';
    rows.push({
      zoneKey,
      selectedCount,
      totalSlices: slices.length,
      selectedPct,
      activeSelectedOosCount: active,
      profitableOosCount: profitable,
      oosWinSlicesPct,
      oosTrades: trades,
      oosWinRate,
      oosProfitFactor,
      oosNetMoney: netMoney,
      status,
    });
  }
  return rows;
}

export interface WalkForwardSeriesResult {
  kind: WalkForwardSeriesKind;
  steps: ValidationSliceRow[];
  oosSim: PortfolioSimulationResult;
  profitableSteps: number;
  totalSteps: number;
  totalPurged: number;
  stabilityRows: ZoneStabilityRow[];
  stableZoneKeys: string[];
}

export interface WalkForwardResult {
  status: 'ready' | 'insufficient_data' | 'empty';
  reasonFa?: string;
  oosStartMs: number;
  oosEndMs: number;
  rolling: WalkForwardSeriesResult;
  anchored: WalkForwardSeriesResult;
  baselineSim: PortfolioSimulationResult;
  summaryLinesFa: string[];
}

function emptySeries(kind: WalkForwardSeriesKind): WalkForwardSeriesResult {
  return {
    kind,
    steps: [],
    oosSim: computePortfolioSimulation([], {
      startingBalance: 200,
      lotSize: 0.01,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'fixed_2r',
    }),
    profitableSteps: 0,
    totalSteps: 0,
    totalPurged: 0,
    stabilityRows: [],
    stableZoneKeys: [],
  };
}

export function runWalkForwardValidation(params: {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
}): WalkForwardResult {
  const { pool, minTimeMs, maxTimeMs, market, moneyCfg, config, excludeH4Plus, riskThresholds } =
    params;
  const trainMs = config.trainDays * DAY_MS;
  const stepMs = config.stepDays * DAY_MS;
  const oosStartMs = minTimeMs + trainMs;
  const oosEndMs = maxTimeMs;

  const insufficient = (reasonFa: string): WalkForwardResult => ({
    status: 'insufficient_data',
    reasonFa,
    oosStartMs,
    oosEndMs,
    rolling: emptySeries('rolling'),
    anchored: emptySeries('anchored'),
    baselineSim: computePortfolioSimulation([], marketMoneyCfg(moneyCfg, market)),
    summaryLinesFa: [reasonFa],
  });

  if (pool.length === 0) return insufficient('هیچ معامله‌ای برای اعتبارسنجی وجود ندارد.');
  if (maxTimeMs - minTimeMs < trainMs + stepMs)
    return insufficient('بازه زمانی داده‌ها برای آموزش و آزمون کافی نیست.');

  const baselineFilter: ZoneFilterFields = {
    allowedTfs: [...market.allowedTfs],
    allowedHours: [...market.allowedHours],
    side: market.side,
    selectedZoneKeys: [],
    grouping: market.grouping,
  };
  // stitched sims run every trade under its own step's models → no global override
  const stitchedCfg: DashboardMoneyConfig = {
    ...moneyCfg,
    exitModel: market.exitModel,
    slModeOverride: undefined,
    zoneFilter: null,
    usePerRuleModels: false,
  };

  const rollingSteps: ValidationSliceRow[] = [];
  const anchoredSteps: ValidationSliceRow[] = [];
  const rollingOos: SimulatedTradeSetup[] = [];
  const anchoredOos: SimulatedTradeSetup[] = [];
  const rollingSpecs = new Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>();
  const anchoredSpecs = new Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>();
  const baselineSetups: SimulatedTradeSetup[] = [];

  let idx = 0;
  for (let t = oosStartMs; t + stepMs <= maxTimeMs; t += stepMs) {
    const testStartMs = t;
    const testEndMs = t + stepMs;
    const slicePool = pool.filter((s) => s.entryTimeMs < testEndMs);
    const rows: ValidationSliceRow[] = [];
    for (const kind of ['rolling', 'anchored'] as const) {
      const trainStartMs = kind === 'anchored' ? minTimeMs : testStartMs - trainMs;
      const purged = purgeTrainingSetups({
        pool: kind === 'anchored' ? slicePool : slicePool.filter((s) => s.entryTimeMs >= trainStartMs),
        trainStartMs,
        testStartMs,
        testEndMs,
        kind: 'walk_forward',
        selectionMode: config.selectionMode,
        slMode: market.slMode,
        exitModel: market.exitModel,
      });
      const sel = selectSliceStrategy({
        trainPool: purged.train,
        market,
        moneyCfg,
        config,
        excludeH4Plus,
        riskThresholds,
      });
      const strategy = evaluateSliceFilter({
        testPool: purged.test,
        filter: sel.filter,
        market,
        moneyCfg,
        slMode: sel.effectiveSlMode,
        exitModel: sel.effectiveExitModel,
      });
      const baseline = evaluateSliceFilter({
        testPool: purged.test,
        filter: baselineFilter,
        market,
        moneyCfg,
        slMode: market.slMode,
        exitModel: market.exitModel,
      });
      rows.push({
        index: idx,
        label: `${idx + 1}`,
        trainStartMs,
        trainEndMs: testStartMs,
        testStartMs,
        testEndMs,
        trainTrades: purged.train.length,
        purgedCount: purged.purgedCount,
        selectedZoneKeys: sel.selectedZoneKeys,
        strategy,
        baseline,
        lowSample: strategy.trades < 5,
      });
      const oosAcc = kind === 'rolling' ? rollingOos : anchoredOos;
      const specAcc = kind === 'rolling' ? rollingSpecs : anchoredSpecs;
      for (const et of strategy.evaluatedTrades) {
        oosAcc.push(et.setup);
        specAcc.set(et.setup.id, { slMode: sel.effectiveSlMode, exitModel: sel.effectiveExitModel });
      }
    }
    baselineSetups.push(...rows[0].baseline.evaluatedTrades.map((t) => t.setup));
    rollingSteps.push(rows[0]);
    anchoredSteps.push(rows[1]);
    idx++;
  }

  const byEntry = (a: SimulatedTradeSetup, b: SimulatedTradeSetup) => a.entryTimeMs - b.entryTimeMs;
  const seriesOf = (
    kind: WalkForwardSeriesKind,
    steps: ValidationSliceRow[],
    oos: SimulatedTradeSetup[],
    specs: Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>
  ): WalkForwardSeriesResult => ({
    kind,
    steps,
    oosSim: computePortfolioSimulation([...oos].sort(byEntry), stitchedCfg, {
      perTradeSpecs: specs.size > 0 ? specs : undefined,
    }),
    profitableSteps: steps.filter((s) => s.strategy.netMoney > 0).length,
    totalSteps: steps.length,
    totalPurged: steps.reduce((acc, s) => acc + s.purgedCount, 0),
    stabilityRows: buildZoneStabilityRows(steps, config),
    stableZoneKeys: buildZoneStabilityRows(steps, config)
      .filter((r) => r.status === 'stable')
      .map((r) => r.zoneKey),
  });

  const rolling = seriesOf('rolling', rollingSteps, rollingOos, rollingSpecs);
  const anchored = seriesOf('anchored', anchoredSteps, anchoredOos, anchoredSpecs);
  const baselineSim = computePortfolioSimulation([...baselineSetups].sort(byEntry), stitchedCfg);
  const active = config.activeWfSeries === 'anchored' ? anchored : rolling;
  const summaryLinesFa = [
    `تعداد گام‌های خارج از نمونه: ${active.totalSteps} (سودده: ${active.profitableSteps})`,
    `معاملات حذف‌شده مرزی (ضد نشت): ${active.totalPurged}`,
    `مناطق انتخاب‌شده در گام آخر: ${active.steps.length ? active.steps[active.steps.length - 1].selectedZoneKeys.length : 0}`,
  ];

  return {
    status: 'ready',
    oosStartMs,
    oosEndMs,
    rolling,
    anchored,
    baselineSim,
    summaryLinesFa,
  };
}

// ---------------------------------------------------------------------------
// Purged K-Fold engine + stable basket builder — Task 4
// ---------------------------------------------------------------------------

export interface PurgedKFoldResult {
  status: 'ready' | 'insufficient_data' | 'empty';
  reasonFa?: string;
  folds: ValidationSliceRow[];
  oosSim: PortfolioSimulationResult;
  baselineSim: PortfolioSimulationResult;
  profitableFolds: number;
  totalFolds: number;
  totalPurged: number;
  stabilityRows: ZoneStabilityRow[];
  stableZoneKeys: string[];
  summaryLinesFa: string[];
}

export function runPurgedKFoldValidation(params: {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
}): PurgedKFoldResult {
  const { pool, minTimeMs, maxTimeMs, market, moneyCfg, config, excludeH4Plus, riskThresholds } =
    params;

  const stop = (status: 'empty' | 'insufficient_data', reasonFa: string): PurgedKFoldResult => {
    const emptySim = computePortfolioSimulation([], marketMoneyCfg(moneyCfg, market));
    return {
      status,
      reasonFa,
      folds: [],
      oosSim: emptySim,
      baselineSim: emptySim,
      profitableFolds: 0,
      totalFolds: 0,
      totalPurged: 0,
      stabilityRows: [],
      stableZoneKeys: [],
      summaryLinesFa: [reasonFa],
    };
  };

  if (pool.length === 0) return stop('empty', 'هیچ معامله‌ای برای اعتبارسنجی وجود ندارد.');
  if (maxTimeMs <= minTimeMs)
    return stop('insufficient_data', 'بازه زمانی داده‌ها برای اعتبارسنجی کافی نیست.');

  const kFolds = Math.max(2, Math.floor(config.kFolds));
  const spanMs = maxTimeMs + 1 - minTimeMs;
  const embargoMs = Math.max(0, config.embargoHours * 3_600_000);

  const baselineFilter: ZoneFilterFields = {
    allowedTfs: [...market.allowedTfs],
    allowedHours: [...market.allowedHours],
    side: market.side,
    selectedZoneKeys: [],
    grouping: market.grouping,
  };
  const stitchedCfg: DashboardMoneyConfig = {
    ...moneyCfg,
    exitModel: market.exitModel,
    slModeOverride: undefined,
    zoneFilter: null,
    usePerRuleModels: false,
  };

  const folds: ValidationSliceRow[] = [];
  const oos: SimulatedTradeSetup[] = [];
  const specs = new Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>();
  const baselineSetups: SimulatedTradeSetup[] = [];

  for (let i = 0; i < kFolds; i++) {
    const testStartMs = minTimeMs + Math.floor((i * spanMs) / kFolds);
    const testEndMs =
      i === kFolds - 1 ? maxTimeMs + 1 : minTimeMs + Math.floor(((i + 1) * spanMs) / kFolds);
    const purged = purgeTrainingSetups({
      pool,
      trainStartMs: minTimeMs,
      testStartMs,
      testEndMs,
      kind: 'purged_kfold',
      embargoMs,
      selectionMode: config.selectionMode,
      slMode: market.slMode,
      exitModel: market.exitModel,
    });
    const sel = selectSliceStrategy({
      trainPool: purged.train,
      market,
      moneyCfg,
      config,
      excludeH4Plus,
      riskThresholds,
    });
    const strategy = evaluateSliceFilter({
      testPool: purged.test,
      filter: sel.filter,
      market,
      moneyCfg,
      slMode: sel.effectiveSlMode,
      exitModel: sel.effectiveExitModel,
    });
    const baseline = evaluateSliceFilter({
      testPool: purged.test,
      filter: baselineFilter,
      market,
      moneyCfg,
      slMode: market.slMode,
      exitModel: market.exitModel,
    });
    folds.push({
      index: i,
      label: `${i + 1}`,
      trainStartMs: minTimeMs,
      trainEndMs: maxTimeMs,
      testStartMs,
      testEndMs,
      trainTrades: purged.train.length,
      purgedCount: purged.purgedCount,
      selectedZoneKeys: sel.selectedZoneKeys,
      strategy,
      baseline,
      lowSample: strategy.trades < 5,
    });
    for (const et of strategy.evaluatedTrades) {
      oos.push(et.setup);
      specs.set(et.setup.id, { slMode: sel.effectiveSlMode, exitModel: sel.effectiveExitModel });
    }
    baselineSetups.push(...baseline.evaluatedTrades.map((t) => t.setup));
  }

  const byEntry = (a: SimulatedTradeSetup, b: SimulatedTradeSetup) => a.entryTimeMs - b.entryTimeMs;
  const oosSim = computePortfolioSimulation([...oos].sort(byEntry), stitchedCfg, {
    perTradeSpecs: specs.size > 0 ? specs : undefined,
  });
  const baselineSim = computePortfolioSimulation([...baselineSetups].sort(byEntry), stitchedCfg);
  const stabilityRows = buildZoneStabilityRows(folds, config);
  const stableZoneKeys = stabilityRows.filter((r) => r.status === 'stable').map((r) => r.zoneKey);
  const profitableFolds = folds.filter((f) => f.strategy.netMoney > 0).length;
  const totalPurged = folds.reduce((acc, f) => acc + f.purgedCount, 0);

  return {
    status: 'ready',
    folds,
    oosSim,
    baselineSim,
    profitableFolds,
    totalFolds: folds.length,
    totalPurged,
    stabilityRows,
    stableZoneKeys,
    summaryLinesFa: [
      `تعداد فولدهای خارج از نمونه: ${folds.length} (سودده: ${profitableFolds})`,
      `معاملات حذف‌شده مرزی (ضد نشت): ${totalPurged}`,
      `مناطق پایدار در سبد: ${stableZoneKeys.length}`,
    ],
  };
}

export function buildBasketRuleFromStableZones(params: {
  stableZoneKeys: string[];
  market: FixedMarketFilter;
  sourceLabel: string;
}): ZoneFilterRule | null {
  const { stableZoneKeys, market, sourceLabel } = params;
  if (stableZoneKeys.length === 0) return null;
  return {
    id: `stable_${Date.now().toString(36)}`,
    label: sourceLabel,
    allowedTfs: [...market.allowedTfs],
    allowedHours: [...market.allowedHours],
    side: market.side,
    selectedZoneKeys: [...stableZoneKeys],
    grouping: market.grouping,
    slMode: market.slMode,
    exitModel: market.exitModel,
  };
}
