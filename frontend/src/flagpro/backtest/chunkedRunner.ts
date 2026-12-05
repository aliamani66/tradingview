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
  runBacktestInWorkers,
} from './runner';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from './runSettings';
import { BacktestTrade } from './tradePass';

const DAY_MS = 86_400_000;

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

export function markBoundaryTruncatedTrades(
  trades: BacktestTrade[],
  isLastChunk: boolean,
): BacktestTrade[] {
  if (isLastChunk) return trades;
  return trades.map((t) => (t.isOpen ? { ...t, boundaryTruncated: true } : t));
}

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
    return (a.nodeKey || a.id || '').localeCompare(b.nodeKey || b.id || '');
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
    onProgress?: (p: BacktestProgress) => void;
    onStage?: (stage: BacktestStage) => void;
    signal?: AbortSignal;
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

  const pipSize =
    effectiveSpec.digits === 2 || effectiveSpec.digits === 3 || effectiveSpec.digits === 5
      ? effectiveSpec.pointSize * 10
      : effectiveSpec.pointSize;

  const prevMetaStats = (resumeFromRun?.meta?.stats ?? {}) as Record<string, number>;
  let totalSteps = Number(prevMetaStats.steps ?? 0);
  let totalElapsedMs = Number(prevMetaStats.elapsedMs ?? 0);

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

      const preparedSeed =
        htfCarry && m1.length > 0
          ? sliceSeedHtfForM1Start(htfCarry, m1[0].timestamp, effectiveSpec.htfAlignment)
          : { seedHtf: htfCarry, seedLastClosed: Boolean(htfCarry) };

      const chunkSpec: BacktestRunSpec = {
        ...effectiveSpec,
        fromMs: chunk.fromMs,
        toMs: chunk.toMs,
      };

      const res = await executeChunk({
        spec: chunkSpec,
        m1,
        workers: effectiveWorkers,
        seedHtf: preparedSeed.seedHtf,
        seedLastClosed: preparedSeed.seedLastClosed,
        signal,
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

      const isLastChunk = chunk.toMs >= effectiveSpec.toMs;
      const taggedTrades = markBoundaryTruncatedTrades(res.trades, isLastChunk);
      const nextHtfCarry = buildSeedHtfFromM1(
        m1,
        chunk.toMs,
        effectiveSpec.htfAlignment,
        preparedSeed.seedHtf,
        preparedSeed.seedLastClosed,
      );

      // Release large m1 array promptly before disk write and cooldown
      m1 = [];

      totalSteps += res.stats.steps;
      totalElapsedMs += res.stats.elapsedMs;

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
        trades: taggedTrades,
        metaPatch: {
          htfCarry: nextHtfCarry,
          stats: {
            steps: totalSteps,
            nodes: res.stats.nodes,
            trades: savedTradesCount,
            openTrades: res.stats.openTrades,
            elapsedMs: totalElapsedMs,
          },
        },
      });

      htfCarry = nextHtfCarry;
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
