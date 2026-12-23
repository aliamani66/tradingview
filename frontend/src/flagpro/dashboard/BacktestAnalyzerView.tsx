import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  Filter,
  Layers,
  Lock,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import {
  SimulatedTradeSetup,
  StopLossMode,
  ZoneFilterFields,
  ZoneFilterRule,
  ZoneLockSettings,
} from '../types';
import { buildZoneLockFromSelection } from '../engine/zoneLock';
import {
  computePortfolioSimulation,
  DashboardMoneyConfig,
  EvaluatedMoneyTrade,
  EXIT_STRATEGY_MODELS,
  ExitStrategyModel,
} from './analyticsEngine';
import {
  analyzeBacktestRun,
  AnalyzerRecommendation,
  DEFAULT_MIN_STOP_PIPS,
  loadAnalyzerRules,
  MARKET_SESSION_PRESETS,
  OptimizerGoal,
  OptimizerProfile,
  pickDefaultCategory,
  saveAnalyzerRules,
  STRATEGY_CATEGORY_LABELS_FA,
  STRATEGY_CATEGORY_ORDER,
  StrategyCategories,
  StrategyCategoryId,
  unifyBasketWithBestModels,
  utcHourToIranLabel,
} from './backtestAnalyzer';
import { AnalyzerSubTabId } from './dashboardTypes';
import { describeHoursFa, SL_MODE_SHORT_LABELS_FA } from '../ui/zoneLockSummary';
import { EquityCurveCanvas } from './EquityCurveCanvas';
import { formatWholeDollar } from './dashboardFormat';
import { FpNumberField } from './FpNumberField';
import { useDashboardBusy } from './DashboardLoadingOverlay';
import {
  runAnalyticsApi,
  type RunAnalyzerResponse,
  type RunOverviewParams,
} from './runAnalyticsApi';
import {
  commitAllRiskDrafts,
  commitRiskField,
  DEFAULT_RISK_THRESHOLDS,
  DrawdownLimitUnit,
  RiskNumericField,
  RiskThresholds,
  sanitizeRiskThresholds,
} from './riskClasses';
import {
  EXIT_MODEL_SHORT_LABELS,
  NodeGroupingMode,
  nodeGroupKeyOf,
} from './nodeTypeTable';

export type AnalyzerDashboardFilter = ZoneFilterFields;
export type BasketOverrideMode = 'per_rule' | 'global_override';

export const OPTIMIZER_TRADABLE_TFS = ['M1', 'M5', 'M15', 'H1'] as const;

export interface BacktestAnalyzerViewProps {
  trades: EvaluatedMoneyTrade[];
  rawSetups?: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  minTimeMs?: number;
  maxTimeMs?: number;
  activeFilter: AnalyzerDashboardFilter | null;
  autoSmartPaused?: boolean;
  onResumeAutoSmart?: () => void;
  onApplyToDashboard: (filter: AnalyzerDashboardFilter | null) => void;
  onSyncFilter?: (filter: AnalyzerDashboardFilter | null) => void;
  onChangeExitModel?: (model: ExitStrategyModel) => void;
  onChangeSlMode?: (mode: StopLossMode) => void;
  onApplyToChart?: (lock: ZoneLockSettings) => void;
  /** Called with the sanitized limits each time they are saved, so the dashboard badges follow without a reload. */
  onRiskThresholdsChange?: (risk: RiskThresholds) => void;
  onNotify: (msg: string) => void;
  basketRules?: ZoneFilterRule[];
  onBasketRulesChange?: (next: ZoneFilterRule[]) => void;
  zoneSources?: Record<string, ZoneSourceTag[]>;
  onZoneSourcesChange?: (next: Record<string, ZoneSourceTag[]>) => void;
  basketOverrideMode?: BasketOverrideMode;
  onBasketOverrideModeChange?: (mode: BasketOverrideMode) => void;
  minStopPips?: number;
  onMinStopPipsChange?: (val: number) => void;
  onExcludeSimpleFlagsChange?: (val: boolean) => void;
  minSample?: number;
  onMinSampleChange?: (val: number) => void;
  subTab?: AnalyzerSubTabId;
  onSubTabChange?: (tab: AnalyzerSubTabId) => void;
  filterResetSeq?: number;
  onPauseAutoSmart?: () => void;
  lockedZoneScope?: LockedAnalyzerZoneScope | null;
  onClearLockedZoneScope?: () => void;
  /** Optional server-mode run identifier & params (`N-45`): avoids local simulation over raw trades. */
  remoteRunId?: string | null;
  remoteCommonParams?: RunOverviewParams | null;
}

export interface LockedAnalyzerZoneScope {
  zoneKeys: string[];
  grouping: NodeGroupingMode;
  sourceLabel: string;
}

/** Pure: null/empty scope returns the input array untouched, else keeps only setups whose group key is locked. */
export function filterRawSetupsByLockedScope(
  setups: SimulatedTradeSetup[],
  lockedZoneScope: LockedAnalyzerZoneScope | null | undefined
): SimulatedTradeSetup[] {
  if (!lockedZoneScope || lockedZoneScope.zoneKeys.length === 0) return setups;
  const allowed = new Set(lockedZoneScope.zoneKeys);
  return setups.filter((s) => allowed.has(nodeGroupKeyOf(s, lockedZoneScope.grouping)));
}

const ALL_TF_TAGS = ['W1', 'D1', 'H4', 'H1', 'M15', 'M5', 'M1'];
const MACRO_TF_TAGS = new Set(['H4', 'D1', 'W1']);

export function buildDefaultLocalFilterState(excludeH4Plus: boolean): {
  enabledTfs: string[];
  enabledHours: number[];
  sideFilter: 'ALL';
  selectedZoneKeys: string[];
  grouping: NodeGroupingMode;
} {
  return {
    enabledTfs: excludeH4Plus
      ? ALL_TF_TAGS.filter((tf) => !MACRO_TF_TAGS.has(tf))
      : [...ALL_TF_TAGS],
    enabledHours: Array.from({ length: 24 }, (_, i) => i),
    sideFilter: 'ALL',
    selectedZoneKeys: [],
    grouping: 'exact',
  };
}

export function computeAnalyzerSyncPayload(params: {
  autoSmartPaused: boolean;
  activeFilter: AnalyzerDashboardFilter | null;
  userTouched: boolean;
  basketRules: ZoneFilterRule[];
  enabledTfs: Set<string>;
  enabledHours: Set<number>;
  sideFilter: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: Set<string>;
  grouping: NodeGroupingMode;
  excludeH4Plus: boolean;
}): { shouldSync: boolean; payload: AnalyzerDashboardFilter | null; sig: string } {
  const {
    autoSmartPaused,
    activeFilter,
    userTouched,
    basketRules,
    enabledTfs,
    enabledHours,
    sideFilter,
    selectedZoneKeys,
    grouping,
    excludeH4Plus,
  } = params;
  if (autoSmartPaused && !activeFilter && !userTouched) {
    return { shouldSync: false, payload: null, sig: 'NULL' };
  }
  const intradayTfCount = ALL_TF_TAGS.filter((tf) => !MACRO_TF_TAGS.has(tf)).length;
  const isDefaultUnfiltered = isAnalyzerStateDefaultUnfiltered({
    basketRuleCount: basketRules.length,
    enabledTfCount: enabledTfs.size,
    allTfCount: ALL_TF_TAGS.length,
    intradayTfCount,
    excludeH4Plus,
    enabledHourCount: enabledHours.size,
    sideFilter,
    selectedZoneCount: selectedZoneKeys.size,
  });
  const payload: AnalyzerDashboardFilter | null = isDefaultUnfiltered
    ? null
    : {
        allowedTfs: Array.from(enabledTfs),
        allowedHours: Array.from(enabledHours),
        side: sideFilter,
        selectedZoneKeys: Array.from(selectedZoneKeys),
        grouping,
        ...(basketRules.length > 0 ? { rules: basketRules } : {}),
      };
  const rulesSig = basketRules
    .map(
      (r, idx) =>
        `${idx}#${r.id}:${r.slMode ?? ''}:${r.exitModel ?? ''}:${(r.profileKeys ?? []).join('+')}:${r.allowedTfs.join(',')}:${r.allowedHours.join(',')}:${r.side}:${r.selectedZoneKeys.join(',')}:${r.grouping}`
    )
    .join(';');
  const sig = payload
    ? `${payload.allowedTfs.join(',')}|${payload.allowedHours.join(',')}|${payload.side}|${payload.selectedZoneKeys.join(',')}|${payload.grouping}|${rulesSig}`
    : 'NULL';
  return { shouldSync: true, payload, sig };
}

export function resolveBasketHeaderModels(params: {
  basketRules: ZoneFilterRule[];
  basketOverrideMode: BasketOverrideMode;
  fallbackSlMode: StopLossMode;
  fallbackExitModel: ExitStrategyModel;
}): { slMode: StopLossMode; exitModel: ExitStrategyModel; isMultiRulePerRule: boolean } {
  const { basketRules, basketOverrideMode, fallbackSlMode, fallbackExitModel } = params;
  if (basketOverrideMode === 'per_rule' && basketRules.length === 1) {
    return {
      slMode: basketRules[0].slMode ?? fallbackSlMode,
      exitModel: basketRules[0].exitModel ?? fallbackExitModel,
      isMultiRulePerRule: false,
    };
  }
  return {
    slMode: fallbackSlMode,
    exitModel: fallbackExitModel,
    isMultiRulePerRule: basketOverrideMode === 'per_rule' && basketRules.length > 1,
  };
}

export function shouldRunChildAutoSmart(params: {
  hasLiftedCategories: boolean;
  autoRunSmart: boolean;
  autoSmartPaused: boolean;
  hasDataset: boolean;
  needsRun: boolean;
}): boolean {
  if (params.hasLiftedCategories || !params.autoRunSmart || params.autoSmartPaused || !params.hasDataset) {
    return false;
  }
  return params.needsRun;
}

export interface SelectedStrategyRef {
  category: StrategyCategoryId;
  rank: number;
  profileKey: string;
}

export function profileSelectionKey(prof: OptimizerProfile): string {
  const sortedZones = prof.selectedZoneKeys.slice().sort().join(',');
  return `${prof.slMode}|${prof.exitModel}|${prof.sessionId}|${prof.side}|${prof.allowedTfs.join(',')}|${sortedZones}`;
}

export function buildAnalyzerEvalSig(params: {
  startingBalance: number;
  lotSize: number;
  pipValuePerStdLot: number;
  commissionPerLot: number;
  minStopPips: number;
  excludeH4Plus: boolean;
  minSample: number;
  maxEqDdCapPct: number;
  maxStagCapDays?: number;
  riskThresholds: RiskThresholds;
  datasetSig: string;
  lockOptimizerModels: boolean;
  slModeOverride?: StopLossMode;
  exitModel: ExitStrategyModel;
}): string {
  return [
    params.startingBalance,
    params.lotSize,
    params.pipValuePerStdLot,
    params.commissionPerLot,
    params.minStopPips,
    params.excludeH4Plus ? 1 : 0,
    params.minSample,
    params.maxEqDdCapPct,
    params.maxStagCapDays ?? 0,
    JSON.stringify(params.riskThresholds),
    params.datasetSig,
    params.lockOptimizerModels ? 1 : 0,
    params.lockOptimizerModels ? params.slModeOverride ?? '' : '',
    params.lockOptimizerModels ? params.exitModel : '',
  ].join('|');
}

export function buildAnalyzerDatasetSig(setups: SimulatedTradeSetup[]): string {
  const n = setups.length;
  if (n === 0) return 'empty';
  const first = setups[0];
  const last = setups[n - 1];
  let closedCount = 0;
  for (let i = 0; i < n; i++) {
    if (setups[i].isClosed) closedCount++;
  }
  return `${n}:${first.id}:${last.id}:${first.entryTimeMs}:${last.entryTimeMs}:${closedCount}`;
}

export function reconcileSelectedStrategy(
  prev: SelectedStrategyRef | null,
  nextCats: StrategyCategories
): SelectedStrategyRef | null {
  if (!prev) return null;
  const list = nextCats[prev.category] ?? [];
  const match = list.find((p) => profileSelectionKey(p) === prev.profileKey);
  if (!match) return null;
  return {
    category: prev.category,
    rank: match.rank,
    profileKey: prev.profileKey,
  };
}

/** Canonical Smart Analyze target category: always risk-first (`low -> medium -> high -> topProfit`), independent of table preview tab. */
export function resolveSmartAnalyzeCategory(cats: StrategyCategories): StrategyCategoryId | null {
  return pickDefaultCategory(cats);
}

