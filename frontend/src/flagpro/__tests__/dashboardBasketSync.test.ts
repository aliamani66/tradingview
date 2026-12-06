import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildDashboardJournalCsv,
  buildJournalCsvRows,
  buildScenarioSettingsPatch,
  canPersistBasketForSymbol,
  extractDashboardBasketFromScenario,
  loadInitialBasketState,
  materializeZoneLockForChart,
  persistBasketState,
  resolveActiveSetupPool,
  resolveBasketHydrationOnSymbolChange,
  resolveUniformChartSyncModels,
  shouldAcceptSyncedSnapshot,
  shouldRunAutoSmartOnLoad,
} from '../dashboard/FlagProDashboardApp';
import { DashboardHeaderKpis } from '../dashboard/DashboardHeaderKpis';
import { buildSmartAuditLines, extractStrategyCategories } from '../dashboard/backtestAnalyzer';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import { formatJournalOutcomeText, resolveTradeDisplayTitle } from '../dashboard/DashboardMonitoringTabs';
import { buildBacktestSettings } from '../backtest/runSettings';
import {
  AntiSlFilterId,
  buildPeriodBreakdowns,
  computePortfolioSimulation,
  computeWeeklyStats,
  DashboardMoneyConfig,
} from '../dashboard/analyticsEngine';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagProComputedSnapshot,
  FlagProSettings,
  SavedDashboardScenario,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
  ZoneFilterFields,
} from '../types';

function makeSlOutcome(
  mode: StopLossMode,
  slPrice: number,
  riskPips: number,
  hitTP: number,
  isClosed: boolean,
  exitTimeMs: number
): SingleSlModeOutcome {
  return {
    mode,
    slPrice,
    riskPrice: Math.abs(2000 - slPrice),
    riskPips,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: hitTP > 0 ? 2000 + hitTP * Math.abs(2000 - slPrice) : slPrice,
    standardR: isClosed ? (hitTP > 0 ? hitTP : -1) : 0,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: hitTP >= 2 ? 1.25 : hitTP === 1 ? 0.25 : -1,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
    tpTimes: [exitTimeMs, exitTimeMs, exitTimeMs, exitTimeMs, 0, 0],
  };
}

