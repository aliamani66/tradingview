import {
  ExitStrategyModel,
  FLAGPRO_TF_LABELS,
  FlagBoxItem,
  FlagProTimeframe,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  ZoneFilterFields,
  ZoneFilterRule,
  ZoneLockApplyMode,
  ZoneLockSettings,
} from '../types';
import {
  NodeGroupingMode,
  nodeGroupKeyOf,
  nodeTypeKeyOf,
  roleFamilyFromParts,
} from '../dashboard/nodeTypeTable';
import { EXIT_STRATEGY_MODELS } from './exitModelEvaluator';

const SIDES = ['ALL', 'BUY', 'SELL'];
const GROUPINGS: NodeGroupingMode[] = ['exact', 'role_family', 'tf_role_family'];
const VALID_EXIT_MODELS = new Set<string>(EXIT_STRATEGY_MODELS.map((m) => m.model));
const TF_TAG_TO_CANONICAL: Record<string, FlagProTimeframe> = Object.entries(
  FLAGPRO_TF_LABELS
).reduce<Record<string, FlagProTimeframe>>((acc, [tf, label]) => {
  const canonical = tf as FlagProTimeframe;
  acc[tf] = canonical;
  acc[label] = canonical;
  return acc;
}, {});

export interface TradeExecutionSpec {
  rule: ZoneFilterRule | null;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
}

type FlatZoneFilter = Pick<
  ZoneFilterFields,
  'allowedTfs' | 'allowedHours' | 'side' | 'selectedZoneKeys' | 'grouping'
>;

function singleRuleMatchesTrade(
  setup: SimulatedTradeSetup,
  filter: FlatZoneFilter
): boolean {
  if (!filter.allowedTfs.includes(setup.tfTag || 'M5')) return false;
  if (filter.side === 'BUY' && !setup.isBuy) return false;
  if (filter.side === 'SELL' && setup.isBuy) return false;
  const hr = new Date(setup.entryTimeMs).getUTCHours();
  if (!filter.allowedHours.includes(hr)) return false;
  if (filter.selectedZoneKeys.length > 0) {
    const exactKey = nodeTypeKeyOf(setup);
    const grpKey = nodeGroupKeyOf(setup, filter.grouping);
    if (!filter.selectedZoneKeys.includes(exactKey) && !filter.selectedZoneKeys.includes(grpKey)) {
      return false;
    }
  }
  return true;
}

