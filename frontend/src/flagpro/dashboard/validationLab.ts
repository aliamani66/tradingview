import {
  ExitStrategyModel,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  SubChainMotifSpec,
  ZoneFilterFields,
  ZoneFilterRule,
} from '../types';
import { NodeGroupingMode, buildNodeTypeTable, nodeGroupKeyOf, nodeTypeKeyOf, utcHourOf } from './nodeTypeTable';
import { resolveEffectiveRForExitModel } from '../engine/exitModelEvaluator';
import {
  computePortfolioSimulation,
  computeStagnationStats,
  DashboardMoneyConfig,
  EvaluatedMoneyTrade,
  EXIT_STRATEGY_MODELS,
  MonthlyCell,
  StagnationMonthlyStats,
} from './analyticsEngine';
export type { StagnationMonthlyStats } from './analyticsEngine';
import { findMatchingZoneLockRule, tradeMatchesZoneFilter } from '../engine/zoneLock';
import {
  matchesSubChainMotif,
  mineRecurringSubChains,
  ruleSpecificityScore,
} from '../engine/subChainMotifEngine';
import { extractStrategyCategories, loadAnalyzerRules, OptimizerProfile, pickDefaultCategory, StrategyCategories } from './backtestAnalyzer';
import { buildRuleFromProfile } from './BacktestAnalyzerView';
import { RiskThresholds } from './riskClasses';
import { weeklyBlockBootstrapCi95 } from './truthAuditEngine';
import { formatWholeDollar } from './dashboardFormat';

export const LS_VALIDATION_LAB_CONFIG_KEY = 'flagpro_validation_lab_config_v1';
export const LS_BACKTEST_LOCKBOX_KEY = 'flagpro_backtest_lockbox_v1';
export const LOCKBOX_TAIL_RATIO = 0.2;

export type ValidationTestKind = 'walk_forward' | 'purged_kfold' | 'cpcv';
export type ValidationSelectionMode = 'pure_zones' | 'smart_analyzer';
export type ValidationEvalTarget = 'active_basket' | 'discover_stable';
export type WalkForwardSeriesKind = 'rolling' | 'anchored';

export interface ValidationLabConfig {
  testKind: ValidationTestKind;
  selectionMode: ValidationSelectionMode;
  evalTarget?: ValidationEvalTarget;
  lockSlExitModels?: boolean;
  maxAllowedDdPct?: number;
  extraSlippagePips?: number;
  trainDays: number;
  stepDays: number;
  kFolds: number;
  embargoHours: number;
  minTrainTrades: number;
  minTrainPf: number;
  stableMinSelectPct: number;
  stableMinOosWinPct: number;
  stableMinOosTrades: number;
  maxStagnationDays: number;
  stableMinProfitableMonthsPct: number;
  grouping: NodeGroupingMode;
  lockSmartToMarketFilter: boolean;
  activeWfSeries: WalkForwardSeriesKind;
}

export const DEFAULT_VALIDATION_LAB_CONFIG: ValidationLabConfig = {
  testKind: 'walk_forward',
  selectionMode: 'pure_zones',
  lockSlExitModels: false,
  maxAllowedDdPct: 10,
  extraSlippagePips: 0.5,
  trainDays: 14,
  stepDays: 7,
  kFolds: 6,
  embargoHours: 24,
  minTrainTrades: 10,
  minTrainPf: 1.1,
  stableMinSelectPct: 50,
  stableMinOosWinPct: 50,
  stableMinOosTrades: 5,
  maxStagnationDays: 90,
  stableMinProfitableMonthsPct: 60,
  grouping: 'exact',
  lockSmartToMarketFilter: false,
  activeWfSeries: 'rolling',
};

