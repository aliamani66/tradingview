import { weekStartMsUtc } from '../analyticsEngine';
import { assignEventFamily, type NodeFamily } from '../../engine/patternEligibility';
import type { PatternFacts } from '../../engine/patternFeatures';
import {
  canonicalKey,
  compareRuleSimplicity,
  compilePatternMatcher,
  resolveRuleScope,
  type PatternRuleScope,
  type PatternRuleV1,
} from '../../engine/patternRule';
import { STOP_LOSS_MODES_ORDER, type StopLossMode } from '../../types';
import { combineBaseRules, expandRuleWithContexts, getAllowedSessionHoursUtc } from './combinations';
import { enumerateNesting } from './nestingPatterns';
import { deduplicateEquivalentRules, type DeduplicatedRuleEntry, type IndexedRuleEntry } from './patternIndex';
import type { ResearchProfile } from './profile';
import { enumerateRoles } from './rolePatterns';
import { enumerateSequences } from './sequencePatterns';

export type SearchExclusionReason =
  | 'insufficient_support'
  | 'insufficient_families'
  | 'outside_quota'
  | 'equivalent';

export interface SearchCandidateStats {
  key: string;
  rule: PatternRuleV1;
  scope: PatternRuleScope;
  group: 'roles' | 'sequences' | 'nesting' | 'pairs';
  uniqueOpps: number;
  h1Opps: number;
  h2Opps: number;
  activeWeeks: number;
  supportingFamilies: number;
  matchMasks: Record<StopLossMode, string>;
  unknownMasks: Record<StopLossMode, string>;
}

export interface SearchExcludedEntry {
  key: string;
  rule: PatternRuleV1;
  reason: SearchExclusionReason;
  representativeKey?: string;
}

export interface SearchUniverseResult {
  incomplete: boolean;
  incompleteReason: string | null;
  quotaGroups: {
    roles: SearchCandidateStats[];
    sequences: SearchCandidateStats[];
    nesting: SearchCandidateStats[];
    pairs: SearchCandidateStats[];
  };
  bases: SearchCandidateStats[];
  rules: DeduplicatedRuleEntry[];
  excluded: SearchExcludedEntry[];
  maxRuleModelPairs: number;
}

function codePointCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareCandidatePriority(a: SearchCandidateStats, b: SearchCandidateStats): number {
  if (a.supportingFamilies !== b.supportingFamilies) return b.supportingFamilies - a.supportingFamilies;
  if (a.activeWeeks !== b.activeWeeks) return b.activeWeeks - a.activeWeeks;
  if (a.uniqueOpps !== b.uniqueOpps) return b.uniqueOpps - a.uniqueOpps;
  const simp = compareRuleSimplicity(a.rule, b.rule);
  if (simp !== 0) return simp;
  return codePointCmp(a.key, b.key);
}

