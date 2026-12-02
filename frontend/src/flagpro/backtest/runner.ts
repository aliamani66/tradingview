import { Candle } from '../../types/chart';
import { runFlagProPipeline } from '../engine/pipeline';
import { AsOfMtfSlicer } from './asOfSlicer';
import {
  mergeSegmentTimelines,
  NodeTimeline,
  TimelineRecorder,
} from './nodeTimeline';
import { BacktestRunSpec } from './runSettings';
import { BacktestTrade, simulateTimelineTrades } from './tradePass';

const PROGRESS_CADENCE_STEPS = 500;

export interface BacktestProgress {
  doneSteps: number;
  totalSteps: number;
}

export interface BacktestRunResult {
  spec: BacktestRunSpec;
  trades: BacktestTrade[];
  stats: {
    steps: number;
    nodes: number;
    trades: number;
    openTrades: number;
    elapsedMs: number;
  };
}

export type WorkerRequest =
  | {
      type: 'walk';
      spec: BacktestRunSpec;
      m1: Float64Array;
      segFromMs: number;
      segToMs: number;
    }
  | { type: 'cancel' };

export type WorkerResponse =
  | { type: 'progress'; doneSteps: number; totalSteps: number }
  | { type: 'done'; timelines: NodeTimeline[]; stepsRun: number }
  | { type: 'error'; message: string }
  | { type: 'cancelled' };

export function requiredDataRange(spec: BacktestRunSpec): { fromMs: number; toMs: number } {
  return {
    fromMs: spec.fromMs - spec.warmupMs,
    toMs: spec.toMs + spec.runoffMs,
  };
}

export function splitSegments(
  spec: BacktestRunSpec,
  count: number,
): Array<{ fromMs: number; toMs: number }> {
  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((spec.toMs - spec.fromMs) / stepMs));
  if (totalSteps === 0) return [];

  const n = Math.max(1, Math.min(Math.floor(count), totalSteps));
  const out: Array<{ fromMs: number; toMs: number }> = [];
  const baseSteps = Math.floor(totalSteps / n);
  const rem = totalSteps % n;

  let curStep = 0;
  for (let i = 0; i < n; i++) {
    const segSteps = baseSteps + (i < rem ? 1 : 0);
    const segFromMs = spec.fromMs + curStep * stepMs;
    curStep += segSteps;
    const segToMs =
      i === n - 1 ? spec.toMs : Math.min(spec.toMs, spec.fromMs + curStep * stepMs);
    out.push({ fromMs: segFromMs, toMs: segToMs });
  }
  return out;
}

export function packCandlesToFloat64(candles: Candle[]): Float64Array {
  const buf = new Float64Array(candles.length * 6);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const base = i * 6;
    buf[base] = c.timestamp;
    buf[base + 1] = c.open;
    buf[base + 2] = c.high;
    buf[base + 3] = c.low;
    buf[base + 4] = c.close;
    buf[base + 5] = c.volume || 0;
  }
  return buf;
}

export function unpackCandlesFromFloat64(buf: Float64Array): Candle[] {
  const n = Math.floor(buf.length / 6);
  const out: Candle[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const base = i * 6;
    out[i] = {
      timestamp: buf[base],
      open: buf[base + 1],
      high: buf[base + 2],
      low: buf[base + 3],
      close: buf[base + 4],
      volume: buf[base + 5],
    };
  }
  return out;
}

