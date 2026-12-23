// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlagProDashboardApp } from '../dashboard/FlagProDashboardApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResp(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushTicks(n = 6) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
}

describe('N-44 dashboard remote run mode', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;
  let requestedUrls: string[] = [];
  let journalPagesRequested: number[] = [];

  beforeEach(() => {
    requestedUrls = [];
    journalPagesRequested = [];
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    localStorage.setItem(
      'flagpro_dashboard_source_v1',
      JSON.stringify({ kind: 'run', runId: 'r_2y' })
    );
    localStorage.setItem('flagpro_dashboard_lockbox_v1', 'false');
    // Stub ResizeObserver & Canvas 2D for jsdom
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    HTMLCanvasElement.prototype.getContext = (() => ({
      clearRect: () => {},
      fillRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      fill: () => {},
      save: () => {},
      restore: () => {},
      setLineDash: () => {},
      fillText: () => {},
      measureText: () => ({ width: 20 }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      scale: () => {},
      setTransform: () => {},
      arc: () => {},
      closePath: () => {},
      rect: () => {},
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        requestedUrls.push(url);
        if (url.includes('/trades/page/') || url.includes('/trades/pages')) {
          throw new Error(`Forbidden raw page download in remote run mode: ${url}`);
        }
        if (url.includes('/api/backtest/runs/r_2y?') && !url.includes('include_trades=false')) {
          throw new Error(`Forbidden full run download in remote run mode: ${url}`);
        }
        if (url.endsWith('/api/backtest/runs/r_2y')) {
          throw new Error(`Forbidden full run download in remote run mode: ${url}`);
        }

        if (url.includes('/api/flagpro/symbols')) return jsonResp([]);
        if (url.includes('/api/flagpro/scenarios')) return jsonResp([]);
        if (url.includes('/api/flagpro/snapshot')) return jsonResp(null);
        if (url.endsWith('/api/backtest/runs')) {
          return jsonResp([
            {
              id: 'r_2y',
              symbol: 'XAUUSD',
              from_ms: 1704067200000,
              to_ms: 1735689600000,
              step_sec: 60,
              spread_pips: 1.0,
              htf_alignment: 'ny_close',
              trades_count: 25000,
              created_at_ms: 1735689600000,
              status: 'completed',
              meta: { digits: 2, pointSize: 0.01, pipSize: 0.1 },
            },
          ]);
        }
        if (url.includes('/api/backtest/runs/r_2y?')) {
          return jsonResp({
            id: 'r_2y',
            symbol: 'XAUUSD',
            from_ms: 1704067200000,
            to_ms: 1735689600000,
            step_sec: 60,
            spread_pips: 1.0,
            htf_alignment: 'ny_close',
            trades_count: 25000,
            created_at_ms: 1735689600000,
            status: 'completed',
            meta: { digits: 2, pointSize: 0.01, pipSize: 0.1 },
          });
        }
        if (url.includes('/analytics/overview')) {
          return jsonResp({
            symbol: 'XAUUSD',
            digits: 2,
            pointSize: 0.01,
            pipSize: 0.1,
            minTimeMs: 1704067200000,
            maxTimeMs: 1735689600000,
            rawMinTimeMs: 1704067200000,
            rawMaxTimeMs: 1735689600000,
            activeSettings: null,
            rawPoolCount: 25000,
            unmaskedRawPoolCount: 25000,
            activeSetupsCount: 4321,
            activeRunSpanInfo: null,
            kpis: {
              startingBalance: 200,
              finalBalance: 14567,
              peakBalance: 15000,
              netProfit: 14367,
              netProfitPct: 7183.5,
              grossProfit: 20000,
              grossLoss: 5633,
              profitFactor: 3.55,
              maxDdMoney: 500,
              maxDdPct: 3.3,
              maxEquityDdMoney: 600,
              maxEquityDdPct: 4.1,
              totalTrades: 4321,
              wins: 2800,
              losses: 1521,
              breakevenTrades: 0,
              closedTrades: 4321,
              openTrades: 0,
              winRate: 64.8,
              avgTradeMoney: 3.32,
              avgTradeR: 0.42,
              totalNetR: 1814.8,
              maxConcurrent: 3,
              avgConcurrent: 1.2,
              maxConsecLosses: 5,
              maxConsecWins: 11,
            },
            curve: [
              {
                index: 0,
                timestampMs: 1704067200000,
                balance: 200,
                hwm: 200,
                ddMoney: 0,
                ddPct: 0,
                floatingEquity: 200,
                equityHwm: 200,
                equityDdMoney: 0,
                equityDdPct: 0,
                tradeMaeMoney: 0,
                tradeMaeR: 0,
                netMoney: 0,
                effectiveR: 0,
                concurrentOpen: 0,
                trade: null,
              },
            ],
            stagnationStats: {
              maxStagnationDays: 12,
              activeMonths: 12,
              profitableMonths: 10,
              totalMonths: 12,
              profitableMonthsPct: 83.3,
              monthlyCells: [],
            },
            equityDateSpan: { start: '2024-01-01', end: '2025-01-01' },
            lockboxReport: null,
          });
        }
        if (url.includes('/analytics/tab')) {
          return jsonResp({
            tab: 'kings',
            rawCount: 25000,
            activeCount: 4321,
            tfSummary: [
              {
                tfTag: 'M5',
                total: 4321,
                open: 0,
                wins: 2800,
                losses: 1521,
                winRate: 64.8,
                profitFactor: 3.55,
                netMoney: 14367,
                sumR: 1814.8,
              },
            ],
            nodeTypeRows: [
              {
                key: 'M5 ▲ RemoteOriginZone',
                tfTag: 'M5',
                total: 4321,
                open: 0,
                wins: 2800,
                losses: 1521,
                winRate: 64.8,
                profitFactor: 3.55,
                netMoney: 14367,
                avgR: 0.42,
                lowSample: false,
                first: null,
                last: null,
                tp1Pct: 60,
                tp2Pct: 40,
                tp3Pct: 25,
                tp4Pct: 15,
                tp5Pct: 10,
                tp6Pct: 5,
                avgMfeR: 2.1,
                maxMfeR: 8.5,
                bestExitModel: 'scale_out_be',
                bestExitShortLabel: 'پلکانی ۶ پله',
                activeWeeks: 40,
                profitableWeeks: 30,
                totalWeeks: 52,
                worstWeekMoney: -120,
                profitableWeeksPct: 75,
                zoneDdPct: 4.1,
                riskClass: 'low',
              },
            ],
            mouthDpRows: [],
          });
        }
        if (url.includes('/analytics/journal')) {
          const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
          const page = Number(parsedBody.page ?? 0);
          journalPagesRequested.push(page);
          return jsonResp({
            rows: [
              {
                setup: {
                  id: `jt_${page}`,
                  boxId: `b_${page}`,
                  nodeName: `M5 ▲ RemoteJournalRow_P${page}`,
                  nodeTypeKey: `M5 ▲ RemoteJournalRow_P${page}`,
                  conciseRole: 'Flag-BU',
                  roleTag: 'Flag-BU',
                  tf: '5m',
                  tfTag: 'M5',
                  isBuy: true,
                  entryTimeMs: 1704067200000 + page * 86_400_000,
                  entryPrice: 2050,
                  slPrice: 2048,
                  risk: 2,
                  riskPips: 20,
                  hitTP: 2,
                  isClosed: true,
                  exitTimeMs: 1704070800000 + page * 86_400_000,
                  realizedR: 2,
                  scaleOutAvgR: 2,
                },
                effectiveR: 2,
                riskPips: 20,
                riskMoney: 100,
                grossMoney: 200,
                commissionMoney: 3,
                netMoney: 197,
                isWin: true,
                hitTP: 2,
                outcomeLabel: 'Win_1:2',
                isClosed: true,
              },
            ],
            page,
            pageSize: 100,
            totalPages: 3,
            totals: { count: 250, sumR: 120.5, netMoney: 14367 },
            availableRuleLabels: [],
          });
        }
        if (url.includes('/analytics/analyzer')) {
          return jsonResp({
            baseReport: {
              totalClosed: 4321,
              overallWinRate: 64.8,
              overallPf: 3.55,
              overallNetMoney: 14367,
              allTimeframes: [],
              hourlySummary: [],
              directionSummary: [],
              recommendedZones: [],
              avoidZones: [],
              rareExactSetups: [],
              bigMoverZones: [],
              whatIfRecommended: { trades: 1200, winRate: 70, profitFactor: 4.1, netMoney: 16000 },
              plainSummaryText: 'remote analyzer',
            },
            filteredReport: {
              totalClosed: 4321,
              overallWinRate: 64.8,
              overallPf: 3.55,
              overallNetMoney: 14367,
              allTimeframes: [],
              hourlySummary: [],
              directionSummary: [],
              recommendedZones: [],
              avoidZones: [],
              rareExactSetups: [],
              bigMoverZones: [],
              whatIfRecommended: { trades: 1200, winRate: 70, profitFactor: 4.1, netMoney: 16000 },
              plainSummaryText: 'remote analyzer',
            },
            baseKpis: {
              startingBalance: 200, finalBalance: 14567, peakBalance: 15000, netProfit: 14367,
              netProfitPct: 7183.5, grossProfit: 20000, grossLoss: 5633, profitFactor: 3.55,
              maxDdMoney: 500, maxDdPct: 3.3, maxEquityDdMoney: 600, maxEquityDdPct: 4.1,
              totalTrades: 4321, wins: 2800, losses: 1521, breakevenTrades: 0, closedTrades: 4321,
              openTrades: 0, winRate: 64.8, avgTradeMoney: 3.32, avgTradeR: 0.42, totalNetR: 1814.8,
              maxConcurrent: 3, avgConcurrent: 1.2, maxConsecLosses: 5, maxConsecWins: 11,
            },
            filteredKpis: {
              startingBalance: 200, finalBalance: 14567, peakBalance: 15000, netProfit: 14367,
              netProfitPct: 7183.5, grossProfit: 20000, grossLoss: 5633, profitFactor: 3.55,
              maxDdMoney: 500, maxDdPct: 3.3, maxEquityDdMoney: 600, maxEquityDdPct: 4.1,
              totalTrades: 4321, wins: 2800, losses: 1521, breakevenTrades: 0, closedTrades: 4321,
              openTrades: 0, winRate: 64.8, avgTradeMoney: 3.32, avgTradeR: 0.42, totalNetR: 1814.8,
              maxConcurrent: 3, avgConcurrent: 1.2, maxConsecLosses: 5, maxConsecWins: 11,
            },
            baseCurve: [],
            filteredCurve: [],
            rawCount: 4321,
          });
        }
        return jsonResp({});
      })
    );

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it('loads overview, kings tab, and paginated journal from server without downloading raw trades', async () => {
    await act(async () => {
      root!.render(<FlagProDashboardApp />);
    });
    await flushTicks(10);

    // Switch to Kings tab
    const buttons = () => Array.from(container.querySelectorAll('button'));
    const kingsBtn = buttons().find((b) => b.textContent?.includes('تحلیل گره‌ها'));
    expect(kingsBtn).toBeTruthy();
    await act(async () => {
      kingsBtn!.click();
    });
    await flushTicks(10);
    expect(container.textContent).toContain('RemoteOriginZone');
    expect(container.textContent).toContain('4321');
    expect(container.textContent).toContain('$14367');

    // Switch to Journal tab and paginate
    const journalBtn = buttons().find((b) => b.textContent?.includes('ژورنال جامع معاملات'));
    expect(journalBtn).toBeTruthy();
    await act(async () => {
      journalBtn!.click();
    });
    await flushTicks(10);
    expect(container.textContent).toContain('RemoteJournalRow_P0');
    expect(container.textContent).toContain('صفحه 1 از 3');

    const nextPageBtn = buttons().find((b) => b.textContent?.includes('صفحه بعد'));
    expect(nextPageBtn).toBeTruthy();
    await act(async () => {
      nextPageBtn!.click();
    });
    await flushTicks(10);
    expect(journalPagesRequested).toContain(1);
    expect(container.textContent).toContain('RemoteJournalRow_P1');

    // Switch to Equity tab
    const equityBtn = buttons().find((b) => b.textContent?.includes('نمودار رشد'));
    expect(equityBtn).toBeTruthy();
    await act(async () => {
      equityBtn!.click();
    });
    await flushTicks(8);

    // Assert zero forbidden raw-trade downloads occurred
    expect(requestedUrls.some((u) => u.includes('/trades/page/'))).toBe(false);
    expect(requestedUrls.some((u) => u.includes('/analytics/overview'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/analytics/tab'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/analytics/journal'))).toBe(true);
  });
});
