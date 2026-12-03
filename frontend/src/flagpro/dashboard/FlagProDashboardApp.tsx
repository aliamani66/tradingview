import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import {
  backtestApi,
  StoredRunSummary,
} from '../backtest/backtestApi';
import { BacktestTrade } from '../backtest/tradePass';
import { formatPickedKingsCsv } from '../engine/tradeFilters';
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
  defaultPipValuePerStdLot,
  EvaluatedMoneyTrade,
  ExitStrategyModel,
  setupMatchesAnyAntiSlFilter,
} from './analyticsEngine';
import {
  extractStrategyCategories,
  loadAnalyzerRules,
  pickDefaultCategory,
  StrategyCategories,
  StrategyCategoryId,
  StrategyRankSortBy,
} from './backtestAnalyzer';
import { profileSelectionKey } from './BacktestAnalyzerView';
import {
  AnalyzerDashboardFilter,
  BacktestAnalyzerView,
  BasketOverrideMode,
  buildRuleFromProfile,
  deriveUnionFromRules,
  SelectedStrategyRef,
  ZoneSourceTag,
} from './BacktestAnalyzerView';
import { describeHoursFa, extractZoneLockRules } from '../ui/zoneLockSummary';
import { BacktestPanel } from './BacktestPanel';
import { DashboardChainsTab } from './DashboardChainsTab';
import { DashboardEquityTab } from './DashboardEquityTab';
import { DashboardHeaderKpis } from './DashboardHeaderKpis';
import { DashboardKingsTab } from './DashboardKingsTab';
import { DashboardMonitoringTabs } from './DashboardMonitoringTabs';
import { DashboardOptimizationTabs } from './DashboardOptimizationTabs';
import { DashboardSidebar } from './DashboardSidebar';
import { DashboardTabId, DatasetScopeMode } from './dashboardTypes';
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

