import { describe, expect, it } from 'vitest';
import {
  detectNovelNodeTypeKeys,
  splitByExcludedFamily,
} from '../dashboard/patternLab/familySplit';
import type { PatternFacts } from '../engine/patternFeatures';

function makeFact(
  id: string,
  nodeTypeKey: string,
  roles: string[],
  families: PatternFacts['families'],
  ancestors: { nodeTypeKey: string; roles: string[] }[] = []
): PatternFacts {
  return {
    opportunityKey: `EURUSD|${id}|15m|B|1000`,
    eventKey: `EURUSD|${id}|15m|B|1000`,
    rootNodeId: null,
    symbol: 'EURUSD',
    boxId: id,
    tfTag: '15m',
    isBuy: true,
    nodeTypeKey,
    roles,
    families,
    refTfs: [],
    swapGeneration: 0,
    entryTimeMs: 1000,
    decisionTimeMs: 1000,
    entryHourUtc: 10,
    entryDayUtc: '2025-01-06',
    ancestors: ancestors.map((a, idx) => ({
      nodeId: `anc_${idx}`,
      parentNodeId: null,
      tfTag: '1h',
      nodeTypeKey: a.nodeTypeKey,
      roles: a.roles,
      refTfs: [],
      direction: 'bull',
      swapGeneration: 0,
      edgeFromChild: 'self',
      knownAtMs: 500,
    })),
    nestedParents: [],
    lineageComplete: true,
    hasEntryContext: true,
    trendAlignment: 'neutral',
    approachSpeed: 'normal',
    launchedFromHtfTf: null,
    wallState: 'absent_verified',
    wallDistPrice: null,
    slRiskPrices: {
      fixed_pips: 0.001,
      atr_buffer: 0.001,
      pure_atr: 0.001,
      box_percent: 0.001,
    },
  };
}

describe('patternLab family split (PL-22)', () => {
  it('excludes all RS, RS/Swap, Origin/RS entry nodes while keeping DP child whose ancestor is RS, and never maps unknown to Flag', () => {
    const facts = [
      makeFact('1', 'RS|15m|B', ['RS'], ['RS']),
      makeFact('2', 'RS/Swap|15m|B', ['RS', 'Swap'], ['RS', 'Swap']),
      makeFact('3', 'Origin/RS|15m|B', ['Origin', 'RS'], ['Origin', 'RS']),
      makeFact('4', 'DP|15m|B', ['DP'], ['DP'], [{ nodeTypeKey: 'RS|1h|B', roles: ['RS'] }]),
      makeFact('5', 'UnknownX|15m|B', [], []),
      makeFact('6', 'Flag|15m|B', [], ['Flag']),
    ];

    const split = splitByExcludedFamily({ facts, excludedFamily: 'RS' });
    expect(split.allowedFacts.map((f) => f.boxId)).toEqual(['4', '6']);
    expect(split.excludedFacts.map((f) => f.boxId)).toEqual(['1', '2', '3']);
    expect(split.unknownFacts.map((f) => f.boxId)).toEqual(['5']);
    expect(Array.from(split.allowedNodeTypeKeys)).toEqual(['DP|15m|B', 'Flag|15m|B']);

    // Novelty detection runs strictly post-freeze and detects unexpected overlap error
    const novel = detectNovelNodeTypeKeys({
      testFacts: [
        makeFact('7', 'BrandNew|15m|B', ['RS'], ['RS']),
        makeFact('8', 'DP|15m|B', ['DP'], ['DP']),
      ],
      knownNodeTypeKeys: split.allowedNodeTypeKeys,
      excludedFamily: 'RS',
    });
    expect(novel.novelNodeTypeKeys).toEqual(['BrandNew|15m|B']);
    expect(novel.knownNodeTypeKeysCount).toBe(2);

    // Unexpected key carrying excludedFamily already inside allowedNodeTypeKeys -> throws
    expect(() =>
      detectNovelNodeTypeKeys({
        testFacts: [makeFact('9', 'RS|15m|B', ['RS'], ['RS'])],
        knownNodeTypeKeys: new Set(['RS|15m|B']),
        excludedFamily: 'RS',
      })
    ).toThrow(/leak|overlap|separation/i);
  });
});
