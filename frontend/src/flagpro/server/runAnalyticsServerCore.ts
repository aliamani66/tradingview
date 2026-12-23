import type { StoredRun } from '../backtest/backtestApi';
import { stitchClientTrades } from '../backtest/chunkedRunner';
import type { BacktestTrade } from '../backtest/tradePass';
import type {
  ExitStrategyModel,
  FlagProComputedSnapshot,
  FlagProSettings,
  SimulatedTradeSetup,
  StopLossMode,
  ZoneFilterFields,
  ZoneFilterRule,
} from '../types';
import {
  buildFourSlModeBattle,
  buildPeriodBreakdowns,
  buildScaleOutComparison,
  computePortfolioSimulation,
  computeStagnationStats,
  computeWeeklyStats,
  type DashboardMoneyConfig,
  type EquityPoint,
  type EvaluatedMoneyTrade,
  type PortfolioKpis,
  type StagnationMonthlyStats,
} from '../dashboard/analyticsEngine';
import {
  analyzeBacktestRun,
  type BacktestAnalysisReport,
  extractStrategyCategories,
  isUnidentifiedSimpleFlag,
  type StrategyCategories,
  type UnifiedBasketResult,
  unifyBasketWithBestModels,
} from '../dashboard/backtestAnalyzer';
import type { DatasetScopeMode } from '../dashboard/dashboardTypes';
import { runToSnapshot } from '../dashboard/dataSource';
import { formatEquityDateTime, getEquityTimeSpan } from '../dashboard/equityDateAxis';
import {
  buildDashboardJournalCsv,
  filterJournalRows,
  type JournalFilterState,
  journalSortValue,
  toInspectableBacktestTrade,
} from '../dashboard/journalExportUtils';
import { buildMouthDpTable } from '../dashboard/mouthDpTable';
import {
  buildNodeTypeTable,
  buildTimeframeSummary,
  nodeGroupKeyOf,
  type NodeGroupingMode,
  splitTimeMs,
} from '../dashboard/nodeTypeTable';
import { buildReactionTable } from '../dashboard/reactionTable';
import type { RiskThresholds } from '../dashboard/riskClasses';
import { resolveActiveSetupPool, resolveHeaderActiveSetups } from '../dashboard/setupPoolUtils';
import { sortByKey, type TableSortState } from '../dashboard/tableSort';
import {
  evaluateBasketOnLockbox,
  type LockboxUiReport,
  partitionBacktestLockboxPool,
} from '../dashboard/validationLab';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';

export { stitchClientTrades };

export interface RunCacheKey {
  sqlitePath?: string;
  runId: string;
  updatedAtMs: number;
  tradesCount: number;
  status: string;
}

interface CacheEntry {
  count: number;
  sig: string;
  runId: string;
  sqlitePath: string;
  snapshot: FlagProComputedSnapshot;
}

function makeCacheSig(key: RunCacheKey): string {
  return `${key.sqlitePath || ''}::${key.runId}::${key.updatedAtMs}::${key.tradesCount}::${key.status}`;
}

