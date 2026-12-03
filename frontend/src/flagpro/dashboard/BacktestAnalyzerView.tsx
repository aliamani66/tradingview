import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  Filter,
  Lock,
  RotateCcw,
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
  countOptimizerCombinations,
  describeAppliedProfile,
  extractStrategyCategories,
  filterTradesForAnalyzer,
  loadAnalyzerRules,
  MARKET_SESSION_PRESETS,
  OptimizerGoal,
  OptimizerProfile,
  pickDefaultCategory,
  saveAnalyzerRules,
  SL_MODE_LABELS_FA,
  sortCategoryProfiles,
  STRATEGY_CATEGORY_LABELS_FA,
  STRATEGY_CATEGORY_ORDER,
  StrategyCategories,
  StrategyCategoryId,
  StrategyRankSortBy,
  utcHourToIranLabel,
} from './backtestAnalyzer';
import { describeHoursFa, SL_MODE_SHORT_LABELS_FA } from '../ui/zoneLockSummary';
import { EquityCurveCanvas } from './EquityCurveCanvas';
import {
  commitRiskField,
  DEFAULT_RISK_THRESHOLDS,
  RISK_CLASS_LABELS_FA,
  RiskThresholds,
  sanitizeRiskThresholds,
} from './riskClasses';
import {
  buildNodeTypeTable,
  EXIT_MODEL_SHORT_LABELS,
  NodeGroupingMode,
  nodeGroupKeyOf,
  nodeTypeKeyOf,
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
  categories?: StrategyCategories | null;
  onCategoriesChange?: (next: StrategyCategories | null) => void;
  activeCategory?: StrategyCategoryId | null;
  onActiveCategoryChange?: (next: StrategyCategoryId | null) => void;
  selectedStrategy?: SelectedStrategyRef | null;
  onSelectedStrategyChange?: (next: SelectedStrategyRef | null) => void;
  maxEqDdCapPct?: number;
  onMaxEqDdCapPctChange?: (next: number) => void;
  rankSortBy?: StrategyRankSortBy;
  onRankSortByChange?: (next: StrategyRankSortBy) => void;
}

const ALL_TF_TAGS = ['W1', 'D1', 'H4', 'H1', 'M15', 'M5', 'M1'];
const MACRO_TF_TAGS = new Set(['H4', 'D1', 'W1']);

export interface SelectedStrategyRef {
  category: StrategyCategoryId;
  rank: number;
  profileKey: string;
}

