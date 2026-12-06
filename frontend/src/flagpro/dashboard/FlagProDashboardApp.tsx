import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import {
  backtestApi,
  StoredRunSummary,
} from '../backtest/backtestApi';
import { BacktestTrade } from '../backtest/tradePass';
import {
  buildZoneLockFromSelection,
  normalizeZoneLock,
  tradeMatchesZoneFilter,
} from '../engine/zoneLock';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import {
  deleteScenarioFromDb,
  fetchFlagProSnapshotFromDb,
  fetchFlagProSymbols,
  fetchSavedScenariosFromDb,
  isChartTabOpen,
  saveScenarioToDb,
  sendDashboardCommandToChart,
  StoredSymbolSummary,
  subscribeFlagProSync,
} from '../sync/flagProSyncBus';
import {
  FlagProComputedSnapshot,
  FlagProSettings,
  SavedDashboardScenario,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  ZoneFilterRule,
  ZoneLockSettings,
} from '../types';
import {
  AntiSlFilterId,
  buildAntiSlFilterAudit,
  buildChainAnalytics,
  buildFourSlModeBattle,
  buildPatternKingsLeaderboard,
  buildPeriodBreakdowns,
  buildScaleOutComparison,
  computePortfolioSimulation,
  DashboardMoneyConfig,
  DEFAULT_LOT_SIZE,
  DEFAULT_STARTING_BALANCE,
  defaultPipValuePerStdLot,
  EvaluatedMoneyTrade,
  ExitStrategyModel,
  setupMatchesAnyAntiSlFilter,
} from './analyticsEngine';
import {
  buildSmartAuditLines,
  extractStrategyCategories,
  loadAnalyzerRules,
  pickDefaultCategory,
  saveAnalyzerRules,
  STRATEGY_CATEGORY_LABELS_FA,
  StrategyCategories,
  StrategyCategoryId,
  StrategyRankSortBy,
} from './backtestAnalyzer';
import {
  AnalyzerDashboardFilter,
  BacktestAnalyzerView,
  BasketOverrideMode,
  buildAnalyzerDatasetSig,
  buildAnalyzerEvalSig,
  buildRuleFromProfile,
  deriveUnionFromRules,
  profileSelectionKey,
  SelectedStrategyRef,
  ZoneSourceTag,
} from './BacktestAnalyzerView';
import { describeHoursFa, extractZoneLockRules } from '../ui/zoneLockSummary';
import { BacktestPanel, BacktestRunLiveStatus } from './BacktestPanel';
import { DashboardChainsTab } from './DashboardChainsTab';
import { DashboardReactionTab } from './DashboardReactionTab';
import { DashboardValidationTab } from './DashboardValidationTab';
import { buildReactionTable } from './reactionTable';
import { DashboardEquityTab } from './DashboardEquityTab';
import { DashboardHeaderKpis } from './DashboardHeaderKpis';
import { DashboardKingsTab } from './DashboardKingsTab';
import { DashboardMonitoringTabs } from './DashboardMonitoringTabs';
import { DashboardOptimizationTabs } from './DashboardOptimizationTabs';
import { DashboardSidebar } from './DashboardSidebar';
import {
  DashboardThemeId,
  loadDashboardTheme,
  saveDashboardTheme,
} from './dashboardThemes';
import { roundWholeDollar } from './dashboardFormat';
import { AnalyzerSubTabId, DashboardTabId, DatasetScopeMode } from './dashboardTypes';
import {
  DashboardSource,
  isBacktestSnapshot,
  runToSnapshot,
} from './dataSource';
import { formatEquityDateTime, getEquityTimeSpan } from './equityDateAxis';
import { buildMouthDpTable } from './mouthDpTable';
import {
  buildNodeTypeTable,
  splitTimeMs,
} from './nodeTypeTable';
import { TableSortState } from './tableSort';
import './dashboard.css';

const LS_DASHBOARD_SOURCE_KEY = 'flagpro_dashboard_source_v1';
const LS_DASHBOARD_BASKET_KEY = 'flagpro_dashboard_basket_v1';
const VALID_EXIT_MODEL_SET = new Set<string>(EXIT_STRATEGY_MODELS.map((m) => m.model));

function filterFromBasketRules(rules: ZoneFilterRule[]): AnalyzerDashboardFilter | null {
  if (rules.length === 0) return null;
  const union = deriveUnionFromRules(rules);
  if (!union) return null;
  return {
    ...union,
    grouping: rules[0]?.grouping ?? 'exact',
    rules,
  };
}

function normSymbolKey(symbol?: string): string {
  return (symbol || '').trim().toUpperCase();
}

function basketStorageKey(symbol?: string): string {
  const sym = normSymbolKey(symbol);
  return sym ? `${LS_DASHBOARD_BASKET_KEY}_${sym}` : LS_DASHBOARD_BASKET_KEY;
}

export function canPersistBasketForSymbol(
  selectedSymbol: string,
  basketOwnerSymbol: string
): boolean {
  const sel = normSymbolKey(selectedSymbol);
  return sel.length > 0 && sel === normSymbolKey(basketOwnerSymbol);
}

export function resolveBasketHydrationOnSymbolChange(
  nextSymbol: string,
  currentOwnerSymbol: string
): {
  nextOwnerSymbol: string;
  basketRules: ZoneFilterRule[];
  zoneSources: Record<string, ZoneSourceTag[]>;
  basketOverrideMode: BasketOverrideMode;
  analyzerFilter: AnalyzerDashboardFilter | null;
  tablesUseActiveFilter: boolean;
} | null {
  const nextNorm = normSymbolKey(nextSymbol);
  if (!nextNorm || nextNorm === normSymbolKey(currentOwnerSymbol)) return null;
  const symBasket = loadInitialBasketState(nextSymbol);
  return {
    nextOwnerSymbol: nextSymbol,
    basketRules: symBasket.basketRules,
    zoneSources: symBasket.zoneSources,
    basketOverrideMode: symBasket.basketOverrideMode,
    analyzerFilter: filterFromBasketRules(symBasket.basketRules),
    tablesUseActiveFilter: symBasket.basketRules.length > 0,
  };
}

export function loadInitialBasketState(symbol?: string): {
  basketRules: ZoneFilterRule[];
  zoneSources: Record<string, ZoneSourceTag[]>;
  basketOverrideMode: BasketOverrideMode;
} {
  try {
    const raw =
      (symbol ? localStorage.getItem(basketStorageKey(symbol)) : null) ??
      localStorage.getItem(LS_DASHBOARD_BASKET_KEY);
    if (!raw) return { basketRules: [], zoneSources: {}, basketOverrideMode: 'per_rule' };
    const parsed = JSON.parse(raw);
    if (parsed?.source === 'auto') {
      return { basketRules: [], zoneSources: {}, basketOverrideMode: 'per_rule' };
    }
    const rules = Array.isArray(parsed?.basketRules)
      ? (parsed.basketRules as ZoneFilterRule[])
      : [];
    const zoneSources =
      parsed?.zoneSources && typeof parsed.zoneSources === 'object'
        ? (parsed.zoneSources as Record<string, ZoneSourceTag[]>)
        : {};
    const basketOverrideMode: BasketOverrideMode =
      parsed?.basketOverrideMode === 'global_override' ? 'global_override' : 'per_rule';
    return { basketRules: rules, zoneSources, basketOverrideMode };
  } catch {
    return { basketRules: [], zoneSources: {}, basketOverrideMode: 'per_rule' };
  }
}

export function persistBasketState(
  state: {
    basketRules: ZoneFilterRule[];
    zoneSources: Record<string, ZoneSourceTag[]>;
    basketOverrideMode: BasketOverrideMode;
    source?: 'auto' | 'manual';
  },
  symbol?: string
): void {
  try {
    const json = JSON.stringify(state);
    localStorage.setItem(basketStorageKey(symbol), json);
    if (!symbol) localStorage.setItem(LS_DASHBOARD_BASKET_KEY, json);
  } catch {}
}

/**
 * Pure mount/hydration gate for initial auto-smart preset application: ensures `autoSmart` waits until
 * `activateSymbol` has hydrated `basketOwnerSymbol === snapshotSymbol` before auto-picking a strategy.
 */
export function shouldRunAutoSmartOnLoad(params: {
  autoRunSmart: boolean;
  autoSmartPaused: boolean;
  basketRulesCount: number;
  hasAnalyzerFilter: boolean;
  basketOwnerSymbol: string;
  snapshotSymbol: string;
  rawPoolCount: number;
}): boolean {
  const {
    autoRunSmart,
    autoSmartPaused,
    basketRulesCount,
    hasAnalyzerFilter,
    basketOwnerSymbol,
    snapshotSymbol,
    rawPoolCount,
  } = params;
  if (!autoRunSmart || autoSmartPaused || basketRulesCount > 0 || hasAnalyzerFilter) return false;
  if (rawPoolCount <= 0) return false;
  const owner = normSymbolKey(basketOwnerSymbol);
  const snapSym = normSymbolKey(snapshotSymbol);
  return owner.length > 0 && owner === snapSym;
}

