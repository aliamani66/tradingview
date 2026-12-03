import { describe, expect, it } from 'vitest';
import {
  buildAnalyzerDatasetSig,
  buildRuleFromProfile,
  buildSelectionBasketSummary,
  deriveUnionFromRules,
  isAnalyzerStateDefaultUnfiltered,
  mergeProfilesIntoSelection,
  mergeRuleIntoBasket,
  moveBasketRule,
  profileSelectionKey,
  pruneRulesOnZoneRemoval,
  reconcileSelectedStrategy,
  SelectedStrategyRef,
} from '../dashboard/BacktestAnalyzerView';
import type { OptimizerProfile, StrategyCategories } from '../dashboard/backtestAnalyzer';
import type { SimulatedTradeSetup } from '../types';

function mockSetup(id: string, entryTimeMs: number, isClosed: boolean): SimulatedTradeSetup {
  return {
    id,
    entryTimeMs,
    isClosed,
  } as SimulatedTradeSetup;
}

function mockProfile(
  rank: number,
  overrides: Partial<OptimizerProfile> = {}
): OptimizerProfile {
  return {
    rank,
    slMode: 'atr_buffer',
    exitModel: 'fixed_4r',
    sessionId: 'london_ny',
    side: 'ALL',
    allowedTfs: ['M1', 'M5'],
    selectedZoneKeys: ['M1 ▲ Origin(M15)'],
    ...overrides,
  } as OptimizerProfile;
}

