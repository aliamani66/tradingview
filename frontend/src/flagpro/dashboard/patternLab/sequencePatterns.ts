import type { PatternFacts } from '../../engine/patternFeatures';
import {
  canonicalKey,
  type LineageStepConstraint,
  type PatternRuleV1,
} from '../../engine/patternRule';

export interface SequenceEnumOptions {
  /** Maximum ancestor offset distance to enumerate (default 4 -> up to 5-node path including self). */
  maxDepth?: number;
}

/**
 * Level-2 enumeration: causal ancestor paths (direct parent, 2..maxDepth+1 node contiguous chains,
 * single-intermediary offset=2..maxDepth, and role+refTf direct parent).
 * Preserves exact ancestry order (never reversed) and does NOT inspect returns.
 */
export function enumerateSequences(
  facts: PatternFacts,
  options: SequenceEnumOptions = {}
): PatternRuleV1[] {
  const maxDepth = Math.max(1, options.maxDepth ?? 4);
  const ancs = facts.ancestors.slice(0, maxDepth);
  if (ancs.length === 0) return [];

  const out: PatternRuleV1[] = [];
  const seen = new Set<string>();
  const push = (rule: PatternRuleV1) => {
    const key = canonicalKey(rule);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(rule);
  };

  // Single-ancestor patterns at each exact offset (direct=1, intermediary=2, ...)
  for (let i = 0; i < ancs.length; i += 1) {
    const a = ancs[i];
    const offset = i + 1;
    for (const role of a.roles) {
      push({ version: 1, ancestors: [{ offset, roles: [role] }] });
      for (const refTf of a.refTfs) {
        push({ version: 1, ancestors: [{ offset, roles: [role], refTfs: [refTf] }] });
      }
    }
    if (offset === 1 && a.roles.length > 0 && facts.swapGeneration > 0) {
      for (const role of a.roles) {
        push({
          version: 1,
          exactSwapGen: facts.swapGeneration,
          ancestors: [{ offset: 1, roles: [role] }],
        });
        for (const refTf of a.refTfs) {
          push({
            version: 1,
            exactSwapGen: facts.swapGeneration,
            ancestors: [{ offset: 1, roles: [role], refTfs: [refTf] }],
          });
        }
      }
    }
  }

  // Contiguous prefix chains starting at offset=1 (lengths 2..ancs.length -> 3..5 nodes total including self)
  const buildChain = (idx: number, acc: LineageStepConstraint[]) => {
    if (idx >= ancs.length || acc.length >= maxDepth) return;
    const step = ancs[idx];
    const offset = idx + 1;
    for (const role of step.roles) {
      const next = [...acc, { offset, roles: [role] }];
      if (next.length >= 2) {
        push({ version: 1, ancestors: next });
      }
      buildChain(idx + 1, next);
    }
  };
  buildChain(0, []);

  return out;
}
