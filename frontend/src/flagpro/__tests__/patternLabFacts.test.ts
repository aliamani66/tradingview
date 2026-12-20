import { describe, expect, it } from 'vitest';
import type { SimulatedTradeSetup } from '../types';

const factsModules = import.meta.glob('../engine/patternFeatures.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

const eligModules = import.meta.glob('../engine/patternEligibility.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

function makeSetup(overrides: Record<string, unknown> = {}): SimulatedTradeSetup {
  return {
    id: 'opp_1',
    boxId: 'box_1',
    symbol: 'XAUUSD',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    entryPrice: 2000,
    entryTimeMs: Date.UTC(2025, 0, 10, 14, 30, 0),
    confirmTimeMs: Date.UTC(2025, 0, 10, 14, 0, 0),
    nodeTypeKey: 'M5 ▲ Swap1[Origin(H4)]',
    conciseRole: 'Swap1[Origin(H4)]',
    slModes: {
      fixed_pips: {
        mode: 'fixed_pips',
        slPrice: 1995,
        riskPrice: 5,
        riskPips: 50,
        hitTP: 2,
        isClosed: true,
        exitTimeMs: Date.UTC(2025, 0, 10, 16, 0, 0),
        exitPrice: 2010,
        standardR: 2,
        scaleOutHitTP: 2,
        scaleOutAvgR: 1.5,
        outcomeLabel: 'Win_1:2',
        mfeR: 2.5,
        maeR: 0.2,
      },
      atr_buffer: {
        mode: 'atr_buffer',
        slPrice: 1998,
        riskPrice: 2,
        riskPips: 20,
        hitTP: 0,
        isClosed: true,
        exitTimeMs: Date.UTC(2025, 0, 10, 15, 0, 0),
        exitPrice: 1998,
        standardR: -1,
        scaleOutHitTP: 0,
        scaleOutAvgR: -1,
        outcomeLabel: 'Loss_SL',
        atrInsufficient: true,
      },
      pure_atr: {
        mode: 'pure_atr',
        slPrice: 1999,
        riskPrice: 1,
        riskPips: 10,
        hitTP: 1,
        isClosed: true,
        exitTimeMs: Date.UTC(2025, 0, 10, 15, 30, 0),
        exitPrice: 2001,
        standardR: 1,
        scaleOutHitTP: 1,
        scaleOutAvgR: 0.25,
        outcomeLabel: 'Win_1:1',
      },
      box_percent: {
        mode: 'box_percent',
        slPrice: 1990,
        riskPrice: 10,
        riskPips: 100,
        hitTP: 3,
        isClosed: true,
        exitTimeMs: Date.UTC(2025, 0, 10, 17, 0, 0),
        exitPrice: 2030,
        standardR: 3,
        scaleOutHitTP: 3,
        scaleOutAvgR: 2.0,
        outcomeLabel: 'Win_1:3',
      },
    },
    ...overrides,
  } as unknown as SimulatedTradeSetup;
}

describe('PL-09: decision-time PatternFacts, outcome separation, and eligibility', () => {
  it('produces identical frozen PatternFacts for two setups with completely different outcomes and strips all outcome keys', () => {
    const fMod = factsModules['../engine/patternFeatures.ts'];
    expect(fMod?.toPatternFacts).toBeTypeOf('function');

    const decisionTimeMs = Date.UTC(2025, 0, 10, 14, 30, 0);
    const sWin = makeSetup();
    const sLose = makeSetup({
      slModes: {
        fixed_pips: { ...sWin.slModes!.fixed_pips, hitTP: 0, standardR: -1, scaleOutAvgR: -1, mfeR: 0, maeR: 1 },
        atr_buffer: { ...sWin.slModes!.atr_buffer, hitTP: 6, standardR: 10, scaleOutAvgR: 3.4 },
        pure_atr: { ...sWin.slModes!.pure_atr, hitTP: 0, standardR: -1 },
        box_percent: { ...sWin.slModes!.box_percent, hitTP: 0, standardR: -1 },
      },
    });

    const fWin = fMod!.toPatternFacts(sWin, { decisionTimeMs, symbol: 'XAUUSD' });
    const fLose = fMod!.toPatternFacts(sLose, { decisionTimeMs, symbol: 'XAUUSD' });
    expect(fWin).toEqual(fLose);
    expect(Object.isFrozen(fWin)).toBe(true);

    for (const forbidden of ['hitTP', 'mfeR', 'maeR', 'standardR', 'scaleOutAvgR', 'exitTimeMs', 'isClosed']) {
      expect(forbidden in fWin).toBe(false);
    }
    // Missing entryContext -> wallState is 'unknown', NOT 'absent_verified'
    expect(fWin.wallState).toBe('unknown');
    expect(fWin.trendAlignment).toBe('unknown');
  });

  it('drops ancestors/evolution steps confirmed after decisionTimeMs and distinguishes absent wall from missing context', () => {
    const fMod = factsModules['../engine/patternFeatures.ts'];
    const decisionTimeMs = Date.UTC(2025, 0, 10, 14, 30, 0);
    const setup = makeSetup({
      entryContext: {
        h1Trend: 'up',
        m15Trend: 'up',
        trendAlignment: 'aligned',
        approachSpeed: 'normal',
        launchedFromHtfTf: 'H4',
        launchedFromHtfRole: 'Origin',
        opposingWallTf: null,
        opposingWallRole: null,
        wallDistPrice: null,
        roomPips: null,
        roomR: null,
        roomBucket: 'open',
        summaryFa: '',
      },
      passport: {
        boxTfTag: 'M5',
        primaryRole: 'Swap1[Origin(H4)]',
        shortChartTitle: '',
        descriptionFa: '',
        anchorIp: null,
        reactionCount: 0,
        reactions: [],
        evolutionChain: [],
        evolutionChainText: '',
        swapGeneration: 1,
        parentBoxId: 'p1',
        causalChainNodes: [],
        causalChainText: '',
        fractalParents: [],
        fractalChainText: '',
        mtfAlignment: 'standalone',
        lineage: {
          version: 1,
          decisionTimeMs,
          self: {
            nodeId: 'box_1',
            tfTag: 'M5',
            roles: ['Swap'],
            refTfs: ['H4'],
            direction: 'bull',
            swapGeneration: 1,
            edgeFromChild: 'self',
            knownAtMs: decisionTimeMs - 10_000,
            parentNodeId: 'p1',
          },
          ancestors: [
            {
              nodeId: 'p1',
              tfTag: 'M5',
              roles: ['Origin'],
              refTfs: ['H4'],
              direction: 'bear',
              swapGeneration: 0,
              edgeFromChild: 'swap_parent',
              knownAtMs: decisionTimeMs - 20_000,
              edgeKnownAtMs: decisionTimeMs - 10_000,
              parentNodeId: 'p_future',
            },
            {
              nodeId: 'p_future',
              tfTag: 'M15',
              roles: ['DP'],
              refTfs: ['D1'],
              direction: 'bull',
              swapGeneration: 0,
              edgeFromChild: 'rs_break',
              knownAtMs: decisionTimeMs + 60_000, // confirmed AFTER entry!
              edgeKnownAtMs: decisionTimeMs + 60_000,
              parentNodeId: null,
            },
          ],
          evolution: [],
          complete: true,
          cycleDetected: false,
          truncated: false,
        },
      },
    });

    const facts = fMod!.toPatternFacts(setup, { decisionTimeMs, symbol: 'XAUUSD' });
    expect(facts.wallState).toBe('absent_verified');
    expect(facts.trendAlignment).toBe('aligned');
    expect(facts.ancestors.map((a: any) => a.nodeId)).toEqual(['p1']);
  });

  it('computes eligible SL masks (ATR insufficient & minStopPips), opportunity/event keys, family priority, and Swap[Origin] isolation', () => {
    const eMod = eligModules['../engine/patternEligibility.ts'];
    expect(eMod?.resolveEligibleSlModesAtEntry).toBeTypeOf('function');
    expect(eMod?.extractNodeRoles).toBeTypeOf('function');
    expect(eMod?.assignEventFamily).toBeTypeOf('function');
    expect(eMod?.buildOpportunityKey).toBeTypeOf('function');
    expect(eMod?.buildEventKey).toBeTypeOf('function');

    // Swap1[Origin(H4)] without Origin role -> MUST be ['Swap'], NOT ['Origin', 'Swap']!
    expect(eMod!.extractNodeRoles(makeSetup())).toEqual(['Swap']);
    // Empty/unknown role -> NOT Flag!
    expect(eMod!.classifyNodeFamilies([])).toEqual([]);
    // Fixed priority order: LS, RS, DP, Mouth, Origin, Swap, Flag
    expect(eMod!.assignEventFamily(['Swap', 'Origin', 'DP'])).toBe('DP');

    const setup = makeSetup();
    const mask = eMod!.resolveEligibleSlModesAtEntry(setup, 25);
    // atr_buffer is atrInsufficient, pure_atr is 10 pips < 25 pips
    expect(mask.eligibleSlModes).toEqual(['fixed_pips', 'box_percent']);
    expect(mask.ineligibleReasons.atr_buffer).toBe('atr_insufficient');
    expect(mask.ineligibleReasons.pure_atr).toBe('below_min_stop');

    // Event key groups siblings sharing root on same UTC day; unknown root -> 'unknown'
    const ev1 = eMod!.buildEventKey({ symbol: 'XAUUSD', entryTimeMs: Date.UTC(2025, 0, 10, 8), rootNodeId: 'root_1' });
    const ev2 = eMod!.buildEventKey({ symbol: 'XAUUSD', entryTimeMs: Date.UTC(2025, 0, 10, 20), rootNodeId: 'root_1' });
    const evUnk = eMod!.buildEventKey({ symbol: 'XAUUSD', entryTimeMs: Date.UTC(2025, 0, 10, 8), rootNodeId: null });
    expect(ev1).toBe(ev2);
    expect(evUnk).toContain('unknown');

    // Opportunity key distinguishes distinct entries
    const opA = eMod!.buildOpportunityKey({ symbol: 'XAUUSD', boxId: 'b1', tfTag: 'M5', isBuy: true, entryTimeMs: 1000 });
    const opB = eMod!.buildOpportunityKey({ symbol: 'XAUUSD', boxId: 'b1', tfTag: 'M5', isBuy: false, entryTimeMs: 1000 });
    expect(opA).not.toBe(opB);
  });
});
