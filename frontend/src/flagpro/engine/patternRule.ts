import type { StopLossMode } from '../types';
import type { PatternFacts, PatternNestedParentFact } from './patternFeatures';

export type PatternMatchStatus = 'match' | 'miss' | 'unknown';
export type PatternRuleScope = 'local' | 'shared';

export interface LineageStepConstraint {
  /** Distance from entry node: 1 = direct parent, 2 = grandparent / 1 intermediary, etc. */
  offset: number;
  roles?: string[];
  refTfs?: string[];
  tfTag?: string;
  minSwapGen?: number;
  edgeFromChild?: string;
}

export interface NestedParentConstraint {
  tfTag: string;
  roles?: string[];
  aligned?: boolean;
}

export interface PatternContextConstraints {
  trend?: 'aligned_only' | 'no_counter';
  minRoomR?: 1.5 | 2 | 3;
  launchedFromHtf?: boolean;
  noSpikeApproach?: boolean;
  sessionId?: string;
  side?: 'BUY' | 'SELL';
  tfTag?: string;
}

export interface PatternRuleV1 {
  version: 1;
  exactNodeTypeKey?: string;
  nodeRoles?: string[];
  refTfs?: string[];
  exactSwapGen?: number;
  minSwapGen?: number;
  ancestors?: LineageStepConstraint[];
  nestedParents?: NestedParentConstraint[];
  context?: PatternContextConstraints;
}

export interface PatternMatchResult {
  status: PatternMatchStatus;
  reasonCode: string;
}

export interface RuleComplexityVector {
  contextCount: number;
  nodeCount: number;
  edgeCount: number;
  predicateCount: number;
}

const ALLOWED_RULE_KEYS = new Set([
  'version',
  'exactNodeTypeKey',
  'nodeRoles',
  'refTfs',
  'exactSwapGen',
  'minSwapGen',
  'ancestors',
  'nestedParents',
  'context',
]);

const ALLOWED_CONTEXT_KEYS = new Set([
  'trend',
  'minRoomR',
  'launchedFromHtf',
  'noSpikeApproach',
  'sessionId',
  'side',
  'tfTag',
]);

const DEFAULT_SESSION_HOURS_UTC: Readonly<Record<string, readonly number[]>> = {
  london_ny: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
  london_overlap: [7, 8, 9, 10, 11, 12, 13, 14, 15],
};

function codePointCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(list?: readonly string[]): string[] {
  if (!list || list.length === 0) return [];
  return Array.from(new Set(list.filter((s) => typeof s === 'string' && s.length > 0))).sort(
    codePointCmp
  );
}

/** Validate version and reject unknown fields so malformed rules fail loudly. */
export function assertValidPatternRule(rule: PatternRuleV1): void {
  if (!rule || typeof rule !== 'object' || rule.version !== 1) {
    throw new Error(`Unsupported PatternRule version: ${String((rule as { version?: unknown })?.version)}`);
  }
  for (const key of Object.keys(rule)) {
    if (!ALLOWED_RULE_KEYS.has(key)) {
      throw new Error(`Unknown PatternRuleV1 field: ${key}`);
    }
  }
  if (rule.context) {
    for (const ck of Object.keys(rule.context)) {
      if (!ALLOWED_CONTEXT_KEYS.has(ck)) {
        throw new Error(`Unknown PatternContextConstraints field: ${ck}`);
      }
    }
  }
}