export function shouldAcceptSyncedSnapshot(
  currentSelectedSymbol: string,
  incomingSymbol: string
): boolean {
  if (!currentSelectedSymbol) return true;
  return currentSelectedSymbol === incomingSymbol;
}

export function materializeZoneLockForChart(
  lock: ZoneLockSettings,
  basketOverrideMode: BasketOverrideMode,
  slModeOverride: StopLossMode,
  exitModel: ExitStrategyModel
): ZoneLockSettings {
  if (basketOverrideMode !== 'global_override') return lock;
  return {
    ...lock,
    exitModel,
    ...(lock.rules && lock.rules.length > 0
      ? {
          rules: lock.rules.map((r) => ({
            ...r,
            slMode: slModeOverride,
            exitModel,
          })),
        }
      : {}),
  };
}

export function resolveUniformChartSyncModels(params: {
  lock: ZoneLockSettings;
  basketOverrideMode: BasketOverrideMode;
  slModeOverride: StopLossMode;
  exitModel: ExitStrategyModel;
}): { slMode?: StopLossMode; exitModel: ExitStrategyModel } {
  const { lock, basketOverrideMode, slModeOverride, exitModel } = params;
  if (basketOverrideMode === 'global_override') {
    return { slMode: slModeOverride, exitModel };
  }
  const rules = lock.rules ?? [];
  if (rules.length === 0) {
    return { slMode: slModeOverride, exitModel };
  }
  const slModes = Array.from(
    new Set(rules.map((r) => r.slMode).filter((m): m is StopLossMode => Boolean(m)))
  );
  const exitModels = Array.from(
    new Set(rules.map((r) => r.exitModel).filter((m): m is ExitStrategyModel => Boolean(m)))
  );
  return {
    slMode: slModes.length === 1 ? slModes[0] : undefined,
    exitModel: exitModels.length === 1 ? exitModels[0] : exitModel,
  };
}

export function resolveActiveSetupPool(params: {
  snapshot: FlagProComputedSnapshot | null;
  isRunSource: boolean;
  scopeMode: DatasetScopeMode;
  rawPool: SimulatedTradeSetup[];
  analyzerFilter: AnalyzerDashboardFilter | null;
}): SimulatedTradeSetup[] {
  const { snapshot, isRunSource, scopeMode, rawPool, analyzerFilter } = params;
  if (!snapshot) return [];
  if (isRunSource || scopeMode === 'raw_unfiltered') {
    return rawPool;
  }
  if (analyzerFilter !== null) {
    return rawPool;
  }
  return snapshot.trades || [];
}

export function buildScenarioSettingsPatch(params: {
  activeSettings: FlagProSettings;
  analyzerFilter: AnalyzerDashboardFilter | null;
  slModeOverride: StopLossMode;
  exitModel: ExitStrategyModel;
  minStopPips?: number;
  sourceLabel?: string;
  isBacktestSnapshot?: boolean;
  basketOverrideMode?: BasketOverrideMode;
  enabledAntiSlFilters?: Set<AntiSlFilterId>;
}): Partial<FlagProSettings> {
  const {
    activeSettings,
    analyzerFilter,
    slModeOverride,
    exitModel,
    minStopPips,
    sourceLabel,
    isBacktestSnapshot = false,
    basketOverrideMode = 'per_rule',
    enabledAntiSlFilters,
  } = params;
  const rawLock = analyzerFilter
    ? buildZoneLockFromSelection({
        filter: analyzerFilter,
        exitModel,
        nowMs: Date.now(),
        sourceLabel:
          sourceLabel ||
          (analyzerFilter.rules && analyzerFilter.rules.length > 0
            ? analyzerFilter.rules.map((r) => r.label).filter(Boolean).join(' + ')
            : 'سناریوی داشبورد'),
      })
    : null;
  const builtLock = rawLock
    ? materializeZoneLockForChart(rawLock, basketOverrideMode, slModeOverride, exitModel)
    : null;

  const basePatch: Partial<FlagProSettings> = isBacktestSnapshot
    ? {
        slFixedPips: activeSettings.slFixedPips,
        slAtrPeriod: activeSettings.slAtrPeriod,
        slAtrMultiplier: activeSettings.slAtrMultiplier,
        slBoxPercent: activeSettings.slBoxPercent,
        slMinPips: activeSettings.slMinPips,
        slMaxPips: activeSettings.slMaxPips,
        limitExpirationBars: activeSettings.limitExpirationBars,
        brokerCommissionPerLot: activeSettings.brokerCommissionPerLot,
        estimatedSpreadPips: activeSettings.estimatedSpreadPips,
        minNetProfitRatioTP1: activeSettings.minNetProfitRatioTP1,
      }
    : { ...activeSettings };

  const antiSlPatch: Partial<FlagProSettings> = enabledAntiSlFilters
    ? {
        filterNightHours: enabledAntiSlFilters.has('night'),
        filterPreLondonHunt: enabledAntiSlFilters.has('pre_london'),
        filterToxicPatterns: enabledAntiSlFilters.has('toxic'),
        filterSingleLS: enabledAntiSlFilters.has('single_ls'),
        filterPureFlags: enabledAntiSlFilters.has('pure_flag'),
        filterLowRewardVsFriction: enabledAntiSlFilters.has('friction'),
      }
    : {};

  return {
    ...basePatch,
    ...antiSlPatch,
    slMode: slModeOverride,
    exitModel,
    ...(typeof minStopPips === 'number' && Number.isFinite(minStopPips)
      ? { minStopPips: Math.max(0, minStopPips) }
      : {}),
    zoneLock: analyzerFilter ? builtLock : (activeSettings.zoneLock ?? null),
  };
}

export function extractDashboardBasketFromScenario(sc: SavedDashboardScenario): {
  slModeOverride?: StopLossMode;
  exitModel?: ExitStrategyModel;
  minStopPips?: number;
  zoneLock: ZoneLockSettings | null;
  analyzerFilter: AnalyzerDashboardFilter | null;
  basketRules: ZoneFilterRule[];
  tablesUseActiveFilter: boolean;
  enabledAntiSlFilters: Set<AntiSlFilterId>;
} {
  const patch = sc.settingsPatch ?? {};
  const enabledAntiSlFilters = new Set<AntiSlFilterId>();
  if (patch.filterNightHours) enabledAntiSlFilters.add('night');
  if (patch.filterPreLondonHunt) enabledAntiSlFilters.add('pre_london');
  if (patch.filterToxicPatterns) enabledAntiSlFilters.add('toxic');
  if (patch.filterSingleLS) enabledAntiSlFilters.add('single_ls');
  if (patch.filterPureFlags) enabledAntiSlFilters.add('pure_flag');
  if (patch.filterLowRewardVsFriction) enabledAntiSlFilters.add('friction');

  const normalizedLock = normalizeZoneLock(patch.zoneLock);
  const slModeOverride =
    patch.slMode && STOP_LOSS_MODES_ORDER.includes(patch.slMode) ? patch.slMode : undefined;
  const exitModel =
    patch.exitModel && VALID_EXIT_MODEL_SET.has(patch.exitModel)
      ? patch.exitModel
      : normalizedLock?.exitModel && VALID_EXIT_MODEL_SET.has(normalizedLock.exitModel)
      ? normalizedLock.exitModel
      : undefined;
  const minStopPips =
    typeof patch.minStopPips === 'number' && Number.isFinite(patch.minStopPips)
      ? Math.max(0, patch.minStopPips)
      : undefined;
  if (!normalizedLock) {
    return {
      slModeOverride,
      exitModel,
      minStopPips,
      zoneLock: null,
      analyzerFilter: null,
      basketRules: [],
      tablesUseActiveFilter: false,
      enabledAntiSlFilters,
    };
  }
  const rules = extractZoneLockRules(normalizedLock).map((r) => ({
    ...r,
    slMode: r.slMode ?? slModeOverride,
    exitModel: r.exitModel ?? exitModel ?? normalizedLock.exitModel,
  }));
  const analyzerFilter: AnalyzerDashboardFilter = {
    allowedTfs: [...normalizedLock.allowedTfs],
    allowedHours: [...normalizedLock.allowedHours],
    side: normalizedLock.side,
    selectedZoneKeys: [...normalizedLock.selectedZoneKeys],
    grouping: normalizedLock.grouping,
    ...(rules.length > 0 ? { rules } : {}),
  };
  return {
    slModeOverride,
    exitModel,
    minStopPips,
    zoneLock: normalizedLock,
    analyzerFilter,
    basketRules: rules,
    tablesUseActiveFilter: true,
    enabledAntiSlFilters,
  };
}