const maskDecoder = new TextDecoder();
const modeBits: Record<StopLossMode, number> = {
  fixed_pips: 1, atr_buffer: 2, pure_atr: 4, box_percent: 8,
};
function evaluateRuleSupport(params: {
  base?: SearchCandidateStats;
  indices?: number[];
  rule: PatternRuleV1;
  group: SearchCandidateStats['group'];
  sortedFacts: readonly PatternFacts[];
  midMs: number;
  eligibleSlModesByOpp?: Readonly<Record<string, readonly StopLossMode[]>>;
  sessionHoursById: Readonly<Record<string, readonly number[]>>;
  minFamilyEvents: number;
}): SearchCandidateStats {
  const { rule, group, sortedFacts, midMs, eligibleSlModesByOpp, sessionHoursById, minFamilyEvents } =
    params;
  const scope = resolveRuleScope(rule);
  const { base, indices } = params;
  // One byte per candidate row. Expand to full masks only for retained contexts.
  // Lower four bits are matches, upper four are unknowns.
  const flags = new Uint8Array(indices?.length ?? sortedFacts.length);
  function expand(unknown: boolean) {
    const masks = {} as Record<StopLossMode, string>;
    const bytes = new Uint8Array(sortedFacts.length);
    for (const mode of STOP_LOSS_MODES_ORDER) {
      const bit = modeBits[mode] << (unknown ? 4 : 0);
      bytes.fill(48);
      const inherited = unknown && base ? base.unknownMasks[mode] : undefined;
      if (inherited) {
        for (let i = inherited.indexOf('1'); i >= 0; i = inherited.indexOf('1', i + 1)) bytes[i] = 49;
      }
      for (let j = 0; j < flags.length; j++) {
        if (flags[j] & bit) bytes[indices ? indices[j] : j] = 49;
      }
      masks[mode] = maskDecoder.decode(bytes);
    }
    return masks;
  }
  // Structural predicates are evaluated before context. A context cannot rescue
  // a base miss or change a structural unknown. Only room in R depends on SL.
  const predicate: PatternRuleV1 = base ? { version:1, context:rule.context } : rule;
  const match = compilePatternMatcher(predicate);
  let uniqueOpps = 0;
  let h1Opps = 0;
  let h2Opps = 0;
  const weeks = new Set<number>();
  const eventsByKey = new Map<string, Set<NodeFamily>>();

  const count = indices?.length ?? sortedFacts.length;
  for (let cursor = 0; cursor < count; cursor++) {
    const i = indices ? indices[cursor] : cursor;
    const f = sortedFacts[i];
    const eligible = eligibleSlModesByOpp?.[f.opportunityKey] ?? STOP_LOSS_MODES_ORDER;
    let matchedAny = false;
    const shared = predicate.context?.minRoomR === undefined
      ? match(f, { sessionHoursById }) : undefined;
    if (shared?.status === 'miss') continue;
    for (const mode of eligible) {
      if (base && base.matchMasks[mode][i] !== '1') continue;
      const res = shared ?? match(f, { slMode: mode, sessionHoursById });
      if (res.status === 'match') {
        flags[cursor] |= modeBits[mode];
        matchedAny = true;
      } else if (res.status === 'unknown') flags[cursor] |= modeBits[mode] << 4;
    }

    if (matchedAny) {
      uniqueOpps += 1;
      if (f.entryTimeMs < midMs) h1Opps += 1;
      else h2Opps += 1;
      weeks.add(weekStartMsUtc(f.entryTimeMs));

      const evSet = eventsByKey.get(f.eventKey);
      if (evSet) {
        for (const fam of f.families) evSet.add(fam);
      } else {
        eventsByKey.set(f.eventKey, new Set(f.families));
      }
    }
  }

  // Assign each independent event to exactly ONE family in fixed priority order
  const familyEventCounts = new Map<NodeFamily, number>();
  for (const roleSet of eventsByKey.values()) {
    const fam = assignEventFamily(Array.from(roleSet));
    if (!fam) continue;
    familyEventCounts.set(fam, (familyEventCounts.get(fam) ?? 0) + 1);
  }
  let supportingFamilies = 0;
  for (const cnt of familyEventCounts.values()) {
    if (cnt >= minFamilyEvents) supportingFamilies += 1;
  }

  return {
    key: canonicalKey(rule),
    rule,
    scope,
    group,
    uniqueOpps,
    h1Opps,
    h2Opps,
    activeWeeks: weeks.size,
    supportingFamilies,
    get matchMasks() { return expand(false); },
    get unknownMasks() { return expand(true); },
  };
}

/**
 * Strictly return-blind search universe builder per spec §2.1 & PL-15A.
 * Enforces 4 independent quotas (16 each, max 4 exact names in group 1),
 * up to 64 bases -> 1 base + 4 singles + 3 pairs = max 512 rules -> max 18,432 (rule, model) pairs.
 * Calls equivalence deduplication AFTER quotas close without backfilling.
 */