export class RunSnapshotCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, CacheEntry>();

  private readonly pending = new Map<string, {
    key: RunCacheKey;
    result: Promise<FlagProComputedSnapshot>;
  }>();

  constructor(maxEntries = 2, private readonly maxCachedTrades = 250_000) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  private slotKey(key: Pick<RunCacheKey, 'sqlitePath' | 'runId'>): string {
    return `${key.sqlitePath || ''}::${key.runId}`;
  }

  get(key: RunCacheKey): FlagProComputedSnapshot | null {
    const slot = this.slotKey(key);
    const hit = this.map.get(slot);
    if (!hit) return null;
    if (hit.sig !== makeCacheSig(key)) {
      this.map.delete(slot);
      return null;
    }
    // Refresh LRU order
    this.map.delete(slot);
    this.map.set(slot, hit);
    return hit.snapshot;
  }

  getOrLoad(key: RunCacheKey, loadRun: () => StoredRun): FlagProComputedSnapshot {
    const cached = this.get(key);
    if (cached) return cached;
    this.reserve(key.tradesCount);
    return this.insert(key, runToSnapshot(loadRun()));
  }

  getOrLoadAsync(key: RunCacheKey, loadRun: () => Promise<StoredRun>): Promise<FlagProComputedSnapshot> {
    const cached = this.get(key);
    if (cached) return Promise.resolve(cached);
    const slot = this.slotKey(key);
    const inflight = this.pending.get(slot);
    if (inflight && makeCacheSig(key) === makeCacheSig(inflight.key)) return inflight.result;
    this.reserve(key.tradesCount);
    const result = Promise.resolve().then(loadRun).then(run => {
      const snapshot = runToSnapshot(run);
      if (this.pending.get(slot)?.result !== result) return snapshot;
      return this.insert(key, snapshot);
    }).finally(() => {
      if (this.pending.get(slot)?.result === result) this.pending.delete(slot);
    });
    this.pending.set(slot, { key, result });
    return result;
  }

  private reserve(count: number) {
    let total = count;
    for (const e of this.map.values()) total += e.count;
    for (const [slot, entry] of this.map) {
      if (this.map.size < this.maxEntries && total <= this.maxCachedTrades &&
          count <= 150_000 && entry.count <= 150_000) break;
      this.map.delete(slot);
      total -= entry.count;
    }
  }

  private insert(key: RunCacheKey, snapshot: FlagProComputedSnapshot) {
    const slot = this.slotKey(key);
    this.map.delete(slot);
    const count = Math.max(key.tradesCount, snapshot.trades.length);
    this.reserve(count);
    this.map.set(slot, {
      count,
      sig: makeCacheSig(key),
      runId: key.runId,
      sqlitePath: key.sqlitePath || '',
      snapshot,
    });
    return snapshot;
  }

  invalidate(runId?: string, sqlitePath?: string): number {
    for (const [slot, {key}] of this.pending) {
      if ((!runId || key.runId === runId) && (!sqlitePath || key.sqlitePath === sqlitePath)) {
        this.pending.delete(slot);
      }
    }
    if (!runId) {
      const removed = this.map.size;
      if (!sqlitePath) {
        this.map.clear();
        return removed;
      }
      let count = 0;
      for (const [k, v] of this.map.entries()) {
        if (v.sqlitePath === sqlitePath) {
          this.map.delete(k);
          count += 1;
        }
      }
      return count;
    }
    let count = 0;
    for (const [k, v] of this.map.entries()) {
      if (v.runId === runId && (!sqlitePath || v.sqlitePath === sqlitePath)) {
        this.map.delete(k);
        count += 1;
      }
    }
    return count;
  }

  get size(): number {
    return this.map.size;
  }
}

/** Strips heavy trade references from equity curve points and downsamples while preserving shape & max DD. */
export function slimEquityCurve(curve: EquityPoint[], maxPoints = 4000): EquityPoint[] {
  const n = curve.length;
  if (n === 0) return [];
  const cap = Math.max(2, Math.floor(maxPoints));
  if (n <= cap) {
    return curve.map((p) => (p.trade === null ? p : { ...p, trade: null }));
  }

  const chosen = new Set<number>([0, n - 1]);
  const interior = n - 2;
  // Reserve 2 slots for endpoints, up to 4 representative points per bucket.
  const bucketBudget = Math.max(1, Math.floor((cap - 2) / 4));
  const bucketSize = Math.max(1, Math.ceil(interior / bucketBudget));

  for (let start = 1; start < n - 1; start += bucketSize) {
    const end = Math.min(n - 1, start + bucketSize);
    let minFloatIdx = start;
    let maxBalIdx = start;
    let maxDdPctIdx = start;
    const lastIdx = end - 1;

    for (let i = start + 1; i < end; i++) {
      if (curve[i].floatingEquity < curve[minFloatIdx].floatingEquity) minFloatIdx = i;
      if (curve[i].balance > curve[maxBalIdx].balance) maxBalIdx = i;
      if (curve[i].equityDdPct > curve[maxDdPctIdx].equityDdPct) maxDdPctIdx = i;
    }

    chosen.add(minFloatIdx);
    chosen.add(maxBalIdx);
    chosen.add(maxDdPctIdx);
    chosen.add(lastIdx);
  }

  const indices = Array.from(chosen).sort((a, b) => a - b);
  return indices.map((idx) => {
    const p = curve[idx];
    return p.trade === null ? p : { ...p, trade: null };
  });
}

