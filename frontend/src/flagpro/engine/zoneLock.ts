import {validPatternRisk} from './patternRisk';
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
  utcHourOf,
} from '../dashboard/nodeTypeTable';
import { EXIT_STRATEGY_MODELS, FIXED_EXIT_CONFIGS } from './exitModelEvaluator';
import {
  formatPureGenusFromExactKey,
  formatPureGenusKey,
  formatScaleGenusFromExactKey,
  formatScaleGenusKey,
} from './nodeIdentity';
import { resolveRoomRForSlMode } from './entryContextEngine';
import { matchesSubChainMotif } from './subChainMotifEngine';
import { toPatternFacts } from './patternFeatures';
import { assertValidPatternRule, matchesPattern, type PatternRuleV1 } from './patternRule';

const SIDES = ['ALL', 'BUY', 'SELL'];
const GROUPINGS: NodeGroupingMode[] = [
  'exact',
  'pure_genus',
  'scale_genus',
  'role_family',
  'tf_role_family',
];
const VALID_EXIT_MODELS = new Set<string>([
  ...EXIT_STRATEGY_MODELS.map((m) => m.model),
  ...Object.keys(FIXED_EXIT_CONFIGS),
]);
const VALID_CORE_ROLES = new Set<string>(['Origin', 'DP', 'Swap', 'RS', 'LS', 'Mouth', 'Flag']);
const VALID_ANCESTOR_ROLES = new Set<string>(['Origin', 'LS', 'DP', 'Swap', 'RS', 'Mouth']);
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
  | 'allowedTfs'
  | 'allowedHours'
  | 'side'
  | 'selectedZoneKeys'
  | 'grouping'
  | 'minRoomToWallR'
  | 'trendFilter'
  | 'requireLaunchedFromHtf'
  | 'forbidSharpSpike'
  /** قید ساختاری نسخه‌دار کشف‌شده در Pattern Lab (PL-40). */
  | 'requiredMotif'
  | 'patternRule'
> & { slMode?: StopLossMode };

