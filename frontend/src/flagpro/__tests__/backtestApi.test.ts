import { afterEach, describe, expect, it, vi } from 'vitest';
import { backtestApi, CoverageInfo, findDataGaps } from '../backtest/backtestApi';
import { BacktestRunResult } from '../backtest/runner';
import {
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
  vi.restoreAllMocks();
});

describe('backtestApi client and findDataGaps', () => {
  it('loadM1 follows pagination until next_from_ms is null', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('from_ms=1000')) {
        return new Response(
          JSON.stringify({
            candles: [
              { timestamp: 1000, open: 1, high: 2, low: 1, close: 2, volume: 10 },
              { timestamp: 61000, open: 2, high: 3, low: 2, close: 3, volume: 10 },
            ],
            next_from_ms: 121000,
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          candles: [
            { timestamp: 121000, open: 3, high: 4, low: 3, close: 4, volume: 10 },
          ],
          next_from_ms: null,
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const progress: number[] = [];
    const candles = await backtestApi.loadM1('XAUUSD', 1000, 300000, (n) => progress.push(n));
    expect(calls).toHaveLength(2);
    expect(candles).toHaveLength(3);
    expect(progress).toEqual([2, 3]);
  });

  it('findDataGaps flags an empty weekday and a thin weekday, not a Saturday', () => {
    // 2026-01-05 is Monday, 06 Tue, 07 Wed, 08 Thu, 09 Fri, 10 Sat, 11 Sun
    const cov: CoverageInfo = {
      symbol: 'XAUUSD',
      firstMs: Date.UTC(2026, 0, 5),
      lastMs: Date.UTC(2026, 0, 12),
      bars: 4600,
      days: [
        { day: '2026-01-05', bars: 1400 }, // Mon normal
        { day: '2026-01-06', bars: 1380 }, // Tue normal
        // 2026-01-07 Wed missing (0 bars) -> gap!
        { day: '2026-01-08', bars: 400 }, // Thu thin (< 60% of 1380) -> gap!
        { day: '2026-01-09', bars: 1420 }, // Fri normal
        // 2026-01-10 Sat (0 bars) -> ignored!
        { day: '2026-01-11', bars: 120 }, // Sun -> ignored!
      ],
    };
    const gaps = findDataGaps(cov, Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 12));
    expect(gaps).toEqual([
      { day: '2026-01-07', bars: 0, expected: 1380 },
      { day: '2026-01-08', bars: 400, expected: 1380 },
    ]);
  });

  it('findDataGaps returns [] for an even range', () => {
    const cov: CoverageInfo = {
      symbol: 'XAUUSD',
      firstMs: Date.UTC(2026, 0, 5),
      lastMs: Date.UTC(2026, 0, 10),
      bars: 7000,
      days: [
        { day: '2026-01-05', bars: 1400 },
        { day: '2026-01-06', bars: 1390 },
        { day: '2026-01-07', bars: 1410 },
        { day: '2026-01-08', bars: 1400 },
        { day: '2026-01-09', bars: 1320 },
      ],
    };
    expect(findDataGaps(cov, Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 10))).toEqual([]);
  });

  it('saveRun posts spec fields, meta and trades', async () => {
    let postedBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      postedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ saved: true, id: 'run_1' }), { status: 200 });
    }) as unknown as typeof fetch;

    const result: BacktestRunResult = {
      spec: {
        id: 'run_1',
        symbol: 'XAUUSD',
        fromMs: 1000,
        toMs: 2000,
        stepSec: 60,
        spreadPips: 0.8,
        htfAlignment: 'ny_close',
        warmupMs: DEFAULT_WARMUP_MS,
        runoffMs: DEFAULT_RUNOFF_MS,
        pointSize: 0.01,
        digits: 2,
        settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS),
      },
      trades: [{ id: 'bt_1' } as BacktestRunResult['trades'][number]],
      stats: { steps: 10, nodes: 5, trades: 1, openTrades: 0, elapsedMs: 120 },
    };

    await backtestApi.saveRun(result, {
      gapsAccepted: [{ day: '2026-01-07', bars: 0, expected: 1380 }],
    });

    expect(postedBody).not.toBeNull();
    expect(postedBody!.id).toBe('run_1');
    expect(postedBody!.symbol).toBe('XAUUSD');
    expect(postedBody!.from_ms).toBe(1000);
    expect(postedBody!.to_ms).toBe(2000);
    expect(postedBody!.step_sec).toBe(60);
    expect(postedBody!.spread_pips).toBe(0.8);
    expect(postedBody!.htf_alignment).toBe('ny_close');
    expect((postedBody!.trades as unknown[]).length).toBe(1);
    expect((postedBody!.meta as Record<string, unknown>).gapsAccepted).toEqual([
      { day: '2026-01-07', bars: 0, expected: 1380 },
    ]);
  });

  it('maps snake_case responses to camelCase', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/import/status')) {
        return new Response(
          JSON.stringify({
            running: true,
            progress_pct: 42.5,
            symbol: 'XAUUSD',
            completed_days: 10,
            total_days: 24,
            bars_imported: 13800,
            message: 'Downloading...',
            error: '',
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify([
          {
            id: 'r1',
            symbol: 'XAUUSD',
            from_ms: 10,
            to_ms: 20,
            step_sec: 300,
            spread_pips: 1.2,
            htf_alignment: 'epoch',
            trades_count: 55,
            created_at_ms: 999,
            meta: { stats: { steps: 3 } },
          },
        ]),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const st = await backtestApi.importStatus();
    expect(st.progressPct).toBe(42.5);
    expect(st.completedDays).toBe(10);
    expect(st.totalDays).toBe(24);
    expect(st.barsImported).toBe(13800);

    const runs = await backtestApi.listRuns('XAUUSD');
    expect(runs).toEqual([
      {
        id: 'r1',
        symbol: 'XAUUSD',
        fromMs: 10,
        toMs: 20,
        stepSec: 300,
        spreadPips: 1.2,
        htfAlignment: 'epoch',
        tradesCount: 55,
        createdAtMs: 999,
        meta: { stats: { steps: 3 } },
      },
    ]);
  });

  it('a non-2xx response rejects with the status in the message', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response('Missing run', { status: 404 });
    }) as unknown as typeof fetch;

    await expect(backtestApi.getRun('nope')).rejects.toThrow(/404/);
  });
});
