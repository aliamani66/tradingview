import { describe, expect, it } from 'vitest';
import { canonicalKey, type PatternRuleV1 } from '../engine/patternRule';

const idxModules = import.meta.glob('../dashboard/patternLab/patternIndex.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

describe('PL-15: deterministic member index and post-quota equivalence deduplication', () => {
  it('merges rules ONLY inside the same scope when match AND unknown masks match across all SL modes, never by equal count alone', () => {
    const mod = idxModules['../dashboard/patternLab/patternIndex.ts'];
    expect(mod?.deduplicateEquivalentRules).toBeTypeOf('function');

    const rSimple: PatternRuleV1 = { version: 1, nodeRoles: ['Origin'] };
    const rComplex: PatternRuleV1 = { version: 1, nodeRoles: ['Origin'], refTfs: ['H4'] };
    const rDiffMembers: PatternRuleV1 = { version: 1, nodeRoles: ['Swap'] };
    const rDiffScope: PatternRuleV1 = { version: 1, ancestors: [{ offset: 1, roles: ['Origin'] }] };
    const rDiffUnknown: PatternRuleV1 = { version: 1, nodeRoles: ['Origin'], context: { trend: 'aligned_only' } };

    const sameMatch = {
      fixed_pips: '1100',
      atr_buffer: '1100',
      pure_atr: '1100',
      box_percent: '1100',
    };
    const sameUnk = {
      fixed_pips: '0000',
      atr_buffer: '0000',
      pure_atr: '0000',
      box_percent: '0000',
    };

    const entries = [
      { rule: rComplex, scope: 'local' as const, matchMasks: sameMatch, unknownMasks: sameUnk },
      { rule: rSimple, scope: 'local' as const, matchMasks: sameMatch, unknownMasks: sameUnk },
      // Equal count (2) but different members -> MUST NOT merge!
      {
        rule: rDiffMembers,
        scope: 'local' as const,
        matchMasks: { fixed_pips: '0011', atr_buffer: '0011', pure_atr: '0011', box_percent: '0011' },
        unknownMasks: sameUnk,
      },
      // Identical masks but DIFFERENT scope ('shared' vs 'local') -> MUST NOT merge!
      { rule: rDiffScope, scope: 'shared' as const, matchMasks: sameMatch, unknownMasks: sameUnk },
      // Identical match mask but DIFFERENT unknown mask -> MUST NOT merge!
      {
        rule: rDiffUnknown,
        scope: 'local' as const,
        matchMasks: sameMatch,
        unknownMasks: { fixed_pips: '0010', atr_buffer: '0010', pure_atr: '0010', box_percent: '0010' },
      },
    ];

    const res = mod!.deduplicateEquivalentRules(entries);
    expect(res.kept).toHaveLength(4);
    const simpleKept = res.kept.find((e: any) => canonicalKey(e.rule) === canonicalKey(rSimple));
    expect(simpleKept).toBeDefined();
    expect(simpleKept.equivalentKeys).toEqual([canonicalKey(rComplex)]);
    expect(res.removed).toHaveLength(1);
    expect(res.removed[0].key).toBe(canonicalKey(rComplex));
    expect(res.removed[0].reason).toBe('equivalent');
  });
});
