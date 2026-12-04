import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  BacktestAnalyzerView,
  buildAnalyzerDatasetSig,
  buildDefaultLocalFilterState,
  buildRuleFromProfile,
  buildSelectionBasketSummary,
  computeAnalyzerSyncPayload,
  deriveUnionFromRules,
  isAnalyzerStateDefaultUnfiltered,
  mergeProfileListIntoBasket,
  mergeProfilesIntoSelection,
  mergeRuleIntoBasket,
  moveBasketRule,
  profileSelectionKey,
  pruneRulesOnZoneRemoval,
  reconcileSelectedStrategy,
  resolveBasketHeaderModels,
  resolveCapChangeAction,
  resolveSmartAnalyzeCategory,
  SelectedStrategyRef,
  shouldRunChildAutoSmart,
} from '../dashboard/BacktestAnalyzerView';
import { computePortfolioSimulation } from '../dashboard/analyticsEngine';
import {
  type OptimizerProfile,
  type StrategyCategories,
  unifyBasketWithBestModels,
} from '../dashboard/backtestAnalyzer';
import { type SimulatedTradeSetup, type SingleSlModeOutcome, STOP_LOSS_MODES_ORDER, type StopLossMode } from '../types';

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

  it('resolveSmartAnalyzeCategory always chooses canonical risk-first category regardless of preview tab', () => {
    const lowProf = mockProfile(1, { maxEquityDdPct: 4 });
    const medProf = mockProfile(1, { maxEquityDdPct: 10 });
    const topProf = mockProfile(1, { maxEquityDdPct: 65 });

    const catsWithMedAndTop: StrategyCategories = {
      low: [],
      medium: [medProf],
      high: [topProf],
      topProfit: [topProf],
      totalWeeks: 2,
    };
    expect(resolveSmartAnalyzeCategory(catsWithMedAndTop)).toBe('medium');

    const catsWithLow: StrategyCategories = {
      low: [lowProf],
      medium: [medProf],
      high: [topProf],
      topProfit: [topProf],
      totalWeeks: 3,
    };
    expect(resolveSmartAnalyzeCategory(catsWithLow)).toBe('low');
  });

  it('resolveCapChangeAction reconciles single strategy when DD cap removes it and preserves multi-rule baskets', () => {
    const oldRisky = mockProfile(1, { slMode: 'box_percent', exitModel: 'fixed_6r', maxEquityDdPct: 66 });
    const safeMed = mockProfile(1, { slMode: 'fixed_pips', exitModel: 'be_tp1_full_tp2', maxEquityDdPct: 11 });
    const safeRule = buildRuleFromProfile(safeMed, 'ریسک متوسط #1');
    const oldRule = buildRuleFromProfile(oldRisky, 'پرسودترین #1');

    const nextCatsWithSafe: StrategyCategories = {
      low: [],
      medium: [safeMed],
      high: [],
      topProfit: [safeMed],
      totalWeeks: 2,
    };

    // Single strategy dropped out under tighter DD cap -> apply valid #1 immediately
    const act1 = resolveCapChangeAction({
      basketRules: [oldRule],
      selectedStrategy: { category: 'topProfit', rank: 1, profileKey: profileSelectionKey(oldRisky) },
      nextCategories: nextCatsWithSafe,
    });
    expect(act1.kind).toBe('apply_profile');
    if (act1.kind === 'apply_profile') {
      expect(act1.category).toBe('medium');
      expect(profileSelectionKey(act1.profile)).toBe(profileSelectionKey(safeMed));
    }

    // Empty categories under strict cap -> clear stale strategy
    const emptyCats: StrategyCategories = { low: [], medium: [], high: [], topProfit: [], totalWeeks: 2 };
    const actEmpty = resolveCapChangeAction({
      basketRules: [oldRule],
      selectedStrategy: { category: 'topProfit', rank: 1, profileKey: profileSelectionKey(oldRisky) },
      nextCategories: emptyCats,
    });
    expect(actEmpty.kind).toBe('clear_to_empty');

    // Multi-rule user basket must stay intact
    const actMulti = resolveCapChangeAction({
      basketRules: [oldRule, safeRule],
      selectedStrategy: null,
      nextCategories: nextCatsWithSafe,
    });
    expect(actMulti.kind).toBe('keep_multi_rule');
  });

  it('single-click reset clears local zone/hour/tf state and stops stale filter re-emission', () => {
    // Previously, clicking header Clear set activeFilter=null & basketRules=[] while userTouched stayed true
    // and selectedZoneKeys kept 12 zones, causing onSyncFilter to immediately re-emit the 12-zone filter.
    const cleared = buildDefaultLocalFilterState(true);
    expect(cleared).toEqual({
      enabledTfs: ['H1', 'M15', 'M5', 'M1'],
      enabledHours: Array.from({ length: 24 }, (_, i) => i),
      sideFilter: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
    });

    const syncAfterClear = computeAnalyzerSyncPayload({
      autoSmartPaused: true,
      activeFilter: null,
      userTouched: false,
      basketRules: [],
      enabledTfs: new Set(cleared.enabledTfs),
      enabledHours: new Set(cleared.enabledHours),
      sideFilter: cleared.sideFilter,
      selectedZoneKeys: new Set(cleared.selectedZoneKeys),
      grouping: cleared.grouping,
      excludeH4Plus: true,
    });
    expect(syncAfterClear.shouldSync).toBe(false);
  });

  it('keeps baseline Card 1 immune to per-rule basket SL/Exit while displaying rule SL/Exit on basket header', () => {
    const t0 = Date.UTC(2026, 5, 1, 10, 0);
    const slModes = Object.fromEntries(
      STOP_LOSS_MODES_ORDER.map((m): [StopLossMode, SingleSlModeOutcome] => [
        m,
        {
          mode: m,
          slPrice: 1995,
          riskPrice: 5,
          riskPips: 10,
          hitTP: m === 'atr_buffer' ? 2 : 0,
          isClosed: true,
          exitTimeMs: t0 + 60_000,
          exitPrice: m === 'atr_buffer' ? 2010 : 1995,
          standardR: m === 'atr_buffer' ? 2 : -1,
          scaleOutHitTP: m === 'atr_buffer' ? 2 : 0,
          scaleOutAvgR: m === 'atr_buffer' ? 1.25 : -1,
          outcomeLabel: m === 'atr_buffer' ? 'Win_1:2' : 'Loss_SL',
          maeR: m === 'atr_buffer' ? 0 : 1,
          scaleOutClosed: true,
          scaleOutExitTimeMs: t0 + 60_000,
          beOnlyHitTP: m === 'atr_buffer' ? 2 : 0,
          beOnlyClosed: true,
          beOnlyExitTimeMs: t0 + 60_000,
          tpTimes: [t0 + 60_000, t0 + 60_000, 0, 0],
          maeBeforeTp: [0, 0, 0, 0],
          stoppedOut: m !== 'atr_buffer',
        },
      ])
    ) as Record<StopLossMode, SingleSlModeOutcome>;

    const setup: SimulatedTradeSetup = {
      id: 's1',
      boxId: 'b1',
      boxName: 'B1',
      roleTag: 'Origin-BU',
      conciseRole: 'Origin-BU',
      originSourceTfTag: 'H4',
      tf: '5m',
      tfTag: 'M5',
      isBuy: true,
      boxStartTimeMs: t0 - 600_000,
      confirmTimeMs: t0 - 300_000,
      entryTimeMs: t0,
      waitBarsToEntry: 1,
      entryPrice: 2000,
      slPrice: 1995,
      risk: 5,
      riskPips: 10,
      spreadPips: 1,
      tp1: 2005,
      tp2: 2010,
      tp3: 2015,
      tp4: 2020,
      tp1TimeMs: t0 + 60_000,
      tp2TimeMs: t0 + 60_000,
      tp3TimeMs: 0,
      tp4TimeMs: 0,
      hitTP: 2,
      isClosed: true,
      exitTimeMs: t0 + 60_000,
      realizedR: 2,
      scaleOutAvgR: 1.25,
      smartScore: 80,
      isGoldenKing: false,
      rejectedByChartFilter: null,
      passesRoleFilter: true,
      nodeTypeKey: 'M5 Origin(H4) BU',
      slModes,
      color: '#38bdf8',
    };

    const baseCfg = {
      startingBalance: 200,
      lotSize: 0.01,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'scale_out_be' as const,
      slModeOverride: 'atr_buffer' as const,
    };
    const baseTrades = computePortfolioSimulation([setup], baseCfg).evaluatedTrades;
    const rule = buildRuleFromProfile(
      mockProfile(1, {
        slMode: 'fixed_pips',
        exitModel: 'fixed_10r',
        allowedTfs: ['M5'],
        allowedHours: [10],
        side: 'BUY',
        selectedZoneKeys: ['M5 Origin(H4) BU'],
      }),
      'پرسودترین #1'
    );

    const headerModels = resolveBasketHeaderModels({
      basketRules: [rule],
      basketOverrideMode: 'per_rule',
      fallbackSlMode: baseCfg.slModeOverride,
      fallbackExitModel: baseCfg.exitModel,
    });
    expect(headerModels).toEqual({
      slMode: 'fixed_pips',
      exitModel: 'fixed_10r',
      isMultiRulePerRule: false,
    });

    const html = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: baseTrades,
        rawSetups: [setup],
        moneyCfg: baseCfg,
        activeFilter: {
          allowedTfs: rule.allowedTfs,
          allowedHours: rule.allowedHours,
          side: rule.side,
          selectedZoneKeys: rule.selectedZoneKeys,
          grouping: 'exact',
          rules: [rule],
        },
        basketRules: [rule],
        basketOverrideMode: 'per_rule',
        onApplyToDashboard: () => {},
        onNotify: () => {},
      })
    );
    // Card 1 baseline stays positive (+$1.25 -> +$1) from atr_buffer + scale_out_be, while Card 2 reflects fixed_pips + fixed_10r (-$1)
    expect(html).toContain('+$1');
    expect(html).toContain('-$1');
    expect(html).toContain('ثابت (پیپ)');
    expect(html).toContain('Fixed 1:10');
  });

  it('prevents child BacktestAnalyzerView from re-running autoSmart when parent owns lifted categories or when paused', () => {
    expect(
      shouldRunChildAutoSmart({
        hasLiftedCategories: true,
        autoRunSmart: true,
        autoSmartPaused: false,
        hasDataset: true,
        needsRun: true,
      })
    ).toBe(false);

    expect(
      shouldRunChildAutoSmart({
        hasLiftedCategories: false,
        autoRunSmart: true,
        autoSmartPaused: true,
        hasDataset: true,
        needsRun: true,
      })
    ).toBe(false);

    expect(
      shouldRunChildAutoSmart({
        hasLiftedCategories: false,
        autoRunSmart: true,
        autoSmartPaused: false,
        hasDataset: true,
        needsRun: true,
      })
    ).toBe(true);
  });

  it('mergeProfileListIntoBasket bulk-adds non-wiped profiles, skips duplicates/wiped, and renders Add All button on low/medium/topProfit only', () => {
    const fullFields: Partial<OptimizerProfile> = {
      goal: 'max_profit',
      compositeScore: 80,
      returnToDdRatio: 2.5,
      titleFa: 'تست',
      subtitleFa: 'تست',
      slModeTitleFa: 'باکس + ATR',
      exitModelTitleFa: '50/50 TP2',
      sessionTitleFa: 'سشن لندن و نیویورک',
      trades: 12,
      winRate: 70,
      profitFactor: 2.4,
      netProfit: 120,
      maxDdMoney: 10,
      maxDdPct: 5,
      maxEquityDdMoney: 12,
      maxEquityDdPct: 6,
      oosConsistent: true,
      last30Pf: 2.1,
      last30NetMoney: 40,
      last30Trades: 4,
      trainSplitActive: true,
      activeWeeks: 4,
      profitableWeeks: 3,
      totalWeeks: 4,
      worstWeekMoney: -5,
      profitableWeeksPct: 75,
    };
    const p1 = mockProfile(1, {
      ...fullFields,
      slMode: 'fixed_pips',
      exitModel: 'scale_50_tp1_50_tp2',
      allowedTfs: ['M5'],
      allowedHours: [8, 9],
      selectedZoneKeys: ['M5 ▲ Origin(H4)'],
    });
    const p2 = mockProfile(2, {
      ...fullFields,
      slMode: 'atr_buffer',
      exitModel: 'scale_25_tp1_75_tp3',
      allowedTfs: ['M15'],
      allowedHours: [13, 14],
      selectedZoneKeys: ['M15 ▼ DP(H4)'],
    });
    const pWiped = mockProfile(3, {
      ...fullFields,
      slMode: 'pure_atr',
      exitModel: 'scale_out_be',
      accountWiped: true,
      maxEquityDdPct: 100,
      selectedZoneKeys: ['M1 ▲ Flag'],
    });

    const out = mergeProfileListIntoBasket({
      baseRules: [],
      profiles: [p1, p2, pWiped],
      category: 'low',
      initialSelection: {
        allowedTfs: [],
        allowedHours: [],
        side: 'ALL',
        selectedZoneKeys: [],
        hasSelection: false,
      },
      existingSources: {},
    });

    expect(out.addedCount).toBe(2);
    expect(out.skippedWipedCount).toBe(1);
    expect(out.nextRules).toHaveLength(2);
    expect(out.merged.selectedZoneKeys).toEqual(['M5 ▲ Origin(H4)', 'M15 ▼ DP(H4)']);
    expect(out.nextSources['M5 ▲ Origin(H4)']).toHaveLength(1);

    const t0 = Date.UTC(2026, 4, 1, 10, 0);
    const slModes = Object.fromEntries(
      STOP_LOSS_MODES_ORDER.map((m) => [
        m,
        {
          mode: m,
          slPrice: 1995,
          riskPrice: 5,
          riskPips: 10,
          hitTP: 2,
          isClosed: true,
          exitTimeMs: t0 + 60_000,
          exitPrice: 2010,
          standardR: 2,
          scaleOutHitTP: 2,
          scaleOutAvgR: 1.25,
          outcomeLabel: 'Win_1:2',
          maeR: 0,
          scaleOutClosed: true,
          scaleOutExitTimeMs: t0 + 60_000,
          beOnlyHitTP: 2,
          beOnlyClosed: true,
          beOnlyExitTimeMs: t0 + 60_000,
          tpTimes: [t0 + 60_000, t0 + 60_000, 0, 0],
          maeBeforeTp: [0, 0, 0, 0],
          stoppedOut: false,
        },
      ])
    ) as Record<StopLossMode, SingleSlModeOutcome>;
    const sampleSetup: SimulatedTradeSetup = {
      id: 'bulk_s1',
      boxId: 'bulk_b1',
      boxName: 'B1',
      roleTag: 'Origin-BU',
      conciseRole: 'Origin-BU',
      originSourceTfTag: 'H4',
      tf: '5m',
      tfTag: 'M5',
      isBuy: true,
      boxStartTimeMs: t0 - 600_000,
      confirmTimeMs: t0 - 300_000,
      entryTimeMs: t0,
      waitBarsToEntry: 1,
      entryPrice: 2000,
      slPrice: 1995,
      risk: 5,
      riskPips: 10,
      spreadPips: 1,
      tp1: 2005,
      tp2: 2010,
      tp3: 2015,
      tp4: 2020,
      tp1TimeMs: t0 + 60_000,
      tp2TimeMs: t0 + 60_000,
      tp3TimeMs: 0,
      tp4TimeMs: 0,
      hitTP: 2,
      isClosed: true,
      exitTimeMs: t0 + 60_000,
      realizedR: 2,
      scaleOutAvgR: 1.25,
      smartScore: 80,
      isGoldenKing: false,
      rejectedByChartFilter: null,
      passesRoleFilter: true,
      nodeTypeKey: 'M5 Origin(H4) BU',
      slModes,
      color: '#38bdf8',
    };
    const baseCfg = {
      startingBalance: 200,
      lotSize: 0.01,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      exitModel: 'scale_out_be' as const,
      slModeOverride: 'atr_buffer' as const,
    };
    const sampleEvaluated = computePortfolioSimulation([sampleSetup], baseCfg).evaluatedTrades;
    const cats: StrategyCategories = {
      low: [p1, p2],
      medium: [p2],
      high: [pWiped],
      topProfit: [p1],
      totalWeeks: 4,
    };

    for (const cat of ['low', 'medium', 'topProfit'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(BacktestAnalyzerView, {
          trades: sampleEvaluated,
          rawSetups: [sampleSetup],
          moneyCfg: baseCfg,
          activeFilter: null,
          onApplyToDashboard: () => {},
          onNotify: () => {},
          subTab: 'output',
          categories: cats,
          activeCategory: cat,
        })
      );
      expect(html).toContain('افزودن همه به سبد');
    }

    const highHtml = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: sampleEvaluated,
        rawSetups: [sampleSetup],
        moneyCfg: baseCfg,
        activeFilter: null,
        onApplyToDashboard: () => {},
        onNotify: () => {},
        subTab: 'output',
        categories: cats,
        activeCategory: 'high',
      })
    );
    expect(highHtml).not.toContain('افزودن همه به سبد');
  });

  it('unifyBasketWithBestModels merges duplicate/multi rules into 1 rule and picks the highest-profit non-wiped SL/TP', () => {
    const t0 = Date.UTC(2026, 4, 1, 10, 0);
    const mkMode = (
      mode: StopLossMode,
      hitTP: number,
      riskPips = 10,
      maeR = 0.2
    ): SingleSlModeOutcome => ({
      mode,
      slPrice: 1995,
      riskPrice: riskPips * 0.1,
      riskPips,
      hitTP,
      isClosed: true,
      exitTimeMs: t0 + 60_000,
      exitPrice: hitTP > 0 ? 2020 : 1995,
      standardR: hitTP >= 4 ? 4 : -1,
      scaleOutHitTP: hitTP,
      scaleOutAvgR: hitTP >= 3 ? 2.0 : hitTP === 2 ? 1.25 : hitTP === 1 ? 0.25 : -1,
      outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
      maeR,
      scaleOutClosed: true,
      scaleOutExitTimeMs: t0 + 60_000,
      beOnlyHitTP: hitTP,
      beOnlyClosed: true,
      beOnlyExitTimeMs: t0 + 60_000,
      tpTimes: [
        hitTP >= 1 ? t0 + 60_000 : 0,
        hitTP >= 2 ? t0 + 60_000 : 0,
        hitTP >= 3 ? t0 + 60_000 : 0,
        hitTP >= 4 ? t0 + 60_000 : 0,
        hitTP >= 5 ? t0 + 60_000 : 0,
        hitTP >= 6 ? t0 + 60_000 : 0,
      ],
      maeBeforeTp: [0, 0, 0, 0, 0, 0],
      stoppedOut: hitTP === 0,
    });

    const mkTrade = (
      id: string,
      tfTag: 'M15' | 'M5',
      nodeTypeKey: string,
      isBuy: boolean,
      hourUtc: number,
      dayOffset: number,
      hitsBySl: Record<StopLossMode, number>,
      riskBySl?: Partial<Record<StopLossMode, number>>
    ): SimulatedTradeSetup => {
      const entry = Date.UTC(2026, 4, 1 + dayOffset, hourUtc, 0);
      const slModes = Object.fromEntries(
        STOP_LOSS_MODES_ORDER.map((m) => [m, mkMode(m, hitsBySl[m], riskBySl?.[m] ?? 10)])
      ) as Record<StopLossMode, SingleSlModeOutcome>;
      return {
        id,
        boxId: `b_${id}`,
        boxName: `B_${id}`,
        roleTag: 'Swap1',
        conciseRole: 'Swap1[Origin]',
        originSourceTfTag: 'H4',
        tf: tfTag === 'M15' ? '15m' : '5m',
        tfTag,
        isBuy,
        boxStartTimeMs: entry - 600_000,
        confirmTimeMs: entry - 300_000,
        entryTimeMs: entry,
        waitBarsToEntry: 1,
        entryPrice: 2000,
        slPrice: 1995,
        risk: 5,
        riskPips: 10,
        spreadPips: 1,
        tp1: 2005,
        tp2: 2010,
        tp3: 2015,
        tp4: 2020,
        tp5: 2030,
        tp6: 2050,
        tp1TimeMs: entry + 60_000,
        tp2TimeMs: entry + 60_000,
        tp3TimeMs: 0,
        tp4TimeMs: 0,
        hitTP: 2,
        isClosed: true,
        exitTimeMs: entry + 60_000,
        realizedR: 2,
        scaleOutAvgR: 1.25,
        smartScore: 80,
        isGoldenKing: false,
        rejectedByChartFilter: null,
        passesRoleFilter: true,
        nodeTypeKey,
        slModes,
        color: '#38bdf8',
      };
    };

    // Three identical-scope rules (like screenshot) where pure_atr hits TP5 (6R), atr_buffer hits TP2, box_percent hits TP1
    const rawSetups: SimulatedTradeSetup[] = [
      mkTrade('z1', 'M15', 'M15 ▼ Swap2[Origin]', false, 8, 0, {
        atr_buffer: 2,
        box_percent: 1,
        fixed_pips: 1,
        pure_atr: 5,
      }),
      mkTrade('z2', 'M15', 'M15 ▼ Swap1[Origin]', false, 10, 1, {
        atr_buffer: 2,
        box_percent: 1,
        fixed_pips: 1,
        pure_atr: 5,
      }),
      mkTrade('z3', 'M15', 'M15 ▼ RS/Swap2[Origin]', true, 13, 2, {
        atr_buffer: 2,
        box_percent: 1,
        fixed_pips: 1,
        pure_atr: 5,
      }),
    ];

    const baseCfg = {
      startingBalance: 200,
      lotSize: 0.01,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'scale_out_be' as const,
      slModeOverride: 'atr_buffer' as const,
    };
    const zones = ['M15 ▼ RS/Swap2[Origin]', 'M15 ▼ Swap1[Origin]', 'M15 ▼ Swap2[Origin]'];
    const hrs = [7, 8, 9, 10, 11, 12, 13, 14, 15];
    const r1 = buildRuleFromProfile(
      mockProfile(1, {
        slMode: 'atr_buffer',
        exitModel: 'scale_25_tp1_75_tp3',
        allowedTfs: ['M15'],
        allowedHours: hrs,
        side: 'ALL',
        selectedZoneKeys: zones,
      }),
      'کم‌ریسک #1'
    );
    const r2 = buildRuleFromProfile(
      mockProfile(2, {
        slMode: 'box_percent',
        exitModel: 'scale_25_tp1_75_tp2',
        allowedTfs: ['M15'],
        allowedHours: hrs,
        side: 'ALL',
        selectedZoneKeys: zones,
      }),
      'کم‌ریسک #2'
    );
    const r3 = buildRuleFromProfile(
      mockProfile(3, {
        slMode: 'atr_buffer',
        exitModel: 'scale_out_be',
        allowedTfs: ['M15'],
        allowedHours: hrs,
        side: 'ALL',
        selectedZoneKeys: zones,
      }),
      'کم‌ریسک #3'
    );

    const res = unifyBasketWithBestModels({
      basketRules: [r1, r2, r3],
      rawSetups,
      moneyCfg: baseCfg,
    });
    expect(res).not.toBeNull();
    expect(res!.rule.allowedTfs).toEqual(['M15']);
    expect(res!.rule.allowedHours).toEqual(hrs);
    expect(res!.rule.selectedZoneKeys).toEqual(zones);
    expect(res!.rule.profileKeys).toHaveLength(3);
    expect(res!.slMode).toBe('pure_atr');
    expect(res!.exitModel).toBe('scale_25_tp1_75_tp5');
    expect(res!.netProfit).toBeGreaterThan(res!.prevNetProfit);

    // Locked models are respected
    const lockedRes = unifyBasketWithBestModels({
      basketRules: [r1, r2],
      rawSetups,
      moneyCfg: baseCfg,
      lockedSlMode: 'box_percent',
      lockedExitModel: 'scale_50_tp1_50_tp2',
    });
    expect(lockedRes!.slMode).toBe('box_percent');
    expect(lockedRes!.exitModel).toBe('scale_50_tp1_50_tp2');

    // Empty / 0-match cases return null cleanly
    expect(
      unifyBasketWithBestModels({ basketRules: [], rawSetups, moneyCfg: baseCfg })
    ).toBeNull();
    expect(
      unifyBasketWithBestModels({
        basketRules: [{ ...r1, allowedHours: [22] }, { ...r2, allowedHours: [23] }],
        rawSetups,
        moneyCfg: baseCfg,
      })
    ).toBeNull();

    // Multi-TF + differing sides + mixed grouping merges cleanly
    const rBuy = buildRuleFromProfile(
      mockProfile(1, {
        allowedTfs: ['M15'],
        allowedHours: [13],
        side: 'BUY',
        selectedZoneKeys: ['M15 ▼ RS/Swap2[Origin]'],
      }),
      'B1'
    );
    const rSellFam = {
      ...buildRuleFromProfile(
        mockProfile(2, {
          allowedTfs: ['M15'],
          allowedHours: [8, 10],
          side: 'SELL',
          selectedZoneKeys: ['M15 ▼ Swap1[Origin]'],
        }),
        'S1'
      ),
      grouping: 'tf_role_family' as const,
      selectedZoneKeys: ['M15 · Origin'],
    };
    const mixedRes = unifyBasketWithBestModels({
      basketRules: [rBuy, rSellFam],
      rawSetups,
      moneyCfg: baseCfg,
    });
    expect(mixedRes).not.toBeNull();
    expect(mixedRes!.rule.side).toBe('ALL');
    expect(mixedRes!.rule.grouping).toBe('exact');
    expect(mixedRes!.rule.allowedHours).toEqual([8, 10, 13]);
    expect(mixedRes!.rule.selectedZoneKeys).toContain('M15 ▼ RS/Swap2[Origin]');
    expect(mixedRes!.rule.selectedZoneKeys).toContain('M15 ▼ Swap1[Origin]');

    // DD cap preference & fallback flag
    const lossySetup = mkTrade('lossy', 'M15', 'M15 ▼ Swap2[Origin]', false, 9, 3, {
      atr_buffer: 0,
      box_percent: 0,
      fixed_pips: 0,
      pure_atr: 0,
    }, { pure_atr: 150, atr_buffer: 5 });
    const capRes = unifyBasketWithBestModels({
      basketRules: [r1, r2],
      rawSetups: [...rawSetups, lossySetup],
      moneyCfg: baseCfg,
      maxEquityDdCapPct: 5,
    });
    expect(capRes).not.toBeNull();
    expect(capRes!.withinDdCap).toBe(true);
    expect(capRes!.maxEquityDdPct).toBeLessThanOrEqual(5);
    expect(capRes!.slMode).not.toBe('pure_atr');

    // UI renders unify button ONLY when basketRules.length > 1
    const baseEval = computePortfolioSimulation(rawSetups, baseCfg).evaluatedTrades;
    const htmlMulti = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: baseEval,
        rawSetups,
        moneyCfg: baseCfg,
        activeFilter: null,
        basketRules: [r1, r2, r3],
        onApplyToDashboard: () => {},
        onNotify: () => {},
      })
    );
    expect(htmlMulti).toContain('یکپارچه‌سازی با بهترین SL/TP واحد');

    const htmlSingle = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: baseEval,
        rawSetups,
        moneyCfg: baseCfg,
        activeFilter: null,
        basketRules: [r1],
        onApplyToDashboard: () => {},
        onNotify: () => {},
      })
    );
    expect(htmlSingle).not.toContain('یکپارچه‌سازی با بهترین SL/TP واحد');
  });
});
