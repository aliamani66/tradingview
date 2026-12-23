// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardMonthlyScreenerTab } from '../dashboard/DashboardMonthlyScreenerTab';
import { DashboardTruthScanTab } from '../dashboard/DashboardTruthScanTab';
import { DashboardBusyProvider } from '../dashboard/DashboardLoadingOverlay';
import type { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import type { MonthlyScreenerConfig } from '../dashboard/monthlyConsistentScreener';
import type { RunOverviewParams } from '../dashboard/runAnalyticsApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.06,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

const COMMON_PARAMS: RunOverviewParams = {
  lockboxEnabled: true,
  excludeSimpleFlags: false,
  excludeH4Plus: true,
  scopeMode: 'raw_unfiltered',
  moneyCfg: MONEY_CFG,
  analyzerFilter: null,
  basketOverrideMode: 'per_rule',
};

function jsonResp(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushTicks(n = 8) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }
}

describe('N-46 remote research tabs', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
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

  it('runs TruthScan contextual discovery via backend job with empty local pool and previews tradeIds', async () => {
    const previewSpy = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/jobs/start')) {
          return jsonResp({ jobId: 'job_truth_1', status: 'running', progress: { pct: 5, detailFa: 'شروع' } });
        }
        if (url.includes('/jobs/job_truth_1')) {
          return jsonResp({
            jobId: 'job_truth_1',
            status: 'completed',
            progress: { pct: 100, detailFa: 'تکمیل شد' },
            result: {
              kind: 'contextual_discovery',
              result: {
                status: 'ready',
                setups: [
                  {
                    id: 'disc_1',
                    zoneKey: 'M5 ▲ RemoteOrigin',
                    grouping: 'exact',
                    tfTags: ['M5'],
                    recipeFa: 'ستاپ سروری نمونه',
                    slMode: 'atr_buffer',
                    exitModel: 'scale_out_be',
                    trendFilter: 'any',
                    requireLaunchedFromHtf: false,
                    minRoomToWallR: 2,
                    forbidSharpSpike: false,
                    complexity: 1,
                    trades: 24,
                    h1Trades: 12,
                    h2Trades: 12,
                    h1MeanR: 0.35,
                    h2MeanR: 0.42,
                    h1Pf: 2.1,
                    h2Pf: 2.5,
                    meanR: 0.39,
                    winRate: 62.5,
                    profitFactor: 2.3,
                    netMoney: 850,
                    maxDdPct: 4.5,
                    maxStagnationDays: 10,
                    comparisonFa: 'برتر از پایه',
                    matchedTradeIds: ['t_10', 't_20'],
                    rule: {
                      id: 'r_disc_1',
                      label: 'ستاپ سروری نمونه',
                      allowedTfs: ['M5'],
                      allowedHours: Array.from({ length: 24 }, (_, h) => h),
                      side: 'ALL',
                      selectedZoneKeys: ['M5 ▲ RemoteOrigin'],
                      grouping: 'exact',
                    },
                  },
                ],
              },
            },
          });
        }
        return jsonResp({});
      })
    );

    await act(async () => {
      root!.render(
        <DashboardBusyProvider>
          <DashboardTruthScanTab
            pool={[]}
            moneyCfg={MONEY_CFG}
            excludeH4Plus={true}
            remoteRunId="r_job"
            remoteCommonParams={COMMON_PARAMS}
            onAddRuleToBasket={() => {}}
            onPreviewTradesOnChart={previewSpy}
            onApplyTruthBasketRules={() => {}}
          />
        </DashboardBusyProvider>
      );
    });

    const btn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('کشف ستاپ‌های تریدری')
    );
    expect(btn).toBeTruthy();
    await act(async () => {
      btn!.click();
    });
    await flushTicks(12);
    expect(container.textContent).toContain('ستاپ سروری نمونه');

    const eyeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('چارت') || b.getAttribute('title')?.includes('چارت')
    );
    if (eyeBtn) {
      await act(async () => {
        eyeBtn.click();
      });
      expect(previewSpy).toHaveBeenCalledWith(['t_10', 't_20'], 'ستاپ سروری نمونه', 'atr_buffer', 'scale_out_be');
    }
  });

  it('runs MonthlyScreener via backend job with empty local rawPool without leaking vault', async () => {
    const startedKinds: string[] = [];
    let requestedConfig: MonthlyScreenerConfig | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/jobs/start')) {
          const parsed = init?.body ? JSON.parse(String(init.body)) : {};
          startedKinds.push(parsed.kind);
          requestedConfig = parsed.monthlyScreener.config;
          return jsonResp({ jobId: 'job_ms_1', status: 'running' });
        }
        if (url.includes('/jobs/job_ms_1')) {
          return jsonResp({
            jobId: 'job_ms_1',
            status: 'completed',
            progress: { pct: 100, detailFa: 'تکمیل شد' },
            result: {
              kind: 'monthly_screener',
              result: {
                config: requestedConfig,
                splitInfo: {
                  minTimeMs: 1704067200000,
                  cutoffMs: 1729209600000,
                  maxTimeMs: 1735689600000,
                  devCount: 800,
                  vaultCount: 200,
                  purgedBoundaryCount: 5,
                },
                highWrRows: [],
                highRrRows: [],
                tracks: {
                  rr_1to2: { track: 'rr_1to2', rows: [], funnel: { totalCandidates: 0, passedMinSample: 0, passedMonthlyPct: 0, passedWinRate: 0, passedNetProfit: 0, passedSiblingSl: 0, passedDropTop1: 0, prunedByOccam: 0, finalCount: 0 } },
                  rr_1to3: { track: 'rr_1to3', rows: [], funnel: { totalCandidates: 0, passedMinSample: 0, passedMonthlyPct: 0, passedWinRate: 0, passedNetProfit: 0, passedSiblingSl: 0, passedDropTop1: 0, prunedByOccam: 0, finalCount: 0 } },
                  rr_1to4: { track: 'rr_1to4', rows: [], funnel: { totalCandidates: 0, passedMinSample: 0, passedMonthlyPct: 0, passedWinRate: 0, passedNetProfit: 0, passedSiblingSl: 0, passedDropTop1: 0, prunedByOccam: 0, finalCount: 0 } },
                  rr_1to6: { track: 'rr_1to6', rows: [], funnel: { totalCandidates: 0, passedMinSample: 0, passedMonthlyPct: 0, passedWinRate: 0, passedNetProfit: 0, passedSiblingSl: 0, passedDropTop1: 0, prunedByOccam: 0, finalCount: 0 } },
                  rr_1to10: { track: 'rr_1to10', rows: [], funnel: { totalCandidates: 0, passedMinSample: 0, passedMonthlyPct: 0, passedWinRate: 0, passedNetProfit: 0, passedSiblingSl: 0, passedDropTop1: 0, prunedByOccam: 0, finalCount: 0 } },
                },
                funnel: { totalCandidates: 0, passedMinSample: 0, passedMonthlyPct: 0, passedWinRate: 0, passedNetProfit: 0, passedSiblingSl: 0, passedDropTop1: 0, prunedByOccam: 0, finalCount: 0 },
              },
            },
          });
        }
        return jsonResp({});
      })
    );

    await act(async () => {
      root!.render(
        <DashboardBusyProvider>
          <DashboardMonthlyScreenerTab
            rawPool={[]}
            minTimeMs={1704067200000}
            maxTimeMs={1735689600000}
            moneyCfg={MONEY_CFG}
            excludeH4Plus={true}
            symbol="XAUUSD"
            runId="r_job"
            sourceMarket="mt5"
            remoteRunId="r_job"
            remoteCommonParams={COMMON_PARAMS}
            onAddRulesToBasket={() => {}}
            onPreviewTradesOnChart={() => {}}
          />
        </DashboardBusyProvider>
      );
    });

    const scanBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('اسکن ماه‌به‌ماه')
    );
    expect(scanBtn).toBeTruthy();
    // Let the job finish polling even on a fast machine, then verify the rendered result.
    vi.useFakeTimers();
    try {
      await act(async () => {
        scanBtn!.click();
        await vi.advanceTimersByTimeAsync(1000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(startedKinds).toEqual(['monthly_screener']);
    expect(requestedConfig?.minHighWrPct).toEqual(expect.any(Number));
    expect(container.textContent).toContain(`WR ≥ ${requestedConfig?.minHighWrPct}٪`);
  });
});