export interface RunOverviewParams {
  lockboxEnabled: boolean;
  excludeSimpleFlags: boolean;
  excludeH4Plus: boolean;
  scopeMode: DatasetScopeMode;
  moneyCfg: DashboardMoneyConfig;
  analyzerFilter: ZoneFilterFields | null;
  basketOverrideMode: 'per_rule' | 'global_override';
  revealLockbox?: boolean;
}

export interface ActiveRunSpanInfo {
  minTimeMs: number;
  cutoffMs: number;
  maxTimeMs: number;
  devCount: number;
  vaultCount: number;
  purgedCount: number;
}

export interface RunOverviewResponse {
  symbol: string;
  digits: number;
  pointSize: number;
  pipSize: number;
  minTimeMs: number;
  maxTimeMs: number;
  rawMinTimeMs: number;
  rawMaxTimeMs: number;
  activeSettings: FlagProSettings;
  rawPoolCount: number;
  unmaskedRawPoolCount: number;
  activeSetupsCount: number;
  activeRunSpanInfo: ActiveRunSpanInfo | null;
  kpis: PortfolioKpis;
  curve: EquityPoint[];
  stagnationStats: StagnationMonthlyStats;
  equityDateSpan: { start: string; end: string };
  lockboxReport: LockboxUiReport | null;
}

export interface PreparedRunContext {
  effectiveSnapshot: FlagProComputedSnapshot;
  unmaskedRawPool: SimulatedTradeSetup[];
  lockboxPartition: ReturnType<typeof partitionBacktestLockboxPool> | null;
  activeRunSpanInfo: ActiveRunSpanInfo | null;
  rawPool: SimulatedTradeSetup[];
  activeSetups: SimulatedTradeSetup[];
  sim: ReturnType<typeof computePortfolioSimulation>;
}

