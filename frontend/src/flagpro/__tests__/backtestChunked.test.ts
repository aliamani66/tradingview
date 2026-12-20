import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import { StoredRunSummary } from '../backtest/backtestApi';
import {
  runChunkedBacktest,
  splitDateChunks,
  stitchClientTrades,
} from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import { OpenTradeExtension } from '../backtest/runner';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { BacktestTrade } from '../backtest/tradePass';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

function makeSpec(fromMs: number, toMs: number): BacktestRunSpec {
  return {
    id: 'run_chunked_test',
    symbol: 'EURUSD',
    fromMs,
    toMs,
    stepSec: 60,
    spreadPips: 0.8,
    htfAlignment: 'ny_close',
    warmupMs: DEFAULT_WARMUP_MS,
    runoffMs: DEFAULT_RUNOFF_MS,
    pointSize: 0.0001,
    digits: 5,
    settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS),
  };
}

function makeFakeTrade(overrides: Partial<BacktestTrade> = {}): BacktestTrade {
  return {
    id: 'bt_1',
    boxId: 'b_1',
    boxName: 'B_1',
    roleTag: 'Flag-BU',
    conciseRole: 'Flag-BU',
    originSourceTfTag: '',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: 1000,
    confirmTimeMs: 2000,
    entryTimeMs: 3000,
    waitBarsToEntry: 1,
    entryPrice: 1.1,
    slPrice: 1.09,
    risk: 0.01,
    riskPips: 100,
    spreadPips: 0.8,
    tp1: 1.11,
    tp2: 1.12,
    tp3: 1.13,
    tp4: 1.14,
    tp1TimeMs: 0,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 0,
    isClosed: true,
    exitTimeMs: 4000,
    realizedR: 1,
    scaleOutAvgR: 0.25,
    smartScore: 50,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeKey: '5m|1|2',
    labelFirstSeenMs: 2000,
    isOpen: false,
    dpBreakDir: null,
    mouthBreakDir: null,
    mouthParentTfTag: '',
    color: '#00e676',
    slModes: {} as BacktestTrade['slModes'],
    boxGeometry: { t1Ms: 1000, t2Ms: 2000, top: 1.1, bottom: 1.095, confirmationTimeMs: 2000 },
    ...overrides,
  };
}

