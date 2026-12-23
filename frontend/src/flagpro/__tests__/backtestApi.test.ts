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
        status: 'completed',
        completedUntilMs: 20,
        chunkDays: 0,
        chunksDone: 0,
        chunksTotal: 0,
        updatedAtMs: 0,
      },
    ]);
  });

  it('startRun, saveRunChunk, finalizeRun, and setRunStatus post snake_case payloads to chunked endpoints', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });
      if (url.endsWith('/runs/start')) {
        return new Response(
          JSON.stringify({
            id: 'r_chk',
            symbol: 'EURUSD',
            from_ms: 100,
            to_ms: 1000,
            step_sec: 60,
            spread_pips: 0.8,
            htf_alignment: 'ny_close',
            trades_count: 0,
            created_at_ms: 500,
            meta: {},
            status: 'running',
            completed_until_ms: 100,
            chunk_days: 14,
            chunks_done: 0,
            chunks_total: 3,
            updated_at_ms: 500,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/chunks')) {
        return new Response(
          JSON.stringify({ saved: true, chunks_done: 1, completed_until_ms: 400, trades_count: 5 }),
          { status: 200 },
        );
      }
      if (url.endsWith('/status')) {
        return new Response(
          JSON.stringify({ id: 'r_chk', status: 'paused', spread_pips: 0.8, completed_until_ms: 400 }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ finalized: true, trades_count: 5, to_ms: 400 }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const started = await backtestApi.startRun({
      id: 'r_chk',
      symbol: 'EURUSD',
      fromMs: 100,
      toMs: 1000,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      chunkDays: 14,
      chunksTotal: 3,
      meta: { settings: {} },
    });
    expect(started.status).toBe('running');
    expect(started.chunksTotal).toBe(3);

    const chk = await backtestApi.saveRunChunk('r_chk', {
      chunkIdx: 0,
      fromMs: 100,
      toMs: 400,
      trades: [],
      metaPatch: { htfCarry: {} },
    });
    expect(chk).toEqual({
      saved: true,
      chunksDone: 1,
      completedUntilMs: 400,
      tradesCount: 5,
    });

    await backtestApi.setRunStatus('r_chk', 'paused', { reason: 'user' });
    const fin = await backtestApi.finalizeRun('r_chk', { earlyFinalize: true });
    expect(fin).toEqual({ finalized: true, tradesCount: 5, toMs: 400 });

    expect(calls[0].url).toMatch(/\/runs\/start$/);
    expect(calls[0].body.chunk_days).toBe(14);
    expect(calls[1].url).toMatch(/\/runs\/r_chk\/chunks$/);
    expect(calls[1].body.chunk_idx).toBe(0);
    expect(calls[2].url).toMatch(/\/runs\/r_chk\/status$/);
    expect(calls[2].body.status).toBe('paused');
    expect(calls[3].url).toMatch(/\/runs\/r_chk\/finalize$/);
    expect(calls[3].body.early_finalize).toBe(true);
  });

  it('a non-2xx response rejects with the status in the message', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response('Missing run', { status: 404 });
    }) as unknown as typeof fetch;

    await expect(backtestApi.getRun('nope')).rejects.toThrow(/404/);
  });

  it('retries transient network TypeError (e.g. stale keep-alive fetch failed) but does not retry HTTP errors or aborts', async () => {
    let attempts = 0;
    globalThis.fetch = vi.fn(async () => {
      attempts++;
      if (attempts < 3) {
        throw new TypeError('fetch failed');
      }
      return new Response(
        JSON.stringify({ saved: true, chunks_done: 10, completed_until_ms: 999, trades_count: 50 }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const saved = await backtestApi.saveRunChunk('r_retry', {
      chunkIdx: 9,
      fromMs: 100,
      toMs: 999,
      trades: [],
    });
    expect(attempts).toBe(3);
    expect(saved.chunksDone).toBe(10);

    // Aborted signal must not retry
    const ac = new AbortController();
    let abortAttempts = 0;
    globalThis.fetch = vi.fn(async () => {
      abortAttempts++;
      ac.abort();
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(backtestApi.loadM1('EURUSD', 0, 60_000, undefined, ac.signal)).rejects.toThrow();
    expect(abortAttempts).toBe(1);
  });

  it('getRun loads paginated trades in order with progress updates', async () => {
    const calls: string[] = [];
    const baseSummary = {
      id: 'run_big',
      symbol: 'XAUUSD',
      from_ms: 100,
      to_ms: 1000,
      step_sec: 60,
      spread_pips: 0.8,
      htf_alignment: 'ny_close',
      trades_count: 5,
      created_at_ms: 500,
      meta: {},
      status: 'completed',
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/trades/pages')) {
        return new Response(
          JSON.stringify({
            run_id: 'run_big',
            total_trades: 5,
            total_pages: 3,
            page_size: 2,
            cached: true,
            use_full_run: false,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/trades/page/0')) {
        await new Promise((r) => setTimeout(r, 15));
        return new Response(JSON.stringify([{ id: 't0' }, { id: 't1' }]), { status: 200 });
      }
      if (url.endsWith('/trades/page/1')) {
        return new Response(JSON.stringify([{ id: 't2' }, { id: 't3' }]), { status: 200 });
      }
      if (url.endsWith('/trades/page/2')) {
        return new Response(JSON.stringify([{ id: 't4' }]), { status: 200 });
      }
      if (url.includes('include_trades=false')) {
        return new Response(JSON.stringify({ ...baseSummary, trades: [] }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const progress: Array<[number, number, number]> = [];
    const run = await backtestApi.getRun('run_big', {
      includeCarry: false,
      onProgress: (loaded, total, pct) => progress.push([loaded, total, pct]),
    });

    expect(run.trades.map((t) => t.id)).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect(progress).toHaveLength(3);
    expect(progress[progress.length - 1]).toEqual([5, 5, 100]);
    expect(calls.some((u) => u.includes('/trades/pages'))).toBe(true);
  });

  it('getRun falls back to full endpoint when use_full_run is true or pages endpoint is 404', async () => {
    const baseSummary = {
      id: 'run_inc',
      symbol: 'EURUSD',
      from_ms: 100,
      to_ms: 1000,
      step_sec: 60,
      spread_pips: 0.8,
      htf_alignment: 'ny_close',
      trades_count: 1,
      created_at_ms: 500,
      meta: {},
      status: 'running',
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/trades/pages')) {
        return new Response(
          JSON.stringify({
            run_id: 'run_inc',
            total_trades: 1,
            total_pages: 0,
            page_size: 5000,
            cached: false,
            use_full_run: true,
          }),
          { status: 200 },
        );
      }
      if (url.includes('include_trades=false')) {
        return new Response(JSON.stringify({ ...baseSummary, trades: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ...baseSummary, trades: [{ id: 't_inc' }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const run = await backtestApi.getRun('run_inc', { includeCarry: false });
    expect(run.trades.map((t) => t.id)).toEqual(['t_inc']);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/trades/pages')) {
        return new Response('Not found', { status: 404 });
      }
      if (url.includes('include_trades=false')) {
        return new Response(JSON.stringify({ ...baseSummary, trades: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ...baseSummary, trades: [{ id: 't_old' }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const oldRun = await backtestApi.getRun('run_inc', { includeCarry: false });
    expect(oldRun.trades.map((t) => t.id)).toEqual(['t_old']);
  });
});