function walkSegmentInternal(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  segFromMs: number;
  segToMs: number;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
}): { timelines: NodeTimeline[]; stepsRun: number } {
  const { spec, m1, segFromMs, segToMs, onProgress, shouldCancel } = params;
  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((segToMs - segFromMs) / stepMs));
  if (totalSteps === 0 || m1.length === 0) {
    return { timelines: [], stepsRun: 0 };
  }

  const slicer = new AsOfMtfSlicer(m1, spec.htfAlignment);
  // Warm up slicer strictly to the previous step (`segFromMs - stepMs`) so `segFromMs` itself
  // detects newly visible bars identically whether it is at a segment start or mid-segment!
  const preView = slicer.advanceTo(segFromMs - stepMs);
  const preM1 = preView.mtfCandles['1m'] ?? [];
  let lastSeenM1Ts = preM1.length > 0 ? preM1[preM1.length - 1].timestamp : -Infinity;

  const recorder = new TimelineRecorder(spec.settings, spec.htfAlignment);
  let iterCount = 0;
  let stepsRun = 0;

  for (let T = segFromMs; T < segToMs; T += stepMs) {
    if (iterCount % PROGRESS_CADENCE_STEPS === 0) {
      if (shouldCancel?.()) {
        throw new Error('cancelled');
      }
      if (iterCount > 0 && onProgress) {
        onProgress({ doneSteps: iterCount, totalSteps });
      }
    }
    iterCount++;

    const view = slicer.advanceTo(T);
    const curM1 = view.mtfCandles['1m'] ?? [];
    const curLastTs = curM1.length > 0 ? curM1[curM1.length - 1].timestamp : -Infinity;

    // Skip weekend / holiday steps where no new 1m candle closed since the previous step
    if (curLastTs === lastSeenM1Ts) {
      continue;
    }
    lastSeenM1Ts = curLastTs;

    const snap = runFlagProPipeline({
      symbol: spec.symbol,
      chartTf: '1m',
      chartCandles: curM1,
      mtfCandles: view.mtfCandles,
      settings: spec.settings,
      pointSize: spec.pointSize,
      digits: spec.digits,
      mode: 'labels_only',
    });

    recorder.observe(T, snap.boxes, snap.allIndepPivots ?? []);
    stepsRun++;
  }

  if (shouldCancel?.()) {
    throw new Error('cancelled');
  }
  onProgress?.({ doneSteps: totalSteps, totalSteps });

  return { timelines: recorder.finish(), stepsRun };
}

export function walkSegment(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  segFromMs: number;
  segToMs: number;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
}): NodeTimeline[] {
  return walkSegmentInternal(params).timelines;
}

export function runBacktestSync(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  segments?: number;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
}): BacktestRunResult {
  const { spec, m1, segments = 1, onProgress, shouldCancel } = params;
  const startedAt = Date.now();
  const segList = splitSegments(spec, segments);
  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((spec.toMs - spec.fromMs) / stepMs));

  const segTimelines: NodeTimeline[][] = [];
  let completedSegSteps = 0;
  let totalStepsRun = 0;

  for (const seg of segList) {
    const segTotalSteps = Math.max(0, Math.ceil((seg.toMs - seg.fromMs) / stepMs));
    const { timelines, stepsRun } = walkSegmentInternal({
      spec,
      m1,
      segFromMs: seg.fromMs,
      segToMs: seg.toMs,
      shouldCancel,
      onProgress: onProgress
        ? (p) =>
            onProgress({
              doneSteps: Math.min(totalSteps, completedSegSteps + p.doneSteps),
              totalSteps,
            })
        : undefined,
    });
    segTimelines.push(timelines);
    completedSegSteps += segTotalSteps;
    totalStepsRun += stepsRun;
  }

  const merged = mergeSegmentTimelines(
    segTimelines,
    segList.map((s) => s.fromMs),
  );
  const trades = simulateTimelineTrades({ timelines: merged, m1, spec });
  const openTrades = trades.filter((t) => t.isOpen).length;

  return {
    spec,
    trades,
    stats: {
      steps: totalStepsRun,
      nodes: merged.length,
      trades: trades.length,
      openTrades,
      elapsedMs: Math.max(0, Date.now() - startedAt),
    },
  };
}