/** Normalize a PatternRuleV1 into a deterministic semantic canonical object. */
export function normalizePatternRule(rule: PatternRuleV1): Record<string, unknown> {
  assertValidPatternRule(rule);
  const norm: Record<string, unknown> = { version: 1 };

  if (rule.exactNodeTypeKey) norm.exactNodeTypeKey = rule.exactNodeTypeKey;
  const nodeRoles = uniqueSorted(rule.nodeRoles);
  if (nodeRoles.length > 0) norm.nodeRoles = nodeRoles;
  const refTfs = uniqueSorted(rule.refTfs);
  if (refTfs.length > 0) norm.refTfs = refTfs;
  if (rule.exactSwapGen !== undefined) norm.exactSwapGen = rule.exactSwapGen;
  if (rule.minSwapGen !== undefined) norm.minSwapGen = rule.minSwapGen;

  if (rule.ancestors && rule.ancestors.length > 0) {
    norm.ancestors = [...rule.ancestors]
      .map((step) => {
        const out: Record<string, unknown> = { offset: step.offset };
        const roles = uniqueSorted(step.roles);
        if (roles.length > 0) out.roles = roles;
        const rTfs = uniqueSorted(step.refTfs);
        if (rTfs.length > 0) out.refTfs = rTfs;
        if (step.tfTag) out.tfTag = step.tfTag;
        if (step.minSwapGen !== undefined) out.minSwapGen = step.minSwapGen;
        if (step.edgeFromChild) out.edgeFromChild = step.edgeFromChild;
        return out;
      })
      .sort((a, b) => Number(a.offset) - Number(b.offset));
  }

  if (rule.nestedParents && rule.nestedParents.length > 0) {
    norm.nestedParents = [...rule.nestedParents]
      .map((np) => {
        const out: Record<string, unknown> = { tfTag: np.tfTag };
        const roles = uniqueSorted(np.roles);
        if (roles.length > 0) out.roles = roles;
        if (np.aligned !== undefined) out.aligned = np.aligned;
        return out;
      })
      .sort((a, b) => codePointCmp(JSON.stringify(a), JSON.stringify(b)));
  }

  if (rule.context) {
    const ctx: Record<string, unknown> = {};
    for (const k of Object.keys(rule.context).sort(codePointCmp)) {
      const val = (rule.context as Record<string, unknown>)[k];
      if (val !== undefined) ctx[k] = val;
    }
    if (Object.keys(ctx).length > 0) norm.context = ctx;
  }

  return norm;
}

/** Semantic key independent of sample IDs, stats, Persian labels, or condition array ordering. */
export function canonicalKey(rule: PatternRuleV1): string {
  const norm = normalizePatternRule(rule);
  return `pr1:${JSON.stringify(norm)}`;
}

/** Execution key binding semantic canonicalKey to a concrete (slMode, exitModel) pair. */
export function executionKey(
  rule: PatternRuleV1,
  slMode: StopLossMode,
  exitModel: string
): string {
  return `${canonicalKey(rule)}@@${slMode}::${exitModel}`;
}

/** Per spec §4: exact name or own entry-node role requirement is `local`; everything else is `shared`. */
export function resolveRuleScope(rule: PatternRuleV1): PatternRuleScope {
  assertValidPatternRule(rule);
  if (rule.exactNodeTypeKey) return 'local';
  if (rule.nodeRoles && rule.nodeRoles.length > 0) return 'local';
  return 'shared';
}

/** Simplicity vector `[contextCount, nodeCount, edgeCount, predicateCount]` per §2.1. */
export function computeRuleComplexity(rule: PatternRuleV1): RuleComplexityVector {
  assertValidPatternRule(rule);
  const ctx = rule.context ?? {};
  const contextCount = Object.values(ctx).filter((v) => v !== undefined).length;
  const ancCount = rule.ancestors?.length ?? 0;
  const nestedCount = rule.nestedParents?.length ?? 0;
  const nodeCount = 1 + ancCount + nestedCount;
  const edgeCount = ancCount + nestedCount;
  let predicateCount = contextCount;
  if (rule.exactNodeTypeKey) predicateCount += 1;
  if (rule.nodeRoles?.length) predicateCount += rule.nodeRoles.length;
  if (rule.refTfs?.length) predicateCount += rule.refTfs.length;
  if (rule.exactSwapGen !== undefined) predicateCount += 1;
  if (rule.minSwapGen !== undefined) predicateCount += 1;
  for (const a of rule.ancestors ?? []) {
    predicateCount += (a.roles?.length ?? 0) + (a.refTfs?.length ?? 0) + (a.tfTag ? 1 : 0);
  }
  for (const n of rule.nestedParents ?? []) {
    predicateCount += 1 + (n.roles?.length ?? 0) + (n.aligned !== undefined ? 1 : 0);
  }
  return { contextCount, nodeCount, edgeCount, predicateCount };
}

export function compareRuleSimplicity(a: PatternRuleV1, b: PatternRuleV1): number {
  const ca = computeRuleComplexity(a);
  const cb = computeRuleComplexity(b);
  if (ca.contextCount !== cb.contextCount) return ca.contextCount - cb.contextCount;
  if (ca.nodeCount !== cb.nodeCount) return ca.nodeCount - cb.nodeCount;
  if (ca.edgeCount !== cb.edgeCount) return ca.edgeCount - cb.edgeCount;
  if (ca.predicateCount !== cb.predicateCount) return ca.predicateCount - cb.predicateCount;
  return codePointCmp(canonicalKey(a), canonicalKey(b));
}