export type CapChangeAction =
  | { kind: 'keep_multi_rule' }
  | { kind: 'keep_manual' }
  | { kind: 'keep_single'; nextSelected: SelectedStrategyRef | null }
  | { kind: 'apply_profile'; category: StrategyCategoryId; profile: OptimizerProfile }
  | { kind: 'clear_to_empty' };

/**
 * Reconciles the currently active filter when `categories` is recomputed (e.g. Max EqDD cap change):
 * keeps multi-rule or purely manual baskets intact, while replacing or clearing a single optimizer strategy
 * that no longer meets the new cap so Header KPIs never diverge from the filtered table.
 */
export function resolveCapChangeAction(params: {
  basketRules: ZoneFilterRule[];
  selectedStrategy: SelectedStrategyRef | null;
  nextCategories: StrategyCategories;
}): CapChangeAction {
  const { basketRules, selectedStrategy, nextCategories } = params;
  if (basketRules.length > 1) return { kind: 'keep_multi_rule' };

  const hasSingleOptimizerRule =
    basketRules.length === 1 &&
    (selectedStrategy !== null || (basketRules[0].profileKeys?.length ?? 0) > 0);
  if (!hasSingleOptimizerRule && selectedStrategy === null) {
    return { kind: 'keep_manual' };
  }

  const reconciled = reconcileSelectedStrategy(selectedStrategy, nextCategories);
  if (reconciled) {
    return { kind: 'keep_single', nextSelected: reconciled };
  }

  // If the single basket rule still matches an existing profile in the updated categories, keep it.
  const activeKey = basketRules[0]?.profileKeys?.[0];
  if (activeKey) {
    for (const catId of STRATEGY_CATEGORY_ORDER) {
      const hit = nextCategories[catId].find((p) => profileSelectionKey(p) === activeKey);
      if (hit) {
        return {
          kind: 'keep_single',
          nextSelected: { category: catId, rank: hit.rank, profileKey: activeKey },
        };
      }
    }
  }

  const fallbackCat = resolveSmartAnalyzeCategory(nextCategories);
  const pick = fallbackCat ? nextCategories[fallbackCat].find((p) => !p.accountWiped) : undefined;
  if (fallbackCat && pick) {
    return { kind: 'apply_profile', category: fallbackCat, profile: pick };
  }
  return { kind: 'clear_to_empty' };
}

export interface MergeSelectionInput {
  allowedTfs: string[];
  allowedHours: number[];
  side: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: string[];
  hasSelection: boolean;
}

export interface MergeSelectionResult {
  allowedTfs: string[];
  allowedHours: number[];
  side: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: string[];
}

export function mergeProfilesIntoSelection(
  current: MergeSelectionInput,
  prof: OptimizerProfile
): MergeSelectionResult {
  if (!current.hasSelection && current.selectedZoneKeys.length === 0) {
    return {
      allowedTfs: [...prof.allowedTfs],
      allowedHours: [...prof.allowedHours].sort((a, b) => a - b),
      side: prof.side,
      selectedZoneKeys: [...prof.selectedZoneKeys],
    };
  }
  const tfs = Array.from(new Set([...current.allowedTfs, ...prof.allowedTfs]));
  const hours = Array.from(new Set([...current.allowedHours, ...prof.allowedHours])).sort(
    (a, b) => a - b
  );
  const zones = Array.from(
    new Set([...current.selectedZoneKeys, ...prof.selectedZoneKeys])
  );
  const side: 'ALL' | 'BUY' | 'SELL' =
    current.side === prof.side ? current.side : 'ALL';
  return {
    allowedTfs: tfs,
    allowedHours: hours,
    side,
    selectedZoneKeys: zones,
  };
}

export interface ZoneSourceTag {
  label: string;
  hoursIran: string;
}

export interface SelectionBasketSummary {
  tfs: string[];
  hoursCount: number;
  hoursIranText: string;
  hoursIranChips: string[];
  hoursUtcChips: string[];
  side: 'ALL' | 'BUY' | 'SELL';
  zones: Array<{ key: string; sources: ZoneSourceTag[] }>;
  hasMixedSources: boolean;
}

export function buildSelectionBasketSummary(params: {
  enabledTfs: string[];
  enabledHours: number[];
  side: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: string[];
  zoneSources: Record<string, ZoneSourceTag[]>;
}): SelectionBasketSummary {
  const sortedHours = [...new Set(params.enabledHours)].sort((a, b) => a - b);
  const hoursIranText =
    sortedHours.length === 24
      ? 'کل ۲۴ ساعت شبانه‌روز'
      : sortedHours.length === 0
      ? 'هیچ ساعتی انتخاب نشده'
      : describeHoursFa(sortedHours);
  const hoursIranChips = sortedHours.map((h) => utcHourToIranLabel(h));
  const hoursUtcChips = sortedHours.map((h) => `${String(h).padStart(2, '0')}:00`);

  const distinctSourceHours = new Set<string>();
  const zones = params.selectedZoneKeys.map((key) => {
    const sources = params.zoneSources[key] ?? [];
    for (const s of sources) distinctSourceHours.add(s.hoursIran);
    return { key, sources };
  });

  return {
    tfs: [...params.enabledTfs],
    hoursCount: sortedHours.length,
    hoursIranText,
    hoursIranChips,
    hoursUtcChips,
    side: params.side,
    zones,
    hasMixedSources: distinctSourceHours.size > 1,
  };
}

export function buildRuleFromProfile(
  prof: OptimizerProfile,
  label?: string
): ZoneFilterRule {
  const pKey = profileSelectionKey(prof);
  return {
    id: pKey,
    label: label ?? `رتبه #${prof.rank}`,
    allowedTfs:
      prof.allowedTfs.length > 0 ? [...prof.allowedTfs] : [...OPTIMIZER_TRADABLE_TFS],
    allowedHours: Array.from(new Set(prof.allowedHours)).sort((a, b) => a - b),
    side: prof.side,
    selectedZoneKeys: [...prof.selectedZoneKeys],
    grouping: 'exact',
    slMode: prof.slMode,
    exitModel: prof.exitModel,
    profileKeys: [pKey],
  };
}

function sameSortedStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  for (let i = 0; i < sa.length; i++) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function sameSortedNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  for (let i = 0; i < sa.length; i++) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function sameRuleExecutionDims(a: ZoneFilterRule, b: ZoneFilterRule): boolean {
  return (
    a.slMode === b.slMode &&
    a.exitModel === b.exitModel &&
    a.side === b.side &&
    a.grouping === b.grouping &&
    sameSortedStrings(a.allowedTfs, b.allowedTfs) &&
    sameSortedNumbers(a.allowedHours, b.allowedHours)
  );
}

export function mergeRuleIntoBasket(
  rules: ZoneFilterRule[],
  profOrRule: OptimizerProfile | ZoneFilterRule,
  label?: string
): ZoneFilterRule[] {
  const nextRule: ZoneFilterRule =
    'grouping' in profOrRule
      ? {
          ...profOrRule,
          allowedTfs: [...profOrRule.allowedTfs],
          allowedHours: Array.from(new Set(profOrRule.allowedHours)).sort((a, b) => a - b),
          selectedZoneKeys: [...profOrRule.selectedZoneKeys],
          ...(profOrRule.profileKeys ? { profileKeys: [...profOrRule.profileKeys] } : {}),
        }
      : buildRuleFromProfile(profOrRule, label);

  const nextPKeys = nextRule.profileKeys ?? [nextRule.id];
  const alreadyPresent = rules.some(
    (r) =>
      r.id === nextRule.id ||
      nextPKeys.every((pk) => r.profileKeys?.includes(pk))
  );
  if (alreadyPresent) return rules;

  const mergeIdx = rules.findIndex((r) => sameRuleExecutionDims(r, nextRule));
  if (mergeIdx >= 0) {
    const prev = rules[mergeIdx];
    const prevZones = prev.selectedZoneKeys;
    const nextZones = nextRule.selectedZoneKeys;
    const unionZones =
      prevZones.length === 0 || nextZones.length === 0
        ? []
        : Array.from(new Set([...prevZones, ...nextZones]));
    const unionProfileKeys = Array.from(
      new Set([...(prev.profileKeys ?? [prev.id]), ...nextPKeys])
    );
    const mergedRule: ZoneFilterRule = {
      ...prev,
      selectedZoneKeys: unionZones,
      profileKeys: unionProfileKeys,
    };
    return rules.map((r, i) => (i === mergeIdx ? mergedRule : r));
  }

  return [...rules, nextRule];
}

export function mergeProfileListIntoBasket(params: {
  baseRules: ZoneFilterRule[];
  profiles: readonly OptimizerProfile[];
  category: StrategyCategoryId | null;
  initialSelection: MergeSelectionInput;
  existingSources: Record<string, ZoneSourceTag[]>;
}): {
  nextRules: ZoneFilterRule[];
  merged: MergeSelectionResult;
  nextSources: Record<string, ZoneSourceTag[]>;
  addedCount: number;
  skippedWipedCount: number;
} {
  let nextRules = [...params.baseRules];
  let curSel: MergeSelectionInput = {
    allowedTfs: [...params.initialSelection.allowedTfs],
    allowedHours: [...params.initialSelection.allowedHours],
    side: params.initialSelection.side,
    selectedZoneKeys: [...params.initialSelection.selectedZoneKeys],
    hasSelection: params.initialSelection.hasSelection,
  };
  let mergedOut: MergeSelectionResult = {
    allowedTfs: [...curSel.allowedTfs],
    allowedHours: [...curSel.allowedHours],
    side: curSel.side,
    selectedZoneKeys: [...curSel.selectedZoneKeys],
  };
  const nextSources: Record<string, ZoneSourceTag[]> = { ...params.existingSources };
  const existingKeys = new Set<string>();
  for (const r of nextRules) {
    for (const pk of r.profileKeys ?? [r.id]) existingKeys.add(pk);
  }

  let addedCount = 0;
  let skippedWipedCount = 0;

  for (const prof of params.profiles) {
    if (prof.accountWiped) {
      skippedWipedCount += 1;
      continue;
    }
    const pKey = profileSelectionKey(prof);
    if (existingKeys.has(pKey)) continue;

    const catLabel = params.category
      ? `${STRATEGY_CATEGORY_LABELS_FA[params.category]} #${prof.rank}`
      : `رتبه #${prof.rank}`;
    nextRules = mergeRuleIntoBasket(nextRules, prof, catLabel);
    existingKeys.add(pKey);
    mergedOut = mergeProfilesIntoSelection(curSel, prof);
    curSel = { ...mergedOut, hasSelection: true };

    const srcTag: ZoneSourceTag = {
      label: catLabel,
      hoursIran: describeHoursFa(prof.allowedHours),
    };
    for (const zk of prof.selectedZoneKeys) {
      const list = nextSources[zk] ?? [];
      if (!list.some((x) => x.label === srcTag.label)) {
        nextSources[zk] = [...list, srcTag];
      }
    }
    addedCount += 1;
  }

  return {
    nextRules,
    merged: mergedOut,
    nextSources,
    addedCount,
    skippedWipedCount,
  };
}

export function moveBasketRule(
  rules: ZoneFilterRule[],
  ruleId: string,
  delta: -1 | 1
): ZoneFilterRule[] {
  const idx = rules.findIndex((r) => r.id === ruleId);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= rules.length) return rules;
  const next = [...rules];
  const tmp = next[idx];
  next[idx] = next[target];
  next[target] = tmp;
  return next;
}

export function pruneRulesOnZoneRemoval(
  rules: ZoneFilterRule[],
  zoneKey: string
): ZoneFilterRule[] {
  const out: ZoneFilterRule[] = [];
  for (const r of rules) {
    if (r.selectedZoneKeys.length === 0) {
      out.push(r);
      continue;
    }
    const kept = r.selectedZoneKeys.filter((k) => k !== zoneKey);
    if (kept.length > 0) {
      out.push({ ...r, selectedZoneKeys: kept });
    }
  }
  return out;
}

export function isAnalyzerStateDefaultUnfiltered(p: {
  basketRuleCount: number;
  enabledTfCount: number;
  allTfCount: number;
  intradayTfCount: number;
  excludeH4Plus: boolean;
  enabledHourCount: number;
  sideFilter: 'ALL' | 'BUY' | 'SELL';
  selectedZoneCount: number;
}): boolean {
  const defaultTfCount = p.excludeH4Plus ? p.intradayTfCount : p.allTfCount;
  return (
    p.basketRuleCount === 0 &&
    p.enabledTfCount === defaultTfCount &&
    p.enabledHourCount === 24 &&
    p.sideFilter === 'ALL' &&
    p.selectedZoneCount === 0
  );
}