/** Shared preparation matching FlagProDashboardApp order (lockbox -> simple flag filter -> zone filter -> H4+ filter -> portfolio sim). */
export function prepareRunContext(
  rawSnapshot: FlagProComputedSnapshot,
  params: RunOverviewParams
): PreparedRunContext {
  const {
    lockboxEnabled,
    excludeSimpleFlags,
    excludeH4Plus,
    scopeMode,
    moneyCfg,
    analyzerFilter,
    basketOverrideMode,
  } = params;

  const baseEval =
    rawSnapshot.allEvaluatedTrades && rawSnapshot.allEvaluatedTrades.length > 0
      ? rawSnapshot.allEvaluatedTrades
      : rawSnapshot.trades || [];

  const rawSnapshotPartition =
    lockboxEnabled && rawSnapshot.maxTimeMs > rawSnapshot.minTimeMs
      ? partitionBacktestLockboxPool({
          pool: baseEval,
          minTimeMs: rawSnapshot.minTimeMs,
          maxTimeMs: rawSnapshot.maxTimeMs,
        })
      : null;

  let effectiveSnapshot: FlagProComputedSnapshot = rawSnapshot;
  if (rawSnapshotPartition) {
    const devRefSet = new Set(rawSnapshotPartition.devPool);
    const devIdSet = new Set(rawSnapshotPartition.devPool.map((t) => t.id));
    const maskedTrades = (rawSnapshot.trades || []).filter(
      (t) => devRefSet.has(t) || devIdSet.has(t.id)
    );
    effectiveSnapshot = {
      ...rawSnapshot,
      trades: maskedTrades,
      allEvaluatedTrades:
        rawSnapshot.allEvaluatedTrades.length > 0 ? rawSnapshotPartition.devPool : [],
      maxTimeMs: Math.max(rawSnapshot.minTimeMs, rawSnapshotPartition.cutoffMs - 1),
    };
  }

  const unmaskedRawPool = excludeSimpleFlags
    ? baseEval.filter((t) => !isUnidentifiedSimpleFlag(t))
    : baseEval;

  const lockboxPartition = !rawSnapshotPartition
    ? null
    : !excludeSimpleFlags
      ? rawSnapshotPartition
      : partitionBacktestLockboxPool({
          pool: unmaskedRawPool,
          minTimeMs: rawSnapshot.minTimeMs,
          maxTimeMs: rawSnapshot.maxTimeMs,
        });

  const activeRunSpanInfo: ActiveRunSpanInfo | null = lockboxPartition
    ? {
        minTimeMs: rawSnapshot.minTimeMs,
        cutoffMs: lockboxPartition.cutoffMs,
        maxTimeMs: rawSnapshot.maxTimeMs,
        devCount: lockboxPartition.devPool.length,
        vaultCount: lockboxPartition.vaultPool.length,
        purgedCount: lockboxPartition.purgedBoundaryCount,
      }
    : null;

  const snapPool =
    effectiveSnapshot.allEvaluatedTrades && effectiveSnapshot.allEvaluatedTrades.length > 0
      ? effectiveSnapshot.allEvaluatedTrades
      : effectiveSnapshot.trades || [];
  const rawPool = excludeSimpleFlags
    ? snapPool.filter((t) => !isUnidentifiedSimpleFlag(t))
    : snapPool;

  let base = resolveActiveSetupPool({
    snapshot: effectiveSnapshot,
    isRunSource: true,
    scopeMode,
    rawPool,
    analyzerFilter,
  });
  if (analyzerFilter) {
    base = base.filter((t) => tradeMatchesZoneFilter(t, analyzerFilter));
  }
  const activeSetups = resolveHeaderActiveSetups({
    pool: base,
    analyzerFilter,
    excludeH4Plus,
  });

  const sim = computePortfolioSimulation(activeSetups, {
    ...moneyCfg,
    zoneFilter: analyzerFilter,
    usePerRuleModels: basketOverrideMode === 'per_rule',
  });

  return {
    effectiveSnapshot,
    unmaskedRawPool,
    lockboxPartition,
    activeRunSpanInfo,
    rawPool,
    activeSetups,
    sim,
  };
}

export function computeRunOverview(
  rawSnapshot: FlagProComputedSnapshot,
  params: RunOverviewParams
): RunOverviewResponse {
  const ctx = prepareRunContext(rawSnapshot, params);
  const { effectiveSnapshot, unmaskedRawPool, lockboxPartition, activeRunSpanInfo, rawPool, activeSetups, sim } = ctx;

  const stagnationStats = computeStagnationStats(
    sim.evaluatedTrades,
    effectiveSnapshot.minTimeMs,
    effectiveSnapshot.maxTimeMs
  );
  const { minTs, maxTs } = getEquityTimeSpan(sim.curve);
  const equityDateSpan = {
    start: formatEquityDateTime(minTs).slice(0, 10),
    end: formatEquityDateTime(maxTs).slice(0, 10),
  };

  const lockboxReport =
    params.revealLockbox === true && lockboxPartition && params.analyzerFilter
      ? evaluateBasketOnLockbox({
          vaultPool: lockboxPartition.vaultPool,
          cutoffMs: lockboxPartition.cutoffMs,
          maxTimeMs: rawSnapshot.maxTimeMs,
          moneyCfg: params.moneyCfg,
          zoneFilter: params.analyzerFilter,
          usePerRuleModels: params.basketOverrideMode === 'per_rule',
          visibleTradesCount: lockboxPartition.devPool.length,
          purgedBoundaryCount: lockboxPartition.purgedBoundaryCount,
        })
      : null;

  return {
    symbol: rawSnapshot.symbol,
    digits: rawSnapshot.digits,
    pointSize: rawSnapshot.pointSize,
    pipSize: rawSnapshot.pipSize,
    minTimeMs: effectiveSnapshot.minTimeMs,
    maxTimeMs: effectiveSnapshot.maxTimeMs,
    rawMinTimeMs: rawSnapshot.minTimeMs,
    rawMaxTimeMs: rawSnapshot.maxTimeMs,
    activeSettings: rawSnapshot.activeSettings,
    rawPoolCount: rawPool.length,
    unmaskedRawPoolCount: unmaskedRawPool.length,
    activeSetupsCount: activeSetups.length,
    activeRunSpanInfo,
    kpis: sim.kpis,
    curve: slimEquityCurve(sim.curve, 4000),
    stagnationStats,
    equityDateSpan,
    lockboxReport,
  };
}

