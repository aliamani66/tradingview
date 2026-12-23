import { Candle } from '../../types/chart';
import { mergeLoadedSettings } from '../store/useFlagProStore';
import {
  buildSeedHtfFromM1,
  HtfSeedMap,
  DEFAULT_BAR_CAPS,
} from './asOfSlicer';
import { pruneNodeCarryTimelines, pruneSpentNodeKeys, NodeTimeline } from './nodeTimeline';
import {
  backtestApi,
  DataGap,
  StoredRunStatus,
  StoredRunSummary,
} from './backtestApi';
import {
  BacktestEngineSettings,
  resolveEffectiveWorkers,
} from './engineSettings';
import {
  BacktestProgress,
  BacktestRunResult,
  BacktestStage,
  NodeCarry,
  OpenTradeExtension,
  runBacktestInWorkers,
  sliceCandlesForSegment,
  walkRangeTimelines,
} from './runner';
import { buildWarmupCacheKey } from './warmupCacheKey';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_HTF_HISTORY_MS,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from './runSettings';
import { BacktestTrade } from './tradePass';

const DAY_MS = 86_400_000;

/**
 * Decides whether to recycle idle worker isolates after a completed chunk.
 * In Node.js, checks actual RSS against `FLAGPRO_WORKER_RECYCLE_RSS_MB` (default 2800 MB) and
 * otherwise defers routine recycling to every 24 chunks to avoid 3x cold-JIT penalties.
 * In browsers (no RSS metric), retains the conservative 8-chunk cadence.
 */
export function shouldRecycleWorkerPool(
  chunksCompletedInSession: number,
  rssMbOverride?: number | null,
): boolean {
  if (chunksCompletedInSession <= 0) return false;
  let rssMb: number | null = rssMbOverride !== undefined ? rssMbOverride : null;
  if (rssMbOverride === undefined) {
    try {
      const proc = (
        globalThis as { process?: { memoryUsage?: () => { rss?: number } } }
      ).process;
      const rss = proc?.memoryUsage?.()?.rss;
      if (typeof rss === 'number' && Number.isFinite(rss)) {
        rssMb = rss / (1024 * 1024);
      }
    } catch {
      rssMb = null;
    }
  }
  if (rssMb === null) {
    return chunksCompletedInSession % 8 === 0;
  }
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const rawLimit = Number(env?.FLAGPRO_WORKER_RECYCLE_RSS_MB || 2800);
  const limitMb = Number.isFinite(rawLimit) && rawLimit > 256 ? rawLimit : 2800;
  if (rssMb >= limitMb) return true;
  return chunksCompletedInSession % 24 === 0;
}

/**
 * K-03: bump when backtest engine logic changes. A stored run whose engine version differs
 * must never be resumed silently with new math.
 */
export const BACKTEST_ENGINE_VERSION = 3;
/** Version of decision-time structural lineage attached to `passport.lineage` (PL-07/PL-08). */
export const LINEAGE_DATA_VERSION = 1;

// K-03: recursive sorted-key stringify so the fingerprint never depends on key order.
function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** K-03: stable fingerprint of the result-affecting settings, persisted with every run. */
export function computeSettingsFingerprint(settings: unknown): string {
  return stableStringify(settings);
}

export interface DateChunk {
  chunkIdx: number;
  fromMs: number;
  toMs: number;
}

export interface ChunkedRunProgress {
  chunkIdx: number;
  chunksDone: number;
  chunksTotal: number;
  overallPct: number;
  stage: 'loading' | 'walking' | 'finalizing' | 'saving' | 'cooldown';
  stageFa: string;
  completedUntilMs: number;
  savedTradesCount: number;
}

export interface ChunkedBacktestResult {
  runId: string;
  status: 'completed' | 'paused';
  tradesCount: number;
  completedUntilMs: number;
  /** Trades that were open at a chunk border and were followed further (K-01). */
  boundaryTradesCount: number;
  /** Of those, the ones still open where the followed data ended. */
  boundaryStillOpenCount: number;
}

export interface ChunkedApiAdapter {
  startRun: typeof backtestApi.startRun;
  saveRunChunk: typeof backtestApi.saveRunChunk;
  finalizeRun: typeof backtestApi.finalizeRun;
  setRunStatus: typeof backtestApi.setRunStatus;
}

export function splitDateChunks(
  fromMs: number,
  toMs: number,
  chunkDays: number,
  stepSec: 60 | 300,
): DateChunk[] {
  if (toMs <= fromMs) return [];
  const safeDays = Math.max(1, Math.min(180, Math.round(chunkDays || 14)));
  const stepMs = stepSec * 1000;
  const rawSpan = safeDays * DAY_MS;
  const chunkSpan = Math.max(stepMs, Math.floor(rawSpan / stepMs) * stepMs);

  const chunks: DateChunk[] = [];
  let cur = fromMs;
  let idx = 0;
  while (cur < toMs) {
    const next = Math.min(toMs, cur + chunkSpan);
    chunks.push({ chunkIdx: idx++, fromMs: cur, toMs: next });
    cur = next;
  }
  return chunks;
}