describe('chunkedRunner', () => {
  it('splitDateChunks splits 35 days into [14d, 14d, 7d] contiguous slices', () => {
    const fromMs = Date.UTC(2026, 0, 1);
    const toMs = fromMs + 35 * DAY_MS;
    const chunks = splitDateChunks(fromMs, toMs, 14, 60);

    expect(chunks).toEqual([
      { chunkIdx: 0, fromMs, toMs: fromMs + 14 * DAY_MS },
      { chunkIdx: 1, fromMs: fromMs + 14 * DAY_MS, toMs: fromMs + 28 * DAY_MS },
      { chunkIdx: 2, fromMs: fromMs + 28 * DAY_MS, toMs },
    ]);
  });

  it('stitchClientTrades keeps the earliest entry of a node and leaves out only trades flagged by runs stored before K-01', () => {
    const legacyOpen = makeFakeTrade({ nodeKey: 'legacy', isClosed: false, isOpen: true, boundaryTruncated: true });
    const closed = makeFakeTrade({ nodeKey: 'closed1', isClosed: true, isOpen: false });
    const laterDuplicate = makeFakeTrade({ nodeKey: 'closed1', entryTimeMs: 9999 });
    const keptOpen = makeFakeTrade({ nodeKey: 'still_open', isClosed: false, isOpen: true });

    const stitched = stitchClientTrades([[legacyOpen, closed], [laterDuplicate, keptOpen]]);

    expect(stitched.map((t) => t.nodeKey)).toEqual(['closed1', 'still_open']);
    expect(stitched[0].entryTimeMs).toBe(3000);
  });

  it('K-04: equal entryTimeMs trades are tie-broken by codepoint nodeKey order (not locale)', () => {
    const a = makeFakeTrade({ nodeKey: 'node_a', entryTimeMs: 5000 });
    const b = makeFakeTrade({ nodeKey: 'node_B', entryTimeMs: 5000 });

    const stitched = stitchClientTrades([[a, b]]);
    // codepoint: 'B'(66) < 'a'(97); localeCompare would put 'a' first
    expect(stitched.map((t) => t.nodeKey)).toEqual(['node_B', 'node_a']);
  });

  it('K-01: a trade still open at a chunk border is kept and followed further; the last chunk fetches nothing more', async () => {
    const fromMs = Date.UTC(2026, 0, 1);
    const toMs = fromMs + 390 * DAY_MS;
    const spec = makeSpec(fromMs, toMs);

    const savedChunks: Array<{ chunkIdx: number; trades: BacktestTrade[] }> = [];
    let storedMeta: Record<string, unknown> = {};
    const extendCalls: Array<OpenTradeExtension | undefined> = [];

    const summary = (): StoredRunSummary => ({
      id: spec.id,
      symbol: spec.symbol,
      fromMs,
      toMs,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 0,
      createdAtMs: 1,
      meta: storedMeta,
      status: 'running',
      completedUntilMs: fromMs,
      chunkDays: 180,
      chunksDone: 0,
      chunksTotal: 3,
      updatedAtMs: 1,
    });

    const apiMock = {
      startRun: vi.fn(async (p: { id: string; meta: Record<string, unknown> }) => {
        storedMeta = { ...p.meta };
        return summary();
      }),
      saveRunChunk: vi.fn(
        async (_runId: string, p: { chunkIdx: number; fromMs: number; toMs: number; trades: BacktestTrade[]; metaPatch?: Record<string, unknown> }) => {
          savedChunks.push({ chunkIdx: p.chunkIdx, trades: p.trades });
          if (p.metaPatch) storedMeta = { ...storedMeta, ...p.metaPatch };
          return {
            saved: true,
            chunksDone: savedChunks.length,
            completedUntilMs: p.toMs,
            tradesCount: savedChunks.reduce((acc, c) => acc + c.trades.length, 0),
          };
        },
      ),
      setRunStatus: vi.fn(async () => summary()),
      finalizeRun: vi.fn(async () => ({ finalized: true, tradesCount: 4, toMs })),
    };

    const loadM1Mock = vi.fn(async (_sym: string, f: number, t: number): Promise<Candle[]> => {
      return [{ timestamp: f, open: 1.1, high: 1.11, low: 1.09, close: 1.1, volume: 10 }];
    });

    const executeChunkMock = vi.fn(
      async ({ spec: cSpec, extend }: { spec: BacktestRunSpec; extend?: OpenTradeExtension }) => {
        extendCalls.push(extend);
        if (cSpec.fromMs === fromMs) {
          // First chunk: one closed trade and one that is still open after being followed.
          const more = await extend!.loadMore(
            cSpec.toMs + DEFAULT_RUNOFF_MS,
            cSpec.toMs + DEFAULT_RUNOFF_MS + DAY_MS,
          );
          expect(more).toHaveLength(1);
          return {
            spec: cSpec,
            trades: [
              makeFakeTrade({ nodeKey: 'n_closed', isClosed: true, isOpen: false }),
              makeFakeTrade({ nodeKey: 'n_open', isClosed: false, isOpen: true }),
            ],
            stats: { steps: 100, nodes: 1, trades: 2, openTrades: 1, elapsedMs: 10, boundaryOpenTrades: 1, boundaryStillOpenTrades: 1 },
          };
        }
        return {
          spec: cSpec,
          trades: [makeFakeTrade({ nodeKey: `n_${cSpec.fromMs}`, entryTimeMs: cSpec.fromMs + 60_000, isClosed: true, isOpen: false })],
          stats: { steps: 50, nodes: 1, trades: 1, openTrades: 0, elapsedMs: 5 },
        };
      },
    );

    const res = await runChunkedBacktest({
      spec,
      engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 180, interChunkCooldownMs: 0 },
      signal: new AbortController().signal,
      onProgress: () => {},
      loadM1: loadM1Mock,
      executeChunk: executeChunkMock,
      api: apiMock,
    });

    // The open trade is saved with its chunk, not flagged for removal.
    const openTrade = savedChunks[0].trades.find((t) => t.nodeKey === 'n_open')!;
    expect(openTrade.isOpen).toBe(true);
    expect(openTrade.boundaryTruncated).toBeUndefined();

    // Only the non-final chunk is allowed to fetch later candles, up to the run's data end.
    expect(extendCalls).toHaveLength(3);
    expect(extendCalls[0]).toBeDefined();
    expect(extendCalls[0]!.untilMs).toBe(toMs + DEFAULT_RUNOFF_MS);
    expect(extendCalls[2]).toBeUndefined();

    const stats = storedMeta.stats as Record<string, number>;
    expect(stats.trades).toBe(4);
    expect(stats.openTrades).toBe(1);
    expect(stats.nodes).toBe(3);
    expect(stats.boundaryOpenTrades).toBe(1);
    expect(stats.boundaryStillOpenTrades).toBe(1);
    expect(res.boundaryTradesCount).toBe(1);
    expect(res.boundaryStillOpenCount).toBe(1);
    expect(res.status).toBe('completed');
  });

  it('pausing during chunk 1 preserves chunk 0 in SQLite, sets paused status, and resumes seamlessly', async () => {
    const fromMs = Date.UTC(2026, 0, 1);
    const toMs = fromMs + 28 * DAY_MS;
    const spec = makeSpec(fromMs, toMs);

    const savedChunks: Array<{ chunkIdx: number; fromMs: number; toMs: number; trades: BacktestTrade[]; htfCarry?: unknown }> = [];
    let currentStatus = 'running';
    let finalizedCalled = false;
    let storedMeta: Record<string, unknown> = {};

    const apiMock = {
      startRun: vi.fn(async (p: { id: string; meta: Record<string, unknown> }) => {
        storedMeta = { ...p.meta };
        currentStatus = 'running';
        return {
          id: p.id,
          symbol: spec.symbol,
          fromMs,
          toMs,
          stepSec: 60,
          spreadPips: 0.8,
          htfAlignment: 'ny_close' as const,
          tradesCount: 0,
          createdAtMs: 1,
          meta: storedMeta,
          status: 'running' as const,
          completedUntilMs: fromMs,
          chunkDays: 14,
          chunksDone: 0,
          chunksTotal: 2,
          updatedAtMs: 1,
        };
      }),
      saveRunChunk: vi.fn(async (_runId: string, p: { chunkIdx: number; fromMs: number; toMs: number; trades: BacktestTrade[]; metaPatch?: Record<string, unknown> }) => {
        savedChunks.push({
          chunkIdx: p.chunkIdx,
          fromMs: p.fromMs,
          toMs: p.toMs,
          trades: p.trades,
          htfCarry: p.metaPatch?.htfCarry,
        });
        if (p.metaPatch) storedMeta = { ...storedMeta, ...p.metaPatch };
        return {
          saved: true,
          chunksDone: savedChunks.length,
          completedUntilMs: p.toMs,
          tradesCount: savedChunks.reduce((acc, c) => acc + c.trades.length, 0),
        };
      }),
      setRunStatus: vi.fn(async (_runId: string, st: string) => {
        currentStatus = st;
        return {} as StoredRunSummary;
      }),
      finalizeRun: vi.fn(async () => {
        finalizedCalled = true;
        return { finalized: true, tradesCount: 2, toMs };
      }),
    };

    const loadM1Mock = vi.fn(async (_sym: string, f: number, t: number): Promise<Candle[]> => {
      return [
        { timestamp: f, open: 1.1, high: 1.11, low: 1.09, close: 1.1, volume: 10 },
        { timestamp: t - MIN_MS, open: 1.1, high: 1.11, low: 1.09, close: 1.1, volume: 10 },
      ];
    });

    const controller = new AbortController();
    let abortReason: 'pause' | 'cancel' = 'pause';
    let execCalls = 0;

    const executeChunkMock = vi.fn(async ({ spec: cSpec }: { spec: BacktestRunSpec }) => {
      execCalls++;
      if (execCalls === 2) {
        abortReason = 'pause';
        controller.abort();
        throw new Error('cancelled');
      }
      return {
        spec: cSpec,
        timelines: [],
        trades: [
          makeFakeTrade({ nodeKey: `n_${cSpec.fromMs}`, entryTimeMs: cSpec.fromMs + 60_000, isClosed: true, isOpen: false }),
        ],
        stats: { steps: 100, nodes: 1, trades: 1, openTrades: 0, elapsedMs: 10 },
      };
    });

    const pausedRes = await runChunkedBacktest({
      spec,
      engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14, interChunkCooldownMs: 0 },
      signal: controller.signal,
      getAbortReason: () => abortReason,
      onProgress: () => {},
      loadM1: loadM1Mock,
      executeChunk: executeChunkMock,
      api: apiMock,
    });

    expect(pausedRes.status).toBe('paused');
    expect(pausedRes.completedUntilMs).toBe(fromMs + 14 * DAY_MS);
    expect(savedChunks).toHaveLength(1);
    expect(savedChunks[0].htfCarry).toBeDefined();
    expect(currentStatus).toBe('paused');
    expect(finalizedCalled).toBe(false);

    // K-03: resume only proceeds with the same chunkDays it was started with (14d)
    // -> finishes the remaining 14d in 1 chunk. (Resuming with a different chunkDays
    // now aborts; covered in backtestResumeCheck.test.ts.)
    const resumeSummary: StoredRunSummary = {
      id: spec.id,
      symbol: spec.symbol,
      fromMs,
      toMs,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 1,
      createdAtMs: 1,
      meta: storedMeta,
      status: 'paused',
      completedUntilMs: fromMs + 14 * DAY_MS,
      chunkDays: 14,
      chunksDone: 1,
      chunksTotal: 2,
      updatedAtMs: 2,
    };

    const controller2 = new AbortController();
    const resumedChunksFrom: number[] = [];
    const executeChunkResume = vi.fn(async ({ spec: cSpec, seedHtf }: { spec: BacktestRunSpec; seedHtf?: unknown }) => {
      resumedChunksFrom.push(cSpec.fromMs);
      expect(seedHtf).toBeDefined();
      return {
        spec: cSpec,
        trades: [
          makeFakeTrade({ nodeKey: `n_${cSpec.fromMs}`, entryTimeMs: cSpec.fromMs + 60_000, isClosed: true, isOpen: false }),
        ],
        stats: { steps: 50, nodes: 1, trades: 1, openTrades: 0, elapsedMs: 5 },
      };
    });

    const doneRes = await runChunkedBacktest({
      spec,
      engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14, interChunkCooldownMs: 0 },
      resumeFromRun: resumeSummary,
      signal: controller2.signal,
      getAbortReason: () => 'cancel',
      onProgress: () => {},
      loadM1: loadM1Mock,
      executeChunk: executeChunkResume,
      api: apiMock,
    });

    expect(doneRes.status).toBe('completed');
    expect(resumedChunksFrom).toEqual([fromMs + 14 * DAY_MS]);
    expect(finalizedCalled).toBe(true);
  });
});
