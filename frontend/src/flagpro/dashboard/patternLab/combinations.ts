import { MARKET_SESSION_PRESETS } from '../backtestAnalyzer';
import {
  canonicalKey,
  type PatternContextConstraints,
  type PatternRuleV1,
} from '../../engine/patternRule';

export interface ContextAxisOption {
  axis: keyof PatternContextConstraints;
  value: PatternContextConstraints[keyof PatternContextConstraints];
}

export interface ContextExpansionOptions {
  contextLimit?: number;
  allowedTimeframes?: readonly string[];
  allowedDirections?: readonly ('BUY' | 'SELL')[];
  allowedSessionIds?: readonly string[];
}

export function getAllowedSessionHoursUtc(): Readonly<Record<string, readonly number[]>> {
  const out: Record<string, readonly number[]> = {};
  for (const preset of MARKET_SESSION_PRESETS) {
    if (preset.id === 'london_ny' || preset.id === 'london_overlap') {
      out[preset.id] = [...preset.hoursUtc];
    }
  }
  return out;
}

/**
 * Closed context axes per spec §2.1:
 * trend (aligned_only | no_counter), minRoomR (1.5 | 2 | 3), launchedFromHtf,
 * noSpikeApproach, session (london_ny | london_overlap), side, and target tfTag.
 * Inherent side/tf inside `exactNodeTypeKey` are excluded so they cannot be duplicated.
 */
export function generateContextCandidates(
  baseRule: PatternRuleV1,
  options: ContextExpansionOptions = {}
): ContextAxisOption[] {
  const out: ContextAxisOption[] = [
    { axis: 'trend', value: 'aligned_only' },
    { axis: 'trend', value: 'no_counter' },
    { axis: 'minRoomR', value: 1.5 },
    { axis: 'minRoomR', value: 2 },
    { axis: 'minRoomR', value: 3 },
    { axis: 'launchedFromHtf', value: true },
    { axis: 'noSpikeApproach', value: true },
  ];

  const sessions = options.allowedSessionIds ?? ['london_ny', 'london_overlap'];
  for (const sid of sessions) {
    if (sid === 'london_ny' || sid === 'london_overlap') {
      out.push({ axis: 'sessionId', value: sid });
    }
  }

  // Exact nodeTypeKey already encodes side (▲/▼) and tfTag (e.g. M5)
  const hasInherentSideAndTf = Boolean(baseRule.exactNodeTypeKey);
  if (!hasInherentSideAndTf) {
    for (const dir of options.allowedDirections ?? ['BUY', 'SELL']) {
      out.push({ axis: 'side', value: dir });
    }
    for (const tf of options.allowedTimeframes ?? []) {
      if (tf) out.push({ axis: 'tfTag', value: tf });
    }
  }

  return out;
}

/**
 * Expand one structural base rule with 0, 1, or up to `contextLimit` (default 2) distinct-axis context conditions.
 * Never repeats an axis and never exceeds `contextLimit`.
 */
export function expandRuleWithContexts(
  baseRule: PatternRuleV1,
  options: ContextExpansionOptions = {}
): PatternRuleV1[] {
  const limit = Math.max(0, Math.min(2, options.contextLimit ?? 2));
  const axes = generateContextCandidates(baseRule, options);
  const existingCtx = baseRule.context ?? {};
  const existingKeys = new Set(
    Object.keys(existingCtx).filter(
      (k) => (existingCtx as Record<string, unknown>)[k] !== undefined
    )
  );
  const remainingBudget = Math.max(0, limit - existingKeys.size);
  const filteredAxes = axes.filter((a) => !existingKeys.has(a.axis));

  const out: PatternRuleV1[] = [];
  const seen = new Set<string>();
  const push = (ctxPatch?: PatternContextConstraints) => {
    const merged: PatternContextConstraints = {
      ...existingCtx,
      ...(ctxPatch ?? {}),
    };
    const rule: PatternRuleV1 =
      Object.keys(merged).length > 0
        ? { ...baseRule, context: merged }
        : { ...baseRule };
    const key = canonicalKey(rule);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(rule);
  };

  push();
  if (remainingBudget >= 1) {
    for (let i = 0; i < filteredAxes.length; i += 1) {
      const a = filteredAxes[i];
      push({ [a.axis]: a.value } as PatternContextConstraints);
    }
  }
  if (remainingBudget >= 2) {
    for (let i = 0; i < filteredAxes.length; i += 1) {
      for (let j = i + 1; j < filteredAxes.length; j += 1) {
        const a = filteredAxes[i];
        const b = filteredAxes[j];
        if (a.axis === b.axis) continue;
        push({
          [a.axis]: a.value,
          [b.axis]: b.value,
        } as PatternContextConstraints);
      }
    }
  }

  return out;
}

/** Combine two compatible base rules from distinct structural categories without conflicting predicates. */
export function combineBaseRules(
  a: PatternRuleV1,
  b: PatternRuleV1
): PatternRuleV1 | null {
  if (a.exactNodeTypeKey && b.exactNodeTypeKey && a.exactNodeTypeKey !== b.exactNodeTypeKey) {
    return null;
  }
  const combined: PatternRuleV1 = {
    version: 1,
    ...(a.exactNodeTypeKey || b.exactNodeTypeKey
      ? { exactNodeTypeKey: a.exactNodeTypeKey ?? b.exactNodeTypeKey }
      : {}),
  };
  const roles = Array.from(new Set([...(a.nodeRoles ?? []), ...(b.nodeRoles ?? [])]));
  if (roles.length > 0) combined.nodeRoles = roles;
  const refs = Array.from(new Set([...(a.refTfs ?? []), ...(b.refTfs ?? [])]));
  if (refs.length > 0) combined.refTfs = refs;
  if (a.exactSwapGen !== undefined && b.exactSwapGen !== undefined && a.exactSwapGen !== b.exactSwapGen) {
    return null;
  }
  if (a.exactSwapGen !== undefined || b.exactSwapGen !== undefined) {
    combined.exactSwapGen = a.exactSwapGen ?? b.exactSwapGen;
  }

  const ancByOffset = new Map<number, NonNullable<PatternRuleV1['ancestors']>[number]>();
  for (const s of [...(a.ancestors ?? []), ...(b.ancestors ?? [])]) {
    if (ancByOffset.has(s.offset)) return null; // avoid conflicting same-offset step merge
    ancByOffset.set(s.offset, { ...s });
  }
  if (ancByOffset.size > 0) {
    combined.ancestors = Array.from(ancByOffset.values()).sort((x, y) => x.offset - y.offset);
  }

  const npByTf = new Map<string, NonNullable<PatternRuleV1['nestedParents']>[number]>();
  for (const np of [...(a.nestedParents ?? []), ...(b.nestedParents ?? [])]) {
    if (npByTf.has(np.tfTag)) return null; // avoid conflicting same-TF nesting merge
    npByTf.set(np.tfTag, { ...np });
  }
  if (npByTf.size > 0) {
    combined.nestedParents = Array.from(npByTf.values());
  }

  if (canonicalKey(combined) === canonicalKey(a) || canonicalKey(combined) === canonicalKey(b)) {
    return null;
  }
  return combined;
}
