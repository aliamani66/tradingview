import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { PortfolioKpis } from '../dashboard/analyticsEngine';
import { DASHBOARD_THEMES } from '../dashboard/dashboardThemes';
import {
  DashboardHeaderKpis,
  LS_CAPITAL_DRAWER_OPEN_KEY,
} from '../dashboard/DashboardHeaderKpis';

const rawDashboardSources = import.meta.glob('../dashboard/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;

afterEach(() => {
  if (origLocalStorage === undefined) {
    delete (globalThis as Record<string, unknown>).localStorage;
  } else {
    (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  }
});

function makeKpis(): PortfolioKpis {
  return {
    startingBalance: 10000,
    finalBalance: 12031,
    peakBalance: 12500,
    netProfit: 2031,
    netProfitPct: 20.3,
    grossProfit: 3100,
    grossLoss: 1069,
    profitFactor: 2.9,
    maxDdMoney: 420,
    maxDdPct: 4.1,
    maxEquityDdMoney: 510,
    maxEquityDdPct: 4.8,
    totalTrades: 42,
    wins: 25,
    losses: 15,
    breakevenTrades: 2,
    closedTrades: 42,
    openTrades: 0,
    winRate: 62.5,
    avgTradeMoney: 48,
    avgTradeR: 0.45,
    totalNetR: 18.9,
    maxConcurrent: 3,
    avgConcurrent: 1.2,
    maxConsecLosses: 3,
    maxConsecWins: 5,
  };
}

function renderHeader(themeId: 'dashdark_x' | 'nalika' | 'elegant' | 'dracula' = 'dashdark_x') {
  return renderToStaticMarkup(
    React.createElement(DashboardHeaderKpis, {
      snapshot: null,
      dataSource: { kind: 'live' },
      onChangeDataSource: () => {},
      storedRuns: [],
      storedSymbols: [],
      selectedSymbol: 'XAUUSD',
      onSelectSymbol: () => {},
      isRunSource: false,
      scopeMode: 'chart_filtered',
      onChangeScopeMode: () => {},
      rawPoolCount: 42,
      activeSetupsCount: 42,
      onReloadFromDb: () => {},
      analyzerFilter: null,
      onClearAnalyzerFilter: () => {},
      startingBalance: 10000,
      onChangeStartingBalance: () => {},
      lotSize: 0.06,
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
      kpis: makeKpis(),
      themeId,
      onChangeTheme: () => {},
    }),
  );
}

describe('N-16 compact dashboard header & slim KPI strip', () => {
  it('collapses capital inputs by default, removes duplicate Tier 2 strip, and retains all KPIs & themes', () => {
    const html = renderHeader();

    expect(html).toContain('fp-top-deck');
    // Duplicate Tier 2 bottom card row is gone
    expect(html).not.toContain('امید ریاضی ترید');

    // Capital & simulation controls are tucked behind compact summary button by default
    expect(html).toContain('سرمایه و مدل:');
    expect(html).not.toContain('سواپ خرید ($/لات/شب):');
    expect(html).toContain('خروجی CSV');
    expect(html).toContain('data-testid="toggle-kpi-strip-btn"');

    // All 4 themes remain selectable in top utility bar
    for (const t of DASHBOARD_THEMES) {
      expect(html).toContain(`تم ${t.shortFa}`);
    }

    // All 6 compact Hero KPI tiles & secondary stats remain visible
    expect(html).toContain('سود خالص');
    expect(html).toContain('معاملات');
    expect(html).toContain('بالانس نهایی');
    expect(html).toContain('حداکثر افت (DD)');
    expect(html).toContain('شناور (Eq):');
    expect(html).toContain('$510 (4.8%)');
    expect(html).toContain('پرافیت فاکتور');
    expect(html).toContain('وین‌ریت');
    expect(html).toContain('0.45R');
    expect(html).toContain('3 / 1.2');
  });

  it('expands capital drawer when localStorage preference is open and uses compact main padding', () => {
    const store = new Map<string, string>([[LS_CAPITAL_DRAWER_OPEN_KEY, 'true']]);
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };

    const html = renderHeader('dracula');
    expect(html).toContain('بالانس ($):');
    expect(html).toContain('سواپ خرید ($/لات/شب):');

    const appSrc = rawDashboardSources['../dashboard/FlagProDashboardApp.tsx'];
    expect(appSrc).toBeDefined();
    expect(appSrc).toContain('p-2.5 space-y-2');
    expect(appSrc).not.toContain('p-3.5 space-y-3');
  });
});