function makeSetup(id: string, tfTag: 'M5' | 'M1' | 'D1', entryTimeMs: number): SimulatedTradeSetup {
  const exitTimeMs = entryTimeMs + 300_000;
  return {
    id,
    boxId: `box_${id}`,
    boxName: `Box ${id}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: tfTag === 'M1' ? '1m' : tfTag === 'D1' ? '1D' : '5m',
    tfTag,
    isBuy: true,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.8,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: exitTimeMs,
    tp2TimeMs: exitTimeMs,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 2,
    isClosed: true,
    exitTimeMs,
    realizedR: 2,
    scaleOutAvgR: 1.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: `${tfTag} Origin(H4) BU`,
    slModes: {
      fixed_pips: makeSlOutcome('fixed_pips', 1998, 20, 3, true, exitTimeMs),
      atr_buffer: makeSlOutcome('atr_buffer', 1995, 50, 2, true, exitTimeMs),
      pure_atr: makeSlOutcome('pure_atr', 1994, 60, 1, true, exitTimeMs),
      box_percent: makeSlOutcome('box_percent', 1992, 80, 1, true, exitTimeMs),
    },
    color: '#00e676',
  };
}

describe('dashboardBasketSync helpers', () => {
  it('resolveActiveSetupPool uses rawPool in live chart_filtered mode whenever analyzerFilter is active', () => {
    const tChart = makeSetup('chart_1', 'M5', Date.UTC(2026, 5, 1, 9, 0));
    const tExtraRaw = makeSetup('raw_2', 'M1', Date.UTC(2026, 5, 1, 10, 0));
    const snap = {
      symbol: 'XAUUSD',
      chartTf: '5m',
      trades: [tChart],
      allEvaluatedTrades: [tChart, tExtraRaw],
    } as unknown as FlagProComputedSnapshot;

    const filter: ZoneFilterFields = {
      allowedTfs: ['M1', 'M5'],
      allowedHours: [9, 10],
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
    };

    // With active analyzerFilter in live chart_filtered mode -> MUST use rawPool (includes raw_2!)
    expect(
      resolveActiveSetupPool({
        snapshot: snap,
        isRunSource: false,
        scopeMode: 'chart_filtered',
        rawPool: snap.allEvaluatedTrades,
        analyzerFilter: filter,
      })
    ).toEqual([tChart, tExtraRaw]);

    // Without analyzerFilter in live chart_filtered mode -> uses snapshot.trades
    expect(
      resolveActiveSetupPool({
        snapshot: snap,
        isRunSource: false,
        scopeMode: 'chart_filtered',
        rawPool: snap.allEvaluatedTrades,
        analyzerFilter: null,
      })
    ).toEqual([tChart]);
  });

  it('buildScenarioSettingsPatch & extractDashboardBasketFromScenario round-trip basket rules without non-FlagProSettings keys', () => {
    const filter: ZoneFilterFields = {
      allowedTfs: ['M5', 'M1'],
      allowedHours: [8, 9, 14],
      side: 'ALL',
      selectedZoneKeys: ['M5 Origin(H4) BU', 'M1 Origin(H4) BU'],
      grouping: 'exact',
      rules: [
        {
          id: 'rule-1',
          label: 'کم‌ریسک #1',
          allowedTfs: ['M5'],
          allowedHours: [8, 9],
          side: 'BUY',
          selectedZoneKeys: ['M5 Origin(H4) BU'],
          grouping: 'exact',
          slMode: 'fixed_pips',
          exitModel: 'scale_50_tp1_50_tp2',
          profileKeys: ['pk-1'],
        },
        {
          id: 'rule-2',
          label: 'پرریسک #2',
          allowedTfs: ['M1'],
          allowedHours: [14],
          side: 'ALL',
          selectedZoneKeys: ['M1 Origin(H4) BU'],
          grouping: 'exact',
          slMode: 'atr_buffer',
          exitModel: 'scale_25_tp1_75_tp3',
          profileKeys: ['pk-2'],
        },
      ],
    };

    const patch = buildScenarioSettingsPatch({
      activeSettings: DEFAULT_FLAGPRO_SETTINGS,
      analyzerFilter: filter,
      slModeOverride: 'fixed_pips',
      exitModel: 'scale_50_tp1_50_tp2',
      minStopPips: 2.5,
      sourceLabel: 'سناریوی سبد',
    });

    // Only valid FlagProSettings keys are permitted in settingsPatch
    const validSettingKeys = new Set(Object.keys(DEFAULT_FLAGPRO_SETTINGS) as Array<keyof FlagProSettings>);
    for (const k of Object.keys(patch)) {
      expect(validSettingKeys.has(k as keyof FlagProSettings)).toBe(true);
    }
    expect(patch.slMode).toBe('fixed_pips');
    expect(patch.exitModel).toBe('scale_50_tp1_50_tp2');
    expect(patch.zoneLock?.rules).toHaveLength(2);
    expect(patch.zoneLock?.rules?.[0].slMode).toBe('fixed_pips');
    expect(patch.zoneLock?.rules?.[0].exitModel).toBe('scale_50_tp1_50_tp2');
    expect(patch.zoneLock?.rules?.[0].profileKeys).toEqual(['pk-1']);

    const sc: SavedDashboardScenario = {
      id: 'sc_1',
      name: 'Test Basket',
      description: 'desc',
      settingsPatch: patch,
      metricsSummary: { trades: 10, winRate: 70, profitFactor: 2.5, netMoney: 120, maxDdPct: 4 },
      createdAtMs: 1000,
    };

    const hydrated = extractDashboardBasketFromScenario(sc);
    expect(hydrated.slModeOverride).toBe('fixed_pips');
    expect(hydrated.exitModel).toBe('scale_50_tp1_50_tp2');
    expect(hydrated.tablesUseActiveFilter).toBe(true);
    expect(hydrated.basketRules).toHaveLength(2);
    expect(hydrated.basketRules[0].slMode).toBe('fixed_pips');
    expect(hydrated.basketRules[1].exitModel).toBe('scale_25_tp1_75_tp3');
    expect(hydrated.analyzerFilter?.rules).toHaveLength(2);
  });

  it('buildJournalCsvRows and weekly KPI alignment reflect per-rule resolved SL, Exit, R, and NetMoney', () => {
    const t1 = makeSetup('tr_1', 'M5', Date.UTC(2026, 5, 1, 9, 0));
    const t2 = makeSetup('tr_2', 'M1', Date.UTC(2026, 5, 8, 14, 0));
    const filter: ZoneFilterFields = {
      allowedTfs: ['M5', 'M1'],
      allowedHours: [9, 14],
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
      rules: [
        {
          id: 'r1',
          label: 'Rule M5',
          allowedTfs: ['M5'],
          allowedHours: [9],
          side: 'ALL',
          selectedZoneKeys: [],
          grouping: 'exact',
          slMode: 'fixed_pips',
          exitModel: 'fixed_2r',
        },
        {
          id: 'r2',
          label: 'Rule M1',
          allowedTfs: ['M1'],
          allowedHours: [14],
          side: 'ALL',
          selectedZoneKeys: [],
          grouping: 'exact',
          slMode: 'atr_buffer',
          exitModel: 'fixed_1r',
        },
      ],
    };

    const cfg: DashboardMoneyConfig = {
      startingBalance: 100,
      lotSize: 0.04,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      exitModel: 'scale_out_be',
      slModeOverride: 'pure_atr',
      zoneFilter: filter,
      usePerRuleModels: true,
    };

    const sim = computePortfolioSimulation([t1, t2], cfg);
    const rows = buildJournalCsvRows('XAUUSD', sim.evaluatedTrades, 2);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      matchedRuleLabel: 'Rule M5',
      appliedSlMode: 'fixed_pips',
      appliedExitModel: 'fixed_2r',
      resolvedSlPrice: '1998.00',
      resolvedExitPrice: '2004.00',
      resolvedR: '2',
    });
    expect(rows[1]).toMatchObject({
      matchedRuleLabel: 'Rule M1',
      appliedSlMode: 'atr_buffer',
      appliedExitModel: 'fixed_1r',
      resolvedSlPrice: '1995.00',
      resolvedExitPrice: '2005.00',
      resolvedR: '1',
    });

    const csv = buildDashboardJournalCsv('XAUUSD', sim.evaluatedTrades, 2);
    expect(csv).toContain('AppliedSlMode,AppliedExitModel,ResolvedSlPrice,ResolvedExitPrice,ResolvedR,NetMoney,MatchedRule');
    expect(csv).toContain('fixed_pips,fixed_2r,1998.00,2004.00,2');

    const { byWeek } = buildPeriodBreakdowns(sim.evaluatedTrades);
    const weeklyStats = computeWeeklyStats(sim.evaluatedTrades, t1.entryTimeMs, t2.entryTimeMs);
    expect(byWeek).toHaveLength(2);
    expect(weeklyStats.activeWeeks).toBe(2);
    expect(weeklyStats.profitableWeeks).toBe(2);
    expect(weeklyStats.profitableWeeksPct).toBe(100);
  });

  it('materializeZoneLockForChart syncs global_override onto rules for chart execution while per_rule preserves rule models', () => {
    const withRulesLock = {
      allowedTfs: ['M5'],
      allowedHours: Array.from({ length: 24 }, (_, h) => h),
      side: 'ALL' as const,
      selectedZoneKeys: ['M5 ▲ Origin(H4)'],
      grouping: 'exact' as const,
      exitModel: 'fixed_2r' as const,
      appliedAtMs: 1000,
      rules: [
        {
          id: 'r1',
          allowedTfs: ['M5'],
          allowedHours: [8],
          side: 'ALL' as const,
          selectedZoneKeys: ['M5 ▲ Origin(H4)'],
          grouping: 'exact' as const,
          slMode: 'fixed_pips' as const,
          exitModel: 'fixed_1r' as const,
        },
      ],
    };

    const perRule = materializeZoneLockForChart(withRulesLock, 'per_rule', 'pure_atr', 'fixed_4r');
    expect(perRule.rules?.[0].slMode).toBe('fixed_pips');
    expect(perRule.rules?.[0].exitModel).toBe('fixed_1r');

    const globalOver = materializeZoneLockForChart(withRulesLock, 'global_override', 'pure_atr', 'fixed_4r');
    expect(globalOver.exitModel).toBe('fixed_4r');
    expect(globalOver.rules?.[0].slMode).toBe('pure_atr');
    expect(globalOver.rules?.[0].exitModel).toBe('fixed_4r');
  });

  it('buildScenarioSettingsPatch skips backtest display overrides and round-trips minStopPips & enabledAntiSlFilters', () => {
    const btSettings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
    const patch = buildScenarioSettingsPatch({
      activeSettings: btSettings,
      analyzerFilter: null,
      slModeOverride: 'atr_buffer',
      exitModel: 'fixed_2r',
      minStopPips: 2.2,
      sourceLabel: 'BT Scenario',
      isBacktestSnapshot: true,
      enabledAntiSlFilters: new Set(['night', 'friction']),
    });
    expect(patch.smartDisplayMode).toBeUndefined();
    expect(patch.enableReactionRadar).toBeUndefined();
    expect(patch.timeframes).toBeUndefined();
    expect(patch.minStopPips).toBe(2.2);
    expect(patch.filterNightHours).toBe(true);
    expect(patch.filterLowRewardVsFriction).toBe(true);
    expect(patch.filterPreLondonHunt).toBe(false);

    const sc: SavedDashboardScenario = {
      id: 'sc_filters',
      name: 'Filtered',
      description: '',
      settingsPatch: patch,
      metricsSummary: { trades: 0, winRate: 0, profitFactor: 0, netMoney: 0, maxDdPct: 0 },
      createdAtMs: 1,
    };
    const hydrated = extractDashboardBasketFromScenario(sc);
    expect(hydrated.minStopPips).toBe(2.2);
    expect(Array.from(hydrated.enabledAntiSlFilters).sort()).toEqual(['friction', 'night']);
  });

  it('shouldAcceptSyncedSnapshot rejects foreign symbols once a symbol is selected', () => {
    expect(shouldAcceptSyncedSnapshot('', 'EURUSD')).toBe(true);
    expect(shouldAcceptSyncedSnapshot('XAUUSD', 'XAUUSD')).toBe(true);
    expect(shouldAcceptSyncedSnapshot('XAUUSD', 'EURUSD')).toBe(false);
  });

  it('formatJournalOutcomeText prevents duplicate (+R) badges and resolveTradeDisplayTitle prioritizes nodeName', () => {
    expect(formatJournalOutcomeText('TP3 ✓ (+3R)', 3)).toBe('TP3 ✓ (+3R)');
    expect(formatJournalOutcomeText('SL (-1R)', -1)).toBe('SL (-1R)');
    expect(formatJournalOutcomeText('Win_1:2', 2)).toBe('Win_1:2 (+2R)');
    expect(formatJournalOutcomeText('Loss_SL', -1)).toBe('Loss_SL (-1R)');

    const s = makeSetup('t1', 'M5', Date.UTC(2026, 5, 1, 9, 0));
    expect(
      resolveTradeDisplayTitle({ ...s, nodeName: 'M5 ▲ Origin(H4)', conciseRole: 'Origin(H4)-BU' })
    ).toBe('M5 ▲ Origin(H4)');
  });

  it('guards per-symbol basket persistence and hydrates saved basket on async symbol resolution', () => {
    expect(canPersistBasketForSymbol('', '')).toBe(false);
    expect(canPersistBasketForSymbol('XAUUSD', '')).toBe(false);
    expect(canPersistBasketForSymbol('XAUUSD', 'EURUSD')).toBe(false);
    expect(canPersistBasketForSymbol('XAUUSD', 'xauusd')).toBe(true);

    const store = new Map<string, string>();
    const origLs = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
      },
    });
    try {
      const xauRule = {
        id: 'r_xau',
        label: 'XAU Strategy',
        allowedTfs: ['M5'],
        allowedHours: [10, 11],
        side: 'BUY' as const,
        selectedZoneKeys: ['M5 ▲ Origin(H4)'],
        grouping: 'exact' as const,
      };
      persistBasketState(
        { basketRules: [xauRule], zoneSources: {}, basketOverrideMode: 'per_rule' },
        'XAUUSD'
      );

      // Opening dashboard without ?symbol= transitions '' -> 'XAUUSD' and must restore XAUUSD's saved basket
      const hydrated = resolveBasketHydrationOnSymbolChange('XAUUSD', '');
      expect(hydrated).not.toBeNull();
      expect(hydrated!.nextOwnerSymbol).toBe('XAUUSD');
      expect(hydrated!.basketRules).toHaveLength(1);
      expect(hydrated!.basketRules[0].id).toBe('r_xau');
      expect(hydrated!.tablesUseActiveFilter).toBe(true);
      expect(hydrated!.analyzerFilter?.allowedTfs).toEqual(['M5']);

      // Same-symbol live refresh does not re-hydrate over in-memory edits
      expect(resolveBasketHydrationOnSymbolChange('xauusd', 'XAUUSD')).toBeNull();

      // Switching to a run on EURUSD switches owner cleanly while leaving XAUUSD storage intact
      const eurusd = resolveBasketHydrationOnSymbolChange('EURUSD', 'XAUUSD');
      expect(eurusd).not.toBeNull();
      expect(eurusd!.nextOwnerSymbol).toBe('EURUSD');
      expect(eurusd!.basketRules).toEqual([]);
      expect(JSON.parse(store.get('flagpro_dashboard_basket_v1_XAUUSD')!).basketRules).toHaveLength(1);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLs });
    }
  });

  it('shouldRunAutoSmartOnLoad prevents mount race before symbol hydration matches snapshot.symbol and auto-seeded storage is ignored on reload', () => {
    // Race condition: snapshot loaded XAUUSD before activateSymbol updated basketOwnerSymbol from ''
    expect(
      shouldRunAutoSmartOnLoad({
        autoRunSmart: true,
        autoSmartPaused: false,
        basketRulesCount: 0,
        hasAnalyzerFilter: false,
        basketOwnerSymbol: '',
        snapshotSymbol: 'XAUUSD',
        rawPoolCount: 1134,
      })
    ).toBe(false);

    // Once owner hydrated matches snapshot -> allowed
    expect(
      shouldRunAutoSmartOnLoad({
        autoRunSmart: true,
        autoSmartPaused: false,
        basketRulesCount: 0,
        hasAnalyzerFilter: false,
        basketOwnerSymbol: 'XAUUSD',
        snapshotSymbol: 'XAUUSD',
        rawPoolCount: 1134,
      })
    ).toBe(true);

    // Disabled autoRunSmart -> never runs automatically
    expect(
      shouldRunAutoSmartOnLoad({
        autoRunSmart: false,
        autoSmartPaused: false,
        basketRulesCount: 0,
        hasAnalyzerFilter: false,
        basketOwnerSymbol: 'XAUUSD',
        snapshotSymbol: 'XAUUSD',
        rawPoolCount: 1134,
      })
    ).toBe(false);

    // Auto-seeded entries do not masquerade as user-saved manual baskets across fresh sessions
    const store = new Map<string, string>();
    const origLs = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
      },
    });
    try {
      const rule = {
        id: 'auto_1',
        label: 'ریسک متوسط #1',
        allowedTfs: ['M1'],
        allowedHours: [4, 5, 6],
        side: 'ALL' as const,
        selectedZoneKeys: ['M1 ▲ Flag'],
        grouping: 'exact' as const,
      };
      persistBasketState(
        { basketRules: [rule], zoneSources: {}, basketOverrideMode: 'per_rule', source: 'auto' },
        'XAUUSD'
      );
      expect(loadInitialBasketState('XAUUSD').basketRules).toEqual([]);

      // Explicit manual basket (source: 'manual' or omitted) MUST still persist
      persistBasketState(
        { basketRules: [rule], zoneSources: {}, basketOverrideMode: 'per_rule', source: 'manual' },
        'XAUUSD'
      );
      expect(loadInitialBasketState('XAUUSD').basketRules).toHaveLength(1);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLs });
    }
  });

  it('resolveUniformChartSyncModels sends single-rule SL and Exit to chart without mutating dashboard top bar', () => {
    const lock = {
      allowedTfs: ['M5'],
      allowedHours: [8, 9],
      side: 'BUY' as const,
      selectedZoneKeys: ['M5 ▲ Origin(H4)'],
      grouping: 'exact' as const,
      exitModel: 'scale_out_be' as const,
      appliedAtMs: 1000,
      rules: [
        {
          id: 'r1',
          allowedTfs: ['M5'],
          allowedHours: [8, 9],
          side: 'BUY' as const,
          selectedZoneKeys: ['M5 ▲ Origin(H4)'],
          grouping: 'exact' as const,
          slMode: 'fixed_pips' as const,
          exitModel: 'fixed_6r' as const,
        },
      ],
    };
    expect(
      resolveUniformChartSyncModels({
        lock,
        basketOverrideMode: 'per_rule',
        slModeOverride: 'atr_buffer',
        exitModel: 'scale_out_be',
      })
    ).toEqual({
      slMode: 'fixed_pips',
      exitModel: 'fixed_6r',
    });

    // Multi-rule with differing models leaves uniformSlMode undefined and uses global fallback exitModel
    const multiLock = {
      ...lock,
      rules: [
        lock.rules[0],
        { ...lock.rules[0], id: 'r2', slMode: 'pure_atr' as const, exitModel: 'fixed_2r' as const },
      ],
    };
    expect(
      resolveUniformChartSyncModels({
        lock: multiLock,
        basketOverrideMode: 'per_rule',
        slModeOverride: 'atr_buffer',
        exitModel: 'scale_out_be',
      })
    ).toEqual({
      slMode: undefined,
      exitModel: 'scale_out_be',
    });
  });

  it('buildSmartAuditLines builds deterministic summary lines for auto-smart without re-running optimizer', () => {
    const baseMs = Date.UTC(2026, 4, 4, 10, 0);
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 12; i++) {
      setups.push(makeSetup(`audit_${i}`, 'M5', baseMs + i * 3 * 86_400_000));
    }
    const cfg: DashboardMoneyConfig = {
      startingBalance: 200,
      lotSize: 0.01,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'scale_out_be',
      slModeOverride: 'atr_buffer',
    };
    const cats = extractStrategyCategories({
      rawSetups: setups,
      moneyCfg: cfg,
      excludeH4AndAbove: true,
      minSample: 3,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    const lines = buildSmartAuditLines({
      cats,
      chosenCategory: 'low',
      rawSetups: setups,
      moneyCfg: cfg,
      excludeH4Plus: true,
      minSample: 3,
      applied: true,
    });
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[0]).toContain('رتبهٔ ۱ اعمال شد');
  });

  it('DashboardHeaderKpis shows single-rule SL and Exit notice when basket overrides baseline models', () => {
    const html = renderToStaticMarkup(
      React.createElement(DashboardHeaderKpis, {
        snapshot: null,
        dataSource: { kind: 'run', runId: 'r1' },
        onChangeDataSource: () => {},
        storedRuns: [],
        storedSymbols: [],
        selectedSymbol: 'XAUUSD',
        onSelectSymbol: () => {},
        isRunSource: true,
        scopeMode: 'raw_unfiltered',
        onChangeScopeMode: () => {},
        rawPoolCount: 10,
        activeSetupsCount: 5,
        onReloadFromDb: () => {},
        analyzerFilter: {
          allowedTfs: ['M5'],
          allowedHours: [10],
          side: 'BUY',
          selectedZoneKeys: ['M5 Origin(H4) BU'],
          grouping: 'exact',
        },
        onClearAnalyzerFilter: () => {},
        enabledAntiSlFilters: new Set<AntiSlFilterId>(),
        onClearAntiSlFilters: () => {},
        startingBalance: 200,
        onChangeStartingBalance: () => {},
        lotSize: 0.01,
        onChangeLotSize: () => {},
        commissionPerLot: 6,
        onChangeCommissionPerLot: () => {},
        swapBuyPerLotPerNight: 0,
        onChangeSwapBuyPerLotPerNight: () => {},
        swapSellPerLotPerNight: 0,
        onChangeSwapSellPerLotPerNight: () => {},
        pipValuePerStdLot: 10,
        onChangePipValuePerStdLot: () => {},
        minStopPips: 2.2,
        onChangeMinStopPips: () => {},
        slModeOverride: 'atr_buffer',
        onChangeSlMode: () => {},
        exitModel: 'scale_out_be',
        onChangeExitModel: () => {},
        onExportCsv: () => {},
        kpis: {
          startingBalance: 200,
          finalBalance: 250,
          peakBalance: 250,
          netProfit: 50,
          netProfitPct: 25,
          grossProfit: 70,
          grossLoss: 20,
          profitFactor: 3.5,
          maxDdMoney: 10,
          maxDdPct: 5,
          maxEquityDdMoney: 10,
          maxEquityDdPct: 5,
          totalTrades: 5,
          wins: 4,
          losses: 1,
          breakevenTrades: 0,
          closedTrades: 5,
          openTrades: 0,
          winRate: 80,
          avgTradeMoney: 10,
          avgTradeR: 1,
          totalNetR: 5,
          maxConcurrent: 1,
          avgConcurrent: 1,
          maxConsecLosses: 1,
          maxConsecWins: 3,
        },
        themeId: 'dashdark_x',
        onChangeTheme: () => {},
        basketOverrideNotice: {
          ruleCount: 1,
          overrideMode: 'per_rule',
          singleRuleSlMode: 'fixed_pips',
          singleRuleExitModel: 'fixed_10r',
          onRestorePerRule: () => {},
        },
      })
    );
    expect(html).toContain('اجرای استراتژی:');
    expect(html).toContain('ثابت (پیپ)');
    expect(html).toContain('Fixed 1:10');
  });
});