export type ServerTabId = 'kings' | 'reaction' | 'scaleout' | 'sl_battle' | 'timeframes' | 'weekly';

export interface RunTabRequest {
  tab: ServerTabId;
  commonParams: RunOverviewParams;
  kingsOpts?: {
    grouping?: NodeGroupingMode;
    tfFilter?: string;
    minSample?: number;
    tablesUseActiveFilter?: boolean;
    riskThresholds?: RiskThresholds;
  };
  reactionSlMode?: StopLossMode;
}

export function computeRunTab(rawSnapshot: FlagProComputedSnapshot, req: RunTabRequest) {
  const { tab, commonParams } = req;
  const ctx = prepareRunContext(rawSnapshot, commonParams);
  const { effectiveSnapshot, rawPool, activeSetups, sim } = ctx;
  const moneyCfg = commonParams.moneyCfg;
  const tablesUseActiveFilter = req.kingsOpts?.tablesUseActiveFilter ?? false;

  const getTablePool = (): {
    trades: EvaluatedMoneyTrade[];
    tableMoneyCfg: DashboardMoneyConfig;
  } => {
    if (tablesUseActiveFilter) {
      return {
        trades: sim.evaluatedTrades,
        tableMoneyCfg: {
          ...moneyCfg,
          zoneFilter: commonParams.analyzerFilter,
          usePerRuleModels: commonParams.basketOverrideMode === 'per_rule',
        },
      };
    }
    const rawSim =
      !commonParams.analyzerFilter && activeSetups.length === rawPool.length
        ? sim
        : computePortfolioSimulation(rawPool, moneyCfg);
    return {
      trades: rawSim.evaluatedTrades,
      tableMoneyCfg: moneyCfg,
    };
  };

  if (tab === 'kings') {
    const { trades: tablePoolTrades, tableMoneyCfg } = getTablePool();
    const grouping: NodeGroupingMode = req.kingsOpts?.grouping ?? 'exact';
    const tfFilter = req.kingsOpts?.tfFilter ?? 'ALL';
    const minSample = Math.max(1, Number(req.kingsOpts?.minSample ?? 3));
    const splitAt =
      effectiveSnapshot.maxTimeMs > effectiveSnapshot.minTimeMs
        ? splitTimeMs(effectiveSnapshot.minTimeMs, effectiveSnapshot.maxTimeMs)
        : undefined;
    const tfSummary = buildTimeframeSummary(tablePoolTrades);
    const nodeTypeRows = buildNodeTypeTable(tablePoolTrades, {
      minSample,
      splitAtMs: splitAt,
      grouping,
      tfFilter,
      slMode: tableMoneyCfg.slModeOverride,
      moneyCfg: tableMoneyCfg,
      riskThresholds: req.kingsOpts?.riskThresholds,
      evaluatedTrades: tablePoolTrades,
    });
    const mouthDpRows = buildMouthDpTable(tablePoolTrades);
    return {
      tab: 'kings' as const,
      rawCount: rawPool.length,
      activeCount: activeSetups.length,
      tfSummary,
      nodeTypeRows,
      mouthDpRows,
    };
  }

  if (tab === 'reaction') {
    const { trades: tablePoolTrades } = getTablePool();
    const reactionSlMode: StopLossMode = req.reactionSlMode ?? 'fixed_pips';
    return {
      tab: 'reaction' as const,
      reactionTable: buildReactionTable(
        tablePoolTrades.map((t) => t.setup),
        reactionSlMode
      ),
    };
  }

  if (tab === 'scaleout') {
    return {
      tab: 'scaleout' as const,
      scaleOutRows: buildScaleOutComparison(activeSetups, moneyCfg),
    };
  }

  if (tab === 'sl_battle') {
    const rawBattle = buildFourSlModeBattle(activeSetups, moneyCfg);
    return {
      tab: 'sl_battle' as const,
      slBattle: rawBattle.map((entry) => ({
        ...entry,
        curve: slimEquityCurve(entry.curve, 1500),
      })),
    };
  }

  if (tab === 'timeframes') {
    return {
      tab: 'timeframes' as const,
      breakdowns: buildPeriodBreakdowns(sim.evaluatedTrades),
    };
  }

  const breakdowns = buildPeriodBreakdowns(sim.evaluatedTrades);
  return {
    tab: 'weekly' as const,
    byWeek: breakdowns.byWeek,
    weeklyStats: computeWeeklyStats(
      sim.evaluatedTrades,
      effectiveSnapshot.minTimeMs,
      effectiveSnapshot.maxTimeMs
    ),
  };
}

