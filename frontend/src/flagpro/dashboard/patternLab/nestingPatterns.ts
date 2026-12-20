import type { PatternFacts } from '../../engine/patternFeatures';
import {
  canonicalKey,
  type NestedParentConstraint,
  type PatternRuleV1,
} from '../../engine/patternRule';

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

/**
 * Level-2 enumeration: strictly higher-TF nested parent patterns (single parent and pairs of
 * distinct higher-TF parents) with relative alignment and individual role tags.
 * Never fabricates direct H4->H1 ancestry links and ignores same/lower-TF boxes.
 */
export function enumerateNesting(facts: PatternFacts): PatternRuleV1[] {
  const selfRank = tfRank(facts.tfTag);
  const valid = facts.nestedParents.filter((p) => tfRank(p.tfTag) > selfRank);
  if (valid.length === 0) return [];

  const out: PatternRuleV1[] = [];
  const seen = new Set<string>();
  const push = (rule: PatternRuleV1) => {
    const key = canonicalKey(rule);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(rule);
  };

  for (let i = 0; i < valid.length; i += 1) {
    const p = valid[i];
    const baseC: NestedParentConstraint = { tfTag: p.tfTag, aligned: p.aligned };
    push({ version: 1, nestedParents: [baseC] });
    for (const r of p.roles) {
      push({ version: 1, nestedParents: [{ tfTag: p.tfTag, roles: [r], aligned: p.aligned }] });
    }

    for (let j = i + 1; j < valid.length; j += 1) {
      const q = valid[j];
      if (q.boxId === p.boxId || q.tfTag === p.tfTag) continue;
      push({
        version: 1,
        nestedParents: [
          { tfTag: p.tfTag, aligned: p.aligned },
          { tfTag: q.tfTag, aligned: q.aligned },
        ],
      });
    }
  }

  return out;
}
