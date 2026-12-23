import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import type { CoverageInfo, StoredRunSummary } from '../backtest/backtestApi';
import {
  runChunkedBacktest,
  stitchClientTrades,
} from '../backtest/chunkedRunner';
import {
  DEFAULT_ENGINE_SETTINGS,
  detectCpuAdvisor,
} from '../backtest/engineSettings';
import {
  executeHeadlessBacktest,
  parseHeadlessCliArgs,
  resolveHeadlessChunkDays,
} from '../backtest/headlessRunner';
import {
  finalizeSegmentsSync,
  runBacktestSync,
  walkSegmentWithStats,
} from '../backtest/runner';
import {
  BacktestRunSpec,
  buildBacktestSettings,
} from '../backtest/runSettings';
import { BacktestTrade } from '../backtest/tradePass';
import {
  resolveResumeEngineSettings,
} from '../dashboard/backtestPanelLogic';
import {
  createPipelineWalkCache,
  runFlagProPipeline,
} from '../engine/pipeline';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;

/** Deterministic multi-wave 1m candle generator producing rich M1/M5/M15/H1 ZigZags, Origins, LS, RS, DP, Mouth & Swaps. */
function makeRichMultiWaveM1(startMs: number, minutes: number): Candle[] {
  const out: Candle[] = [];
  let price = 2000;
  for (let i = 0; i < minutes; i++) {
    const ts = startMs + i * MIN_MS;
    const dow = new Date(ts).getUTCDay();
    if (dow === 6) continue; // Saturday weekend gap
    const macro = Math.sin(i / 190) * 18;
    const swing = Math.sin(i / 31) * 5.5;
    const micro = Math.sin(i / 5.2) * 1.8 + Math.cos(i / 2.7) * 0.7;
    const target = 2000 + macro + swing + micro;
    const open = price;
    const close = Number(target.toFixed(2));
    const wick = 0.45 + (i % 5) * 0.14;
    const high = Number((Math.max(open, close) + wick).toFixed(2));
    const low = Number((Math.min(open, close) - wick).toFixed(2));
    out.push({ timestamp: ts, open, high, low, close, volume: 100 + (i % 40) });
    price = close;
  }
  return out;
}

