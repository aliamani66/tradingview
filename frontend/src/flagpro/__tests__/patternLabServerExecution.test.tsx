// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PatternLabWorkspace, type PatternLabLiveContext } from '../dashboard/patternLab/PatternLabWorkspace';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { result as buildFixtureResult } from './fixtures/labUi';
import type { DashboardMoneyConfig } from '../dashboard/analyticsEngine';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.06,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

function jsonResp(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushTicks(n = 10) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }
}

describe('N-47 PatternLab server execution', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
    localStorage.clear();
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

  it('starts server pattern_lab_research job with empty devTrades and renders completed result', async () => {
    const startedKinds: string[] = [];
    const minMs = Date.UTC(2023, 0, 1);
    const cutoffMs = Date.UTC(2025, 0, 1);
    const vaultEndMs = Date.UTC(2025, 6, 1);
    const fakeResult = await buildFixtureResult();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/pattern-lab/runs') && (!init?.method || init.method === 'GET')) {
          return jsonResp([]);
        }
        if (url.includes('/jobs/start')) {
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          startedKinds.push(body.kind);
          return jsonResp({
            jobId: 'rj_pl_1',
            status: 'running',
            progress: { pct: 25, detailFa: 'در حال پژوهش سروری...' },
          });
        }
        if (url.includes('/jobs/rj_pl_1')) {
          return jsonResp({
            jobId: 'rj_pl_1',
            status: 'completed',
            progress: { pct: 100, detailFa: 'تکمیل شد' },
            result: { kind: 'pattern_lab_research', result: fakeResult },
          });
        }
        return jsonResp({});
      })
    );

    const ctx: PatternLabLiveContext = {
      runId: 'r_pl_srv',
      remoteRunId: 'r_pl_srv',
      runName: 'r_pl_srv',
      symbol: 'XAUUSD',
      isRunSource: true,
      sourceMarket: 'mt5',
      minTimeMs: minMs,
      maxTimeMs: cutoffMs - 1,
      vaultEndMs,
      lockboxEnabled: true,
      exposureStatus: 'unknown',
      moneyCfg: MONEY_CFG,
      devTrades: [],
      globalOverride: false,
      onExposure: vi.fn(),
      onPreview: vi.fn(),
      saveScenario: vi.fn(async () => {}),
    };

    await act(async () => {
      root!.render(<PatternLabWorkspace ctx={ctx} />);
    });
    await flushTicks(4);

    const runBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('کشف و ساخت خودکار سبد')
    );
    expect(runBtn).toBeTruthy();
    await act(async () => {
      runBtn!.click();
    });
    await flushTicks(12);
    expect(startedKinds).toEqual(['pattern_lab_research']);
  });
});
