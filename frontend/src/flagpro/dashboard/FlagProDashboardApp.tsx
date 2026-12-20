import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import {
  backtestApi,
  type StoredRun,
  StoredRunSummary,
} from '../backtest/backtestApi';
import { BacktestTrade } from '../backtest/tradePass';
import {
  buildZoneLockFromSelection,
  normalizeZoneLock,
  tradeMatchesZoneFilter,
} from '../engine/zoneLock';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { formatEntryContextSummaryFa, resolveRoomRForSlMode } from '../engine/entryContextEngine';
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
  buildFourSlModeBattle,
  buildPatternKingsLeaderboard,
  buildPeriodBreakdowns,
  buildScaleOutComparison,
  computePortfolioSimulation,
  DashboardMoneyConfig,
  DEFAULT_LOT_SIZE,
  DEFAULT_RISK_PER_TRADE_USD,
  DEFAULT_STARTING_BALANCE,
  defaultPipValuePerStdLot,
  EvaluatedMoneyTrade,
  ExitStrategyModel,
  PositionSizingMode,
  computeStagnationStats,
  StagnationMonthlyStats,
} from './analyticsEngine';
import {
  RecurringSubChainHit,
  upsertRuleSortedBySpecificity,
} from '../engine/subChainMotifEngine';
import {
  isUnidentifiedSimpleFlag,
  loadAnalyzerRules,
  saveAnalyzerRules,
} from './backtestAnalyzer';
import {
  AnalyzerDashboardFilter,
  BacktestAnalyzerView,
  BasketOverrideMode,
  deriveUnionFromRules,
  ZoneSourceTag,
} from './BacktestAnalyzerView';
import { describeHoursFa, extractZoneLockRules } from '../ui/zoneLockSummary';
import { BacktestPanel, BacktestRunLiveStatus } from './BacktestPanel';
import {
  findExternalRunningJobs,
  formatExternalRunSummary,
  resolveRequestedSymbolOnRunLoad,
  shouldPollStoredRuns,
} from './backtestPanelLogic';
import { DashboardReactionTab } from './DashboardReactionTab';
import { DashboardTruthScanTab } from './DashboardTruthScanTab';
import { DashboardPatternLabTab } from './DashboardPatternLabTab';
import { DashboardMonthlyScreenerTab } from './DashboardMonthlyScreenerTab';
import type {
  MonthlyScreenerResult,
  MonthlyScreenerVaultReport,
} from './monthlyConsistentScreener';
import { splitPatternLabDataset } from './patternLab/split';
import { canonicalJson } from './patternLab/profile';
import { buildLabSource } from './patternLab/source';
import { checkVaultExposure, recordVaultExposure } from './patternLab/exposure';
import { DashboardValidationTab, ValidationCachedResult } from './DashboardValidationTab';
import {
  evaluateBasketOnLockbox,
  loadLockboxEnabled,
  LockboxUiReport,
  partitionBacktestLockboxPool,
  saveLockboxEnabled,
} from './validationLab';
import {
  DashboardBusyProvider,
  useDashboardBusy,
  yieldForPaint,
} from './DashboardLoadingOverlay';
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
  NodeGroupingMode,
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

const H4_PLUS_TF_TAGS = new Set(['H4', 'D1', 'W1']);

/** True when the active manual basket filter explicitly includes any H4/D1/W1 timeframe. */
export function filterExplicitlyAllowsH4Plus(filter: AnalyzerDashboardFilter | null): boolean {
  if (!filter) return false;
  if (filter.allowedTfs?.some((tf) => H4_PLUS_TF_TAGS.has(tf))) return true;
  return Boolean(filter.rules?.some((r) => r.allowedTfs?.some((tf) => H4_PLUS_TF_TAGS.has(tf))));
}

/**
 * Excludes macro H4/D1/W1 setups from dashboard header `activeSetups` when `excludeH4Plus` is on
 * and the user has not explicitly picked H4+ inside a basket filter.
 */
export function resolveHeaderActiveSetups(params: {
  pool: SimulatedTradeSetup[];
  analyzerFilter: AnalyzerDashboardFilter | null;
  excludeH4Plus: boolean;
}): SimulatedTradeSetup[] {
  const { pool, analyzerFilter, excludeH4Plus } = params;
  if (!excludeH4Plus || filterExplicitlyAllowsH4Plus(analyzerFilter)) return pool;
  return pool.filter((t) => !H4_PLUS_TF_TAGS.has(t.tfTag ?? ''));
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

  return {
    ...basePatch,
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
} {
  const patch = sc.settingsPatch ?? {};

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
  };
}

export interface JournalCsvRow {
  symbol: string;
  tfTag: string;
  nodeName: string;
  roleTag: string;
  passportDescriptionFa: string;
  causalChain: string;
  fractalChain: string;
  side: 'BUY' | 'SELL';
  entryTimeUtc: string;
  entryPrice: string;
  riskPips: string;
  appliedSlMode: string;
  appliedExitModel: string;
  resolvedSlPrice: string;
  resolvedExitPrice: string;
  resolvedR: string;
  mfeR: string;
  netMoney: string;
  exitReason: string;
  matchedRuleLabel: string;
  matchedRuleId: string;
  h1Trend: string;
  m15Trend: string;
  trendAlignment: string;
  approachSpeed: string;
  launchedFromHtf: string;
  launchedFromRole: string;
  opposingWallTf: string;
  opposingWallRole: string;
  roomPips: string;
  roomR: string;
  roomBucket: string;
  entryContextFa: string;
  appliedLot: string;
  oversizedRisk: string;
}

