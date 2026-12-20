import type { NodeFamily } from '../../engine/patternEligibility';
import type { PatternFacts } from '../../engine/patternFeatures';

export interface FamilySplitResult {
  readonly excludedFamily: NodeFamily;
  readonly allowedFacts: readonly PatternFacts[];
  readonly excludedFacts: readonly PatternFacts[];
  readonly unknownFacts: readonly PatternFacts[];
  readonly allowedNodeTypeKeys: ReadonlySet<string>;
  readonly excludedNodeTypeKeys: ReadonlySet<string>;
}

export interface NoveltyReport {
  readonly novelNodeTypeKeys: readonly string[];
  readonly knownNodeTypeKeysCount: number;
  readonly checkedCount: number;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Exclude every opportunity whose own ENTRY node carries `excludedFamily` OR has unknown family membership (PL-22).
 * Ancestor roles do NOT exclude a child node (e.g., DP child of RS parent remains allowed when excluding RS).
 * Unknown membership is NEVER coerced into simple `Flag`.
 */
export function splitByExcludedFamily(params: {
  facts: readonly PatternFacts[];
  excludedFamily: NodeFamily;
}): FamilySplitResult {
  const { facts, excludedFamily } = params;
  const allowedFacts: PatternFacts[] = [];
  const excludedFacts: PatternFacts[] = [];
  const unknownFacts: PatternFacts[] = [];
  const allowedNodeTypeKeys = new Set<string>();
  const excludedNodeTypeKeys = new Set<string>();

  for (const fact of facts) {
    if (fact.families.length === 0) {
      unknownFacts.push(fact);
      continue;
    }
    if (fact.families.includes(excludedFamily)) {
      excludedFacts.push(fact);
      if (fact.nodeTypeKey) excludedNodeTypeKeys.add(fact.nodeTypeKey);
      continue;
    }
    allowedFacts.push(fact);
    if (fact.nodeTypeKey) allowedNodeTypeKeys.add(fact.nodeTypeKey);
  }

  return {
    excludedFamily,
    allowedFacts,
    excludedFacts,
    unknownFacts,
    allowedNodeTypeKeys,
    excludedNodeTypeKeys,
  };
}

/**
 * Post-freeze novelty check comparing test-period nodeTypeKeys strictly against the frozen training key set.
 * Throws a separation error if any node carrying `excludedFamily` unexpectedly leaked into `knownNodeTypeKeys`.
 */
export function detectNovelNodeTypeKeys(params: {
  testFacts: readonly PatternFacts[];
  knownNodeTypeKeys: ReadonlySet<string>;
  excludedFamily?: NodeFamily;
}): NoveltyReport {
  const { testFacts, knownNodeTypeKeys, excludedFamily } = params;
  const novelSet = new Set<string>();

  for (const fact of testFacts) {
    if (!fact.nodeTypeKey) continue;
    if (
      excludedFamily &&
      fact.families.includes(excludedFamily) &&
      knownNodeTypeKeys.has(fact.nodeTypeKey)
    ) {
      throw new Error(
        `Family separation leak: nodeTypeKey "${fact.nodeTypeKey}" carries excluded family "${excludedFamily}" inside training keys`
      );
    }
    if (!knownNodeTypeKeys.has(fact.nodeTypeKey)) {
      novelSet.add(fact.nodeTypeKey);
    }
  }

  return {
    novelNodeTypeKeys: Array.from(novelSet).sort(codePointCompare),
    knownNodeTypeKeysCount: knownNodeTypeKeys.size,
    checkedCount: testFacts.length,
  };
}
