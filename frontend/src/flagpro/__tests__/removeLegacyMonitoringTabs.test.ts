import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DashboardMonitoringTabs } from '../dashboard/DashboardMonitoringTabs';
import { DashboardSidebar } from '../dashboard/DashboardSidebar';
import type { EvaluatedMoneyTrade, PeriodBreakdownRow } from '../dashboard/analyticsEngine';
import type { SimulatedTradeSetup } from '../types';

const rawDashboardSources = import.meta.glob('../dashboard/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function makeMinimalSetup(): SimulatedTradeSetup {
  return {
    id: 'n23_s1',
    boxId: 'n23_b1',
    boxName: 'M5 ▲ Origin',
    roleTag: 'Origin',
    conciseRole: 'Origin',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: 1_700_000_000_000,
    confirmTimeMs: 1_700_000_100_000,
    entryTimeMs: 1_700_000_200_000,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 1,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: 1_700_000_300_000,
    tp2TimeMs: 1_700_000_400_000,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: 1_700_000_400_000,
    realizedR: 2,
    scaleOutAvgR: 1.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: 'M5 ▲ Origin(H4)',
    slModes: {} as SimulatedTradeSetup['slModes'],
    color: '#38bdf8',
  };
}

describe('N-23: remove legacy monitoring tabs (filters & loss_intel) and Anti-SL filters', () => {
  it('renders weekly, journal, and timeframes in DashboardSidebar while excluding filters and loss_intel', () => {
    const html = renderToStaticMarkup(
      React.createElement(DashboardSidebar, {
        activeTab: 'weekly',
        onSelectTab: () => {},
        sidebarOpen: true,
        onToggleSidebar: () => {},
        syncPulseAt: Date.now(),
      })
    );

    expect(html).toContain('کارنامه هفته به هفته');
    expect(html).toContain('ژورنال جامع معاملات');
    expect(html).toContain('تایم‌فریم‌ها و انتظار ورود');
    expect(html).not.toContain('هوش باخت‌ها و استاپ‌ها');
    expect(html).not.toContain('دقت فیلترهای ضد استاپ');
  });

  it('removes loss_intel, filters tab ids, flagpro_antisl_filters_v1, and setupMatchesAnyAntiSlFilter from dashboard sources', () => {
    const typesSrc = rawDashboardSources['../dashboard/dashboardTypes.ts'] ?? '';
    const monitoringSrc = rawDashboardSources['../dashboard/DashboardMonitoringTabs.tsx'] ?? '';
    const appSrc = rawDashboardSources['../dashboard/FlagProDashboardApp.tsx'] ?? '';
    const sidebarSrc = rawDashboardSources['../dashboard/DashboardSidebar.tsx'] ?? '';

    expect(typesSrc).not.toContain("'loss_intel'");
    expect(typesSrc).not.toContain("'filters'");
    expect(sidebarSrc).not.toContain("id: 'filters'");
    expect(sidebarSrc).not.toContain("id: 'loss_intel'");
    expect(monitoringSrc).not.toContain("'loss_intel'");
    expect(monitoringSrc).not.toContain("'filters'");
    expect(appSrc).not.toContain('flagpro_antisl_filters_v1');
    expect(appSrc).not.toContain('setupMatchesAnyAntiSlFilter');
    expect(appSrc).not.toContain("'loss_intel'");
  });

  it('renders DashboardMonitoringTabs cleanly for weekly and journal without legacy filterAudit/antiSl/kingsRows/kpis props', () => {
    const setup = makeMinimalSetup();
    const trade: EvaluatedMoneyTrade = {
      setup,
      effectiveR: 2,
      riskPips: 50,
      riskMoney: 10,
      grossMoney: 20,
      commissionMoney: 0,
      netMoney: 20,
      isWin: true,
      hitTP: 2,
      rawHitTP: 2,
      mfeR: 2.1,
      outcomeLabel: 'Win_1:2',
      isClosed: true,
      exitTimeMs: setup.exitTimeMs,
      appliedSlMode: 'atr_buffer',
      appliedExitModel: 'fixed_2r',
      resolvedSlPrice: 1995,
      resolvedExitPrice: 2010,
      resolvedExitReason: 'TP2',
      resolvedR: 2,
    };
    const byWeek: PeriodBreakdownRow[] = [
      {
        periodKey: '2023-W46',
        label: '2023-W46',
        trades: 1,
        openTrades: 0,
        wins: 1,
        losses: 0,
        winRate: 100,
        profitFactor: 99.9,
        netR: 2,
        netMoney: 20,
      },
    ];

    const baseProps = {
      byWeek,
      weeklyTrades: [trade],
      onToggleSort: () => {},
      sortArrow: () => '',
      filteredJournal: [trade],
      journalSearch: '',
      onChangeJournalSearch: () => {},
      journalTfFilter: 'ALL',
      onChangeJournalTfFilter: () => {},
      journalOutcomeFilter: 'ALL',
      onChangeJournalOutcomeFilter: () => {},
      digits: 2,
      isRunSource: true,
      onFocusTrade: () => {},
      onInspectTrade: () => {},
    };

    const weeklyHtml = renderToStaticMarkup(
      React.createElement(DashboardMonitoringTabs, {
        ...baseProps,
        activeTab: 'weekly',
      })
    );
    expect(weeklyHtml).toContain('کارنامه عملکرد هفته به هفته');
    expect(weeklyHtml).toContain('+$20');

    const journalHtml = renderToStaticMarkup(
      React.createElement(DashboardMonitoringTabs, {
        ...baseProps,
        activeTab: 'journal',
      })
    );
    expect(journalHtml).toContain('ژورنال جامع معاملات');
    expect(journalHtml).toContain('M5 ▲ Origin');
    expect(journalHtml).toContain('+$20');
  });
});
