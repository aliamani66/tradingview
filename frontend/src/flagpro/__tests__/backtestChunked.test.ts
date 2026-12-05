import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import { StoredRunSummary } from '../backtest/backtestApi';
import {
  markBoundaryTruncatedTrades,
  runChunkedBacktest,
  splitDateChunks,
  stitchClientTrades,
} from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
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

  it('markBoundaryTruncatedTrades tags only open trades on non-final chunks', () => {
    const open = makeFakeTrade({ nodeKey: 'open1', isClosed: false, isOpen: true });
    const closed = makeFakeTrade({ nodeKey: 'closed1', isClosed: true, isOpen: false });

    const mid = markBoundaryTruncatedTrades([open, closed], false);
    expect(mid[0].boundaryTruncated).toBe(true);
    expect(mid[1].boundaryTruncated).toBeUndefined();

    const last = markBoundaryTruncatedTrades([open, closed], true);
    expect(last[0].boundaryTruncated).toBeUndefined();
    expect(last[1].boundaryTruncated).toBeUndefined();

    const stitched = stitchClientTrades([mid, [makeFakeTrade({ nodeKey: 'closed1', entryTimeMs: 9999 })]]);
    expect(stitched.map((t) => t.nodeKey)).toEqual(['closed1']);
    expect(stitched[0].entryTimeMs).toBe(3000);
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

    // Resume from paused summary with a changed chunkDays (7d) -> finishes remaining 14d in 2 chunks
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
      engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 7, interChunkCooldownMs: 0 },
      resumeFromRun: resumeSummary,
      signal: controller2.signal,
      getAbortReason: () => 'cancel',
      onProgress: () => {},
      loadM1: loadM1Mock,
      executeChunk: executeChunkResume,
      api: apiMock,
    });

    expect(doneRes.status).toBe('completed');
    expect(resumedChunksFrom).toEqual([fromMs + 14 * DAY_MS, fromMs + 21 * DAY_MS]);
    expect(finalizedCalled).toBe(true);
  });
});