export function profileSelectionKey(prof: OptimizerProfile): string {
  const sortedZones = prof.selectedZoneKeys.slice().sort().join(',');
  return `${prof.slMode}|${prof.exitModel}|${prof.sessionId}|${prof.side}|${prof.allowedTfs.join(',')}|${sortedZones}`;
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
  categories: categoriesProp,
  onCategoriesChange,
  activeCategory: activeCategoryProp,
  onActiveCategoryChange,
  selectedStrategy: selectedStrategyProp,
  onSelectedStrategyChange,
  maxEqDdCapPct: maxEqDdCapPctProp,
  onMaxEqDdCapPctChange,
  rankSortBy: rankSortByProp,
  onRankSortByChange,
}) => {
  const userTouchedRef = React.useRef<boolean>(false);
  const initialRules = useMemo(() => loadAnalyzerRules(), []);
  const [excludeH4Plus, setExcludeH4Plus] = useState<boolean>(initialRules.excludeH4Plus);
  const [autoRunSmart, setAutoRunSmart] = useState<boolean>(initialRules.autoRunSmart);
  const [preferredGoal, setPreferredGoal] = useState<OptimizerGoal>(initialRules.preferredGoal);
  const [grouping, setGrouping] = useState<NodeGroupingMode>(
    activeFilter?.grouping ?? 'exact'
  );
  const [minSample, setMinSample] = useState<number>(initialRules.minSample);
  const [autoAuditLines, setAutoAuditLines] = useState<string[] | null>(null);
  const [riskThresholds, setRiskThresholds] = useState<RiskThresholds>(initialRules.risk);

  const [localCategories, setLocalCategories] = useState<StrategyCategories | null>(null);
  const categories = categoriesProp !== undefined ? categoriesProp : localCategories;
  const setCategories = (
    next: StrategyCategories | null | ((prev: StrategyCategories | null) => StrategyCategories | null)
  ) => {
    const resolved = typeof next === 'function' ? next(categories) : next;
    if (onCategoriesChange) onCategoriesChange(resolved);
    else setLocalCategories(resolved);
  };

  const [localActiveCategory, setLocalActiveCategory] = useState<StrategyCategoryId | null>(null);
  const activeCategory =
    activeCategoryProp !== undefined ? activeCategoryProp : localActiveCategory;
  const setActiveCategory = (
    next:
      | StrategyCategoryId
      | null
      | ((prev: StrategyCategoryId | null) => StrategyCategoryId | null)
  ) => {
    const resolved = typeof next === 'function' ? next(activeCategory) : next;
    if (onActiveCategoryChange) onActiveCategoryChange(resolved);
    else setLocalActiveCategory(resolved);
  };

  // Ranks restart at 1 in every tab, so the selected row is remembered together with its tab and profile key.
  const [localSelectedStrategy, setLocalSelectedStrategy] = useState<SelectedStrategyRef | null>(
    null
  );
  const selectedStrategy =
    selectedStrategyProp !== undefined ? selectedStrategyProp : localSelectedStrategy;
  const setSelectedStrategy = (
    next:
      | SelectedStrategyRef
      | null
      | ((prev: SelectedStrategyRef | null) => SelectedStrategyRef | null)
  ) => {
    const resolved = typeof next === 'function' ? next(selectedStrategy) : next;
    if (onSelectedStrategyChange) onSelectedStrategyChange(resolved);
    else setLocalSelectedStrategy(resolved);
  };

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

  const mergedProfileKeys = useMemo(
    () =>
      new Set(
        basketRules.flatMap((r) =>
          r.profileKeys && r.profileKeys.length > 0 ? r.profileKeys : [r.id]
        )
      ),
    [basketRules]
  );

  const [localRankSortBy, setLocalRankSortBy] = useState<StrategyRankSortBy>('category_default');
  const rankSortBy = rankSortByProp !== undefined ? rankSortByProp : localRankSortBy;
  const setRankSortBy = (next: StrategyRankSortBy) => {
    if (onRankSortByChange) onRankSortByChange(next);
    else setLocalRankSortBy(next);
  };

  const [localMaxEqDdCapPct, setLocalMaxEqDdCapPct] = useState<number>(0);
  const maxEqDdCapPct = maxEqDdCapPctProp !== undefined ? maxEqDdCapPctProp : localMaxEqDdCapPct;
  const setMaxEqDdCapPct = (next: number) => {
    if (onMaxEqDdCapPctChange) onMaxEqDdCapPctChange(next);
    else setLocalMaxEqDdCapPct(next);
  };

  const initialUnion = useMemo(
    () => (basketRules.length > 0 ? deriveUnionFromRules(basketRules) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const effectiveRawSetups = useMemo(
    () => rawSetups ?? trades.map((t) => t.setup),
    [rawSetups, trades]
  );

  const optimizerGridCount = useMemo(
    () => countOptimizerCombinations(effectiveRawSetups, excludeH4Plus),
    [effectiveRawSetups, excludeH4Plus]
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

  const updateRuleExcludeH4 = (next: boolean) => {
    setExcludeH4Plus(next);
    saveAnalyzerRules({
      excludeH4Plus: next,
      minSample,
      autoRunSmart,
      preferredGoal,
      risk: riskThresholds,
    });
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
    saveAnalyzerRules({
      excludeH4Plus,
      minSample: clean,
      autoRunSmart,
      preferredGoal,
      risk: riskThresholds,
    });
  };

  const updateRuleAutoSmart = (next: boolean) => {
    setAutoRunSmart(next);
    saveAnalyzerRules({
      excludeH4Plus,
      minSample,
      autoRunSmart: next,
      preferredGoal,
      risk: riskThresholds,
    });
  };

  const saveRiskThresholds = (raw: RiskThresholds) => {
    const clean = sanitizeRiskThresholds(raw);
    setRiskThresholds(clean);
    saveAnalyzerRules({ excludeH4Plus, minSample, autoRunSmart, preferredGoal, risk: clean });
    onRiskThresholdsChange?.(clean);
  };

  // A limit box keeps what is being typed here; it is committed (sanitized, saved, search rerun) once, on blur or Enter.
  const [riskDrafts, setRiskDrafts] = useState<Partial<Record<keyof RiskThresholds, string>>>({});
  const commitRiskDraft = (field: keyof RiskThresholds) => {
    const draft = riskDrafts[field];
    if (draft === undefined) return;
    setRiskDrafts((prev) => {
      const { [field]: _gone, ...rest } = prev;
      return rest;
    });
    const next = commitRiskField(riskThresholds, field, draft);
    if (next !== riskThresholds) saveRiskThresholds(next);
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

  // Live-sync analyzer filters across all dashboard menus without switching tabs
  const lastSyncedSigRef = React.useRef<string>('');
  useEffect(() => {
    if (!onSyncFilter) return;
    if (autoSmartPaused && !activeFilter && !userTouchedRef.current) return;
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
    const nextPayload: AnalyzerDashboardFilter | null = isDefaultUnfiltered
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
    const sig = nextPayload
      ? `${nextPayload.allowedTfs.join(',')}|${nextPayload.allowedHours.join(',')}|${nextPayload.side}|${nextPayload.selectedZoneKeys.join(',')}|${nextPayload.grouping}|${rulesSig}`
      : 'NULL';
    if (lastSyncedSigRef.current === sig) return;
    lastSyncedSigRef.current = sig;
    onSyncFilter(nextPayload);
  }, [enabledTfs, enabledHours, sideFilter, selectedZoneKeys, grouping, basketRules, onSyncFilter, autoSmartPaused, excludeH4Plus]);

  const datasetSig = useMemo(
    () => buildAnalyzerDatasetSig(effectiveRawSetups),
    [effectiveRawSetups]
  );

  // Re-evaluate top-20 strategies when capital/rules/cap/dataset change (completely independent of exitModel/slMode!)
  useEffect(() => {
    if (!categories || effectiveRawSetups.length === 0) return;
    const next = extractStrategyCategories({
      rawSetups: effectiveRawSetups,
      moneyCfg,
      excludeH4AndAbove: excludeH4Plus,
      minSample,
      maxEquityDdCapPct: maxEqDdCapPct > 0 ? maxEqDdCapPct : undefined,
      riskThresholds,
      topNPerCategory: 20,
    });
    setCategories(next);
    setSelectedStrategy((prev) => reconcileSelectedStrategy(prev, next));
    // Keep the open tab while it still has rows; otherwise move to the first tab that does.
    setActiveCategory((prev) => (prev && next[prev].length > 0 ? prev : pickDefaultCategory(next)));
  }, [moneyCfg.startingBalance, moneyCfg.lotSize, moneyCfg.pipValuePerStdLot, moneyCfg.commissionPerLot, excludeH4Plus, minSample, maxEqDdCapPct, riskThresholds, datasetSig]);

  // Unfiltered baseline (so hourly & TF cards always show full picture + baseline KPIs)
  const baseReport = useMemo(
    () =>
      analyzeBacktestRun({
        trades,
        minTimeMs,
        maxTimeMs,
        grouping,
        minSample,
      }),
    [trades, minTimeMs, maxTimeMs, grouping, minSample]
  );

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

  // Live Equity Curves (Unfiltered vs Filtered) computed directly with unified per-rule SL/Exit
  const baseSim = useMemo(
    () => computePortfolioSimulation(effectiveRawSetups, moneyCfg),
    [effectiveRawSetups, moneyCfg]
  );
  const filteredSim = useMemo(
    () =>
      computePortfolioSimulation(effectiveRawSetups, {
        ...moneyCfg,
        zoneFilter: activePreviewFilter,
        usePerRuleModels: basketOverrideMode === 'per_rule',
      }),
    [effectiveRawSetups, moneyCfg, activePreviewFilter, basketOverrideMode]
  );

  const filteredReport = useMemo(
    () =>
      analyzeBacktestRun({
        trades: filteredSim.evaluatedTrades,
        minTimeMs,
        maxTimeMs,
        grouping,
        minSample,
      }),
    [filteredSim.evaluatedTrades, minTimeMs, maxTimeMs, grouping, minSample]
  );

  const clearBasketRulesMode = () => {
    setBasketRules([]);
    setSelectedStrategy(null);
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

  const applyProfile = (
    prof: OptimizerProfile,
    notifyUser = true,
    category: StrategyCategoryId | null = activeCategory
  ) => {
    userTouchedRef.current = true;
    onResumeAutoSmart?.();
    setGrouping('exact');
    setEnabledTfs(new Set(prof.allowedTfs));
    setEnabledHours(new Set(prof.allowedHours));
    setSideFilter(prof.side);
    setSelectedZoneKeys(new Set(prof.selectedZoneKeys));
    const pKey = profileSelectionKey(prof);
    const catLabel = category ? `${STRATEGY_CATEGORY_LABELS_FA[category]} #${prof.rank}` : `رتبه #${prof.rank}`;
    const rule = buildRuleFromProfile(prof, catLabel);
    const srcTag: ZoneSourceTag = {
      label: catLabel,
      hoursIran: describeHoursFa(prof.allowedHours),
    };
    const nextSources: Record<string, ZoneSourceTag[]> = {};
    for (const zk of prof.selectedZoneKeys) {
      nextSources[zk] = [srcTag];
    }
    setBasketRules([rule]);
    setSelectedStrategy(
      category ? { category, rank: prof.rank, profileKey: pKey } : null
    );
    setZoneSources(nextSources);
    onBasketOverrideModeChange?.('per_rule');
    onChangeSlMode?.(prof.slMode);
    onChangeExitModel?.(prof.exitModel);
    onBasketOverrideModeChange?.('per_rule');
    if (notifyUser) {
      onNotify(`رتبه #${prof.rank} (${prof.slModeTitleFa} · ${prof.exitModelTitleFa}) اعمال شد — ${prof.trades} معامله · PF ${prof.profitFactor}`);
    }
  };

  const mergeProfile = (
    prof: OptimizerProfile,
    category: StrategyCategoryId | null = activeCategory
  ) => {
    const hasExisting =
      basketRules.length > 0 ||
      selectedStrategy !== null ||
      mergedProfileKeys.size > 0 ||
      selectedZoneKeys.size > 0;
    if (!hasExisting) {
      applyProfile(prof, true, category);
      return;
    }
    userTouchedRef.current = true;
    onResumeAutoSmart?.();
    const catLabel = category ? `${STRATEGY_CATEGORY_LABELS_FA[category]} #${prof.rank}` : `رتبه #${prof.rank}`;
    const baseRules: ZoneFilterRule[] =
      basketRules.length > 0
        ? basketRules
        : [
            {
              id: selectedStrategy?.profileKey ?? 'manual',
              label: selectedStrategy
                ? `${STRATEGY_CATEGORY_LABELS_FA[selectedStrategy.category]} #${selectedStrategy.rank}`
                : 'انتخاب دستی',
              allowedTfs:
                enabledTfs.size > 0 ? Array.from(enabledTfs) : [...OPTIMIZER_TRADABLE_TFS],
              allowedHours: Array.from(enabledHours).sort((a, b) => a - b),
              side: sideFilter,
              selectedZoneKeys: Array.from(selectedZoneKeys),
              grouping,
              slMode: moneyCfg.slModeOverride ?? 'atr_buffer',
              exitModel: moneyCfg.exitModel,
              ...(selectedStrategy?.profileKey
                ? { profileKeys: [selectedStrategy.profileKey] }
                : {}),
            },
          ];
    const nextRules = mergeRuleIntoBasket(baseRules, prof, catLabel);
    const merged = mergeProfilesIntoSelection(
      {
        allowedTfs: Array.from(enabledTfs),
        allowedHours: Array.from(enabledHours),
        side: sideFilter,
        selectedZoneKeys: Array.from(selectedZoneKeys),
        hasSelection: true,
      },
      prof
    );
    const srcTag: ZoneSourceTag = {
      label: catLabel,
      hoursIran: describeHoursFa(prof.allowedHours),
    };
    setBasketRules(nextRules);
    onBasketOverrideModeChange?.('per_rule');
    setGrouping('exact');
    setEnabledTfs(new Set(merged.allowedTfs));
    setEnabledHours(new Set(merged.allowedHours));
    setSideFilter(merged.side);
    setSelectedZoneKeys(new Set(merged.selectedZoneKeys));
    setZoneSources((prev) => {
      const next: Record<string, ZoneSourceTag[]> = { ...prev };
      for (const zk of prof.selectedZoneKeys) {
        const list = next[zk] ?? [];
        if (!list.some((x) => x.label === srcTag.label)) {
          next[zk] = [...list, srcTag];
        }
      }
      return next;
    });
    onNotify(
      `${catLabel} با ساعت‌ها و جهت مستقل به سبد اضافه شد — ${nextRules.length} قانون (${merged.selectedZoneKeys.length === 0 ? 'همه نواحی' : `${merged.selectedZoneKeys.length} ناحیه`})`
    );
  };

  const sortedTopProfiles = useMemo(() => {
    if (!categories || !activeCategory) return null;
    return sortCategoryProfiles(categories[activeCategory], rankSortBy);
  }, [categories, activeCategory, rankSortBy]);

  const applySmartPreset = (opts?: { applyFilter?: boolean; notifyUser?: boolean }) => {
    const applyFilter = opts?.applyFilter ?? true;
    const notifyUser = opts?.notifyUser ?? true;
    // 1. Run deterministic multi-dimensional grid search independent of current UI exit/SL selection
    const cats = extractStrategyCategories({
      rawSetups: effectiveRawSetups,
      moneyCfg,
      excludeH4AndAbove: excludeH4Plus,
      minSample,
      maxEquityDdCapPct: maxEqDdCapPct > 0 ? maxEqDdCapPct : undefined,
      riskThresholds,
      topNPerCategory: 20,
    });
    // The open tab stays while it has rows; otherwise the first tab with rows opens.
    const chosenCategory =
      activeCategory && cats[activeCategory].length > 0 ? activeCategory : pickDefaultCategory(cats);
    const profiles = chosenCategory ? cats[chosenCategory] : [];
    setCategories(cats);
    setActiveCategory(chosenCategory);

    // 2. Also compute full audit across all allowed TFs (including profitable M1 setups!)
    const allowedBasePool = excludeH4Plus
      ? trades.filter((t) => !MACRO_TF_TAGS.has(t.setup.tfTag || ''))
      : trades;
    const exactRows = buildNodeTypeTable(allowedBasePool, { minSample, grouping: 'exact', slMode: moneyCfg.slModeOverride });
    const winningExact = exactRows.filter(
      (r) => r.total >= minSample && (r.profitFactor ?? 0) >= 1.0 && r.netMoney > 0
    );

    const m1Kept = winningExact.filter((r) => r.tfTag === 'M1');
    const m5m15Kept = winningExact.filter((r) => r.tfTag === 'M5' || r.tfTag === 'M15');
    const badHours = baseReport.hourlySummary.filter(
      (h) => (h.profitFactor ?? 0) < 0.75 && h.sumR <= -8
    );

    if (applyFilter) {
      if (profiles.length > 0) {
        // A wiped-account profile is only shown with a warning; it is never applied automatically.
        const pick = profiles.find((p) => !p.accountWiped);
        if (pick) applyProfile(pick, notifyUser, chosenCategory);
      } else {
        const winKeys = new Set(winningExact.map((r) => r.key));
        const winTfs = new Set(winningExact.map((r) => r.tfTag));
        setGrouping('exact');
        if (winTfs.size > 0) setEnabledTfs(winTfs);
        setSelectedZoneKeys(winKeys);
      }
    }

    // O-07: the headline comes from the profile itself (its models, session, side, zones), not from the top bar.
    const headlineProfile = profiles.find((p) => !p.accountWiped);
    let headline: string;
    if (headlineProfile) {
      const zonePool = excludeH4Plus
        ? effectiveRawSetups.filter((s) => !MACRO_TF_TAGS.has(s.tfTag || ''))
        : effectiveRawSetups;
      const totalZones = new Set(zonePool.map((s) => nodeTypeKeyOf(s))).size;
      const netBefore = computePortfolioSimulation(
        zonePool,
        {
          ...moneyCfg,
          slModeOverride: headlineProfile.slMode,
          exitModel: headlineProfile.exitModel,
        },
        { kpisOnly: true }
      ).kpis.netProfit;
      headline = describeAppliedProfile({
        profile: headlineProfile,
        applied: applyFilter,
        totalZones,
        netBefore,
      });
    } else if (profiles.length > 0) {
      headline = '⚠️ همهٔ پیشنهادها با این لات حساب را صفر می‌کنند؛ چیزی اعمال نشد.';
    } else {
      headline = `✅ بررسی کامل انجام شد (${excludeH4Plus ? 'H4/D1/W1 از معاملات کنار گذاشته شدند' : 'همه تایم‌ها'}): ${winningExact.length} ناحیه سودده (با حداقل ${minSample} معامله و PF ≥ 1.0) شناسایی شد.`;
    }

    const lines: string[] = [
      headline,
      m1Kept.length > 0
        ? `🎯 از تایم‌فریم ۱ دقیقه (M1) ${m1Kept.length} ستاپ سودده نگه داشته شد: ${m1Kept.slice(0, 6).map((x) => `${x.key} (PF ${x.profitFactor})`).join(' · ')}`
        : `⏱️ در تایم‌فریم ۱ دقیقه (M1) ناحیه سودده‌ای با حداقل ${minSample} معامله یافت نشد.`,
      m5m15Kept.length > 0
        ? `🏆 برترین نواحی M5 و M15: ${m5m15Kept.slice(0, 6).map((x) => `${x.key} (WR ${x.winRate}% · PF ${x.profitFactor})`).join(' · ')}`
        : '',
      badHours.length > 0
        ? `🕒 ساعت‌های تله استاپ (UTC): ${badHours.map((h) => `${String(h.hourUtc).padStart(2, '0')}:00 (${h.sumR}R)`).join(' · ')}`
        : `🕒 همه ساعت‌های روز متعادل بودند.`,
    ].filter(Boolean);

    setAutoAuditLines(lines);
  };

  // Auto-run smart analysis on open or when dataset changes if enabled
  const lastDatasetSigRef = React.useRef<string>('');
  useEffect(() => {
    if (effectiveRawSetups.length === 0) {
      lastDatasetSigRef.current = '';
      return;
    }
    if (!autoRunSmart) return;
    if (lastDatasetSigRef.current === datasetSig && categories !== null) return;
    lastDatasetSigRef.current = datasetSig;
    applySmartPreset({
      applyFilter: !activeFilter && !autoSmartPaused && basketRules.length === 0,
      notifyUser: false,
    });
  }, [autoRunSmart, datasetSig, categories === null]);

  const resetFilters = () => {
    userTouchedRef.current = false;
    setEnabledTfs(
      new Set(
        excludeH4Plus ? ALL_TF_TAGS.filter((tf) => !MACRO_TF_TAGS.has(tf)) : ALL_TF_TAGS
      )
    );
    setEnabledHours(new Set(Array.from({ length: 24 }, (_, i) => i)));
    setSideFilter('ALL');
    setSelectedZoneKeys(new Set());
    setAutoAuditLines(null);
    setCategories(null);
    setActiveCategory(null);
    setSelectedStrategy(null);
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
      setSelectedStrategy(null);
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
    const nextKeys = new Set(
      nextRules.flatMap((r) => (r.profileKeys && r.profileKeys.length > 0 ? r.profileKeys : [r.id]))
    );
    setSelectedStrategy((prev) => (prev && nextKeys.has(prev.profileKey) ? prev : null));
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

  const handleApplyToChart = () => {
    const multiSource =
      basketRules.length > 1
        ? `${basketRules.length} ردیف (${basketRules.map((r) => r.label).filter(Boolean).join(' + ')})`
        : basketRules.length === 1
        ? basketRules[0].label
        : selectedStrategy
        ? `${STRATEGY_CATEGORY_LABELS_FA[selectedStrategy.category]} · رتبه #${selectedStrategy.rank}`
        : 'انتخاب دستی';
    const lock = buildZoneLockFromSelection({
      filter: {
        allowedTfs: Array.from(enabledTfs),
        allowedHours: Array.from(enabledHours),
        side: sideFilter,
        selectedZoneKeys: Array.from(selectedZoneKeys),
        grouping,
        ...(basketRules.length > 0 ? { rules: basketRules } : {}),
      },
      exitModel: moneyCfg.exitModel,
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

  if (trades.length === 0) {
    return (
      <div className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-6 text-center text-slate-400 text-[13px]">
        هنوز معامله‌ای در منبع فعلی وجود ندارد. ابتدا از تب «بک‌تست عمیق» یک اجرا بگیرید.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="fp-card-elevated p-4 flex flex-wrap items-center justify-between gap-3 border-r-2 border-r-[#38bdf8]">
        <div>
          <h2 className="text-[15px] font-extrabold text-[#38bdf8] flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-400" />
            <span>آزمایشگاه فیلتر و تحلیلگر هوشمند نواحی</span>
          </h2>
          <p className="text-[11.5px] text-slate-300 mt-0.5">
            تایم‌فریم‌ها، ساعت‌های معامله و جهت را تیک بزنید یا از جدول ۲۰ استراتژی برتر استفاده کنید.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <button
            type="button"
            onClick={handleApplyToEquity}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0284c7] hover:bg-[#0369a1] text-white font-bold cursor-pointer shadow"
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span>
              اعمال روی نمودار اکوئیتی
              {selectedZoneKeys.size > 0 ? ` (${selectedZoneKeys.size} ناحیه)` : ''}
            </span>
          </button>

          {onApplyToChart && (
            <button
              type="button"
              onClick={handleApplyToChart}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-bold cursor-pointer shadow"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>
                اعمال روی اندیکاتور فلگ‌پرو
                {selectedZoneKeys.size > 0 ? ` (${selectedZoneKeys.size} ناحیه)` : ''}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => applySmartPreset()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer shadow"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>بررسی هوشمند و حذف نواحی بد</span>
          </button>

          <button
            type="button"
            onClick={resetFilters}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#111a2e] hover:bg-slate-800 border border-slate-700/70 text-slate-200 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>ریست</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopySummary()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold cursor-pointer"
          >
            <ClipboardCopy className="w-3.5 h-3.5" />
            <span>کپی گزارش</span>
          </button>
        </div>
      </div>

      {/* Strategy Rules Settings Strip (Visible & Persisted) */}
      <div className="fp-card p-4 space-y-3 text-[12px] border-r-2 border-r-amber-400">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <span className="font-extrabold text-amber-300 flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5" />
              <span>قوانین ثابت و مدل خروج:</span>
            </span>
            <label className="flex items-center gap-2 cursor-pointer text-slate-200 font-semibold">
              <input
                type="checkbox"
                checked={excludeH4Plus}
                onChange={(e) => updateRuleExcludeH4(e.target.checked)}
                className="w-4 h-4 accent-amber-400 cursor-pointer"
              />
              <span>باکس‌های H4 و بالاتر (H4, D1, W1) در محاسبات بمانند ولی معامله نشوند</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-emerald-300 font-bold">
              <input
                type="checkbox"
                checked={autoRunSmart}
                onChange={(e) => updateRuleAutoSmart(e.target.checked)}
                className="w-4 h-4 accent-emerald-500 cursor-pointer"
              />
              <span>بررسی هوشمند اتوماتیک فعال باشد</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onChangeExitModel && (
              <label className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#060911] border border-slate-700/70">
                <span className="text-slate-300">مدل خروج:</span>
                <select
                  value={moneyCfg.exitModel}
                  onChange={(e) => onChangeExitModel(e.target.value as ExitStrategyModel)}
                  className="fp-select px-2 py-0.5 text-cyan-300 font-bold"
                >
                  {EXIT_STRATEGY_MODELS.map((m) => (
                    <option key={m.model} value={m.model}>
                      {m.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#060911] border border-slate-700/70">
              <span className="text-slate-300">حداقل معامله:</span>
              <input
                type="number"
                min={2}
                step={1}
                value={minSample}
                onChange={(e) => updateRuleMinSample(Number(e.target.value) || 3)}
                dir="ltr"
                className="fp-input fp-num w-14 px-1.5 py-0.5 text-center text-amber-300 font-bold"
              />
            </label>
          </div>
        </div>

        {/* Separated Risk Thresholds Panel */}
        <div className="pt-3 border-t border-[rgba(148,163,184,0.14)] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-slate-200">مرزهای ریسک دسته‌بندی:</span>
              <span className="text-[11px] text-slate-400">
                شرایط ورود استراتژی‌ها به تب‌های «کم‌ریسک» و «ریسک متوسط»
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setRiskDrafts({});
                saveRiskThresholds({ ...DEFAULT_RISK_THRESHOLDS });
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#111a2e] hover:bg-slate-800 border border-slate-700/70 text-[11px] text-slate-200 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>برگشت به پیش‌فرض</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {(
              [
                {
                  title: 'کم‌ریسک',
                  badgeCls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
                  cardCls: 'border-emerald-500/35 bg-emerald-950/15',
                  winKey: 'lowMinWinRate' as keyof RiskThresholds,
                  ddKey: 'lowMaxEquityDdPct' as keyof RiskThresholds,
                  weeksKey: 'lowMinActiveWeeks' as keyof RiskThresholds,
                },
                {
                  title: 'ریسک متوسط',
                  badgeCls: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
                  cardCls: 'border-amber-500/35 bg-amber-950/15',
                  winKey: 'medMinWinRate' as keyof RiskThresholds,
                  ddKey: 'medMaxEquityDdPct' as keyof RiskThresholds,
                  weeksKey: 'medMinActiveWeeks' as keyof RiskThresholds,
                },
              ]
            ).map((grp) => (
              <div
                key={grp.winKey}
                className={`rounded-lg border p-3 space-y-2 ${grp.cardCls}`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`px-2 py-0.5 rounded border text-[11px] font-extrabold ${grp.badgeCls}`}
                  >
                    {grp.title}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  {(
                    [
                      ['حداقل وین‌ریت (٪)', grp.winKey, 1],
                      ['سقف افت حساب (٪)', grp.ddKey, 0.5],
                      ['حداقل هفتهٔ فعال', grp.weeksKey, 1],
                    ] as Array<[string, keyof RiskThresholds, number]>
                  ).map(([label, key, step]) => (
                    <label key={key} className="block space-y-1">
                      <span className="block text-[10.5px] text-slate-300 truncate">
                        {label}
                      </span>
                      <input
                        type="number"
                        min={0}
                        step={step}
                        value={riskDrafts[key] ?? String(riskThresholds[key])}
                        onChange={(e) =>
                          setRiskDrafts((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        onBlur={() => commitRiskDraft(key)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRiskDraft(key);
                        }}
                        dir="ltr"
                        className="fp-input fp-num w-full px-2 py-1 text-center text-white font-bold text-[12px]"
                      />
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Top-20 Deterministic Grid-Search Strategies Table */}
      {categories && (
        <div className="fp-card p-4 space-y-3 border-r-2 border-r-[#38bdf8]">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="text-[13.5px] font-extrabold text-white flex flex-wrap items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
              <span>۲۰ استراتژی برتر استخراج‌شده (جستجوی قطعی {optimizerGridCount.toLocaleString('fa-IR')} ترکیب — «اعمال» جایگزین و «+ افزودن» نواحی را جمع می‌کند)</span>
              {mergedProfileKeys.size > 1 && (
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 text-[11px] font-bold">
                  ترکیب {mergedProfileKeys.size.toLocaleString('fa-IR')} استراتژی ({selectedZoneKeys.size.toLocaleString('fa-IR')} ناحیه)
                </span>
              )}
            </div>
            <label className="flex items-center gap-2 text-[11.5px] px-2.5 py-1 rounded-lg bg-[#060911] border border-slate-700/70">
              <span className="text-slate-300">حداکثر افت شناور مجاز:</span>
              <select
                value={maxEqDdCapPct}
                onChange={(e) => setMaxEqDdCapPct(Number(e.target.value) || 0)}
                className="fp-select px-2 py-0.5 text-amber-300 font-bold"
              >
                <option value={0}>بدون سقف</option>
                <option value={30}>حداکثر ۳۰٪</option>
                <option value={20}>حداکثر ۲۰٪</option>
                <option value={15}>حداکثر ۱۵٪</option>
                <option value={10}>حداکثر ۱۰٪</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
            {STRATEGY_CATEGORY_ORDER.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveCategory(id)}
                className={`px-3 py-1.5 rounded-lg border font-extrabold cursor-pointer transition-all ${
                  activeCategory === id
                    ? 'bg-[#0284c7] border-[#38bdf8] text-white'
                    : 'bg-[#060911] border-slate-700/70 text-slate-300 hover:border-slate-500'
                }`}
              >
                {STRATEGY_CATEGORY_LABELS_FA[id]} ({categories[id].length.toLocaleString('fa-IR')})
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {(
              [
                ['category_default', 'ترتیب پیشنهادی'],
                ['weekly_consistency', 'پایدارترین هفتگی'],
                ['worst_week', 'کمترین ضرر در بدترین هفته'],
                ['composite', 'امتیاز جامع'],
                ['net_profit', 'بیشترین سود'],
                ['return_to_dd', 'سود به افت'],
                ['win_rate', 'وین‌ریت'],
                ['min_eq_dd', 'کمترین افت شناور'],
                ['profit_factor', 'PF'],
              ] as Array<[StrategyRankSortBy, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setRankSortBy(k)}
                className={`px-2.5 py-1 rounded-lg border font-bold cursor-pointer transition-all ${
                  rankSortBy === k
                    ? 'bg-[#0284c7] border-[#38bdf8] text-white'
                    : 'bg-[#060911] border-slate-700/70 text-slate-300 hover:border-slate-500'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {(sortedTopProfiles ?? []).some((p) => p.accountWiped) && (
            <div className="text-[12px] text-rose-300 font-bold p-3 mb-2 rounded-lg bg-rose-950/40 border border-rose-500/50">
              ⚠ با این لات حساب صفر می‌شود (افت شناور ۱۰۰٪). ردیف‌های قرمز خودکار اعمال نمی‌شوند؛ لات یا سقف ریسک را کم کنید.
            </div>
          )}
          {!sortedTopProfiles || sortedTopProfiles.length === 0 ? (
            <div className="text-[12px] text-amber-300 p-3 rounded-lg bg-[#060911] border border-amber-500/30">
              با مرزهای فعلی استراتژی‌ای در این دسته پیدا نشد؛ مرزها را در تنظیمات تغییر دهید.
            </div>
          ) : (
            <div className="fp-table-wrap max-h-[360px] overflow-y-auto">
              <table className="fp-table">
                <thead>
                  <tr>
                    <th className="text-center">#</th>
                    <th className="text-center">امتیاز</th>
                    <th className="text-right">استاپ‌لاس</th>
                    <th className="text-right">مدل خروج</th>
                    <th className="text-center">تایم‌فریم‌ها</th>
                    <th className="text-right">سشن معاملاتی</th>
                    <th className="text-center">جهت</th>
                    <th className="text-center">تعداد</th>
                    <th className="text-center">WR</th>
                    <th className="text-center">PF</th>
                    <th className="text-center">سود خالص</th>
                    <th className="text-center">افت شناور (EqDD)</th>
                    <th className="text-center">سود/افت</th>
                    <th className="text-center">۳۰٪ اخیر</th>
                    <th className="text-center">هفته‌ها</th>
                    <th className="text-center">عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedTopProfiles.map((prof) => {
                    const isSelected =
                      selectedStrategy?.category === activeCategory && selectedStrategy?.rank === prof.rank;
                    return (
                      <tr
                        key={`${activeCategory}_${prof.rank}_${prof.slMode}_${prof.exitModel}_${prof.sessionId}`}
                        onClick={() => applyProfile(prof)}
                        className={`cursor-pointer ${
                          prof.accountWiped ? 'bg-rose-950/50' : isSelected ? 'bg-[#0c4a6e]/45' : ''
                        }`}
                      >
                        <td dir="ltr" className="text-center fp-num font-extrabold text-amber-300">
                          {prof.rank}
                        </td>
                        <td dir="ltr" className="text-center fp-num font-extrabold text-[#38bdf8]">
                          {prof.compositeScore.toFixed(1)}
                        </td>
                        <td className="text-right text-slate-200 font-semibold whitespace-nowrap">
                          {prof.slModeTitleFa}
                        </td>
                        <td dir="ltr" className="text-right fp-num text-cyan-300 font-bold whitespace-nowrap">
                          {EXIT_MODEL_SHORT_LABELS[prof.exitModel]}
                        </td>
                        <td dir="ltr" className="text-center fp-num text-slate-200">
                          {prof.allowedTfs.join('+')}
                        </td>
                        <td className="text-right text-slate-300 whitespace-nowrap" title={prof.subtitleFa}>
                          {prof.sessionTitleFa}
                        </td>
                        <td dir="ltr" className="text-center fp-num font-bold text-slate-200">
                          {prof.side}
                        </td>
                        <td dir="ltr" className="text-center fp-num text-white font-semibold">
                          {prof.trades}
                        </td>
                        <td dir="ltr" className="text-center fp-num font-bold text-emerald-400">
                          {prof.winRate}%
                        </td>
                        <td dir="ltr" className="text-center fp-num font-bold text-sky-400">
                          {prof.profitFactor}
                        </td>
                        <td dir="ltr" className="text-center fp-num font-extrabold text-emerald-300">
                          +${prof.netProfit.toFixed(1)}
                        </td>
                        <td dir="ltr" className="text-center fp-num font-bold text-rose-400 whitespace-nowrap">
                          {prof.maxEquityDdPct}% (${prof.maxEquityDdMoney})
                          {prof.accountWiped && (
                            <span className="block text-rose-300 font-extrabold">حساب صفر می‌شود</span>
                          )}
                        </td>
                        <td dir="ltr" className="text-center fp-num font-bold text-amber-200">
                          {prof.returnToDdRatio}x
                        </td>
                        <td dir="ltr" className="text-center fp-num text-[10.5px]">
                          <span className={`fp-badge ${prof.oosConsistent ? 'fp-badge-profit' : 'fp-badge-warn'}`}>
                            PF {prof.last30Pf ?? '—'} · {prof.last30Trades} معامله
                          </span>
                          {!prof.trainSplitActive ? (
                            <span className="block text-amber-300 whitespace-nowrap">
                              دیتای کافی برای آزمون ۷۰/۳۰ نیست
                            </span>
                          ) : (
                            prof.last30Trades < 3 && (
                              <span className="block text-amber-300 whitespace-nowrap">
                                آزمون‌نشده (معاملهٔ کافی در ۳۰٪ آخر نیست)
                              </span>
                            )
                          )}
                        </td>
                        <td className="text-center text-[10.5px] whitespace-nowrap">
                          <span className="block text-slate-200">
                            هفته‌های سودده: {prof.profitableWeeks.toLocaleString('fa-IR')} از{' '}
                            {prof.activeWeeks.toLocaleString('fa-IR')} فعال (کل {prof.totalWeeks.toLocaleString('fa-IR')})
                          </span>
                          <span
                            dir="ltr"
                            className={`block fp-num font-bold ${prof.worstWeekMoney < 0 ? 'text-rose-400' : 'text-emerald-400'}`}
                          >
                            بدترین هفته: {prof.worstWeekMoney < 0 ? '−' : '+'}${Math.abs(prof.worstWeekMoney).toFixed(2)}
                          </span>
                          {activeCategory === 'topProfit' && (
                            <span
                              className={`fp-badge ${
                                prof.riskClass === 'low'
                                  ? 'fp-badge-profit'
                                  : prof.riskClass === 'medium'
                                    ? 'fp-badge-warn'
                                    : 'fp-badge-loss'
                              }`}
                            >
                              {RISK_CLASS_LABELS_FA[prof.riskClass]}
                            </span>
                          )}
                        </td>
                        <td className="text-center">
                          <div className="flex items-center justify-center gap-1 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                applyProfile(prof);
                              }}
                              className={`px-2 py-1 rounded font-bold text-[10.5px] cursor-pointer ${
                                isSelected
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-[#0284c7] hover:bg-[#0369a1] text-white'
                              }`}
                            >
                              {isSelected ? 'فعال' : 'اعمال'}
                            </button>
                            {(() => {
                              const pKey = profileSelectionKey(prof);
                              const inList = isSelected || mergedProfileKeys.has(pKey);
                              return (
                                <button
                                  type="button"
                                  disabled={inList}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    mergeProfile(prof);
                                  }}
                                  title="افزودن نواحی، تایم‌فریم‌ها و ساعت‌های این ردیف به مجموعهٔ فعلی"
                                  className={`px-2 py-1 rounded font-bold text-[10.5px] border transition-colors ${
                                    inList
                                      ? 'bg-cyan-950/50 border-cyan-500/40 text-cyan-300 cursor-default'
                                      : 'bg-[#0f172a] hover:bg-cyan-900/50 border-cyan-500/50 text-cyan-200 cursor-pointer'
                                  }`}
                                >
                                  {inList ? '✓ در لیست' : '+ افزودن'}
                                </button>
                              );
                            })()}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Active Selection Basket Summary: Selected Zones + Trading Hours */}
      <div className="fp-card p-4 space-y-3 border-r-2 border-r-violet-400">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-violet-400 shrink-0" />
            <h3 className="text-[13.5px] font-extrabold text-white">
              سبد انتخابی فعلی (محدوده‌ها و ساعات معامله قبل از اعمال روی چارت)
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="px-2 py-0.5 rounded bg-[#060911] border border-slate-700/70 text-slate-300">
              استاپ:{' '}
              <b className="text-amber-300">
                {SL_MODE_LABELS_FA[moneyCfg.slModeOverride ?? 'atr_buffer']}
              </b>
            </span>
            <span className="px-2 py-0.5 rounded bg-[#060911] border border-slate-700/70 text-slate-300">
              خروج:{' '}
              <b dir="ltr" className="fp-num text-cyan-300">
                {EXIT_MODEL_SHORT_LABELS[moneyCfg.exitModel] ?? moneyCfg.exitModel}
              </b>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 text-[11.5px]">
          {basketRules.length > 0 ? (
            <div className="lg:col-span-12 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-300 font-bold">
                  قوانین مستقل سبد ({basketRules.length.toLocaleString('fa-IR')} قانون — مجموع{' '}
                  {basketSummary.zones.length > 0
                    ? `${basketSummary.zones.length.toLocaleString('fa-IR')} ناحیه`
                    : 'همه نواحی'}):
                </span>
                <button
                  type="button"
                  onClick={() => syncUiFromRules([])}
                  className="text-[10.5px] text-rose-400 hover:underline cursor-pointer"
                >
                  پاک کردن همه قوانین
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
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
                      className="rounded-lg bg-[#060911] border border-slate-700/80 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded bg-violet-500/20 border border-violet-400/40 text-violet-200 font-bold text-[10.5px]">
                            {rule.label ?? `قانون ${(idx + 1).toLocaleString('fa-IR')}`}
                          </span>
                          {rule.allowedTfs.map((tf) => (
                            <span
                              key={tf}
                              dir="ltr"
                              className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-sky-200 font-bold text-[10px] fp-num"
                            >
                              {tf}
                            </span>
                          ))}
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              rule.side === 'BUY'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : rule.side === 'SELL'
                                ? 'bg-rose-500/15 text-rose-300'
                                : 'bg-slate-700/50 text-slate-200'
                            }`}
                          >
                            {rule.side === 'ALL'
                              ? 'خرید و فروش'
                              : rule.side === 'BUY'
                              ? 'فقط خرید'
                              : 'فقط فروش'}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[10px] font-bold">
                            SL: {SL_MODE_SHORT_LABELS_FA[rule.slMode ?? moneyCfg.slModeOverride ?? 'atr_buffer']}
                          </span>
                          <span dir="ltr" className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 text-[10px] font-bold fp-num">
                            {EXIT_MODEL_SHORT_LABELS[rule.exitModel ?? moneyCfg.exitModel] ?? (rule.exitModel ?? moneyCfg.exitModel)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {basketRules.length > 1 && (
                            <>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => handleMoveBasketRule(rule.id, -1)}
                                title="افزایش اولویت (اولویت با ردیف بالاتر است؛ در صورت هم‌پوشانی فقط اولین قانون مطابق اجرا می‌شود)"
                                className={`px-1 text-[11px] font-bold rounded ${
                                  idx === 0
                                    ? 'text-slate-600 cursor-default'
                                    : 'text-slate-300 hover:text-cyan-300 cursor-pointer'
                                }`}
                              >
                                ▲
                              </button>
                              <button
                                type="button"
                                disabled={idx === basketRules.length - 1}
                                onClick={() => handleMoveBasketRule(rule.id, 1)}
                                title="کاهش اولویت (اولویت با ردیف بالاتر است؛ در صورت هم‌پوشانی فقط اولین قانون مطابق اجرا می‌شود)"
                                className={`px-1 text-[11px] font-bold rounded ${
                                  idx === basketRules.length - 1
                                    ? 'text-slate-600 cursor-default'
                                    : 'text-slate-300 hover:text-cyan-300 cursor-pointer'
                                }`}
                              >
                                ▼
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => removeBasketRule(rule.id)}
                            title="حذف این قانون از سبد"
                            className="text-slate-400 hover:text-rose-400 font-bold cursor-pointer px-1 text-[13px]"
                          >
                            ×
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] pt-1 border-t border-slate-800/80">
                        <Clock className="w-3 h-3 text-amber-300 shrink-0" />
                        <span className="text-slate-400">ساعت اختصاصی (ایران):</span>
                        <span className="text-amber-300 font-bold">{ruleHrsText}</span>
                        {ruleHrsSorted.length > 0 && ruleHrsSorted.length < 24 && (
                          <span dir="ltr" className="text-[9.5px] text-slate-500 fp-num">
                            (UTC {ruleHrsSorted.map((h) => `${String(h).padStart(2, '0')}`).join(',')})
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1 pt-1">
                        {rule.selectedZoneKeys.length === 0 ? (
                          <span className="text-[10.5px] text-slate-400">همه نواحیِ این تایم‌فریم‌ها</span>
                        ) : (
                          rule.selectedZoneKeys.map((zk) => (
                            <div
                              key={zk}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#111a2e] border border-[#38bdf8]/35 text-[10.5px]"
                            >
                              <bdi dir="ltr" className="fp-num font-bold text-white">
                                {zk}
                              </bdi>
                              <button
                                type="button"
                                onClick={() => toggleZoneKey(zk)}
                                title="حذف این ناحیه"
                                className="text-slate-400 hover:text-rose-400 font-bold cursor-pointer px-0.5"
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
                <div className="text-[10.5px] text-emerald-300/95 px-2.5 py-1.5 rounded bg-emerald-950/30 border border-emerald-500/30">
                  ✅ ایزوله‌سازی کامل و اولویت ترتیبی فعال است: هر گره فقط یک بار توسط اولین قانونِ مطابق (از بالا به پایین) با مدل SL و خروجِ اختصاصی خودش اجرا می‌شود.
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Left/First: Manual Timeframes, Side & Hours */}
              <div className="lg:col-span-5 rounded-lg bg-[#060911] border border-slate-800 p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-400">تایم‌فریم‌ها:</span>
                  {basketSummary.tfs.length === 0 ? (
                    <span className="text-rose-400 font-bold">هیچ تایم‌فریمی انتخاب نشده</span>
                  ) : (
                    basketSummary.tfs.map((tf) => (
                      <span
                        key={tf}
                        dir="ltr"
                        className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-sky-200 font-bold fp-num"
                      >
                        {tf}
                      </span>
                    ))
                  )}
                  <span className="text-slate-600">|</span>
                  <span className="text-slate-400">جهت:</span>
                  <span
                    className={`font-bold ${
                      basketSummary.side === 'BUY'
                        ? 'text-emerald-400'
                        : basketSummary.side === 'SELL'
                        ? 'text-rose-400'
                        : 'text-white'
                    }`}
                  >
                    {basketSummary.side === 'ALL'
                      ? 'خرید و فروش'
                      : basketSummary.side === 'BUY'
                      ? 'فقط خرید'
                      : 'فقط فروش'}
                  </span>
                </div>

                <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-amber-300" />
                      <span>ساعت‌های مجاز معامله ({basketSummary.hoursCount.toLocaleString('fa-IR')} از ۲۴ ساعت):</span>
                    </span>
                    <span className="text-amber-300 font-bold">{basketSummary.hoursIranText}</span>
                  </div>
                  {basketSummary.hoursCount > 0 && basketSummary.hoursCount < 24 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {basketSummary.hoursIranChips.map((ir, idx) => (
                        <span
                          key={basketSummary.hoursUtcChips[idx]}
                          dir="ltr"
                          title={`UTC ${basketSummary.hoursUtcChips[idx]}`}
                          className="px-1.5 py-0.5 rounded bg-[#111a2e] border border-amber-500/30 text-[10px] fp-num text-amber-200"
                        >
                          {ir} IR ({basketSummary.hoursUtcChips[idx]} UTC)
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right/Second: Manual Selected Zones List */}
              <div className="lg:col-span-7 rounded-lg bg-[#060911] border border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300 font-bold">
                    محدوده‌های انتخاب‌شده ({basketSummary.zones.length > 0 ? `${basketSummary.zones.length.toLocaleString('fa-IR')} ناحیه` : 'همه نواحی'}):
                  </span>
                  {basketSummary.zones.length > 0 && (
                    <button
                      type="button"
                      onClick={() => syncUiFromRules([])}
                      className="text-[10.5px] text-rose-400 hover:underline cursor-pointer"
                    >
                      پاک کردن نواحی
                    </button>
                  )}
                </div>

                {basketSummary.zones.length === 0 ? (
                  <div className="text-[11px] text-slate-400">
                    ناحیهٔ خاصی تیک نخورده است؛ همهٔ نواحیِ داخل تایم‌فریم‌ها و ساعت‌های بالا مجاز هستند.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-[130px] overflow-y-auto">
                    {basketSummary.zones.map(({ key }) => (
                      <div
                        key={key}
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#111a2e] border border-[#38bdf8]/40 text-[11px]"
                      >
                        <bdi dir="ltr" className="fp-num font-bold text-white">
                          {key}
                        </bdi>
                        <button
                          type="button"
                          onClick={() => toggleZoneKey(key)}
                          title="حذف این ناحیه از سبد"
                          className="text-slate-400 hover:text-rose-400 font-bold cursor-pointer px-0.5"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Interactive Filter Strip: Timeframes + Direction + Grouping + Min Sample */}
      <div className="fp-card p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-bold text-slate-300 flex items-center gap-1">
              <Filter className="w-3.5 h-3.5 text-[#38bdf8]" />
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
                  className={`px-2.5 py-1 rounded-lg border text-[11.5px] font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                    active
                      ? isPos
                        ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-200'
                        : 'bg-[#0c4a6e]/55 border-[#38bdf8] text-white'
                      : 'bg-[#060911] border-slate-800 text-slate-500 line-through'
                  }`}
                >
                  <span dir="ltr" className="fp-num">{tf.tfTag}</span>
                  <span dir="ltr" className={`fp-num text-[10px] ${isPos ? 'text-emerald-400' : 'text-rose-400'}`}>
                    ({tf.sumR >= 0 ? '+' : ''}{tf.sumR.toFixed(0)}R)
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            {/* Direction */}
            <div className="flex items-center gap-1 rounded-lg bg-[#060911] border border-slate-700/70 p-0.5">
              {(['ALL', 'BUY', 'SELL'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    clearBasketRulesMode();
                    setSideFilter(s);
                  }}
                  className={`px-2.5 py-1 rounded-md font-bold cursor-pointer ${
                    sideFilter === s
                      ? s === 'BUY'
                        ? 'bg-emerald-600 text-white'
                        : s === 'SELL'
                        ? 'bg-rose-600 text-white'
                        : 'bg-[#0284c7] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {s === 'ALL' ? 'همه جهت‌ها' : s}
                </button>
              ))}
            </div>

            {/* Grouping */}
            <div className="flex items-center gap-1 rounded-lg bg-[#060911] border border-slate-700/70 p-0.5">
              <button
                type="button"
                onClick={() => {
                  clearBasketRulesMode();
                  setGrouping('tf_role_family');
                }}
                className={`px-2 py-1 rounded-md font-semibold cursor-pointer ${
                  grouping === 'tf_role_family' ? 'bg-[#0284c7] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                تایم + خانواده
              </button>
              <button
                type="button"
                onClick={() => {
                  clearBasketRulesMode();
                  setGrouping('role_family');
                }}
                className={`px-2 py-1 rounded-md font-semibold cursor-pointer ${
                  grouping === 'role_family' ? 'bg-[#0284c7] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                خانواده
              </button>
              <button
                type="button"
                onClick={() => {
                  clearBasketRulesMode();
                  setGrouping('exact');
                }}
                className={`px-2 py-1 rounded-md font-semibold cursor-pointer ${
                  grouping === 'exact' ? 'bg-[#0284c7] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                جزئیات دقیق
              </button>
            </div>

            <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#060911] border border-slate-700/70">
              <span className="text-slate-300">حداقل نمونه:</span>
              <input
                type="number"
                min={2}
                step={1}
                value={minSample}
                onChange={(e) => updateRuleMinSample(Number(e.target.value) || 3)}
                dir="ltr"
                className="fp-input fp-num w-12 px-1 py-0.5 text-center text-amber-300 font-bold"
              />
            </label>
          </div>
        </div>

        {/* 24-Hour Interactive UTC Filter Strip */}
        <div className="pt-2.5 border-t border-[rgba(148,163,184,0.14)] space-y-2">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-bold text-slate-300 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-amber-300" />
              <span>ساعت‌های ورود (UTC — برای حذف ساعت‌های ضررده کلیک کنید):</span>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  clearBasketRulesMode();
                  setEnabledHours(new Set(Array.from({ length: 24 }, (_, i) => i)));
                }}
                className="text-[#38bdf8] hover:underline cursor-pointer"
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
                className="text-emerald-400 hover:underline cursor-pointer"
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
                  className={`px-2 py-1 rounded-lg border text-[10.5px] font-semibold transition-all cursor-pointer ${
                    isPresetActive
                      ? 'bg-[#0284c7] border-[#38bdf8] text-white shadow'
                      : 'bg-[#060911] border-slate-700/70 text-slate-300 hover:border-slate-500'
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
                  title={`${String(h.hourUtc).padStart(2, '0')}:00 UTC (${iranTime} ایران) · ${h.total} ترید · WR ${h.winRate ?? '—'}% · PF ${h.profitFactor ?? '—'}`}
                  className={`p-1.5 rounded-lg border text-center transition-all cursor-pointer ${
                    active
                      ? isPos
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-200'
                        : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                      : 'bg-[#060911] border-slate-800 text-slate-600 opacity-50'
                  }`}
                >
                  <div dir="ltr" className="fp-num text-[10.5px] font-bold">{String(h.hourUtc).padStart(2, '0')}:00</div>
                  <div dir="ltr" className="fp-num text-[9px] text-slate-400">{iranTime} IR</div>
                  <div dir="ltr" className={`fp-num text-[9.5px] ${isPos ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {h.sumR >= 0 ? '+' : ''}{h.sumR.toFixed(0)}R
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Live Comparison: Baseline vs Current Ticks vs Recommended Zones */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <div className="fp-card p-3.5 space-y-2">
          <div className="text-[12px] font-bold text-slate-400">۱. کل بک‌تست (بدون هیچ فیلتری)</div>
          <div className="grid grid-cols-4 gap-2 text-center">
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">تعداد</div><div dir="ltr" className="fp-num font-bold text-white">{baseReport.totalClosed}</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">WR</div><div dir="ltr" className="fp-num font-bold text-emerald-400">{baseReport.overallWinRate ?? '—'}%</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">PF</div><div dir="ltr" className="fp-num font-bold text-sky-400">{baseReport.overallPf ?? '—'}</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">سود/ضرر</div><div dir="ltr" className={`fp-num font-bold ${baseReport.overallNetMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{baseReport.overallNetMoney >= 0 ? '+' : '-'}${Math.abs(baseReport.overallNetMoney).toFixed(0)}</div></div>
          </div>
        </div>

        <div className="fp-card p-3.5 space-y-2 border-r-2 border-r-[#38bdf8]">
          <div className="text-[12px] font-bold text-[#38bdf8]">۲. نتیجه با تیک‌های فعلی شما (تایم + ساعت + جهت)</div>
          <div className="grid grid-cols-4 gap-2 text-center">
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">تعداد</div><div dir="ltr" className="fp-num font-bold text-white">{filteredReport.totalClosed}</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">WR</div><div dir="ltr" className="fp-num font-bold text-emerald-400">{filteredReport.overallWinRate ?? '—'}%</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">PF</div><div dir="ltr" className="fp-num font-bold text-sky-400">{filteredReport.overallPf ?? '—'}</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">سود/ضرر</div><div dir="ltr" className={`fp-num font-bold ${filteredReport.overallNetMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{filteredReport.overallNetMoney >= 0 ? '+' : '-'}${Math.abs(filteredReport.overallNetMoney).toFixed(0)}</div></div>
          </div>
        </div>

        <div className="fp-card p-3.5 space-y-2 border-r-2 border-r-emerald-400">
          <div className="text-[12px] font-bold text-emerald-300 flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>۳. فقط نواحی پیشنهادیِ داخل همین فیلتر</span>
          </div>
          <div className="grid grid-cols-4 gap-2 text-center">
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">تعداد</div><div dir="ltr" className="fp-num font-bold text-white">{filteredReport.whatIfRecommended.trades}</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">WR</div><div dir="ltr" className="fp-num font-bold text-emerald-400">{filteredReport.whatIfRecommended.winRate ?? '—'}%</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">PF</div><div dir="ltr" className="fp-num font-bold text-sky-400">{filteredReport.whatIfRecommended.profitFactor ?? '—'}</div></div>
            <div className="p-2 rounded-lg bg-[#060911]"><div className="text-[10px] text-slate-400">سود خالص</div><div dir="ltr" className={`fp-num font-bold ${filteredReport.whatIfRecommended.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{filteredReport.whatIfRecommended.netMoney >= 0 ? '+' : '-'}${Math.abs(filteredReport.whatIfRecommended.netMoney).toFixed(0)}</div></div>
          </div>
        </div>
      </div>

      {/* Auto-Audit Narrative Report + Live Before/After Equity Curve */}
      {autoAuditLines && (
        <div className="fp-card p-4 space-y-2 text-[12px] text-emerald-100 border-r-2 border-r-emerald-400">
          <div className="font-extrabold text-emerald-300 text-[13.5px] flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>گزارش خودکار تحلیل هوشمند</span>
          </div>
          {autoAuditLines.map((ln, idx) => (
            <div key={idx} className="leading-relaxed">
              {ln}
            </div>
          ))}
        </div>
      )}

      {/* Live Inline Equity Curve for Selected Zones vs Unfiltered */}
      <div className="fp-card p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-bold text-[#38bdf8] flex items-center gap-1.5">
              <TrendingUp className="w-4 h-4 shrink-0" />
              <span>نمودار زنده اکوئیتی بر اساس نواحی و تیک‌های فعلی (<span className="fp-num">{filteredSim.kpis.totalTrades}</span> معامله)</span>
            </h3>
            <p className="text-[11px] text-slate-400">
              با هر تیک روی نواحی، تایم‌فریم‌ها یا ساعت‌ها، منحنی رشد سرمایه در لحظه آپدیت می‌شود.
            </p>
          </div>
          <div dir="ltr" className="fp-num flex items-center gap-3 text-[11.5px] font-bold">
            <span className="text-slate-400">
              بدون فیلتر: {baseSim.kpis.netProfit >= 0 ? '+' : ''}${baseSim.kpis.netProfit}
            </span>
            <span className={filteredSim.kpis.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
              با فیلتر فعلی: {filteredSim.kpis.netProfit >= 0 ? '+' : ''}${filteredSim.kpis.netProfit} (PF {filteredSim.kpis.profitFactor})
            </span>
          </div>
        </div>
        <EquityCurveCanvas
          curve={filteredSim.curve}
          showDrawdown={true}
          startingBalance={moneyCfg.startingBalance}
          height={250}
        />
      </div>

      {/* Direction Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {filteredReport.directionSummary.map((d) => (
          <div key={d.side} className="fp-card px-4 py-2.5 flex items-center justify-between text-[12px]">
            <span className={`font-extrabold ${d.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>
              عملکرد جهت {d.side} (در فیلتر فعلی)
            </span>
            <div dir="ltr" className="flex items-center gap-4 fp-num">
              <span className="text-slate-300">{d.total} ترید</span>
              <span className="text-emerald-400 font-bold">WR {d.winRate ?? '—'}%</span>
              <span className="text-sky-400 font-bold">PF {d.profitFactor ?? '—'}</span>
              <span className={`font-extrabold ${d.sumR >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {d.sumR >= 0 ? '+' : ''}{d.sumR}R
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Recommended vs Avoid Lists */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="fp-card p-4 space-y-3 border-r-2 border-r-emerald-500">
          <h3 className="text-[14px] font-bold text-emerald-400 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4" />
            <span>نواحی خوب و پیشنهادی (<span className="fp-num">{filteredReport.recommendedZones.length}</span>)</span>
          </h3>
          {filteredReport.recommendedZones.length === 0 ? (
            <div className="text-[12px] text-slate-400">
              با حداقل نمونه {minSample} معامله، ناحیه‌ای با PF بالای 1.25 در این فیلتر پیدا نشد (حداقل نمونه را کمتر کنید).
            </div>
          ) : (
            <div className="space-y-2">
              {filteredReport.recommendedZones.map((item) => {
                const checked = selectedZoneKeys.has(item.row.key);
                return (
                <div
                  key={item.row.key}
                  onClick={() => toggleZoneKey(item.row.key)}
                  className={`rounded-lg p-3 flex items-center justify-between gap-3 cursor-pointer border transition-all ${
                    checked
                      ? 'bg-[#0c4a6e]/40 border-[#38bdf8]'
                      : 'bg-[#060911] border-slate-800 hover:border-slate-600'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        className="w-3.5 h-3.5 accent-[#38bdf8] cursor-pointer"
                      />
                      <bdi dir="ltr" className="fp-num font-bold text-white text-[12.5px]">
                        {item.row.key}
                      </bdi>
                      <span className={`fp-badge ${item.consistent7030 ? 'fp-badge-profit' : 'fp-badge-warn'}`}>
                        {item.consistent7030 ? 'پایدار ۷۰/۳۰' : 'نیاز به پایش'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">{item.reasonFa}</div>
                    {item.row.total > 0 && (
                      <div className="flex items-center gap-2 flex-wrap pt-0.5">
                        <span dir="ltr" className="text-[10.5px] fp-num">
                          <span className="text-emerald-300">TP1 {item.row.tp1Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-cyan-300">TP2 {item.row.tp2Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-sky-300">TP3 {item.row.tp3Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-amber-300">TP4 {item.row.tp4Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-violet-300">TP5 {item.row.tp5Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-fuchsia-300 font-bold">TP6 {item.row.tp6Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-slate-300">Max {(item.row.maxMfeR ?? 0).toFixed(1)}R</span>
                        </span>
                        {item.row.bestExitModel && (
                          <span className="fp-badge fp-badge-warn">
                            بهترین خروج: <bdi dir="ltr" className="fp-num">{item.row.bestExitShortLabel}</bdi>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="text-left shrink-0">
                    <div dir="ltr" className="fp-num text-[13px] font-extrabold text-emerald-400">
                      +${item.row.netMoney.toFixed(1)}
                    </div>
                    <div dir="ltr" className="fp-num text-[11px] text-sky-400">
                      WR {item.row.winRate ?? '—'}% · PF {item.row.profitFactor ?? '—'}
                    </div>
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="fp-card p-4 space-y-3 border-r-2 border-r-rose-500">
          <h3 className="text-[14px] font-bold text-rose-400 flex items-center gap-2">
            <AlertOctagon className="w-4 h-4" />
            <span>نواحی فرسایشی و ضررده (<span className="fp-num">{filteredReport.avoidZones.length}</span>)</span>
          </h3>
          {filteredReport.avoidZones.length === 0 ? (
            <div className="text-[12px] text-slate-400">
              ناحیه‌ی ضررده عمده با این حداقل نمونه در فیلتر فعلی یافت نشد.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredReport.avoidZones.map((item) => (
                <div
                  key={item.row.key}
                  className="rounded-lg bg-[#060911] border border-slate-800 p-3 flex items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <bdi dir="ltr" className="fp-num font-bold text-white text-[12.5px]">
                      {item.row.key}
                    </bdi>
                    <div className="text-[11px] text-slate-400">{item.reasonFa}</div>
                    {item.row.total > 0 && (
                      <div className="flex items-center gap-2 flex-wrap pt-0.5">
                        <span dir="ltr" className="text-[10.5px] fp-num">
                          <span className="text-emerald-300">TP1 {item.row.tp1Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-cyan-300">TP2 {item.row.tp2Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-sky-300">TP3 {item.row.tp3Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-amber-300">TP4 {item.row.tp4Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-violet-300">TP5 {item.row.tp5Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-fuchsia-300 font-bold">TP6 {item.row.tp6Pct ?? 0}%</span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-slate-300">Max {(item.row.maxMfeR ?? 0).toFixed(1)}R</span>
                        </span>
                        {item.row.bestExitModel && (
                          <span className="fp-badge fp-badge-warn">
                            بهترین خروج: <bdi dir="ltr" className="fp-num">{item.row.bestExitShortLabel}</bdi>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="text-left shrink-0">
                    <div dir="ltr" className="fp-num text-[13px] font-extrabold text-rose-400">
                      -${Math.abs(item.row.netMoney).toFixed(1)}
                    </div>
                    <div dir="ltr" className="fp-num text-[11px] text-slate-400">
                      WR {item.row.winRate ?? '—'}% · PF {item.row.profitFactor ?? '—'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

        {/* Section 2 Always-Visible: Exact Rare & High-Edge Setups (n >= 3, PF >= 1.8) */}
      <div className="fp-card p-4 space-y-3 border-r-2 border-r-amber-400">
        <div>
          <h3 className="text-[14px] font-bold text-amber-300 flex items-center gap-2">
            <Sparkles className="w-4 h-4" />
            <span>
              ستاپ‌های دقیق و کمیابِ پرسود (حداقل ۳ معامله و PF ≥ 1.8 — <span className="fp-num">{filteredReport.rareExactSetups.length}</span> مورد)
            </span>
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            حتی اگر حالت «تایم + خانواده» را انتخاب کرده باشید، اینجا اسم دقیق تک‌تک گره‌های خاص و سودده (مثل M5 ▼ Swap1[Origin] یا M15 ▲ Origin(H4,H1)/Swap2[Origin]) را می‌بینید.
          </p>
        </div>
        {filteredReport.rareExactSetups.length === 0 ? (
          <div className="text-[12px] text-slate-400">موردی در فیلتر فعلی یافت نشد.</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {filteredReport.rareExactSetups.map((item) => {
              const checked = selectedZoneKeys.has(item.row.key);
              return (
              <div
                key={item.row.key}
                onClick={() => toggleZoneKey(item.row.key)}
                className={`rounded-lg p-2.5 flex items-center justify-between gap-2 cursor-pointer border transition-all ${
                  checked
                    ? 'bg-[#0c4a6e]/40 border-[#38bdf8]'
                    : 'bg-[#060911] border-slate-800 hover:border-slate-600'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {}}
                      className="w-3.5 h-3.5 accent-[#38bdf8] cursor-pointer"
                    />
                    <bdi dir="ltr" className="fp-num font-bold text-white text-[12px] truncate">
                      {item.row.key}
                    </bdi>
                    {item.consistent7030 && (
                      <span className="fp-badge fp-badge-profit">۷۰/۳۰</span>
                    )}
                  </div>
                  <div className="text-[10.5px] text-slate-400 mt-0.5">{item.reasonFa}</div>
                  {item.row.total > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap mt-1">
                        <span dir="ltr" className="text-[10px] fp-num">
                        <span className="text-emerald-300">{item.row.tp1Pct ?? 0}%</span>
                        <span className="text-slate-600">/</span>
                        <span className="text-cyan-300">{item.row.tp2Pct ?? 0}%</span>
                        <span className="text-slate-600">/</span>
                        <span className="text-sky-300">{item.row.tp3Pct ?? 0}%</span>
                        <span className="text-slate-600">/</span>
                        <span className="text-amber-300">{item.row.tp4Pct ?? 0}%</span>
                        <span className="text-slate-600">/</span>
                        <span className="text-violet-300">{item.row.tp5Pct ?? 0}%</span>
                        <span className="text-slate-600">/</span>
                        <span className="text-fuchsia-300 font-bold">{item.row.tp6Pct ?? 0}%</span>
                      </span>
                      {item.row.bestExitModel && (
                        <span className="fp-badge fp-badge-warn fp-num">
                          <bdi dir="ltr">{item.row.bestExitShortLabel}</bdi>
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div dir="ltr" className="text-right shrink-0 fp-num font-extrabold text-emerald-400 text-[12px]">
                  +${item.row.netMoney.toFixed(1)}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 3: Big-Mover Zones (TP5 / TP6 & High MFE Hunters) */}
      <div className="fp-card p-4 space-y-3 border-r-2 border-r-fuchsia-500">
        <div>
          <h3 className="text-[14px] font-bold text-fuchsia-300 flex items-center gap-2">
            <TrendingUp className="w-4 h-4" />
            <span>
              نواحی پرحرکت و روندساز (شکارچی TP5 / TP6 و بیشترین MFE —{' '}
              <span className="fp-num">{filteredReport.bigMoverZones.length}</span> مورد)
            </span>
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            نواحی‌ای که بالاترین درصد رسیدن به TP5 (6R)، TP6 (10R) و بیشترین میانگین حرکت (MFE) را ثبت کرده‌اند؛ مناسب مدل‌های رانر و پلکانی ۶ پله.
          </p>
        </div>
        {filteredReport.bigMoverZones.length === 0 ? (
          <div className="text-[12px] text-slate-400">
            در این فیلتر هنوز ناحیه‌ای با حرکت بزرگ (TP4+/TP5+ یا میانگین MFE ≥ 2R) یافت نشد.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {filteredReport.bigMoverZones.map((item) => {
              const checked = selectedZoneKeys.has(item.row.key);
              return (
                <div
                  key={`bm_${item.row.key}`}
                  onClick={() => toggleZoneKey(item.row.key)}
                  className={`rounded-lg p-2.5 flex items-center justify-between gap-2 cursor-pointer border transition-all ${
                    checked
                      ? 'bg-[#0c4a6e]/40 border-[#38bdf8]'
                      : 'bg-[#060911] border-slate-800 hover:border-slate-600'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        className="w-3.5 h-3.5 accent-[#38bdf8] cursor-pointer"
                      />
                      <bdi dir="ltr" className="fp-num font-bold text-white text-[12px] truncate">
                        {item.row.key}
                      </bdi>
                    </div>
                    <div className="text-[10.5px] text-slate-400">{item.reasonFa}</div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span dir="ltr" className="text-[10.5px] fp-num">
                        <span className="text-amber-300">TP4 {item.row.tp4Pct ?? 0}%</span>
                        <span className="text-slate-600"> · </span>
                        <span className="text-violet-300 font-semibold">TP5 {item.row.tp5Pct ?? 0}%</span>
                        <span className="text-slate-600"> · </span>
                        <span className="text-fuchsia-300 font-bold">TP6 {item.row.tp6Pct ?? 0}%</span>
                      </span>
                      {item.row.bestExitModel && (
                        <span className="fp-badge fp-badge-warn fp-num">
                          <bdi dir="ltr">{item.row.bestExitShortLabel}</bdi>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-left shrink-0">
                    <div dir="ltr" className="fp-num text-[12px] font-extrabold text-fuchsia-300">
                      Max {(item.row.maxMfeR ?? 0).toFixed(1)}R
                    </div>
                    <div dir="ltr" className="fp-num text-[10.5px] text-slate-400">
                      Ø {(item.row.avgMfeR ?? 0).toFixed(2)}R
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
