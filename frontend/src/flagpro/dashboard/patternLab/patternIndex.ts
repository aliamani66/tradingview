import {
  canonicalKey,
  compareRuleSimplicity,
  type PatternRuleScope,
  type PatternRuleV1,
} from '../../engine/patternRule';
import { STOP_LOSS_MODES_ORDER, type StopLossMode } from '../../types';

export interface IndexedRuleEntry {
  rule: PatternRuleV1;
  scope: PatternRuleScope;
  matchMasks: Readonly<Record<StopLossMode, string>>;
  unknownMasks: Readonly<Record<StopLossMode, string>>;
}

export interface DeduplicatedRuleEntry extends IndexedRuleEntry {
  key: string;
  equivalentKeys: string[];
}

export interface DedupRemovedEntry {
  key: string;
  rule: PatternRuleV1;
  reason: 'equivalent';
  representativeKey: string;
}

export interface DedupResult {
  kept: DeduplicatedRuleEntry[];
  removed: DedupRemovedEntry[];
}

function codePointCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function maskSignature(entry: IndexedRuleEntry): string {
  const parts: string[] = [entry.scope];
  for (const mode of STOP_LOSS_MODES_ORDER) {
    parts.push(`${mode}:M=${entry.matchMasks[mode] ?? ''}:U=${entry.unknownMasks[mode] ?? ''}`);
  }
  return parts.join('|');
}

/**
 * Deterministic member-index signature deduplication (called AFTER PL-15A quotas close).
 * Merges two rules ONLY inside the same scope (`local` vs `shared`) when match AND unknown masks
 * are bit-for-bit identical across all 4 SL modes. Never merges by equal count alone, and keeps
 * the simplest representative per `compareRuleSimplicity`.
 */
export function deduplicateEquivalentRules(entries: readonly IndexedRuleEntry[]): DedupResult {
  const groups = new Map<string, IndexedRuleEntry[]>();
  for (const entry of entries) {
    const sig = maskSignature(entry);
    const list = groups.get(sig);
    if (list) list.push(entry);
    else groups.set(sig, [entry]);
  }

  const kept: DeduplicatedRuleEntry[] = [];
  const removed: DedupRemovedEntry[] = [];

  const sortedSigs = Array.from(groups.keys()).sort(codePointCmp);
  for (const sig of sortedSigs) {
    const group = [...groups.get(sig)!].sort((a, b) => compareRuleSimplicity(a.rule, b.rule));
    const rep = group[0];
    const repKey = canonicalKey(rep.rule);
    const equivKeys: string[] = [];

    for (let i = 1; i < group.length; i += 1) {
      const dup = group[i];
      const dupKey = canonicalKey(dup.rule);
      if (dupKey === repKey) continue;
      equivKeys.push(dupKey);
      removed.push({
        key: dupKey,
        rule: dup.rule,
        reason: 'equivalent',
        representativeKey: repKey,
      });
    }

    kept.push({
      ...rep,
      key: repKey,
      equivalentKeys: equivKeys.sort(codePointCmp),
    });
  }

  kept.sort((a, b) => codePointCmp(a.key, b.key));
  removed.sort((a, b) => codePointCmp(a.key, b.key));
  return { kept, removed };
}

/**
 * Build deterministic sorted index mapping each canonical key to sorted unique opportunity indices.
 * Order is strictly canonical so CPU speed or insertion order never changes output.
 */
export function buildSortedMemberIndex(
  membersByKey: ReadonlyMap<string, Iterable<number>>
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const keys = Array.from(membersByKey.keys()).sort(codePointCmp);
  for (const k of keys) {
    const unique = Array.from(new Set(membersByKey.get(k)!)).sort((a, b) => a - b);
    out.set(k, unique);
  }
  return out;
}
