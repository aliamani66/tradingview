import { describe, expect, it } from 'vitest';
import type { PatternFacts } from '../engine/patternFeatures';
import { canonicalKey } from '../engine/patternRule';

const roleModules = import.meta.glob('../dashboard/patternLab/rolePatterns.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

function mkFacts(id: string, nodeTypeKey: string, roles: string[], refTfs: string[], swapGeneration = 0): PatternFacts {
  return {
    opportunityKey: `XAUUSD|${id}|M5|B|1000`,
    eventKey: `XAUUSD|2025-01-10|${id}`,
    rootNodeId: id,
    symbol: 'XAUUSD',
    boxId: id,
    tfTag: 'M5',
    isBuy: true,
    nodeTypeKey,
    roles,
    families: roles as any,
    refTfs,
    swapGeneration,
    entryTimeMs: 1000,
    decisionTimeMs: 1000,
    entryHourUtc: 14,
    entryDayUtc: '2025-01-10',
    ancestors: [],
    nestedParents: [],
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

describe('PL-11: level-1 zone & shared role enumeration', () => {
  it('groups four distinct nodeTypeKeys sharing Origin(H4) together and excludes Swap[Origin] from Origin group', () => {
    const mod = roleModules['../dashboard/patternLab/rolePatterns.ts'];
    expect(mod?.enumerateRoles).toBeTypeOf('function');

    const groupOriginH4 = [
      mkFacts('1', 'M5 ▲ Origin(H4)', ['Origin'], ['H4']),
      mkFacts('2', 'M5 ▲ Origin(H4)/DP(H1)', ['DP', 'Origin'], ['H1', 'H4']),
      mkFacts('3', 'M5 ▲ Origin(H4)/RS', ['Origin', 'RS'], ['H4']),
      mkFacts('4', 'M5 ▲ Origin(H4)/Mouth(H1)', ['Mouth', 'Origin'], ['H1', 'H4']),
    ];
    const swapFromOrigin = mkFacts('5', 'M5 ▲ Swap1[Origin(H4)]', ['Swap'], ['H4'], 1);

    const originRefKey = canonicalKey({ version: 1, nodeRoles: ['Origin'], refTfs: ['H4'] });
    for (const f of groupOriginH4) {
      const rules = mod!.enumerateRoles(f);
      const keys = rules.map((r: any) => canonicalKey(r));
      expect(keys).toContain(originRefKey);
      expect(new Set(keys).size).toBe(keys.length); // no duplicate rules emitted per opportunity
    }

    const swapRules = mod!.enumerateRoles(swapFromOrigin).map((r: any) => canonicalKey(r));
    expect(swapRules).not.toContain(originRefKey);
    expect(swapRules).toContain(canonicalKey({ version: 1, nodeRoles: ['Swap'], exactSwapGen: 1 }));
    // Pair of simultaneous roles emitted for multi-role node
    const multiRules = mod!.enumerateRoles(groupOriginH4[1]).map((r: any) => canonicalKey(r));
    expect(multiRules).toContain(canonicalKey({ version: 1, nodeRoles: ['DP', 'Origin'] }));
  });
});