export interface JournalCsvRow {
  symbol: string;
  tfTag: string;
  nodeName: string;
  side: 'BUY' | 'SELL';
  entryTimeUtc: string;
  entryPrice: string;
  appliedSlMode: string;
  appliedExitModel: string;
  resolvedSlPrice: string;
  resolvedExitPrice: string;
  resolvedR: string;
  netMoney: string;
  exitReason: string;
  matchedRuleLabel: string;
}

export function buildJournalCsvRows(
  symbol: string,
  evaluatedTrades: EvaluatedMoneyTrade[],
  digits: number
): JournalCsvRow[] {
  return evaluatedTrades.map((row) => {
    const t = row.setup;
    const slPrice = row.resolvedSlPrice ?? t.slPrice;
    const exitPrice = row.resolvedExitPrice ?? 0;
    const rVal = row.resolvedR ?? row.effectiveR;
    return {
      symbol,
      tfTag: t.tfTag,
      nodeName: t.nodeName || t.conciseRole,
      side: t.isBuy ? 'BUY' : 'SELL',
      entryTimeUtc: new Date(t.entryTimeMs).toISOString(),
      entryPrice: t.entryPrice.toFixed(digits),
      appliedSlMode: row.appliedSlMode ?? 'atr_buffer',
      appliedExitModel: row.appliedExitModel ?? 'scale_out_be',
      resolvedSlPrice: slPrice.toFixed(digits),
      resolvedExitPrice: exitPrice > 0 ? exitPrice.toFixed(digits) : '',
      resolvedR: String(rVal),
      netMoney: String(roundWholeDollar(row.netMoney)),
      exitReason: row.resolvedExitReason ?? row.outcomeLabel,
      matchedRuleLabel: row.matchedRuleLabel ?? '',
    };
  });
}

