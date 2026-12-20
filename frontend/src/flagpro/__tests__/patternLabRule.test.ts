import { describe, expect, it } from 'vitest';
import type { PatternFacts } from '../engine/patternFeatures';

const ruleModules = import.meta.glob('../engine/patternRule.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

function makeFacts(overrides: Partial<PatternFacts> = {}): PatternFacts {
  return {
    opportunityKey: 'XAUUSD|b1|M5|B|1000',
    eventKey: 'XAUUSD|2025-01-10|root1',
    rootNodeId: 'root1',
    symbol: 'XAUUSD',
    boxId: 'b1',
    tfTag: 'M5',
    isBuy: true,
    nodeTypeKey: 'M5 ▲ Swap2[Swap1]',
    roles: ['Swap'],
    families: ['Swap'],
    refTfs: [],
    swapGeneration: 2,
    entryTimeMs: Date.UTC(2025, 0, 10, 14, 0, 0),
    decisionTimeMs: Date.UTC(2025, 0, 10, 14, 0, 0),
    entryHourUtc: 14,
    entryDayUtc: '2025-01-10',
    ancestors: [
      {
        nodeId: 'p1',
        tfTag: 'M5',
        roles: ['Origin', 'DP'],
        refTfs: ['H4'],
        direction: 'bear',
        swapGeneration: 0,
        edgeFromChild: 'swap_parent',
        knownAtMs: 900,
        parentNodeId: null,
      },
    ],
    nestedParents: [
      { boxId: 'np_h4', tfTag: 'H4', role: 'Origin', roles: ['Origin'], aligned: true },
    ],
    lineageComplete: true,
    hasEntryContext: true,
    trendAlignment: 'aligned',
    approachSpeed: 'normal',
    launchedFromHtfTf: 'H1',
    wallState: 'present',
    wallDistPrice: 20,
    slRiskPrices: { atr_buffer: 10, fixed_pips: 15 },
    ...overrides,
  };
}

describe('PL-10: PatternRuleV1 canonical keys, scope, simplicity, and tri-state matcher', () => {
  it('produces identical canonicalKey when simultaneous conditions reorder, and distinct keys when ancestry order or intermediary differs', () => {
    const mod = ruleModules['../engine/patternRule.ts'];
    expect(mod?.canonicalKey).toBeTypeOf('function');
    expect(mod?.executionKey).toBeTypeOf('function');

    const rA = {
      version: 1,
      ancestors: [{ offset: 1, roles: ['DP', 'Origin'], refTfs: ['H4'] }],
      context: { trend: 'aligned_only', minRoomR: 2 },
    };
    const rB = {
      version: 1,
      context: { minRoomR: 2, trend: 'aligned_only' },
      ancestors: [{ refTfs: ['H4'], roles: ['Origin', 'DP'], offset: 1 }],
    };
    expect(mod!.canonicalKey(rA)).toBe(mod!.canonicalKey(rB));
    expect(mod!.executionKey(rA, 'atr_buffer', 'scale_50_tp1_50_tp2')).toBe(
      `${mod!.canonicalKey(rA)}@@atr_buffer::scale_50_tp1_50_tp2`
    );

    // Direct (offset=1) vs with 1 intermediary (offset=2) vs reversed order -> distinct keys!
    const rInter = { version: 1, ancestors: [{ offset: 2, roles: ['Origin'], refTfs: ['H4'] }] };
    const rChain1 = {
      version: 1,
      ancestors: [
        { offset: 1, roles: ['Swap'] },
        { offset: 2, roles: ['Origin'] },
      ],
    };
    const rChainRev = {
      version: 1,
      ancestors: [
        { offset: 1, roles: ['Origin'] },
        { offset: 2, roles: ['Swap'] },
      ],
    };
    expect(mod!.canonicalKey(rA)).not.toBe(mod!.canonicalKey(rInter));
    expect(mod!.canonicalKey(rChain1)).not.toBe(mod!.canonicalKey(rChainRev));

    // Reject unknown version
    expect(() => mod!.canonicalKey({ version: 99 })).toThrow();
  });

  it('matches spec §2 Origin(ref=H4)->Swap(gen=2) directly without matching grandparent or nested H4 parent', () => {
    const mod = ruleModules['../engine/patternRule.ts'];
    const rule = {
      version: 1,
      exactSwapGen: 2,
      ancestors: [{ offset: 1, roles: ['Origin'], refTfs: ['H4'] }],
    };
    // Direct parent Origin(H4) -> match!
    expect(mod!.matchesPattern(rule, makeFacts()).status).toBe('match');

    // Only nested H4 parent Origin (direct ancestor missing) -> miss/unknown!
    const nestedOnly = makeFacts({ ancestors: [] });
    expect(mod!.matchesPattern(rule, nestedOnly).status).not.toBe('match');

    // Grandparent Origin(H4), direct parent is Flag -> miss!
    const grandOnly = makeFacts({
      ancestors: [
        { nodeId: 'mid', tfTag: 'M5', roles: ['Flag'], refTfs: [], direction: 'bear', swapGeneration: 0, edgeFromChild: 'swap_parent', knownAtMs: 800, parentNodeId: 'gp' },
        { nodeId: 'gp', tfTag: 'M5', roles: ['Origin'], refTfs: ['H4'], direction: 'bull', swapGeneration: 0, edgeFromChild: 'swap_parent', knownAtMs: 700, parentNodeId: null },
      ],
    });
    expect(mod!.matchesPattern(rule, grandOnly).status).toBe('miss');
  });

  it('enforces exact unrounded roomR per SL mode, neutral in no_counter, unknown handling, and local vs shared scope', () => {
    const mod = ruleModules['../engine/patternRule.ts'];

    // Exact room comparison: wallDistPrice=19.99, riskPrice=10 -> 1.999R fails 2R!
    const roomRule = { version: 1, context: { minRoomR: 2 } };
    expect(
      mod!.matchesPattern(roomRule, makeFacts({ wallDistPrice: 19.99 }), { slMode: 'atr_buffer' }).status
    ).toBe('miss');
    expect(
      mod!.matchesPattern(roomRule, makeFacts({ wallDistPrice: 20 }), { slMode: 'atr_buffer' }).status
    ).toBe('match');
    expect(
      mod!.matchesPattern(roomRule, makeFacts({ wallState: 'unknown', wallDistPrice: null }), { slMode: 'atr_buffer' }).status
    ).toBe('unknown');
    expect(
      mod!.matchesPattern(roomRule, makeFacts({ wallState: 'absent_verified', wallDistPrice: null }), { slMode: 'atr_buffer' }).status
    ).toBe('match');

    // no_counter accepts neutral, rejects counter and unknown
    const trendRule = { version: 1, context: { trend: 'no_counter' } };
    expect(mod!.matchesPattern(trendRule, makeFacts({ trendAlignment: 'neutral' })).status).toBe('match');
    expect(mod!.matchesPattern(trendRule, makeFacts({ trendAlignment: 'counter' })).status).toBe('miss');
    expect(mod!.matchesPattern(trendRule, makeFacts({ trendAlignment: 'unknown' })).status).toBe('unknown');

    // Scope: exactNodeTypeKey or entry nodeRoles -> 'local'; otherwise 'shared'
    expect(mod!.resolveRuleScope({ version: 1, exactNodeTypeKey: 'M5 ▲ Flag' })).toBe('local');
    expect(mod!.resolveRuleScope({ version: 1, nodeRoles: ['Origin'], context: { trend: 'aligned_only' } })).toBe('local');
    expect(mod!.resolveRuleScope({ version: 1, ancestors: [{ offset: 1, roles: ['Origin'], refTfs: ['H4'] }] })).toBe('shared');
  });
});