function singleRuleMatchesBox(
  box: FlagBoxItem,
  filter: FlatZoneFilter
): boolean {
  if (!filter.allowedTfs.includes(box.tfTag)) return false;
  const isBull = box.identity?.isBullish ?? box.isBullish;
  if (filter.side === 'BUY' && !isBull) return false;
  if (filter.side === 'SELL' && isBull) return false;
  if (filter.selectedZoneKeys.length > 0) {
    const exactKey = box.nodeTypeKey || `${box.tfTag} | ${box.conciseRoleTag}`;
    const fam = roleFamilyFromParts(box.identity?.roles, exactKey);
    const grpKey =
      filter.grouping === 'exact'
        ? exactKey
        : filter.grouping === 'role_family'
        ? fam
        : `${box.tfTag} · ${fam}`;
    if (
      !filter.selectedZoneKeys.includes(exactKey) &&
      !filter.selectedZoneKeys.includes(grpKey)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Iterates `filter.rules` in priority order (0..n-1) and returns the first matching rule.
 * When `rules` is omitted/empty, evaluates top-level flat `ZoneFilterFields` as one rule.
 */
export function findMatchingZoneLockRule(
  setup: SimulatedTradeSetup,
  filter: ZoneFilterFields | null | undefined
): ZoneFilterRule | null {
  if (!filter) return null;
  if (filter.rules && filter.rules.length > 0) {
    for (let i = 0; i < filter.rules.length; i++) {
      if (singleRuleMatchesTrade(setup, filter.rules[i])) {
        return filter.rules[i];
      }
    }
    return null;
  }
  if (!singleRuleMatchesTrade(setup, filter)) return null;
  const maybeLock = filter as Partial<ZoneLockSettings>;
  return {
    id: 'flat-rule',
    ...(maybeLock.sourceLabel ? { label: maybeLock.sourceLabel } : {}),
    allowedTfs: filter.allowedTfs,
    allowedHours: filter.allowedHours,
    side: filter.side,
    selectedZoneKeys: filter.selectedZoneKeys,
    grouping: filter.grouping,
    ...(maybeLock.exitModel ? { exitModel: maybeLock.exitModel } : {}),
  };
}

/**
 * Returns `null` if `filter` is active and NO rule matches the trade.
 * When `filter` is null/undefined, returns `{ rule: null, slMode: fallbackSlMode, exitModel: fallbackExitModel }`.
 */
export function resolveTradeExecutionSpec(
  setup: SimulatedTradeSetup,
  filter: ZoneFilterFields | null | undefined,
  fallbackSlMode: StopLossMode,
  fallbackExitModel: ExitStrategyModel,
  overrideWithGlobals = false
): TradeExecutionSpec | null {
  if (!filter) {
    return {
      rule: null,
      slMode: fallbackSlMode,
      exitModel: fallbackExitModel,
    };
  }
  const rule = findMatchingZoneLockRule(setup, filter);
  if (!rule) return null;
  const filterExitModel = (filter as Partial<ZoneLockSettings>).exitModel;
  return {
    rule,
    slMode: overrideWithGlobals ? fallbackSlMode : (rule.slMode ?? fallbackSlMode),
    exitModel: overrideWithGlobals
      ? fallbackExitModel
      : (rule.exitModel ?? filterExitModel ?? fallbackExitModel),
  };
}

/**
 * Maps explicit `allowedTfs` across `filter` and `filter.rules` into canonical `FlagProTimeframe[]`
 * (`'1m' | '5m' | '15m' | '1h' | '4h' | '1D' | '1W'`). Does NOT treat empty `allowedTfs: []` as all TFs.
 */
export function collectZoneLockRequiredTfs(
  filter: ZoneFilterFields | null | undefined
): FlagProTimeframe[] {
  if (!filter) return [];
  const out = new Set<FlagProTimeframe>();
  const addTfs = (tfs: readonly string[]) => {
    for (let i = 0; i < tfs.length; i++) {
      const canonical = TF_TAG_TO_CANONICAL[tfs[i]];
      if (canonical) out.add(canonical);
    }
  };
  if (filter.rules && filter.rules.length > 0) {
    for (let i = 0; i < filter.rules.length; i++) {
      addTfs(filter.rules[i].allowedTfs);
    }
  } else {
    addTfs(filter.allowedTfs);
  }
  return Array.from(out);
}

// One rule for the dashboard filter and the chart lock, so they cannot drift.
export function tradeMatchesZoneFilter(
  setup: SimulatedTradeSetup,
  filter: ZoneFilterFields
): boolean {
  return findMatchingZoneLockRule(setup, filter) !== null;
}

export function tradeAllowedByZoneLock(
  setup: SimulatedTradeSetup,
  lock: ZoneLockSettings | null | undefined
): boolean {
  if (!lock) return true;
  return tradeMatchesZoneFilter(setup, lock);
}

/**
 * Checks whether a chart box matches the active `zoneLock` (timeframe, direction, and selected zone keys/grouping).
 * Hour filtering applies at trade entry time so pending setups waiting for an allowed session remain visible.
 */
export function boxAllowedByZoneLock(
  box: FlagBoxItem,
  lock: ZoneLockSettings | null | undefined
): boolean {
  if (!lock) return true;
  if (lock.rules && lock.rules.length > 0) {
    return lock.rules.some((rule) => singleRuleMatchesBox(box, rule));
  }
  return singleRuleMatchesBox(box, lock);
}

// Trades shown when a box is clicked or hovered: its active trades, else the evaluated ones the lock allows.
export function tradesToInspectForBox(
  activeTrades: SimulatedTradeSetup[],
  allEvaluatedTrades: SimulatedTradeSetup[],
  boxId: string,
  lock: ZoneLockSettings | null | undefined
): SimulatedTradeSetup[] {
  const active = activeTrades.filter((t) => t.boxId === boxId);
  if (active.length > 0) return active;
  return allEvaluatedTrades.filter(
    (t) => t.boxId === boxId && tradeAllowedByZoneLock(t, lock)
  );
}

function normalizeZoneRule(raw: unknown): ZoneFilterRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const isStr = (x: unknown) => typeof x === 'string';
  if (
    typeof r.id !== 'string' ||
    !Array.isArray(r.allowedTfs) ||
    !Array.isArray(r.allowedHours) ||
    !Array.isArray(r.selectedZoneKeys) ||
    typeof r.side !== 'string' ||
    !SIDES.includes(r.side) ||
    typeof r.grouping !== 'string' ||
    !GROUPINGS.includes(r.grouping as NodeGroupingMode) ||
    r.allowedTfs.length === 0 ||
    r.allowedHours.length === 0 ||
    !r.allowedTfs.every(isStr) ||
    !r.selectedZoneKeys.every(isStr) ||
    !r.allowedHours.every((h) => Number.isInteger(h) && h >= 0 && h <= 23)
  ) {
    return null;
  }
  const slMode =
    typeof r.slMode === 'string' && STOP_LOSS_MODES_ORDER.includes(r.slMode as StopLossMode)
      ? (r.slMode as StopLossMode)
      : undefined;
  const exitModel =
    typeof r.exitModel === 'string' && VALID_EXIT_MODELS.has(r.exitModel)
      ? (r.exitModel as ExitStrategyModel)
      : undefined;
  const profileKeys =
    Array.isArray(r.profileKeys) && r.profileKeys.every(isStr)
      ? [...r.profileKeys]
      : undefined;

  return {
    id: r.id,
    ...(typeof r.label === 'string' ? { label: r.label } : {}),
    allowedTfs: [...r.allowedTfs],
    allowedHours: [...r.allowedHours],
    side: r.side as ZoneFilterRule['side'],
    selectedZoneKeys: [...r.selectedZoneKeys],
    grouping: r.grouping as NodeGroupingMode,
    ...(slMode ? { slMode } : {}),
    ...(exitModel ? { exitModel } : {}),
    ...(profileKeys ? { profileKeys } : {}),
  };
}

// Settings come from localStorage or a patch, so anything malformed drops the lock.
export function normalizeZoneLock(raw: unknown): ZoneLockSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    !Array.isArray(r.allowedTfs) ||
    !Array.isArray(r.allowedHours) ||
    !Array.isArray(r.selectedZoneKeys) ||
    typeof r.side !== 'string' ||
    !SIDES.includes(r.side) ||
    typeof r.grouping !== 'string' ||
    !GROUPINGS.includes(r.grouping as NodeGroupingMode) ||
    typeof r.exitModel !== 'string' ||
    !VALID_EXIT_MODELS.has(r.exitModel) ||
    typeof r.appliedAtMs !== 'number'
  ) {
    return null;
  }
  const isStr = (x: unknown) => typeof x === 'string';
  if (
    r.allowedTfs.length === 0 ||
    r.allowedHours.length === 0 ||
    !r.allowedTfs.every(isStr) ||
    !r.selectedZoneKeys.every(isStr) ||
    !r.allowedHours.every((h) => Number.isInteger(h) && h >= 0 && h <= 23)
  ) {
    return null;
  }
  const normalizedRules = Array.isArray(r.rules)
    ? r.rules.map(normalizeZoneRule).filter((x): x is ZoneFilterRule => x !== null)
    : [];
  return {
    allowedTfs: [...r.allowedTfs],
    allowedHours: [...r.allowedHours],
    side: r.side as ZoneLockSettings['side'],
    selectedZoneKeys: [...r.selectedZoneKeys],
    grouping: r.grouping as NodeGroupingMode,
    exitModel: r.exitModel as ZoneLockSettings['exitModel'],
    appliedAtMs: r.appliedAtMs,
    ...(typeof r.sourceLabel === 'string' ? { sourceLabel: r.sourceLabel } : {}),
    ...(normalizedRules.length > 0 ? { rules: normalizedRules } : {}),
  };
}