function singleRuleMatchesTrade(
  setup: SimulatedTradeSetup,
  filter: FlatZoneFilter,
  effectiveSlMode?: StopLossMode
): boolean {
  // zone key first: it is the most selective check when many rules share the same market gates
  if (filter.selectedZoneKeys.length > 0) {
    if (
      !filter.selectedZoneKeys.includes(nodeTypeKeyOf(setup)) &&
      !filter.selectedZoneKeys.includes(nodeGroupKeyOf(setup, filter.grouping)) &&
      !filter.selectedZoneKeys.includes(nodeGroupKeyOf(setup, 'pure_genus')) &&
      !filter.selectedZoneKeys.includes(nodeGroupKeyOf(setup, 'scale_genus'))
    ) {
      return false;
    }
  }
  if (filter.side === 'BUY' && !setup.isBuy) return false;
  if (filter.side === 'SELL' && setup.isBuy) return false;
  if (!filter.allowedTfs.includes(setup.tfTag || 'M5')) return false;
  if (!filter.allowedHours.includes(utcHourOf(setup.entryTimeMs))) return false;
  const hasMinRoom = typeof filter.minRoomToWallR === 'number' && filter.minRoomToWallR > 0;
  const hasTrend = filter.trendFilter === 'aligned_only' || filter.trendFilter === 'no_counter';
  const hasLaunch = filter.requireLaunchedFromHtf === true;
  const hasSpike = filter.forbidSharpSpike === true;
  if (hasMinRoom || hasTrend || hasLaunch || hasSpike) {
    const ec = setup.entryContext;
    if (!ec) return false;
    if (hasMinRoom) {
      const sl = effectiveSlMode ?? filter.slMode ?? 'atr_buffer';
      const { roomR } = resolveRoomRForSlMode(setup, sl);
      if (roomR !== null && roomR < filter.minRoomToWallR!) return false;
    }
    if (filter.trendFilter === 'aligned_only' && ec.trendAlignment !== 'aligned') return false;
    if (filter.trendFilter === 'no_counter' && ec.trendAlignment === 'counter') return false;
    if (hasLaunch && !ec.launchedFromHtfTf) return false;
    if (hasSpike && ec.approachSpeed === 'sharp_spike') return false;
  }
  if (filter.requiredMotif && !matchesSubChainMotif(setup, filter.requiredMotif)) {
    return false;
  }
  if (filter.patternRule !== undefined) {
    try {
      assertValidPatternRule(filter.patternRule);
      const facts = toPatternFacts(setup, { decisionTimeMs: setup.entryTimeMs, symbol: '' });
      const res = matchesPattern(filter.patternRule, facts, {
        slMode: effectiveSlMode ?? filter.slMode ?? 'atr_buffer',
      });
      if (res.status !== 'match') return false;
    } catch {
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
    const pureGenus = box.identity
      ? formatPureGenusKey(box.identity)
      : formatPureGenusFromExactKey(exactKey);
    const scaleGenus = box.identity
      ? formatScaleGenusKey(box.identity)
      : formatScaleGenusFromExactKey(exactKey);
    const grpKey =
      filter.grouping === 'exact'
        ? exactKey
        : filter.grouping === 'pure_genus'
        ? pureGenus
        : filter.grouping === 'scale_genus'
        ? scaleGenus
        : filter.grouping === 'role_family'
        ? fam
        : `${box.tfTag} · ${fam}`;
    if (
      !filter.selectedZoneKeys.includes(exactKey) &&
      !filter.selectedZoneKeys.includes(grpKey) &&
      !filter.selectedZoneKeys.includes(pureGenus) &&
      !filter.selectedZoneKeys.includes(scaleGenus)
    ) {
      return false;
    }
  }
  if (filter.requiredMotif && !matchesSubChainMotif(box, filter.requiredMotif)) {
    return false;
  }
  return true;
}

interface CompiledRuleEntry {
  rule: ZoneFilterRule;
  hoursMask: number;
  tfSet: Set<string>;
  zoneKeySet: Set<string> | null;
}

interface CompiledRuleIndex {
  len: number;
  entries: CompiledRuleEntry[];
  byKey: Map<string, number[]>;
  wildcardIndices: number[];
  hasRoleFamily: boolean;
  hasTfRoleFamily: boolean;
  hasPureGenus: boolean;
  hasScaleGenus: boolean;
}

const compiledRuleIndexCache = new WeakMap<readonly ZoneFilterRule[], CompiledRuleIndex>();

function buildHoursMask(hours: readonly number[]): number {
  let mask = 0;
  for (let i = 0; i < hours.length; i++) {
    const h = hours[i];
    if (h >= 0 && h < 24) mask |= 1 << h;
  }
  return mask;
}

function getCompiledRuleIndex(rules: readonly ZoneFilterRule[]): CompiledRuleIndex {
  const cached = compiledRuleIndexCache.get(rules);
  if (cached && cached.len === rules.length) return cached;

  const entries: CompiledRuleEntry[] = new Array(rules.length);
  const byKey = new Map<string, number[]>();
  const wildcardIndices: number[] = [];
  let hasRoleFamily = false;
  let hasTfRoleFamily = false;
  let hasPureGenus = false;
  let hasScaleGenus = false;

  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (r.grouping === 'role_family') hasRoleFamily = true;
    else if (r.grouping === 'tf_role_family') hasTfRoleFamily = true;
    else if (r.grouping === 'pure_genus') hasPureGenus = true;
    else if (r.grouping === 'scale_genus') hasScaleGenus = true;

    entries[i] = {
      rule: r,
      hoursMask: buildHoursMask(r.allowedHours),
      tfSet: new Set(r.allowedTfs),
      zoneKeySet: r.selectedZoneKeys.length > 0 ? new Set(r.selectedZoneKeys) : null,
    };

    if (r.selectedZoneKeys.length === 0) {
      wildcardIndices.push(i);
    } else {
      for (let k = 0; k < r.selectedZoneKeys.length; k++) {
        const zk = r.selectedZoneKeys[k];
        let bucket = byKey.get(zk);
        if (!bucket) {
          bucket = [];
          byKey.set(zk, bucket);
        }
        if (bucket[bucket.length - 1] !== i) bucket.push(i);
      }
    }
  }

  const compiled: CompiledRuleIndex = {
    len: rules.length,
    entries,
    byKey,
    wildcardIndices,
    hasRoleFamily,
    hasTfRoleFamily,
    hasPureGenus,
    hasScaleGenus,
  };
  compiledRuleIndexCache.set(rules, compiled);
  return compiled;
}