export function deriveUnionFromRules(
  rules: ZoneFilterRule[]
): {
  allowedTfs: string[];
  allowedHours: number[];
  side: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: string[];
} | null {
  if (rules.length === 0) return null;
  const tfSet = new Set<string>();
  const hrSet = new Set<number>();
  const zoneSet = new Set<string>();
  const hasAllZones = rules.some((r) => r.selectedZoneKeys.length === 0);
  let side: 'ALL' | 'BUY' | 'SELL' = rules[0].side;
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    for (const tf of r.allowedTfs) tfSet.add(tf);
    for (const h of r.allowedHours) hrSet.add(h);
    if (!hasAllZones) {
      for (const z of r.selectedZoneKeys) zoneSet.add(z);
    }
    if (i > 0 && r.side !== side) side = 'ALL';
  }
  return {
    allowedTfs: Array.from(tfSet),
    allowedHours: Array.from(hrSet).sort((a, b) => a - b),
    side,
    selectedZoneKeys: Array.from(zoneSet),
  };
}

/**
 * Unified calm zone recommendation card shared across Recommended, Avoid, Rare, and Big-Mover lists.
 */
function AnalyzerZoneCard(props: {
  item: AnalyzerRecommendation;
  selectable?: boolean;
  checked?: boolean;
  onToggle?: () => void;
  variant: 'recommended' | 'avoid' | 'rare' | 'big_mover';
}) {
  const { item, selectable = false, checked = false, onToggle, variant } = props;
  const { row } = item;
  const isMfe = variant === 'big_mover';
  const isAvoid = variant === 'avoid';

  return (
    <div
      onClick={selectable ? onToggle : undefined}
      className={`rounded-lg p-3 flex items-start justify-between gap-3 transition-colors ${
        selectable ? 'cursor-pointer' : ''
      } ${checked ? 'fp-well-selected' : 'fp-well-interactive'}`}
    >
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-2 flex-wrap">
          {selectable && (
            <input
              type="checkbox"
              checked={checked}
              onChange={() => {}}
              style={{ accentColor: 'var(--fp-primary)' }}
              className="w-3.5 h-3.5 cursor-pointer shrink-0"
            />
          )}
          <bdi dir="ltr" className="fp-num font-bold fp-text text-[12.5px] truncate">
            {row.key}
          </bdi>
          {variant !== 'avoid' && variant !== 'big_mover' && (
            <span className={`fp-badge ${item.consistent7030 ? 'fp-badge-profit' : 'fp-badge-warn'}`}>
              {variant === 'rare'
                ? item.consistent7030
                  ? '۷۰/۳۰'
                  : 'پایش'
                : item.consistent7030
                  ? 'پایدار ۷۰/۳۰'
                  : 'نیاز به پایش'}
            </span>
          )}
          {row.bestExitModel && (
            <span className="fp-badge fp-badge-neutral fp-num">
              خروج: <bdi dir="ltr">{row.bestExitShortLabel}</bdi>
            </span>
          )}
        </div>

        <div className="text-[11px] fp-muted">{item.reasonFa}</div>

        {row.total > 0 && (
          <div dir="ltr" className="flex items-center gap-1.5 flex-wrap pt-0.5 text-[10px] fp-num fp-muted">
            <span>TP1 {row.tp1Pct ?? 0}%</span>
            <span>·</span>
            <span>TP2 {row.tp2Pct ?? 0}%</span>
            <span>·</span>
            <span>TP3 {row.tp3Pct ?? 0}%</span>
            <span>·</span>
            <span>TP4 {row.tp4Pct ?? 0}%</span>
            <span>·</span>
            <span>TP5 {row.tp5Pct ?? 0}%</span>
            <span>·</span>
            <span>TP6 {row.tp6Pct ?? 0}%</span>
            <span>·</span>
            <span className="fp-text-secondary font-semibold">Max {(row.maxMfeR ?? 0).toFixed(1)}R</span>
          </div>
        )}
      </div>

      <div className="text-left shrink-0 space-y-0.5">
        {isMfe ? (
          <>
            <div dir="ltr" className="fp-num text-[12.5px] font-extrabold fp-violet">
              Max {(row.maxMfeR ?? 0).toFixed(1)}R
            </div>
            <div dir="ltr" className="fp-num text-[10.5px] fp-muted">
              Ø {(row.avgMfeR ?? 0).toFixed(2)}R
            </div>
          </>
        ) : (
          <>
            <div
              dir="ltr"
              className={`fp-num text-[13px] font-extrabold ${
                isAvoid || row.netMoney < 0 ? 'fp-loss' : 'fp-profit'
              }`}
            >
              {formatWholeDollar(row.netMoney, { signed: true })}
            </div>
            <div dir="ltr" className="fp-num text-[10.5px] fp-muted">
              WR {row.winRate ?? '—'}% · PF {row.profitFactor ?? '—'}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export const BacktestAnalyzerView: React.FC<BacktestAnalyzerViewProps> = ({
  trades,
  rawSetups,
  moneyCfg,
  minTimeMs = 0,
  maxTimeMs = 0,
  activeFilter,
  autoSmartPaused = false,
  onResumeAutoSmart,
  onApplyToDashboard,
  onSyncFilter,
  onChangeExitModel,
  onChangeSlMode,
  onApplyToChart,
  onRiskThresholdsChange,
  onNotify,
  basketRules: basketRulesProp,
  onBasketRulesChange,
  zoneSources: zoneSourcesProp,
  onZoneSourcesChange,
  basketOverrideMode: basketOverrideModeProp,
  onBasketOverrideModeChange,
  minStopPips: minStopPipsProp,
  onMinStopPipsChange,
  onExcludeSimpleFlagsChange,
  minSample: minSampleProp,
  onMinSampleChange,
  subTab: subTabProp,
  onSubTabChange,
  filterResetSeq = 0,
  onPauseAutoSmart,
  lockedZoneScope = null,
  onClearLockedZoneScope,
  remoteRunId = null,
  remoteCommonParams = null,
}) => {
  const busy = useDashboardBusy();
  const isRemote = Boolean(remoteRunId && remoteCommonParams);
  const [remoteAnalyzer, setRemoteAnalyzer] = useState<RunAnalyzerResponse | null>(null);
  const remoteReqSeqRef = React.useRef(0);
  const [riskSavedAt, setRiskSavedAt] = useState(0);
  const userTouchedRef = React.useRef<boolean>(false);
  const initialRules = useMemo(() => loadAnalyzerRules(), []);
  const [excludeH4Plus, setExcludeH4Plus] = useState<boolean>(initialRules.excludeH4Plus);
  const [excludeSimpleFlags, setExcludeSimpleFlags] = useState<boolean>(
    Boolean(initialRules.excludeSimpleFlags)
  );
  const [preferredGoal] = useState<OptimizerGoal>(initialRules.preferredGoal);
  const [grouping, setGrouping] = useState<NodeGroupingMode>(
    activeFilter?.grouping ?? 'exact'
  );
  const [localMinSample, setLocalMinSample] = useState<number>(initialRules.minSample);
  const minSample = minSampleProp ?? localMinSample;
  const setMinSample = (val: number) => {
    setLocalMinSample(val);
    onMinSampleChange?.(val);
  };
  const [localMinStopPips, setLocalMinStopPips] = useState<number>(
    initialRules.minStopPips ?? DEFAULT_MIN_STOP_PIPS
  );
  const effectiveMinStopPips = minStopPipsProp ?? localMinStopPips;
  const [localSubTab, setLocalSubTab] = useState<AnalyzerSubTabId>('output');
  const activeSubTab = subTabProp ?? localSubTab;
  const setActiveSubTab = (tab: AnalyzerSubTabId) => {
    setLocalSubTab(tab);
    onSubTabChange?.(tab);
  };
  const effectiveMoneyCfg = useMemo(
    () => ({ ...moneyCfg, minStopPips: effectiveMinStopPips }),
    [moneyCfg, effectiveMinStopPips]
  );
  const [riskThresholds, setRiskThresholds] = useState<RiskThresholds>(initialRules.risk);

  const [localZoneSources, setLocalZoneSources] = useState<Record<string, ZoneSourceTag[]>>({});
  const zoneSources = zoneSourcesProp !== undefined ? zoneSourcesProp : localZoneSources;
  const setZoneSources = (
    next:
      | Record<string, ZoneSourceTag[]>
      | ((prev: Record<string, ZoneSourceTag[]>) => Record<string, ZoneSourceTag[]>)
  ) => {
    const resolved = typeof next === 'function' ? next(zoneSources) : next;
    if (onZoneSourcesChange) onZoneSourcesChange(resolved);
    else setLocalZoneSources(resolved);
  };

  const [localBasketRules, setLocalBasketRules] = useState<ZoneFilterRule[]>(() =>
    activeFilter?.rules
      ? activeFilter.rules.map((r) => ({
          ...r,
          allowedTfs: [...r.allowedTfs],
          allowedHours: [...r.allowedHours],
          selectedZoneKeys: [...r.selectedZoneKeys],
          ...(r.profileKeys ? { profileKeys: [...r.profileKeys] } : {}),
        }))
      : []
  );
  const basketRules = basketRulesProp !== undefined ? basketRulesProp : localBasketRules;
  const setBasketRules = (next: ZoneFilterRule[]) => {
    if (onBasketRulesChange) onBasketRulesChange(next);
    else setLocalBasketRules(next);
  };

  const basketOverrideMode: BasketOverrideMode = basketOverrideModeProp ?? 'per_rule';

  const initialUnion = useMemo(
    () => (basketRules.length > 0 ? deriveUnionFromRules(basketRules) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const effectiveRawSetups = useMemo(
    () => filterRawSetupsByLockedScope(rawSetups ?? trades.map((t) => t.setup), lockedZoneScope),
    [rawSetups, trades, lockedZoneScope]
  );

  // Interactive What-If Filters (Timeframes, Hours UTC, Direction, Specific Zones)
  const [enabledTfs, setEnabledTfs] = useState<Set<string>>(() => {
    if (activeFilter?.allowedTfs) return new Set(activeFilter.allowedTfs);
    if (initialUnion?.allowedTfs) return new Set(initialUnion.allowedTfs);
    return new Set(
      initialRules.excludeH4Plus
        ? ALL_TF_TAGS.filter((tf) => !MACRO_TF_TAGS.has(tf))
        : ALL_TF_TAGS
    );
  });

  const persistRules = (patch: Partial<{
    excludeH4Plus: boolean;
    excludeSimpleFlags: boolean;
    minSample: number;
    minStopPips: number;
    preferredGoal: OptimizerGoal;
    risk: RiskThresholds;
  }>) => {
    saveAnalyzerRules({
      excludeH4Plus,
      excludeSimpleFlags,
      minSample,
      minStopPips: effectiveMinStopPips,
      autoRunSmart: false,
      lockOptimizerToSelectedModels: false,
      preferredGoal,
      risk: riskThresholds,
      ...patch,
    });
  };

  const updateRuleExcludeSimpleFlags = (next: boolean) => {
    setExcludeSimpleFlags(next);
    persistRules({ excludeSimpleFlags: next });
    onExcludeSimpleFlagsChange?.(next);
  };

  const updateRuleExcludeH4 = (next: boolean) => {
    setExcludeH4Plus(next);
    persistRules({ excludeH4Plus: next });
    setEnabledTfs((prev) => {
      const copy = new Set(prev);
      for (const m of MACRO_TF_TAGS) {
        if (next) copy.delete(m);
        else copy.add(m);
      }
      return copy;
    });
  };

  const updateRuleMinSample = (val: number) => {
    const clean = Math.max(2, val);
    setMinSample(clean);
    persistRules({ minSample: clean });
  };

  const updateRuleMinStopPips = (val: number) => {
    const clean = Number.isFinite(val) ? Math.max(0, Math.round(val * 10) / 10) : 0;
    setLocalMinStopPips(clean);
    onMinStopPipsChange?.(clean);
    persistRules({ minStopPips: clean });
  };

  const saveRiskThresholds = (raw: RiskThresholds): RiskThresholds => {
    const clean = sanitizeRiskThresholds(raw);
    setRiskThresholds(clean);
    persistRules({ risk: clean });
    onRiskThresholdsChange?.(clean);
    setRiskSavedAt(Date.now());
    return clean;
  };

  // A limit box keeps what is being typed here; it commits immediately on stepper arrow clicks, blur, Enter, Save, or Smart Analyze.
  const [riskDrafts, setRiskDrafts] = useState<Partial<Record<RiskNumericField, string>>>({});
  const commitRiskDraft = (field: RiskNumericField, explicitDraft?: string) => {
    const draft = explicitDraft ?? riskDrafts[field];
    if (draft === undefined) return;
    setRiskDrafts((prev) => {
      const { [field]: _gone, ...rest } = prev;
      return rest;
    });
    const next = commitRiskField(riskThresholds, field, draft);
    if (next !== riskThresholds) saveRiskThresholds(next);
  };
  const flushAllRiskDrafts = (): RiskThresholds => {
    if (Object.keys(riskDrafts).length === 0) return riskThresholds;
    setRiskDrafts({});
    const next = commitAllRiskDrafts(riskThresholds, riskDrafts);
    return next !== riskThresholds ? saveRiskThresholds(next) : riskThresholds;
  };
  const switchRiskDdUnit = (
    unitField: 'lowDdUnit' | 'medDdUnit' | 'highDdUnit',
    ddField: RiskNumericField,
    nextUnit: DrawdownLimitUnit
  ) => {
    const draft = riskDrafts[ddField];
    const base =
      draft !== undefined ? commitRiskField(riskThresholds, ddField, draft) : riskThresholds;
    if (draft !== undefined) {
      setRiskDrafts((prev) => {
        const { [ddField]: _gone, ...rest } = prev;
        return rest;
      });
    }
    saveRiskThresholds({ ...base, [unitField]: nextUnit });
  };
  const [enabledHours, setEnabledHours] = useState<Set<number>>(
    () =>
      new Set(
        activeFilter?.allowedHours ??
          initialUnion?.allowedHours ??
          Array.from({ length: 24 }, (_, i) => i)
      )
  );
  const [sideFilter, setSideFilter] = useState<'ALL' | 'BUY' | 'SELL'>(
    activeFilter?.side ?? initialUnion?.side ?? 'ALL'
  );
  const [selectedZoneKeys, setSelectedZoneKeys] = useState<Set<string>>(
    () => new Set(activeFilter?.selectedZoneKeys ?? initialUnion?.selectedZoneKeys ?? [])
  );

  const lastSyncedSigRef = React.useRef<string>('');
  const prevFilterResetSeqRef = React.useRef<number>(filterResetSeq);
  const lastExternalRulesSigRef = React.useRef<string>('');

  // Clear local filter controls on header reset BEFORE onSyncFilter runs so stale zones are never re-emitted
  useEffect(() => {
    if (filterResetSeq === prevFilterResetSeqRef.current) return;
    prevFilterResetSeqRef.current = filterResetSeq;
    userTouchedRef.current = false;
    lastSyncedSigRef.current = 'NULL';
    lastExternalRulesSigRef.current = '';
    const defaults = buildDefaultLocalFilterState(excludeH4Plus);
    setGrouping(defaults.grouping);
    setEnabledTfs(new Set(defaults.enabledTfs));
    setEnabledHours(new Set(defaults.enabledHours));
    setSideFilter(defaults.sideFilter);
    setSelectedZoneKeys(new Set());
  }, [filterResetSeq, excludeH4Plus]);

  // Keep local manual controls synced whenever parent updates basketRules (e.g., initial autoSmart)
  useEffect(() => {
    if (basketRules.length === 0) {
      lastExternalRulesSigRef.current = '';
      return;
    }
    const rSig = basketRules
      .map(
        (r) =>
          `${r.id}:${r.allowedTfs.join(',')}:${r.allowedHours.join(',')}:${r.side}:${r.selectedZoneKeys.join(',')}:${r.grouping}`
      )
      .join('|');
    if (lastExternalRulesSigRef.current === rSig) return;
    lastExternalRulesSigRef.current = rSig;
    const union = deriveUnionFromRules(basketRules);
    if (!union) return;
    setGrouping(basketRules[0]?.grouping ?? 'exact');
    setEnabledTfs(new Set(union.allowedTfs));
    setEnabledHours(new Set(union.allowedHours));
    setSideFilter(union.side);
    setSelectedZoneKeys(new Set(union.selectedZoneKeys));
  }, [basketRules]);

  // Live-sync analyzer filters across all dashboard menus without switching tabs
  useEffect(() => {
    if (!onSyncFilter) return;
    if (filterResetSeq !== prevFilterResetSeqRef.current) return;
    const { shouldSync, payload, sig } = computeAnalyzerSyncPayload({
      autoSmartPaused,
      activeFilter,
      userTouched: userTouchedRef.current,
      basketRules,
      enabledTfs,
      enabledHours,
      sideFilter,
      selectedZoneKeys,
      grouping,
      excludeH4Plus,
    });
    if (!shouldSync) return;
    if (lastSyncedSigRef.current === sig) return;
    lastSyncedSigRef.current = sig;
    onSyncFilter(payload);
  }, [
    enabledTfs,
    enabledHours,
    sideFilter,
    selectedZoneKeys,
    grouping,
    basketRules,
    onSyncFilter,
    autoSmartPaused,
    activeFilter,
    excludeH4Plus,
    filterResetSeq,
  ]);

  const activePreviewFilter = useMemo<AnalyzerDashboardFilter | null>(() => {
    const intradayTfCount = ALL_TF_TAGS.filter((tf) => !MACRO_TF_TAGS.has(tf)).length;
    const isDefaultUnfiltered = isAnalyzerStateDefaultUnfiltered({
      basketRuleCount: basketRules.length,
      enabledTfCount: enabledTfs.size,
      allTfCount: ALL_TF_TAGS.length,
      intradayTfCount,
      excludeH4Plus,
      enabledHourCount: enabledHours.size,
      sideFilter,
      selectedZoneCount: selectedZoneKeys.size,
    });
    if (isDefaultUnfiltered) return null;
    return {
      allowedTfs: Array.from(enabledTfs),
      allowedHours: Array.from(enabledHours),
      side: sideFilter,
      selectedZoneKeys: Array.from(selectedZoneKeys),
      grouping,
      ...(basketRules.length > 0 ? { rules: basketRules } : {}),
    };
  }, [basketRules, enabledTfs, enabledHours, sideFilter, selectedZoneKeys, grouping, excludeH4Plus]);

  // N-45: fetch server-side analyzer baseline, filtered preview, and slim curves when remoteRunId is set.
  useEffect(() => {
    if (!isRemote || !remoteRunId || !remoteCommonParams) {
      setRemoteAnalyzer(null);
      return;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => {
      const taskId = `remote_analyzer_${++remoteReqSeqRef.current}`;
      busy.beginBusy({
        id: taskId,
        titleFa: 'در حال تحلیل و پیش‌نمایش سبد در بک‌اند...',
        detailFa: `تعداد حداقل نمونه: ${minSample}`,
      });
      void runAnalyticsApi
        .fetchRunAnalyzer(
          remoteRunId,
          {
            commonParams: {
              ...remoteCommonParams,
              moneyCfg: effectiveMoneyCfg,
              excludeH4Plus,
              excludeSimpleFlags,
            },
            grouping,
            minSample,
            activePreviewFilter,
            lockedZoneScope,
          },
          ac.signal
        )
        .then((res) => {
          if (!ac.signal.aborted) setRemoteAnalyzer(res);
        })
        .catch(() => {})
        .finally(() => {
          busy.endBusy(taskId);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [
    isRemote,
    remoteRunId,
    remoteCommonParams,
    effectiveMoneyCfg,
    excludeH4Plus,
    excludeSimpleFlags,
    grouping,
    minSample,
    activePreviewFilter,
    lockedZoneScope,
  ]);

  const emptyReport = useMemo(
    () =>
      analyzeBacktestRun({
        trades: [],
        minTimeMs,
        maxTimeMs,
        grouping,
        minSample,
      }),
    [minTimeMs, maxTimeMs, grouping, minSample]
  );

  // Unfiltered baseline (so hourly & TF cards always show full picture + baseline KPIs)
  const baseReport = useMemo(
    () =>
      isRemote
        ? (remoteAnalyzer?.baseReport ?? emptyReport)
        : analyzeBacktestRun({
            trades,
            minTimeMs,
            maxTimeMs,
            grouping,
            minSample,
          }),
    [isRemote, remoteAnalyzer, emptyReport, trades, minTimeMs, maxTimeMs, grouping, minSample]
  );

  const emptySim = useMemo(
    () => computePortfolioSimulation([], effectiveMoneyCfg),
    [effectiveMoneyCfg]
  );

  // Live Equity Curves (Unfiltered vs Filtered) computed directly with unified per-rule SL/Exit
  const baseSim = useMemo(
    () =>
      isRemote
        ? remoteAnalyzer
          ? { kpis: remoteAnalyzer.baseKpis, curve: remoteAnalyzer.baseCurve, evaluatedTrades: [] as EvaluatedMoneyTrade[] }
          : emptySim
        : computePortfolioSimulation(effectiveRawSetups, effectiveMoneyCfg),
    [isRemote, remoteAnalyzer, emptySim, effectiveRawSetups, effectiveMoneyCfg]
  );
  const filteredSim = useMemo(
    () =>
      isRemote
        ? remoteAnalyzer
          ? { kpis: remoteAnalyzer.filteredKpis, curve: remoteAnalyzer.filteredCurve, evaluatedTrades: [] as EvaluatedMoneyTrade[] }
          : emptySim
        : computePortfolioSimulation(effectiveRawSetups, {
            ...effectiveMoneyCfg,
            zoneFilter: activePreviewFilter,
            usePerRuleModels: basketOverrideMode === 'per_rule',
          }),
    [isRemote, remoteAnalyzer, emptySim, effectiveRawSetups, effectiveMoneyCfg, activePreviewFilter, basketOverrideMode]
  );

  const filteredReport = useMemo(
    () =>
      isRemote
        ? (remoteAnalyzer?.filteredReport ?? emptyReport)
        : analyzeBacktestRun({
            trades: filteredSim.evaluatedTrades,
            minTimeMs,
            maxTimeMs,
            grouping,
            minSample,
          }),
    [isRemote, remoteAnalyzer, emptyReport, filteredSim.evaluatedTrades, minTimeMs, maxTimeMs, grouping, minSample]
  );

  const clearBasketRulesMode = () => {
    setBasketRules([]);
  };

  const toggleTf = (tf: string) => {
    userTouchedRef.current = true;
    onResumeAutoSmart?.();
    clearBasketRulesMode();
    setEnabledTfs((prev) => {
      const next = new Set(prev);
      if (next.has(tf)) next.delete(tf);
      else next.add(tf);
      return next;
    });
  };

  const toggleHour = (hr: number) => {
    userTouchedRef.current = true;
    onResumeAutoSmart?.();
    clearBasketRulesMode();
    setEnabledHours((prev) => {
      const next = new Set(prev);
      if (next.has(hr)) next.delete(hr);
      else next.add(hr);
      return next;
    });
  };

  const resetFilters = () => {
    userTouchedRef.current = false;
    lastSyncedSigRef.current = 'NULL';
    onPauseAutoSmart?.();
    const defaults = buildDefaultLocalFilterState(excludeH4Plus);
    setGrouping(defaults.grouping);
    setEnabledTfs(new Set(defaults.enabledTfs));
    setEnabledHours(new Set(defaults.enabledHours));
    setSideFilter(defaults.sideFilter);
    setSelectedZoneKeys(new Set());
    setZoneSources({});
    setBasketRules([]);
    onBasketOverrideModeChange?.('per_rule');
    onApplyToDashboard(null);
  };

  const syncUiFromRules = (nextRules: ZoneFilterRule[]) => {
    setBasketRules(nextRules);
    if (nextRules.length === 0) {
      setSelectedZoneKeys(new Set());
      setZoneSources({});
      setGrouping('exact');
      setEnabledTfs(
        new Set(
          excludeH4Plus ? ALL_TF_TAGS.filter((tf) => !MACRO_TF_TAGS.has(tf)) : ALL_TF_TAGS
        )
      );
      setEnabledHours(new Set(Array.from({ length: 24 }, (_, i) => i)));
      setSideFilter('ALL');
      return;
    }
    const union = deriveUnionFromRules(nextRules);
    if (union) {
      setEnabledTfs(new Set(union.allowedTfs));
      setEnabledHours(new Set(union.allowedHours));
      setSideFilter(union.side);
      setSelectedZoneKeys(new Set(union.selectedZoneKeys));
    }
    const nextSources: Record<string, ZoneSourceTag[]> = {};
    for (const r of nextRules) {
      const tag: ZoneSourceTag = {
        label: r.label ?? 'قانون',
        hoursIran: describeHoursFa(r.allowedHours),
      };
      for (const zk of r.selectedZoneKeys) {
        const list = nextSources[zk] ?? [];
        if (!list.some((x) => x.label === tag.label)) {
          nextSources[zk] = [...list, tag];
        }
      }
    }
    setZoneSources(nextSources);
  };

  const removeBasketRule = (ruleId: string) => {
    userTouchedRef.current = true;
    onResumeAutoSmart?.();
    const nextRules = basketRules.filter((r) => r.id !== ruleId);
    syncUiFromRules(nextRules);
  };

  const handleMoveBasketRule = (ruleId: string, delta: -1 | 1) => {
    userTouchedRef.current = true;
    onResumeAutoSmart?.();
    const nextRules = moveBasketRule(basketRules, ruleId, delta);
    if (nextRules !== basketRules) {
      syncUiFromRules(nextRules);
    }
  };

  const applyUnifiedBasketResult = (res: ReturnType<typeof unifyBasketWithBestModels>) => {
    if (!res) {
      onNotify('معاملهٔ بسته‌شده‌ای برای یکپارچه‌سازی این سبد یافت نشد.');
      return;
    }
    userTouchedRef.current = true;
    onResumeAutoSmart?.();
    setGrouping(res.rule.grouping);
    onBasketOverrideModeChange?.('per_rule');
    syncUiFromRules([res.rule]);
    const slLabel = SL_MODE_SHORT_LABELS_FA[res.slMode] ?? res.slMode;
    const exitLabel = EXIT_MODEL_SHORT_LABELS[res.exitModel] ?? res.exitModel;
    const warnNote = res.accountWiped
      ? ' (هشدار: افت ۱۰۰٪ با این حجم)'
      : !res.withinDdCap
        ? ' (فراتر از سقف افت انتخابی)'
        : '';
    onNotify(
      `${basketRules.length.toLocaleString('fa-IR')} ردیف در یک قانون واحد ادغام شد · بهترین مدل: ${slLabel} و ${exitLabel} · سود: ${formatWholeDollar(res.prevNetProfit, { signed: true })} ← ${formatWholeDollar(res.netProfit, { signed: true })}${warnNote}`
    );
  };

  const handleUnifyBasket = () => {
    if (basketRules.length <= 1) return;
    if (isRemote && remoteRunId && remoteCommonParams) {
      const taskId = `remote_unify_${++remoteReqSeqRef.current}`;
      busy.beginBusy({
        id: taskId,
        titleFa: 'در حال ادغام هوشمند قوانین سبد در بک‌اند...',
        detailFa: `${basketRules.length} ردیف`,
      });
      void runAnalyticsApi
        .fetchRunAnalyzerUnify(remoteRunId, {
          commonParams: {
            ...remoteCommonParams,
            moneyCfg: effectiveMoneyCfg,
            excludeH4Plus,
            excludeSimpleFlags,
          },
          basketRules,
          lockedZoneScope,
        })
        .then((res) => applyUnifiedBasketResult(res))
        .catch(() => onNotify('ادغام سبد در بک‌اند ناموفق بود.'))
        .finally(() => busy.endBusy(taskId));
      return;
    }
    const res = unifyBasketWithBestModels({
      basketRules,
      rawSetups: effectiveRawSetups,
      moneyCfg: effectiveMoneyCfg,
      usePerRulePrev: basketOverrideMode === 'per_rule',
    });
    applyUnifiedBasketResult(res);
  };

  const toggleZoneKey = (key: string) => {
    userTouchedRef.current = true;
    onResumeAutoSmart?.();
    if (basketRules.length > 0) {
      if (selectedZoneKeys.has(key)) {
        syncUiFromRules(pruneRulesOnZoneRemoval(basketRules, key));
      } else {
        const manualRule: ZoneFilterRule = {
          id: `manual:${key}`,
          label: 'انتخاب دستی',
          allowedTfs:
            enabledTfs.size > 0 ? Array.from(enabledTfs) : [...OPTIMIZER_TRADABLE_TFS],
          allowedHours: Array.from(enabledHours).sort((a, b) => a - b),
          side: sideFilter,
          selectedZoneKeys: [key],
          grouping,
          slMode: moneyCfg.slModeOverride ?? 'atr_buffer',
          exitModel: moneyCfg.exitModel,
        };
        syncUiFromRules([...basketRules, manualRule]);
      }
      return;
    }
    setSelectedZoneKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
        setZoneSources((zs) => {
          if (!zs[key]) return zs;
          const copy = { ...zs };
          delete copy[key];
          return copy;
        });
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const basketSummary = useMemo(
    () =>
      buildSelectionBasketSummary({
        enabledTfs: Array.from(enabledTfs),
        enabledHours: Array.from(enabledHours),
        side: sideFilter,
        selectedZoneKeys: Array.from(selectedZoneKeys),
        zoneSources,
      }),
    [enabledTfs, enabledHours, sideFilter, selectedZoneKeys, zoneSources]
  );

  const handleApplyToEquity = () => {
    onApplyToDashboard({
      allowedTfs: Array.from(enabledTfs),
      allowedHours: Array.from(enabledHours),
      side: sideFilter,
      selectedZoneKeys: Array.from(selectedZoneKeys),
      grouping,
      ...(basketRules.length > 0 ? { rules: basketRules } : {}),
    });
    onNotify('فیلتر انتخابی روی نمودار رشد و کل داشبورد اعمال شد!');
  };

  const basketHeaderModels = useMemo(
    () =>
      resolveBasketHeaderModels({
        basketRules,
        basketOverrideMode,
        fallbackSlMode: moneyCfg.slModeOverride ?? 'atr_buffer',
        fallbackExitModel: moneyCfg.exitModel,
      }),
    [basketRules, basketOverrideMode, moneyCfg.slModeOverride, moneyCfg.exitModel]
  );

  const handleApplyToChart = () => {
    const multiSource =
      basketRules.length > 1
        ? `${basketRules.length} ردیف (${basketRules.map((r) => r.label).filter(Boolean).join(' + ')})`
        : basketRules.length === 1
        ? basketRules[0].label
        : 'انتخاب دستی';
    const ruleExits =
      basketOverrideMode === 'per_rule'
        ? Array.from(new Set(basketRules.map((r) => r.exitModel).filter((m): m is ExitStrategyModel => Boolean(m))))
        : [];
    const lockExitModel = ruleExits.length === 1 ? ruleExits[0] : moneyCfg.exitModel;
    const lock = buildZoneLockFromSelection({
      filter: {
        allowedTfs: Array.from(enabledTfs),
        allowedHours: Array.from(enabledHours),
        side: sideFilter,
        selectedZoneKeys: Array.from(selectedZoneKeys),
        grouping,
        ...(basketRules.length > 0 ? { rules: basketRules } : {}),
      },
      exitModel: lockExitModel,
      nowMs: Date.now(),
      sourceLabel: multiSource,
    });
    if (!lock) {
      onNotify('حداقل یک تایم‌فریم و یک ساعت باید تیک خورده باشد.');
      return;
    }
    onApplyToChart?.(lock);
  };

  const handleCopySummary = async () => {
    try {
      await navigator.clipboard.writeText(filteredReport.plainSummaryText);
      onNotify('گزارش خلاصه برای ارسال به هوش مصنوعی کپی شد!');
    } catch {
      onNotify('کپی در کلیپ‌بورد انجام نشد.');
    }
  };

  if (!isRemote && trades.length === 0) {
    return (
      <div className="fp-card p-6 text-center fp-muted text-[13px]">
        هنوز معامله‌ای در منبع فعلی وجود ندارد. ابتدا از تب «بک‌تست عمیق» یک اجرا بگیرید.
      </div>
    );
  }

  const comparisonStages = [
    {
      id: 'base',
      label: '۱. کل بک‌تست (پایه)',
      dotColor: 'var(--fp-text-soft)',
      trades: baseReport.totalClosed,
      winRate: baseReport.overallWinRate,
      pf: baseReport.overallPf,
      netMoney: baseReport.overallNetMoney,
    },
    {
      id: 'filtered',
      label: '۲. فیلتر فعلی شما',
      dotColor: 'var(--fp-accent)',
      trades: filteredReport.totalClosed,
      winRate: filteredReport.overallWinRate,
      pf: filteredReport.overallPf,
      netMoney: filteredReport.overallNetMoney,
    },
    {
      id: 'recommended',
      label: '۳. نواحی پیشنهادیِ همین فیلتر',
      dotColor: 'var(--fp-profit)',
      trades: filteredReport.whatIfRecommended.trades,
      winRate: filteredReport.whatIfRecommended.winRate,
      pf: filteredReport.whatIfRecommended.profitFactor,
      netMoney: filteredReport.whatIfRecommended.netMoney,
    },
  ];

  return (
    <div className="space-y-3.5">
      {/* Studio Header Bar with Grouped Actions */}
      <div className="fp-card-elevated px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[14.5px] font-extrabold fp-text flex items-center gap-2">
              <Sparkles className="w-4 h-4 fp-warn shrink-0" />
              <span>سبد استراتژی و فیلتر دستی</span>
            </h2>
            <span className="fp-badge fp-badge-neutral">
              {basketRules.length > 1
                ? `سبد ${basketRules.length.toLocaleString('fa-IR')} قانون`
                : selectedZoneKeys.size > 0
                  ? `${selectedZoneKeys.size.toLocaleString('fa-IR')} ناحیه انتخاب‌شده`
                  : 'حالت فیلتر دستی'}
            </span>
          </div>
          <p className="text-[11px] fp-muted">
            تایم‌فریم‌ها، ساعت‌ها و نواحی دلخواه را فیلتر کنید، سبد بسازید و خروجی نهایی را روی نمودار یا چارت اعمال کنید.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <button
            type="button"
            onClick={() => void handleCopySummary()}
            className="fp-btn-secondary flex items-center gap-1.5 px-2.5 py-1.5 font-semibold cursor-pointer"
          >
            <ClipboardCopy className="w-3.5 h-3.5 fp-violet" />
            <span>کپی گزارش</span>
          </button>

          <button
            type="button"
            onClick={resetFilters}
            className="fp-btn-secondary flex items-center gap-1 px-2.5 py-1.5 fp-muted cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>ریست</span>
          </button>

          <span
            aria-hidden="true"
            className="hidden sm:inline-block w-px h-5 mx-0.5"
            style={{ backgroundColor: 'var(--fp-border-strong)' }}
          />

          <button
            type="button"
            onClick={handleApplyToEquity}
            className="fp-btn-secondary flex items-center gap-1.5 px-3 py-1.5 font-bold cursor-pointer"
          >
            <TrendingUp className="w-3.5 h-3.5 fp-accent" />
            <span>
              اعمال روی اکوئیتی
              {selectedZoneKeys.size > 0 ? ` (${selectedZoneKeys.size})` : ''}
            </span>
          </button>

          {onApplyToChart && (
            <button
              type="button"
              onClick={handleApplyToChart}
              className="fp-btn-profit flex items-center gap-1.5 px-3.5 py-1.5 font-extrabold cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>
                اعمال روی چارت FlagPro
                {selectedZoneKeys.size > 0 ? ` (${selectedZoneKeys.size})` : ''}
              </span>
            </button>
          )}
        </div>
      </div>

      {lockedZoneScope && lockedZoneScope.zoneKeys.length > 0 && (
        <div
          style={{
            backgroundColor: 'var(--fp-warn-soft, rgba(245,158,11,0.12))',
            borderColor: 'var(--fp-warn, #f59e0b)',
          }}
          className="px-3.5 py-2 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-bold fp-text"
        >
          <span>
            🔒 فیلتر دستی محدودشده به {lockedZoneScope.zoneKeys.length.toLocaleString('fa-IR')} ناحیه از «
            {lockedZoneScope.sourceLabel}»
          </span>
          <div className="flex items-center gap-2">
            {((isRemote ? (remoteAnalyzer?.rawCount ?? 1) : effectiveRawSetups.length) === 0) && (
              <span className="fp-muted font-semibold">
                هیچ معامله‌ای با نواحی قفل‌شده مطابقت ندارد.
              </span>
            )}
            {onClearLockedZoneScope && (
              <button
                type="button"
                onClick={onClearLockedZoneScope}
                className="fp-btn-secondary px-2.5 py-1 rounded-md cursor-pointer"
              >
                حذف قفل و بازگشت به کل نواحی
              </button>
            )}
          </div>
        </div>
      )}

      {/* Compact 3-Stage Impact Comparison Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {comparisonStages.map((st) => (
          <div key={st.id} className="fp-card px-3.5 py-2.5 space-y-2">
            <div className="flex items-center gap-2 text-[11.5px] font-bold fp-text-secondary">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: st.dotColor }}
              />
              <span className="truncate">{st.label}</span>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div>
                <div className="text-[10px] fp-soft">معامله</div>
                <div dir="ltr" className="fp-num text-[13px] font-extrabold fp-text">
                  {st.trades}
                </div>
              </div>
              <div>
                <div className="text-[10px] fp-soft">WR</div>
                <div dir="ltr" className="fp-num text-[13px] font-extrabold fp-profit">
                  {st.winRate ?? '—'}%
                </div>
              </div>
              <div>
                <div className="text-[10px] fp-soft">PF</div>
                <div dir="ltr" className="fp-num text-[13px] font-extrabold fp-accent">
                  {st.pf ?? '—'}
                </div>
              </div>
              <div>
                <div className="text-[10px] fp-soft">سود خالص</div>
                <div
                  dir="ltr"
                  className={`fp-num text-[13px] font-extrabold ${
                    st.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                  }`}
                >
                  {formatWholeDollar(st.netMoney, { signed: true })}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Connected 3-Tab Analyzer Workbench */}
      <div className="fp-tabs-shell">
        <div role="tablist" aria-label="بخش‌های سبد و فیلتر دستی" className="fp-tabs-bar">
          {(
            [
              {
                id: 'output' as AnalyzerSubTabId,
                label: 'سبد استراتژی و پیش‌نمایش',
                icon: <Sparkles className="w-3.5 h-3.5 shrink-0" />,
                badge:
                  basketRules.length > 0
                    ? `${basketRules.length.toLocaleString('fa-IR')} ردیف سبد`
                    : null,
                accentColor: 'var(--fp-primary)',
                badgeCls: 'fp-badge-accent',
              },
              {
                id: 'zones' as AnalyzerSubTabId,
                label: 'فیلتر دستی و نواحی',
                icon: <Layers className="w-3.5 h-3.5 shrink-0" />,
                badge:
                  selectedZoneKeys.size > 0
                    ? `${selectedZoneKeys.size.toLocaleString('fa-IR')} ناحیه`
                    : `${filteredReport.recommendedZones.length.toLocaleString('fa-IR')} پیشنهادی`,
                accentColor: 'var(--fp-profit)',
                badgeCls: 'fp-badge-profit',
              },
              {
                id: 'settings' as AnalyzerSubTabId,
                label: 'تنظیمات و قوانین ریسک',
                icon: <Sliders className="w-3.5 h-3.5 shrink-0" />,
                badge: effectiveMinStopPips > 0 ? `SL ≥ ${effectiveMinStopPips}p` : 'SL آزاد',
                accentColor: 'var(--fp-warn)',
                badgeCls: 'fp-badge-warn',
              },
            ] as const
          ).map((tab) => {
            const active = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveSubTab(tab.id)}
                style={{ '--fp-tab-accent': tab.accentColor } as React.CSSProperties}
                className="fp-tab-btn"
              >
                <span style={active ? { color: tab.accentColor } : undefined}>{tab.icon}</span>
                <span>{tab.label}</span>
                {tab.badge && (
                  <span className={`fp-badge ${active ? tab.badgeCls : 'fp-badge-neutral'}`}>
                    <bdi dir="ltr">{tab.badge}</bdi>
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="fp-tab-panel space-y-4">
          {/* TAB 1: OUTPUT, BASKET & TOP-20 WORKBENCH */}
          {activeSubTab === 'output' && (
            <div className="space-y-4">
              {/* Top 2-Column Workbench: Live Equity Preview + Active Selection Basket */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* Right/Primary: Live Smooth Equity Curve + Audit Insights */}
                <div className="lg:col-span-7 fp-card p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[13.5px] font-bold fp-text flex items-center gap-1.5">
                        <TrendingUp className="w-4 h-4 fp-accent shrink-0" />
                        <span>
                          پیش‌نمایش زنده اکوئیتی (
                          <span className="fp-num">{filteredSim.kpis.totalTrades}</span> معامله)
                        </span>
                      </h3>
                      <p className="text-[10.5px] fp-muted">
                        هر تغییر در سبد یا فیلتر دستی، نمودار را در لحظه به‌روز می‌کند.
                      </p>
                    </div>
                    <div dir="ltr" className="fp-num flex items-center gap-2 text-[11px] font-bold">
                      <span className="fp-badge fp-badge-neutral">
                        پایه {formatWholeDollar(baseSim.kpis.netProfit, { signed: true })}
                      </span>
                      <span
                        className={`fp-badge ${
                          filteredSim.kpis.netProfit >= 0 ? 'fp-badge-profit' : 'fp-badge-loss'
                        }`}
                      >
                        فعلی {formatWholeDollar(filteredSim.kpis.netProfit, { signed: true })} · PF{' '}
                        {filteredSim.kpis.profitFactor}
                      </span>
                    </div>
                  </div>

                  <EquityCurveCanvas
                    curve={filteredSim.curve}
                    showDrawdown={true}
                    startingBalance={effectiveMoneyCfg.startingBalance}
                    height={270}
                  />
                </div>

                {/* Left/Inspector: Active Strategy Basket */}
                <div className="lg:col-span-5 fp-card p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Lock className="w-4 h-4 fp-violet shrink-0" />
                      <h3 className="text-[13.5px] font-extrabold fp-text">سبد انتخابی فعلی</h3>
                    </div>
                    <div className="flex items-center gap-1.5 text-[10.5px]">
                      {basketHeaderModels.isMultiRulePerRule ? (
                        <span className="fp-badge fp-badge-violet">مدل مستقل هر ردیف</span>
                      ) : (
                        <>
                          <span className="fp-badge fp-badge-neutral">
                            {SL_MODE_SHORT_LABELS_FA[basketHeaderModels.slMode]}
                          </span>
                          <span dir="ltr" className="fp-badge fp-badge-accent fp-num">
                            {EXIT_MODEL_SHORT_LABELS[basketHeaderModels.exitModel] ??
                              basketHeaderModels.exitModel}
                          </span>
                        </>
                      )}
                      {(activePreviewFilter !== null ||
                        basketRules.length > 0 ||
                        basketSummary.zones.length > 0) && (
                        <button
                          type="button"
                          onClick={() => syncUiFromRules([])}
                          className="text-[10.5px] fp-loss hover:underline cursor-pointer mr-1"
                        >
                          پاک کردن
                        </button>
                      )}
                    </div>
                  </div>

                  {basketRules.length > 0 ? (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] fp-muted">
                        <span>
                          {basketRules.length > 1
                            ? `${basketRules.length.toLocaleString('fa-IR')} قانون مستقل با اولویت از بالا به پایین — مجموع ${
                                basketSummary.zones.length > 0
                                  ? `${basketSummary.zones.length.toLocaleString('fa-IR')} ناحیه`
                                  : 'همه نواحی'
                              }`
                            : `استراتژی فعال فعلی (${
                                basketSummary.zones.length > 0
                                  ? `${basketSummary.zones.length.toLocaleString('fa-IR')} ناحیه`
                                  : 'همه نواحی'
                              }) — برای افزودن نواحی از تب «فیلتر دستی و نواحی» استفاده کنید.`}
                        </span>
                        {basketRules.length > 1 && (
                          <button
                            type="button"
                            onClick={handleUnifyBasket}
                            title="تمام ردیف‌های سبد را در یک قانون واحد ادغام کرده و پربازده‌ترین مدل SL و TP مشترک را انتخاب می‌کند"
                            className="fp-btn-profit flex items-center gap-1 px-2.5 py-1 text-[10.5px] font-bold cursor-pointer shrink-0"
                          >
                            <Sparkles className="w-3 h-3 shrink-0" />
                            <span>یکپارچه‌سازی با بهترین SL/TP واحد</span>
                          </button>
                        )}
                      </div>

                      <div className="space-y-2 max-h-[300px] overflow-y-auto pl-0.5">
                        {basketRules.map((rule, idx) => {
                          const ruleHrsSorted = [...rule.allowedHours].sort((a, b) => a - b);
                          const ruleHrsText =
                            ruleHrsSorted.length === 24
                              ? 'کل ۲۴ ساعت'
                              : ruleHrsSorted.length === 0
                                ? 'هیچ ساعتی'
                                : describeHoursFa(ruleHrsSorted);
                          return (
                            <div
                              key={rule.id}
                              className="fp-well-interactive p-2.5 space-y-2 text-[11px]"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="fp-badge fp-badge-violet">
                                    {rule.label ?? `قانون ${(idx + 1).toLocaleString('fa-IR')}`}
                                  </span>
                                  {rule.allowedTfs.map((tf) => (
                                    <span
                                      key={tf}
                                      dir="ltr"
                                      className="fp-badge fp-badge-accent fp-num"
                                    >
                                      {tf}
                                    </span>
                                  ))}
                                  <span
                                    className={`fp-badge ${
                                      rule.side === 'BUY'
                                        ? 'fp-badge-profit'
                                        : rule.side === 'SELL'
                                          ? 'fp-badge-loss'
                                          : 'fp-badge-neutral'
                                    }`}
                                  >
                                    {rule.side === 'ALL'
                                      ? 'خرید و فروش'
                                      : rule.side === 'BUY'
                                        ? 'فقط خرید'
                                        : 'فقط فروش'}
                                  </span>
                                  <span className="fp-badge fp-badge-warn">
                                    {SL_MODE_SHORT_LABELS_FA[rule.slMode ?? moneyCfg.slModeOverride ?? 'atr_buffer']}
                                  </span>
                                  <span dir="ltr" className="fp-badge fp-badge-neutral fp-num">
                                    {EXIT_MODEL_SHORT_LABELS[rule.exitModel ?? moneyCfg.exitModel] ??
                                      (rule.exitModel ?? moneyCfg.exitModel)}
                                  </span>
                                </div>
                                <div className="flex items-center gap-0.5 shrink-0">
                                  {basketRules.length > 1 && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={idx === 0}
                                        onClick={() => handleMoveBasketRule(rule.id, -1)}
                                        title="افزایش اولویت"
                                        className={`px-1 text-[10.5px] font-bold rounded ${
                                          idx === 0
                                            ? 'fp-soft cursor-default'
                                            : 'fp-muted hover:text-[var(--fp-accent)] cursor-pointer'
                                        }`}
                                      >
                                        ▲
                                      </button>
                                      <button
                                        type="button"
                                        disabled={idx === basketRules.length - 1}
                                        onClick={() => handleMoveBasketRule(rule.id, 1)}
                                        title="کاهش اولویت"
                                        className={`px-1 text-[10.5px] font-bold rounded ${
                                          idx === basketRules.length - 1
                                            ? 'fp-soft cursor-default'
                                            : 'fp-muted hover:text-[var(--fp-accent)] cursor-pointer'
                                        }`}
                                      >
                                        ▼
                                      </button>
                                    </>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => removeBasketRule(rule.id)}
                                    title="حذف این قانون"
                                    className="fp-muted hover:text-[var(--fp-loss)] font-bold cursor-pointer px-1 text-[13px]"
                                  >
                                    ×
                                  </button>
                                </div>
                              </div>

                              <div
                                style={{ borderColor: 'var(--fp-border)' }}
                                className="flex flex-wrap items-center gap-1.5 text-[10.5px] pt-1.5 border-t"
                              >
                                <Clock className="w-3 h-3 fp-warn shrink-0" />
                                <span className="fp-muted">ساعت ایران:</span>
                                <span className="fp-warn font-bold">{ruleHrsText}</span>
                                {ruleHrsSorted.length > 0 && ruleHrsSorted.length < 24 && (
                                  <span dir="ltr" className="text-[9.5px] fp-soft fp-num">
                                    (UTC {ruleHrsSorted.map((h) => String(h).padStart(2, '0')).join(',')})
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap gap-1">
                                {rule.selectedZoneKeys.length === 0 ? (
                                  <span className="text-[10.5px] fp-muted">
                                    همه نواحیِ این تایم‌فریم‌ها
                                  </span>
                                ) : (
                                  rule.selectedZoneKeys.map((zk) => (
                                    <div
                                      key={zk}
                                      className="fp-card inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px]"
                                    >
                                      <bdi dir="ltr" className="fp-num font-bold fp-text">
                                        {zk}
                                      </bdi>
                                      <button
                                        type="button"
                                        onClick={() => toggleZoneKey(zk)}
                                        title="حذف این ناحیه"
                                        className="fp-muted hover:text-[var(--fp-loss)] font-bold cursor-pointer px-0.5"
                                      >
                                        ×
                                      </button>
                                    </div>
                                  ))
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {basketRules.length > 1 && (
                        <div className="fp-callout-profit text-[10.5px] px-2.5 py-1.5">
                          هر گره فقط یک‌بار توسط اولین قانون منطبق (از بالا به پایین) با مدل SL و خروج خودش معامله می‌شود.
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2.5 text-[11.5px]">
                      <div className="fp-well p-3 space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="fp-muted">تایم‌فریم‌ها:</span>
                          {basketSummary.tfs.length === 0 ? (
                            <span className="fp-loss font-bold">هیچ تایم‌فریمی انتخاب نشده</span>
                          ) : (
                            basketSummary.tfs.map((tf) => (
                              <span key={tf} dir="ltr" className="fp-badge fp-badge-accent fp-num">
                                {tf}
                              </span>
                            ))
                          )}
                          <span className="fp-soft">·</span>
                          <span
                            className={`font-bold ${
                              basketSummary.side === 'BUY'
                                ? 'fp-profit'
                                : basketSummary.side === 'SELL'
                                  ? 'fp-loss'
                                  : 'fp-text'
                            }`}
                          >
                            {basketSummary.side === 'ALL'
                              ? 'خرید و فروش'
                              : basketSummary.side === 'BUY'
                                ? 'فقط خرید'
                                : 'فقط فروش'}
                          </span>
                        </div>
                        <div
                          style={{ borderColor: 'var(--fp-border)' }}
                          className="pt-1.5 border-t flex flex-wrap items-center justify-between gap-1.5 text-[10.5px]"
                        >
                          <span className="fp-muted flex items-center gap-1">
                            <Clock className="w-3 h-3 fp-warn" />
                            <span>ساعت ایران ({basketSummary.hoursCount.toLocaleString('fa-IR')}/۲۴):</span>
                          </span>
                          <span className="fp-warn font-bold">{basketSummary.hoursIranText}</span>
                        </div>
                      </div>

                      <div className="fp-well p-3 space-y-2">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="fp-text-secondary font-bold">
                            نواحی انتخاب‌شده (
                            {basketSummary.zones.length > 0
                              ? `${basketSummary.zones.length.toLocaleString('fa-IR')} مورد`
                              : 'همه نواحی'}
                            )
                          </span>
                          {basketSummary.zones.length > 0 && (
                            <button
                              type="button"
                              onClick={() => syncUiFromRules([])}
                              className="text-[10.5px] fp-loss hover:underline cursor-pointer"
                            >
                              پاک کردن
                            </button>
                          )}
                        </div>
                        {basketSummary.zones.length === 0 ? (
                          <div className="text-[11px] fp-muted">
                            ناحیهٔ خاصی قفل نشده؛ همهٔ نواحی داخل تایم‌فریم‌ها و ساعت‌های بالا مجازند.
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5 max-h-[140px] overflow-y-auto">
                            {basketSummary.zones.map(({ key }) => (
                              <div
                                key={key}
                                className="fp-card inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px]"
                              >
                                <bdi dir="ltr" className="fp-num font-bold fp-text">
                                  {key}
                                </bdi>
                                <button
                                  type="button"
                                  onClick={() => toggleZoneKey(key)}
                                  title="حذف این ناحیه"
                                  className="fp-muted hover:text-[var(--fp-loss)] font-bold cursor-pointer px-0.5"
                                >
                                  ×
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: MANUAL FILTERS, HOURS HEATMAP & ZONE CATALOG */}
          {activeSubTab === 'zones' && (
            <div className="space-y-4">
              {/* Filter Studio Card */}
              <div className="fp-card p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] font-bold fp-text-secondary flex items-center gap-1 ml-1">
                      <Filter className="w-3.5 h-3.5 fp-accent" />
                      <span>تایم‌فریم‌ها:</span>
                    </span>
                    {baseReport.allTimeframes.map((tf) => {
                      const active = enabledTfs.has(tf.tfTag);
                      const isPos = tf.sumR >= 0;
                      return (
                        <button
                          key={tf.tfTag}
                          type="button"
                          onClick={() => toggleTf(tf.tfTag)}
                          className={`px-2.5 py-1 border text-[11.5px] font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                            active
                              ? isPos
                                ? 'fp-callout-profit fp-profit'
                                : 'fp-callout-accent fp-accent'
                              : 'fp-well fp-soft line-through opacity-60'
                          }`}
                        >
                          <span dir="ltr" className="fp-num">{tf.tfTag}</span>
                          <span dir="ltr" className={`fp-num text-[10px] ${isPos ? 'fp-profit' : 'fp-loss'}`}>
                            ({tf.sumR >= 0 ? '+' : ''}{tf.sumR.toFixed(0)}R)
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                    <div className="fp-pill-group">
                      {(['ALL', 'BUY', 'SELL'] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => {
                            clearBasketRulesMode();
                            setSideFilter(s);
                          }}
                          data-active={sideFilter === s}
                          style={
                            sideFilter === s
                              ? s === 'BUY'
                                ? { backgroundColor: 'var(--fp-profit)', color: 'var(--fp-on-profit, #ffffff)' }
                                : s === 'SELL'
                                  ? { backgroundColor: 'var(--fp-loss)', color: '#ffffff' }
                                  : undefined
                              : undefined
                          }
                          className="fp-pill-btn font-bold"
                        >
                          {s === 'ALL' ? 'همه جهت‌ها' : s}
                        </button>
                      ))}
                    </div>

                    <div className="fp-pill-group">
                      {(
                        [
                          ['pure_genus', 'جنس خالص گره (بدون تایم‌فریم و اسکیل)'],
                          ['scale_genus', 'جنس فراکتال گره (با حفظ اسکیل)'],
                          ['exact', 'با تایم‌فریم کامل'],
                          ['tf_role_family', 'تایم + خانواده'],
                          ['role_family', 'خانواده'],
                        ] as Array<[NodeGroupingMode, string]>
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            clearBasketRulesMode();
                            setGrouping(mode);
                          }}
                          data-active={grouping === mode}
                          className="fp-pill-btn"
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <label className="fp-well flex items-center gap-1.5 px-2.5 py-1">
                      <span className="fp-muted">حداقل نمونه:</span>
                      <FpNumberField
                        min={2}
                        step={1}
                        value={minSample}
                        onChange={(raw) => updateRuleMinSample(Number(raw) || 3)}
                        widthClass="w-[62px]"
                        inputClassName="fp-warn"
                        ariaLabel="حداقل نمونه"
                      />
                    </label>
                  </div>
                </div>

                {/* Calm Session Presets + 24-Hour Heatmap Grid */}
                <div style={{ borderColor: 'var(--fp-border)' }} className="pt-3 border-t space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-bold fp-text-secondary flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 fp-warn" />
                      <span>ساعت‌های ورود (UTC / ایران — برای روشن/خاموش کردن کلیک کنید)</span>
                    </span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          clearBasketRulesMode();
                          setEnabledHours(new Set(Array.from({ length: 24 }, (_, i) => i)));
                        }}
                        className="fp-accent hover:underline cursor-pointer"
                      >
                        همه ساعت‌ها
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          clearBasketRulesMode();
                          setEnabledHours(
                            new Set(baseReport.hourlySummary.filter((h) => h.sumR > 0).map((h) => h.hourUtc))
                          );
                        }}
                        className="fp-profit hover:underline cursor-pointer"
                      >
                        فقط ساعت‌های مثبت
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {MARKET_SESSION_PRESETS.map((preset) => {
                      const isPresetActive =
                        enabledHours.size === preset.hoursUtc.length &&
                        preset.hoursUtc.every((hr) => enabledHours.has(hr));
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            clearBasketRulesMode();
                            setEnabledHours(new Set(preset.hoursUtc));
                          }}
                          title={`${preset.titleFa} (${preset.iranRangeFa})`}
                          className={`px-2.5 py-1 text-[10.5px] font-semibold transition-all cursor-pointer ${
                            isPresetActive ? 'fp-btn-primary' : 'fp-btn-secondary fp-text-secondary'
                          }`}
                        >
                          <span>{preset.titleFa}</span>
                          <span className="text-[9.5px] opacity-80 mr-1">({preset.iranRangeFa})</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
                    {baseReport.hourlySummary.map((h) => {
                      const active = enabledHours.has(h.hourUtc);
                      const isPos = h.sumR >= 0;
                      const iranTime = utcHourToIranLabel(h.hourUtc);
                      return (
                        <button
                          key={h.hourUtc}
                          type="button"
                          onClick={() => toggleHour(h.hourUtc)}
                          data-active={active}
                          data-pos={isPos}
                          title={`${String(h.hourUtc).padStart(2, '0')}:00 UTC (${iranTime} ایران) · ${h.total} ترید · WR ${h.winRate ?? '—'}% · PF ${h.profitFactor ?? '—'}`}
                          className="fp-hour-btn"
                        >
                          <div dir="ltr" className="fp-num text-[10.5px] font-bold fp-text">
                            {String(h.hourUtc).padStart(2, '0')}:00
                          </div>
                          <div dir="ltr" className="fp-num text-[9px] fp-muted">
                            {iranTime} IR
                          </div>
                          <div dir="ltr" className={`fp-num text-[9.5px] font-bold ${isPos ? 'fp-profit' : 'fp-loss'}`}>
                            {h.sumR >= 0 ? '+' : ''}
                            {h.sumR.toFixed(0)}R
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Direction Summary Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {filteredReport.directionSummary.map((d) => (
                  <div key={d.side} className="fp-card px-4 py-2.5 flex items-center justify-between text-[12px]">
                    <span className={`font-extrabold ${d.side === 'BUY' ? 'fp-profit' : 'fp-loss'}`}>
                      عملکرد جهت {d.side}
                    </span>
                    <div dir="ltr" className="flex items-center gap-4 fp-num">
                      <span className="fp-text-secondary">{d.total} ترید</span>
                      <span className="fp-profit font-bold">WR {d.winRate ?? '—'}%</span>
                      <span className="fp-accent font-bold">PF {d.profitFactor ?? '—'}</span>
                      <span className={`font-extrabold ${d.sumR >= 0 ? 'fp-profit' : 'fp-loss'}`}>
                        {d.sumR >= 0 ? '+' : ''}
                        {d.sumR}R
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Recommended vs Avoid Lists */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <div className="fp-card p-4 space-y-3">
                  <h3 className="text-[13.5px] font-bold fp-profit flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      نواحی خوب و پیشنهادی (
                      <span className="fp-num">{filteredReport.recommendedZones.length}</span>)
                    </span>
                  </h3>
                  {filteredReport.recommendedZones.length === 0 ? (
                    <div className="text-[12px] fp-muted">
                      با حداقل نمونه {minSample} معامله، ناحیه‌ای با PF بالای 1.25 در این فیلتر پیدا نشد.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredReport.recommendedZones.map((item) => (
                        <AnalyzerZoneCard
                          key={item.row.key}
                          item={item}
                          variant="recommended"
                          selectable={true}
                          checked={selectedZoneKeys.has(item.row.key)}
                          onToggle={() => toggleZoneKey(item.row.key)}
                        />
                      ))}
                    </div>
                  )}
                </div>

                <div className="fp-card p-4 space-y-3">
                  <h3 className="text-[13.5px] font-bold fp-loss flex items-center gap-2">
                    <AlertOctagon className="w-4 h-4" />
                    <span>
                      نواحی فرسایشی و ضررده (
                      <span className="fp-num">{filteredReport.avoidZones.length}</span>)
                    </span>
                  </h3>
                  {filteredReport.avoidZones.length === 0 ? (
                    <div className="text-[12px] fp-muted">
                      ناحیهٔ ضررده عمده با این حداقل نمونه در فیلتر فعلی یافت نشد.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredReport.avoidZones.map((item) => (
                        <AnalyzerZoneCard key={item.row.key} item={item} variant="avoid" />
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Rare Exact Setups + Big-Mover Zones */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <div className="fp-card p-4 space-y-3">
                  <div>
                    <h3 className="text-[13.5px] font-bold fp-warn flex items-center gap-2">
                      <Sparkles className="w-4 h-4" />
                      <span>
                        ستاپ‌های دقیق و کمیابِ پرسود (
                        <span className="fp-num">{filteredReport.rareExactSetups.length}</span>)
                      </span>
                    </h3>
                    <p className="text-[11px] fp-muted mt-0.5">
                      اسم دقیق تک‌تک گره‌های سودده با حداقل ۳ معامله و PF ≥ 1.8، حتی در حالت گروه‌بندی خانواده.
                    </p>
                  </div>
                  {filteredReport.rareExactSetups.length === 0 ? (
                    <div className="text-[12px] fp-muted">موردی در فیلتر فعلی یافت نشد.</div>
                  ) : (
                    <div className="space-y-2">
                      {filteredReport.rareExactSetups.map((item) => (
                        <AnalyzerZoneCard
                          key={item.row.key}
                          item={item}
                          variant="rare"
                          selectable={true}
                          checked={selectedZoneKeys.has(item.row.key)}
                          onToggle={() => toggleZoneKey(item.row.key)}
                        />
                      ))}
                    </div>
                  )}
                </div>

                <div className="fp-card p-4 space-y-3">
                  <div>
                    <h3 className="text-[13.5px] font-bold fp-violet flex items-center gap-2">
                      <TrendingUp className="w-4 h-4" />
                      <span>
                        نواحی پرحرکت و شکارچی TP5 / TP6 (
                        <span className="fp-num">{filteredReport.bigMoverZones.length}</span>)
                      </span>
                    </h3>
                    <p className="text-[11px] fp-muted mt-0.5">
                      نواحی با بیشترین درصد رسیدن به TP5 (6R)، TP6 (10R) و بالاترین میانگین حرکت (MFE).
                    </p>
                  </div>
                  {filteredReport.bigMoverZones.length === 0 ? (
                    <div className="text-[12px] fp-muted">
                      در این فیلتر هنوز ناحیه‌ای با حرکت بزرگ یافت نشد.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredReport.bigMoverZones.map((item) => (
                        <AnalyzerZoneCard
                          key={`bm_${item.row.key}`}
                          item={item}
                          variant="big_mover"
                          selectable={true}
                          checked={selectedZoneKeys.has(item.row.key)}
                          onToggle={() => toggleZoneKey(item.row.key)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: STRATEGY RULES & RISK THRESHOLDS */}
          {activeSubTab === 'settings' && (
            <div className="space-y-4 text-[12px]">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Card 1: Execution & Optimizer Behavior */}
                <div className="fp-card p-4 space-y-3">
                  <div className="flex items-center gap-2 font-extrabold fp-text">
                    <Filter className="w-4 h-4 fp-warn shrink-0" />
                    <span>قوانین ساختار و فیلتر معاملات</span>
                  </div>

                  <div className="space-y-2">
                    <label className="fp-well-interactive p-2.5 flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={excludeH4Plus}
                        onChange={(e) => updateRuleExcludeH4(e.target.checked)}
                        style={{ accentColor: 'var(--fp-warn)' }}
                        className="w-4 h-4 mt-0.5 cursor-pointer shrink-0"
                      />
                      <div>
                        <div className="font-bold fp-text">حذف باکس‌های H4 و بالاتر از معاملات</div>
                        <div className="text-[11px] fp-muted">
                          ساختارهای H4، D1 و W1 برای والد و منشأ باقی می‌مانند ولی رویشان ترید باز نمی‌شود.
                        </div>
                      </div>
                    </label>

                    <label className="fp-well-interactive p-2.5 flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={excludeSimpleFlags}
                        onChange={(e) => updateRuleExcludeSimpleFlags(e.target.checked)}
                        style={{ accentColor: 'var(--fp-loss)' }}
                        className="w-4 h-4 mt-0.5 cursor-pointer shrink-0"
                      />
                      <div>
                        <div className="font-bold fp-text">حذف گره‌های ساده و بدون شناسنامه (Flag صعودی/نزولی)</div>
                        <div className="text-[11px] fp-muted">
                          گره‌های Flag ساده بدون والد یا تلاقی به‌طور کامل از تمام آمار، فیلتر دستی و آزمون اعتبارسنجی حذف می‌شوند.
                        </div>
                      </div>
                    </label>
                  </div>
                </div>

                {/* Card 2: Base Exit Model & Sample / SL Constraints */}
                <div className="fp-card p-4 space-y-3">
                  <div className="flex items-center gap-2 font-extrabold fp-text">
                    <Sliders className="w-4 h-4 fp-accent shrink-0" />
                    <span>محدودیت‌های نمونه و مدل خروج پایه</span>
                  </div>

                  <div className="space-y-3">
                    {onChangeExitModel && (
                      <label className="block space-y-1">
                        <span className="text-[11px] fp-muted font-semibold">مدل خروج پایه:</span>
                        <select
                          value={moneyCfg.exitModel}
                          onChange={(e) => onChangeExitModel(e.target.value as ExitStrategyModel)}
                          className="fp-select w-full px-2.5 py-1.5 fp-cyan font-bold"
                        >
                          {EXIT_STRATEGY_MODELS.map((m) => (
                            <option key={m.model} value={m.model}>
                              {m.title}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="fp-well p-3 space-y-1.5 block">
                        <span className="block text-[11px] fp-muted font-semibold">
                          حداقل تعداد معامله (نمونه)
                        </span>
                        <FpNumberField
                          min={2}
                          step={1}
                          value={minSample}
                          onChange={(raw) => updateRuleMinSample(Number(raw) || 3)}
                          widthClass="w-full"
                          inputClassName="fp-warn"
                          ariaLabel="حداقل معامله"
                        />
                      </label>

                      <label
                        title="حداقل فاصلهٔ استاپ‌لاس از ورود به پیپ؛ باکس‌هایی با استاپ کوچک‌تر نادیده گرفته می‌شوند (۰ = بدون فیلتر)"
                        className="fp-well p-3 space-y-1.5 block"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="fp-accent font-semibold">حداقل استاپ مجاز (پیپ)</span>
                          <span className="fp-soft">{effectiveMinStopPips === 0 ? 'غیرفعال' : '۰ = آزاد'}</span>
                        </div>
                        <FpNumberField
                          min={0}
                          step={0.1}
                          value={effectiveMinStopPips}
                          onChange={(raw) => {
                            const n = parseFloat(raw);
                            updateRuleMinStopPips(Number.isFinite(n) ? n : 0);
                          }}
                          widthClass="w-full"
                          inputClassName="fp-accent"
                          ariaLabel="حداقل استاپ مجاز"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </div>

              {/* Card 3: Category Risk Thresholds */}
              <div className="fp-card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-extrabold fp-text">مرزهای ریسک دسته‌بندی استراتژی‌ها</span>
                      <span className="fp-badge fp-badge-profit text-[10px]">
                        ذخیرهٔ خودکار فعال
                      </span>
                      {riskSavedAt > 0 && (
                        <span className="text-[10.5px] fp-profit font-semibold">
                          ذخیره شد ✓
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] fp-muted">
                      با خروج از فیلد، زدن دکمه‌های ▲/▼ یا زدن «ذخیره و بازمحاسبه»، تغییرات خودکار ذخیره می‌شوند.
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        saveRiskThresholds(flushAllRiskDrafts());
                        onNotify('مرزهای ریسک ذخیره و جدول گره‌ها به‌روزرسانی شد.');
                      }}
                      className="fp-btn-primary flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold cursor-pointer"
                    >
                      <Save className="w-3 h-3" />
                      <span>ذخیره و بازمحاسبه</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRiskDrafts({});
                        saveRiskThresholds({ ...DEFAULT_RISK_THRESHOLDS });
                      }}
                      className="fp-btn-secondary flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>برگشت به پیش‌فرض</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        title: 'کم‌ریسک',
                        badgeCls: 'fp-badge fp-badge-profit',
                        cardCls: 'fp-callout-profit',
                        winKey: 'lowMinWinRate' as RiskNumericField,
                        ddPctKey: 'lowMaxEquityDdPct' as RiskNumericField,
                        ddMoneyKey: 'lowMaxEquityDdMoney' as RiskNumericField,
                        unitKey: 'lowDdUnit' as const,
                        weeksKey: 'lowMinActiveWeeks' as RiskNumericField,
                      },
                      {
                        title: 'ریسک متوسط',
                        badgeCls: 'fp-badge fp-badge-warn',
                        cardCls: 'fp-callout-warn',
                        winKey: 'medMinWinRate' as RiskNumericField,
                        ddPctKey: 'medMaxEquityDdPct' as RiskNumericField,
                        ddMoneyKey: 'medMaxEquityDdMoney' as RiskNumericField,
                        unitKey: 'medDdUnit' as const,
                        weeksKey: 'medMinActiveWeeks' as RiskNumericField,
                      },
                      {
                        title: 'پرریسک',
                        badgeCls: 'fp-badge fp-badge-loss',
                        cardCls: 'fp-callout-loss',
                        winKey: 'highMinWinRate' as RiskNumericField,
                        ddPctKey: 'highMaxEquityDdPct' as RiskNumericField,
                        ddMoneyKey: 'highMaxEquityDdMoney' as RiskNumericField,
                        unitKey: 'highDdUnit' as const,
                        weeksKey: 'highMinActiveWeeks' as RiskNumericField,
                      },
                    ]
                  ).map((grp) => {
                    const ddUnit = riskThresholds[grp.unitKey];
                    const isUsd = ddUnit === 'usd';
                    const activeDdKey = isUsd ? grp.ddMoneyKey : grp.ddPctKey;
                    return (
                      <div key={grp.winKey} className={`p-3 space-y-2 ${grp.cardCls}`}>
                        <div className="flex items-center justify-between">
                          <span className={grp.badgeCls}>{grp.title}</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <label className="block space-y-1">
                            <span className="block text-[10.5px] fp-text-secondary truncate">
                              حداقل وین‌ریت (٪)
                            </span>
                            <FpNumberField
                              min={0}
                              max={100}
                              step={1}
                              value={riskDrafts[grp.winKey] ?? String(riskThresholds[grp.winKey])}
                              onChange={(raw) =>
                                setRiskDrafts((prev) => ({ ...prev, [grp.winKey]: raw }))
                              }
                              onStep={(next) => commitRiskDraft(grp.winKey, next)}
                              onBlur={() => commitRiskDraft(grp.winKey)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitRiskDraft(grp.winKey);
                              }}
                              widthClass="w-full"
                              ariaLabel={`${grp.title} - حداقل وین‌ریت (٪)`}
                            />
                          </label>

                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10.5px] fp-text-secondary truncate">
                                سقف افت ({isUsd ? '$' : '٪'})
                              </span>
                              <div
                                className="fp-pill-group text-[10px] shrink-0"
                                role="group"
                                aria-label={`واحد سقف افت ${grp.title}`}
                              >
                                {(['pct', 'usd'] as const).map((unit) => (
                                  <button
                                    key={unit}
                                    type="button"
                                    data-active={ddUnit === unit}
                                    onClick={() => switchRiskDdUnit(grp.unitKey, activeDdKey, unit)}
                                    title={unit === 'pct' ? 'سقف افت به درصد (٪)' : 'سقف افت به دلار ($)'}
                                    className="fp-pill-btn !px-1.5 !py-0.5 font-bold cursor-pointer"
                                  >
                                    {unit === 'pct' ? '٪' : '$'}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <FpNumberField
                              min={0}
                              max={isUsd ? undefined : 100}
                              step={isUsd ? 1 : 0.5}
                              value={riskDrafts[activeDdKey] ?? String(riskThresholds[activeDdKey])}
                              onChange={(raw) =>
                                setRiskDrafts((prev) => ({ ...prev, [activeDdKey]: raw }))
                              }
                              onStep={(next) => commitRiskDraft(activeDdKey, next)}
                              onBlur={() => commitRiskDraft(activeDdKey)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitRiskDraft(activeDdKey);
                              }}
                              widthClass="w-full"
                              ariaLabel={`${grp.title} - سقف افت حساب (${isUsd ? '$' : '٪'})`}
                            />
                          </div>

                          <label className="block space-y-1">
                            <span className="block text-[10.5px] fp-text-secondary truncate">
                              حداقل هفتهٔ فعال
                            </span>
                            <FpNumberField
                              min={1}
                              step={1}
                              value={riskDrafts[grp.weeksKey] ?? String(riskThresholds[grp.weeksKey])}
                              onChange={(raw) =>
                                setRiskDrafts((prev) => ({ ...prev, [grp.weeksKey]: raw }))
                              }
                              onStep={(next) => commitRiskDraft(grp.weeksKey, next)}
                              onBlur={() => commitRiskDraft(grp.weeksKey)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitRiskDraft(grp.weeksKey);
                              }}
                              widthClass="w-full"
                              ariaLabel={`${grp.title} - حداقل هفتهٔ فعال`}
                            />
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