/**
 * Joins the saved chunks of a run. Trades flagged `boundaryTruncated` come from runs stored before
 * K-01, when a trade still open at a chunk border was dropped; they are still left out so those old
 * runs read the same way. A node traded by two chunks keeps its earliest entry.
 */
export function stitchClientTrades(chunks: BacktestTrade[][]): BacktestTrade[] {
  const byKey = new Map<string, BacktestTrade>();
  const unkeyed: BacktestTrade[] = [];

  for (const list of chunks) {
    for (const t of list) {
      if (t.boundaryTruncated === true) continue;
      const key = (t.nodeKey || t.id || '').trim();
      if (!key) {
        unkeyed.push(t);
        continue;
      }
      const prev = byKey.get(key);
      if (!prev || t.entryTimeMs < prev.entryTimeMs) {
        byKey.set(key, t);
      }
    }
  }

  const merged = [...byKey.values(), ...unkeyed];
  merged.sort((a, b) => {
    if (a.entryTimeMs !== b.entryTimeMs) return a.entryTimeMs - b.entryTimeMs;
    // K-04: codepoint order so JS matches Python's plain string `<` (localeCompare is locale-dependent)
    return (a.nodeKey || a.id || '') < (b.nodeKey || b.id || '')
      ? -1
      : (a.nodeKey || a.id || '') > (b.nodeKey || b.id || '')
        ? 1
        : 0;
  });
  return merged;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal.aborted) return Promise.reject(new Error('cancelled'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('cancelled'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortErr(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (!(err instanceof Error)) return false;
  return err.name === 'AbortError' || err.message === 'cancelled';
}

function buildEffectiveSpecForResume(
  fallbackSpec: BacktestRunSpec,
  run: StoredRunSummary,
): BacktestRunSpec {
  const meta = (run.meta || {}) as Record<string, unknown>;
  const settings = meta.settings
    ? buildBacktestSettings(mergeLoadedSettings(meta.settings), {
        stepSec: run.stepSec === 300 ? 300 : 60,
        respectTimeframeToggles: true,
      })
    : fallbackSpec.settings;
  return {
    id: run.id,
    symbol: run.symbol,
    fromMs: run.fromMs,
    toMs: run.toMs,
    stepSec: run.stepSec === 300 ? 300 : 60,
    spreadPips: run.spreadPips,
    htfAlignment: run.htfAlignment,
    warmupMs:
      typeof meta.warmupMs === 'number' && meta.warmupMs >= 0
        ? meta.warmupMs
        : fallbackSpec.warmupMs || DEFAULT_WARMUP_MS,
    runoffMs:
      typeof meta.runoffMs === 'number' && meta.runoffMs >= 0
        ? meta.runoffMs
        : fallbackSpec.runoffMs || DEFAULT_RUNOFF_MS,
    pointSize:
      typeof meta.pointSize === 'number' && meta.pointSize > 0
        ? meta.pointSize
        : fallbackSpec.pointSize,
    digits: typeof meta.digits === 'number' ? meta.digits : fallbackSpec.digits,
    settings,
  };
}

export async function runChunkedBacktest(params: {
  separateWarmup?: boolean;
  spec: BacktestRunSpec;
  engineSettings: BacktestEngineSettings;
  resumeFromRun?: StoredRunSummary;
  gapsAccepted?: DataGap[];
  signal: AbortSignal;
  getAbortReason?: () => 'pause' | 'cancel';
  onProgress: (p: ChunkedRunProgress) => void;
  coresOverride?: number;
  loadM1?: (
    symbol: string,
    fromMs: number,
    toMs: number,
    onPage?: (loaded: number) => void,
    signal?: AbortSignal,
  ) => Promise<Candle[]>;
  executeChunk?: (p: {
    separateWarmup?: boolean;
    spec: BacktestRunSpec;
    m1: Candle[];
    workers?: number;
    idleWorkers?: Worker[];
    seedHtf?: HtfSeedMap;
    seedLastClosed?: boolean;
    /** Node state carried from previous chunks (K-02); undefined -> warm-up is re-walked (E-01). */
    nodeCarry?: NodeCarry;
    onProgress?: (p: BacktestProgress) => void;
    onStage?: (stage: BacktestStage) => void;
    signal?: AbortSignal;
    extend?: OpenTradeExtension;
  }) => Promise<BacktestRunResult>;
  api?: ChunkedApiAdapter;
  warmupCache?: {
    get: (key: string, signal?: AbortSignal) => Promise<NodeTimeline[] | null>;
    set: (key: string, timelines: NodeTimeline[], signal?: AbortSignal) => Promise<void>;
  };
}): Promise<ChunkedBacktestResult> {
  const {
    spec: inputSpec,
    engineSettings,
    resumeFromRun,
    gapsAccepted = [],
    signal,
    getAbortReason,
    onProgress,
    coresOverride,
    loadM1 = backtestApi.loadM1,
    executeChunk = runBacktestInWorkers,
    warmupCache,
    api = backtestApi,
  } = params;

  const effectiveSpec = resumeFromRun
    ? buildEffectiveSpecForResume(inputSpec, resumeFromRun)
    : inputSpec;
  const effectiveWorkers = resolveEffectiveWorkers(engineSettings, coresOverride);
  const runId = effectiveSpec.id;

  const isResume = Boolean(resumeFromRun);
  const startCursorMs = isResume
    ? Math.max(
        effectiveSpec.fromMs,
        resumeFromRun!.completedUntilMs ?? effectiveSpec.fromMs,
      )
    : effectiveSpec.fromMs;

  const baseChunksDone = isResume ? Math.max(0, resumeFromRun!.chunksDone ?? 0) : 0;

  // K-03: a resumed run must only continue under the same engine version, settings and chunk
  // length it was started with — anything else silently distorts the walk-forward results.
  if (resumeFromRun) {
    const meta = (resumeFromRun.meta || {}) as Record<string, unknown>;
    const problems: string[] = [];
    if (Number(meta.engineVersion ?? 0) !== BACKTEST_ENGINE_VERSION) {
      problems.push(
        `نسخهٔ موتور بک‌تست تغییر کرده (ذخیره‌شده: ${String(meta.engineVersion ?? 'نامشخص')}, فعلی: ${BACKTEST_ENGINE_VERSION})`,
      );
    }
    const storedFp = typeof meta.settingsFingerprint === 'string' ? meta.settingsFingerprint : '';
    if (!storedFp) {
      problems.push('اثر انگشتی تنظیمات در اجرای ذخیره‌شده یافت نشد');
    } else if (storedFp !== computeSettingsFingerprint(effectiveSpec.settings)) {
      problems.push('تنظیمات فعلی با تنظیمات ذخیره‌شدهٔ اجرا همخوان نیست');
    }
    const storedChunkDays = Number(meta.chunkDays ?? resumeFromRun.chunkDays ?? 0);
    if (!storedChunkDays) {
      problems.push('طول تکهٔ ذخیره‌شده در اجرا یافت نشد');
    } else if (storedChunkDays !== engineSettings.chunkDays) {
      problems.push(
        `طول تکه تغییر کرده (ذخیره‌شده: ${storedChunkDays} روز، فعلی: ${engineSettings.chunkDays} روز)`,
      );
    }
    if (baseChunksDone > 0 && !meta.htfCarry) {
      problems.push('تاریخچهٔ تایم بالای ذخیره‌شده (htfCarry) در اجرا یافت نشد');
    }
    if (baseChunksDone > 0) {
      const carry = meta.nodeCarry as NodeCarry | undefined;
      if (!Array.isArray(carry?.timelines) || !Array.isArray(carry.spentNodeKeys)) {
        problems.push('وضعیت گره‌ها و معاملات قبلی (nodeCarry) ناقص است');
      }
      if (typeof meta.windowFromMs !== 'number' || !Number.isFinite(meta.windowFromMs) ||
          meta.windowFromMs < effectiveSpec.fromMs - effectiveSpec.warmupMs ||
          meta.windowFromMs > startCursorMs - effectiveSpec.warmupMs) {
        problems.push('مرز تاریخچهٔ کندل‌ها (windowFromMs) نامعتبر است');
      }
    }
    const expectedCursor = Math.min(effectiveSpec.toMs, effectiveSpec.fromMs + baseChunksDone * storedChunkDays * DAY_MS);
    if (expectedCursor !== startCursorMs) {
      problems.push('زمان آخرین ذخیره با تعداد تکه‌های کامل‌شده همخوان نیست');
    }
    if (problems.length > 0) {
      throw new Error(`ادامهٔ اجرای ذخیره‌شده متوقف شد: ${problems.join(' | ')}`);
    }
  }
  const remainingSlices = splitDateChunks(
    startCursorMs,
    effectiveSpec.toMs,
    engineSettings.chunkDays,
    effectiveSpec.stepSec,
  ).map((c, idx) => ({
    ...c,
    chunkIdx: baseChunksDone + idx,
  }));

  const chunksTotal = Math.max(1, baseChunksDone + remainingSlices.length);
  let chunksDone = baseChunksDone;
  let completedUntilMs = startCursorMs;
  let savedTradesCount = isResume ? Math.max(0, resumeFromRun!.tradesCount ?? 0) : 0;
  let htfCarry: HtfSeedMap | undefined = isResume
    ? ((resumeFromRun!.meta?.htfCarry as HtfSeedMap | undefined) ?? undefined)
    : undefined;
  // K-02: node state (first-seen timelines + already-traded keys) rides along like `htfCarry`.
  let nodeCarry: NodeCarry | undefined = isResume
    ? ((resumeFromRun!.meta?.nodeCarry as NodeCarry | undefined) ?? undefined)
    : undefined;

  // The HTF checkpoint covers exactly [history start, windowFromMs). Never
  // replay an overlapping complete bucket or freeze a partially formed one.
  let windowFromMs = Number(resumeFromRun?.meta?.windowFromMs ?? (startCursorMs - effectiveSpec.warmupMs));
  let window: Candle[] = [];
  let loadedUntilMs = windowFromMs;
  let inflightLoad: Promise<void> = Promise.resolve();
  const loadThrough = (end: number): Promise<void> => {
    const next = inflightLoad.then(async () => {
      if (end <= loadedUntilMs) return;
      const tail = await loadM1(effectiveSpec.symbol, loadedUntilMs, end, undefined, signal);
      window = window.length ? window.concat(tail) : tail;
      loadedUntilMs = end;
    });
    inflightLoad = next.catch(() => {});
    return next;
  };

  const pipSize =
    effectiveSpec.digits === 2 || effectiveSpec.digits === 3 || effectiveSpec.digits === 5
      ? effectiveSpec.pointSize * 10
      : effectiveSpec.pointSize;

  const prevMetaStats = (resumeFromRun?.meta?.stats ?? {}) as Record<string, unknown>;
  const prevTelemetry = (prevMetaStats.telemetry ?? {}) as {
    walkWallMs?: number;
    mergeMs?: number;
    tradeSimMs?: number;
    openExtendMs?: number;
    candleLoadMs?: number;
    htfSeedMs?: number;
    dbSaveMs?: number;
    chunksTelemetry?: Array<{
      chunkIdx: number;
      steps: number;
      walkWallMs: number;
      workerSkewRatio: number;
      tradeSimMs: number;
      candleLoadMs: number;
      dbSaveMs: number;
    }>;
  };
  let totalSteps = Number(prevMetaStats.steps ?? 0);
  let totalElapsedMs = Number(prevMetaStats.elapsedMs ?? 0);
  let totalNodes = Number(prevMetaStats.nodes ?? 0);
  let totalOpenTrades = Number(prevMetaStats.openTrades ?? 0);
  let totalBoundaryOpen = Number(prevMetaStats.boundaryOpenTrades ?? 0);
  let totalBoundaryStillOpen = Number(prevMetaStats.boundaryStillOpenTrades ?? 0);
  let totalWalkWallMs = Number(prevTelemetry.walkWallMs ?? 0);
  let totalMergeMs = Number(prevTelemetry.mergeMs ?? 0);
  let totalTradeSimMs = Number(prevTelemetry.tradeSimMs ?? 0);
  let totalOpenExtendMs = Number(prevTelemetry.openExtendMs ?? 0);
  let totalCandleLoadMs = Number(prevTelemetry.candleLoadMs ?? 0);
  let totalHtfSeedMs = Number(prevTelemetry.htfSeedMs ?? 0);
  let totalDbSaveMs = Number(prevTelemetry.dbSaveMs ?? 0);
  const chunksTelemetry = Array.isArray(prevTelemetry.chunksTelemetry)
    ? [...prevTelemetry.chunksTelemetry]
    : [];

  if (!isResume) {
    await api.startRun({
      id: runId,
      symbol: effectiveSpec.symbol,
      fromMs: effectiveSpec.fromMs,
      toMs: effectiveSpec.toMs,
      stepSec: effectiveSpec.stepSec,
      spreadPips: effectiveSpec.spreadPips,
      htfAlignment: effectiveSpec.htfAlignment,
      chunkDays: engineSettings.chunkDays,
      chunksTotal,
      meta: {
        settings: effectiveSpec.settings,
        engineVersion: BACKTEST_ENGINE_VERSION,
        lineageVersion: LINEAGE_DATA_VERSION,
        settingsFingerprint: computeSettingsFingerprint(effectiveSpec.settings),
        chunkDays: engineSettings.chunkDays,
        warmupMs: effectiveSpec.warmupMs,
        runoffMs: effectiveSpec.runoffMs,
        pointSize: effectiveSpec.pointSize,
        digits: effectiveSpec.digits,
        pipSize,
        gapsAccepted,
      },
    });
  } else {
    await api.setRunStatus(runId, 'running', {
      chunksTotalOnResume: chunksTotal,
    });
  }

  const handleAbort = async (): Promise<ChunkedBacktestResult> => {
    const reason = getAbortReason?.() ?? 'cancel';
    if (reason === 'pause') {
      await api.setRunStatus(runId, 'paused', {
        pausedAtMs: Date.now(),
      });
      return {
        runId,
        status: 'paused',
        tradesCount: savedTradesCount,
        completedUntilMs,
        boundaryTradesCount: totalBoundaryOpen,
        boundaryStillOpenCount: totalBoundaryStillOpen,
      };
    }
    throw new Error('cancelled');
  };

  const idleWorkers: Worker[] = [];
  try {
    if (signal.aborted) return await handleAbort();
    for (let i = 0; i < remainingSlices.length; i++) {
      if (signal.aborted) return await handleAbort();

      const chunk = remainingSlices[i];
      const totalSpanMs = Math.max(1, effectiveSpec.toMs - effectiveSpec.fromMs);
      const baseChunkPct = ((chunk.fromMs - effectiveSpec.fromMs) / totalSpanMs) * 100;
      const chunkWeightPct = ((chunk.toMs - chunk.fromMs) / totalSpanMs) * 100;

      onProgress({
        chunkIdx: chunk.chunkIdx,
        chunksDone,
        chunksTotal,
        overallPct: Math.min(99, Math.round(baseChunkPct)),
        stage: 'loading',
        stageFa: `بارگذاری کندل‌های تکه ${i + 1} از ${remainingSlices.length}...`,
        completedUntilMs,
        savedTradesCount,
      });

      const m1FromMs = windowFromMs;
      const step = effectiveSpec.stepSec * 1000;
      // Finish the last execution bucket before extending exits in separate blocks.
      const m1ToMs = Math.min(effectiveSpec.toMs + effectiveSpec.runoffMs,
        Math.ceil((chunk.toMs + effectiveSpec.runoffMs) / step) * step);
      const loadT0 = performance.now();
      await loadThrough(m1ToMs);
      let m1 = sliceCandlesForSegment(window, m1FromMs, m1ToMs);
      const chunkCandleLoadMs = Math.max(0, performance.now() - loadT0);
      if (signal.aborted) return await handleAbort();

      // E-09: on a fresh run, load a longer 1m history ONCE, only to seed the HTF
      // candles (weekly/daily pivots) for the start — it is never walked step-by-step.
      let chunkHtfSeedMs = 0;
      if (!htfCarry) {
        const seedT0 = performance.now();
        const htfHistFromMs = m1FromMs - DEFAULT_HTF_HISTORY_MS;
        const hist = await loadM1(effectiveSpec.symbol, htfHistFromMs, m1FromMs, undefined, signal);
        if (signal.aborted) return await handleAbort();
        if (hist.length > 0) {
          htfCarry = buildSeedHtfFromM1(hist, m1FromMs, effectiveSpec.htfAlignment);
        }
        chunkHtfSeedMs = Math.max(0, performance.now() - seedT0);
      }

      const chunkSpec: BacktestRunSpec = {
        ...effectiveSpec,
        fromMs: chunk.fromMs,
        toMs: chunk.toMs,
        runoffMs: m1ToMs - chunk.toMs,
        // With node carry this controls the simulation slice, not the walk start.
        warmupMs: nodeCarry ? chunk.fromMs - m1FromMs : effectiveSpec.warmupMs,
      };

      const isLastChunk = chunk.toMs >= effectiveSpec.toMs;

      // Prefetch next chunk's M1 window in background while workers crunch the current chunk on CPU.
      if (!isLastChunk && i + 1 < remainingSlices.length && !signal.aborted) {
        const nextChunk = remainingSlices[i + 1];
        const nextM1ToMs = Math.min(
          effectiveSpec.toMs + effectiveSpec.runoffMs,
          Math.ceil((nextChunk.toMs + effectiveSpec.runoffMs) / step) * step,
        );
        void loadThrough(nextM1ToMs).catch(() => {});
      }

      // N-52: on a fresh chunk 0, cache ONLY raw structural warm-up timelines `[fromMs - warmupMs, fromMs)`.
      // `spentNodeKeys` is intentionally empty so tradePass re-evaluates warm-up entries with current spread/expiration!
      let chunkNodeCarry: NodeCarry | undefined = nodeCarry;
      let extraWarmupSteps = 0;
      const effectiveWarmupCache =
        warmupCache ??
        (params.api === undefined || params.api === backtestApi
          ? {
              get: async (key: string, sig?: AbortSignal) =>
                (await backtestApi.getWarmupCache(key, sig)) as NodeTimeline[] | null,
              set: async (key: string, timelines: NodeTimeline[], sig?: AbortSignal) => {
                await backtestApi.saveWarmupCache(key, timelines, sig);
              },
            }
          : undefined);
      if (
        !isResume &&
        !nodeCarry &&
        chunk.chunkIdx === 0 &&
        effectiveSpec.warmupMs > 0 &&
        effectiveWarmupCache
      ) {
        const warmupFromMs = chunk.fromMs - effectiveSpec.warmupMs;
        const m1WarmupSlice = sliceCandlesForSegment(m1, warmupFromMs, chunk.fromMs);
        const warmupKey = buildWarmupCacheKey({
          engineVersion: BACKTEST_ENGINE_VERSION,
          symbol: effectiveSpec.symbol,
          fromMs: chunk.fromMs,
          warmupMs: effectiveSpec.warmupMs,
          stepSec: effectiveSpec.stepSec,
          htfAlignment: effectiveSpec.htfAlignment,
          pointSize: effectiveSpec.pointSize,
          digits: effectiveSpec.digits,
          settings: effectiveSpec.settings,
          m1WarmupSlice,
          seedHtf: htfCarry,
        });
        let cachedWarmup: NodeTimeline[] | null = null;
        try {
          cachedWarmup = await effectiveWarmupCache.get(warmupKey, signal);
        } catch {
          cachedWarmup = null;
        }
        if (cachedWarmup) {
          chunkNodeCarry = { timelines: cachedWarmup, spentNodeKeys: [] };
        } else {
          const walked = walkRangeTimelines({
            spec: chunkSpec,
            m1,
            fromMs: warmupFromMs,
            toMs: chunk.fromMs,
            segments: 1,
            seedHtf: htfCarry,
            seedLastClosed: false,
            shouldCancel: () => signal.aborted,
          });
          if (signal.aborted) return await handleAbort();
          extraWarmupSteps = walked.stepsRun;
          chunkNodeCarry = { timelines: walked.timelines, spentNodeKeys: [] };
          try {
            await effectiveWarmupCache.set(warmupKey, walked.timelines, signal);
          } catch {
            // Non-fatal: cache write failure must not abort the backtest
          }
        }
      }

      const res = await executeChunk({
        ...(params.separateWarmup && !isResume && !chunkNodeCarry ? { separateWarmup: true } : {}),
        spec: chunkSpec,
        m1,
        workers: effectiveWorkers,
        idleWorkers,
        seedHtf: htfCarry,
        seedLastClosed: false,
        nodeCarry: chunkNodeCarry,
        signal,
        // K-01: a trade still open where this chunk's data ends is followed with later candles
        // until it closes instead of being dropped and re-traded by the next chunk.
        extend: isLastChunk
          ? undefined
          : {
              loadMore: async (fromMs, toMs) => {
                // Reuse near-term exit candles for subsequent chunks. More distant
                // blocks are streamed directly, never appended to the walk window.
                const cacheEnd = Math.min(toMs, m1ToMs + 30 * DAY_MS);
                if (fromMs >= cacheEnd) return loadM1(effectiveSpec.symbol, fromMs, toMs, undefined, signal);
                await loadThrough(cacheEnd);
                const cached = sliceCandlesForSegment(window, fromMs, cacheEnd);
                if (toMs === cacheEnd) return cached;
                return cached.concat(await loadM1(effectiveSpec.symbol, cacheEnd, toMs, undefined, signal));
              },
              untilMs: effectiveSpec.toMs + effectiveSpec.runoffMs,
              onProgress: (p) => {
                onProgress({
                  chunkIdx: chunk.chunkIdx,
                  chunksDone,
                  chunksTotal,
                  overallPct: Math.min(
                    99,
                    Math.round(baseChunkPct + chunkWeightPct * 0.95),
                  ),
                  stage: 'finalizing',
                  stageFa: `ادامهٔ ${p.openTrades} معاملهٔ بازِ تکه ${i + 1} از ${remainingSlices.length} تا بسته شدن...`,
                  completedUntilMs,
                  savedTradesCount,
                });
              },
            },
        onStage: (st) => {
          onProgress({
            chunkIdx: chunk.chunkIdx,
            chunksDone,
            chunksTotal,
            overallPct: Math.min(99, Math.round(baseChunkPct + chunkWeightPct * (st === 'finalizing' ? 0.9 : 0.1))),
            stage: st === 'finalizing' ? 'finalizing' : 'walking',
            stageFa:
              st === 'finalizing'
                ? `شبیه‌سازی معاملات تکه ${i + 1} از ${remainingSlices.length}...`
                : `پردازش ساختار تکه ${i + 1} از ${remainingSlices.length}...`,
            completedUntilMs,
            savedTradesCount,
          });
        },
        onProgress: (p) => {
          const frac = p.totalSteps > 0 ? p.doneSteps / p.totalSteps : 0;
          onProgress({
            chunkIdx: chunk.chunkIdx,
            chunksDone,
            chunksTotal,
            overallPct: Math.min(99, Math.round(baseChunkPct + chunkWeightPct * 0.85 * frac)),
            stage: 'walking',
            stageFa: `پردازش ساختار تکه ${i + 1} از ${remainingSlices.length}...`,
            completedUntilMs,
            savedTradesCount,
          });
        },
      });

      if (signal.aborted) return await handleAbort();

      totalSteps += res.stats.steps + extraWarmupSteps;
      // The merged timeline count includes the checkpoint itself. Count
      // additions only, and preserve unresolved trades across pause/resume.
      totalNodes += Math.max(0, res.stats.nodes - (nodeCarry?.timelines.length ?? 0));
      totalOpenTrades += res.stats.openTrades;
      totalElapsedMs += res.stats.elapsedMs;
      totalBoundaryOpen += res.stats.boundaryOpenTrades ?? 0;
      totalBoundaryStillOpen += res.stats.boundaryStillOpenTrades ?? 0;
      const chunkTel = res.stats.telemetry;
      totalWalkWallMs += chunkTel?.walkWallMs ?? 0;
      totalMergeMs += chunkTel?.mergeMs ?? 0;
      totalTradeSimMs += chunkTel?.tradeSimMs ?? 0;
      totalOpenExtendMs += chunkTel?.openExtendMs ?? 0;
      totalCandleLoadMs += chunkCandleLoadMs;
      totalHtfSeedMs += chunkHtfSeedMs;

      // Keep at least a full chart window even for short warm-ups and
      // weekends. Runoff belongs to exits, never to the prefix checkpoint.
      let end = m1.length;
      while (end && m1[end - 1].timestamp >= chunk.toMs) end--;
      const historyStart = end > DEFAULT_BAR_CAPS['1m']
        ? m1[end - DEFAULT_BAR_CAPS['1m']].timestamp
        : m1FromMs;
      windowFromMs = Math.min(chunk.toMs - effectiveSpec.warmupMs, historyStart);
      const nextHtfCarry = buildSeedHtfFromM1(m1, windowFromMs, effectiveSpec.htfAlignment, htfCarry);
      window = isLastChunk ? [] : sliceCandlesForSegment(window, windowFromMs, loadedUntilMs);

      // K-02: carry the merged timelines and every node already traded into the next chunk.
      // A legacy executeChunk that returns no `timelines` yields undefined -> next chunk falls
      // back to the walked warm-up instead of losing node state.
      const spentNodeKeys = [
        ...(nodeCarry?.spentNodeKeys ?? []),
        ...res.trades.map((t) => t.nodeKey),
        ...(res.warmupSpentNodeKeys ?? []),
      ];
      const pruneSpent =
        (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
          ?.FLAGPRO_PRUNE_SPENT === '1';
      const prunedTimelines = res.timelines
        ? pruneNodeCarryTimelines(res.timelines, chunk.toMs)
        : undefined;
      const nextNodeCarry: NodeCarry | undefined = prunedTimelines
        ? {
            timelines: prunedTimelines,
            spentNodeKeys: pruneSpent
              ? pruneSpentNodeKeys(spentNodeKeys, prunedTimelines, windowFromMs, nextHtfCarry)
              : Array.from(new Set(spentNodeKeys)),
          }
        : undefined;

      // Release large m1 array promptly before disk write and cooldown
      m1 = [];

      onProgress({
        chunkIdx: chunk.chunkIdx,
        chunksDone,
        chunksTotal,
        overallPct: Math.min(99, Math.round(baseChunkPct + chunkWeightPct * 0.95)),
        stage: 'saving',
        stageFa: `ذخیره تکه ${i + 1} در دیتابیس...`,
        completedUntilMs,
        savedTradesCount,
      });

      const saveT0 = performance.now();
      const pendingChunkTel = {
        chunkIdx: chunk.chunkIdx,
        steps: res.stats.steps,
        walkWallMs: +(chunkTel?.walkWallMs ?? 0).toFixed(1),
        workerSkewRatio: chunkTel?.workerSkewRatio ?? 1,
        ...(chunkTel?.segmentCache ? { segmentCache: chunkTel.segmentCache } : {}),
        ...(chunkTel?.warmupWalkMs === undefined ? {} : { warmupWalkMs: chunkTel.warmupWalkMs }),
        tradeSimMs: +(chunkTel?.tradeSimMs ?? 0).toFixed(1),
        candleLoadMs: +chunkCandleLoadMs.toFixed(1),
        dbSaveMs: 0,
      };
      const saved = await api.saveRunChunk(runId, {
        chunkIdx: chunk.chunkIdx,
        fromMs: chunk.fromMs,
        toMs: chunk.toMs,
        trades: res.trades,
        metaPatch: {
          htfCarry: nextHtfCarry,
          windowFromMs,
          nodeCarry: nextNodeCarry,
          stats: {
            steps: totalSteps,
            nodes: totalNodes,
            trades: savedTradesCount + res.trades.length,
            openTrades: totalOpenTrades,
            elapsedMs: totalElapsedMs,
            boundaryOpenTrades: totalBoundaryOpen,
            boundaryStillOpenTrades: totalBoundaryStillOpen,
            telemetry: {
              walkWallMs: +totalWalkWallMs.toFixed(1),
              mergeMs: +totalMergeMs.toFixed(1),
              tradeSimMs: +totalTradeSimMs.toFixed(1),
              openExtendMs: +totalOpenExtendMs.toFixed(1),
              candleLoadMs: +totalCandleLoadMs.toFixed(1),
              htfSeedMs: +totalHtfSeedMs.toFixed(1),
              dbSaveMs: +totalDbSaveMs.toFixed(1),
              barsPerSec: Math.round((totalSteps / Math.max(1, totalElapsedMs)) * 1000),
              peakHeapMb: chunkTel?.peakHeapMb ?? null,
              chunksTelemetry: [...chunksTelemetry, pendingChunkTel],
            },
          },
        },
      });
      const chunkDbSaveMs = Math.max(0, performance.now() - saveT0);
      totalDbSaveMs += chunkDbSaveMs;
      pendingChunkTel.dbSaveMs = +chunkDbSaveMs.toFixed(1);
      chunksTelemetry.push(pendingChunkTel);

      htfCarry = nextHtfCarry;
      nodeCarry = nextNodeCarry;
      chunksDone = saved.chunksDone;
      completedUntilMs = saved.completedUntilMs;
      savedTradesCount = saved.tradesCount;

      // Recycle idle worker isolates only when RSS crosses threshold or on relaxed 24-chunk cadence in Node.
      if (idleWorkers.length > 0 && shouldRecycleWorkerPool(i + 1) && i < remainingSlices.length - 1) {
        for (const w of idleWorkers) {
          try {
            w.terminate();
          } catch {}
        }
        idleWorkers.length = 0;
      }

      if (signal.aborted) return await handleAbort();

      if (i < remainingSlices.length - 1 && engineSettings.interChunkCooldownMs > 0) {
        onProgress({
          chunkIdx: chunk.chunkIdx,
          chunksDone,
          chunksTotal,
          overallPct: Math.min(99, Math.round(baseChunkPct + chunkWeightPct)),
          stage: 'cooldown',
          stageFa: 'آزادسازی حافظه مرورگر...',
          completedUntilMs,
          savedTradesCount,
        });
        await sleepAbortable(engineSettings.interChunkCooldownMs, signal);
      }
    }

    const fin = await api.finalizeRun(runId, {
      metaPatch: {
        stats: {
          steps: totalSteps,
          nodes: totalNodes,
          trades: savedTradesCount,
          openTrades: totalOpenTrades,
          elapsedMs: totalElapsedMs,
          boundaryOpenTrades: totalBoundaryOpen,
          boundaryStillOpenTrades: totalBoundaryStillOpen,
          telemetry: {
            walkWallMs: +totalWalkWallMs.toFixed(1),
            mergeMs: +totalMergeMs.toFixed(1),
            tradeSimMs: +totalTradeSimMs.toFixed(1),
            openExtendMs: +totalOpenExtendMs.toFixed(1),
            candleLoadMs: +totalCandleLoadMs.toFixed(1),
            htfSeedMs: +totalHtfSeedMs.toFixed(1),
            dbSaveMs: +totalDbSaveMs.toFixed(1),
            barsPerSec: Math.round((totalSteps / Math.max(1, totalElapsedMs)) * 1000),
            peakHeapMb: null,
            chunksTelemetry,
          },
        },
      },
    });

    onProgress({
      chunkIdx: Math.max(0, chunksTotal - 1),
      chunksDone,
      chunksTotal,
      overallPct: 100,
      stage: 'saving',
      stageFa: 'تکمیل نهایی بک‌تست',
      completedUntilMs: effectiveSpec.toMs,
      savedTradesCount: fin.tradesCount,
    });

    return {
      runId,
      status: 'completed',
      tradesCount: fin.tradesCount,
      completedUntilMs: effectiveSpec.toMs,
      boundaryTradesCount: totalBoundaryOpen,
      boundaryStillOpenCount: totalBoundaryStillOpen,
    };
  } catch (err) {
    if (isAbortErr(err, signal)) {
      return await handleAbort();
    }
    const msg = err instanceof Error ? err.message : String(err);
    const errStatus: StoredRunStatus = 'error';
    await api.setRunStatus(runId, errStatus, { lastError: msg }).catch(() => {});
    throw err;
  } finally {
    for (const worker of idleWorkers) worker.terminate();
  }
}