function tfRank(tfTag: string): number {
  switch (tfTag) {
    case 'M1':
      return 1;
    case 'M5':
      return 2;
    case 'M15':
      return 3;
    case 'H1':
      return 4;
    case 'H4':
      return 5;
    case 'D1':
      return 6;
    case 'W1':
      return 7;
    default:
      return 0;
  }
}

function parentMatchesConstraint(
  p: PatternNestedParentFact,
  c: NestedParentConstraint,
  selfTfTag: string
): boolean {
  if (tfRank(p.tfTag) <= tfRank(selfTfTag)) return false;
  if (p.tfTag !== c.tfTag) return false;
  if (c.aligned !== undefined && p.aligned !== c.aligned) return false;
  if (c.roles && c.roles.length > 0) {
    const pSet = new Set(p.roles);
    for (const r of c.roles) {
      if (!pSet.has(r)) return false;
    }
  }
  return true;
}

/** Match multiple nested-parent constraints to DISTINCT higher-TF boxes (backtracking bipartite match). */
function matchDistinctNestedParents(
  constraints: readonly NestedParentConstraint[],
  parents: readonly PatternNestedParentFact[],
  selfTfTag: string
): boolean {
  const used = new Set<string>();
  const dfs = (idx: number): boolean => {
    if (idx >= constraints.length) return true;
    const c = constraints[idx];
    for (const p of parents) {
      if (used.has(p.boxId)) continue;
      if (!parentMatchesConstraint(p, c, selfTfTag)) continue;
      used.add(p.boxId);
      if (dfs(idx + 1)) return true;
      used.delete(p.boxId);
    }
    return false;
  };
  return dfs(0);
}

/**
 * Evaluate a `PatternRuleV1` strictly against read-only decision-time `PatternFacts`.
 * Returns `match`, `miss`, or `unknown` with a deterministic reasonCode.
 */
export function matchesPattern(
  rule: PatternRuleV1,
  facts: PatternFacts,
  opts: {
    slMode?: StopLossMode;
    sessionHoursById?: Readonly<Record<string, readonly number[]>>;
  } = {}
): PatternMatchResult {
  assertValidPatternRule(rule);
  return matchValidatedPattern(rule, facts, opts);
}

/** For repeated matching within a synchronous scan of one unchanged rule. */
export function compilePatternMatcher(rule: PatternRuleV1) {
  assertValidPatternRule(rule);
  return (facts: PatternFacts, opts: Parameters<typeof matchesPattern>[2]) =>
    matchValidatedPattern(rule, facts, opts ?? {});
}

