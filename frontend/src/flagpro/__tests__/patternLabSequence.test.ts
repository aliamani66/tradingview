import { describe, expect, it } from 'vitest';
import type { PatternFacts } from '../engine/patternFeatures';
import { canonicalKey, matchesPattern } from '../engine/patternRule';

const seqModules = import.meta.glob('../dashboard/patternLab/sequencePatterns.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

function mkSeqFacts(): PatternFacts {
  return {
    opportunityKey: 'XAUUSD|c|M5|B|1000',
    eventKey: 'XAUUSD|2025-01-10|a0',
    rootNodeId: 'a0',
    symbol: 'XAUUSD',
    boxId: 'c',
    tfTag: 'M5',
    isBuy: true,
    nodeTypeKey: 'M5 ▲ Swap2[Swap1]',
    roles: ['Swap'],
    families: ['Swap'],
    refTfs: [],
    swapGeneration: 2,
    entryTimeMs: 1000,
    decisionTimeMs: 1000,
    entryHourUtc: 14,
    entryDayUtc: '2025-01-10',
    ancestors: [
      { nodeId: 'p1', tfTag: 'M5', roles: ['Swap'], refTfs: [], direction: 'bear', swapGeneration: 1, edgeFromChild: 'swap_parent', knownAtMs: 900, parentNodeId: 'p2' },
      { nodeId: 'p2', tfTag: 'M5', roles: ['DP'], refTfs: ['H1'], direction: 'bull', swapGeneration: 0, edgeFromChild: 'swap_parent', knownAtMs: 800, parentNodeId: 'p3' },
      { nodeId: 'p3', tfTag: 'M15', roles: ['RS'], refTfs: [], direction: 'bull', swapGeneration: 0, edgeFromChild: 'rs_break', knownAtMs: 700, parentNodeId: 'p4' },
      { nodeId: 'p4', tfTag: 'H1', roles: ['Origin'], refTfs: ['H4'], direction: 'bull', swapGeneration: 0, edgeFromChild: 'rs_break', knownAtMs: 600, parentNodeId: null },
    ],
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

describe('PL-12: level-2 causal sub-chain sequence enumeration', () => {
  it('extracts direct, 2-to-4-node, 5-node (extended), and intermediary offset rules without reversing order or mutating losses', () => {
    const mod = seqModules['../dashboard/patternLab/sequencePatterns.ts'];
    expect(mod?.enumerateSequences).toBeTypeOf('function');

    const f = mkSeqFacts();
    const rules = mod!.enumerateSequences(f, { maxDepth: 4 });
    const keys = rules.map((r: any) => canonicalKey(r));

    const directParent = canonicalKey({ version: 1, ancestors: [{ offset: 1, roles: ['Swap'] }] });
    const gapTwoParent = canonicalKey({ version: 1, ancestors: [{ offset: 2, roles: ['DP'] }] });
    const fullFiveNode = canonicalKey({
      version: 1,
      ancestors: [
        { offset: 1, roles: ['Swap'] },
        { offset: 2, roles: ['DP'] },
        { offset: 3, roles: ['RS'] },
        { offset: 4, roles: ['Origin'] },
      ],
    });
    const reversedChain = canonicalKey({
      version: 1,
      ancestors: [
        { offset: 1, roles: ['DP'] },
        { offset: 2, roles: ['Swap'] },
      ],
    });

    expect(keys).toContain(directParent);
    expect(keys).toContain(gapTwoParent);
    expect(keys).toContain(fullFiveNode);
    expect(keys).not.toContain(reversedChain);

    for (const r of rules) {
      expect(matchesPattern(r, f).status).toBe('match');
    }
  });
});