// Stored settings from before M-06 have no mode; anything but 'keep' means today's behaviour.
export function normalizeZoneLockApplyMode(raw: unknown): ZoneLockApplyMode {
  return raw === 'keep' ? 'keep' : 'reset';
}

// Null when the selection would block every trade (no timeframe or no hour ticked).
export function buildZoneLockFromSelection(p: {
  filter: ZoneFilterFields;
  exitModel: ExitStrategyModel;
  nowMs: number;
  sourceLabel?: string;
}): ZoneLockSettings | null {
  const { filter } = p;
  if (filter.allowedTfs.length === 0 || filter.allowedHours.length === 0) return null;
  const rules =
    filter.rules && filter.rules.length > 0
      ? filter.rules.map((r) => ({
          ...r,
          allowedTfs: [...r.allowedTfs],
          allowedHours: [...r.allowedHours].sort((a, b) => a - b),
          selectedZoneKeys: [...r.selectedZoneKeys],
          ...(r.profileKeys ? { profileKeys: [...r.profileKeys] } : {}),
        }))
      : undefined;
  return {
    allowedTfs: [...filter.allowedTfs],
    allowedHours: [...filter.allowedHours].sort((a, b) => a - b),
    side: filter.side,
    selectedZoneKeys: [...filter.selectedZoneKeys],
    grouping: filter.grouping,
    exitModel: p.exitModel,
    appliedAtMs: p.nowMs,
    ...(p.sourceLabel ? { sourceLabel: p.sourceLabel } : {}),
    ...(rules ? { rules } : {}),
  };
}