export async function runBacktestInWorkers(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  workers?: number;
  onProgress?: (p: BacktestProgress) => void;
  signal?: AbortSignal;
}): Promise<BacktestRunResult> {
  const { spec, m1, workers, onProgress, signal } = params;

  if (signal?.aborted) {
    throw new Error('cancelled');
  }

  const hw =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4;
  const workerCount = Math.max(1, workers ?? Math.min(8, Math.max(1, hw - 1)));

  if (typeof Worker === 'undefined') {
    return runBacktestSync({
      spec,
      m1,
      segments: workerCount,
      onProgress,
      shouldCancel: () => Boolean(signal?.aborted),
    });
  }

  const startedAt = Date.now();
  const segList = splitSegments(spec, workerCount);
  if (segList.length === 0) {
    return {
      spec,
      trades: [],
      stats: { steps: 0, nodes: 0, trades: 0, openTrades: 0, elapsedMs: 0 },
    };
  }

  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((spec.toMs - spec.fromMs) / stepMs));
  const basePacked = packCandlesToFloat64(m1);

  const perWorkerDone = new Array<number>(segList.length).fill(0);
  const activeWorkers: Worker[] = [];

  const reportCombined = () => {
    if (!onProgress) return;
    let sum = 0;
    for (let i = 0; i < perWorkerDone.length; i++) sum += perWorkerDone[i];
    onProgress({ doneSteps: Math.min(totalSteps, sum), totalSteps });
  };

  const terminateAll = () => {
    for (const w of activeWorkers) {
      try {
        w.terminate();
      } catch {
        // ignore
      }
    }
  };

  let abortHandler: (() => void) | null = null;

  try {
    const promises = segList.map(
      (seg, idx) =>
        new Promise<{ timelines: NodeTimeline[]; stepsRun: number }>((resolve, reject) => {
          const worker = new Worker(new URL('./backtest.worker.ts', import.meta.url), {
            type: 'module',
          });
          activeWorkers.push(worker);

          const copy = new Float64Array(basePacked);
          const segTotal = Math.max(0, Math.ceil((seg.toMs - seg.fromMs) / stepMs));

          worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
            const msg = ev.data;
            if (!msg) return;
            if (msg.type === 'progress') {
              perWorkerDone[idx] = msg.doneSteps;
              reportCombined();
            } else if (msg.type === 'done') {
              perWorkerDone[idx] = segTotal;
              reportCombined();
              worker.terminate();
              resolve({ timelines: msg.timelines, stepsRun: msg.stepsRun });
            } else if (msg.type === 'cancelled') {
              worker.terminate();
              reject(new Error('cancelled'));
            } else if (msg.type === 'error') {
              worker.terminate();
              reject(new Error(msg.message || 'Backtest worker failed'));
            }
          };

          worker.onerror = (err) => {
            worker.terminate();
            reject(new Error(err.message || 'Backtest worker error'));
          };

          const req: WorkerRequest = {
            type: 'walk',
            spec,
            m1: copy,
            segFromMs: seg.fromMs,
            segToMs: seg.toMs,
          };
          worker.postMessage(req, [copy.buffer]);
        }),
    );

    if (signal) {
      abortHandler = () => {
        for (const w of activeWorkers) {
          try {
            w.postMessage({ type: 'cancel' } satisfies WorkerRequest);
          } catch {
            // ignore
          }
        }
        terminateAll();
      };
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    const results = await Promise.all(promises);
    if (signal?.aborted) {
      throw new Error('cancelled');
    }

    const merged = mergeSegmentTimelines(
      results.map((r) => r.timelines),
      segList.map((s) => s.fromMs),
    );
    const totalStepsRun = results.reduce((acc, r) => acc + r.stepsRun, 0);
    const trades = simulateTimelineTrades({ timelines: merged, m1, spec });
    const openTrades = trades.filter((t) => t.isOpen).length;

    return {
      spec,
      trades,
      stats: {
        steps: totalStepsRun,
        nodes: merged.length,
        trades: trades.length,
        openTrades,
        elapsedMs: Math.max(0, Date.now() - startedAt),
      },
    };
  } finally {
    if (signal && abortHandler) {
      signal.removeEventListener('abort', abortHandler);
    }
    terminateAll();
  }
}
