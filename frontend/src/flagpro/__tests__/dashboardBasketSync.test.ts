import { describe, expect, it } from 'vitest';
import {
  buildDashboardJournalCsv,
  buildJournalCsvRows,
  buildScenarioSettingsPatch,
  extractDashboardBasketFromScenario,
  resolveActiveSetupPool,
} from '../dashboard/FlagProDashboardApp';
import {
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
        pickedKingKeys: [],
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
        pickedKingKeys: [],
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
          exitModel: 'fixed_2r',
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
          exitModel: 'fixed_1r',
          profileKeys: ['pk-2'],
        },
      ],
    };

    const patch = buildScenarioSettingsPatch({
      activeSettings: DEFAULT_FLAGPRO_SETTINGS,
      scopeMode: 'raw_unfiltered',
      pickedKingKeys: [],
      analyzerFilter: filter,
      slModeOverride: 'fixed_pips',
      exitModel: 'fixed_2r',
      sourceLabel: 'سناریوی سبد',
    });

    // Only valid FlagProSettings keys are permitted in settingsPatch
    const validSettingKeys = new Set(Object.keys(DEFAULT_FLAGPRO_SETTINGS) as Array<keyof FlagProSettings>);
    for (const k of Object.keys(patch)) {
      expect(validSettingKeys.has(k as keyof FlagProSettings)).toBe(true);
    }
    expect(patch.slMode).toBe('fixed_pips');
    expect(patch.exitModel).toBe('fixed_2r');
    expect(patch.zoneLock?.rules).toHaveLength(2);
    expect(patch.zoneLock?.rules?.[0].slMode).toBe('fixed_pips');
    expect(patch.zoneLock?.rules?.[0].exitModel).toBe('fixed_2r');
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
    expect(hydrated.exitModel).toBe('fixed_2r');
    expect(hydrated.tablesUseActiveFilter).toBe(true);
    expect(hydrated.basketRules).toHaveLength(2);
    expect(hydrated.basketRules[0].slMode).toBe('fixed_pips');
    expect(hydrated.basketRules[1].exitModel).toBe('fixed_1r');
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
});
