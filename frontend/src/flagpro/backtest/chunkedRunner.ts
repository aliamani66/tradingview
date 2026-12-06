import { Candle } from '../../types/chart';
import { mergeLoadedSettings } from '../store/useFlagProStore';
import {
  buildSeedHtfFromM1,
  HtfSeedMap,
  sliceSeedHtfForM1Start,
} from './asOfSlicer';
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
} from './runner';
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
 * K-03: bump when backtest engine logic changes. A stored run whose engine version differs
 * must never be resumed silently with new math.
 */
export const BACKTEST_ENGINE_VERSION = 1;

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
 * How far past a chunk's own data the exit of a still-open trade is followed (K-01). It only
 * bounds memory on very long runs: a trade that is still open this far after the border is kept
 * as open, never dropped.
 */
export const OPEN_TRADE_EXTENSION_MAX_MS = 180 * DAY_MS;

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
    ? buildBacktestSettings(mergeLoadedSettings(meta.settings))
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
      typeof meta.warmupMs === 'number' && meta.warmupMs > 0
        ? meta.warmupMs
        : fallbackSpec.warmupMs || DEFAULT_WARMUP_MS,
    runoffMs:
      typeof meta.runoffMs === 'number' && meta.runoffMs > 0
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
    spec: BacktestRunSpec;
    m1: Candle[];
    workers?: number;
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
  // An old saved run without it falls back to re-walking the warm-up (E-01) instead of crashing.
  let nodeCarry: NodeCarry | undefined = isResume
    ? ((resumeFromRun!.meta?.nodeCarry as NodeCarry | undefined) ?? undefined)
    : undefined;

  const pipSize =
    effectiveSpec.digits === 2 || effectiveSpec.digits === 3 || effectiveSpec.digits === 5
      ? effectiveSpec.pointSize * 10
      : effectiveSpec.pointSize;

  const prevMetaStats = (resumeFromRun?.meta?.stats ?? {}) as Record<string, number>;
  let totalSteps = Number(prevMetaStats.steps ?? 0);
  let totalElapsedMs = Number(prevMetaStats.elapsedMs ?? 0);
  let totalBoundaryOpen = Number(prevMetaStats.boundaryOpenTrades ?? 0);
  let totalBoundaryStillOpen = Number(prevMetaStats.boundaryStillOpenTrades ?? 0);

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

      const m1FromMs = chunk.fromMs - effectiveSpec.warmupMs;
      const m1ToMs = chunk.toMs + effectiveSpec.runoffMs;
      let m1 = await loadM1(effectiveSpec.symbol, m1FromMs, m1ToMs, undefined, signal);
      if (signal.aborted) return await handleAbort();

      // E-09: on a fresh run, load a longer 1m history ONCE, only to seed the HTF
      // candles (weekly/daily pivots) for the start — it is never walked step-by-step.
      if (!htfCarry && m1.length > 0) {
        const htfHistFromMs = m1FromMs - DEFAULT_HTF_HISTORY_MS;
        const hist = await loadM1(effectiveSpec.symbol, htfHistFromMs, m1FromMs, undefined, signal);
        if (signal.aborted) return await handleAbort();
        if (hist.length > 0) {
          htfCarry = buildSeedHtfFromM1(hist, m1FromMs, effectiveSpec.htfAlignment);
        }
      }

      const preparedSeed =
        htfCarry && m1.length > 0
          ? sliceSeedHtfForM1Start(htfCarry, m1[0].timestamp, effectiveSpec.htfAlignment)
          : { seedHtf: htfCarry, seedLastClosed: Boolean(htfCarry) };

      const chunkSpec: BacktestRunSpec = {
        ...effectiveSpec,
        fromMs: chunk.fromMs,
        toMs: chunk.toMs,
      };

      const isLastChunk = chunk.toMs >= effectiveSpec.toMs;

      const res = await executeChunk({
        spec: chunkSpec,
        m1,
        workers: effectiveWorkers,
        seedHtf: preparedSeed.seedHtf,
        seedLastClosed: preparedSeed.seedLastClosed,
        nodeCarry,
        signal,
        // K-01: a trade still open where this chunk's data ends is followed with later candles
        // until it closes instead of being dropped and re-traded by the next chunk.
        extend: isLastChunk
          ? undefined
          : {
              loadMore: (fromMs, toMs) =>
                loadM1(effectiveSpec.symbol, fromMs, toMs, undefined, signal),
              untilMs: Math.min(
                effectiveSpec.toMs + effectiveSpec.runoffMs,
                chunk.toMs + effectiveSpec.runoffMs + OPEN_TRADE_EXTENSION_MAX_MS,
              ),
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

      totalSteps += res.stats.steps;
      totalElapsedMs += res.stats.elapsedMs;
      totalBoundaryOpen += res.stats.boundaryOpenTrades ?? 0;
      totalBoundaryStillOpen += res.stats.boundaryStillOpenTrades ?? 0;

      const nextHtfCarry = buildSeedHtfFromM1(
        m1,
        chunk.toMs,
        effectiveSpec.htfAlignment,
        preparedSeed.seedHtf,
        preparedSeed.seedLastClosed,
      );

      // K-02: carry the merged timelines and every node already traded into the next chunk.
      // A legacy executeChunk that returns no `timelines` yields undefined -> next chunk falls
      // back to the walked warm-up instead of losing node state.
      const spentNodeKeys = [...(nodeCarry?.spentNodeKeys ?? []), ...res.trades.map((t) => t.nodeKey)];
      const nextNodeCarry: NodeCarry | undefined = res.timelines
        ? { timelines: res.timelines, spentNodeKeys: Array.from(new Set(spentNodeKeys)) }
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

      const saved = await api.saveRunChunk(runId, {
        chunkIdx: chunk.chunkIdx,
        fromMs: chunk.fromMs,
        toMs: chunk.toMs,
        trades: res.trades,
        metaPatch: {
          htfCarry: nextHtfCarry,
          nodeCarry: nextNodeCarry,
          stats: {
            steps: totalSteps,
            nodes: res.stats.nodes,
            trades: savedTradesCount,
            openTrades: res.stats.openTrades,
            elapsedMs: totalElapsedMs,
            boundaryOpenTrades: totalBoundaryOpen,
            boundaryStillOpenTrades: totalBoundaryStillOpen,
          },
        },
      });

      htfCarry = nextHtfCarry;
      nodeCarry = nextNodeCarry;
      chunksDone = saved.chunksDone;
      completedUntilMs = saved.completedUntilMs;
      savedTradesCount = saved.tradesCount;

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
          nodes: 0,
          trades: savedTradesCount,
          openTrades: 0,
          elapsedMs: totalElapsedMs,
          boundaryOpenTrades: totalBoundaryOpen,
          boundaryStillOpenTrades: totalBoundaryStillOpen,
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
  }
}