export interface RunJournalRequest extends JournalFilterState {
  commonParams: RunOverviewParams;
  sort?: TableSortState;
  page?: number;
  pageSize?: number;
}

export interface RunJournalResponse {
  rows: EvaluatedMoneyTrade[];
  page: number;
  pageSize: number;
  totalPages: number;
  totals: { count: number; sumR: number; netMoney: number };
  availableRuleLabels: string[];
}

export function computeRunJournal(
  rawSnapshot: FlagProComputedSnapshot,
  req: RunJournalRequest
): RunJournalResponse {
  const ctx = prepareRunContext(rawSnapshot, req.commonParams);
  const allRows = ctx.sim.evaluatedTrades;
  const labelSet = new Set<string>();
  for (const item of allRows) {
    if (item.matchedRuleLabel) labelSet.add(item.matchedRuleLabel);
  }
  const availableRuleLabels = Array.from(labelSet);

  const filtered = filterJournalRows(allRows, req);
  let sumR = 0;
  let netMoney = 0;
  for (const row of filtered) {
    sumR += row.resolvedR ?? row.effectiveR;
    netMoney += row.netMoney;
  }
  const sorted = sortByKey(filtered, req.sort, journalSortValue);

  const pageSize = Math.min(500, Math.max(1, Math.floor(req.pageSize ?? 100)));
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const rawPage = Math.floor(req.page ?? 0);
  const page = Math.min(totalPages - 1, Math.max(0, rawPage));
  const start = page * pageSize;

  return {
    rows: sorted.slice(start, start + pageSize),
    page,
    pageSize,
    totalPages,
    totals: {
      count: sorted.length,
      sumR: Number(sumR.toFixed(2)),
      netMoney: Number(netMoney.toFixed(2)),
    },
    availableRuleLabels,
  };
}

export function computeRunCsv(
  rawSnapshot: FlagProComputedSnapshot,
  commonParams: RunOverviewParams
): string {
  const ctx = prepareRunContext(rawSnapshot, commonParams);
  return buildDashboardJournalCsv(rawSnapshot.symbol, ctx.sim.evaluatedTrades, rawSnapshot.digits);
}

export interface RunInspectTradesRequest {
  commonParams: RunOverviewParams;
  mode: 'by_ids' | 'journal_filtered';
  tradeIds?: string[];
  journalFilter?: JournalFilterState & { sort?: TableSortState };
  slModeArg?: StopLossMode;
  exitModelArg?: ExitStrategyModel;
  limit?: number;
  includeRevealedVault?: boolean;
}

export interface RunInspectTradesResponse {
  symbol: string;
  trades: BacktestTrade[];
  totalMatched: number;
  truncated: boolean;
}

