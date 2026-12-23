import { describe, expect, it } from 'vitest';
import {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
} from '../types';
import { formatEntryContextSummaryFa } from '../engine/entryContextEngine';
import { buildJournalCsvRows } from '../dashboard/FlagProDashboardApp';
import { filterJournalRows } from '../dashboard/journalExportUtils';
import { EvaluatedMoneyTrade } from '../dashboard/analyticsEngine';

const rawOverlaySources = import.meta.glob('../overlay/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const rawDashboardSources = import.meta.glob('../dashboard/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function makeOutcome(mode: StopLossMode, riskPrice: number, riskPips: number, hitTP: number): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 2000 - riskPrice,
    riskPrice,
    riskPips,
    hitTP,
    isClosed: true,
    exitTimeMs: 1_700_001_200_000,
    exitPrice: hitTP > 0 ? 2002 : 2000 - riskPrice,
    standardR: hitTP > 0 ? hitTP : -1,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: hitTP > 0 ? 1 : -1,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
    maeR: hitTP > 0 ? 0.2 : 1,
    mfeR: hitTP > 0 ? 1.5 : 0.4,
    scaleOutClosed: true,
    scaleOutExitTimeMs: 1_700_001_200_000,
    beOnlyHitTP: hitTP,
    beOnlyClosed: true,
    beOnlyExitTimeMs: 1_700_001_200_000,
    tpTimes: [hitTP > 0 ? 1_700_000_900_000 : 0, 0, 0, 0],
    maeBeforeTp: [0.2, 0, 0, 0],
    stoppedOut: hitTP === 0,
  };
}

function makeSetupWithContext(withContext = true): SimulatedTradeSetup {
  const slModes = Object.fromEntries(
    STOP_LOSS_MODES_ORDER.map((m) =>
      m === 'fixed_pips' ? [m, makeOutcome(m, 4, 40, 0)] : [m, makeOutcome(m, 2, 20, 1)]
    )
  ) as Record<StopLossMode, SingleSlModeOutcome>;

  return {
    id: 'tr_ctx_1',
    boxId: 'box_ctx_1',
    boxName: 'M5 ▲ Origin',
    roleTag: 'Origin',
    conciseRole: 'Origin',
    originSourceTfTag: 'M5',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: 1_700_000_000_000,
    confirmTimeMs: 1_700_000_300_000,
    entryTimeMs: 1_700_000_600_000,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1998,
    risk: 2,
    riskPips: 20,
    spreadPips: 2,
    tp1: 2002,
    tp2: 2004,
    tp3: 2006,
    tp4: 2008,
    tp1TimeMs: 1_700_000_900_000,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    exitTimeMs: 1_700_001_200_000,
    isClosed: true,
    hitTP: 1,
    realizedR: 1,
    scaleOutAvgR: 1,
    mfeR: 1.5,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    slModes,
    color: '#38bdf8',
    ...(withContext
      ? {
          entryContext: {
            h1Trend: 'up',
            m15Trend: 'up',
            trendAlignment: 'aligned',
            approachSpeed: 'gentle_pullback',
            launchedFromHtfTf: 'H1',
            launchedFromHtfRole: 'H1 ▲ Origin',
            opposingWallTf: 'M15',
            opposingWallRole: 'M15 ▼ Flag',
            wallDistPrice: 3,
            roomPips: 30,
            roomR: 1.5,
            roomBucket: 'tight_1_to_2r',
            summaryFa: 'روند H1 صعودی (هم‌جهت) · خاستگاه: H1 ▲ Origin · مانع روبرو: M15 ▼ Flag (1.5R)',
          },
        }
      : {}),
  };
}

describe('N-18: entryContext UI display & SL-rescaled summary', () => {
  it('formatEntryContextSummaryFa rescales roomR for SL mode and returns null without entryContext', () => {
    const withoutCtx = makeSetupWithContext(false);
    expect(formatEntryContextSummaryFa(withoutCtx)).toBeNull();
    expect(formatEntryContextSummaryFa(withoutCtx, 'fixed_pips')).toBeNull();

    const withCtx = makeSetupWithContext(true);
    expect(formatEntryContextSummaryFa(withCtx)).toContain('1.5R');
    const fixedSummary = formatEntryContextSummaryFa(withCtx, 'fixed_pips');
    expect(fixedSummary).toContain('0.8R — بسته!');
    expect(fixedSummary).toContain('خاستگاه: H1 ▲ Origin');
    expect(fixedSummary).toContain('روند H1 صعودی (هم‌جهت)');
  });

  it('buildJournalCsvRows uses SL-rescaled entryContextFa when appliedSlMode is fixed_pips', () => {
    const setup = makeSetupWithContext(true);
    const evaluated: EvaluatedMoneyTrade = {
      setup,
      effectiveR: -1,
      riskPips: 40,
      riskMoney: 10,
      grossMoney: -10,
      commissionMoney: 0,
      netMoney: -10,
      isWin: false,
      hitTP: 0,
      rawHitTP: 0,
      mfeR: 0.4,
      outcomeLabel: 'Loss_SL',
      isClosed: true,
      exitTimeMs: setup.exitTimeMs,
      appliedSlMode: 'fixed_pips',
      appliedExitModel: 'scale_out_be',
      resolvedR: -1,
    };
    const rows = buildJournalCsvRows('XAUUSD', [evaluated], 2);
    expect(rows).toHaveLength(1);
    expect(rows[0].entryContextFa).toContain('0.8R — بسته!');
    expect(rows[0].entryContextFa).toContain('خاستگاه: H1 ▲ Origin');
  });

  it('UI source wiring renders formatEntryContextSummaryFa in HUD and Journal and includes entryContext in journal search', () => {
    const chartMountSrc = rawOverlaySources['../overlay/useFlagProChartMount.tsx'];
    const monitoringTabsSrc = rawDashboardSources['../dashboard/DashboardMonitoringTabs.tsx'];
    const dashboardAppSrc = rawDashboardSources['../dashboard/FlagProDashboardApp.tsx'];

    expect(chartMountSrc).toContain('formatEntryContextSummaryFa');
    expect(monitoringTabsSrc).toContain('formatEntryContextSummaryFa');
    expect(dashboardAppSrc).toContain('filterJournalRows(sim.evaluatedTrades');
    const setup = makeSetupWithContext(true);
    for (const key of ['summaryFa', 'launchedFromHtfRole', 'opposingWallRole'] as const) {
      const search = 'journal-match-' + key;
      const row = {setup: {...setup, entryContext: {...setup.entryContext!, [key]: search}}} as EvaluatedMoneyTrade;
      expect(filterJournalRows([row], {search})).toEqual([row]);
      expect(filterJournalRows([row], {search: 'unmatched-phrase'})).toEqual([]);
    }
  });
});
