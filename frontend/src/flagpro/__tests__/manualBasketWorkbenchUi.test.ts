import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BacktestAnalyzerView } from '../dashboard/BacktestAnalyzerView';
import { computePortfolioSimulation } from '../dashboard/analyticsEngine';
import {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  ZoneFilterRule,
} from '../types';

const rawDashboardSources = import.meta.glob('../dashboard/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function makeSampleSetup(): SimulatedTradeSetup {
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
      } satisfies SingleSlModeOutcome,
    ])
  ) as Record<StopLossMode, SingleSlModeOutcome>;

  return {
    id: 'wb_s1',
    boxId: 'wb_b1',
    boxName: 'M5 ▲ Origin',
    roleTag: 'Origin',
    conciseRole: 'Origin',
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
    nodeTypeKey: 'M5 ▲ Origin(H4)',
    slModes,
    color: '#38bdf8',
  };
}

describe('N-19: manual basket workbench UI (smart optimizer removed)', () => {
  const moneyCfg = {
    startingBalance: 200,
    lotSize: 0.01,
    pipValuePerStdLot: 10,
    commissionPerLot: 6,
    exitModel: 'scale_out_be' as const,
    slModeOverride: 'atr_buffer' as const,
  };
  const setup = makeSampleSetup();
  const sampleTrades = computePortfolioSimulation([setup], moneyCfg).evaluatedTrades;

  it('output subTab renders manual basket workbench and equity preview without Smart Analyze button or Top-20 table', () => {
    const twoRules: ZoneFilterRule[] = [
      {
        id: 'r1',
        label: 'قانون ۱',
        allowedTfs: ['M5'],
        allowedHours: [8, 9],
        side: 'BUY',
        selectedZoneKeys: ['M5 ▲ Origin(H4)'],
        grouping: 'exact',
        slMode: 'atr_buffer',
        exitModel: 'scale_out_be',
      },
      {
        id: 'r2',
        label: 'قانون ۲',
        allowedTfs: ['M15'],
        allowedHours: [10, 11],
        side: 'SELL',
        selectedZoneKeys: ['M15 ▼ Flag(H4)'],
        grouping: 'exact',
        slMode: 'fixed_pips',
        exitModel: 'fixed_2r',
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: sampleTrades,
        rawSetups: [setup],
        moneyCfg,
        activeFilter: null,
        onApplyToDashboard: () => {},
        onNotify: () => {},
        subTab: 'output',
        basketRules: twoRules,
      })
    );

    expect(html).toContain('سبد استراتژی و فیلتر دستی');
    expect(html).toContain('پیش‌نمایش زنده اکوئیتی');
    expect(html).toContain('یکپارچه‌سازی با بهترین SL/TP واحد');
    expect(html).not.toContain('بررسی هوشمند');
    expect(html).not.toContain('۲۰ استراتژی برتر');
  });

  it('settings subTab keeps H4+ filter and risk cards while removing autoRunSmart and lockOptimizer checkboxes', () => {
    const html = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: sampleTrades,
        rawSetups: [setup],
        moneyCfg,
        activeFilter: null,
        onApplyToDashboard: () => {},
        onNotify: () => {},
        subTab: 'settings',
      })
    );

    expect(html).toContain('حذف باکس‌های H4 و بالاتر از معاملات');
    expect(html).toContain('کم‌ریسک');
    expect(html).toContain('ریسک متوسط');
    expect(html).toContain('پرریسک');
    expect(html).not.toContain('اجرای خودکار بررسی هوشمند');
    expect(html).not.toContain('قفل مدل استاپ و خروج روی انتخاب فعلی من');
  });

  it('DashboardSidebar renames tab to سبد استراتژی و فیلتر دستی and FlagProDashboardApp drops extractStrategyCategories auto-run', () => {
    const sidebarSrc = rawDashboardSources['../dashboard/DashboardSidebar.tsx'];
    const appSrc = rawDashboardSources['../dashboard/FlagProDashboardApp.tsx'];

    expect(sidebarSrc).toContain('سبد استراتژی و فیلتر دستی');
    expect(sidebarSrc).not.toContain('تحلیلگر هوشمند نواحی');
    expect(appSrc).not.toContain('extractStrategyCategories');
  });
});