export type ValidationPresetLevel = 'strict' | 'balanced' | 'relaxed';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Sizing by backtest span so short runs never hit `insufficient_data`. */
export function buildAutoValidationConfig(params: {
  minTimeMs?: number;
  maxTimeMs?: number;
  poolCount: number;
  level?: ValidationPresetLevel;
  base?: ValidationLabConfig;
}): ValidationLabConfig {
  const { minTimeMs, maxTimeMs, poolCount } = params;
  const level = params.level ?? 'balanced';
  const spanDays =
    minTimeMs && maxTimeMs && maxTimeMs > minTimeMs
      ? Math.max(2, (maxTimeMs - minTimeMs) / DAY_MS)
      : 30;
  const byLevel = {
    strict: { div: 30, lo: 5, hi: 20, pf: 1.3, sel: 65, win: 55, oosDiv: 60, oosLo: 5, oosHi: 12 },
    balanced: { div: 45, lo: 3, hi: 15, pf: 1.15, sel: 50, win: 50, oosDiv: 90, oosLo: 3, oosHi: 8 },
    relaxed: { div: 70, lo: 2, hi: 10, pf: 1.05, sel: 35, win: 45, oosDiv: 120, oosLo: 2, oosHi: 5 },
  }[level];
  const maxTrainDays = spanDays >= 180 ? 180 : 90;
  return {
    ...(params.base ?? DEFAULT_VALIDATION_LAB_CONFIG),
    trainDays: Math.min(maxTrainDays, Math.max(2, Math.round(spanDays * 0.45))),
    stepDays: Math.min(21, Math.max(1, Math.round(spanDays * 0.15))),
    kFolds: spanDays < 14 ? 3 : spanDays < 60 ? 4 : 5,
    embargoHours: spanDays < 10 ? 6 : 24,
    minTrainTrades: clamp(Math.round(poolCount / byLevel.div), byLevel.lo, byLevel.hi),
    minTrainPf: byLevel.pf,
    stableMinSelectPct: byLevel.sel,
    stableMinOosWinPct: byLevel.win,
    stableMinOosTrades: clamp(Math.round(poolCount / byLevel.oosDiv), byLevel.oosLo, byLevel.oosHi),
    // short backtests (2 weeks / 1 month) must never lock on the seasonal gates
    maxStagnationDays:
      spanDays < 60
        ? 0
        : Math.max({ strict: 45, balanced: 60, relaxed: 90 }[level], Math.round(spanDays * { strict: 0.22, balanced: 0.3, relaxed: 0.45 }[level])),
    stableMinProfitableMonthsPct: spanDays < 60 ? 0 : { strict: 70, balanced: 60, relaxed: 50 }[level],
  };
}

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
  const testKind: ValidationTestKind =
    o.testKind === 'purged_kfold' ? 'purged_kfold' : o.testKind === 'cpcv' ? 'cpcv' : 'walk_forward';
  const evalTarget: ValidationEvalTarget | undefined =
    o.evalTarget === 'active_basket'
      ? 'active_basket'
      : o.evalTarget === 'discover_stable'
      ? 'discover_stable'
      : undefined;
  return {
    testKind,
    selectionMode: o.selectionMode === 'smart_analyzer' ? 'smart_analyzer' : 'pure_zones',
    ...(evalTarget ? { evalTarget } : {}),
    lockSlExitModels: o.lockSlExitModels === true,
    maxAllowedDdPct: num(o.maxAllowedDdPct, d.maxAllowedDdPct ?? 10, 1, 100),
    extraSlippagePips: num(o.extraSlippagePips, d.extraSlippagePips ?? 0.5, 0, 20),
    trainDays: num(o.trainDays, d.trainDays, 1),
    stepDays: num(o.stepDays, d.stepDays, 1),
    kFolds: num(o.kFolds, d.kFolds, 2),
    embargoHours: num(o.embargoHours, d.embargoHours, 0),
    minTrainTrades: num(o.minTrainTrades, d.minTrainTrades, 0),
    minTrainPf: num(o.minTrainPf, d.minTrainPf, 1),
    stableMinSelectPct: num(o.stableMinSelectPct, d.stableMinSelectPct, 0, 100),
    stableMinOosWinPct: num(o.stableMinOosWinPct, d.stableMinOosWinPct, 0, 100),
    stableMinOosTrades: num(o.stableMinOosTrades, d.stableMinOosTrades, 0),
    maxStagnationDays: num(o.maxStagnationDays, d.maxStagnationDays, 0),
    stableMinProfitableMonthsPct: num(o.stableMinProfitableMonthsPct, d.stableMinProfitableMonthsPct, 0, 100),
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

/** `fallback` is used only when nothing is stored yet. */
export function loadValidationConfig(fallback?: ValidationLabConfig): ValidationLabConfig {
  const ls = getLocalStorage();
  if (!ls) return sanitizeValidationConfig(fallback);
  try {
    const raw = ls.getItem(LS_VALIDATION_LAB_CONFIG_KEY);
    return sanitizeValidationConfig(raw ? JSON.parse(raw) : fallback);
  } catch {
    return sanitizeValidationConfig(fallback);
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

const allModelsExitMsCache = new WeakMap<SimulatedTradeSetup, number>();

export function resolveTradeExitMs(
  setup: SimulatedTradeSetup,
  mode: ValidationSelectionMode,
  slMode: StopLossMode,
  exitModel: ExitStrategyModel,
  checkAllModels = false
): number {
  if (!checkAllModels && mode === 'pure_zones') {
    const r = resolveEffectiveRForExitModel(setup, exitModel, slMode);
    return r.effectiveIsClosed ? r.effectiveExitTimeMs : Infinity;
  }
  if (checkAllModels) {
    const cached = allModelsExitMsCache.get(setup);
    if (cached !== undefined) return cached;
  }
  const modelsToCheck: ExitStrategyModel[] = checkAllModels
    ? EXIT_STRATEGY_MODELS.map((m) => m.model)
    : [exitModel];
  let maxExit = 0;
  for (const sm of STOP_LOSS_MODES_ORDER) {
    for (const em of modelsToCheck) {
      const r = resolveEffectiveRForExitModel(setup, em, sm);
      if (!r.effectiveIsClosed) {
        if (checkAllModels) allModelsExitMsCache.set(setup, Infinity);
        return Infinity;
      }
      if (r.effectiveExitTimeMs > maxExit) maxExit = r.effectiveExitTimeMs;
    }
  }
  if (checkAllModels) allModelsExitMsCache.set(setup, maxExit);
  return maxExit;
}

export interface PurgeBlockWindow {
  startMs: number;
  endMs: number;
}

/**
 * Multi-block Purge + Embargo for CPCV & multi-fold validation:
 * removes any training trade whose [entryTimeMs, resolvedExitMs] overlaps any test block
 * or whose entryTimeMs enters within [block.endMs, block.endMs + embargoMs).
 */
export function purgeTrainingSetupsMultiBlock(params: {
  pool: SimulatedTradeSetup[];
  testBlocks: PurgeBlockWindow[];
  embargoMs?: number;
  selectionMode?: ValidationSelectionMode;
  checkAllModels?: boolean;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
}): { train: SimulatedTradeSetup[]; test: SimulatedTradeSetup[]; purgedCount: number } {
  const { pool, testBlocks, slMode, exitModel } = params;
  const mode: ValidationSelectionMode = params.selectionMode ?? 'pure_zones';
  const checkAll = params.checkAllModels === true;
  const embargoMs = Math.max(0, params.embargoMs ?? 0);
  const train: SimulatedTradeSetup[] = [];
  const test: SimulatedTradeSetup[] = [];
  let purgedCount = 0;

  for (let i = 0; i < pool.length; i++) {
    const t = pool[i];
    let inTest = false;
    for (let b = 0; b < testBlocks.length; b++) {
      if (t.entryTimeMs >= testBlocks[b].startMs && t.entryTimeMs < testBlocks[b].endMs) {
        inTest = true;
        break;
      }
    }
    if (inTest) {
      test.push(t);
      continue;
    }

    const exitMs = resolveTradeExitMs(t, mode, slMode, exitModel, checkAll);
    let leaked = false;
    for (let b = 0; b < testBlocks.length; b++) {
      const blk = testBlocks[b];
      if (t.entryTimeMs < blk.startMs) {
        if (exitMs >= blk.startMs) {
          leaked = true;
          break;
        }
      } else if (t.entryTimeMs < blk.endMs + embargoMs) {
        leaked = true;
        break;
      }
    }
    if (leaked) {
      purgedCount++;
      continue;
    }
    train.push(t);
  }
  return { train, test, purgedCount };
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
    if (hourSet.size > 0 && !hourSet.has(utcHourOf(s.entryTimeMs))) return false;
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

export interface CandidateSelectionMeta {
  zoneKey: string;
  displayLabelFa?: string;
  baseZoneKey?: string;
  grouping: NodeGroupingMode;
  requiredMotif?: SubChainMotifSpec;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  trainNetMoney: number;
  trainScore: number;
  rule: ZoneFilterRule;
}

export interface SliceStrategySelection {
  selectedZoneKeys: string[];
  filter: ZoneFilterFields | null;
  effectiveSlMode: StopLossMode;
  effectiveExitModel: ExitStrategyModel;
  candidateMeta?: Map<string, CandidateSelectionMeta>;
  benchmarkRules?: ZoneFilterRule[];
}

type OptimizedModelCandidate = {
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  netMoney: number;
  profitFactor: number;
  score: number;
  closedTrades: number;
};

const WEEK_MS = 7 * 86_400_000;

function passesAntiLuckShieldInTrain(
  sorted: SimulatedTradeSetup[],
  sm: StopLossMode,
  em: ExitStrategyModel
): boolean {
  if (sorted.length < 6) return true;
  const midMs = (sorted[0].entryTimeMs + sorted[sorted.length - 1].entryTimeMs) / 2;
  let h1N = 0;
  let h2N = 0;
  let h1Gp = 0;
  let h1Gl = 0;
  let h2Gp = 0;
  let h2Gl = 0;
  const bootTrades: Array<{ entryTimeMs: number; rVal: number }> = [];
  const weekBuckets = new Set<number>();

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const res = resolveEffectiveRForExitModel(s, em, sm);
    if (!res.effectiveIsClosed) continue;
    const r = res.effectiveR;
    bootTrades.push({ entryTimeMs: s.entryTimeMs, rVal: r });
    weekBuckets.add(Math.floor(s.entryTimeMs / WEEK_MS));
    if (s.entryTimeMs < midMs) {
      h1N++;
      if (r >= 0) h1Gp += r;
      else h1Gl += -r;
    } else {
      h2N++;
      if (r >= 0) h2Gp += r;
      else h2Gl += -r;
    }
  }

  if (h1N < 2 || h2N < 2) return false;
  const h1Net = h1Gp - h1Gl;
  const h2Net = h2Gp - h2Gl;
  const h1Pf = h1Gl > 0 ? h1Gp / h1Gl : h1Gp > 0 ? Infinity : 0;
  const h2Pf = h2Gl > 0 ? h2Gp / h2Gl : h2Gp > 0 ? Infinity : 0;
  if (h1Net <= 0 || h2Net <= 0 || h1Pf < 1.05 || h2Pf < 1.05) return false;

  if (bootTrades.length >= 10 && weekBuckets.size >= 6) {
    const ci95 = weeklyBlockBootstrapCi95(bootTrades);
    if (!Number.isFinite(ci95[0]) || ci95[0] <= 0) return false;
  }
  return true;
}

function optimizeDualModelsInTrain(params: {
  trades: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  market: FixedMarketFilter;
  minTrainTrades: number;
  minTrainPf: number;
  benchMinTrades?: number;
  lockSlExitModels: boolean;
  requireAntiLuckShield?: boolean;
}): { qualifying: OptimizedModelCandidate | null; bench: OptimizedModelCandidate | null } {
  const {
    trades,
    moneyCfg,
    market,
    minTrainTrades,
    minTrainPf,
    benchMinTrades,
    lockSlExitModels,
    requireAntiLuckShield,
  } = params;
  const minRequired = benchMinTrades !== undefined ? Math.min(minTrainTrades, benchMinTrades) : minTrainTrades;
  if (trades.length < minRequired) return { qualifying: null, bench: null };

  const sorted = [...trades].sort((a, b) => a.entryTimeMs - b.entryTimeMs);
  const slList: StopLossMode[] = lockSlExitModels ? [market.slMode] : [...STOP_LOSS_MODES_ORDER];
  const exitList: ExitStrategyModel[] = lockSlExitModels
    ? [market.exitModel]
    : EXIT_STRATEGY_MODELS.map((m) => m.model);

  let qualifying: OptimizedModelCandidate | null = null;
  let bench: OptimizedModelCandidate | null = null;

  for (const sm of slList) {
    for (const em of exitList) {
      const sim = computePortfolioSimulation(
        sorted,
        {
          ...moneyCfg,
          slModeOverride: sm,
          exitModel: em,
          zoneFilter: null,
          usePerRuleModels: false,
        },
        { kpisOnly: true, alreadySorted: true }
      );
      const k = sim.kpis;
      if (k.netProfit <= 0) continue;
      const ddFloor = Math.max(25, k.maxEquityDdMoney || k.maxDdMoney || 25);
      const score = (k.netProfit / ddFloor) * 100 + k.netProfit * 0.05;

      if (
        benchMinTrades !== undefined &&
        k.closedTrades >= benchMinTrades &&
        (!bench ||
          score > bench.score + 1e-9 ||
          (Math.abs(score - bench.score) <= 1e-9 && k.netProfit > bench.netMoney))
      ) {
        bench = {
          slMode: sm,
          exitModel: em,
          netMoney: k.netProfit,
          profitFactor: k.profitFactor,
          score,
          closedTrades: k.closedTrades,
        };
      }

      if (
        k.closedTrades >= minTrainTrades &&
        k.profitFactor >= minTrainPf &&
        (!requireAntiLuckShield || passesAntiLuckShieldInTrain(sorted, sm, em)) &&
        (!qualifying ||
          score > qualifying.score + 1e-9 ||
          (Math.abs(score - qualifying.score) <= 1e-9 && k.netProfit > qualifying.netMoney))
      ) {
        qualifying = {
          slMode: sm,
          exitModel: em,
          netMoney: k.netProfit,
          profitFactor: k.profitFactor,
          score,
          closedTrades: k.closedTrades,
        };
      }
    }
  }
  return { qualifying, bench };
}

function optimizeCandidateModelsInTrain(params: {
  trades: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  market: FixedMarketFilter;
  minTrainTrades: number;
  minTrainPf: number;
  lockSlExitModels: boolean;
  requireAntiLuckShield?: boolean;
}): OptimizedModelCandidate | null {
  return optimizeDualModelsInTrain(params).qualifying;
}

function discoverTrainSliceStrategy(params: {
  train: SimulatedTradeSetup[];
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  needBenchmarks?: boolean;
}): SliceStrategySelection {
  const { train, market, moneyCfg, config, needBenchmarks = true } = params;
  const lockModels = config.lockSlExitModels === true;
  const emptyRes: SliceStrategySelection = {
    selectedZoneKeys: [],
    filter: null,
    effectiveSlMode: market.slMode,
    effectiveExitModel: market.exitModel,
    candidateMeta: new Map(),
    benchmarkRules: [],
  };
  if (train.length === 0) return emptyRes;

  const metaByKey = new Map<string, CandidateSelectionMeta>();
  const qualifyingRules: CandidateSelectionMeta[] = [];

  // Pre-bucket `train` once by exact, tf_role_family, and market.grouping to avoid O(Zones * N) scans
  const trainByExact = new Map<string, SimulatedTradeSetup[]>();
  const trainByTfFam = new Map<string, SimulatedTradeSetup[]>();
  const trainByMarketGroup =
    market.grouping === 'exact'
      ? trainByExact
      : market.grouping === 'tf_role_family'
      ? trainByTfFam
      : new Map<string, SimulatedTradeSetup[]>();

  for (let i = 0; i < train.length; i++) {
    const t = train[i];
    const exK = nodeTypeKeyOf(t);
    let exArr = trainByExact.get(exK);
    if (!exArr) {
      exArr = [];
      trainByExact.set(exK, exArr);
    }
    exArr.push(t);

    const tfFamK = nodeGroupKeyOf(t, 'tf_role_family');
    let tfArr = trainByTfFam.get(tfFamK);
    if (!tfArr) {
      tfArr = [];
      trainByTfFam.set(tfFamK, tfArr);
    }
    tfArr.push(t);

    if (market.grouping === 'role_family') {
      const rfK = nodeGroupKeyOf(t, 'role_family');
      let rfArr = trainByMarketGroup.get(rfK);
      if (!rfArr) {
        rfArr = [];
        trainByMarketGroup.set(rfK, rfArr);
      }
      rfArr.push(t);
    }
  }

  const mktHours = effectiveMarketHours(market.allowedHours);

  // 1) Mine recurring nested/causal sub-chains strictly inside `train` (zero look-ahead)
  const subMinTotal = Math.max(2, Math.min(10, config.minTrainTrades));
  const subHits = mineRecurringSubChains({
    pool: train,
    moneyCfg,
    lockedSlMode: lockModels ? market.slMode : undefined,
    lockedExitModel: lockModels ? market.exitModel : undefined,
    minTotalTrades: subMinTotal,
    minHalfTrades: Math.max(1, Math.floor(subMinTotal / 2)),
  });

  for (const hit of subHits) {
    const baseBucket =
      hit.baseGrouping === 'exact'
        ? trainByExact.get(hit.baseZoneKey)
        : hit.baseGrouping === 'tf_role_family'
        ? trainByTfFam.get(hit.baseZoneKey)
        : train.filter((t) => nodeGroupKeyOf(t, hit.baseGrouping) === hit.baseZoneKey);
    if (!baseBucket || baseBucket.length < subMinTotal) continue;
    const singleSubFilter: ZoneFilterFields = {
      allowedTfs: market.allowedTfs,
      allowedHours: mktHours,
      side: market.side,
      selectedZoneKeys: [hit.baseZoneKey],
      grouping: hit.baseGrouping,
      requiredMotif: hit.motif,
    };
    const matchedTrades = baseBucket.filter((t) => findMatchingZoneLockRule(t, singleSubFilter) !== null);
    const opt = optimizeCandidateModelsInTrain({
      trades: matchedTrades,
      moneyCfg,
      market,
      minTrainTrades: subMinTotal,
      minTrainPf: config.minTrainPf,
      lockSlExitModels: lockModels,
    });
    if (!opt) continue;
    const rule: ZoneFilterRule = {
      id: hit.id,
      label: hit.labelFa,
      allowedTfs: [...market.allowedTfs],
      allowedHours: [...mktHours],
      side: market.side,
      selectedZoneKeys: [hit.baseZoneKey],
      grouping: hit.baseGrouping,
      slMode: opt.slMode,
      exitModel: opt.exitModel,
      requiredMotif: hit.motif,
    };
    const meta: CandidateSelectionMeta = {
      zoneKey: hit.id,
      displayLabelFa: hit.labelFa,
      baseZoneKey: hit.baseZoneKey,
      grouping: hit.baseGrouping,
      requiredMotif: hit.motif,
      slMode: opt.slMode,
      exitModel: opt.exitModel,
      trainNetMoney: opt.netMoney,
      trainScore: opt.score,
      rule,
    };
    metaByKey.set(hit.id, meta);
    qualifyingRules.push(meta);
  }

  // 2) Single-zone candidates (only on residual trades not matched by qualifying sub-chains on same zone)
  const subRulesSorted = [...qualifyingRules].sort(
    (a, b) => ruleSpecificityScore(b.rule) - ruleSpecificityScore(a.rule)
  );
  const subRulesFilter: ZoneFilterFields | null =
    subRulesSorted.length > 0
      ? {
          allowedTfs: market.allowedTfs,
          allowedHours: mktHours,
          side: market.side,
          selectedZoneKeys: [],
          grouping: market.grouping,
          rules: subRulesSorted.map((sr) => sr.rule),
        }
      : null;

  const byZone = new Map<string, SimulatedTradeSetup[]>();
  const allSingleZoneKeys = new Set<string>();
  for (let i = 0; i < train.length; i++) {
    const t = train[i];
    const k = nodeGroupKeyOf(t, market.grouping);
    allSingleZoneKeys.add(k);
    if (subRulesFilter && findMatchingZoneLockRule(t, subRulesFilter) !== null) continue;
    let arr = byZone.get(k);
    if (!arr) {
      arr = [];
      byZone.set(k, arr);
    }
    arr.push(t);
  }

  const benchmarkRules: ZoneFilterRule[] = [];
  const precomputedResidualOpt = new Map<string, OptimizedModelCandidate | null>();
  if (needBenchmarks) {
    const benchMin = Math.min(2, Math.max(1, config.minTrainTrades));
    for (const zKey of allSingleZoneKeys) {
      const allZoneTrades = trainByMarketGroup.get(zKey) ?? [];
      const residualForKey = byZone.get(zKey);
      const samePool = residualForKey !== undefined && residualForKey.length === allZoneTrades.length;
      const dual = optimizeDualModelsInTrain({
        trades: allZoneTrades,
        moneyCfg,
        market,
        minTrainTrades: config.minTrainTrades,
        minTrainPf: config.minTrainPf,
        benchMinTrades: benchMin,
        lockSlExitModels: lockModels,
        requireAntiLuckShield: true,
      });
      if (samePool) {
        precomputedResidualOpt.set(zKey, dual.qualifying);
      }
      const optBench = dual.bench;
      if (optBench) {
        benchmarkRules.push({
          id: zKey,
          label: zKey,
          allowedTfs: [...market.allowedTfs],
          allowedHours: [...mktHours],
          side: market.side,
          selectedZoneKeys: [zKey],
          grouping: market.grouping,
          slMode: optBench.slMode,
          exitModel: optBench.exitModel,
        });
      } else if (allZoneTrades.length >= 2) {
        benchmarkRules.push({
          id: zKey,
          label: zKey,
          allowedTfs: [...market.allowedTfs],
          allowedHours: [...mktHours],
          side: market.side,
          selectedZoneKeys: [zKey],
          grouping: market.grouping,
          slMode: market.slMode,
          exitModel: market.exitModel,
        });
      }
    }
    for (const sr of subRulesSorted) {
      benchmarkRules.push(sr.rule);
    }
  }

  for (const [zKey, residualTrades] of byZone.entries()) {
    const opt = precomputedResidualOpt.has(zKey)
      ? precomputedResidualOpt.get(zKey)!
      : optimizeCandidateModelsInTrain({
          trades: residualTrades,
          moneyCfg,
          market,
          minTrainTrades: config.minTrainTrades,
          minTrainPf: config.minTrainPf,
          lockSlExitModels: lockModels,
          requireAntiLuckShield: true,
        });
    if (!opt) continue;
    const rule: ZoneFilterRule = {
      id: zKey,
      label: zKey,
      allowedTfs: [...market.allowedTfs],
      allowedHours: [...mktHours],
      side: market.side,
      selectedZoneKeys: [zKey],
      grouping: market.grouping,
      slMode: opt.slMode,
      exitModel: opt.exitModel,
    };
    const meta: CandidateSelectionMeta = {
      zoneKey: zKey,
      displayLabelFa: zKey,
      baseZoneKey: zKey,
      grouping: market.grouping,
      slMode: opt.slMode,
      exitModel: opt.exitModel,
      trainNetMoney: opt.netMoney,
      trainScore: opt.score,
      rule,
    };
    metaByKey.set(zKey, meta);
    qualifyingRules.push(meta);
  }

  if (qualifyingRules.length === 0) {
    return { ...emptyRes, benchmarkRules };
  }

  qualifyingRules.sort(
    (a, b) =>
      ruleSpecificityScore(b.rule) - ruleSpecificityScore(a.rule) ||
      b.trainScore - a.trainScore
  );

  const primary = qualifyingRules[0];
  return {
    selectedZoneKeys: qualifyingRules.map((q) => q.zoneKey),
    filter: {
      allowedTfs: [...market.allowedTfs],
      allowedHours: [...market.allowedHours],
      side: market.side,
      selectedZoneKeys: qualifyingRules.map((q) => q.zoneKey),
      grouping: market.grouping,
      rules: qualifyingRules.map((q) => q.rule),
    },
    effectiveSlMode: primary.slMode,
    effectiveExitModel: primary.exitModel,
    candidateMeta: metaByKey,
    benchmarkRules,
  };
}

const ALL_UTC_HOURS = Array.from({ length: 24 }, (_, h) => h);
const effectiveMarketHours = (hours: number[]): number[] =>
  hours.length > 0 ? [...hours] : [...ALL_UTC_HOURS];

export function selectSliceStrategy(params: {
  trainPool: SimulatedTradeSetup[];
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  evalTarget?: ValidationEvalTarget;
  basketRules?: ZoneFilterRule[];
  needBenchmarks?: boolean;
}): SliceStrategySelection {
  const { trainPool, market, moneyCfg, config, excludeH4Plus, riskThresholds } = params;
  const evalTarget = params.evalTarget ?? config.evalTarget;

  if (evalTarget === 'active_basket') {
    const activeRules = (params.basketRules ?? []).filter(Boolean);
    if (activeRules.length === 0) {
      return {
        selectedZoneKeys: [],
        filter: null,
        effectiveSlMode: market.slMode,
        effectiveExitModel: market.exitModel,
        candidateMeta: new Map(),
      };
    }
    const orderedRules = [...activeRules].sort(
      (a, b) => ruleSpecificityScore(b) - ruleSpecificityScore(a)
    );
    const metaByKey = new Map<string, CandidateSelectionMeta>();
    for (const r of orderedRules) {
      const k = r.id || r.label || 'rule';
      metaByKey.set(k, {
        zoneKey: k,
        displayLabelFa: r.label || k,
        baseZoneKey: r.selectedZoneKeys[0],
        grouping: r.grouping,
        requiredMotif: r.requiredMotif,
        slMode: r.slMode ?? market.slMode,
        exitModel: r.exitModel ?? market.exitModel,
        trainNetMoney: 0,
        trainScore: 0,
        rule: r,
      });
    }
    const trainFiltered = filterTestSetupsByMarket(trainPool, market);
    const benchZoneKeys = new Set<string>();
    for (const t of trainFiltered) benchZoneKeys.add(nodeGroupKeyOf(t, market.grouping));
    const benchmarkRules: ZoneFilterRule[] = [...benchZoneKeys].map((zKey) => ({
      id: `bench_${zKey}`,
      label: zKey,
      allowedTfs: [...market.allowedTfs],
      allowedHours: effectiveMarketHours(market.allowedHours),
      side: market.side,
      selectedZoneKeys: [zKey],
      grouping: market.grouping,
      slMode: market.slMode,
      exitModel: market.exitModel,
    }));
    const first = orderedRules[0];
    return {
      selectedZoneKeys: orderedRules.map((r) => r.id || r.label || 'rule'),
      filter: {
        allowedTfs: [...market.allowedTfs],
        allowedHours: [...market.allowedHours],
        side: market.side,
        selectedZoneKeys: [],
        grouping: market.grouping,
        rules: orderedRules,
      },
      effectiveSlMode: first.slMode ?? market.slMode,
      effectiveExitModel: first.exitModel ?? market.exitModel,
      candidateMeta: metaByKey,
      benchmarkRules,
    };
  }

  const train = filterTestSetupsByMarket(trainPool, market);
  if (evalTarget === 'discover_stable') {
    return discoverTrainSliceStrategy({
      train,
      market,
      moneyCfg,
      config,
      needBenchmarks: params.needBenchmarks ?? true,
    });
  }

  const fallback: SliceStrategySelection = {
    selectedZoneKeys: [],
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
  ignoreMarketFilter?: boolean;
}): SliceEvalSummary {
  const { testPool, filter, market, moneyCfg, slMode, exitModel, ignoreMarketFilter } = params;
  if (!filter) return EMPTY_SLICE_SUMMARY;

  const hasRules = Boolean(filter.rules && filter.rules.length > 0);
  if (hasRules) {
    const basePool = ignoreMarketFilter ? testPool : filterTestSetupsByMarket(testPool, market);
    const scopedFilter: ZoneFilterFields = ignoreMarketFilter
      ? filter
      : {
          ...filter,
          allowedTfs: market.allowedTfs,
          allowedHours: effectiveMarketHours(market.allowedHours),
          side: market.side,
          rules: filter.rules!.map((r) => ({
            ...r,
            allowedTfs: [...market.allowedTfs],
            allowedHours: effectiveMarketHours(market.allowedHours),
            side: market.side,
          })),
        };
    const sim = computePortfolioSimulation(basePool, {
      ...moneyCfg,
      exitModel,
      slModeOverride: slMode,
      zoneFilter: scopedFilter,
      usePerRuleModels: true,
    });
    const k = sim.kpis;
    const setupToZoneKey = new Map<string, string>(
      sim.evaluatedTrades.map((t) => [
        t.setup.id,
        t.matchedRuleId || nodeGroupKeyOf(t.setup, filter.grouping),
      ])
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
  candidateMeta?: Map<string, CandidateSelectionMeta>;
}

export type ZoneStabilityStatus = 'stable' | 'mixed' | 'unstable';

export interface ZoneStabilityRow {
  zoneKey: string;
  displayLabelFa?: string;
  baseZoneKey?: string;
  grouping?: NodeGroupingMode;
  requiredMotif?: SubChainMotifSpec;
  recommendedSlMode?: StopLossMode;
  recommendedExitModel?: ExitStrategyModel;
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
  maxStagnationDays: number;
  activeMonths: number;
  profitableMonths: number;
  totalMonths: number;
  profitableMonthsPct: number | null;
  monthlyCells: MonthlyCell[];
  status: ZoneStabilityStatus;
}

/**
 * Cross-slice zone stability: a slice where the zone was selected but produced 0 closed
 * OOS trades does NOT count in activeSelectedOosCount, so quiet windows never mark a
 * low-frequency zone unstable.
 */
export function buildZoneStabilityRows(
  slices: ValidationSliceRow[],
  config: ValidationLabConfig,
  rangeFromMs?: number,
  rangeToMs?: number
): ZoneStabilityRow[] {
  const keys = new Set<string>();
  const sliceSelectedSets: Array<Set<string>> = new Array(slices.length);
  const sliceTradesByZone: Array<Map<string, EvaluatedMoneyTrade[]>> = new Array(slices.length);

  for (let si = 0; si < slices.length; si++) {
    const s = slices[si];
    const selSet = new Set<string>();
    for (let k = 0; k < s.selectedZoneKeys.length; k++) {
      const zk = s.selectedZoneKeys[k];
      selSet.add(zk);
      keys.add(zk);
    }
    sliceSelectedSets[si] = selSet;

    const byZone = new Map<string, EvaluatedMoneyTrade[]>();
    const evTrades = s.strategy.evaluatedTrades;
    const zMap = s.strategy.setupToZoneKey;
    for (let ti = 0; ti < evTrades.length; ti++) {
      const et = evTrades[ti];
      const zk = zMap.get(et.setup.id);
      if (zk === undefined) continue;
      let bucket = byZone.get(zk);
      if (!bucket) {
        bucket = [];
        byZone.set(zk, bucket);
      }
      bucket.push(et);
    }
    sliceTradesByZone[si] = byZone;
  }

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
    const zoneOosTrades: EvaluatedMoneyTrade[] = [];
    let metaSample: CandidateSelectionMeta | undefined;
    const modelVotes = new Map<
      string,
      { slMode: StopLossMode; exitModel: ExitStrategyModel; count: number; oosNet: number }
    >();
    for (let si = 0; si < slices.length; si++) {
      if (!sliceSelectedSets[si].has(zoneKey)) continue;
      const s = slices[si];
      selectedCount++;
      const cm = s.candidateMeta?.get(zoneKey);
      if (cm && !metaSample) metaSample = cm;
      let sliceTrades = 0;
      let sliceNet = 0;
      const matchedInSlice = sliceTradesByZone[si].get(zoneKey);
      if (matchedInSlice) {
        for (let ti = 0; ti < matchedInSlice.length; ti++) {
          const et = matchedInSlice[ti];
          zoneOosTrades.push(et);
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
      }
      if (cm) {
        const mk = `${cm.slMode}|${cm.exitModel}`;
        const prev = modelVotes.get(mk) ?? {
          slMode: cm.slMode,
          exitModel: cm.exitModel,
          count: 0,
          oosNet: 0,
        };
        prev.count++;
        prev.oosNet += sliceNet;
        modelVotes.set(mk, prev);
      }
      if (sliceTrades > 0) {
        active++;
        if (sliceNet > 0) profitable++;
      }
    }
    let dominantVote: { slMode: StopLossMode; exitModel: ExitStrategyModel; count: number; oosNet: number } | null = null;
    for (const v of modelVotes.values()) {
      if (
        !dominantVote ||
        v.count > dominantVote.count ||
        (v.count === dominantVote.count && v.oosNet > dominantVote.oosNet)
      ) {
        dominantVote = v;
      }
    }
    const selectedPct = slices.length > 0 ? (100 * selectedCount) / slices.length : 0;
    const oosWinSlicesPct = active > 0 ? (100 * profitable) / active : 0;
    const oosWinRate = wins + losses > 0 ? (100 * wins) / (wins + losses) : 0;
    const oosProfitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0;
    const minOosTrades = Math.max(0, config.stableMinOosTrades);
    const sampleOk =
      selectedCount >= 2 && active >= 2 && trades >= minOosTrades && slices.length > 0;
    const stag = computeStagnationStats(zoneOosTrades, rangeFromMs ?? 0, rangeToMs ?? 0);
    const stagnationOk =
      config.maxStagnationDays <= 0 || stag.maxStagnationDays <= config.maxStagnationDays;
    const monthsOk =
      config.stableMinProfitableMonthsPct <= 0 ||
      stag.activeMonths < 3 ||
      (stag.profitableMonthsPct ?? 0) >= config.stableMinProfitableMonthsPct;
    let status: ZoneStabilityStatus;
    if (!sampleOk) status = 'unstable';
    else if (
      selectedPct >= config.stableMinSelectPct &&
      oosWinSlicesPct >= config.stableMinOosWinPct &&
      oosWinRate >= config.stableMinOosWinPct &&
      stagnationOk &&
      monthsOk
    )
      status = 'stable';
    else status = 'mixed';
    rows.push({
      zoneKey,
      ...(metaSample?.displayLabelFa ? { displayLabelFa: metaSample.displayLabelFa } : {}),
      ...(metaSample?.baseZoneKey ? { baseZoneKey: metaSample.baseZoneKey } : {}),
      ...(metaSample?.grouping ? { grouping: metaSample.grouping } : {}),
      ...(metaSample?.requiredMotif ? { requiredMotif: metaSample.requiredMotif } : {}),
      ...(dominantVote
        ? {
            recommendedSlMode: dominantVote.slMode,
            recommendedExitModel: dominantVote.exitModel,
          }
        : {}),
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
      maxStagnationDays: stag.maxStagnationDays,
      activeMonths: stag.activeMonths,
      profitableMonths: stag.profitableMonths,
      totalMonths: stag.totalMonths,
      profitableMonthsPct: stag.profitableMonthsPct,
      monthlyCells: stag.monthlyCells,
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
  oosStagnation: StagnationMonthlyStats;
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
    oosStagnation: computeStagnationStats([], 0, 0),
  };
}

export interface WalkForwardShardOutput {
  status: WalkForwardResult['status'];
  reasonFa?: string;
  oosStartMs: number;
  oosEndMs: number;
  rollingSteps: ValidationSliceRow[];
  anchoredSteps: ValidationSliceRow[];
  baselineSetupIds: string[];
}

export function countWalkForwardTotalSteps(params: {
  minTimeMs: number;
  maxTimeMs: number;
  config: Pick<ValidationLabConfig, 'trainDays' | 'stepDays'>;
}): number {
  const trainMs = params.config.trainDays * DAY_MS;
  const stepMs = params.config.stepDays * DAY_MS;
  if (params.maxTimeMs - params.minTimeMs < trainMs + stepMs) return 0;
  const oosStartMs = params.minTimeMs + trainMs;
  let count = 0;
  for (let t = oosStartMs; t + stepMs <= params.maxTimeMs + 1; t += stepMs) count++;
  return count;
}

export function runWalkForwardStepShard(params: {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  evalTarget?: ValidationEvalTarget;
  basketRules?: ZoneFilterRule[];
  stepIndices?: number[];
  onProgress?: (done: number, total: number) => void;
}): WalkForwardShardOutput {
  const { pool, minTimeMs, maxTimeMs, market, moneyCfg, config, excludeH4Plus, riskThresholds } =
    params;
  const activeTarget = params.evalTarget ?? config.evalTarget;
  const checkAllModels =
    config.selectionMode === 'smart_analyzer' ||
    (activeTarget === 'discover_stable' && config.lockSlExitModels !== true);
  const trainMs = config.trainDays * DAY_MS;
  const stepMs = config.stepDays * DAY_MS;
  const oosStartMs = minTimeMs + trainMs;
  const oosEndMs = maxTimeMs;

  if (pool.length === 0) {
    return {
      status: 'insufficient_data',
      reasonFa: 'هیچ معامله‌ای برای اعتبارسنجی وجود ندارد.',
      oosStartMs,
      oosEndMs,
      rollingSteps: [],
      anchoredSteps: [],
      baselineSetupIds: [],
    };
  }
  if (maxTimeMs - minTimeMs < trainMs + stepMs) {
    return {
      status: 'insufficient_data',
      reasonFa: 'بازه زمانی داده‌ها برای آموزش و آزمون کافی نیست.',
      oosStartMs,
      oosEndMs,
      rollingSteps: [],
      anchoredSteps: [],
      baselineSetupIds: [],
    };
  }

  const baselineFilter: ZoneFilterFields = {
    allowedTfs: [...market.allowedTfs],
    allowedHours: [...market.allowedHours],
    side: market.side,
    selectedZoneKeys: [],
    grouping: market.grouping,
  };

  const stepStarts: number[] = [];
  for (let t = oosStartMs; t + stepMs <= maxTimeMs + 1; t += stepMs) {
    stepStarts.push(t);
  }
  const indicesToRun = params.stepIndices
    ? params.stepIndices.filter((i) => i >= 0 && i < stepStarts.length)
    : stepStarts.map((_, i) => i);

  const rollingSteps: ValidationSliceRow[] = [];
  const anchoredSteps: ValidationSliceRow[] = [];
  const baselineSetupIds: string[] = [];
  const shardTotal = Math.max(1, indicesToRun.length);

  for (let k = 0; k < indicesToRun.length; k++) {
    const idx = indicesToRun[k];
    const testStartMs = stepStarts[idx];
    const testEndMs = testStartMs + stepMs;
    const slicePool = pool.filter((s) => s.entryTimeMs < testEndMs);
    const rows: ValidationSliceRow[] = [];

    for (const kind of ['rolling', 'anchored'] as const) {
      const trainStartMs = kind === 'anchored' ? minTimeMs : testStartMs - trainMs;
      const baseWinPool =
        kind === 'anchored' ? slicePool : slicePool.filter((s) => s.entryTimeMs >= trainStartMs);
      const purged = purgeTrainingSetupsMultiBlock({
        pool: baseWinPool,
        testBlocks: [{ startMs: testStartMs, endMs: testEndMs }],
        embargoMs: 0,
        selectionMode: config.selectionMode,
        checkAllModels,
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
        evalTarget: activeTarget,
        basketRules: params.basketRules,
        needBenchmarks: false,
      });
      const strategy = evaluateSliceFilter({
        testPool: purged.test,
        filter: sel.filter,
        market,
        moneyCfg,
        slMode: sel.effectiveSlMode,
        exitModel: sel.effectiveExitModel,
        ignoreMarketFilter: activeTarget === 'active_basket',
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
        candidateMeta: sel.candidateMeta,
      });
    }

    for (const bt of rows[0].baseline.evaluatedTrades) {
      baselineSetupIds.push(bt.setup.id);
    }
    rollingSteps.push(rows[0]);
    anchoredSteps.push(rows[1]);
    params.onProgress?.(k + 1, shardTotal);
  }

  return {
    status: 'ready',
    oosStartMs,
    oosEndMs,
    rollingSteps,
    anchoredSteps,
    baselineSetupIds,
  };
}

export function assembleWalkForwardFromShards(params: {
  shards: WalkForwardShardOutput[];
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
}): WalkForwardResult {
  const { shards, pool, minTimeMs, maxTimeMs, market, moneyCfg, config } = params;
  const trainMs = config.trainDays * DAY_MS;
  const stepMs = config.stepDays * DAY_MS;
  const oosStartMs = minTimeMs + trainMs;
  const oosEndMs = maxTimeMs;

  const makeInsufficient = (reasonFa: string): WalkForwardResult => ({
    status: 'insufficient_data',
    reasonFa,
    oosStartMs,
    oosEndMs,
    rolling: emptySeries('rolling'),
    anchored: emptySeries('anchored'),
    baselineSim: computePortfolioSimulation([], marketMoneyCfg(moneyCfg, market)),
    summaryLinesFa: [reasonFa],
  });

  if (pool.length === 0) return makeInsufficient('هیچ معامله‌ای برای اعتبارسنجی وجود ندارد.');
  if (maxTimeMs - minTimeMs < trainMs + stepMs) {
    return makeInsufficient('بازه زمانی داده‌ها برای آموزش و آزمون کافی نیست.');
  }
  for (const sh of shards) {
    if (sh.status !== 'ready') {
      return makeInsufficient(sh.reasonFa ?? 'بازه زمانی داده‌ها برای آموزش و آزمون کافی نیست.');
    }
  }

  const setupById = new Map<string, SimulatedTradeSetup>();
  for (let i = 0; i < pool.length; i++) setupById.set(pool[i].id, pool[i]);

  const rollingSteps: ValidationSliceRow[] = [];
  const anchoredSteps: ValidationSliceRow[] = [];
  const baselineByStep = new Map<number, SimulatedTradeSetup[]>();

  for (const sh of shards) {
    for (const rs of sh.rollingSteps) rollingSteps.push(rs);
    for (const asRow of sh.anchoredSteps) anchoredSteps.push(asRow);
  }
  rollingSteps.sort((a, b) => a.index - b.index);
  anchoredSteps.sort((a, b) => a.index - b.index);

  // Collect baseline setups in step order (supports both in-memory baseline.evaluatedTrades and wire baselineSetupIds)
  const baselineSetups: SimulatedTradeSetup[] = [];
  let hasDirectBaseline = false;
  for (const rs of rollingSteps) {
    if (rs.baseline.evaluatedTrades.length > 0) {
      hasDirectBaseline = true;
      for (const et of rs.baseline.evaluatedTrades) baselineSetups.push(et.setup);
    }
  }
  if (!hasDirectBaseline) {
    for (const sh of shards) {
      for (const id of sh.baselineSetupIds) {
        const s = setupById.get(id);
        if (s) baselineSetups.push(s);
      }
    }
  }
  void baselineByStep;

  const stitchedCfg: DashboardMoneyConfig = {
    ...moneyCfg,
    exitModel: market.exitModel,
    slModeOverride: undefined,
    zoneFilter: null,
    usePerRuleModels: false,
  };

  const rollingOos: SimulatedTradeSetup[] = [];
  const anchoredOos: SimulatedTradeSetup[] = [];
  const rollingSpecs = new Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>();
  const anchoredSpecs = new Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>();

  for (const rs of rollingSteps) {
    for (const et of rs.strategy.evaluatedTrades) {
      const fullSetup = setupById.get(et.setup.id) ?? et.setup;
      rollingOos.push(fullSetup);
      rollingSpecs.set(fullSetup.id, {
        slMode: et.appliedSlMode ?? market.slMode,
        exitModel: et.appliedExitModel ?? market.exitModel,
      });
    }
  }
  for (const asRow of anchoredSteps) {
    for (const et of asRow.strategy.evaluatedTrades) {
      const fullSetup = setupById.get(et.setup.id) ?? et.setup;
      anchoredOos.push(fullSetup);
      anchoredSpecs.set(fullSetup.id, {
        slMode: et.appliedSlMode ?? market.slMode,
        exitModel: et.appliedExitModel ?? market.exitModel,
      });
    }
  }

  const byEntry = (a: SimulatedTradeSetup, b: SimulatedTradeSetup) => a.entryTimeMs - b.entryTimeMs;
  const seriesOf = (
    kind: WalkForwardSeriesKind,
    steps: ValidationSliceRow[],
    oos: SimulatedTradeSetup[],
    specs: Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>
  ): WalkForwardSeriesResult => {
    const oosSim = computePortfolioSimulation([...oos].sort(byEntry), stitchedCfg, {
      perTradeSpecs: specs.size > 0 ? specs : undefined,
    });
    const stabilityRows = buildZoneStabilityRows(steps, config, oosStartMs, oosEndMs);
    return {
      kind,
      steps,
      oosSim,
      profitableSteps: steps.filter((s) => s.strategy.netMoney > 0).length,
      totalSteps: steps.length,
      totalPurged: steps.reduce((acc, s) => acc + s.purgedCount, 0),
      stabilityRows,
      stableZoneKeys: stabilityRows.filter((r) => r.status === 'stable').map((r) => r.zoneKey),
      oosStagnation: computeStagnationStats(oosSim.evaluatedTrades, oosStartMs, oosEndMs),
    };
  };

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

export function runWalkForwardValidation(params: {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  evalTarget?: ValidationEvalTarget;
  basketRules?: ZoneFilterRule[];
  onProgress?: (done: number, total: number) => void;
}): WalkForwardResult {
  const shard = runWalkForwardStepShard(params);
  return assembleWalkForwardFromShards({
    shards: [shard],
    pool: params.pool,
    minTimeMs: params.minTimeMs,
    maxTimeMs: params.maxTimeMs,
    market: params.market,
    moneyCfg: params.moneyCfg,
    config: params.config,
  });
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
  oosStagnation: StagnationMonthlyStats;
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
      oosStagnation: computeStagnationStats([], 0, 0),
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
  const stabilityRows = buildZoneStabilityRows(folds, config, minTimeMs, maxTimeMs);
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
    oosStagnation: computeStagnationStats(oosSim.evaluatedTrades, minTimeMs, maxTimeMs),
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

/**
 * Builds independent `ZoneFilterRule` entries from selected stability rows — preserving each
 * row's winning `recommendedSlMode`, `recommendedExitModel`, and `requiredMotif` (sorted
 * most-specific-first for First-Match-Wins execution).
 */
export function buildBasketRulesFromStabilityRows(params: {
  rows: ZoneStabilityRow[];
  market: FixedMarketFilter;
  sourcePrefix?: string;
}): ZoneFilterRule[] {
  const { rows, market } = params;
  const rules: ZoneFilterRule[] = rows.map((row, idx) => {
    const baseKey = row.baseZoneKey || row.zoneKey;
    const label = row.displayLabelFa || baseKey;
    return {
      id: `val_stable_${idx}_${row.zoneKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36)}`,
      label: params.sourcePrefix ? `${params.sourcePrefix}: ${label}` : label,
      allowedTfs: [...market.allowedTfs],
      allowedHours: effectiveMarketHours(market.allowedHours),
      side: market.side,
      selectedZoneKeys: [baseKey],
      grouping: row.grouping ?? market.grouping,
      slMode: row.recommendedSlMode ?? market.slMode,
      exitModel: row.recommendedExitModel ?? market.exitModel,
      ...(row.requiredMotif ? { requiredMotif: row.requiredMotif } : {}),
    };
  });
  return rules.sort((a, b) => ruleSpecificityScore(b) - ruleSpecificityScore(a));
}

// ---------------------------------------------------------------------------
// Combinatorial Purged Cross-Validation (CPCV + PBO) — F-09 / A-03
// ---------------------------------------------------------------------------

export type PboRiskVerdict = 'low_risk' | 'moderate_risk' | 'high_risk';

export interface CpcvSplitRow extends ValidationSliceRow {
  blockPair: [number, number];
  isOverfitSplit: boolean;
  oosMedianCandidateNet: number;
}

export interface CpcvPathResult {
  pathIndex: number;
  label: string;
  splitIndicesUsed: number[];
  sim: PortfolioSimulationResult;
}

export interface CpcvValidationResult {
  status: 'ready' | 'insufficient_data' | 'empty';
  reasonFa?: string;
  nBlocks: number;
  kTestBlocks: number;
  totalSplits: number;
  totalPaths: number;
  profitablePaths: number;
  pboPct: number;
  pboVerdict: PboRiskVerdict;
  totalPurged: number;
  splits: CpcvSplitRow[];
  paths: CpcvPathResult[];
  baselineSim: PortfolioSimulationResult;
  stabilityRows: ZoneStabilityRow[];
  stableZoneKeys: string[];
  summaryLinesFa: string[];
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export interface CpcvSplitBlockChunk {
  setups: SimulatedTradeSetup[];
  specs: Array<[string, { slMode: StopLossMode; exitModel: ExitStrategyModel }]>;
}

export interface CpcvShardOutput {
  status: CpcvValidationResult['status'];
  reasonFa?: string;
  nBlocks: number;
  splits: CpcvSplitRow[];
  overfitCount: number;
  totalPurged: number;
  splitBlockOos: Array<[string, CpcvSplitBlockChunk]>;
}

export function countCpcvTotalSplits(config: Pick<ValidationLabConfig, 'kFolds'>): number {
  const nBlocks = clamp(Math.floor(config.kFolds || 6), 4, 8);
  return (nBlocks * (nBlocks - 1)) / 2;
}

function buildCpcvPairs(nBlocks: number): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < nBlocks; i++) {
    for (let j = i + 1; j < nBlocks; j++) pairs.push([i, j]);
  }
  return pairs;
}

function makeEmptyCpcvResult(
  status: CpcvValidationResult['status'],
  reasonFa: string,
  nBlocks: number,
  moneyCfg: DashboardMoneyConfig,
  market: FixedMarketFilter
): CpcvValidationResult {
  return {
    status,
    reasonFa,
    nBlocks,
    kTestBlocks: 2,
    totalSplits: 0,
    totalPaths: 0,
    profitablePaths: 0,
    pboPct: 100,
    pboVerdict: 'high_risk',
    totalPurged: 0,
    splits: [],
    paths: [],
    baselineSim: computePortfolioSimulation([], marketMoneyCfg(moneyCfg, market)),
    stabilityRows: [],
    stableZoneKeys: [],
    summaryLinesFa: [reasonFa],
  };
}

/**
 * Evaluates a contiguous shard `[splitStartIdx, splitEndIdx)` of CPCV splits so multiple Web Workers
 * can execute disjoint CPCV split ranges in parallel and merge deterministically on the main thread.
 */
export function runCpcvSplitShard(params: {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  evalTarget?: ValidationEvalTarget;
  basketRules?: ZoneFilterRule[];
  splitStartIdx?: number;
  splitEndIdx?: number;
  onProgress?: (doneInShard: number, shardTotal: number) => void;
}): CpcvShardOutput {
  const { pool, minTimeMs, maxTimeMs, market, moneyCfg, config, excludeH4Plus, riskThresholds } =
    params;
  const activeTarget = params.evalTarget ?? config.evalTarget;
  const nBlocks = clamp(Math.floor(config.kFolds || 6), 4, 8);
  const checkAllModels =
    config.selectionMode === 'smart_analyzer' ||
    (activeTarget === 'discover_stable' && config.lockSlExitModels !== true);

  if (pool.length === 0) {
    return {
      status: 'empty',
      reasonFa: 'هیچ معامله‌ای برای آزمون CPCV وجود ندارد.',
      nBlocks,
      splits: [],
      overfitCount: 0,
      totalPurged: 0,
      splitBlockOos: [],
    };
  }
  const endBoundMs = maxTimeMs + 1;
  if (!(endBoundMs > minTimeMs)) {
    return {
      status: 'insufficient_data',
      reasonFa: 'بازه زمانی داده‌ها برای آزمون CPCV کافی نیست.',
      nBlocks,
      splits: [],
      overfitCount: 0,
      totalPurged: 0,
      splitBlockOos: [],
    };
  }

  const blockSpan = (endBoundMs - minTimeMs) / nBlocks;
  const blocks: PurgeBlockWindow[] = Array.from({ length: nBlocks }, (_, b) => ({
    startMs: Math.round(minTimeMs + b * blockSpan),
    endMs: b === nBlocks - 1 ? endBoundMs : Math.round(minTimeMs + (b + 1) * blockSpan),
  }));

  const pairs = buildCpcvPairs(nBlocks);
  const startIdx = clamp(Math.floor(params.splitStartIdx ?? 0), 0, pairs.length);
  const endIdx = clamp(Math.floor(params.splitEndIdx ?? pairs.length), startIdx, pairs.length);
  const shardTotal = Math.max(1, endIdx - startIdx);

  const embargoMs = Math.max(0, config.embargoHours) * 3_600_000;
  const baselineFilter: ZoneFilterFields = {
    allowedTfs: [...market.allowedTfs],
    allowedHours: [...market.allowedHours],
    side: market.side,
    selectedZoneKeys: [],
    grouping: market.grouping,
  };
  const byEntry = (a: SimulatedTradeSetup, b: SimulatedTradeSetup) => a.entryTimeMs - b.entryTimeMs;

  const splits: CpcvSplitRow[] = [];
  const splitBlockOos: Array<[string, CpcvSplitBlockChunk]> = [];
  let overfitCount = 0;
  let totalPurged = 0;

  for (let sIdx = startIdx; sIdx < endIdx; sIdx++) {
    const [bI, bJ] = pairs[sIdx];
    const blkI = blocks[bI];
    const blkJ = blocks[bJ];

    const purged = purgeTrainingSetupsMultiBlock({
      pool,
      testBlocks: [blkI, blkJ],
      embargoMs,
      selectionMode: config.selectionMode,
      checkAllModels,
      slMode: market.slMode,
      exitModel: market.exitModel,
    });
    totalPurged += purged.purgedCount;

    const sel = selectSliceStrategy({
      trainPool: purged.train,
      market,
      moneyCfg,
      config,
      excludeH4Plus,
      riskThresholds,
      evalTarget: activeTarget,
      basketRules: params.basketRules,
    });
    const strategy = evaluateSliceFilter({
      testPool: purged.test,
      filter: sel.filter,
      market,
      moneyCfg,
      slMode: sel.effectiveSlMode,
      exitModel: sel.effectiveExitModel,
      ignoreMarketFilter: activeTarget === 'active_basket',
    });
    const baseline = evaluateSliceFilter({
      testPool: purged.test,
      filter: baselineFilter,
      market,
      moneyCfg,
      slMode: market.slMode,
      exitModel: market.exitModel,
    });

    for (const blkId of [bI, bJ]) {
      const blkWin = blocks[blkId];
      const setups: SimulatedTradeSetup[] = [];
      const specs: Array<[string, { slMode: StopLossMode; exitModel: ExitStrategyModel }]> = [];
      for (const et of strategy.evaluatedTrades) {
        if (et.setup.entryTimeMs >= blkWin.startMs && et.setup.entryTimeMs < blkWin.endMs) {
          setups.push(et.setup);
          specs.push([
            et.setup.id,
            {
              slMode: et.appliedSlMode ?? sel.effectiveSlMode,
              exitModel: et.appliedExitModel ?? sel.effectiveExitModel,
            },
          ]);
        }
      }
      splitBlockOos.push([`${sIdx}:${blkId}`, { setups, specs }]);
    }

    // Fast pre-bucketed OOS benchmark evaluation on `purged.test` (avoids O(Benchmarks * TestTrades) rescans)
    const benchNets: number[] = [];
    const benchRules = sel.benchmarkRules ?? [];
    if (benchRules.length > 0 && market.allowedTfs.length > 0) {
      const mktAllowedTfsSet = new Set(market.allowedTfs);
      const testMarketSorted = filterTestSetupsByMarket(purged.test, market)
        .filter((s) => mktAllowedTfsSet.has(s.tfTag || 'M5'))
        .sort(byEntry);

      const testByExact = new Map<string, SimulatedTradeSetup[]>();
      const testByTfFam = new Map<string, SimulatedTradeSetup[]>();
      const testByRoleFam =
        market.grouping === 'role_family' ? new Map<string, SimulatedTradeSetup[]>() : null;

      for (let ti = 0; ti < testMarketSorted.length; ti++) {
        const s = testMarketSorted[ti];
        const exK = nodeTypeKeyOf(s);
        let exB = testByExact.get(exK);
        if (!exB) {
          exB = [];
          testByExact.set(exK, exB);
        }
        exB.push(s);

        const tfK = nodeGroupKeyOf(s, 'tf_role_family');
        let tfB = testByTfFam.get(tfK);
        if (!tfB) {
          tfB = [];
          testByTfFam.set(tfK, tfB);
        }
        tfB.push(s);

        if (testByRoleFam) {
          const rfK = nodeGroupKeyOf(s, 'role_family');
          let rfB = testByRoleFam.get(rfK);
          if (!rfB) {
            rfB = [];
            testByRoleFam.set(rfK, rfB);
          }
          rfB.push(s);
        }
      }

      for (let r = 0; r < benchRules.length; r++) {
        const br = benchRules[r];
        const hasContextGate =
          (typeof br.minRoomToWallR === 'number' && br.minRoomToWallR > 0) ||
          br.trendFilter === 'aligned_only' ||
          br.trendFilter === 'no_counter' ||
          br.requireLaunchedFromHtf === true ||
          br.forbidSharpSpike === true;

        if (br.selectedZoneKeys.length === 1 && !hasContextGate) {
          const zk = br.selectedZoneKeys[0];
          let bucket: SimulatedTradeSetup[] | undefined;
          if (br.grouping === 'exact') {
            bucket = testByExact.get(zk);
          } else if (br.grouping === 'tf_role_family') {
            const grpB = testByTfFam.get(zk);
            const exB = testByExact.get(zk);
            bucket = exB && exB.length > 0 ? testMarketSorted.filter((s) => nodeTypeKeyOf(s) === zk || nodeGroupKeyOf(s, 'tf_role_family') === zk) : grpB;
          } else {
            const grpB = testByRoleFam?.get(zk);
            const exB = testByExact.get(zk);
            bucket =
              exB && exB.length > 0
                ? testMarketSorted.filter(
                    (s) => nodeTypeKeyOf(s) === zk || nodeGroupKeyOf(s, 'role_family') === zk
                  )
                : grpB ?? testMarketSorted.filter((s) => nodeGroupKeyOf(s, 'role_family') === zk);
          }
          if (!bucket || bucket.length === 0) continue;
          const matched = br.requiredMotif
            ? bucket.filter((s) => matchesSubChainMotif(s, br.requiredMotif))
            : bucket;
          if (matched.length === 0) continue;
          const sim = computePortfolioSimulation(
            matched,
            {
              ...moneyCfg,
              slModeOverride: br.slMode ?? market.slMode,
              exitModel: br.exitModel ?? market.exitModel,
              zoneFilter: null,
              usePerRuleModels: false,
            },
            { kpisOnly: true, alreadySorted: true }
          );
          if (sim.kpis.totalTrades > 0) benchNets.push(sim.kpis.netProfit);
        } else {
          const ev = evaluateSliceFilter({
            testPool: purged.test,
            filter: {
              allowedTfs: br.allowedTfs,
              allowedHours: br.allowedHours,
              side: br.side,
              selectedZoneKeys: br.selectedZoneKeys,
              grouping: br.grouping,
              rules: [br],
            },
            market,
            moneyCfg,
            slMode: br.slMode ?? market.slMode,
            exitModel: br.exitModel ?? market.exitModel,
          });
          if (ev.trades > 0) benchNets.push(ev.netMoney);
        }
      }
    } else if (benchRules.length > 0) {
      for (let r = 0; r < benchRules.length; r++) {
        const br = benchRules[r];
        const ev = evaluateSliceFilter({
          testPool: purged.test,
          filter: {
            allowedTfs: br.allowedTfs,
            allowedHours: br.allowedHours,
            side: br.side,
            selectedZoneKeys: br.selectedZoneKeys,
            grouping: br.grouping,
            rules: [br],
          },
          market,
          moneyCfg,
          slMode: br.slMode ?? market.slMode,
          exitModel: br.exitModel ?? market.exitModel,
        });
        if (ev.trades > 0) benchNets.push(ev.netMoney);
      }
    }

    if (baseline.trades > 0 && activeTarget === 'active_basket') {
      benchNets.push(baseline.netMoney);
    }
    const oosMedianCandidateNet = medianOf(benchNets);
    const isOverfitSplit =
      strategy.trades === 0 ||
      strategy.netMoney <= 0 ||
      (benchNets.length >= 2 && strategy.netMoney < oosMedianCandidateNet - 1e-9);
    if (isOverfitSplit) overfitCount++;

    splits.push({
      index: sIdx,
      label: `${bI + 1},${bJ + 1}`,
      blockPair: [bI, bJ],
      trainStartMs: blocks[0].startMs,
      trainEndMs: blocks[nBlocks - 1].endMs,
      testStartMs: blkI.startMs,
      testEndMs: blkJ.endMs,
      trainTrades: purged.train.length,
      purgedCount: purged.purgedCount,
      selectedZoneKeys: sel.selectedZoneKeys,
      strategy,
      baseline,
      lowSample: strategy.trades < 5,
      candidateMeta: sel.candidateMeta,
      isOverfitSplit,
      oosMedianCandidateNet,
    });
    params.onProgress?.(sIdx - startIdx + 1, shardTotal);
  }

  return {
    status: 'ready',
    nBlocks,
    splits,
    overfitCount,
    totalPurged,
    splitBlockOos,
  };
}

export function assembleCpcvFromShards(params: {
  shards: CpcvShardOutput[];
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  evalTarget?: ValidationEvalTarget;
}): CpcvValidationResult {
  const { shards, pool, minTimeMs, maxTimeMs, market, moneyCfg, config } = params;
  const activeTarget = params.evalTarget ?? config.evalTarget;
  const nBlocks = clamp(Math.floor(config.kFolds || 6), 4, 8);
  const kTestBlocks = 2;

  if (pool.length === 0) {
    return makeEmptyCpcvResult(
      'empty',
      'هیچ معامله‌ای برای آزمون CPCV وجود ندارد.',
      nBlocks,
      moneyCfg,
      market
    );
  }
  const endBoundMs = maxTimeMs + 1;
  if (!(endBoundMs > minTimeMs)) {
    return makeEmptyCpcvResult(
      'insufficient_data',
      'بازه زمانی داده‌ها برای آزمون CPCV کافی نیست.',
      nBlocks,
      moneyCfg,
      market
    );
  }
  for (const sh of shards) {
    if (sh.status !== 'ready') {
      return makeEmptyCpcvResult(
        sh.status,
        sh.reasonFa ?? 'خطا در اجرای اسپلیت‌های CPCV',
        nBlocks,
        moneyCfg,
        market
      );
    }
  }

  const splits: CpcvSplitRow[] = [];
  const splitBlockOos = new Map<string, CpcvSplitBlockChunk>();
  let overfitCount = 0;
  let totalPurged = 0;

  for (const sh of shards) {
    overfitCount += sh.overfitCount;
    totalPurged += sh.totalPurged;
    for (const sp of sh.splits) splits.push(sp);
    for (const [k, chunk] of sh.splitBlockOos) splitBlockOos.set(k, chunk);
  }
  splits.sort((a, b) => a.index - b.index);

  const pairs = buildCpcvPairs(nBlocks);
  const splitByPair = new Map<string, number>();
  for (let sIdx = 0; sIdx < pairs.length; sIdx++) {
    const [bI, bJ] = pairs[sIdx];
    splitByPair.set(`${bI}:${bJ}`, sIdx);
  }

  const stitchedCfg: DashboardMoneyConfig = {
    ...moneyCfg,
    exitModel: market.exitModel,
    slModeOverride: undefined,
    zoneFilter: null,
    usePerRuleModels: false,
  };

  // Reconstruct phi = N - 1 full non-overlapping timeline paths
  const totalPaths = nBlocks - 1;
  const pathAssignments: Array<{ splitIndices: Set<number>; blocksToSplit: Map<number, number> }> =
    Array.from({ length: totalPaths }, () => ({
      splitIndices: new Set<number>(),
      blocksToSplit: new Map<number, number>(),
    }));

  if (nBlocks % 2 === 0) {
    const rot = Array.from({ length: nBlocks - 1 }, (_, i) => i);
    const fixed = nBlocks - 1;
    for (let p = 0; p < totalPaths; p++) {
      const assignPair = (u: number, v: number) => {
        const lo = Math.min(u, v);
        const hi = Math.max(u, v);
        const sIdx = splitByPair.get(`${lo}:${hi}`)!;
        pathAssignments[p].splitIndices.add(sIdx);
        pathAssignments[p].blocksToSplit.set(lo, sIdx);
        pathAssignments[p].blocksToSplit.set(hi, sIdx);
      };
      assignPair(rot[0], fixed);
      for (let r = 1; r < nBlocks / 2; r++) {
        assignPair(rot[r], rot[rot.length - r]);
      }
      rot.unshift(rot.pop()!);
    }
  } else {
    for (let b = 0; b < nBlocks; b++) {
      let p = 0;
      for (let o = 0; o < nBlocks; o++) {
        if (o === b) continue;
        const lo = Math.min(b, o);
        const hi = Math.max(b, o);
        const sIdx = splitByPair.get(`${lo}:${hi}`)!;
        pathAssignments[p].splitIndices.add(sIdx);
        pathAssignments[p].blocksToSplit.set(b, sIdx);
        p++;
      }
    }
  }

  const byEntry = (a: SimulatedTradeSetup, b: SimulatedTradeSetup) => a.entryTimeMs - b.entryTimeMs;
  const paths: CpcvPathResult[] = [];
  for (let p = 0; p < totalPaths; p++) {
    const pathSetups: SimulatedTradeSetup[] = [];
    const pathSpecs = new Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>();
    for (let b = 0; b < nBlocks; b++) {
      const sIdx = pathAssignments[p].blocksToSplit.get(b)!;
      const chunk = splitBlockOos.get(`${sIdx}:${b}`);
      if (!chunk) continue;
      for (const s of chunk.setups) pathSetups.push(s);
      for (const [id, sp] of chunk.specs) pathSpecs.set(id, sp);
    }
    const sim = computePortfolioSimulation([...pathSetups].sort(byEntry), stitchedCfg, {
      perTradeSpecs: pathSpecs.size > 0 ? pathSpecs : undefined,
    });
    paths.push({
      pathIndex: p,
      label: `مسیر ${p + 1}`,
      splitIndicesUsed: [...pathAssignments[p].splitIndices].sort((a, b) => a - b),
      sim,
    });
  }

  const allBaseSetups =
    activeTarget === 'active_basket'
      ? pool.filter((s) => s.entryTimeMs >= minTimeMs && s.entryTimeMs < endBoundMs)
      : filterTestSetupsByMarket(
          pool.filter((s) => s.entryTimeMs >= minTimeMs && s.entryTimeMs < endBoundMs),
          market
        );
  const baselineSim = computePortfolioSimulation([...allBaseSetups].sort(byEntry), {
    ...moneyCfg,
    exitModel: market.exitModel,
    slModeOverride: market.slMode,
    zoneFilter: null,
    usePerRuleModels: false,
  });

  const pboPct = splits.length > 0 ? Math.round((1000 * overfitCount) / splits.length) / 10 : 100;
  const pboVerdict: PboRiskVerdict =
    pboPct < 25 ? 'low_risk' : pboPct <= 45 ? 'moderate_risk' : 'high_risk';
  const profitablePaths = paths.filter((p) => p.sim.kpis.netProfit > 0).length;
  const stabilityRows = buildZoneStabilityRows(splits, config, minTimeMs, maxTimeMs);
  const stableZoneKeys = stabilityRows.filter((r) => r.status === 'stable').map((r) => r.zoneKey);

  return {
    status: 'ready',
    nBlocks,
    kTestBlocks,
    totalSplits: splits.length,
    totalPaths,
    profitablePaths,
    pboPct,
    pboVerdict,
    totalPurged,
    splits,
    paths,
    baselineSim,
    stabilityRows,
    stableZoneKeys,
    summaryLinesFa: [
      `تعداد اسپلیت‌ها: ${splits.length} | مسیرهای کامل بازسازی‌شده: ${totalPaths} (سودده: ${profitablePaths})`,
      `احتمال شانسی بودن (PBO): ${pboPct}٪`,
      `معاملات حذف‌شده ضدنشت: ${totalPurged}`,
    ],
  };
}

/**
 * Runs Combinatorial Purged Cross-Validation (k=2 test blocks across N=clamp(kFolds,4,8) partitions),
 * enforcing multi-block purge + embargo on every split, reconstructing all phi = N-1 full-timeline
 * non-overlapping OOS paths, and estimating Probability of Backtest Overfitting (PBO).
 */
export function runCpcvValidation(params: {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  evalTarget?: ValidationEvalTarget;
  basketRules?: ZoneFilterRule[];
  onProgress?: (done: number, total: number) => void;
}): CpcvValidationResult {
  const shard = runCpcvSplitShard(params);
  return assembleCpcvFromShards({
    shards: [shard],
    pool: params.pool,
    minTimeMs: params.minTimeMs,
    maxTimeMs: params.maxTimeMs,
    market: params.market,
    moneyCfg: params.moneyCfg,
    config: params.config,
    evalTarget: params.evalTarget,
  });
}

export function loadLockboxEnabled(defaultValue = false): boolean {
  const ls = getLocalStorage();
  if (!ls) return defaultValue;
  try {
    const raw = ls.getItem(LS_BACKTEST_LOCKBOX_KEY);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
    return defaultValue;
  } catch {
    return defaultValue;
  }
}

export function saveLockboxEnabled(enabled: boolean): void {
  const ls = getLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(LS_BACKTEST_LOCKBOX_KEY, enabled ? '1' : '0');
  } catch {
    /* storage full / unavailable */
  }
}

export interface LockboxUiReport {
  cutoffMs: number;
  endMs: number;
  visibleTradesCount: number;
  vaultRawCount: number;
  purgedBoundaryCount: number;
  evaluatedCount: number;
  winsCount: number;
  lossesCount: number;
  wrPctText: string;
  pfText: string;
  netDollarsText: string;
  maxDropPctText: string;
  isPositive: boolean;
  monthlyBars: Array<{
    ym: string;
    dollarsText: string;
    count: number;
    state: 'pos' | 'neg' | 'idle';
  }>;
  matchedIds: string[];
}

export function partitionBacktestLockboxPool(params: {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
}): {
  cutoffMs: number;
  devPool: SimulatedTradeSetup[];
  vaultPool: SimulatedTradeSetup[];
  purgedBoundaryCount: number;
} {
  if (!(params.maxTimeMs > params.minTimeMs) || params.pool.length === 0) {
    return {
      cutoffMs: params.maxTimeMs,
      devPool: params.pool,
      vaultPool: [],
      purgedBoundaryCount: 0,
    };
  }
  const cutoffMs =
    params.minTimeMs + Math.round((params.maxTimeMs - params.minTimeMs) * (1 - LOCKBOX_TAIL_RATIO));
  const purged = purgeTrainingSetupsMultiBlock({
    pool: params.pool,
    testBlocks: [{ startMs: cutoffMs, endMs: params.maxTimeMs + 1 }],
    embargoMs: 0,
    checkAllModels: true,
    slMode: 'atr_buffer',
    exitModel: 'scale_out_be',
  });
  return {
    cutoffMs,
    devPool: purged.train,
    vaultPool: purged.test,
    purgedBoundaryCount: purged.purgedCount,
  };
}

export function evaluateBasketOnLockbox(params: {
  vaultPool: SimulatedTradeSetup[];
  cutoffMs: number;
  maxTimeMs: number;
  moneyCfg: DashboardMoneyConfig;
  zoneFilter: ZoneFilterFields | null;
  usePerRuleModels: boolean;
  visibleTradesCount?: number;
  purgedBoundaryCount?: number;
}): LockboxUiReport | null {
  if (!params.zoneFilter) return null;
  const sim = computePortfolioSimulation(params.vaultPool, {
    ...params.moneyCfg,
    zoneFilter: params.zoneFilter,
    usePerRuleModels: params.usePerRuleModels,
  });
  const stag = computeStagnationStats(sim.evaluatedTrades, params.cutoffMs, params.maxTimeMs);
  return {
    cutoffMs: params.cutoffMs,
    endMs: params.maxTimeMs,
    visibleTradesCount: params.visibleTradesCount ?? 0,
    vaultRawCount: params.vaultPool.length,
    purgedBoundaryCount: params.purgedBoundaryCount ?? 0,
    evaluatedCount: sim.evaluatedTrades.length,
    winsCount: sim.kpis.wins,
    lossesCount: sim.kpis.losses,
    wrPctText: `${sim.kpis.winRate.toFixed(1)}٪`,
    pfText: Number.isFinite(sim.kpis.profitFactor) ? sim.kpis.profitFactor.toFixed(2) : '∞',
    netDollarsText: formatWholeDollar(sim.kpis.netProfit, { signed: true }),
    maxDropPctText: `${sim.kpis.maxEquityDdPct.toFixed(1)}٪`,
    isPositive: sim.kpis.netProfit > 0,
    monthlyBars: stag.monthlyCells.map((c) => ({
      ym: c.monthKey,
      dollarsText: formatWholeDollar(c.netMoney, { signed: true }),
      count: c.trades,
      state: c.trades === 0 ? 'idle' : c.netMoney >= 0 ? 'pos' : 'neg',
    })),
    matchedIds: sim.evaluatedTrades.map((t) => t.setup.id),
  };
}
