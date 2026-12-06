import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AntiSlFilterId, PortfolioKpis } from '../dashboard/analyticsEngine';
import { DashboardHeaderKpis } from '../dashboard/DashboardHeaderKpis';
import { formatWholeDollar, roundWholeDollar } from '../dashboard/dashboardFormat';

describe('dashboardFormat — whole-dollar formatting (no cents)', () => {
  it('rounds dollar figures to nearest integer and avoids -0', () => {
    expect(roundWholeDollar(2031.44)).toBe(2031);
    expect(roundWholeDollar(-876.72)).toBe(-877);
    expect(Object.is(roundWholeDollar(-0.2), -0)).toBe(false);
    expect(roundWholeDollar(-0.2)).toBe(0);
    expect(roundWholeDollar(null)).toBe(0);
  });

  it('formats signed and unsigned whole dollar strings cleanly', () => {
    expect(formatWholeDollar(2031.44, { signed: true })).toBe('+$2031');
    expect(formatWholeDollar(-876.72, { signed: true })).toBe('-$877');
    expect(formatWholeDollar(-0.2, { signed: true })).toBe('+$0');
    expect(formatWholeDollar(2131.44)).toBe('$2131');
    expect(formatWholeDollar(-776.72)).toBe('-$777');
    expect(formatWholeDollar(80.25)).toBe('$80');
    expect(formatWholeDollar(120.5)).toBe('$121');
    expect(formatWholeDollar(undefined, { fallback: '—' })).toBe('—');
  });

  it('shows maxEquityDdMoney in whole dollars alongside maxEquityDdPct in the Max Drawdown KPI tile', () => {
    const kpis: PortfolioKpis = {
      startingBalance: 200,
      finalBalance: 350,
      peakBalance: 380,
      netProfit: 150,
      netProfitPct: 75,
      grossProfit: 220,
      grossLoss: 70,
      profitFactor: 3.14,
      maxDdMoney: 22.4,
      maxDdPct: 6.1,
      maxEquityDdMoney: 34.7,
      maxEquityDdPct: 9.8,
      totalTrades: 10,
      wins: 7,
      losses: 3,
      breakevenTrades: 0,
      closedTrades: 10,
      openTrades: 0,
      winRate: 70,
      avgTradeMoney: 15,
      avgTradeR: 0.5,
      totalNetR: 5,
      maxConcurrent: 2,
      avgConcurrent: 1.2,
      maxConsecLosses: 1,
      maxConsecWins: 4,
    };
    const html = renderToStaticMarkup(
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
        rawPoolCount: 10,
        activeSetupsCount: 10,
        onReloadFromDb: () => {},
        analyzerFilter: null,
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
        kpis,
        themeId: 'dashdark_x',
        onChangeTheme: () => {},
      })
    );
    expect(html).toContain('fp-top-deck');
    expect(html).toContain('شناور (Eq):');
    expect(html).toContain('$35 (9.8%)');
  });
});