function matchValidatedPattern(
  rule: PatternRuleV1, facts: PatternFacts, opts: NonNullable<Parameters<typeof matchesPattern>[2]>
): PatternMatchResult {
  if (rule.exactNodeTypeKey !== undefined) {
    if (!facts.nodeTypeKey) return { status: 'unknown', reasonCode: 'missing_node_type_key' };
    if (facts.nodeTypeKey !== rule.exactNodeTypeKey) {
      return { status: 'miss', reasonCode: 'exact_key_mismatch' };
    }
  }

  if (rule.nodeRoles && rule.nodeRoles.length > 0) {
    if (facts.roles.length === 0) return { status: 'unknown', reasonCode: 'missing_node_roles' };
    for (const r of rule.nodeRoles) {
      if (!facts.roles.includes(r)) return { status: 'miss', reasonCode: 'node_role_mismatch' };
    }
  }

  if (rule.refTfs && rule.refTfs.length > 0) {
    for (const tf of rule.refTfs) {
      if (!facts.refTfs.includes(tf)) return { status: 'miss', reasonCode: 'ref_tf_mismatch' };
    }
  }

  if (rule.exactSwapGen !== undefined && facts.swapGeneration !== rule.exactSwapGen) {
    return { status: 'miss', reasonCode: 'swap_gen_mismatch' };
  }
  if (rule.minSwapGen !== undefined && facts.swapGeneration < rule.minSwapGen) {
    return { status: 'miss', reasonCode: 'swap_gen_below_min' };
  }

  if (rule.ancestors && rule.ancestors.length > 0) {
    for (const step of rule.ancestors) {
      const idx = step.offset - 1;
      if (idx < 0 || idx >= facts.ancestors.length) {
        return facts.lineageComplete
          ? { status: 'miss', reasonCode: 'ancestor_absent' }
          : { status: 'unknown', reasonCode: 'lineage_incomplete' };
      }
      const anc = facts.ancestors[idx];
      if (step.tfTag && anc.tfTag !== step.tfTag) {
        return { status: 'miss', reasonCode: 'ancestor_tf_mismatch' };
      }
      if (step.edgeFromChild && anc.edgeFromChild !== step.edgeFromChild) {
        return { status: 'miss', reasonCode: 'ancestor_edge_mismatch' };
      }
      if (step.minSwapGen !== undefined && anc.swapGeneration < step.minSwapGen) {
        return { status: 'miss', reasonCode: 'ancestor_swap_gen_below_min' };
      }
      if (step.roles && step.roles.length > 0) {
        const aRoles = new Set(anc.roles);
        for (const r of step.roles) {
          if (!aRoles.has(r)) return { status: 'miss', reasonCode: 'ancestor_role_mismatch' };
        }
      }
      if (step.refTfs && step.refTfs.length > 0) {
        const aRefs = new Set(anc.refTfs);
        for (const tf of step.refTfs) {
          if (!aRefs.has(tf)) return { status: 'miss', reasonCode: 'ancestor_ref_tf_mismatch' };
        }
      }
    }
  }

  if (rule.nestedParents && rule.nestedParents.length > 0) {
    if (!matchDistinctNestedParents(rule.nestedParents, facts.nestedParents, facts.tfTag)) {
      return { status: 'miss', reasonCode: 'nested_parent_mismatch' };
    }
  }

  const ctx = rule.context;
  if (ctx) {
    if (ctx.side !== undefined) {
      const side = facts.isBuy ? 'BUY' : 'SELL';
      if (side !== ctx.side) return { status: 'miss', reasonCode: 'side_mismatch' };
    }
    if (ctx.tfTag !== undefined && facts.tfTag !== ctx.tfTag) {
      return { status: 'miss', reasonCode: 'tf_mismatch' };
    }
    if (ctx.sessionId !== undefined) {
      const table = opts.sessionHoursById ?? DEFAULT_SESSION_HOURS_UTC;
      const hours = table[ctx.sessionId];
      if (!hours) return { status: 'unknown', reasonCode: 'unknown_session_preset' };
      if (!hours.includes(facts.entryHourUtc)) {
        return { status: 'miss', reasonCode: 'outside_session' };
      }
    }
    if (ctx.trend !== undefined) {
      if (facts.trendAlignment === 'unknown') {
        return { status: 'unknown', reasonCode: 'missing_trend_context' };
      }
      if (ctx.trend === 'aligned_only' && facts.trendAlignment !== 'aligned') {
        return { status: 'miss', reasonCode: 'trend_not_aligned' };
      }
      if (ctx.trend === 'no_counter' && facts.trendAlignment === 'counter') {
        return { status: 'miss', reasonCode: 'trend_counter' };
      }
    }
    if (ctx.launchedFromHtf === true) {
      if (!facts.hasEntryContext) {
        return { status: 'unknown', reasonCode: 'missing_launch_context' };
      }
      if (!facts.launchedFromHtfTf) {
        return { status: 'miss', reasonCode: 'not_launched_from_htf' };
      }
    }
    if (ctx.noSpikeApproach === true) {
      if (facts.approachSpeed === 'unknown') {
        return { status: 'unknown', reasonCode: 'missing_approach_speed' };
      }
      if (facts.approachSpeed === 'sharp_spike') {
        return { status: 'miss', reasonCode: 'spike_approach' };
      }
    }
    if (ctx.minRoomR !== undefined) {
      if (facts.wallState === 'unknown') {
        return { status: 'unknown', reasonCode: 'missing_wall_context' };
      }
      if (facts.wallState === 'present') {
        const riskPrice = opts.slMode ? facts.slRiskPrices[opts.slMode] : undefined;
        if (!(typeof riskPrice === 'number' && Number.isFinite(riskPrice) && riskPrice > 0)) {
          return { status: 'unknown', reasonCode: 'missing_sl_risk_price' };
        }
        if (facts.wallDistPrice === null || facts.wallDistPrice < ctx.minRoomR * riskPrice) {
          return { status: 'miss', reasonCode: 'insufficient_room_r' };
        }
      }
    }
  }

  return { status: 'match', reasonCode: 'matched' };
}