export function buildSearchUniverse(params: {
  facts: readonly PatternFacts[];
  windowStartMs: number;
  effectiveEndMs: number;
  profile: ResearchProfile;
  eligibleSlModesByOpp?: Readonly<Record<string, readonly StopLossMode[]>>;
  maxOps?: number;
  onProgress?: (fraction: number) => void;
}): SearchUniverseResult {
  const { facts, windowStartMs, effectiveEndMs, profile, eligibleSlModesByOpp } = params;
  const maxOps = params.maxOps ?? 200_000;
  let ops = 0;
  const midMs = windowStartMs + Math.floor((effectiveEndMs - windowStartMs) / 2);
  const sessionHoursById = getAllowedSessionHoursUtc();

  // Sort deterministically by opportunityKey so reversed input always yields identical masks & order
  const sortedFacts = [...facts].sort((a, b) => codePointCmp(a.opportunityKey, b.opportunityKey));

  const roleMap = new Map<string, PatternRuleV1>();
  const seqMap = new Map<string, PatternRuleV1>();
  const nestMap = new Map<string, PatternRuleV1>();

  for (const f of sortedFacts) {
    ops += 1;
    if (ops > maxOps) {
      return {
        incomplete: true,
        incompleteReason: 'ops_cap_exceeded',
        quotaGroups: { roles: [], sequences: [], nesting: [], pairs: [] },
        bases: [],
        rules: [],
        excluded: [],
        maxRuleModelPairs: 0,
      };
    }
    for (const r of enumerateRoles(f)) roleMap.set(canonicalKey(r), r);
    for (const r of enumerateSequences(f, { maxDepth: 4 })) seqMap.set(canonicalKey(r), r);
    for (const r of enumerateNesting(f)) nestMap.set(canonicalKey(r), r);
  }

  const excluded: SearchExcludedEntry[] = [];
  const checkSupport = (st: SearchCandidateStats): boolean => {
    if (
      st.uniqueOpps < profile.thresholds.minTrainTrades ||
      st.h1Opps < profile.thresholds.minTrainHalfTrades ||
      st.h2Opps < profile.thresholds.minTrainHalfTrades ||
      st.activeWeeks < profile.thresholds.minTrainWeeks
    ) {
      excluded.push({ key: st.key, rule: st.rule, reason: 'insufficient_support' });
      return false;
    }
    if (st.scope === 'shared' && st.supportingFamilies < profile.thresholds.minSharedFamilies) {
      excluded.push({ key: st.key, rule: st.rule, reason: 'insufficient_families' });
      return false;
    }
    return true;
  };

  const evaluateMap = (
    map: Map<string, PatternRuleV1>,
    group: SearchCandidateStats['group']
  ): SearchCandidateStats[] | null => {
    const out: SearchCandidateStats[] = [];
    for (const key of Array.from(map.keys()).sort(codePointCmp)) {
      ops += 1;
      if (ops > maxOps) return null;
      const st = evaluateRuleSupport({
        rule: map.get(key)!,
        group,
        sortedFacts,
        midMs,
        eligibleSlModesByOpp,
        sessionHoursById,
        minFamilyEvents: profile.thresholds.minFamilyEvents,
      });
      if (checkSupport(st)) out.push({ ...st }); // Materialize base masks once for repeated reads.
    }
    out.sort(compareCandidatePriority);
    return out;
  };

  params.onProgress?.(0.1);
  const roleCands = evaluateMap(roleMap, 'roles');
  const seqCands = evaluateMap(seqMap, 'sequences');
  const nestCands = evaluateMap(nestMap, 'nesting');

  if (!roleCands || !seqCands || !nestCands) {
    return {
      incomplete: true,
      incompleteReason: 'ops_cap_exceeded',
      quotaGroups: { roles: [], sequences: [], nesting: [], pairs: [] },
      bases: [],
      rules: [],
      excluded,
      maxRuleModelPairs: 0,
    };
  }

  // Group 1 quota: max 16 total, max 4 exact nodeTypeKey rules
  const selectedRoles: SearchCandidateStats[] = [];
  let exactCount = 0;
  for (const cand of roleCands) {
    const isExact = Boolean(cand.rule.exactNodeTypeKey);
    if (selectedRoles.length >= profile.quotaPerGroup || (isExact && exactCount >= profile.maxExact)) {
      excluded.push({ key: cand.key, rule: cand.rule, reason: 'outside_quota' });
      continue;
    }
    selectedRoles.push(cand);
    if (isExact) exactCount += 1;
  }

  const pickSimpleQuota = (cands: SearchCandidateStats[]): SearchCandidateStats[] => {
    const chosen = cands.slice(0, profile.quotaPerGroup);
    for (let i = profile.quotaPerGroup; i < cands.length; i += 1) {
      excluded.push({ key: cands[i].key, rule: cands[i].rule, reason: 'outside_quota' });
    }
    return chosen;
  };

  const selectedSeqs = pickSimpleQuota(seqCands);
  const selectedNest = pickSimpleQuota(nestCands);

  // Group 4: compatible pairs across distinct groups (1-2, 1-3, 2-3)
  const pairMap = new Map<string, PatternRuleV1>();
  const addPairs = (aList: SearchCandidateStats[], bList: SearchCandidateStats[]) => {
    for (const a of aList) {
      for (const b of bList) {
        const comb = combineBaseRules(a.rule, b.rule);
        if (!comb) continue;
        const k = canonicalKey(comb);
        if (!roleMap.has(k) && !seqMap.has(k) && !nestMap.has(k)) {
          pairMap.set(k, comb);
        }
      }
    }
  };
  addPairs(selectedRoles, selectedSeqs);
  addPairs(selectedRoles, selectedNest);
  addPairs(selectedSeqs, selectedNest);

  params.onProgress?.(0.25);
  const pairCands = evaluateMap(pairMap, 'pairs');
  if (!pairCands) {
    return {
      incomplete: true,
      incompleteReason: 'ops_cap_exceeded',
      quotaGroups: { roles: selectedRoles, sequences: selectedSeqs, nesting: selectedNest, pairs: [] },
      bases: [...selectedRoles, ...selectedSeqs, ...selectedNest],
      rules: [],
      excluded,
      maxRuleModelPairs: 0,
    };
  }
  const selectedPairs = pickSimpleQuota(pairCands);

  const bases = [...selectedRoles, ...selectedSeqs, ...selectedNest, ...selectedPairs];

  // Expand each selected base: 1 base + up to 4 singles + up to 3 pairs (independent of top-4 singles!)
  const allowedTfTags = profile.allowedTimeframes.map((tf) => {
    if (tf === '1m') return 'M1';
    if (tf === '5m') return 'M5';
    if (tf === '15m') return 'M15';
    if (tf === '1h') return 'H1';
    if (tf === '4h') return 'H4';
    if (tf === '1D') return 'D1';
    if (tf === '1W') return 'W1';
    return tf;
  });

  const preDedupEntries: IndexedRuleEntry[] = [];
  for (const [baseIndex, base] of bases.entries()) {
    params.onProgress?.(0.4 + 0.6 * baseIndex / bases.length);
    const indices: number[] = [];
    for (let i=0; i<sortedFacts.length; i++) {
      if (STOP_LOSS_MODES_ORDER.some(mode => base.matchMasks[mode][i] === '1')) indices.push(i);
    }
    const expanded = expandRuleWithContexts(base.rule, {
      contextLimit: profile.contextLimit,
      allowedTimeframes: allowedTfTags,
      allowedDirections: profile.allowedDirections,
      allowedSessionIds: profile.allowedSessionIds,
    });

    const baseCtx: SearchCandidateStats[] = [];
    const singleCtx: SearchCandidateStats[] = [];
    const pairCtx: SearchCandidateStats[] = [];

    for (const r of expanded) {
      ops += 1;
      if (ops > maxOps) {
        return {
          incomplete: true,
          incompleteReason: 'ops_cap_exceeded',
          quotaGroups: {
            roles: selectedRoles,
            sequences: selectedSeqs,
            nesting: selectedNest,
            pairs: selectedPairs,
          },
          bases,
          rules: [],
          excluded,
          maxRuleModelPairs: 0,
        };
      }
      const ctxCount = Object.keys(r.context ?? {}).length;
      if (ctxCount === 0) {
        baseCtx.push(base);
        continue;
      }
      const st = evaluateRuleSupport({
        rule: r,
        group: base.group, base, indices,
        sortedFacts,
        midMs,
        eligibleSlModesByOpp,
        sessionHoursById,
        minFamilyEvents: profile.thresholds.minFamilyEvents,
      });
      if (!checkSupport(st)) continue;
      if (ctxCount === 1) singleCtx.push(st);
      else pairCtx.push(st);
    }

    singleCtx.sort(compareCandidatePriority);
    pairCtx.sort(compareCandidatePriority);

    const chosenForBase = [
      ...baseCtx.slice(0, 1),
      ...singleCtx.slice(0, profile.singles),
      ...pairCtx.slice(0, profile.pairs),
    ];
    for (const s of singleCtx.slice(profile.singles)) {
      excluded.push({ key: s.key, rule: s.rule, reason: 'outside_quota' });
    }
    for (const p of pairCtx.slice(profile.pairs)) {
      excluded.push({ key: p.key, rule: p.rule, reason: 'outside_quota' });
    }

    for (const c of chosenForBase) {
      preDedupEntries.push({
        rule: c.rule,
        scope: c.scope,
        matchMasks: c.matchMasks,
        unknownMasks: c.unknownMasks,
      });
    }
  }

  // Deduplicate strictly AFTER all quotas are finalized (no backfilling!)
  const deduped = deduplicateEquivalentRules(preDedupEntries);
  for (const rem of deduped.removed) {
    excluded.push({
      key: rem.key,
      rule: rem.rule,
      reason: 'equivalent',
      representativeKey: rem.representativeKey,
    });
  }

  return {
    incomplete: false,
    incompleteReason: null,
    quotaGroups: {
      roles: selectedRoles,
      sequences: selectedSeqs,
      nesting: selectedNest,
      pairs: selectedPairs,
    },
    bases,
    rules: deduped.kept,
    excluded,
    maxRuleModelPairs: deduped.kept.length * profile.allowedModelPairs.length,
  };
}
