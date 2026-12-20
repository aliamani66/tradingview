import { describe, expect, it } from 'vitest';
import type { PatternFacts } from '../engine/patternFeatures';
import { canonicalKey, matchesPattern } from '../engine/patternRule';

const nestModules = import.meta.glob('../dashboard/patternLab/nestingPatterns.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

function mkNestFacts(): PatternFacts {
  return {
    opportunityKey: 'XAUUSD|b|M5|B|1000',
    eventKey: 'XAUUSD|2025-01-10|b',
    rootNodeId: 'b',
    symbol: 'XAUUSD',
    boxId: 'b',
    tfTag: 'M5',
    isBuy: true,
    nodeTypeKey: 'M5 ▲ Flag',
    roles: ['Flag'],
    families: ['Flag'],
    refTfs: [],
    swapGeneration: 0,
    entryTimeMs: 1000,
    decisionTimeMs: 1000,
    entryHourUtc: 14,
    entryDayUtc: '2025-01-10',
    ancestors: [],
    nestedParents: [
      { boxId: 'np_h1', tfTag: 'H1', role: 'DP/RS', roles: ['DP', 'RS'], aligned: false },
      { boxId: 'np_h4', tfTag: 'H4', role: 'Origin', roles: ['Origin'], aligned: true },
      { boxId: 'np_same', tfTag: 'M5', role: 'Origin', roles: ['Origin'], aligned: true }, // same TF -> must be ignored!
    ],
    lineageComplete: true,
    hasEntryContext: false,
    trendAlignment: 'unknown',
    approachSpeed: 'unknown',
    launchedFromHtfTf: null,
    wallState: 'unknown',
    wallDistPrice: null,
    slRiskPrices: {},
  };
}

describe('PL-13: level-2 nested higher-TF parent patterns', () => {
  it('emits single and distinct-TF pair rules with opposite H1 + aligned H4, multi-role support, and ignores same-TF parents', () => {
    const mod = nestModules['../dashboard/patternLab/nestingPatterns.ts'];
    expect(mod?.enumerateNesting).toBeTypeOf('function');

    const f = mkNestFacts();
    const rules = mod!.enumerateNesting(f);
    const keys = rules.map((r: any) => canonicalKey(r));

    const pairKey = canonicalKey({
      version: 1,
      nestedParents: [
        { tfTag: 'H1', aligned: false },
        { tfTag: 'H4', aligned: true },
      ],
    });
    const sameTfKey = canonicalKey({
      version: 1,
      nestedParents: [{ tfTag: 'M5', aligned: true }],
    });
    expect(keys).toContain(pairKey);
    expect(keys).not.toContain(sameTfKey);
    expect(keys).toContain(
      canonicalKey({ version: 1, nestedParents: [{ tfTag: 'H1', roles: ['DP'], aligned: false }] })
    );
    expect(keys).toContain(
      canonicalKey({ version: 1, nestedParents: [{ tfTag: 'H1', roles: ['RS'], aligned: false }] })
    );

    // Must NOT invent a direct H4->H1 ancestry constraint
    for (const r of rules) {
      expect(r.ancestors).toBeUndefined();
      expect(matchesPattern(r, f).status).toBe('match');
    }

    // Flipping H1 alignment must NOT match H1-counter + H4-aligned
    const flipped = {
      ...f,
      nestedParents: f.nestedParents.map((p) => (p.tfTag === 'H1' ? { ...p, aligned: true } : p)),
    };
    const pairRule = rules.find((r: any) => canonicalKey(r) === pairKey)!;
    expect(matchesPattern(pairRule, flipped).status).toBe('miss');
  });
});