describe('Backtest speed optimizations & bulletproof Resume (TDD)', () => {
  it('1. detectCpuAdvisor targets RAM-bandwidth sweet spot (cap 10) on high-core CPUs while keeping <=8 core counts intact', () => {
    expect(detectCpuAdvisor(2).recommendedWorkers).toBe(1);
    expect(detectCpuAdvisor(4).recommendedWorkers).toBe(3);
    expect(detectCpuAdvisor(8).recommendedWorkers).toBe(6);
    expect(detectCpuAdvisor(12).recommendedWorkers).toBe(6);
    expect(detectCpuAdvisor(16).recommendedWorkers).toBe(8);
    expect(detectCpuAdvisor(20).recommendedWorkers).toBe(10);
    expect(detectCpuAdvisor(32).recommendedWorkers).toBe(10);
  });

  it('2. resolveResumeEngineSettings preserves stored chunkDays when UI engineSettings changed', () => {
    const uiSettings = { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 45, manualWorkers: 12 };
    const pausedRun = {
      id: 'run_paused_1',
      symbol: 'XAUUSD',
      fromMs: 1_700_000_000_000,
      toMs: 1_710_000_000_000,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 120,
      createdAtMs: 1,
      status: 'paused',
      chunkDays: 14,
      chunksDone: 3,
      chunksTotal: 10,
      meta: { chunkDays: 14 },
    } as StoredRunSummary;

    const eff = resolveResumeEngineSettings(uiSettings, pausedRun);
    expect(eff.chunkDays).toBe(14);
    expect(eff.manualWorkers).toBe(12);
    expect(resolveResumeEngineSettings(uiSettings, undefined).chunkDays).toBe(45);
  });

  it('3. CLI parses --workers, auto-picks 30-day chunks for multi-year runs, and cleanly pauses on abort signal', async () => {
    const parsed = parseHeadlessCliArgs([
      'run',
      '--symbol',
      'XAUUSD',
      '--range',
      'all',
      '--workers',
      '18',
    ]);
    expect(parsed.command).toBe('run');
    if (parsed.command === 'run') {
      expect(parsed.workers).toBe(18);
    }
    expect(() => parseHeadlessCliArgs(['run', '--symbol', 'XAUUSD', '--workers', '0'])).toThrow();

    expect(resolveHeadlessChunkDays(undefined, 60 * DAY_MS)).toBe(14);
    expect(resolveHeadlessChunkDays(undefined, 365 * DAY_MS)).toBe(30);
    expect(resolveHeadlessChunkDays(45, 365 * DAY_MS)).toBe(45);

    // Simulate pausing CLI after first chunk via signal + getAbortReason: () => 'pause'
    const firstMs = Date.UTC(2025, 0, 1);
    const lastMs = firstMs + 120 * DAY_MS;
    const days: CoverageInfo['days'] = [];
    let bars = 0;
    for (let d = firstMs; d <= lastMs; d += DAY_MS) {
      const dow = new Date(d).getUTCDay();
      if (dow >= 1 && dow <= 5) {
        days.push({ day: new Date(d).toISOString().slice(0, 10), bars: 1440 });
        bars += 1440;
      }
    }
    const cov: CoverageInfo = { symbol: 'XAUUSD', firstMs, lastMs, bars, days };
    const ac = new AbortController();
    let statusSaved: string | null = null;
    let savedChunks = 0;

    const api = {
      getPreset: vi.fn(),
      coverage: vi.fn(async () => cov),
      importStatus: vi.fn(async () => ({
        running: false,
        progressPct: 0,
        symbol: '',
        completedDays: 0,
        totalDays: 0,
        barsImported: 0,
        message: '',
        error: '',
      })),
      startRun: vi.fn(async (p) => ({
        id: p.id,
        symbol: p.symbol,
        fromMs: p.fromMs,
        toMs: p.toMs,
        stepSec: p.stepSec,
        spreadPips: p.spreadPips,
        htfAlignment: p.htfAlignment,
        tradesCount: 0,
        createdAtMs: 1,
        meta: p.meta,
        status: 'running' as const,
        completedUntilMs: p.fromMs,
        chunkDays: p.chunkDays,
        chunksDone: 0,
        chunksTotal: p.chunksTotal,
      })),
      saveRunChunk: vi.fn(async (_id, p) => {
        savedChunks++;
        ac.abort(); // user pressed Ctrl+C right after chunk 1 committed!
        return {
          saved: true,
          chunksDone: savedChunks,
          completedUntilMs: p.toMs,
          tradesCount: 0,
        };
      }),
      finalizeRun: vi.fn(async () => ({ finalized: true, tradesCount: 0, toMs: lastMs })),
      setRunStatus: vi.fn(async (_id, st) => {
        statusSaved = st;
        return {} as StoredRunSummary;
      }),
      getRun: vi.fn(),
    };

    const res = await executeHeadlessBacktest(
      {
        symbol: 'XAUUSD',
        fromDate: '2025-03-03',
        toDate: '2025-04-14',
        chunkDays: 14,
        workers: 4,
      },
      {
        api: api as never,
        signal: ac.signal,
        getAbortReason: () => 'pause',
        loadM1: async (_s, f) => [{ timestamp: f, open: 2000, high: 2001, low: 1999, close: 2000, volume: 10 }],
        executeChunk: async ({ spec }) => ({
          spec,
          trades: [],
          timelines: [],
          stats: { steps: 10, nodes: 0, trades: 0, openTrades: 0, elapsedMs: 1 },
        }),
      },
    );

    expect(res.status).toBe('paused');
    expect(statusSaved).toBe('paused');
    expect(savedChunks).toBe(1);
    expect(api.finalizeRun).not.toHaveBeenCalled();
  });

  it('4. createPipelineWalkCache yields 100% bit-for-bit identical boxes, identities & timelines vs uncached pipeline', () => {
    const startMs = Date.UTC(2025, 2, 2, 0, 0);
    const m1 = makeRichMultiWaveM1(startMs, 5 * 1440); // ~5 days
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    const walkFromMs = startMs + 2 * DAY_MS;
    const walkToMs = walkFromMs + 180 * MIN_MS; // 180 1m steps crossing M5/M15/H1 boundaries

    const slicerA = new AsOfMtfSlicer(m1, 'ny_close');
    const slicerB = new AsOfMtfSlicer(m1, 'ny_close');
    const walkCache = createPipelineWalkCache();

    slicerA.advanceTo(walkFromMs - MIN_MS);
    slicerB.advanceTo(walkFromMs - MIN_MS);

    let checkedSteps = 0;
    for (let T = walkFromMs; T < walkToMs; T += MIN_MS) {
      const viewA = slicerA.advanceTo(T);
      const viewB = slicerB.advanceTo(T);
      const curA = viewA.mtfCandles['1m'] ?? [];
      if (curA.length < 10) continue;

      const uncached = runFlagProPipeline({
        symbol: 'XAUUSD',
        chartTf: '1m',
        chartCandles: curA,
        mtfCandles: viewA.mtfCandles,
        settings,
        pointSize: 0.01,
        digits: 2,
        mode: 'labels_only',
        replayTimeMs: T,
      });

      const cached = runFlagProPipeline({
        symbol: 'XAUUSD',
        chartTf: '1m',
        chartCandles: viewB.mtfCandles['1m'] ?? [],
        mtfCandles: viewB.mtfCandles,
        settings,
        pointSize: 0.01,
        digits: 2,
        mode: 'labels_only',
        replayTimeMs: T,
        walkCache,
      });

      expect(cached.boxes.map((b) => ({
        id: b.id,
        t1Ms: b.t1Ms,
        t2Ms: b.t2Ms,
        top: b.top,
        bottom: b.bottom,
        nodeTypeKey: b.nodeTypeKey,
        displayLabel: b.displayLabel,
        identity: b.identity,
        isOInner: b.isOInner,
        originAnchorIpPrice: b.originAnchorIpPrice,
        originAnchorIpTimeMs: b.originAnchorIpTimeMs,
        dpLinks: b.dpLinks,
        mouthLinks: b.mouthLinks,
      }))).toEqual(
        uncached.boxes.map((b) => ({
          id: b.id,
          t1Ms: b.t1Ms,
          t2Ms: b.t2Ms,
          top: b.top,
          bottom: b.bottom,
          nodeTypeKey: b.nodeTypeKey,
          displayLabel: b.displayLabel,
          identity: b.identity,
          isOInner: b.isOInner,
          originAnchorIpPrice: b.originAnchorIpPrice,
          originAnchorIpTimeMs: b.originAnchorIpTimeMs,
          dpLinks: b.dpLinks,
          mouthLinks: b.mouthLinks,
        })),
      );
      checkedSteps++;
    }
    expect(checkedSteps).toBeGreaterThan(150);
  });

  it('5. End-to-end Pause/Crash mid-run + Resume produces 100% bit-for-bit identical trades to uninterrupted run', async () => {
    const dataStartMs = Date.UTC(2025, 2, 2, 0, 0);
    const m1All = makeRichMultiWaveM1(dataStartMs, 6 * 1440);
    const fromMs = dataStartMs + 1 * DAY_MS;
    const toMs = fromMs + 3 * DAY_MS; // 3 days split into three 1-day chunks
    const warmupMs = 1 * DAY_MS;
    const runoffMs = 1 * DAY_MS;

    const spec: BacktestRunSpec = {
      id: 'run_e2e_resume_parity',
      symbol: 'XAUUSD',
      fromMs,
      toMs,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      warmupMs,
      runoffMs,
      pointSize: 0.01,
      digits: 2,
      settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 }),
    };

    const loadSlice = async (_sym: string, f: number, t: number): Promise<Candle[]> =>
      m1All.filter((c) => c.timestamp >= f && c.timestamp < t);

    const execSyncChunk = async (p: {
      spec: BacktestRunSpec;
      m1: Candle[];
      seedHtf?: Parameters<typeof runBacktestSync>[0]['seedHtf'];
      seedLastClosed?: boolean;
      nodeCarry?: Parameters<typeof runBacktestSync>[0]['nodeCarry'];
    }) =>
      runBacktestSync({
        spec: p.spec,
        m1: p.m1,
        segments: 2,
        seedHtf: p.seedHtf,
        seedLastClosed: p.seedLastClosed,
        nodeCarry: p.nodeCarry,
      });

    // A) Uninterrupted 4-chunk run
    const uninterruptedChunks: BacktestTrade[][] = [];
    let metaA: Record<string, unknown> = {};
    await runChunkedBacktest({
      spec,
      engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 1, interChunkCooldownMs: 0 },
      signal: new AbortController().signal,
      onProgress: () => {},
      loadM1: loadSlice,
      executeChunk: execSyncChunk,
      api: {
        startRun: async (p) => {
          metaA = { ...p.meta };
          return {} as StoredRunSummary;
        },
        saveRunChunk: async (_id, p) => {
          uninterruptedChunks.push(p.trades);
          if (p.metaPatch) metaA = { ...metaA, ...p.metaPatch };
          return {
            saved: true,
            chunksDone: uninterruptedChunks.length,
            completedUntilMs: p.toMs,
            tradesCount: stitchClientTrades(uninterruptedChunks).length,
          };
        },
        setRunStatus: async () => ({}) as StoredRunSummary,
        finalizeRun: async () => ({
          finalized: true,
          tradesCount: stitchClientTrades(uninterruptedChunks).length,
          toMs,
        }),
      },
    });

    // B) Interrupted after chunk 2 (simulating pause/crash) and then resumed with changed UI chunkDays resolved
    const interruptedChunks: BacktestTrade[][] = [];
    let persistedSummary: StoredRunSummary | null = null;
    const pauseAc = new AbortController();

    const firstHalf = await runChunkedBacktest({
      spec,
      engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 1, interChunkCooldownMs: 0 },
      signal: pauseAc.signal,
      getAbortReason: () => 'pause',
      onProgress: () => {},
      loadM1: loadSlice,
      executeChunk: execSyncChunk,
      api: {
        startRun: async (p) => {
          persistedSummary = {
            id: p.id,
            symbol: p.symbol,
            fromMs: p.fromMs,
            toMs: p.toMs,
            stepSec: p.stepSec,
            spreadPips: p.spreadPips,
            htfAlignment: p.htfAlignment,
            tradesCount: 0,
            createdAtMs: 1,
            meta: structuredClone(p.meta),
            status: 'running',
            completedUntilMs: p.fromMs,
            chunkDays: p.chunkDays,
            chunksDone: 0,
            chunksTotal: p.chunksTotal,
          };
          return persistedSummary;
        },
        saveRunChunk: async (_id, p) => {
          interruptedChunks.push(p.trades);
          persistedSummary = {
            ...persistedSummary!,
            meta: structuredClone({ ...persistedSummary!.meta, ...(p.metaPatch ?? {}) }),
            chunksDone: interruptedChunks.length,
            completedUntilMs: p.toMs,
            tradesCount: stitchClientTrades(interruptedChunks).length,
          };
          if (interruptedChunks.length === 2) {
            pauseAc.abort(); // Pause right after 2 of 4 chunks!
          }
          return {
            saved: true,
            chunksDone: interruptedChunks.length,
            completedUntilMs: p.toMs,
            tradesCount: persistedSummary.tradesCount,
          };
        },
        setRunStatus: async (_id, st) => {
          persistedSummary = { ...persistedSummary!, status: st };
          return persistedSummary;
        },
        finalizeRun: async () => ({ finalized: true, tradesCount: 0, toMs }),
      },
    });

    expect(firstHalf.status).toBe('paused');
    expect(interruptedChunks).toHaveLength(2);

    // Resume with UI settings having chunkDays=30 -> resolveResumeEngineSettings restores chunkDays=1!
    const resumeSettings = resolveResumeEngineSettings(
      { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 30, interChunkCooldownMs: 0 },
      persistedSummary!,
    );
    const secondHalf = await runChunkedBacktest({
      spec,
      engineSettings: resumeSettings,
      resumeFromRun: persistedSummary!,
      signal: new AbortController().signal,
      onProgress: () => {},
      loadM1: loadSlice,
      executeChunk: execSyncChunk,
      api: {
        startRun: vi.fn(),
        saveRunChunk: async (_id, p) => {
          interruptedChunks.push(p.trades);
          persistedSummary = {
            ...persistedSummary!,
            meta: structuredClone({ ...persistedSummary!.meta, ...(p.metaPatch ?? {}) }),
            chunksDone: interruptedChunks.length,
            completedUntilMs: p.toMs,
            tradesCount: stitchClientTrades(interruptedChunks).length,
          };
          return {
            saved: true,
            chunksDone: interruptedChunks.length,
            completedUntilMs: p.toMs,
            tradesCount: persistedSummary.tradesCount,
          };
        },
        setRunStatus: async (_id, st) => {
          persistedSummary = { ...persistedSummary!, status: st };
          return persistedSummary;
        },
        finalizeRun: async () => ({
          finalized: true,
          tradesCount: stitchClientTrades(interruptedChunks).length,
          toMs,
        }),
      },
    });

    expect(secondHalf.status).toBe('completed');
    expect(interruptedChunks).toHaveLength(3);

    const tradesA = stitchClientTrades(uninterruptedChunks);
    const tradesB = stitchClientTrades(interruptedChunks);
    expect(tradesA.length).toBeGreaterThan(0);
    expect(tradesB).toEqual(tradesA);
  }, 30_000);
});