function compiledEntryMatchesTrade(
  setup: SimulatedTradeSetup,
  entry: CompiledRuleEntry,
  effectiveSlMode?: StopLossMode,
  zoneKeyAlreadyVerified = false
): boolean {
  const filter = entry.rule;
  if (!zoneKeyAlreadyVerified && entry.zoneKeySet) {
    if (
      !entry.zoneKeySet.has(nodeTypeKeyOf(setup)) &&
      !entry.zoneKeySet.has(nodeGroupKeyOf(setup, filter.grouping)) &&
      !entry.zoneKeySet.has(nodeGroupKeyOf(setup, 'pure_genus')) &&
      !entry.zoneKeySet.has(nodeGroupKeyOf(setup, 'scale_genus'))
    ) {
      return false;
    }
  }
  if (filter.side === 'BUY' && !setup.isBuy) return false;
  if (filter.side === 'SELL' && setup.isBuy) return false;
  if (!entry.tfSet.has(setup.tfTag || 'M5')) return false;
  if ((entry.hoursMask & (1 << utcHourOf(setup.entryTimeMs))) === 0) return false;

  const hasMinRoom = typeof filter.minRoomToWallR === 'number' && filter.minRoomToWallR > 0;
  const hasTrend = filter.trendFilter === 'aligned_only' || filter.trendFilter === 'no_counter';
  const hasLaunch = filter.requireLaunchedFromHtf === true;
  const hasSpike = filter.forbidSharpSpike === true;
  if (hasMinRoom || hasTrend || hasLaunch || hasSpike) {
    const ec = setup.entryContext;
    if (!ec) return false;
    if (hasMinRoom) {
      const sl = effectiveSlMode ?? filter.slMode ?? 'atr_buffer';
      const { roomR } = resolveRoomRForSlMode(setup, sl);
      if (roomR !== null && roomR < filter.minRoomToWallR!) return false;
    }
    if (filter.trendFilter === 'aligned_only' && ec.trendAlignment !== 'aligned') return false;
    if (filter.trendFilter === 'no_counter' && ec.trendAlignment === 'counter') return false;
    if (hasLaunch && !ec.launchedFromHtfTf) return false;
    if (hasSpike && ec.approachSpeed === 'sharp_spike') return false;
  }
  if (filter.requiredMotif && !matchesSubChainMotif(setup, filter.requiredMotif)) {
    return false;
  }
  if (filter.patternRule !== undefined) {
    try {
      assertValidPatternRule(filter.patternRule);
      const facts = toPatternFacts(setup, { decisionTimeMs: setup.entryTimeMs, symbol: '' });
      const res = matchesPattern(filter.patternRule, facts, {
        slMode: effectiveSlMode ?? filter.slMode ?? 'atr_buffer',
      });
      if (res.status !== 'match') return false;
    } catch {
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
  filter: ZoneFilterFields | null | undefined,
  effectiveSlMode?: StopLossMode
): ZoneFilterRule | null {
  if (!filter) return null;
  if (filter.rules && filter.rules.length > 0) {
    const rules = filter.rules;
    if (rules.length < 6) {
      for (let i = 0; i < rules.length; i++) {
        if (singleRuleMatchesTrade(setup, rules[i], effectiveSlMode)) {
          return rules[i];
        }
      }
      return null;
    }

    const idx = getCompiledRuleIndex(rules);
    const exactKey = nodeTypeKeyOf(setup);
    const bExact = idx.byKey.get(exactKey);
    const bRoleFam = idx.hasRoleFamily
      ? idx.byKey.get(nodeGroupKeyOf(setup, 'role_family'))
      : undefined;
    const bTfRoleFam = idx.hasTfRoleFamily
      ? idx.byKey.get(nodeGroupKeyOf(setup, 'tf_role_family'))
      : undefined;
    const bPureGenus = idx.byKey.get(nodeGroupKeyOf(setup, 'pure_genus'));
    const bScaleGenus = idx.byKey.get(nodeGroupKeyOf(setup, 'scale_genus'));
    const bWild = idx.wildcardIndices.length > 0 ? idx.wildcardIndices : undefined;

    // Fast common case: only exact-key rules exist and match at most one bucket
    if (!bRoleFam && !bTfRoleFam && !bPureGenus && !bScaleGenus && !bWild) {
      if (!bExact) return null;
      for (let k = 0; k < bExact.length; k++) {
        const entry = idx.entries[bExact[k]];
        if (compiledEntryMatchesTrade(setup, entry, effectiveSlMode, true)) {
          return entry.rule;
        }
      }
      return null;
    }

    // Merge up to 6 sorted index lists in strictly ascending rule order (First-Match-Wins)
    let p0 = 0;
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;
    let p4 = 0;
    let p5 = 0;
    const l0 = bExact ? bExact.length : 0;
    const l1 = bRoleFam ? bRoleFam.length : 0;
    const l2 = bTfRoleFam ? bTfRoleFam.length : 0;
    const l3 = bWild ? bWild.length : 0;
    const l4 = bPureGenus ? bPureGenus.length : 0;
    const l5 = bScaleGenus ? bScaleGenus.length : 0;
    let lastTested = -1;

    while (p0 < l0 || p1 < l1 || p2 < l2 || p3 < l3 || p4 < l4 || p5 < l5) {
      const v0 = p0 < l0 ? bExact![p0] : 0x7fffffff;
      const v1 = p1 < l1 ? bRoleFam![p1] : 0x7fffffff;
      const v2 = p2 < l2 ? bTfRoleFam![p2] : 0x7fffffff;
      const v3 = p3 < l3 ? bWild![p3] : 0x7fffffff;
      const v4 = p4 < l4 ? bPureGenus![p4] : 0x7fffffff;
      const v5 = p5 < l5 ? bScaleGenus![p5] : 0x7fffffff;
      const minIdx = Math.min(v0, v1, v2, v3, v4, v5);
      if (v0 === minIdx) p0++;
      if (v1 === minIdx) p1++;
      if (v2 === minIdx) p2++;
      if (v3 === minIdx) p3++;
      if (v4 === minIdx) p4++;
      if (v5 === minIdx) p5++;
      if (minIdx === lastTested) continue;
      lastTested = minIdx;

      const entry = idx.entries[minIdx];
      if (compiledEntryMatchesTrade(setup, entry, effectiveSlMode, false)) {
        return entry.rule;
      }
    }
    return null;
  }
  if (!singleRuleMatchesTrade(setup, filter, effectiveSlMode)) return null;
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
    ...(typeof filter.minRoomToWallR === 'number' && filter.minRoomToWallR > 0
      ? { minRoomToWallR: filter.minRoomToWallR }
      : {}),
    ...(filter.trendFilter ? { trendFilter: filter.trendFilter } : {}),
    ...(filter.patternRule ? {patternRule:filter.patternRule} : {}),
    ...(filter.requireLaunchedFromHtf ? { requireLaunchedFromHtf: true } : {}),
    ...(filter.forbidSharpSpike ? { forbidSharpSpike: true } : {}),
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
  const rule = findMatchingZoneLockRule(
    setup,
    filter,
    overrideWithGlobals ? fallbackSlMode : undefined
  );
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
  const addPatternTfs = (rule?: PatternRuleV1) => {
    if (!rule) return;
    addTfs(rule.refTfs ?? []);
    if (rule.context?.tfTag) addTfs([rule.context.tfTag]);
    for (const step of rule.ancestors ?? []) {
      if (step.tfTag) addTfs([step.tfTag]);
      addTfs(step.refTfs ?? []);
    }
    for (const parent of rule.nestedParents ?? []) addTfs([parent.tfTag]);
  };
  const addMotifTfs = (motif: ZoneFilterFields['requiredMotif']) => {
    if (!motif) return;
    if (motif.parentConstraints) {
      for (const pc of motif.parentConstraints) {
        const canonical = TF_TAG_TO_CANONICAL[pc.tfTag];
        if (canonical) out.add(canonical);
      }
    }
    for (const tag of [motif.anchorIpTfTag, motif.mouthParentTfTag, motif.dpParentTfTag]) {
      if (!tag) continue;
      const canonical = TF_TAG_TO_CANONICAL[tag];
      if (canonical) out.add(canonical);
    }
  };
  if (filter.rules && filter.rules.length > 0) {
    for (let i = 0; i < filter.rules.length; i++) {
      addTfs(filter.rules[i].allowedTfs);
      addMotifTfs(filter.rules[i].requiredMotif);
      addPatternTfs(filter.rules[i].patternRule);
    }
  } else {
    addTfs(filter.allowedTfs);
    addMotifTfs(filter.requiredMotif);
    addPatternTfs(filter.patternRule);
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

function sanitizeRequiredMotif(raw: unknown): ZoneFilterFields['requiredMotif'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'string' || !m.id || typeof m.labelFa !== 'string') return undefined;
  const parentConstraints = Array.isArray(m.parentConstraints)
    ? m.parentConstraints
        .map((c) => {
          if (!c || typeof c !== 'object') return null;
          const obj = c as Record<string, unknown>;
          if (typeof obj.tfTag !== 'string' || !obj.tfTag) return null;
          return {
            tfTag: obj.tfTag,
            ...(typeof obj.aligned === 'boolean' ? { aligned: obj.aligned } : {}),
            ...(typeof obj.roleContains === 'string' && obj.roleContains
              ? { roleContains: obj.roleContains }
              : {}),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : undefined;
  return {
    id: m.id,
    labelFa: m.labelFa,
    ...(typeof m.selfCoreRole === 'string' && VALID_CORE_ROLES.has(m.selfCoreRole)
      ? { selfCoreRole: m.selfCoreRole as NonNullable<ZoneFilterFields['requiredMotif']>['selfCoreRole'] }
      : {}),
    ...(typeof m.ancestorRoleContains === 'string' && VALID_ANCESTOR_ROLES.has(m.ancestorRoleContains)
      ? {
          ancestorRoleContains: m.ancestorRoleContains as NonNullable<
            ZoneFilterFields['requiredMotif']
          >['ancestorRoleContains'],
        }
      : {}),
    ...(parentConstraints && parentConstraints.length > 0 ? { parentConstraints } : {}),
    ...(typeof m.anchorIpTfTag === 'string' && m.anchorIpTfTag
      ? { anchorIpTfTag: m.anchorIpTfTag }
      : {}),
    ...(typeof m.exactSwapGen === 'number' && Number.isInteger(m.exactSwapGen)
      ? { exactSwapGen: m.exactSwapGen }
      : {}),
    ...(typeof m.swapSourceRole === 'string' && m.swapSourceRole
      ? { swapSourceRole: m.swapSourceRole }
      : {}),
    ...(typeof m.mouthParentTfTag === 'string' && m.mouthParentTfTag
      ? { mouthParentTfTag: m.mouthParentTfTag }
      : {}),
    ...(typeof m.dpParentTfTag === 'string' && m.dpParentTfTag
      ? { dpParentTfTag: m.dpParentTfTag }
      : {}),
  };
}

function sanitizeContextFilters(r: Record<string, unknown>): Pick<
  ZoneFilterFields,
  'minRoomToWallR' | 'trendFilter' | 'requireLaunchedFromHtf' | 'forbidSharpSpike' | 'requiredMotif'
> {
  const minRoomToWallR =
    typeof r.minRoomToWallR === 'number' && Number.isFinite(r.minRoomToWallR) && r.minRoomToWallR > 0
      ? Number(r.minRoomToWallR.toFixed(2))
      : undefined;
  const trendFilter =
    r.trendFilter === 'any' || r.trendFilter === 'aligned_only' || r.trendFilter === 'no_counter'
      ? r.trendFilter
      : undefined;
  const requireLaunchedFromHtf = r.requireLaunchedFromHtf === true ? true : undefined;
  const forbidSharpSpike = r.forbidSharpSpike === true ? true : undefined;
  const requiredMotif = sanitizeRequiredMotif(r.requiredMotif);
  return {
    ...(minRoomToWallR !== undefined ? { minRoomToWallR } : {}),
    ...(trendFilter !== undefined ? { trendFilter } : {}),
    ...(requireLaunchedFromHtf ? { requireLaunchedFromHtf } : {}),
    ...(forbidSharpSpike ? { forbidSharpSpike } : {}),
    ...(requiredMotif ? { requiredMotif } : {}),
  };
}

function parsePatternRuleStrict(raw: unknown): { ok: true; value?: PatternRuleV1 } | { ok: false } {
  if (raw === undefined) return { ok: true };
  if (raw === null || typeof raw !== 'object') return { ok: false };
  try {
    const rule=raw as PatternRuleV1;
    assertValidPatternRule(rule);
    const validList=(list?:string[])=>list===undefined || (Array.isArray(list) && list.length>0 && list.every(x=>typeof x==='string' && x.trim()));
    if(!validList(rule.nodeRoles)||!validList(rule.refTfs)||
      (rule.exactNodeTypeKey!==undefined && (typeof rule.exactNodeTypeKey!=='string'||!rule.exactNodeTypeKey.trim()))||
      [rule.minSwapGen,rule.exactSwapGen].some(n=>n!==undefined && (!Number.isInteger(n)||n<0))) return {ok:false};
    if(rule.ancestors!==undefined && (!Array.isArray(rule.ancestors)||!rule.ancestors.length||
      rule.ancestors.some(a=>!Number.isInteger(a.offset)||a.offset<1||!validList(a.roles)||!validList(a.refTfs)||
        Object.keys(a).some(k=>!['offset','roles','refTfs','tfTag','minSwapGen','edgeFromChild'].includes(k))))) return {ok:false};
    if(rule.nestedParents!==undefined && (!Array.isArray(rule.nestedParents)||!rule.nestedParents.length||
      rule.nestedParents.some(p=>!p.tfTag||!validList(p.roles)||Object.keys(p).some(k=>!['tfTag','roles','aligned'].includes(k))))) return {ok:false};
    const c=rule.context;
    if(c!==undefined && (!c || typeof c!=='object' || Array.isArray(c) ||
      (c.trend!==undefined && !['aligned_only','no_counter'].includes(c.trend))||
      (c.side!==undefined && !['BUY','SELL'].includes(c.side))||
      (c.minRoomR!==undefined && ![1.5,2,3].includes(c.minRoomR))||
      (c.launchedFromHtf!==undefined && c.launchedFromHtf!==true)||
      (c.noSpikeApproach!==undefined && c.noSpikeApproach!==true))) return {ok:false};
    if(!Object.entries(rule).some(([k,v])=>k!=='version' && v!==undefined && (k!=='context'||Object.keys(c??{}).length))) return {ok:false};
    return { ok: true, value: structuredClone(rule) };
  } catch {
    return { ok: false };
  }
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
  const parsedPatternRule = parsePatternRuleStrict(r.patternRule);
  if (!parsedPatternRule.ok) return null;
  if (r.patternRisk!==undefined && (!validPatternRisk(r.patternRisk)||!slMode||!exitModel||!parsedPatternRule.value)) return null;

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
    ...(validPatternRisk(r.patternRisk)?{patternRisk:r.patternRisk}:{}),
    ...(parsedPatternRule.value ? { patternRule: parsedPatternRule.value } : {}),
    ...sanitizeContextFilters(r),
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
  const topPatternRule = parsePatternRuleStrict(r.patternRule);
  if (!topPatternRule.ok) return null;
  let normalizedRules: ZoneFilterRule[] = [];
  if (Array.isArray(r.rules)) {
    for (const rawRule of r.rules) {
      const nr = normalizeZoneRule(rawRule);
      if (nr === null) {
        // Never silently drop a corrupted rule containing patternRule (could widen basket to match-all!)
        if (
          rawRule &&
          typeof rawRule === 'object' &&
          ('patternRule' in rawRule || 'patternRisk' in rawRule)
        ) {
          return null;
        }
        continue;
      }
      normalizedRules.push(nr);
    }
  }
  const policy=normalizedRules.find(rule=>rule.patternRisk)?.patternRisk;
  if(policy && normalizedRules.some(rule=>JSON.stringify(rule.patternRisk)!==JSON.stringify(policy))) return null;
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
    ...(topPatternRule.value ? { patternRule: topPatternRule.value } : {}),
    ...sanitizeContextFilters(r),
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
          ...sanitizeContextFilters(r as unknown as Record<string, unknown>),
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
    ...(filter.patternRule ? {patternRule:filter.patternRule} : {}),
    ...(p.sourceLabel ? { sourceLabel: p.sourceLabel } : {}),
    ...(rules ? { rules } : {}),
    ...sanitizeContextFilters(filter as unknown as Record<string, unknown>),
  };
}