export function buildDashboardJournalCsv(
  symbol: string,
  evaluatedTrades: EvaluatedMoneyTrade[],
  digits: number
): string {
  const header = [
    'Symbol',
    'Timeframe',
    'NodeName',
    'Side',
    'EntryTimeUTC',
    'EntryPrice',
    'AppliedSlMode',
    'AppliedExitModel',
    'ResolvedSlPrice',
    'ResolvedExitPrice',
    'ResolvedR',
    'NetMoney',
    'MatchedRule',
    'ExitReason',
  ].join(',');
  const rows = buildJournalCsvRows(symbol, evaluatedTrades, digits).map((r) =>
    [
      r.symbol,
      r.tfTag,
      `"${r.nodeName.replace(/"/g, '""')}"`,
      r.side,
      r.entryTimeUtc,
      r.entryPrice,
      r.appliedSlMode,
      r.appliedExitModel,
      r.resolvedSlPrice,
      r.resolvedExitPrice,
      r.resolvedR,
      r.netMoney,
      `"${r.matchedRuleLabel.replace(/"/g, '""')}"`,
      `"${r.exitReason.replace(/"/g, '""')}"`,
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

function loadInitialDashboardSource(): DashboardSource {
  try {
    const raw = localStorage.getItem(LS_DASHBOARD_SOURCE_KEY);
    if (!raw) return { kind: 'live' };
    const parsed = JSON.parse(raw);
    if (parsed?.kind === 'run' && typeof parsed.runId === 'string' && parsed.runId) {
      return { kind: 'run', runId: parsed.runId };
    }
  } catch {}
  return { kind: 'live' };
}

function persistDashboardSource(src: DashboardSource): void {
  try {
    localStorage.setItem(LS_DASHBOARD_SOURCE_KEY, JSON.stringify(src));
  } catch {}
}

function toInspectableBacktestTrade(
  row: EvaluatedMoneyTrade,
  matchedBox: {
    t1Ms: number;
    t2Ms: number;
    top: number;
    bottom: number;
    confirmationTimeMs: number;
  } | undefined,
  slFallback: StopLossMode,
  exitFallback: ExitStrategyModel
): BacktestTrade {
  const existingGeom = (row.setup as BacktestTrade).boxGeometry;
  return {
    ...(row.setup as BacktestTrade),
    appliedSlMode: row.appliedSlMode ?? row.setup.appliedSlMode ?? slFallback,
    appliedExitModel: row.appliedExitModel ?? row.setup.appliedExitModel ?? exitFallback,
    matchedRuleLabel: row.matchedRuleLabel ?? row.setup.matchedRuleLabel,
    ...(!existingGeom && matchedBox
      ? {
          boxGeometry: {
            t1Ms: matchedBox.t1Ms,
            t2Ms: matchedBox.t2Ms,
            top: matchedBox.top,
            bottom: matchedBox.bottom,
            confirmationTimeMs: matchedBox.confirmationTimeMs,
          },
        }
      : {}),
  };
}

export const FlagProDashboardApp: React.FC = () => {
  const initialSymbol =
    new URLSearchParams(window.location.search).get('symbol') || '';

  const [activeTab, setActiveTab] = useState<DashboardTabId>('analyzer');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [themeId, setThemeIdState] = useState<DashboardThemeId>(() => loadDashboardTheme());
  const handleChangeTheme = (next: DashboardThemeId) => {
    setThemeIdState(next);
    saveDashboardTheme(next);
  };
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol);
  const [storedSymbols, setStoredSymbols] = useState<StoredSymbolSummary[]>([]);
  const [storedRuns, setStoredRuns] = useState<StoredRunSummary[]>([]);
  const [dataSource, setDataSourceState] = useState<DashboardSource>(
    loadInitialDashboardSource
  );
  const initialBasket = useMemo(() => loadInitialBasketState(initialSymbol), []);
  const [basketOwnerSymbol, setBasketOwnerSymbol] = useState<string>(initialSymbol);
  const basketOwnerSymbolRef = useRef<string>(initialSymbol);
  basketOwnerSymbolRef.current = basketOwnerSymbol;
  const selectedSymbolRef = useRef<string>(initialSymbol);
  selectedSymbolRef.current = selectedSymbol;
  const [minSample, setMinSample] = useState<number>(30);
  const [analyzerMinSample, setAnalyzerMinSample] = useState<number>(
    () => loadAnalyzerRules().minSample
  );
  const [analyzerAutoAuditLines, setAnalyzerAutoAuditLines] = useState<string[] | null>(null);
  const [categoriesEvalSig, setCategoriesEvalSig] = useState<string>('');
  const [filterResetSeq, setFilterResetSeq] = useState<number>(0);
  const basketSourceRef = useRef<'auto' | 'manual'>(
    initialBasket.basketRules.length > 0 ? 'manual' : 'auto'
  );
  const [basketRules, setBasketRulesState] = useState<ZoneFilterRule[]>(initialBasket.basketRules);
  const [zoneSources, setZoneSourcesState] = useState<Record<string, ZoneSourceTag[]>>(
    initialBasket.zoneSources
  );
  const [basketOverrideMode, setBasketOverrideModeState] = useState<BasketOverrideMode>(
    initialBasket.basketOverrideMode
  );
  const [analyzerCategories, setAnalyzerCategories] = useState<StrategyCategories | null>(null);
  const [analyzerActiveCategory, setAnalyzerActiveCategory] =
    useState<StrategyCategoryId | null>(null);
  const [analyzerSelectedStrategy, setAnalyzerSelectedStrategy] =
    useState<SelectedStrategyRef | null>(null);
  const [analyzerMaxEqDdCapPct, setAnalyzerMaxEqDdCapPct] = useState<number>(0);
  const [analyzerRankSortBy, setAnalyzerRankSortBy] =
    useState<StrategyRankSortBy>('category_default');
  const [analyzerFilter, setAnalyzerFilter] = useState<AnalyzerDashboardFilter | null>(() =>
    filterFromBasketRules(initialBasket.basketRules)
  );
  const [autoSmartPaused, setAutoSmartPaused] = useState<boolean>(false);

  useEffect(() => {
    if (!canPersistBasketForSymbol(selectedSymbol, basketOwnerSymbol)) return;
    persistBasketState(
      { basketRules, zoneSources, basketOverrideMode, source: basketSourceRef.current },
      selectedSymbol
    );
  }, [basketRules, zoneSources, basketOverrideMode, selectedSymbol, basketOwnerSymbol]);

  const setBasketRules = (next: ZoneFilterRule[]) => {
    basketSourceRef.current = 'manual';
    if (next.length === 0 && basketRules.length > 0) {
      setAutoSmartPaused(true);
    }
    setBasketRulesState(next);
  };
  const setZoneSources = (next: Record<string, ZoneSourceTag[]>) => setZoneSourcesState(next);
  const setBasketOverrideMode = (next: BasketOverrideMode) => setBasketOverrideModeState(next);
  const [enabledAntiSlFilters, setEnabledAntiSlFilters] = useState<Set<AntiSlFilterId>>(() => {
    try {
      const raw = localStorage.getItem('flagpro_antisl_filters_v1');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr as AntiSlFilterId[]);
      }
    } catch {}
    return new Set();
  });

  const updateAntiSlFilters = (next: Set<AntiSlFilterId>) => {
    setEnabledAntiSlFilters(next);
    try {
      localStorage.setItem(
        'flagpro_antisl_filters_v1',
        JSON.stringify(Array.from(next))
      );
    } catch {}
  };

  const toggleAntiSlFilter = (id: AntiSlFilterId) => {
    const next = new Set(enabledAntiSlFilters);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    updateAntiSlFilters(next);
  };

  const [tableSorts, setTableSorts] = useState<Record<string, TableSortState>>({});
  const toggleTblSort = (tbl: string, key: string) => {
    setTableSorts((prev) => {
      const cur = prev[tbl];
      return {
        ...prev,
        [tbl]: cur && cur.key === key ? { key, desc: !cur.desc } : { key, desc: true },
      };
    });
  };
  const tblArrow = (tbl: string, key: string) => {
    const cur = tableSorts[tbl];
    return cur && cur.key === key ? (cur.desc ? ' ↓' : ' ↑') : '';
  };

  const [snapshot, setSnapshot] = useState<FlagProComputedSnapshot | null>(null);
  const [savedScenarios, setSavedScenarios] = useState<SavedDashboardScenario[]>([]);
  const [syncPulseAt, setSyncPulseAt] = useState<number>(Date.now());
  const [toast, setToast] = useState<string | null>(null);

  // Money & Simulation Controls
  const [scopeMode, setScopeMode] = useState<DatasetScopeMode>('chart_filtered');
  const [startingBalance, setStartingBalance] = useState<number>(DEFAULT_STARTING_BALANCE);
  const [lotSize, setLotSize] = useState<number>(DEFAULT_LOT_SIZE);
  const [pipValuePerStdLot, setPipValuePerStdLot] = useState<number>(10);
  const [commissionPerLot, setCommissionPerLot] = useState<number>(6);
  const [swapBuyPerLotPerNight, setSwapBuyPerLotPerNight] = useState<number>(0);
  const [swapSellPerLotPerNight, setSwapSellPerLotPerNight] = useState<number>(0);
  const [exitModel, setExitModel] = useState<ExitStrategyModel>('scale_out_be');
  const [slModeOverride, setSlModeOverride] = useState<StopLossMode>('atr_buffer');
  const [minStopPips, setMinStopPips] = useState<number>(() => loadAnalyzerRules().minStopPips);
  const [analyzerSubTab, setAnalyzerSubTab] = useState<AnalyzerSubTabId>('output');
  const [isAutoAnalyzing, setIsAutoAnalyzing] = useState<boolean>(false);
  const [backtestLiveStatus, setBacktestLiveStatus] = useState<BacktestRunLiveStatus | null>(null);
  const [showDrawdown, setShowDrawdown] = useState<boolean>(true);
  // Kings/node/mouth tables switch to active-filter pool automatically when a basket/filter is active.
  const [tablesUseActiveFilter, setTablesUseActiveFilter] = useState<boolean>(
    () => initialBasket.basketRules.length > 0
  );

  // Scenario & Journal Filters
  const [newScenarioName, setNewScenarioName] = useState<string>('');
  const [journalSearch, setJournalSearch] = useState<string>('');
  const [journalTfFilter, setJournalTfFilter] = useState<string>('ALL');
  const [journalOutcomeFilter, setJournalOutcomeFilter] = useState<string>('ALL');
  const [journalRuleFilter, setJournalRuleFilter] = useState<string>('ALL');

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3200);
  };

  useEffect(() => {
    document.title = `داشبورد تحلیلی FlagPro ${snapshot?.symbol ? `— ${snapshot.symbol}` : ''}`;
  }, [snapshot?.symbol]);

  useEffect(() => {
    const sym = snapshot?.symbol || selectedSymbol;
    if (sym) setPipValuePerStdLot(defaultPipValuePerStdLot(sym));
  }, [snapshot?.symbol, selectedSymbol]);

  const setDataSource = (next: DashboardSource) => {
    const changed =
      next.kind !== dataSource.kind ||
      (next.kind === 'run' &&
        dataSource.kind === 'run' &&
        next.runId !== dataSource.runId);
    setDataSourceState(next);
    persistDashboardSource(next);
    if (next.kind === 'run') {
      setScopeMode('raw_unfiltered');
    }
    if (changed) {
      setAutoSmartPaused(false);
    }
  };

  const refreshRunsList = async (selectNewRunId?: string) => {
    try {
      const runs = await backtestApi.listRuns();
      runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
      setStoredRuns(runs);
      if (selectNewRunId) {
        setDataSource({ kind: 'run', runId: selectNewRunId });
      } else if (
        dataSource.kind === 'run' &&
        !runs.some((r) => r.id === dataSource.runId)
      ) {
        setDataSource({ kind: 'live' });
      }
    } catch {
      setStoredRuns([]);
    }
  };

  const activateSymbol = useCallback((nextSym: string) => {
    if (!nextSym) return;
    const hydrated = resolveBasketHydrationOnSymbolChange(
      nextSym,
      basketOwnerSymbolRef.current
    );
    if (hydrated) {
      basketOwnerSymbolRef.current = hydrated.nextOwnerSymbol;
      basketSourceRef.current = hydrated.basketRules.length > 0 ? 'manual' : 'auto';
      lastAutoSmartKeyRef.current = '';
      setBasketOwnerSymbol(hydrated.nextOwnerSymbol);
      setBasketRulesState(hydrated.basketRules);
      setZoneSourcesState(hydrated.zoneSources);
      setBasketOverrideModeState(hydrated.basketOverrideMode);
      setAnalyzerFilter(hydrated.analyzerFilter);
      setTablesUseActiveFilter(hydrated.tablesUseActiveFilter);
      setAutoSmartPaused(false);
      setAnalyzerCategories(null);
      setAnalyzerActiveCategory(null);
      setAnalyzerSelectedStrategy(null);
      setAnalyzerAutoAuditLines(null);
      setCategoriesEvalSig('');
      setFilterResetSeq((n) => n + 1);
    }
    selectedSymbolRef.current = nextSym;
    setSelectedSymbol(nextSym);
  }, []);

  const reloadFromDatabase = async (symOverride?: string, isCancelled?: () => boolean) => {
    const targetSym = symOverride ?? selectedSymbol;
    const [syms, scenarios, runs] = await Promise.all([
      fetchFlagProSymbols(),
      fetchSavedScenariosFromDb(),
      backtestApi.listRuns().catch(() => [] as StoredRunSummary[]),
    ]);
    if (isCancelled?.()) return;
    runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
    setStoredSymbols(syms);
    setSavedScenarios(scenarios);
    setStoredRuns(runs);

    if (dataSource.kind === 'run') {
      try {
        const run = await backtestApi.getRun(dataSource.runId);
        if (isCancelled?.()) return;
        setSnapshot(runToSnapshot(run));
        activateSymbol(run.symbol);
        setScopeMode('raw_unfiltered');
        setSyncPulseAt(Date.now());
        return;
      } catch {
        if (isCancelled?.()) return;
        setDataSource({ kind: 'live' });
      }
    }

    const snap = await fetchFlagProSnapshotFromDb(targetSym || undefined);
    if (isCancelled?.()) return;
    if (snap) {
      setSnapshot(snap);
      if (!targetSym && !selectedSymbolRef.current) activateSymbol(snap.symbol);
      setSyncPulseAt(Date.now());
    }
  };

  useEffect(() => {
    let cancelled = false;
    void reloadFromDatabase(
      selectedSymbolRef.current || initialSymbol,
      () => cancelled
    );
    return () => {
      cancelled = true;
    };
  }, [dataSource.kind, dataSource.kind === 'run' ? dataSource.runId : 'live']);

  useEffect(() => {
    const unsub = subscribeFlagProSync((msg) => {
      if (dataSource.kind === 'run') return;
      if (msg.type === 'snapshot_updated' && msg.snapshot) {
        fetchFlagProSymbols()
          .then((list) => setStoredSymbols(list))
          .catch(() => {});
        if (!shouldAcceptSyncedSnapshot(selectedSymbolRef.current, msg.snapshot.symbol)) {
          return;
        }
        setSnapshot(msg.snapshot);
        activateSymbol(msg.snapshot.symbol);
        setSyncPulseAt(Date.now());
      }
    });
    return unsub;
  }, [dataSource.kind]);

  const moneyCfg: DashboardMoneyConfig = useMemo(
    () => ({
      startingBalance,
      lotSize,
      pipValuePerStdLot,
      commissionPerLot,
      swapBuyPerLotPerNight,
      swapSellPerLotPerNight,
      exitModel,
      slModeOverride,
      minStopPips,
    }),
    [startingBalance, lotSize, pipValuePerStdLot, commissionPerLot, swapBuyPerLotPerNight, swapSellPerLotPerNight, exitModel, slModeOverride, minStopPips]
  );

  const handleMinStopPipsChange = useCallback((nextVal: number) => {
    const clean = Number.isFinite(nextVal) ? Math.max(0, nextVal) : 0;
    setMinStopPips(clean);
    const cur = loadAnalyzerRules();
    saveAnalyzerRules({ ...cur, minStopPips: clean });
  }, []);

  const rawPool: SimulatedTradeSetup[] = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.allEvaluatedTrades && snapshot.allEvaluatedTrades.length > 0
      ? snapshot.allEvaluatedTrades
      : snapshot.trades || [];
  }, [snapshot]);

  const isRunSource = isBacktestSnapshot(snapshot) || dataSource.kind === 'run';

  const activeSetups: SimulatedTradeSetup[] = useMemo(() => {
    let base = resolveActiveSetupPool({
      snapshot,
      isRunSource,
      scopeMode,
      rawPool,
      analyzerFilter,
    });

    if (analyzerFilter) {
      base = base.filter((t) => tradeMatchesZoneFilter(t, analyzerFilter));
    }

    if (enabledAntiSlFilters.size > 0) {
      base = base.filter(
        (t) => !setupMatchesAnyAntiSlFilter(t, enabledAntiSlFilters, moneyCfg.slModeOverride)
      );
    }

    return base;
  }, [
    snapshot,
    isRunSource,
    scopeMode,
    rawPool,
    analyzerFilter,
    enabledAntiSlFilters,
    moneyCfg.slModeOverride,
  ]);

  const sim = useMemo(
    () =>
      computePortfolioSimulation(activeSetups, {
        ...moneyCfg,
        zoneFilter: analyzerFilter,
        usePerRuleModels: basketOverrideMode === 'per_rule',
      }),
    [activeSetups, moneyCfg, analyzerFilter, basketOverrideMode]
  );

  const rawAntiSlPool: SimulatedTradeSetup[] = useMemo(() => {
    return enabledAntiSlFilters.size > 0
      ? rawPool.filter(
          (t) => !setupMatchesAnyAntiSlFilter(t, enabledAntiSlFilters, moneyCfg.slModeOverride)
        )
      : rawPool;
  }, [rawPool, enabledAntiSlFilters, moneyCfg.slModeOverride]);

  // Pool for the validation lab: same anti-sl filter, plus the owner's excludeH4Plus rule.
  const baseValidationPool = useMemo(() => {
    const freshRules = loadAnalyzerRules();
    return freshRules.excludeH4Plus
      ? rawAntiSlPool.filter((t) => !['H4', 'D1', 'W1'].includes(t.tfTag ?? ''))
      : rawAntiSlPool;
  }, [rawAntiSlPool]);

  const rawLeaderboardSim = useMemo(
    () => computePortfolioSimulation(rawAntiSlPool, moneyCfg),
    [rawAntiSlPool, moneyCfg]
  );

  // Auto-apply Smart Analyzer preset on load / run change when `autoRunSmart` is enabled
  const lastAutoSmartKeyRef = React.useRef<string>('');
  useEffect(() => {
    const rules = loadAnalyzerRules();
    if (
      !shouldRunAutoSmartOnLoad({
        autoRunSmart: rules.autoRunSmart,
        autoSmartPaused,
        basketRulesCount: basketRules.length,
        hasAnalyzerFilter: analyzerFilter !== null,
        basketOwnerSymbol,
        snapshotSymbol: snapshot?.symbol || '',
        rawPoolCount: rawAntiSlPool.length,
      })
    ) {
      return;
    }
    const dsKey = `${dataSource.kind === 'run' ? dataSource.runId : snapshot?.symbol || ''}:${rawPool.length}:${enabledAntiSlFilters.size}`;
    if (lastAutoSmartKeyRef.current === dsKey) return;

    let cancelled = false;
    let rafId = 0;
    let timerId = 0;
    setIsAutoAnalyzing(true);

    const exec = () => {
      if (cancelled) return;
      try {
        lastAutoSmartKeyRef.current = dsKey;
        const freshRules = loadAnalyzerRules();
        const lockedSlMode = freshRules.lockOptimizerToSelectedModels ? moneyCfg.slModeOverride : undefined;
        const lockedExitModel = freshRules.lockOptimizerToSelectedModels ? moneyCfg.exitModel : undefined;
        const cats = extractStrategyCategories({
          rawSetups: rawAntiSlPool,
          moneyCfg,
          excludeH4AndAbove: freshRules.excludeH4Plus,
          minSample: analyzerMinSample,
          maxEquityDdCapPct: analyzerMaxEqDdCapPct > 0 ? analyzerMaxEqDdCapPct : undefined,
          lockedSlMode,
          lockedExitModel,
          riskThresholds: freshRules.risk,
          topNPerCategory: 20,
        });
        const evalSig = buildAnalyzerEvalSig({
          startingBalance: moneyCfg.startingBalance,
          lotSize: moneyCfg.lotSize,
          pipValuePerStdLot: moneyCfg.pipValuePerStdLot,
          commissionPerLot: moneyCfg.commissionPerLot,
          minStopPips: moneyCfg.minStopPips ?? 0,
          excludeH4Plus: freshRules.excludeH4Plus,
          minSample: analyzerMinSample,
          maxEqDdCapPct: analyzerMaxEqDdCapPct,
          riskThresholds: freshRules.risk,
          datasetSig: buildAnalyzerDatasetSig(rawAntiSlPool),
          lockOptimizerModels: Boolean(freshRules.lockOptimizerToSelectedModels),
          slModeOverride: moneyCfg.slModeOverride,
          exitModel: moneyCfg.exitModel,
        });
        const chosenCat = pickDefaultCategory(cats);
        const profiles = chosenCat ? cats[chosenCat] : [];
        setCategoriesEvalSig(evalSig);
        setAnalyzerCategories(cats);
        setAnalyzerActiveCategory(chosenCat);
        // Profiles flagged accountWiped (floating drawdown 100%) are never applied automatically.
        const picked = profiles.find((p) => !p.accountWiped);
        if (picked) {
          const catLabel = chosenCat ? `${STRATEGY_CATEGORY_LABELS_FA[chosenCat]} #${picked.rank}` : `رتبه #${picked.rank}`;
          if (chosenCat) {
            setAnalyzerSelectedStrategy({
              category: chosenCat,
              profileKey: profileSelectionKey(picked),
              rank: picked.rank,
            });
          }
          const rule = buildRuleFromProfile(picked, catLabel);
          const nextFilter: AnalyzerDashboardFilter = {
            allowedTfs: rule.allowedTfs,
            allowedHours: rule.allowedHours,
            side: rule.side,
            selectedZoneKeys: rule.selectedZoneKeys,
            grouping: 'exact',
            rules: [rule],
          };
          basketSourceRef.current = 'auto';
          setBasketRulesState([rule]);
          setBasketOverrideModeState('per_rule');
          const nextSources: Record<string, ZoneSourceTag[]> = {};
          const srcTag: ZoneSourceTag = {
            label: rule.label ?? catLabel,
            hoursIran: describeHoursFa(picked.allowedHours),
          };
          for (const zk of picked.selectedZoneKeys) nextSources[zk] = [srcTag];
          setZoneSourcesState(nextSources);
          setAnalyzerFilter(nextFilter);
          setTablesUseActiveFilter(true);
        }
        setAnalyzerAutoAuditLines(
          buildSmartAuditLines({
            cats,
            chosenCategory: chosenCat,
            rawSetups: rawAntiSlPool,
            moneyCfg,
            excludeH4Plus: freshRules.excludeH4Plus,
            minSample: analyzerMinSample,
            applied: Boolean(picked),
            baseEvaluatedTrades: rawLeaderboardSim.evaluatedTrades,
          })
        );
      } finally {
        if (!cancelled) setIsAutoAnalyzing(false);
      }
    };

    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        timerId = window.setTimeout(exec, 0);
      });
    } else {
      timerId = window.setTimeout(exec, 0);
    }

    return () => {
      cancelled = true;
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (timerId) window.clearTimeout(timerId);
      setIsAutoAnalyzing(false);
    };
  }, [
    rawAntiSlPool,
    rawLeaderboardSim.evaluatedTrades,
    dataSource,
    snapshot?.symbol,
    basketOwnerSymbol,
    enabledAntiSlFilters.size,
    autoSmartPaused,
    basketRules.length,
    analyzerFilter,
    analyzerMaxEqDdCapPct,
    analyzerMinSample,
    moneyCfg,
  ]);

  const tablePoolTrades = tablesUseActiveFilter
    ? sim.evaluatedTrades
    : rawLeaderboardSim.evaluatedTrades;

  const tableMoneyCfg = useMemo<DashboardMoneyConfig>(
    () =>
      tablesUseActiveFilter
        ? {
            ...moneyCfg,
            zoneFilter: analyzerFilter,
            usePerRuleModels: basketOverrideMode === 'per_rule',
          }
        : moneyCfg,
    [tablesUseActiveFilter, moneyCfg, analyzerFilter, basketOverrideMode]
  );

  const kingsRows = useMemo(
    () => buildPatternKingsLeaderboard(tablePoolTrades),
    [tablePoolTrades]
  );

  const [reactionSlMode, setReactionSlMode] = useState<StopLossMode>('fixed_pips');
  const reactionTable = useMemo(
    () =>
      buildReactionTable(
        tablePoolTrades.map((t) => t.setup),
        reactionSlMode
      ),
    [tablePoolTrades, reactionSlMode]
  );

  // Read once, then kept in step with the limits saved in BacktestAnalyzerView (onRiskThresholdsChange).
  const [riskThresholds, setRiskThresholds] = useState(() => loadAnalyzerRules().risk);

  const nodeTypeRows = useMemo(() => {
    const splitAt =
      isRunSource && snapshot && snapshot.maxTimeMs > snapshot.minTimeMs
        ? splitTimeMs(snapshot.minTimeMs, snapshot.maxTimeMs)
        : undefined;
    return buildNodeTypeTable(tablePoolTrades, {
      minSample,
      splitAtMs: splitAt,
      slMode: tableMoneyCfg.slModeOverride,
      moneyCfg: tableMoneyCfg,
      riskThresholds,
      evaluatedTrades: tablePoolTrades,
    });
  }, [
    tablePoolTrades,
    minSample,
    isRunSource,
    snapshot,
    tableMoneyCfg,
    riskThresholds,
  ]);

  const mouthDpRows = useMemo(
    () => buildMouthDpTable(tablePoolTrades),
    [tablePoolTrades]
  );

  const slBattle = useMemo(
    () => buildFourSlModeBattle(activeSetups, moneyCfg),
    [activeSetups, moneyCfg]
  );

  const scaleOutRows = useMemo(
    () => buildScaleOutComparison(activeSetups, moneyCfg),
    [activeSetups, moneyCfg]
  );

  const filterAudit = useMemo(
    () => buildAntiSlFilterAudit(rawPool, moneyCfg),
    [rawPool, moneyCfg]
  );

  const breakdowns = useMemo(
    () => buildPeriodBreakdowns(sim.evaluatedTrades),
    [sim.evaluatedTrades]
  );

  const chainAnalytics = useMemo(
    () => buildChainAnalytics(sim.evaluatedTrades),
    [sim.evaluatedTrades]
  );

  const handleManualSlModeChange = (nextSl: StopLossMode) => {
    setSlModeOverride(nextSl);
    if (basketRules.length > 0) {
      setBasketOverrideMode('global_override');
    }
  };

  const handleManualExitModelChange = (nextExit: ExitStrategyModel) => {
    setExitModel(nextExit);
    if (basketRules.length > 0) {
      setBasketOverrideMode('global_override');
    }
  };

  const handleApplyZoneLockToChart = async (lock: ZoneLockSettings) => {
    const materializedLock = materializeZoneLockForChart(
      lock,
      basketOverrideMode,
      slModeOverride,
      exitModel
    );
    const resolvedModels = resolveUniformChartSyncModels({
      lock: materializedLock,
      basketOverrideMode,
      slModeOverride,
      exitModel,
    });
    const chartLock =
      resolvedModels.exitModel !== materializedLock.exitModel
        ? { ...materializedLock, exitModel: resolvedModels.exitModel }
        : materializedLock;

    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: {
        zoneLock: chartLock,
        exitModel: resolvedModels.exitModel,
        minStopPips,
        ...(resolvedModels.slMode ? { slMode: resolvedModels.slMode } : {}),
      },
    });
    const chartOpen = await isChartTabOpen(180);
    const sideFa =
      chartLock.side === 'ALL'
        ? 'خرید و فروش'
        : chartLock.side === 'BUY'
        ? 'فقط خرید'
        : 'فقط فروش';
    notify(
      chartOpen
        ? `قفل نواحی روی اندیکاتور اعمال شد: ${chartLock.selectedZoneKeys.length || 'همه'} ناحیه · ${chartLock.allowedTfs.join('، ')} · ${chartLock.allowedHours.length} ساعت · ${sideFa}`
        : `قفل نواحی ذخیره شد و با باز کردن یا فوکوس چارت خودکار اعمال می‌شود (${chartLock.allowedTfs.join('، ')} · ${sideFa}).`
    );
  };

  const handleSaveCurrentScenario = async () => {
    if (!snapshot) return;
    const title =
      newScenarioName.trim() ||
      `سناریوی ${snapshot.symbol} (${sim.kpis.winRate}% WR)`;
    const settingsPatch = buildScenarioSettingsPatch({
      activeSettings: snapshot.activeSettings,
      analyzerFilter,
      slModeOverride,
      exitModel,
      minStopPips,
      sourceLabel: title,
      isBacktestSnapshot: isRunSource,
      basketOverrideMode,
      enabledAntiSlFilters,
    });
    const item: SavedDashboardScenario = {
      id: `sc_${Date.now()}`,
      name: title,
      description: `${snapshot.symbol} · ${snapshot.chartTf} · ${
        basketRules.length > 0
          ? `${basketRules.length} قانون سبد`
          : 'تنظیمات فعال چارت'
      }`,
      settingsPatch,
      metricsSummary: {
        trades: sim.kpis.totalTrades,
        winRate: sim.kpis.winRate,
        profitFactor: sim.kpis.profitFactor,
        netMoney: sim.kpis.netProfit,
        maxDdPct: sim.kpis.maxDdPct,
      },
      createdAtMs: Date.now(),
    };

    const ok = await saveScenarioToDb(item);
    if (ok) {
      setNewScenarioName('');
      setSavedScenarios(await fetchSavedScenariosFromDb());
      notify('سناریو با موفقیت در دیتابیس SQLite ذخیره شد.');
    }
  };

  const handleExportCsv = () => {
    if (!snapshot || sim.evaluatedTrades.length === 0) return;
    const csv = buildDashboardJournalCsv(snapshot.symbol, sim.evaluatedTrades, snapshot.digits);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `FlagPro_Dashboard_${snapshot.symbol}_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const equityDateSpan = useMemo(() => {
    const { minTs, maxTs } = getEquityTimeSpan(sim.curve);
    return {
      start: formatEquityDateTime(minTs).slice(0, 10),
      end: formatEquityDateTime(maxTs).slice(0, 10),
    };
  }, [sim.curve]);

  const availableRuleLabels = useMemo(() => {
    const set = new Set<string>();
    for (const item of sim.evaluatedTrades) {
      if (item.matchedRuleLabel) set.add(item.matchedRuleLabel);
    }
    return Array.from(set);
  }, [sim.evaluatedTrades]);

  const filteredJournal = useMemo(() => {
    const q = journalSearch.trim().toLowerCase();
    return sim.evaluatedTrades.filter((item) => {
      if (journalTfFilter !== 'ALL' && item.setup.tfTag !== journalTfFilter) return false;
      if (journalRuleFilter !== 'ALL' && item.matchedRuleLabel !== journalRuleFilter) return false;
      if (journalOutcomeFilter === 'WIN' && (item.resolvedR ?? item.effectiveR) <= 0) return false;
      if (journalOutcomeFilter === 'LOSS' && (item.resolvedR ?? item.effectiveR) >= 0) return false;
      const rawTp = item.rawHitTP ?? item.hitTP;
      if (journalOutcomeFilter === 'BIG_TP4' && rawTp < 4) return false;
      if (journalOutcomeFilter === 'BIG_TP5' && rawTp < 5) return false;
      if (journalOutcomeFilter === 'BIG_TP6' && rawTp < 6) return false;
      if (q) {
        const hay = [
          item.setup.conciseRole,
          item.setup.roleTag,
          item.setup.tfTag,
          item.matchedRuleLabel || '',
          item.appliedSlMode || '',
          item.appliedExitModel || '',
          item.setup.passport?.shortChartTitle || '',
          item.setup.passport?.descriptionFa || '',
          item.setup.passport?.causalChainText || '',
          item.setup.passport?.fractalChainText || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sim.evaluatedTrades, journalSearch, journalTfFilter, journalOutcomeFilter, journalRuleFilter]);

  const digits = snapshot?.digits ?? 2;

  return (
    <div dir="rtl" data-theme={themeId} className="fp-dashboard h-screen w-screen flex overflow-hidden">
      {/* Toast Notification */}
      {toast && (
        <div
          style={{ borderColor: 'var(--fp-primary-border)' }}
          className="fixed bottom-5 left-5 z-50 fp-card-elevated flex items-center gap-2 px-4 py-2.5 text-[12px] font-semibold fp-text shadow-2xl"
        >
          <CheckCircle2 className="w-4 h-4 fp-profit shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Right Grouped Sidebar / Mini-Rail */}
      <DashboardSidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        syncPulseAt={syncPulseAt}
      />

      {/* Main Content Workspace */}
      <main className="flex-1 min-w-0 h-full overflow-y-auto p-3.5 space-y-3">
        <DashboardHeaderKpis
          snapshot={snapshot}
          dataSource={dataSource}
          onChangeDataSource={setDataSource}
          storedRuns={storedRuns}
          storedSymbols={storedSymbols}
          selectedSymbol={selectedSymbol}
          onSelectSymbol={(nextSym) => {
            activateSymbol(nextSym);
            void reloadFromDatabase(nextSym);
          }}
          isRunSource={isRunSource}
          scopeMode={scopeMode}
          onChangeScopeMode={setScopeMode}
          rawPoolCount={rawPool.length}
          activeSetupsCount={activeSetups.length}
          onReloadFromDb={() => void reloadFromDatabase()}
          backtestLiveStatus={backtestLiveStatus}
          onJumpToBacktest={() => setActiveTab('backtest')}
          analyzerFilter={analyzerFilter}
          onClearAnalyzerFilter={() => {
            basketSourceRef.current = 'manual';
            setAnalyzerFilter(null);
            setBasketRulesState([]);
            setZoneSourcesState({});
            setBasketOverrideModeState('per_rule');
            setAnalyzerSelectedStrategy(null);
            setAnalyzerAutoAuditLines(null);
            setTablesUseActiveFilter(false);
            setAutoSmartPaused(true);
            setFilterResetSeq((n) => n + 1);
          }}
          enabledAntiSlFilters={enabledAntiSlFilters}
          onClearAntiSlFilters={() => updateAntiSlFilters(new Set())}
          startingBalance={startingBalance}
          onChangeStartingBalance={setStartingBalance}
          lotSize={lotSize}
          onChangeLotSize={setLotSize}
          commissionPerLot={commissionPerLot}
          onChangeCommissionPerLot={setCommissionPerLot}
          swapBuyPerLotPerNight={swapBuyPerLotPerNight}
          onChangeSwapBuyPerLotPerNight={setSwapBuyPerLotPerNight}
          swapSellPerLotPerNight={swapSellPerLotPerNight}
          onChangeSwapSellPerLotPerNight={setSwapSellPerLotPerNight}
          pipValuePerStdLot={pipValuePerStdLot}
          onChangePipValuePerStdLot={setPipValuePerStdLot}
          minStopPips={minStopPips}
          onChangeMinStopPips={handleMinStopPipsChange}
          slModeOverride={slModeOverride}
          onChangeSlMode={handleManualSlModeChange}
          exitModel={exitModel}
          onChangeExitModel={handleManualExitModelChange}
          onExportCsv={handleExportCsv}
          kpis={sim.kpis}
          themeId={themeId}
          onChangeTheme={handleChangeTheme}
          basketOverrideNotice={
            basketRules.length > 0
              ? {
                  ruleCount: basketRules.length,
                  overrideMode: basketOverrideMode,
                  ...(basketRules.length === 1 && basketOverrideMode === 'per_rule'
                    ? {
                        singleRuleSlMode: basketRules[0].slMode ?? slModeOverride,
                        singleRuleExitModel: basketRules[0].exitModel ?? exitModel,
                      }
                    : {}),
                  onRestorePerRule: () => setBasketOverrideMode('per_rule'),
                }
              : undefined
          }
        />

        {/* Kept mounted across tab switches so running deep backtest progress, dates, and cancel ref stay intact */}
        <div className={activeTab === 'backtest' ? '' : 'hidden'}>
          <BacktestPanel
            defaultSymbol={snapshot?.symbol || selectedSymbol || 'XAUUSD'}
            knownPointSize={snapshot?.pointSize}
            knownDigits={snapshot?.digits}
            storedRuns={storedRuns}
            activeRunId={dataSource.kind === 'run' ? dataSource.runId : null}
            onSelectRun={(runId) => {
              setDataSource({ kind: 'run', runId });
              setActiveTab('kings');
            }}
            onRunsChanged={refreshRunsList}
            onNotify={notify}
            onRunStatusChange={setBacktestLiveStatus}
          />
        </div>

        {activeTab === 'analyzer' && (
          <BacktestAnalyzerView
            key={selectedSymbol || 'default'}
            trades={rawLeaderboardSim.evaluatedTrades}
            rawSetups={rawAntiSlPool}
            moneyCfg={moneyCfg}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            activeFilter={analyzerFilter}
            autoSmartPaused={autoSmartPaused}
            onResumeAutoSmart={() => setAutoSmartPaused(false)}
            onPauseAutoSmart={() => setAutoSmartPaused(true)}
            filterResetSeq={filterResetSeq}
            categoriesEvalSig={categoriesEvalSig}
            onCategoriesEvalSigChange={setCategoriesEvalSig}
            isCalculating={isAutoAnalyzing}
            onApplyToDashboard={(f) => {
              basketSourceRef.current = 'manual';
              setAnalyzerFilter(f);
              if (f) {
                setTablesUseActiveFilter(true);
                setAutoSmartPaused(false);
                setActiveTab('equity');
              } else {
                setTablesUseActiveFilter(false);
                setAutoSmartPaused(true);
              }
            }}
            onSyncFilter={(f) => {
              const prevJson = analyzerFilter ? JSON.stringify(analyzerFilter) : null;
              const nextJson = f ? JSON.stringify(f) : null;
              setAnalyzerFilter(f);
              if (nextJson !== prevJson) {
                setTablesUseActiveFilter(f !== null);
              }
            }}
            onChangeExitModel={handleManualExitModelChange}
            onChangeSlMode={handleManualSlModeChange}
            onApplyToChart={(lock) => void handleApplyZoneLockToChart(lock)}
            onRiskThresholdsChange={setRiskThresholds}
            onNotify={notify}
            minStopPips={minStopPips}
            onMinStopPipsChange={handleMinStopPipsChange}
            minSample={analyzerMinSample}
            onMinSampleChange={setAnalyzerMinSample}
            autoAuditLines={analyzerAutoAuditLines}
            onAutoAuditLinesChange={setAnalyzerAutoAuditLines}
            subTab={analyzerSubTab}
            onSubTabChange={setAnalyzerSubTab}
            basketRules={basketRules}
            onBasketRulesChange={setBasketRules}
            zoneSources={zoneSources}
            onZoneSourcesChange={setZoneSources}
            basketOverrideMode={basketOverrideMode}
            onBasketOverrideModeChange={setBasketOverrideMode}
            categories={analyzerCategories}
            onCategoriesChange={setAnalyzerCategories}
            activeCategory={analyzerActiveCategory}
            onActiveCategoryChange={setAnalyzerActiveCategory}
            selectedStrategy={analyzerSelectedStrategy}
            onSelectedStrategyChange={setAnalyzerSelectedStrategy}
            maxEqDdCapPct={analyzerMaxEqDdCapPct}
            onMaxEqDdCapPctChange={setAnalyzerMaxEqDdCapPct}
            rankSortBy={analyzerRankSortBy}
            onRankSortByChange={setAnalyzerRankSortBy}
          />
        )}

        {activeTab === 'equity' && (
          <DashboardEquityTab
            curve={sim.curve}
            startingBalance={startingBalance}
            showDrawdown={showDrawdown}
            onToggleShowDrawdown={setShowDrawdown}
            equityDateSpan={equityDateSpan}
            savedScenarios={savedScenarios}
            newScenarioName={newScenarioName}
            onChangeNewScenarioName={setNewScenarioName}
            onSaveScenario={() => void handleSaveCurrentScenario()}
            onApplyScenario={(sc) => {
              sendDashboardCommandToChart({
                type: 'apply_settings_to_chart',
                settingsPatch: sc.settingsPatch,
              });
              const hydrated = extractDashboardBasketFromScenario(sc);
              if (hydrated.slModeOverride) setSlModeOverride(hydrated.slModeOverride);
              if (hydrated.exitModel) setExitModel(hydrated.exitModel);
              if (hydrated.minStopPips !== undefined) handleMinStopPipsChange(hydrated.minStopPips);
              updateAntiSlFilters(hydrated.enabledAntiSlFilters);
              basketSourceRef.current = 'manual';
              setBasketRulesState(hydrated.basketRules);
              setBasketOverrideModeState('per_rule');
              const hydratedSources: Record<string, ZoneSourceTag[]> = {};
              for (const r of hydrated.basketRules) {
                const tag: ZoneSourceTag = {
                  label: r.label ?? sc.name,
                  hoursIran: describeHoursFa(r.allowedHours),
                };
                for (const zk of r.selectedZoneKeys) {
                  hydratedSources[zk] = [...(hydratedSources[zk] ?? []), tag];
                }
              }
              setZoneSourcesState(hydratedSources);
              setAnalyzerFilter(hydrated.analyzerFilter);
              setTablesUseActiveFilter(hydrated.tablesUseActiveFilter);
              setAutoSmartPaused(!hydrated.analyzerFilter);
              notify(`سناریوی «${sc.name}» روی داشبورد و چارت اعمال شد.`);
            }}
            onDeleteScenario={async (id) => {
              await deleteScenarioFromDb(id);
              setSavedScenarios(await fetchSavedScenariosFromDb());
            }}
            basketSummaryInfo={
              basketRules.length > 0
                ? {
                    ruleCount: basketRules.length,
                    overrideMode: basketOverrideMode,
                    onRestorePerRule: () => setBasketOverrideMode('per_rule'),
                    onApplyBasketToChart: () => {
                      const lock = analyzerFilter
                        ? buildZoneLockFromSelection({
                            filter: analyzerFilter,
                            exitModel,
                            nowMs: Date.now(),
                            sourceLabel: basketRules
                              .map((r) => r.label)
                              .filter(Boolean)
                              .join(' + '),
                          })
                        : null;
                      if (lock) void handleApplyZoneLockToChart(lock);
                    },
                  }
                : undefined
            }
          />
        )}

        {activeTab === 'chains' && <DashboardChainsTab chainAnalytics={chainAnalytics} />}

        {activeTab === 'validation' && (
          <DashboardValidationTab
            pool={baseValidationPool}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            moneyCfg={moneyCfg}
            excludeH4Plus={loadAnalyzerRules().excludeH4Plus}
            riskThresholds={riskThresholds}
            themeId={themeId}
            onApplyStableBasket={(rule) => {
              basketSourceRef.current = 'manual';
              setBasketRulesState([rule]);
              setBasketOverrideModeState('per_rule');
              const nextSources: Record<string, ZoneSourceTag[]> = {};
              const srcTag: ZoneSourceTag = {
                label: rule.label ?? 'نواحی پایدار آزمون اعتبارسنجی',
                hoursIran: describeHoursFa(rule.allowedHours),
              };
              for (const zk of rule.selectedZoneKeys) nextSources[zk] = [srcTag];
              setZoneSourcesState(nextSources);
              setAnalyzerFilter(filterFromBasketRules([rule]));
              setTablesUseActiveFilter(true);
              notify(`سبد از ${rule.selectedZoneKeys.length} ناحیهٔ پایدار آزمون اعتبارسنجی ساخته و اعمال شد.`);
            }}
          />
        )}

        {activeTab === 'reaction' && (
          <DashboardReactionTab
            result={reactionTable}
            slMode={reactionSlMode}
            onChangeSlMode={setReactionSlMode}
          />
        )}

        {activeTab === 'kings' && (
          <DashboardKingsTab
            nodeTypeRows={nodeTypeRows}
            evaluatedTrades={tablePoolTrades}
            poolNote={{
              rawCount: rawLeaderboardSim.kpis.totalTrades,
              activeCount: sim.kpis.totalTrades,
              useActiveFilter: tablesUseActiveFilter,
              onToggleActiveFilter: setTablesUseActiveFilter,
            }}
            mouthDpRows={mouthDpRows}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            minSample={minSample}
            onChangeMinSample={setMinSample}
            slMode={tableMoneyCfg.slModeOverride ?? slModeOverride}
            moneyCfg={tableMoneyCfg}
            riskThresholds={riskThresholds}
          />
        )}

        {(activeTab === 'scaleout' || activeTab === 'sl_battle' || activeTab === 'timeframes') && (
          <DashboardOptimizationTabs
            activeTab={activeTab}
            lotSize={lotSize}
            startingBalance={startingBalance}
            curve={sim.curve}
            exitModel={exitModel}
            themeId={themeId}
            onSelectExitModel={handleManualExitModelChange}
            scaleOutRows={scaleOutRows}
            slBattle={slBattle}
            onApplySlModeToChart={(mode, title) => {
              handleManualSlModeChange(mode);
              const activeLock = analyzerFilter
                ? buildZoneLockFromSelection({
                    filter: analyzerFilter,
                    exitModel,
                    nowMs: Date.now(),
                  })
                : null;
              sendDashboardCommandToChart({
                type: 'apply_settings_to_chart',
                settingsPatch: {
                  slMode: mode,
                  ...(activeLock
                    ? {
                        zoneLock: materializeZoneLockForChart(
                          activeLock,
                          'global_override',
                          mode,
                          exitModel
                        ),
                      }
                    : {}),
                },
              });
              notify(`مدل استاپ «${title}» روی چارت و داشبورد فعال شد.`);
            }}
            slSortState={tableSorts.sl}
            onToggleSlSort={(k) => toggleTblSort('sl', k)}
            slSortArrow={(k) => tblArrow('sl', k)}
            breakdowns={breakdowns}
            basketSummaryInfo={
              basketRules.length > 0
                ? {
                    ruleCount: basketRules.length,
                    overrideMode: basketOverrideMode,
                    onRestorePerRule: () => setBasketOverrideMode('per_rule'),
                  }
                : undefined
            }
          />
        )}

        {(activeTab === 'weekly' ||
          activeTab === 'filters' ||
          activeTab === 'loss_intel' ||
          activeTab === 'journal') && (
          <DashboardMonitoringTabs
            activeTab={activeTab}
            byWeek={breakdowns.byWeek}
            weeklyTrades={sim.evaluatedTrades}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            weeklySort={tableSorts.weekly}
            onToggleSort={toggleTblSort}
            sortArrow={tblArrow}
            filterAudit={filterAudit}
            enabledAntiSlFilters={enabledAntiSlFilters}
            onUpdateAntiSlFilters={updateAntiSlFilters}
            onToggleAntiSlFilter={toggleAntiSlFilter}
            onEnableProfitableFilters={(ids) => {
              updateAntiSlFilters(new Set(ids));
              notify(`${ids.length} فیلتر سودآور روی کل داشبورد فعال شدند.`);
            }}
            kpis={sim.kpis}
            kingsRows={kingsRows}
            filteredJournal={filteredJournal}
            journalSearch={journalSearch}
            onChangeJournalSearch={setJournalSearch}
            journalTfFilter={journalTfFilter}
            onChangeJournalTfFilter={setJournalTfFilter}
            journalOutcomeFilter={journalOutcomeFilter}
            onChangeJournalOutcomeFilter={setJournalOutcomeFilter}
            journalRuleFilter={journalRuleFilter}
            onChangeJournalRuleFilter={setJournalRuleFilter}
            availableRuleLabels={availableRuleLabels}
            journalSort={tableSorts.journal}
            digits={digits}
            isRunSource={isRunSource}
            onFocusTrade={(row) => {
              sendDashboardCommandToChart({
                type: 'focus_box_on_chart',
                symbol: snapshot?.symbol || '',
                boxId: row.setup.boxId,
                entryTimeMs: row.setup.entryTimeMs,
              });
              try {
                window.opener?.focus?.();
              } catch {}
              notify('چارت روی این گره و خطوط معامله آن فوکوس شد.');
            }}
            onInspectTrade={async (row, mode = 'replay') => {
              const open = await isChartTabOpen();
              if (!open) {
                notify('تب چارت باز نیست');
                return;
              }
              const matchedBox = snapshot?.boxes?.find((b) => b.id === row.setup.boxId);
              const inspectTrade = toInspectableBacktestTrade(
                row,
                matchedBox,
                slModeOverride,
                exitModel
              );
              sendDashboardCommandToChart({
                type: 'inspect_backtest_trade',
                symbol: snapshot?.symbol || '',
                trade: inspectTrade,
                exitModel: inspectTrade.appliedExitModel ?? exitModel,
                slMode: inspectTrade.appliedSlMode ?? slModeOverride,
                mode,
              });
              try {
                window.opener?.focus?.();
              } catch {}
              notify(
                mode === 'normal'
                  ? 'معامله در حالت عادی روی تب چارت نمایش داده شد.'
                  : 'معامله در حالت ریپلی روی تب چارت باز شد.'
              );
            }}
            onShowAllJournalTrades={async (rows) => {
              if (rows.length === 0) {
                notify('معامله‌ای در ژورنال برای نمایش وجود ندارد.');
                return;
              }
              const open = await isChartTabOpen();
              if (!open) {
                notify('تب چارت باز نیست');
                return;
              }
              const boxMap = new Map((snapshot?.boxes ?? []).map((b) => [b.id, b]));
              const tradesPayload = rows.map((row) =>
                toInspectableBacktestTrade(
                  row,
                  boxMap.get(row.setup.boxId),
                  slModeOverride,
                  exitModel
                )
              );
              sendDashboardCommandToChart({
                type: 'show_journal_trades_on_chart',
                symbol: snapshot?.symbol || '',
                trades: tradesPayload,
              });
              try {
                window.opener?.focus?.();
              } catch {}
              notify(`${tradesPayload.length} معاملهٔ ژورنال روی تب چارت (حالت عادی) نمایش داده شد.`);
            }}
          />
        )}
      </main>
    </div>
  );
};