export function computeRunInspectTrades(
  rawSnapshot: FlagProComputedSnapshot,
  req: RunInspectTradesRequest
): RunInspectTradesResponse {
  const ctx = prepareRunContext(rawSnapshot, req.commonParams);
  const limit = Math.min(5000, Math.max(1, Math.floor(req.limit ?? 1000)));
  const { moneyCfg, analyzerFilter, basketOverrideMode } = req.commonParams;
  let rows: EvaluatedMoneyTrade[];

  if (req.mode === 'journal_filtered') {
    const jf = req.journalFilter ?? {};
    const filtered = filterJournalRows(ctx.sim.evaluatedTrades, jf);
    rows = sortByKey(filtered, jf.sort, journalSortValue);
  } else {
    const idSet = new Set(req.tradeIds ?? []);
    // Enforce lockbox boundary unless explicitly permitted after user reveal.
    const allowedPool =
      req.commonParams.lockboxEnabled && !req.includeRevealedVault
        ? ctx.rawPool
        : ctx.unmaskedRawPool;
    const matched = allowedPool.filter((t) => idSet.has(t.id));
    if (matched.length === 0) {
      return { symbol: rawSnapshot.symbol, trades: [], totalMatched: 0, truncated: false };
    }
    const useBasketModels = !req.slModeArg && !req.exitModelArg && Boolean(analyzerFilter);
    const previewSim = computePortfolioSimulation(matched, {
      ...moneyCfg,
      ...(req.slModeArg ? { slModeOverride: req.slModeArg } : {}),
      ...(req.exitModelArg ? { exitModel: req.exitModelArg } : {}),
      zoneFilter: useBasketModels ? analyzerFilter : null,
      usePerRuleModels: useBasketModels ? basketOverrideMode === 'per_rule' : false,
    });
    rows = previewSim.evaluatedTrades;
  }

  const totalMatched = rows.length;
  const sliced = totalMatched > limit ? rows.slice(0, limit) : rows;
  const slFallback = req.slModeArg ?? moneyCfg.slModeOverride ?? 'atr_buffer';
  const exitFallback = req.exitModelArg ?? moneyCfg.exitModel;
  const trades = sliced.map((row) =>
    toInspectableBacktestTrade(row, undefined, slFallback, exitFallback)
  );
  return {
    symbol: rawSnapshot.symbol,
    trades,
    totalMatched,
    truncated: totalMatched > limit,
  };
}

export interface LockedAnalyzerZoneScopePayload {
  zoneKeys: string[];
  grouping: NodeGroupingMode;
  sourceLabel: string;
}

function applyLockedZoneScope(
  setups: SimulatedTradeSetup[],
  scope: LockedAnalyzerZoneScopePayload | null | undefined
): SimulatedTradeSetup[] {
  if (!scope || scope.zoneKeys.length === 0) return setups;
  const allowed = new Set(scope.zoneKeys);
  return setups.filter((s) => allowed.has(nodeGroupKeyOf(s, scope.grouping)));
}

export interface RunAnalyzerRequest {
  commonParams: RunOverviewParams;
  grouping: NodeGroupingMode;
  minSample: number;
  activePreviewFilter: ZoneFilterFields | null;
  lockedZoneScope?: LockedAnalyzerZoneScopePayload | null;
}

export interface RunAnalyzerResponse {
  baseReport: BacktestAnalysisReport;
  filteredReport: BacktestAnalysisReport;
  baseKpis: PortfolioKpis;
  filteredKpis: PortfolioKpis;
  baseCurve: EquityPoint[];
  filteredCurve: EquityPoint[];
  rawCount: number;
}