const csvCell = (v: string): string => `"${v.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;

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
    const slModeMfe = row.appliedSlMode ? t.slModes?.[row.appliedSlMode]?.mfeR : undefined;
    const mfeVal = row.mfeR ?? slModeMfe ?? t.mfeR;
    const ec = t.entryContext;
    const resolvedRoom = ec ? resolveRoomRForSlMode(t, row.appliedSlMode ?? 'atr_buffer') : null;
    const roomRVal = resolvedRoom ? resolvedRoom.roomR : ec?.roomR ?? null;
    return {
      symbol,
      tfTag: t.tfTag,
      nodeName: t.nodeName || t.conciseRole,
      roleTag: t.roleTag || t.conciseRole || '',
      passportDescriptionFa: t.passport?.descriptionFa ?? '',
      causalChain: t.passport?.causalChainText ?? '',
      fractalChain: t.passport?.fractalChainText ?? '',
      side: t.isBuy ? 'BUY' : 'SELL',
      entryTimeUtc: new Date(t.entryTimeMs).toISOString(),
      entryPrice: t.entryPrice.toFixed(digits),
      riskPips: Number.isFinite(row.riskPips) ? row.riskPips.toFixed(1) : '',
      appliedSlMode: row.appliedSlMode ?? 'atr_buffer',
      appliedExitModel: row.appliedExitModel ?? 'scale_out_be',
      resolvedSlPrice: slPrice.toFixed(digits),
      resolvedExitPrice: exitPrice > 0 ? exitPrice.toFixed(digits) : '',
      resolvedR: String(rVal),
      mfeR: typeof mfeVal === 'number' && Number.isFinite(mfeVal) ? mfeVal.toFixed(2) : '',
      netMoney: String(roundWholeDollar(row.netMoney)),
      exitReason: row.resolvedExitReason ?? row.outcomeLabel,
      matchedRuleLabel: row.matchedRuleLabel ?? '',
      matchedRuleId: row.matchedRuleId ?? row.setup.matchedRuleId ?? '',
      h1Trend: ec?.h1Trend ?? '',
      m15Trend: ec?.m15Trend ?? '',
      trendAlignment: ec?.trendAlignment ?? '',
      approachSpeed: ec?.approachSpeed ?? '',
      launchedFromHtf: ec?.launchedFromHtfTf ?? '',
      launchedFromRole: ec?.launchedFromHtfRole ?? '',
      opposingWallTf: ec?.opposingWallTf ?? '',
      opposingWallRole: ec?.opposingWallRole ?? '',
      roomPips: ec?.roomPips != null ? ec.roomPips.toFixed(1) : '',
      roomR: roomRVal != null ? roomRVal.toFixed(2) : '',
      roomBucket: resolvedRoom ? resolvedRoom.roomBucket : ec?.roomBucket ?? '',
      entryContextFa: formatEntryContextSummaryFa(t, row.appliedSlMode ?? 'atr_buffer') ?? '',
      appliedLot: row.appliedLot != null ? row.appliedLot.toFixed(2) : '',
      oversizedRisk: row.isOversizedForRisk ? 'OVERSIZED_MIN_LOT' : '',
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
    'RoleTag',
    'PassportDescriptionFa',
    'CausalChain',
    'FractalChain',
    'RiskPips',
    'MfeR',
    'H1_Trend',
    'M15_Trend',
    'TrendAlignment',
    'ApproachSpeed',
    'LaunchedFromHTF',
    'LaunchedFromRole',
    'OpposingWallTF',
    'OpposingWallRole',
    'RoomPips',
    'RoomR',
    'RoomBucket',
    'EntryContextFa',
    'AppliedLot',
    'OversizedRisk',
    'MatchedRuleId',
  ].join(',');
  const rows = buildJournalCsvRows(symbol, evaluatedTrades, digits).map((r) =>
    [
      r.symbol,
      r.tfTag,
      csvCell(r.nodeName),
      r.side,
      r.entryTimeUtc,
      r.entryPrice,
      r.appliedSlMode,
      r.appliedExitModel,
      r.resolvedSlPrice,
      r.resolvedExitPrice,
      r.resolvedR,
      r.netMoney,
      csvCell(r.matchedRuleLabel),
      csvCell(r.exitReason),
      csvCell(r.roleTag),
      csvCell(r.passportDescriptionFa),
      csvCell(r.causalChain),
      csvCell(r.fractalChain),
      r.riskPips,
      r.mfeR,
      r.h1Trend,
      r.m15Trend,
      r.trendAlignment,
      r.approachSpeed,
      r.launchedFromHtf,
      csvCell(r.launchedFromRole),
      r.opposingWallTf,
      csvCell(r.opposingWallRole),
      r.roomPips,
      r.roomR,
      r.roomBucket,
      csvCell(r.entryContextFa),
      r.appliedLot,
      r.oversizedRisk,
      csvCell(r.matchedRuleId),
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

export const FlagProDashboardApp: React.FC = () => (
  <DashboardBusyProvider>
    <FlagProDashboardInner />
  </DashboardBusyProvider>
);

const FlagProDashboardInner: React.FC = () => {
  const busy = useDashboardBusy();
  const busySeqRef = useRef(0);
  const pendingRenderBusyIdsRef = useRef<string[]>([]);

  useEffect(() => {
    if (pendingRenderBusyIdsRef.current.length === 0) return;
    const ids = pendingRenderBusyIdsRef.current.splice(0, pendingRenderBusyIdsRef.current.length);
    for (const id of ids) busy.endBusy(id);
  });

  const runDeferredUiUpdate = async (titleFa: string, detailFa: string, applyFn: () => void) => {
    if (rawPool.length < 250) {
      applyFn();
      return;
    }
    const id = `ui_recalc_${++busySeqRef.current}`;
    busy.beginBusy({ id, titleFa, detailFa });
    await yieldForPaint();
    pendingRenderBusyIdsRef.current.push(id);
    applyFn();
  };

  const initialSymbol =
    new URLSearchParams(window.location.search).get('symbol') || '';

  const [labVisited,setLabVisited]=useState(false);
  const [activeTab, setActiveTab] = useState<DashboardTabId>('analyzer');
  const dashboardMain = useRef<HTMLElement>(null);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('tab') === 'pattern_lab') setActiveTab('pattern_lab');
  }, []);
  useEffect(() => {
    if (activeTab === 'pattern_lab' && dashboardMain.current) dashboardMain.current.scrollTop = 0;
  }, [activeTab]);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [themeId, setThemeIdState] = useState<DashboardThemeId>(() => loadDashboardTheme());
  const handleChangeTheme = (next: DashboardThemeId) => {
    setThemeIdState(next);
    saveDashboardTheme(next);
  };
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol);
  const pendingUrlSymbolRef = useRef<string>(initialSymbol);
  const [storedSymbols, setStoredSymbols] = useState<StoredSymbolSummary[]>([]);
  const [storedRuns, setStoredRuns] = useState<StoredRunSummary[]>([]);
  const [labLoadError, setLabLoadError] = useState('');
  const [labLoading, setLabLoading] = useState(true);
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
  const [filterResetSeq, setFilterResetSeq] = useState<number>(0);
  const [lockedAnalyzerZoneScope, setLockedAnalyzerZoneScope] = useState<{
    zoneKeys: string[];
    grouping: NodeGroupingMode;
    sourceLabel: string;
  } | null>(null);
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

  const [rawSnapshot, setSnapshot] = useState<FlagProComputedSnapshot | null>(null);
  const [lockboxEnabled, setLockboxEnabled] = useState<boolean>(() => loadLockboxEnabled(false));
  const [revealedLockboxBasketSig, setRevealedLockboxBasketSig] = useState<string | null>(null);
  const isRunSource = isBacktestSnapshot(rawSnapshot) || dataSource.kind === 'run';

  const labGeneration=useRef(0);
  const [loadedLab,setLoadedLab]=useState<{run:StoredRun; snapshot:FlagProComputedSnapshot; generation:number}|null>(null);
  const labSource=dataSource.kind==='run' && loadedLab?.run.id===dataSource.runId &&
    loadedLab.snapshot===rawSnapshot ? loadedLab : null;
  useEffect(()=>{ if(activeTab === 'pattern_lab') setLabVisited(true); },[activeTab]);
  const labData=useMemo(()=>{
    if(!labSource || (!labVisited && activeTab!=='pattern_lab')) return null;
    const {snapshot:raw,run,generation}=labSource;
    const split=splitPatternLabDataset({
      pool:raw.allEvaluatedTrades?.length?raw.allEvaluatedTrades:raw.trades,
      minTimeMs:raw.minTimeMs,maxTimeMs:raw.maxTimeMs,
    });
    const check=buildLabSource({run,rawSnapshot:raw,sourceKind:'run',loadGeneration:generation,
      activeRunId:run.id,activeLoadGeneration:labGeneration.current,requestId:String(generation),
      allowedMaxTimeMs:split.cutoffMs});
    return {split,check};
  },[labSource,labVisited || activeTab === 'pattern_lab']);
  const labStorage=useMemo(()=>{try{return typeof window==='undefined'?null:window.localStorage;}catch{return null;}},[]);
  const [exposureRevision,refreshExposure]=React.useReducer(n=>n+1,0);
  useEffect(()=>{
    if(!labSource || lockboxEnabled || !labStorage) return;
    const {run,snapshot:raw}=labSource;
    if(recordVaultExposure({storage:labStorage,entry:{sourceMarket:String(run.meta?.sourceMarket || 'mt5'),
      symbol:raw.symbol,runId:run.id,rangeStartMs:raw.minTimeMs,rangeEndMs:raw.maxTimeMs+1,
      reason:'unlocked_view',recordedAtMs:Date.now(),versionId:null}})) refreshExposure();
  },[labSource,lockboxEnabled,labStorage]);

  const rawSnapshotPartition = useMemo(() => {
    if (
      !lockboxEnabled ||
      !isRunSource ||
      !rawSnapshot ||
      !(rawSnapshot.maxTimeMs > rawSnapshot.minTimeMs)
    ) {
      return null;
    }
    const baseEval =
      rawSnapshot.allEvaluatedTrades && rawSnapshot.allEvaluatedTrades.length > 0
        ? rawSnapshot.allEvaluatedTrades
        : rawSnapshot.trades || [];
    return partitionBacktestLockboxPool({
      pool: baseEval,
      minTimeMs: rawSnapshot.minTimeMs,
      maxTimeMs: rawSnapshot.maxTimeMs,
    });
  }, [lockboxEnabled, isRunSource, rawSnapshot]);

  const snapshot: FlagProComputedSnapshot | null = useMemo(() => {
    if (!rawSnapshotPartition || !rawSnapshot) return rawSnapshot;
    const devRefSet = new Set(rawSnapshotPartition.devPool);
    const devIdSet = new Set(rawSnapshotPartition.devPool.map((t) => t.id));
    const maskedTrades = (rawSnapshot.trades || []).filter(
      (t) => devRefSet.has(t) || devIdSet.has(t.id)
    );
    return {
      ...rawSnapshot,
      trades: maskedTrades,
      allEvaluatedTrades:
        rawSnapshot.allEvaluatedTrades.length > 0 ? rawSnapshotPartition.devPool : [],
      maxTimeMs: Math.max(rawSnapshot.minTimeMs, rawSnapshotPartition.cutoffMs - 1),
    };
  }, [rawSnapshot, rawSnapshotPartition]);

  const [savedScenarios, setSavedScenarios] = useState<SavedDashboardScenario[]>([]);
  const [syncPulseAt, setSyncPulseAt] = useState<number>(Date.now());
  const [toast, setToast] = useState<string | null>(null);

  // Money & Simulation Controls
  const [scopeMode, setScopeMode] = useState<DatasetScopeMode>('chart_filtered');
  const [startingBalance, setStartingBalance] = useState<number>(DEFAULT_STARTING_BALANCE);
  const [sizingMode, setSizingMode] = useState<PositionSizingMode>('fixed_risk_usd');
  const [riskPerTradeUsd, setRiskPerTradeUsd] = useState<number>(DEFAULT_RISK_PER_TRADE_USD);
  const [lotSize, setLotSize] = useState<number>(DEFAULT_LOT_SIZE);
  const [pipValuePerStdLot, setPipValuePerStdLot] = useState<number>(10);
  const [commissionPerLot, setCommissionPerLot] = useState<number>(6);
  const [swapBuyPerLotPerNight, setSwapBuyPerLotPerNight] = useState<number>(0);
  const [swapSellPerLotPerNight, setSwapSellPerLotPerNight] = useState<number>(0);
  const [exitModel, setExitModel] = useState<ExitStrategyModel>('scale_out_be');
  const [slModeOverride, setSlModeOverride] = useState<StopLossMode>('atr_buffer');
  const [minStopPips, setMinStopPips] = useState<number>(() => loadAnalyzerRules().minStopPips);
  const [analyzerSubTab, setAnalyzerSubTab] = useState<AnalyzerSubTabId>('output');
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
    void runDeferredUiUpdate(
      'در حال تغییر منبع داده‌های داشبورد...',
      next.kind === 'run' ? 'بارگذاری اجرای بک‌تست انتخاب‌شده...' : 'بازگشت به اسنپ‌شات زندهٔ چارت...',
      () => {
        setDataSourceState(next);
        persistDashboardSource(next);
        if (next.kind === 'run') {
          setScopeMode('raw_unfiltered');
        }
        if (changed) {
          setAutoSmartPaused(false);
        }
      }
    );
  };

  const refreshRunsList = async (selectNewRunId?: string) => {
    try {
      const runs = await backtestApi.listRuns();
      runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
      setStoredRuns(runs);
      if (
        selectNewRunId
      ) {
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

  const pollingStoredRuns = shouldPollStoredRuns(
    activeTab,
    storedRuns,
    backtestLiveStatus?.running ? '__in_tab__' : null,
  );

  useEffect(() => {
    if (!pollingStoredRuns) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const runs = await backtestApi.listRuns();
        if (cancelled) return;
        runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
        setStoredRuns(runs);
      } catch {
        // Keep current list on transient polling errors.
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pollingStoredRuns]);

  const effectiveBacktestLiveStatus: BacktestRunLiveStatus | null = useMemo(() => {
    if (backtestLiveStatus?.running) return backtestLiveStatus;
    const ext = findExternalRunningJobs(storedRuns, null)[0];
    if (!ext) return null;
    const span = Math.max(1, ext.toMs - ext.fromMs);
    const doneMs = Math.max(0, (ext.completedUntilMs ?? ext.fromMs) - ext.fromMs);
    const pct = Math.max(0, Math.min(99, Math.round((doneMs / span) * 100)));
    const chunkText =
      ext.chunksTotal && ext.chunksTotal > 0 ? `تکه ${ext.chunksDone ?? 0}/${ext.chunksTotal}` : '';
    return {
      running: true,
      external: true,
      symbol: ext.symbol,
      pct,
      chunkText,
      stageText: formatExternalRunSummary(ext),
      savedCount: ext.tradesCount,
      onPause: () => {},
      onCancel: () => {},
    };
  }, [backtestLiveStatus, storedRuns]);

  const activateSymbol = useCallback((nextSym: string) => {
    if (!nextSym) return;
    const hydrated = resolveBasketHydrationOnSymbolChange(
      nextSym,
      basketOwnerSymbolRef.current
    );
    if (hydrated) {
      basketOwnerSymbolRef.current = hydrated.nextOwnerSymbol;
      basketSourceRef.current = hydrated.basketRules.length > 0 ? 'manual' : 'auto';
      setBasketOwnerSymbol(hydrated.nextOwnerSymbol);
      setBasketRulesState(hydrated.basketRules);
      setZoneSourcesState(hydrated.zoneSources);
      setBasketOverrideModeState(hydrated.basketOverrideMode);
      setAnalyzerFilter(hydrated.analyzerFilter);
      setTablesUseActiveFilter(hydrated.tablesUseActiveFilter);
      setAutoSmartPaused(false);
      setFilterResetSeq((n) => n + 1);
    }
    setLockedAnalyzerZoneScope(null);
    selectedSymbolRef.current = nextSym;
    setSelectedSymbol(nextSym);
  }, []);

  const reloadFromDatabase = async (symOverride?: string, isCancelled?: () => boolean) => {
    const taskId = `db_reload_${++busySeqRef.current}`;
    const isRunMode = dataSource.kind === 'run';
    const matchedRunMeta = isRunMode
      ? storedRuns.find((r) => r.id === dataSource.runId)
      : undefined;
    busy.beginBusy({
      id: taskId,
      titleFa: isRunMode
        ? 'در حال بارگذاری بک‌تست ذخیره‌شده...'
        : 'در حال بارگذاری داده‌های چارت زنده...',
      detailFa: isRunMode
        ? matchedRunMeta
          ? `${matchedRunMeta.symbol} — خواندن معاملات ذخیره‌شده...`
          : 'خواندن معاملات ذخیره‌شده...'
        : symOverride
          ? `نماد: ${symOverride}`
          : 'دریافت آخرین وضعیت...',
    });
    try {
      const targetSym = symOverride ?? selectedSymbol;
      const runGeneration = isRunMode ? ++labGeneration.current : 0;
      if (isRunMode) setLoadedLab(null);
      const runPromise = isRunMode
        ? backtestApi.getRun(dataSource.runId, { includeCarry: false })
        : null;
      const [syms, scenarios, runs] = await Promise.all([
        fetchFlagProSymbols(),
        fetchSavedScenariosFromDb(),
        backtestApi.listRuns().catch(() => {
          if (!isCancelled?.()) setLabLoadError('فهرست بک‌تست‌ها دریافت نشد. اتصال به بک‌اند را بررسی کنید.');
          return [] as StoredRunSummary[];
        }),
      ]);
      if (isCancelled?.()) return;
      runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
      setStoredSymbols(syms);
      setSavedScenarios(scenarios);
      setStoredRuns(runs);

      if (isRunMode && runPromise) {
        try {
          const run = await runPromise;
          if (isCancelled?.() || runGeneration !== labGeneration.current) return;
          const urlOverride = resolveRequestedSymbolOnRunLoad(pendingUrlSymbolRef.current, run.symbol);
          pendingUrlSymbolRef.current = '';
          if (urlOverride.useLiveForSymbol) {
            setDataSourceState({ kind: 'live' });
            persistDashboardSource({ kind: 'live' });
            activateSymbol(urlOverride.useLiveForSymbol);
            const urlSnap = await fetchFlagProSnapshotFromDb(urlOverride.useLiveForSymbol);
            if (isCancelled?.()) return;
            if (urlSnap) {
              setSnapshot(urlSnap);
              setSyncPulseAt(Date.now());
            }
            return;
          }
          const loadedSnapshot = runToSnapshot(run);
          setLabLoadError('');
          setLoadedLab({ run, snapshot: loadedSnapshot, generation: runGeneration });
          setSnapshot(loadedSnapshot);
          activateSymbol(run.symbol);
          setScopeMode('raw_unfiltered');
          setSyncPulseAt(Date.now());
          return;
        } catch {
          if (isCancelled?.()) return;
          setLabLoadError('بارگذاری بک‌تست ناموفق بود. اجرای دیگری انتخاب کنید یا دوباره تلاش کنید.');
          setDataSource({ kind: 'live' });
        }
      }
      pendingUrlSymbolRef.current = '';

      const snap = await fetchFlagProSnapshotFromDb(targetSym || undefined);
      if (isCancelled?.()) return;
      if (snap) {
        setSnapshot(snap);
        if (!targetSym && !selectedSymbolRef.current) activateSymbol(snap.symbol);
        setSyncPulseAt(Date.now());
      }
    } finally {
      busy.endBusy(taskId);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLabLoading(true);
    void reloadFromDatabase(
      selectedSymbolRef.current || initialSymbol,
      () => cancelled
    ).catch(() => {
      if (!cancelled) setLabLoadError('دریافت اطلاعات داشبورد ناموفق بود.');
    }).finally(() => { if (!cancelled) setLabLoading(false); });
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
      sizingMode,
      riskPerTradeUsd,
      pipValuePerStdLot,
      commissionPerLot,
      swapBuyPerLotPerNight,
      swapSellPerLotPerNight,
      exitModel,
      slModeOverride,
      minStopPips,
    }),
    [startingBalance, lotSize, sizingMode, riskPerTradeUsd, pipValuePerStdLot, commissionPerLot, swapBuyPerLotPerNight, swapSellPerLotPerNight, exitModel, slModeOverride, minStopPips]
  );

  const handleMinStopPipsChange = useCallback((nextVal: number) => {
    const clean = Number.isFinite(nextVal) ? Math.max(0, nextVal) : 0;
    setMinStopPips(clean);
    const cur = loadAnalyzerRules();
    saveAnalyzerRules({ ...cur, minStopPips: clean });
  }, []);

  const [excludeSimpleFlags, setExcludeSimpleFlags] = useState<boolean>(
    () => Boolean(loadAnalyzerRules().excludeSimpleFlags)
  );

  const unmaskedRawPool: SimulatedTradeSetup[] = useMemo(() => {
    if (!rawSnapshot) return [];
    const pool =
      rawSnapshot.allEvaluatedTrades && rawSnapshot.allEvaluatedTrades.length > 0
        ? rawSnapshot.allEvaluatedTrades
        : rawSnapshot.trades || [];
    return excludeSimpleFlags ? pool.filter((t) => !isUnidentifiedSimpleFlag(t)) : pool;
  }, [rawSnapshot, excludeSimpleFlags]);

  const lockboxPartition = useMemo(() => {
    if (!rawSnapshotPartition || !rawSnapshot) return null;
    if (!excludeSimpleFlags) return rawSnapshotPartition;
    return partitionBacktestLockboxPool({
      pool: unmaskedRawPool,
      minTimeMs: rawSnapshot.minTimeMs,
      maxTimeMs: rawSnapshot.maxTimeMs,
    });
  }, [rawSnapshotPartition, rawSnapshot, excludeSimpleFlags, unmaskedRawPool]);

  const activeRunSpanInfo = useMemo(() => {
    if (!lockboxPartition || !rawSnapshot) return null;
    return {
      minTimeMs: rawSnapshot.minTimeMs,
      cutoffMs: lockboxPartition.cutoffMs,
      maxTimeMs: rawSnapshot.maxTimeMs,
      devCount: lockboxPartition.devPool.length,
      vaultCount: lockboxPartition.vaultPool.length,
      purgedCount: lockboxPartition.purgedBoundaryCount,
    };
  }, [lockboxPartition, rawSnapshot]);

  const rawPool: SimulatedTradeSetup[] = useMemo(() => {
    if (!snapshot) return [];
    const pool =
      snapshot.allEvaluatedTrades && snapshot.allEvaluatedTrades.length > 0
        ? snapshot.allEvaluatedTrades
        : snapshot.trades || [];
    return excludeSimpleFlags ? pool.filter((t) => !isUnidentifiedSimpleFlag(t)) : pool;
  }, [snapshot, excludeSimpleFlags]);

  const currentBasketSig = useMemo(() => JSON.stringify(basketRules), [basketRules]);
  const lockboxRevealed = revealedLockboxBasketSig !== null;
  const basketModifiedAfterReveal =
    revealedLockboxBasketSig !== null && revealedLockboxBasketSig !== currentBasketSig;

  const lockboxReport: LockboxUiReport | null = useMemo(() => {
    if (!lockboxRevealed || !lockboxPartition || !rawSnapshot || !analyzerFilter) return null;
    return evaluateBasketOnLockbox({
      vaultPool: lockboxPartition.vaultPool,
      cutoffMs: lockboxPartition.cutoffMs,
      maxTimeMs: rawSnapshot.maxTimeMs,
      moneyCfg,
      zoneFilter: analyzerFilter,
      usePerRuleModels: basketOverrideMode === 'per_rule',
      visibleTradesCount: lockboxPartition.devPool.length,
      purgedBoundaryCount: lockboxPartition.purgedBoundaryCount,
    });
  }, [
    lockboxRevealed,
    lockboxPartition,
    rawSnapshot,
    analyzerFilter,
    moneyCfg,
    basketOverrideMode,
  ]);

  const handleToggleLockbox = (next: boolean) => {
    void runDeferredUiUpdate(
      next
        ? 'در حال قفل‌سازی ۲۰٪ پایانی و پاک‌سازی مرزی...'
        : 'در حال بازگرداندن کل بازهٔ بک‌تست...',
      next ? 'مخفی‌سازی ۲۰٪ آخر از همهٔ تب‌های داشبورد' : 'نمایش مجدد ۱۰۰٪ داده‌ها',
      () => {
        setLockboxEnabled(next);
        saveLockboxEnabled(next);
        setRevealedLockboxBasketSig(null);
        if (!next && rawSnapshot && rawSnapshot.maxTimeMs > rawSnapshot.minTimeMs && typeof window !== 'undefined' && window.localStorage) {
          recordVaultExposure({
            storage: window.localStorage,
            entry: {
              sourceMarket: String(labSource?.run.meta?.sourceMarket || 'mt5'),
              symbol: rawSnapshot.symbol || selectedSymbol,
              runId: dataSource.kind === 'run' ? dataSource.runId : 'unknown',
              rangeStartMs: rawSnapshot.minTimeMs,
              rangeEndMs: rawSnapshot.maxTimeMs + 1,
              reason: 'unlocked_view',
              recordedAtMs: Date.now(),
              versionId: null,
            },
          });
        }
      }
    );
  };

  const handleRevealLockbox = () => {
    if (basketRules.length === 0) return;
    setRevealedLockboxBasketSig(currentBasketSig);
    if (rawSnapshot && rawSnapshot.maxTimeMs > rawSnapshot.minTimeMs && typeof window !== 'undefined' && window.localStorage) {
      refreshExposure();
      recordVaultExposure({
        storage: window.localStorage,
        entry: {
          sourceMarket: String(labSource?.run.meta?.sourceMarket || 'mt5'),
          symbol: rawSnapshot.symbol || selectedSymbol,
          runId: dataSource.kind === 'run' ? dataSource.runId : 'unknown',
          rangeStartMs: rawSnapshot.minTimeMs,
          rangeEndMs: rawSnapshot.maxTimeMs + 1,
          reason: 'legacy_reveal',
          recordedAtMs: Date.now(),
          versionId: null,
        },
      });
    }
  };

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

    return resolveHeaderActiveSetups({
      pool: base,
      analyzerFilter,
      excludeH4Plus: loadAnalyzerRules().excludeH4Plus,
    });
  }, [
    snapshot,
    isRunSource,
    scopeMode,
    rawPool,
    analyzerFilter,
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

  const stagnationStats: StagnationMonthlyStats = useMemo(
    () =>
      computeStagnationStats(
        sim.evaluatedTrades,
        snapshot?.minTimeMs ?? 0,
        snapshot?.maxTimeMs ?? 0
      ),
    [sim.evaluatedTrades, snapshot?.minTimeMs, snapshot?.maxTimeMs]
  );

  // Pool for the validation lab: rawPool plus the owner's excludeH4Plus rule.
  const baseValidationPool = useMemo(() => {
    const freshRules = loadAnalyzerRules();
    return freshRules.excludeH4Plus
      ? rawPool.filter((t) => !['H4', 'D1', 'W1'].includes(t.tfTag ?? ''))
      : rawPool;
  }, [rawPool]);

  // Cache of the last validation-lab run so switching tabs restores results instantly (V-07).
  const validationRunKey = `${dataSource.kind === 'run' ? dataSource.runId : ''}|${rawSnapshot?.symbol || ''}|lb:${lockboxEnabled && isRunSource ? '20' : '0'}`;
  const [validationCachedResult, setValidationCachedResult] = useState<ValidationCachedResult | null>(null);
  const [truthAuditCachedResult, setTruthAuditCachedResult] = useState<import('./truthAuditEngine').FullTruthAuditResult | null>(null);
  const [subChainsCachedResult, setSubChainsCachedResult] = useState<RecurringSubChainHit[] | null>(null);
  const [discoveryCachedResult, setDiscoveryCachedResult] = useState<import('./setupDiscoveryEngine').SetupDiscoveryResult | null>(null);
  const [monthlyScreenerCachedResult, setMonthlyScreenerCachedResult] = useState<MonthlyScreenerResult | null>(null);
  const [monthlyScreenerVaultReport, setMonthlyScreenerVaultReport] = useState<MonthlyScreenerVaultReport | null>(null);
  const [monthlyScreenerSelectedIds, setMonthlyScreenerSelectedIds] = useState<string[]>([]);
  const [monthlyScreenerVaultRevealed, setMonthlyScreenerVaultRevealed] = useState<boolean>(false);
  const [monthlyScreenerModifiedAfterReveal, setMonthlyScreenerModifiedAfterReveal] = useState<boolean>(false);
  useEffect(() => {
    setValidationCachedResult(null);
    setTruthAuditCachedResult(null);
    setSubChainsCachedResult(null);
    setDiscoveryCachedResult(null);
    setMonthlyScreenerCachedResult(null);
    setMonthlyScreenerVaultReport(null);
    setMonthlyScreenerSelectedIds([]);
    setMonthlyScreenerVaultRevealed(false);
    setMonthlyScreenerModifiedAfterReveal(false);
    setRevealedLockboxBasketSig(null);
  }, [validationRunKey]);

  const rawLeaderboardSim = useMemo(
    () => computePortfolioSimulation(rawPool, moneyCfg),
    [rawPool, moneyCfg]
  );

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

  const breakdowns = useMemo(
    () => buildPeriodBreakdowns(sim.evaluatedTrades),
    [sim.evaluatedTrades]
  );

  const previewEvaluatedRowsOnChart = async (rows: EvaluatedMoneyTrade[], label?: string) => {
    if (rows.length === 0) {
      notify('معامله‌ای برای نمایش وجود ندارد.');
      return;
    }
    const taskId = `preview_chart_${++busySeqRef.current}`;
    busy.beginBusy({
      id: taskId,
      titleFa: 'در حال آماده‌سازی معاملات برای نمایش روی چارت...',
      detailFa: label ? `${rows.length} معامله (${label})` : `${rows.length} معامله`,
    });
    await yieldForPaint();
    try {
      const open = await isChartTabOpen();
      if (!open) {
        notify('تب چارت باز نیست');
        return;
      }
      const boxMap = new Map((rawSnapshot?.boxes ?? []).map((b) => [b.id, b]));
      const tradesPayload = rows.map((row) =>
        toInspectableBacktestTrade(row, boxMap.get(row.setup.boxId), slModeOverride, exitModel)
      );
      sendDashboardCommandToChart({
        type: 'show_journal_trades_on_chart',
        symbol: rawSnapshot?.symbol || '',
        trades: tradesPayload,
      });
      try {
        window.opener?.focus?.();
      } catch {}
      notify(
        label
          ? `${tradesPayload.length} معامله (${label}) روی تب چارت نمایش داده شد (◀ / ▶).`
          : `${tradesPayload.length} معاملهٔ ژورنال روی تب چارت (حالت عادی) نمایش داده شد.`
      );
    } finally {
      busy.endBusy(taskId);
    }
  };

  const handlePreviewTradeIdsOnChart = (
    tradeIds: string[],
    sourceLabel?: string,
    slModeArg?: StopLossMode,
    exitModelArg?: ExitStrategyModel
  ) => {
    const idSet = new Set(tradeIds);
    const matched = unmaskedRawPool.filter((t) => idSet.has(t.id));
    if (matched.length === 0) {
      notify('معامله‌ای مطابق این ردیف برای نمایش روی چارت یافت نشد.');
      return;
    }
    const useBasketModels = !slModeArg && !exitModelArg && Boolean(analyzerFilter);
    const taskId = `preview_ids_${++busySeqRef.current}`;
    busy.beginBusy({
      id: taskId,
      titleFa: 'در حال شبیه‌سازی و آماده‌سازی معاملات روی چارت...',
      detailFa: sourceLabel ? `${matched.length} معامله (${sourceLabel})` : `${matched.length} معامله`,
    });
    void (async () => {
      try {
        await yieldForPaint();
        const previewSim = computePortfolioSimulation(matched, {
          ...moneyCfg,
          ...(slModeArg ? { slModeOverride: slModeArg } : {}),
          ...(exitModelArg ? { exitModel: exitModelArg } : {}),
          zoneFilter: useBasketModels ? analyzerFilter : null,
          usePerRuleModels: useBasketModels ? basketOverrideMode === 'per_rule' : false,
        });
        await previewEvaluatedRowsOnChart(previewSim.evaluatedTrades, sourceLabel);
      } finally {
        busy.endBusy(taskId);
      }
    })();
  };

  const handleAddRulesToBasketWithPriority = (rules: ZoneFilterRule[]) => {
    if (rules.length === 0) return;
    const summaryLabel =
      rules.length === 1
        ? rules[0].label ?? rules[0].id
        : `${rules.length} قانون انتخابی`;
    void runDeferredUiUpdate(
      'در حال افزودن قوانین به سبد و بازمحاسبهٔ داشبورد...',
      summaryLabel,
      () => {
        basketSourceRef.current = 'manual';
        let nextRules = basketRules;
        for (const rule of rules) {
          nextRules = upsertRuleSortedBySpecificity(nextRules, rule);
        }
        setBasketRulesState(nextRules);
        setBasketOverrideModeState('per_rule');
        const nextSources: Record<string, ZoneSourceTag[]> = { ...zoneSources };
        for (const rule of rules) {
          const srcTag: ZoneSourceTag = {
            label: rule.label ?? 'قانون پیشنهادی',
            hoursIran: describeHoursFa(rule.allowedHours),
          };
          for (const zk of rule.selectedZoneKeys) {
            nextSources[zk] = [...(nextSources[zk] ?? []), srcTag];
          }
        }
        setZoneSourcesState(nextSources);
        const nextFilter = filterFromBasketRules(nextRules);
        setAnalyzerFilter(nextFilter);
        setTablesUseActiveFilter(true);
        if (nextFilter) {
          const lock = buildZoneLockFromSelection({
            filter: nextFilter,
            exitModel: rules[rules.length - 1]?.exitModel ?? exitModel,
            nowMs: Date.now(),
            sourceLabel: nextRules.map((r) => r.label).filter(Boolean).join(' + '),
          });
          if (lock) void handleApplyZoneLockToChart(lock);
        }
        notify(
          rules.length === 1
            ? `قانون «${rules[0].label ?? rules[0].id}» به سبد و چارت اضافه شد.`
            : `${rules.length} قانون انتخابی به سبد و چارت اضافه شد.`
        );
      }
    );
  };

  const handleAddRuleToBasketWithPriority = (rule: ZoneFilterRule) => {
    handleAddRulesToBasketWithPriority([rule]);
  };

  const handleManualSlModeChange = (nextSl: StopLossMode) => {
    void runDeferredUiUpdate(
      'در حال تغییر مدل استاپ و بازمحاسبهٔ کل آمار...',
      `مدل جدید: ${nextSl}`,
      () => {
        setSlModeOverride(nextSl);
        if (basketRules.length > 0) {
          setBasketOverrideMode('global_override');
        }
      }
    );
  };

  const handleManualExitModelChange = (nextExit: ExitStrategyModel) => {
    void runDeferredUiUpdate(
      'در حال تغییر مدل خروج و بازمحاسبهٔ کل آمار...',
      `مدل جدید: ${nextExit}`,
      () => {
        setExitModel(nextExit);
        if (basketRules.length > 0) {
          setBasketOverrideMode('global_override');
        }
      }
    );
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

    const activeRun =
      dataSource.kind === 'run'
        ? storedRuns.find((r) => r.id === dataSource.runId)
        : undefined;
    const isRunFiveMin =
      activeRun?.stepSec === 300 || snapshot?.activeSettings?.entryTimeframe === '5m';

    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: {
        zoneLock: chartLock,
        exitModel: resolvedModels.exitModel,
        minStopPips,
        ...(isRunSource ? { entryTimeframe: isRunFiveMin ? '5m' : '1m' } : {}),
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
          item.setup.entryContext?.summaryFa || '',
          item.setup.entryContext?.launchedFromHtfRole || '',
          item.setup.entryContext?.opposingWallRole || '',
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
        onSelectTab={(tab) => {
          if (tab === activeTab) return;
          void runDeferredUiUpdate(
            'در حال بازکردن و آماده‌سازی تب...',
            'بارگذاری نمودارها و جداول این بخش...',
            () => setActiveTab(tab)
          );
        }}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        syncPulseAt={syncPulseAt}
      />

      {/* Main Content Workspace */}
      <main ref={dashboardMain} className="flex-1 min-w-0 h-full overflow-y-auto p-2.5 space-y-2">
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
          onChangeScopeMode={(nextScope) => {
            void runDeferredUiUpdate(
              'در حال تغییر محدودهٔ معاملات داشبورد...',
              'بازمحاسبهٔ آمار و جدول‌ها...',
              () => setScopeMode(nextScope)
            );
          }}
          rawPoolCount={rawPool.length}
          activeSetupsCount={activeSetups.length}
          onReloadFromDb={() => void reloadFromDatabase()}
          backtestLiveStatus={effectiveBacktestLiveStatus}
          onJumpToBacktest={() => setActiveTab('backtest')}
          analyzerFilter={analyzerFilter}
          onClearAnalyzerFilter={() => {
            void runDeferredUiUpdate(
              'در حال پاک‌سازی فیلتر و بازمحاسبهٔ کل معاملات...',
              'بروزرسانی همهٔ جداول و نمودارها...',
              () => {
                basketSourceRef.current = 'manual';
                setAnalyzerFilter(null);
                setBasketRulesState([]);
                setZoneSourcesState({});
                setBasketOverrideModeState('per_rule');
                setTablesUseActiveFilter(false);
                setAutoSmartPaused(true);
                setFilterResetSeq((n) => n + 1);
                setLockedAnalyzerZoneScope(null);
              }
            );
          }}
          startingBalance={startingBalance}
          onChangeStartingBalance={setStartingBalance}
          lotSize={lotSize}
          onChangeLotSize={setLotSize}
          sizingMode={sizingMode}
          onChangeSizingMode={(nextMode) => {
            void runDeferredUiUpdate(
              'در حال تغییر نحوهٔ محاسبهٔ حجم (لات/ریسک ثابت)...',
              'بازمحاسبهٔ سود، افت سرمایه و جداول...',
              () => setSizingMode(nextMode)
            );
          }}
          riskPerTradeUsd={riskPerTradeUsd}
          onChangeRiskPerTradeUsd={setRiskPerTradeUsd}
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
            defaultSymbol={selectedSymbol || snapshot?.symbol || 'XAUUSD'}
            knownSymbol={snapshot?.symbol}
            knownPointSize={snapshot?.pointSize}
            knownDigits={snapshot?.digits}
            storedRuns={storedRuns}
            activeRunId={dataSource.kind === 'run' ? dataSource.runId : null}
            onSymbolChange={(nextSym) => {
              const clean = nextSym.trim().toUpperCase();
              if (!clean) return;
              activateSymbol(clean);
              if (dataSource.kind === 'run' && snapshot?.symbol?.toUpperCase() !== clean) {
                setDataSource({ kind: 'live' });
              } else {
                void reloadFromDatabase(clean);
              }
            }}
            onSelectRun={(runId) => {
              void runDeferredUiUpdate(
                'در حال بازکردن اجرای بک‌تست...',
                'انتقال به جدول تحلیل گره‌ها و دهانه...',
                () => {
                  setDataSource({ kind: 'run', runId });
                  setActiveTab('kings');
                }
              );
            }}
            onRunsChanged={refreshRunsList}
            onNotify={notify}
            onRunStatusChange={setBacktestLiveStatus}
            lockboxEnabled={lockboxEnabled}
            onToggleLockbox={handleToggleLockbox}
            activeRunSpanInfo={activeRunSpanInfo}
            basketRuleCount={basketRules.length}
            lockboxRevealed={lockboxRevealed}
            basketModifiedAfterReveal={basketModifiedAfterReveal}
            lockboxReport={lockboxReport}
            onRevealLockbox={handleRevealLockbox}
            onPreviewLockboxOnChart={(ids) =>
              handlePreviewTradeIdsOnChart(ids, 'صندوق نهایی ۲۰٪')
            }
          />
        </div>

        {activeTab === 'analyzer' && (
          <BacktestAnalyzerView
            key={selectedSymbol || 'default'}
            trades={rawLeaderboardSim.evaluatedTrades}
            rawSetups={rawPool}
            moneyCfg={moneyCfg}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            activeFilter={analyzerFilter}
            autoSmartPaused={autoSmartPaused}
            onResumeAutoSmart={() => setAutoSmartPaused(false)}
            onPauseAutoSmart={() => setAutoSmartPaused(true)}
            filterResetSeq={filterResetSeq}
            onApplyToDashboard={(f) => {
              void runDeferredUiUpdate(
                'در حال اعمال سبد و بازمحاسبهٔ کل داشبورد...',
                'بروزرسانی منحنی رشد، KPI و جدول‌ها...',
                () => {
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
                }
              );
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
            onExcludeSimpleFlagsChange={setExcludeSimpleFlags}
            minSample={analyzerMinSample}
            onMinSampleChange={setAnalyzerMinSample}
            subTab={analyzerSubTab}
            onSubTabChange={setAnalyzerSubTab}
            basketRules={basketRules}
            onBasketRulesChange={setBasketRules}
            zoneSources={zoneSources}
            onZoneSourcesChange={setZoneSources}
            basketOverrideMode={basketOverrideMode}
            onBasketOverrideModeChange={setBasketOverrideMode}
            lockedZoneScope={lockedAnalyzerZoneScope}
            onClearLockedZoneScope={() => setLockedAnalyzerZoneScope(null)}
          />
        )}

        {activeTab === 'equity' && (
          <DashboardEquityTab
            curve={sim.curve}
            stagnationStats={stagnationStats}
            startingBalance={startingBalance}
            showDrawdown={showDrawdown}
            onToggleShowDrawdown={setShowDrawdown}
            equityDateSpan={equityDateSpan}
            savedScenarios={savedScenarios}
            newScenarioName={newScenarioName}
            onChangeNewScenarioName={setNewScenarioName}
            onSaveScenario={() => void handleSaveCurrentScenario()}
            onApplyScenario={(sc) => {
              void runDeferredUiUpdate(
                'در حال اعمال سناریو روی داشبورد و چارت...',
                sc.name,
                () => {
                  sendDashboardCommandToChart({
                    type: 'apply_settings_to_chart',
                    settingsPatch: sc.settingsPatch,
                  });
                  const hydrated = extractDashboardBasketFromScenario(sc);
                  if (hydrated.slModeOverride) setSlModeOverride(hydrated.slModeOverride);
                  if (hydrated.exitModel) setExitModel(hydrated.exitModel);
                  if (hydrated.minStopPips !== undefined) handleMinStopPipsChange(hydrated.minStopPips);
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
                }
              );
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

        {activeTab === 'truth_scan' && (
          <DashboardTruthScanTab
            pool={baseValidationPool}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            moneyCfg={moneyCfg}
            excludeH4Plus={loadAnalyzerRules().excludeH4Plus}
            cachedTruthAudit={truthAuditCachedResult}
            onSaveTruthAudit={setTruthAuditCachedResult}
            cachedSubChains={subChainsCachedResult}
            onSaveSubChains={setSubChainsCachedResult}
            cachedDiscovery={discoveryCachedResult}
            onSaveDiscovery={setDiscoveryCachedResult}
            onAddRuleToBasket={handleAddRuleToBasketWithPriority}
            onAddRulesToBasket={handleAddRulesToBasketWithPriority}
            onPreviewTradesOnChart={handlePreviewTradeIdsOnChart}
            onApplyTruthBasketRules={(rules) => {
              void runDeferredUiUpdate(
                'در حال اعمال بازمانده‌های اسکن حقیقت‌سنج روی سبد...',
                `${rules.length} قانون تاییدشده`,
                () => {
                  basketSourceRef.current = 'manual';
                  let ordered: ZoneFilterRule[] = [];
                  for (const r of rules) ordered = upsertRuleSortedBySpecificity(ordered, r);
                  setBasketRulesState(ordered);
                  setBasketOverrideModeState('per_rule');
                  const nextSources: Record<string, ZoneSourceTag[]> = {};
                  for (const rule of ordered) {
                    const srcTag: ZoneSourceTag = {
                      label: rule.label ?? 'بازماندهٔ اسکن حقیقت‌سنج',
                      hoursIran: describeHoursFa(rule.allowedHours),
                    };
                    for (const zk of rule.selectedZoneKeys) {
                      nextSources[zk] = [...(nextSources[zk] ?? []), srcTag];
                    }
                  }
                  setZoneSourcesState(nextSources);
                  setAnalyzerFilter(filterFromBasketRules(ordered));
                  setTablesUseActiveFilter(true);
                  notify(`سبد از ${ordered.length} بازماندهٔ تاییدشدهٔ اسکن حقیقت‌سنج ساخته و اعمال شد.`);
                }
              );
            }}
          />
        )}

        {(labVisited || activeTab === 'pattern_lab') && (
          <div hidden={activeTab!=='pattern_lab'} data-exposure-revision={exposureRevision}>
          <DashboardPatternLabTab key={labSource?.generation??'live'}
            runs={storedRuns} loading={labLoading} loadError={labLoadError}
            onChooseRun={runId => { setLabLoadError(''); setDataSource({kind:'run',runId}); }}
            onOpenBacktest={() => setActiveTab('backtest')}
            liveContext={{
            runId:labSource?.run.id??null,runName:labSource?.run.id??selectedSymbol,
            symbol:rawSnapshot?.symbol||selectedSymbol,isRunSource:!!labSource,
            sourceMarket:String(labSource?.run.meta?.sourceMarket || 'mt5'),
            minTimeMs:rawSnapshot?.minTimeMs??0,maxTimeMs:(labData?.split.cutoffMs??1)-1,
            vaultEndMs:labData?.split.exclusiveEndMs??0,
            sourceCheck:labData?.check,lockboxEnabled,
            exposureStatus:labData && rawSnapshot ? checkVaultExposure({storage:labStorage,
              sourceMarket:String(labSource?.run.meta?.sourceMarket || 'mt5'),symbol:rawSnapshot.symbol,
              rangeStartMs:labData.split.cutoffMs,rangeEndMs:labData.split.exclusiveEndMs}).status:'unknown',
            moneyCfg,devTrades:labData?.split.devDataset.rows??[],
            readVaultTrades:labData?()=>labData.split.vaultRows:undefined,
            onNotify:notify,onExposure:refreshExposure,
            onPreview:handlePreviewTradeIdsOnChart,globalOverride:basketOverrideMode==='global_override',
            saveScenario:async (scenario)=>{
              const expected = extractDashboardBasketFromScenario(scenario);
              if (!expected.basketRules.length ||
                  expected.basketRules.length !== scenario.settingsPatch?.zoneLock?.rules?.length ||
                  expected.basketRules.some(rule => !rule.patternRule || !rule.patternRisk)) {
                throw new Error('قوانین یا سقف ریسک سبد ناقص است. سناریو ذخیره نشد.');
              }
              if(!labSource || !await saveScenarioToDb(scenario)) throw new Error('ذخیرهٔ سناریو انجام نشد.');
              const saved=await fetchSavedScenariosFromDb();
              setSavedScenarios(saved);
              const restored=saved.find(item=>item.id===scenario.id);
              if(!restored || canonicalJson(extractDashboardBasketFromScenario(restored)) !== canonicalJson(expected))
                throw new Error('تطابق نسخهٔ ذخیره‌شده با قوانین و ریسک سبد تأیید نشد.');
              notify('سناریوی پژوهشی جداگانه ذخیره شد. سبد فعال تغییر نکرد.');
            },
          }}/>
          </div>
        )}

        {activeTab === 'monthly_screener' && (
          <DashboardMonthlyScreenerTab
            key={validationRunKey}
            rawPool={unmaskedRawPool}
            minTimeMs={rawSnapshot?.minTimeMs}
            maxTimeMs={rawSnapshot?.maxTimeMs}
            moneyCfg={moneyCfg}
            excludeH4Plus={loadAnalyzerRules().excludeH4Plus}
            symbol={rawSnapshot?.symbol || selectedSymbol}
            runId={labSource?.run.id ?? 'live'}
            sourceMarket={String(labSource?.run.meta?.sourceMarket || 'mt5')}
            storage={labStorage}
            cachedResult={monthlyScreenerCachedResult}
            onSaveResult={setMonthlyScreenerCachedResult}
            cachedVaultReport={monthlyScreenerVaultReport}
            onSaveVaultReport={setMonthlyScreenerVaultReport}
            cachedSelectedIds={monthlyScreenerSelectedIds}
            onSaveSelectedIds={setMonthlyScreenerSelectedIds}
            cachedVaultRevealed={monthlyScreenerVaultRevealed}
            onSaveVaultRevealed={setMonthlyScreenerVaultRevealed}
            cachedModifiedAfterReveal={monthlyScreenerModifiedAfterReveal}
            onSaveModifiedAfterReveal={setMonthlyScreenerModifiedAfterReveal}
            onAddRulesToBasket={handleAddRulesToBasketWithPriority}
            onPreviewTradesOnChart={handlePreviewTradeIdsOnChart}
            onExposure={refreshExposure}
          />
        )}

        {activeTab === 'validation' && (
          <DashboardValidationTab
            pool={baseValidationPool}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            moneyCfg={moneyCfg}
            excludeH4Plus={loadAnalyzerRules().excludeH4Plus}
            riskThresholds={riskThresholds}
            basketRules={basketRules}
            themeId={themeId}
            cachedResult={validationCachedResult}
            onSaveResult={setValidationCachedResult}
            onPreviewTradesOnChart={handlePreviewTradeIdsOnChart}
            lockboxEnabled={lockboxEnabled}
            activeRunSpanInfo={activeRunSpanInfo}
            lockboxRevealed={lockboxRevealed}
            basketModifiedAfterReveal={basketModifiedAfterReveal}
            lockboxReport={lockboxReport}
            onRevealLockbox={handleRevealLockbox}
            onApplyStableBasketRules={(rules) => {
              if (rules.length === 0) return;
              void runDeferredUiUpdate(
                'در حال اعمال قوانین پایدار روی سبد و چارت...',
                `${rules.length} قانون جدید با بهترین SL/TP اختصاصی`,
                () => {
                  basketSourceRef.current = 'manual';
                  let ordered: ZoneFilterRule[] = [];
                  for (const r of rules) ordered = upsertRuleSortedBySpecificity(ordered, r);
                  setBasketRulesState(ordered);
                  setBasketOverrideModeState('per_rule');
                  const nextSources: Record<string, ZoneSourceTag[]> = {};
                  for (const rule of ordered) {
                    const srcTag: ZoneSourceTag = {
                      label: rule.label ?? 'نواحی و زیرزنجیره‌های پایدار چکاپ',
                      hoursIran: describeHoursFa(rule.allowedHours),
                    };
                    for (const zk of rule.selectedZoneKeys) {
                      nextSources[zk] = [...(nextSources[zk] ?? []), srcTag];
                    }
                  }
                  setZoneSourcesState(nextSources);
                  const nextFilter = filterFromBasketRules(ordered);
                  setAnalyzerFilter(nextFilter);
                  setTablesUseActiveFilter(true);
                  if (nextFilter) {
                    const lock = buildZoneLockFromSelection({
                      filter: nextFilter,
                      exitModel: ordered[0]?.exitModel ?? exitModel,
                      nowMs: Date.now(),
                      sourceLabel: ordered.map((r) => r.label).filter(Boolean).join(' + '),
                    });
                    if (lock) void handleApplyZoneLockToChart(lock);
                  }
                  notify(`سبد با ${ordered.length} قانون پایدار (با بهترین SL/TP اختصاصی) روی سبد و چارت اعمال شد.`);
                }
              );
            }}
            onApplyStableBasket={(rule) => {
              basketSourceRef.current = 'manual';
              const ordered = upsertRuleSortedBySpecificity([], rule);
              setBasketRulesState(ordered);
              setBasketOverrideModeState('per_rule');
              const nextSources: Record<string, ZoneSourceTag[]> = {};
              const srcTag: ZoneSourceTag = {
                label: rule.label ?? 'نواحی پایدار آزمون اعتبارسنجی',
                hoursIran: describeHoursFa(rule.allowedHours),
              };
              for (const zk of rule.selectedZoneKeys) nextSources[zk] = [srcTag];
              setZoneSourcesState(nextSources);
              setAnalyzerFilter(filterFromBasketRules(ordered));
              setTablesUseActiveFilter(true);
              notify(`سبد از ${rule.selectedZoneKeys.length} ناحیهٔ پایدار آزمون اعتبارسنجی ساخته و اعمال شد.`);
            }}
            onSendZonesToSmartAnalyzer={(payload) => {
              setLockedAnalyzerZoneScope(payload);
              setActiveTab('analyzer');
              setAnalyzerSubTab('output');
              notify(`${payload.zoneKeys.length} ناحیهٔ منتخب به فیلتر دستی و سبد منتقل شد.`);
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

        {(activeTab === 'weekly' || activeTab === 'journal') && (
          <DashboardMonitoringTabs
            activeTab={activeTab}
            byWeek={breakdowns.byWeek}
            weeklyTrades={sim.evaluatedTrades}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            weeklySort={tableSorts.weekly}
            onToggleSort={toggleTblSort}
            sortArrow={tblArrow}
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
              const inspectTaskId = `inspect_trade_${++busySeqRef.current}`;
              busy.beginBusy({
                id: inspectTaskId,
                titleFa: 'در حال انتقال معامله و آماده‌سازی پنجرهٔ چارت...',
                detailFa: row.setup.nodeTypeKey || row.setup.conciseRole,
              });
              try {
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
              } finally {
                busy.endBusy(inspectTaskId);
              }
            }}
            onShowAllJournalTrades={(rows) => {
              void previewEvaluatedRowsOnChart(rows);
            }}
          />
        )}
      </main>
    </div>
  );
};