describe('BacktestAnalyzerView selection stability', () => {
  it('buildAnalyzerDatasetSig stays identical across cloned snapshot arrays when trades did not change', () => {
    const base = [mockSetup('t1', 1000, true), mockSetup('t2', 2000, false)];
    const cloned = base.map((s) => ({ ...s }));
    expect(buildAnalyzerDatasetSig(cloned)).toBe(buildAnalyzerDatasetSig(base));

    const closedUpdate = [mockSetup('t1', 1000, true), mockSetup('t2', 2000, true)];
    expect(buildAnalyzerDatasetSig(closedUpdate)).not.toBe(buildAnalyzerDatasetSig(base));
  });

  it('reconcileSelectedStrategy preserves selected profile across category re-evaluation', () => {
    const p1 = mockProfile(1, { slMode: 'box_percent', exitModel: 'fixed_3r' });
    const p2 = mockProfile(2, { slMode: 'atr_buffer', exitModel: 'fixed_4r' });

    const prev: SelectedStrategyRef = {
      category: 'high',
      rank: 2,
      profileKey: profileSelectionKey(p2),
    };

    const reRankedCats: StrategyCategories = {
      low: [],
      medium: [],
      high: [
        { ...p2, rank: 1 },
        { ...p1, rank: 2 },
      ],
      topProfit: [],
      totalWeeks: 2,
    };

    const reconciled = reconcileSelectedStrategy(prev, reRankedCats);
    expect(reconciled).toEqual({
      category: 'high',
      rank: 1,
      profileKey: prev.profileKey,
    });

    const missingCats: StrategyCategories = {
      low: [],
      medium: [],
      high: [p1],
      topProfit: [],
      totalWeeks: 2,
    };
    expect(reconcileSelectedStrategy(prev, missingCats)).toBeNull();
  });

  it('mergeProfilesIntoSelection unions TFs, hours, zones, and widens conflicting sides to ALL', () => {
    const lowProf = mockProfile(1, {
      allowedTfs: ['M5'],
      allowedHours: [8, 9, 10],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
    });
    const highProf = mockProfile(2, {
      allowedTfs: ['M1', 'M5'],
      allowedHours: [10, 14, 15],
      side: 'SELL',
      selectedZoneKeys: ['M1 ▼ Flag', 'M5 ▲ Origin(H1)'],
    });

    const first = mergeProfilesIntoSelection(
      {
        allowedTfs: ['M1', 'M5', 'M15'],
        allowedHours: [0, 1, 2],
        side: 'ALL',
        selectedZoneKeys: [],
        hasSelection: false,
      },
      lowProf
    );
    expect(first.allowedTfs).toEqual(['M5']);
    expect(first.allowedHours).toEqual([8, 9, 10]);
    expect(first.side).toBe('BUY');
    expect(first.selectedZoneKeys).toEqual(['M5 ▲ Origin(H1)']);

    const merged = mergeProfilesIntoSelection(
      { ...first, hasSelection: true },
      highProf
    );
    expect(merged.allowedTfs.sort()).toEqual(['M1', 'M5']);
    expect(merged.allowedHours).toEqual([8, 9, 10, 14, 15]);
    expect(merged.side).toBe('ALL');
    expect(merged.selectedZoneKeys.sort()).toEqual(['M1 ▼ Flag', 'M5 ▲ Origin(H1)']);

    // Same-side merge preserves that side
    const sameSide = mergeProfilesIntoSelection(
      { ...first, hasSelection: true },
      mockProfile(3, {
        allowedTfs: ['M15'],
        allowedHours: [11],
        side: 'BUY',
        selectedZoneKeys: ['M15 ▲ Origin(H4)'],
      })
    );
    expect(sameSide.side).toBe('BUY');
  });

  it('buildSelectionBasketSummary reports Iran hour ranges, zone sources, and mixed-hours notice', () => {
    const all24 = Array.from({ length: 24 }, (_, i) => i);
    const fullSummary = buildSelectionBasketSummary({
      enabledTfs: ['M5', 'M15'],
      enabledHours: all24,
      side: 'ALL',
      selectedZoneKeys: [],
      zoneSources: {},
    });
    expect(fullSummary.hoursIranText).toBe('کل ۲۴ ساعت شبانه‌روز');
    expect(fullSummary.hasMixedSources).toBe(false);

    const partial = buildSelectionBasketSummary({
      enabledTfs: ['M1', 'M5'],
      enabledHours: [7, 8, 9, 13, 14],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)', 'M1 ▲ Flag'],
      zoneSources: {
        'M5 ▲ Origin(H1)': [{ label: 'کم‌ریسک #1', hoursIran: '10:30 تا 12:30' }],
        'M1 ▲ Flag': [{ label: 'پرریسک #2', hoursIran: '16:30، 17:30' }],
      },
    });
    expect(partial.hoursCount).toBe(5);
    expect(partial.hoursIranText).toContain('10:30 تا 12:30');
    expect(partial.hoursUtcChips).toEqual(['07:00', '08:00', '09:00', '13:00', '14:00']);
    expect(partial.hasMixedSources).toBe(true);
    expect(partial.zones).toHaveLength(2);
    expect(partial.zones[0].sources[0].label).toBe('کم‌ریسک #1');
  });

  it('keeps merged basket rules isolated with their own hours, TFs, and sides (no cross-leaking)', () => {
    const lowRisk = mockProfile(1, {
      allowedTfs: ['M5'],
      allowedHours: [7, 8, 9],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
    });
    const highRisk = mockProfile(2, {
      allowedTfs: ['M1'],
      allowedHours: [14, 15],
      side: 'SELL',
      selectedZoneKeys: ['M1 ▼ Flag'],
    });

    const r1 = buildRuleFromProfile(lowRisk, 'کم‌ریسک #1');
    expect(r1.allowedTfs).toEqual(['M5']);
    expect(r1.allowedHours).toEqual([7, 8, 9]);
    expect(r1.side).toBe('BUY');
    expect(r1.selectedZoneKeys).toEqual(['M5 ▲ Origin(H1)']);

    const merged = mergeRuleIntoBasket([r1], highRisk, 'پرریسک #2');
    expect(merged).toHaveLength(2);
    // Merging a duplicate profile id must be idempotent
    expect(mergeRuleIntoBasket(merged, highRisk, 'پرریسک #2')).toHaveLength(2);

    // Rule 1 and Rule 2 retain completely separate hours & sides
    expect(merged[0].allowedHours).toEqual([7, 8, 9]);
    expect(merged[0].side).toBe('BUY');
    expect(merged[1].allowedHours).toEqual([14, 15]);
    expect(merged[1].side).toBe('SELL');

    const union = deriveUnionFromRules(merged);
    expect(union).toEqual({
      allowedTfs: ['M5', 'M1'],
      allowedHours: [7, 8, 9, 14, 15],
      side: 'ALL',
      selectedZoneKeys: ['M5 ▲ Origin(H1)', 'M1 ▼ Flag'],
    });

    // Removing the only zone of rule 2 drops rule 2 cleanly without turning it into a wildcard
    const pruned = pruneRulesOnZoneRemoval(merged, 'M1 ▼ Flag');
    expect(pruned).toHaveLength(1);
    expect(pruned[0].label).toBe('کم‌ریسک #1');
    expect(deriveUnionFromRules(pruned)).toEqual({
      allowedTfs: ['M5'],
      allowedHours: [7, 8, 9],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
    });
  });

  it('profileSelectionKey distinguishes profiles differing only in selectedZoneKeys (no collision)', () => {
    const pA = mockProfile(1, { selectedZoneKeys: ['M5 ▲ Origin(H1)'] });
    const pB = mockProfile(2, { selectedZoneKeys: ['M5 ▲ DP(H1)'] });
    expect(profileSelectionKey(pA)).not.toBe(profileSelectionKey(pB));

    const pBReordered = mockProfile(3, { selectedZoneKeys: ['Z2', 'Z1'] });
    const pBSorted = mockProfile(4, { selectedZoneKeys: ['Z1', 'Z2'] });
    expect(profileSelectionKey(pBReordered)).toBe(profileSelectionKey(pBSorted));
  });

  it('buildRuleFromProfile retains slMode, exitModel, and profileKeys', () => {
    const prof = mockProfile(1, {
      slMode: 'fixed_pips',
      exitModel: 'fixed_2r',
      allowedTfs: ['M5'],
      allowedHours: [8, 9],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
    });
    const rule = buildRuleFromProfile(prof, 'قانون ۱');
    expect(rule.slMode).toBe('fixed_pips');
    expect(rule.exitModel).toBe('fixed_2r');
    expect(rule.profileKeys).toEqual([profileSelectionKey(prof)]);
  });

  it('mergeRuleIntoBasket keeps rules with different slMode or exitModel separate, merges only identical execution dims, and moveBasketRule reorders cleanly', () => {
    const p1 = mockProfile(1, {
      slMode: 'fixed_pips',
      exitModel: 'fixed_2r',
      allowedTfs: ['M5'],
      allowedHours: [8, 9],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
    });
    const p2DiffSl = mockProfile(2, {
      slMode: 'atr_buffer',
      exitModel: 'fixed_2r',
      allowedTfs: ['M5'],
      allowedHours: [8, 9],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ DP(H1)'],
    });
    const p3DiffExit = mockProfile(3, {
      slMode: 'fixed_pips',
      exitModel: 'fixed_4r',
      allowedTfs: ['M5'],
      allowedHours: [8, 9],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ LS(H1)'],
    });
    const p4SameExec = mockProfile(4, {
      slMode: 'fixed_pips',
      exitModel: 'fixed_2r',
      allowedTfs: ['M5'],
      allowedHours: [8, 9],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Flag'],
    });

    const r1 = buildRuleFromProfile(p1, 'R1');
    let basket = mergeRuleIntoBasket([r1], p2DiffSl, 'R2');
    expect(basket).toHaveLength(2);
    basket = mergeRuleIntoBasket(basket, p3DiffExit, 'R3');
    expect(basket).toHaveLength(3);

    // Same slMode, exitModel, allowedTfs, allowedHours, side, grouping -> merges zones & profileKeys into R1
    basket = mergeRuleIntoBasket(basket, p4SameExec, 'R4');
    expect(basket).toHaveLength(3);
    expect(basket[0].selectedZoneKeys).toEqual(['M5 ▲ Origin(H1)', 'M5 ▲ Flag']);
    expect(basket[0].profileKeys).toEqual([
      profileSelectionKey(p1),
      profileSelectionKey(p4SameExec),
    ]);

    // Move rule 2 up in priority order
    const reordered = moveBasketRule(basket, basket[1].id, -1);
    expect(reordered[0].id).toBe(basket[1].id);
    expect(reordered[1].id).toBe(basket[0].id);
  });

  it('deriveUnionFromRules clears selectedZoneKeys when any rule covers all zones, and isAnalyzerStateDefaultUnfiltered respects excludeH4Plus', () => {
    const rSpec = buildRuleFromProfile(mockProfile(1, { selectedZoneKeys: ['M5 ▲ Origin(H4)'] }), 'Spec');
    const rAll = buildRuleFromProfile(mockProfile(2, { selectedZoneKeys: [] }), 'All');
    const union = deriveUnionFromRules([rSpec, rAll]);
    expect(union).not.toBeNull();
    expect(union!.selectedZoneKeys).toEqual([]);

    expect(
      isAnalyzerStateDefaultUnfiltered({
        basketRuleCount: 0,
        enabledTfCount: 4,
        allTfCount: 7,
        intradayTfCount: 4,
        excludeH4Plus: true,
        enabledHourCount: 24,
        sideFilter: 'ALL',
        selectedZoneCount: 0,
      })
    ).toBe(true);
    expect(
      isAnalyzerStateDefaultUnfiltered({
        basketRuleCount: 0,
        enabledTfCount: 3,
        allTfCount: 7,
        intradayTfCount: 4,
        excludeH4Plus: true,
        enabledHourCount: 24,
        sideFilter: 'ALL',
        selectedZoneCount: 0,
      })
    ).toBe(false);
  });
});
