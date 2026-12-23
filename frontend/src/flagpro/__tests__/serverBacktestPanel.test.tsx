// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backtestApi } from '../backtest/backtestApi';
import { BacktestPanel } from '../dashboard/BacktestPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushTicks(n = 6) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }
}

describe('N-48 BacktestPanel server execution reconnect', () => {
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
    vi.restoreAllMocks();
  });

  const runningStatus = {
    running: true,
    runId: 'r_bg_1',
    symbol: 'XAUUSD',
    status: 'running' as const,
    startedAtMs: Date.now() - 5000,
    stoppingMode: null,
    error: '',
    chunkProgress: {
      chunkIdx: 2,
      chunksDone: 2,
      chunksTotal: 4,
      overallPct: 45,
      stage: 'running' as const,
      stageFa: 'در حال پردازش تکه ۳ از ۴...',
      completedUntilMs: 1710000000000,
      savedTradesCount: 320,
    },
  };

  function stubBaseApis() {
    vi.spyOn(backtestApi, 'coverage').mockResolvedValue({
      symbol: 'XAUUSD',
      firstMs: 1704067200000,
      lastMs: 1735689600000,
      bars: 10000,
      days: [],
    });
    vi.spyOn(backtestApi, 'importStatus').mockResolvedValue({
      running: false,
      progressPct: 0,
      symbol: '',
      completedDays: 0,
      totalDays: 0,
      barsImported: 0,
      message: '',
      error: '',
    });
    vi.spyOn(backtestApi, 'listPresets').mockResolvedValue([]);
    vi.spyOn(backtestApi, 'inventory').mockResolvedValue([]);
  }

  async function renderPanel() {
    await act(async () => {
      root!.render(
        <BacktestPanel
          defaultSymbol="XAUUSD"
          storedRuns={[]}
          activeRunId={null}
          onSymbolChange={() => {}}
          onSelectRun={() => {}}
          onRunsChanged={async () => {}}
          onNotify={() => {}}
        />
      );
    });
    await flushTicks(8);
  }

  it('auto-attaches to running backend execution on mount and wires Pause', async () => {
    stubBaseApis();
    const statusSpy = vi.spyOn(backtestApi, 'getServerRunProgress').mockResolvedValue(runningStatus);
    const pauseSpy = vi.spyOn(backtestApi, 'pauseServerRun').mockResolvedValue({ ok: true });

    await renderPanel();

    expect(statusSpy).toHaveBeenCalled();
    expect(container.textContent).toContain('45%');
    expect(container.textContent).toContain('در حال پردازش تکه ۳ از ۴');

    const pauseBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('توقف موقت') || b.textContent?.includes('Pause')
    );
    expect(pauseBtn).toBeTruthy();
    await act(async () => {
      pauseBtn!.click();
    });
    expect(pauseSpy).toHaveBeenCalledTimes(1);
  });

  it('auto-attaches and enforces two-stage Cancel hitting cancelServerRun on second click', async () => {
    stubBaseApis();
    vi.spyOn(backtestApi, 'getServerRunProgress').mockResolvedValue(runningStatus);
    const cancelSpy = vi.spyOn(backtestApi, 'cancelServerRun').mockResolvedValue({ ok: true });

    await renderPanel();

    const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('لغو')
    );
    expect(cancelBtn).toBeTruthy();
    // Stage 1 arms confirmation without calling cancel yet
    await act(async () => {
      cancelBtn!.click();
    });
    expect(cancelSpy).toHaveBeenCalledTimes(0);
    // Stage 2 actually cancels
    await act(async () => {
      cancelBtn!.click();
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });
});
