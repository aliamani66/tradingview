import type { PatternFacts } from '../../engine/patternFeatures';
import { canonicalKey, type PatternRuleV1 } from '../../engine/patternRule';

/**
 * Level-1 enumeration: exact nodeTypeKey (comparison baseline), single own roles,
 * pairs of simultaneous own roles, role+refTf, and swap generation.
 * Never treats bracketed source text (e.g. `Swap1[Origin(H4)]`) as the node's own role.
 */
export function enumerateRoles(facts: PatternFacts): PatternRuleV1[] {
  const out: PatternRuleV1[] = [];
  const seen = new Set<string>();

  const push = (rule: PatternRuleV1) => {
    const key = canonicalKey(rule);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(rule);
  };

  if (facts.nodeTypeKey) {
    push({ version: 1, exactNodeTypeKey: facts.nodeTypeKey });
  }

  const roles = facts.roles;
  for (let i = 0; i < roles.length; i += 1) {
    const role = roles[i];
    push({ version: 1, nodeRoles: [role] });
    for (const refTf of facts.refTfs) {
      push({ version: 1, nodeRoles: [role], refTfs: [refTf] });
    }
    if (role === 'Swap' && facts.swapGeneration > 0) {
      push({ version: 1, nodeRoles: [role], exactSwapGen: facts.swapGeneration });
    }
    for (let j = i + 1; j < roles.length; j += 1) {
      push({ version: 1, nodeRoles: [role, roles[j]] });
    }
  }

  return out;
}
