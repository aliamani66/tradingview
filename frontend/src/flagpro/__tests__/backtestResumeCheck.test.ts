// K-03: resuming a stored chunked run must abort when the stored run's engine
// version, settings fingerprint, chunk length or HTF carry does not match the
// current resume attempt, instead of silently continuing.
import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import type { StoredRunSummary } from '../backtest/backtestApi';
import {
  BACKTEST_ENGINE_VERSION,
  computeSettingsFingerprint,
  runChunkedBacktest,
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
const fromMs = 1_700_000_000_000;
const toMs = fromMs + 28 * DAY_MS;

function makeSpec(): BacktestRunSpec {
  return {
    id: 'run_resume_check',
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

function makeFakeTrade(from: number): BacktestTrade {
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
    entryTimeMs: from + MIN_MS,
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
    nodeKey: `n_${from}`,
    labelFirstSeenMs: 2000,
    isOpen: false,
  } as BacktestTrade;
}

function makeApiMock(finalizeFlag: { done: boolean }) {
  return {
    startRun: vi.fn(async (p: { meta: Record<string, unknown> }) => ({
      saved: true,
      id: 'run_resume_check',
      meta: p.meta,
    })),
    saveRunChunk: vi.fn(
      async (_runId: string, p: { toMs: number; trades: BacktestTrade[] }) => ({
        saved: true,
        chunksDone: 1,
        completedUntilMs: p.toMs,
        tradesCount: p.trades.length,
      }),
    ),
    setRunStatus: vi.fn(async () => ({}) as StoredRunSummary),
    finalizeRun: vi.fn(async () => {
      finalizeFlag.done = true;
      return { finalized: true, tradesCount: 1, toMs };
    }),
  };
}

const loadM1Mock = vi.fn(async (_sym: string, f: number, t: number): Promise<Candle[]> => [
  { timestamp: f, open: 1.1, high: 1.11, low: 1.09, close: 1.1, volume: 10 },
  { timestamp: t - MIN_MS, open: 1.1, high: 1.11, low: 1.09, close: 1.1, volume: 10 },
]);

const executeChunkMock = vi.fn(async ({ spec: cSpec }: { spec: BacktestRunSpec }) => ({
  spec: cSpec,
  trades: [makeFakeTrade(cSpec.fromMs)],
  stats: { steps: 10, nodes: 1, trades: 1, openTrades: 0, elapsedMs: 1 },
}));

function makeResumeSummary(meta: Record<string, unknown>): StoredRunSummary {
  return {
    id: 'run_resume_check',
    symbol: 'EURUSD',
    fromMs,
    toMs,
    stepSec: 60,
    spreadPips: 0.8,
    htfAlignment: 'ny_close',
    tradesCount: 1,
    createdAtMs: 1,
    meta,
    status: 'paused',
    completedUntilMs: fromMs + 14 * DAY_MS,
    chunkDays: 14,
    chunksDone: 1,
    chunksTotal: 2,
    updatedAtMs: 2,
  };
}

function goodMeta(): Record<string, unknown> {
  const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
  return {
    settings,
    engineVersion: BACKTEST_ENGINE_VERSION,
    settingsFingerprint: computeSettingsFingerprint(settings),
    chunkDays: 14,
    htfCarry: {},
    nodeCarry: { timelines: [], spentNodeKeys: [] },
    windowFromMs: fromMs + 14 * DAY_MS - DEFAULT_WARMUP_MS,
  };
}

describe('K-03 resume safety checks', () => {
  it('aborts resume when stored chunkDays differs from the current chunkDays', async () => {
    const finalize = { done: false };
    const apiMock = makeApiMock(finalize);
    await expect(
      runChunkedBacktest({
        spec: makeSpec(),
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 7, interChunkCooldownMs: 0 },
        resumeFromRun: makeResumeSummary(goodMeta()),
        signal: new AbortController().signal,
        onProgress: () => {},
        loadM1: loadM1Mock,
        executeChunk: executeChunkMock,
        api: apiMock as never,
      }),
    ).rejects.toThrow(/تکه|chunk/i);
    expect(finalize.done).toBe(false);
    expect(executeChunkMock).not.toHaveBeenCalled();
  });

  it('aborts resume when the settings fingerprint is missing', async () => {
    const meta = goodMeta();
    delete meta.settingsFingerprint;
    await expect(
      runChunkedBacktest({
        spec: makeSpec(),
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14, interChunkCooldownMs: 0 },
        resumeFromRun: makeResumeSummary(meta),
        signal: new AbortController().signal,
        onProgress: () => {},
        loadM1: loadM1Mock,
        executeChunk: executeChunkMock,
        api: makeApiMock({ done: false }) as never,
      }),
    ).rejects.toThrow(/تنظیمات|fingerprint/i);
  });

  it('aborts resume when the engine version differs', async () => {
    const meta = goodMeta();
    meta.engineVersion = BACKTEST_ENGINE_VERSION + 1;
    await expect(
      runChunkedBacktest({
        spec: makeSpec(),
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14, interChunkCooldownMs: 0 },
        resumeFromRun: makeResumeSummary(meta),
        signal: new AbortController().signal,
        onProgress: () => {},
        loadM1: loadM1Mock,
        executeChunk: executeChunkMock,
        api: makeApiMock({ done: false }) as never,
      }),
    ).rejects.toThrow(/نسخه|version/i);
  });

  it('aborts resume when htfCarry is missing on a run past its first chunk', async () => {
    const meta = goodMeta();
    delete meta.htfCarry;
    await expect(
      runChunkedBacktest({
        spec: makeSpec(),
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14, interChunkCooldownMs: 0 },
        resumeFromRun: makeResumeSummary(meta),
        signal: new AbortController().signal,
        onProgress: () => {},
        loadM1: loadM1Mock,
        executeChunk: executeChunkMock,
        api: makeApiMock({ done: false }) as never,
      }),
    ).rejects.toThrow(/HTF|تایم بالا/i);
  });

  it.each(['nodeCarry', 'windowFromMs'])('rejects a checkpoint missing %s', async key => {
    const meta = goodMeta();
    delete meta[key];
    await expect(runChunkedBacktest({
      spec: makeSpec(),
      engineSettings: DEFAULT_ENGINE_SETTINGS,
      resumeFromRun: makeResumeSummary(meta),
      signal: new AbortController().signal,
      onProgress: () => {},
      loadM1: loadM1Mock,
      executeChunk: executeChunkMock,
      api: makeApiMock({ done: false }) as never,
    })).rejects.toThrow(key);
  });

  it('proceeds when chunkDays, fingerprint and engine version all match', async () => {
    const finalize = { done: false };
    const res = await runChunkedBacktest({
      spec: makeSpec(),
      engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14, interChunkCooldownMs: 0 },
      resumeFromRun: makeResumeSummary(goodMeta()),
      signal: new AbortController().signal,
      onProgress: () => {},
      loadM1: loadM1Mock,
      executeChunk: executeChunkMock,
      api: makeApiMock(finalize) as never,
    });
    expect(res.status).toBe('completed');
    expect(finalize.done).toBe(true);
  });

  it('fingerprint is stable regardless of key order', () => {
    expect(computeSettingsFingerprint({ a: 1, b: { y: 2, x: 1 } })).toBe(
      computeSettingsFingerprint({ b: { x: 1, y: 2 }, a: 1 }),
    );
  });
});