function loadInitialBasketState(symbol?: string): {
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
  },
  symbol?: string
): void {
  try {
    const json = JSON.stringify(state);
    localStorage.setItem(basketStorageKey(symbol), json);
    if (!symbol) localStorage.setItem(LS_DASHBOARD_BASKET_KEY, json);
  } catch {}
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

const KNOWN_TF_TAGS_ALL = ['W1', 'D1', 'H4', 'H1', 'M15', 'M5', 'M1'];

export function buildKingsZoneLock(
  pickedKingKeys: string[],
  exitModel: ExitStrategyModel,
  nowMs: number
): ZoneLockSettings | null {
  if (pickedKingKeys.length === 0) return null;
  const tfSet = new Set<string>();
  for (const k of pickedKingKeys) {
    const head = k.trim().split(/[\s|]/)[0]?.toUpperCase();
    if (head && KNOWN_TF_TAGS_ALL.includes(head)) tfSet.add(head);
  }
  const allowedTfs = tfSet.size > 0 ? Array.from(tfSet) : ['M5', 'M15', 'M1'];
  return buildZoneLockFromSelection({
    filter: {
      allowedTfs,
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL',
      selectedZoneKeys: [...pickedKingKeys],
      grouping: 'exact',
    },
    exitModel,
    nowMs,
    sourceLabel: 'سلاطین منتخب',
  });
}

export function resolveActiveSetupPool(params: {
  snapshot: FlagProComputedSnapshot | null;
  isRunSource: boolean;
  scopeMode: DatasetScopeMode;
  rawPool: SimulatedTradeSetup[];
  pickedKingKeys: string[];
  analyzerFilter: AnalyzerDashboardFilter | null;
}): SimulatedTradeSetup[] {
  const { snapshot, isRunSource, scopeMode, rawPool, pickedKingKeys, analyzerFilter } = params;
  if (!snapshot) return [];
  if (isRunSource || scopeMode === 'raw_unfiltered') {
    return rawPool;
  }
  if (scopeMode === 'custom_kings' && pickedKingKeys.length > 0) {
    const set = new Set(pickedKingKeys);
    return rawPool.filter(
      (t) => set.has(t.nodeTypeKey || `${t.tfTag} | ${t.conciseRole}`)
    );
  }
  if (analyzerFilter !== null) {
    return rawPool;
  }
  return snapshot.trades || [];
}

export function buildScenarioSettingsPatch(params: {
  activeSettings: FlagProSettings;
  scopeMode: DatasetScopeMode;
  pickedKingKeys: string[];
  analyzerFilter: AnalyzerDashboardFilter | null;
  slModeOverride: StopLossMode;
  exitModel: ExitStrategyModel;
  sourceLabel?: string;
  isBacktestSnapshot?: boolean;
  basketOverrideMode?: BasketOverrideMode;
  enabledAntiSlFilters?: Set<AntiSlFilterId>;
}): Partial<FlagProSettings> {
  const {
    activeSettings,
    scopeMode,
    pickedKingKeys,
    analyzerFilter,
    slModeOverride,
    exitModel,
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
    zoneLock: analyzerFilter ? builtLock : (activeSettings.zoneLock ?? null),
    ...(scopeMode === 'custom_kings' && pickedKingKeys.length > 0
      ? {
          onlyTradeKings: true,
          allowedKingsCsv: formatPickedKingsCsv(pickedKingKeys),
        }
      : {}),
  };
}

export function extractDashboardBasketFromScenario(sc: SavedDashboardScenario): {
  slModeOverride?: StopLossMode;
  exitModel?: ExitStrategyModel;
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
  if (!normalizedLock) {
    return {
      slModeOverride,
      exitModel,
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
      netMoney: row.netMoney.toFixed(2),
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

export const FlagProDashboardApp: React.FC = () => {
  const initialSymbol =
    new URLSearchParams(window.location.search).get('symbol') || '';

  const [activeTab, setActiveTab] = useState<DashboardTabId>('equity');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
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
    persistBasketState({ basketRules, zoneSources, basketOverrideMode }, selectedSymbol);
  }, [basketRules, zoneSources, basketOverrideMode, selectedSymbol, basketOwnerSymbol]);

  const setBasketRules = (next: ZoneFilterRule[]) => {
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
  const [startingBalance, setStartingBalance] = useState<number>(100);
  const [lotSize, setLotSize] = useState<number>(0.04);
  const [pipValuePerStdLot, setPipValuePerStdLot] = useState<number>(10);
  const [commissionPerLot, setCommissionPerLot] = useState<number>(6);
  const [exitModel, setExitModel] = useState<ExitStrategyModel>('scale_out_be');
  const [slModeOverride, setSlModeOverride] = useState<StopLossMode>('atr_buffer');
  const [showDrawdown, setShowDrawdown] = useState<boolean>(true);
  // Kings/node/mouth tables switch to active-filter pool automatically when a basket/filter is active.
  const [tablesUseActiveFilter, setTablesUseActiveFilter] = useState<boolean>(
    () => initialBasket.basketRules.length > 0
  );

  // Custom Kings Picker & Journal Filters
  const [pickedKingKeys, setPickedKingKeys] = useState<string[]>([]);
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
      setBasketOwnerSymbol(hydrated.nextOwnerSymbol);
      setBasketRulesState(hydrated.basketRules);
      setZoneSourcesState(hydrated.zoneSources);
      setBasketOverrideModeState(hydrated.basketOverrideMode);
      setAnalyzerFilter(hydrated.analyzerFilter);
      setTablesUseActiveFilter(hydrated.tablesUseActiveFilter);
      setAutoSmartPaused(false);
      setPickedKingKeys([]);
      setAnalyzerCategories(null);
      setAnalyzerActiveCategory(null);
      setAnalyzerSelectedStrategy(null);
    }
    selectedSymbolRef.current = nextSym;
    setSelectedSymbol(nextSym);
  }, []);

  const reloadFromDatabase = async (symOverride?: string) => {
    const targetSym = symOverride ?? selectedSymbol;
    const [syms, scenarios, runs] = await Promise.all([
      fetchFlagProSymbols(),
      fetchSavedScenariosFromDb(),
      backtestApi.listRuns().catch(() => [] as StoredRunSummary[]),
    ]);
    runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
    setStoredSymbols(syms);
    setSavedScenarios(scenarios);
    setStoredRuns(runs);

    if (dataSource.kind === 'run') {
      try {
        const run = await backtestApi.getRun(dataSource.runId);
        setSnapshot(runToSnapshot(run));
        activateSymbol(run.symbol);
        setScopeMode('raw_unfiltered');
        setSyncPulseAt(Date.now());
        return;
      } catch {
        setDataSource({ kind: 'live' });
      }
    }

    const snap = await fetchFlagProSnapshotFromDb(targetSym || undefined);
    if (snap) {
      setSnapshot(snap);
      if (!targetSym) activateSymbol(snap.symbol);
      setSyncPulseAt(Date.now());
    }
  };

  useEffect(() => {
    void reloadFromDatabase(initialSymbol);
  }, []);

  useEffect(() => {
    if (dataSource.kind === 'run') {
      setScopeMode('raw_unfiltered');
      backtestApi
        .getRun(dataSource.runId)
        .then((run) => {
          setSnapshot(runToSnapshot(run));
          activateSymbol(run.symbol);
          setSyncPulseAt(Date.now());
        })
        .catch(() => {
          setDataSource({ kind: 'live' });
        });
    } else {
      void fetchFlagProSnapshotFromDb(selectedSymbol || undefined).then((snap) => {
        if (snap) {
          setSnapshot(snap);
          setSyncPulseAt(Date.now());
        }
      });
    }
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
      exitModel,
      slModeOverride,
    }),
    [startingBalance, lotSize, pipValuePerStdLot, commissionPerLot, exitModel, slModeOverride]
  );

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
      pickedKingKeys,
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
    pickedKingKeys,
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

  const rawLeaderboardSim = useMemo(
    () => computePortfolioSimulation(rawAntiSlPool, moneyCfg),
    [rawAntiSlPool, moneyCfg]
  );

  // Auto-apply Smart Analyzer preset on load / run change when `autoRunSmart` is enabled
  const lastAutoSmartKeyRef = React.useRef<string>('');
  useEffect(() => {
    if (autoSmartPaused || basketRules.length > 0 || analyzerFilter !== null) return;
    if (rawAntiSlPool.length === 0) return;
    const rules = loadAnalyzerRules();
    if (!rules.autoRunSmart) return;
    const dsKey = `${dataSource.kind === 'run' ? dataSource.runId : snapshot?.symbol || ''}:${rawPool.length}:${enabledAntiSlFilters.size}`;
    if (lastAutoSmartKeyRef.current === dsKey) return;
    lastAutoSmartKeyRef.current = dsKey;
    const cats = extractStrategyCategories({
      rawSetups: rawAntiSlPool,
      moneyCfg,
      excludeH4AndAbove: rules.excludeH4Plus,
      minSample: rules.minSample,
      maxEquityDdCapPct: analyzerMaxEqDdCapPct > 0 ? analyzerMaxEqDdCapPct : undefined,
      riskThresholds: rules.risk,
      topNPerCategory: 20,
    });
    const chosenCat =
      analyzerActiveCategory && cats[analyzerActiveCategory].length > 0
        ? analyzerActiveCategory
        : pickDefaultCategory(cats);
    const profiles = chosenCat ? cats[chosenCat] : [];
    setAnalyzerCategories(cats);
    setAnalyzerActiveCategory(chosenCat);
    // Profiles flagged accountWiped (floating drawdown 100%) are never applied automatically.
    const picked = profiles.find((p) => !p.accountWiped);
    if (picked) {
      if (chosenCat) {
        setAnalyzerSelectedStrategy({
          category: chosenCat,
          profileKey: profileSelectionKey(picked),
          rank: picked.rank,
        });
      }
      const rule = buildRuleFromProfile(picked, `رتبه #${picked.rank}`);
      const nextFilter: AnalyzerDashboardFilter = {
        allowedTfs: rule.allowedTfs,
        allowedHours: rule.allowedHours,
        side: rule.side,
        selectedZoneKeys: rule.selectedZoneKeys,
        grouping: 'exact',
        rules: [rule],
      };
      setSlModeOverride(picked.slMode);
      setExitModel(picked.exitModel);
      setBasketRulesState([rule]);
      setBasketOverrideModeState('per_rule');
      const nextSources: Record<string, ZoneSourceTag[]> = {};
      const srcTag: ZoneSourceTag = {
        label: rule.label ?? `رتبه #${picked.rank}`,
        hoursIran: describeHoursFa(picked.allowedHours),
      };
      for (const zk of picked.selectedZoneKeys) nextSources[zk] = [srcTag];
      setZoneSourcesState(nextSources);
      setAnalyzerFilter(nextFilter);
      setTablesUseActiveFilter(true);
    }
  }, [
    rawAntiSlPool,
    dataSource,
    snapshot?.symbol,
    enabledAntiSlFilters.size,
    autoSmartPaused,
    basketRules.length,
    analyzerFilter,
    analyzerMaxEqDdCapPct,
    analyzerActiveCategory,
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

  const handleRunAutoOptimizer = () => {
    const winners = kingsRows
      .filter((r) => r.netMoney > 0 && r.profitFactor >= 1.3)
      .map((r) => r.key);
    if (winners.length === 0) {
      notify('الگوی سودده کافی برای بهینه‌سازی خودکار در این بازه یافت نشد.');
      return;
    }
    setPickedKingKeys(winners);
    setScopeMode('custom_kings');
    notify(`بهینه‌ساز هوشمند ${winners.length} الگوی برتر سودده را انتخاب کرد.`);
  };

  const handlePushPickedKingsToChart = async () => {
    if (pickedKingKeys.length === 0) {
      notify('ابتدا حداقل یک الگو را از جدول سلاطین تیک بزنید.');
      return;
    }
    const kingsLock = buildKingsZoneLock(pickedKingKeys, exitModel, Date.now());
    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: {
        onlyTradeKings: true,
        allowedKingsCsv: formatPickedKingsCsv(pickedKingKeys),
        ...(kingsLock ? { zoneLock: kingsLock, exitModel, slMode: slModeOverride } : {}),
      },
    });
    notify(`الگوهای تیک‌خورده (${pickedKingKeys.length}) روی قفل نواحی چارت زنده اعمال شد.`);
  };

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
    let uniformSlMode: StopLossMode | undefined;
    if (basketOverrideMode === 'global_override') {
      uniformSlMode = slModeOverride;
    } else if (materializedLock.rules && materializedLock.rules.length > 0) {
      const ruleSlModes = Array.from(
        new Set(
          materializedLock.rules
            .map((r) => r.slMode)
            .filter((m): m is StopLossMode => Boolean(m))
        )
      );
      if (ruleSlModes.length === 1) uniformSlMode = ruleSlModes[0];
    } else {
      uniformSlMode = slModeOverride;
    }

    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: {
        zoneLock: materializedLock,
        exitModel,
        ...(uniformSlMode ? { slMode: uniformSlMode } : {}),
      },
    });
    const chartOpen = await isChartTabOpen(180);
    const sideFa =
      materializedLock.side === 'ALL'
        ? 'خرید و فروش'
        : materializedLock.side === 'BUY'
        ? 'فقط خرید'
        : 'فقط فروش';
    notify(
      chartOpen
        ? `قفل نواحی روی اندیکاتور اعمال شد: ${materializedLock.selectedZoneKeys.length || 'همه'} ناحیه · ${materializedLock.allowedTfs.join('، ')} · ${materializedLock.allowedHours.length} ساعت · ${sideFa}`
        : `قفل نواحی ذخیره شد و با باز کردن یا فوکوس چارت خودکار اعمال می‌شود (${materializedLock.allowedTfs.join('، ')} · ${sideFa}).`
    );
  };

  const handleSaveCurrentScenario = async () => {
    if (!snapshot) return;
    const title =
      newScenarioName.trim() ||
      `سناریوی ${snapshot.symbol} (${sim.kpis.winRate}% WR)`;
    const settingsPatch = buildScenarioSettingsPatch({
      activeSettings: snapshot.activeSettings,
      scopeMode,
      pickedKingKeys,
      analyzerFilter,
      slModeOverride,
      exitModel,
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
          : scopeMode === 'custom_kings'
          ? `${pickedKingKeys.length} الگوی منتخب`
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
    <div dir="rtl" className="fp-dashboard h-screen w-screen flex overflow-hidden">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 left-5 z-50 flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#111a2e] border border-[#38bdf8]/60 text-[12px] font-semibold text-white shadow-2xl">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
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
          pickedKingKeysCount={pickedKingKeys.length}
          rawPoolCount={rawPool.length}
          activeSetupsCount={activeSetups.length}
          onRunAutoOptimizer={handleRunAutoOptimizer}
          onReloadFromDb={() => void reloadFromDatabase()}
          analyzerFilter={analyzerFilter}
          onClearAnalyzerFilter={() => {
            setAnalyzerFilter(null);
            setBasketRulesState([]);
            setZoneSourcesState({});
            setBasketOverrideModeState('per_rule');
            setAnalyzerSelectedStrategy(null);
            setTablesUseActiveFilter(false);
            setAutoSmartPaused(true);
          }}
          enabledAntiSlFilters={enabledAntiSlFilters}
          onClearAntiSlFilters={() => updateAntiSlFilters(new Set())}
          startingBalance={startingBalance}
          onChangeStartingBalance={setStartingBalance}
          lotSize={lotSize}
          onChangeLotSize={setLotSize}
          commissionPerLot={commissionPerLot}
          onChangeCommissionPerLot={setCommissionPerLot}
          pipValuePerStdLot={pipValuePerStdLot}
          onChangePipValuePerStdLot={setPipValuePerStdLot}
          slModeOverride={slModeOverride}
          onChangeSlMode={handleManualSlModeChange}
          exitModel={exitModel}
          onChangeExitModel={handleManualExitModelChange}
          onExportCsv={handleExportCsv}
          kpis={sim.kpis}
          basketOverrideNotice={
            basketRules.length > 0
              ? {
                  ruleCount: basketRules.length,
                  overrideMode: basketOverrideMode,
                  onRestorePerRule: () => setBasketOverrideMode('per_rule'),
                }
              : undefined
          }
        />

        {activeTab === 'backtest' && (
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
          />
        )}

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
            onApplyToDashboard={(f) => {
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
            onChangeExitModel={setExitModel}
            onChangeSlMode={setSlModeOverride}
            onApplyToChart={(lock) => void handleApplyZoneLockToChart(lock)}
            onRiskThresholdsChange={setRiskThresholds}
            onNotify={notify}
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
              updateAntiSlFilters(hydrated.enabledAntiSlFilters);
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

        {activeTab === 'kings' && (
          <DashboardKingsTab
            isRunSource={isRunSource}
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
            kingsRows={kingsRows}
            pickedKingKeys={pickedKingKeys}
            onPickKings={(keys, switchToCustom) => {
              setPickedKingKeys(keys);
              if (switchToCustom) setScopeMode('custom_kings');
            }}
            onPushPickedKingsToChart={handlePushPickedKingsToChart}
            sortState={tableSorts.kings}
            onToggleSort={(k) => toggleTblSort('kings', k)}
            sortArrow={(k) => tblArrow('kings', k)}
          />
        )}

        {(activeTab === 'scaleout' || activeTab === 'sl_battle' || activeTab === 'timeframes') && (
          <DashboardOptimizationTabs
            activeTab={activeTab}
            lotSize={lotSize}
            startingBalance={startingBalance}
            curve={sim.curve}
            exitModel={exitModel}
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
              notify('چارت روی این گره و خطوط معامله آن فوکوس شد.');
            }}
            onInspectTrade={async (row) => {
              const open = await isChartTabOpen();
              if (!open) {
                notify('تب چارت باز نیست');
                return;
              }
              sendDashboardCommandToChart({
                type: 'inspect_backtest_trade',
                symbol: snapshot?.symbol || '',
                trade: row.setup as BacktestTrade,
                exitModel: row.setup.appliedExitModel ?? exitModel,
                slMode: row.setup.appliedSlMode ?? slModeOverride,
              });
              notify('معامله در حالت ریپلی روی تب چارت باز شد.');
            }}
          />
        )}
      </main>
    </div>
  );
};