export function computeRunAnalyzer(
  rawSnapshot: FlagProComputedSnapshot,
  req: RunAnalyzerRequest
): RunAnalyzerResponse {
  const ctx = prepareRunContext(rawSnapshot, req.commonParams);
  const scoped = applyLockedZoneScope(ctx.rawPool, req.lockedZoneScope);
  const moneyCfg = req.commonParams.moneyCfg;
  const baseSim = computePortfolioSimulation(scoped, moneyCfg);
  const filteredSim = computePortfolioSimulation(scoped, {
    ...moneyCfg,
    zoneFilter: req.activePreviewFilter,
    usePerRuleModels: req.commonParams.basketOverrideMode === 'per_rule',
  });
  const baseReport = analyzeBacktestRun({
    trades: baseSim.evaluatedTrades,
    minTimeMs: ctx.effectiveSnapshot.minTimeMs,
    maxTimeMs: ctx.effectiveSnapshot.maxTimeMs,
    grouping: req.grouping,
    minSample: req.minSample,
  });
  const filteredReport = analyzeBacktestRun({
    trades: filteredSim.evaluatedTrades,
    minTimeMs: ctx.effectiveSnapshot.minTimeMs,
    maxTimeMs: ctx.effectiveSnapshot.maxTimeMs,
    grouping: req.grouping,
    minSample: req.minSample,
  });
  return {
    baseReport,
    filteredReport,
    baseKpis: baseSim.kpis,
    filteredKpis: filteredSim.kpis,
    baseCurve: slimEquityCurve(baseSim.curve, 2000),
    filteredCurve: slimEquityCurve(filteredSim.curve, 2000),
    rawCount: scoped.length,
  };
}

export interface RunAnalyzerOptimizeRequest {
  commonParams: RunOverviewParams;
  minSample: number;
  maxEquityDdCapPct?: number;
  maxStagnationDaysCap?: number;
  lockedSlMode?: StopLossMode;
  lockedExitModel?: ExitStrategyModel;
  riskThresholds: RiskThresholds;
  topNPerCategory?: number;
  lockedZoneScope?: LockedAnalyzerZoneScopePayload | null;
}

export function computeRunAnalyzerOptimize(
  rawSnapshot: FlagProComputedSnapshot,
  req: RunAnalyzerOptimizeRequest
): StrategyCategories {
  // Law 8: ctx.rawPool strictly excludes the 20% lockbox vault when lockboxEnabled is true.
  const ctx = prepareRunContext(rawSnapshot, req.commonParams);
  const scoped = applyLockedZoneScope(ctx.rawPool, req.lockedZoneScope);
  return extractStrategyCategories({
    rawSetups: scoped,
    moneyCfg: req.commonParams.moneyCfg,
    excludeH4AndAbove: req.commonParams.excludeH4Plus,
    minSample: req.minSample,
    maxEquityDdCapPct: req.maxEquityDdCapPct,
    maxStagnationDaysCap: req.maxStagnationDaysCap,
    lockedSlMode: req.lockedSlMode,
    lockedExitModel: req.lockedExitModel,
    riskThresholds: req.riskThresholds,
    topNPerCategory: req.topNPerCategory,
  });
}

export interface RunAnalyzerUnifyRequest {
  commonParams: RunOverviewParams;
  basketRules: ZoneFilterRule[];
  maxEquityDdCapPct?: number;
  lockedSlMode?: StopLossMode;
  lockedExitModel?: ExitStrategyModel;
  lockedZoneScope?: LockedAnalyzerZoneScopePayload | null;
}

export function computeRunAnalyzerUnify(
  rawSnapshot: FlagProComputedSnapshot,
  req: RunAnalyzerUnifyRequest
): UnifiedBasketResult | null {
  const ctx = prepareRunContext(rawSnapshot, req.commonParams);
  const scoped = applyLockedZoneScope(ctx.rawPool, req.lockedZoneScope);
  return unifyBasketWithBestModels({
    basketRules: req.basketRules,
    rawSetups: scoped,
    moneyCfg: req.commonParams.moneyCfg,
    maxEquityDdCapPct: req.maxEquityDdCapPct,
    lockedSlMode: req.lockedSlMode,
    lockedExitModel: req.lockedExitModel,
    usePerRulePrev: req.commonParams.basketOverrideMode === 'per_rule',
  });
}
