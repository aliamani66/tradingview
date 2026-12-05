import { Candle } from '../../types/chart';
import { runFlagProPipeline } from '../engine/pipeline';
import { AsOfMtfSlicer, buildSeedHtfFromM1, HtfSeedMap } from './asOfSlicer';
import {
  mergeSegmentTimelines,
  NodeTimeline,
  TimelineRecorder,
} from './nodeTimeline';
import { BacktestRunSpec } from './runSettings';
import { BacktestTrade, simulateTimelineTrades } from './tradePass';

const PROGRESS_CADENCE_STEPS = 500;
const M1_MS = 60_000;
/** Size of each extra fetch used to follow a still-open trade to its exit. */
const DEFAULT_EXTENSION_BLOCK_MS = 30 * 86_400_000;

export interface BacktestProgress {
  doneSteps: number;
  totalSteps: number;
}

export type BacktestStage = 'walking' | 'finalizing';

/**
 * Node state carried from one chunk of a chunked backtest into the next (K-02): the merged node
 * timelines so far (so first-seen times are not re-aged) and the node keys already traded
 * (so they are not re-traded). A chunk without it falls back to re-walking the warm-up (E-01).
 */
export interface NodeCarry {
  timelines: NodeTimeline[];
  spentNodeKeys: string[];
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
    /** Trades that were still open where this run's own data ended and were followed further. */
    boundaryOpenTrades?: number;
    /** Of those, the ones still open where the followed data ended. */
    boundaryStillOpenTrades?: number;
  };
  /** Merged node timelines of this run (K-02): the state the next chunk must carry. */
  timelines?: NodeTimeline[];
}

/**
 * How a caller lets still-open trades be followed past the candles it already loaded.
 * An exit only needs the candles after the entry, so they are fetched in blocks and only the
 * still-open nodes are simulated again.
 */
export interface OpenTradeExtension {
  /** Returns the 1m candles inside `[fromMs, toMs)`; an empty array means there is none in that block. */
  loadMore: (fromMs: number, toMs: number) => Promise<Candle[]>;
  /** Latest timestamp the exit walk may reach. */
  untilMs: number;
  blockMs?: number;
  onProgress?: (p: { openTrades: number; loadedBars: number }) => void;
}

type FinalizeOutcome = { trades: BacktestTrade[]; nodeCount: number; timelines?: NodeTimeline[] };
type FinalizeFn = (
  m1: Candle[],
  onlyNodeKeys?: Set<string>,
) => FinalizeOutcome | Promise<FinalizeOutcome>;

function sortTrades(trades: BacktestTrade[]): BacktestTrade[] {
  trades.sort((a, b) => {
    if (a.entryTimeMs !== b.entryTimeMs) return a.entryTimeMs - b.entryTimeMs;
    return a.nodeKey.localeCompare(b.nodeKey);
  });
  return trades;
}

/**
 * Runs the trade pass, then (when `extend` is given) follows every trade that is still open with
 * later candles until it closes, the allowed horizon is reached, or the data ends. A trade that
 * never closes is kept as open; nothing is dropped.
 */
export async function finalizeWithOpenTradeExtension(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  segTimelines: NodeTimeline[][];
  segStartsMs: number[];
  /** Node timelines carried from previous chunks (K-02); merged in before the trade pass. */
  priorTimelines?: NodeTimeline[];
  /** Node keys already traded in previous chunks (K-02); they feed the passport pool only. */
  skipNodeKeys?: Set<string>;
  /** E-08: HTF candles carried from before the loaded 1m window, for the ATR series. */
  seedHtf?: HtfSeedMap;
  extend?: OpenTradeExtension;
  runFinalize?: FinalizeFn;
  shouldCancel?: () => boolean;
}): Promise<FinalizeOutcome & { boundaryOpenTrades: number; boundaryStillOpenTrades: number }> {
  const { spec, m1, segTimelines, segStartsMs, priorTimelines, skipNodeKeys, seedHtf, extend, runFinalize, shouldCancel } = params;
  const allSegTimelines = priorTimelines ? [priorTimelines, ...segTimelines] : segTimelines;
  const allSegStartsMs = priorTimelines ? [spec.fromMs, ...segStartsMs] : segStartsMs;
  const finalize: FinalizeFn =
    runFinalize ??
    ((simM1, onlyNodeKeys) =>
      finalizeSegmentsSync({
        spec,
        m1: simM1,
        segTimelines: allSegTimelines,
        segStartsMs: allSegStartsMs,
        onlyNodeKeys,
        skipNodeKeys,
        seedHtf,
      }));

  const first = await finalize(m1);
  let trades = first.trades;
  const nodeCount = first.nodeCount;
  let timelines = first.timelines;
  if (!extend) {
    return { trades, nodeCount, timelines, boundaryOpenTrades: 0, boundaryStillOpenTrades: 0 };
  }

  const openKeysOf = (list: BacktestTrade[]) =>
    new Set(list.filter((t) => t.isOpen).map((t) => t.nodeKey));
  let openKeys = openKeysOf(trades);
  const boundaryOpenTrades = openKeys.size;

  let simM1 = m1;
  let lastTs = m1.length > 0 ? m1[m1.length - 1].timestamp : extend.untilMs - M1_MS;
  let fetchFromMs = lastTs + M1_MS;
  const blockMs = Math.max(M1_MS, extend.blockMs ?? DEFAULT_EXTENSION_BLOCK_MS);

  while (openKeys.size > 0 && fetchFromMs < extend.untilMs) {
    if (shouldCancel?.()) throw new Error('cancelled');
    const fetchToMs = Math.min(extend.untilMs, fetchFromMs + blockMs);
    const more = await extend.loadMore(fetchFromMs, fetchToMs);
    fetchFromMs = fetchToMs;
    const extra = more.filter((c) => c.timestamp > lastTs && c.timestamp < fetchToMs);
    if (extra.length === 0) continue;

    simM1 = [...simM1, ...extra];
    lastTs = extra[extra.length - 1].timestamp;
    const cont = await finalize(simM1, openKeys);
    const contKeys = new Set(cont.trades.map((t) => t.nodeKey));
    trades = sortTrades([...trades.filter((t) => !contKeys.has(t.nodeKey)), ...cont.trades]);
    openKeys = openKeysOf(cont.trades);
    extend.onProgress?.({ openTrades: openKeys.size, loadedBars: extra.length });
  }

  return { trades, nodeCount, timelines, boundaryOpenTrades, boundaryStillOpenTrades: openKeys.size };
}

export type WorkerRequest =
  | {
      type: 'walk';
      spec: BacktestRunSpec;
      m1: Float64Array;
      segFromMs: number;
      segToMs: number;
      seedHtf?: HtfSeedMap;
      seedLastClosed?: boolean;
    }
  | {
      type: 'finalize';
      spec: BacktestRunSpec;
      m1: Float64Array;
      segTimelines: NodeTimeline[][];
      segStartsMs: number[];
      onlyNodeKeys?: string[];
      skipNodeKeys?: string[];
      seedHtf?: HtfSeedMap;
    }
  | { type: 'cancel' };

export type WorkerResponse =
  | { type: 'progress'; doneSteps: number; totalSteps: number }
  | { type: 'done'; timelines: NodeTimeline[]; stepsRun: number }
  | { type: 'finalized'; trades: BacktestTrade[]; nodeCount: number; timelines?: NodeTimeline[] }
  | { type: 'error'; message: string }
  | { type: 'cancelled' };

function lowerBoundCandleTs(candles: Candle[], targetMs: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid].timestamp < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Slices sorted `m1` candles strictly to `[fromMs, toMs)` via binary search. */
export function sliceCandlesForSegment(
  m1: Candle[],
  fromMs: number,
  toMs: number,
): Candle[] {
  if (m1.length === 0 || toMs <= fromMs) return [];
  const start = lowerBoundCandleTs(m1, fromMs);
  const end = lowerBoundCandleTs(m1, toMs);
  if (end <= start) return [];
  return m1.slice(start, end);
}

function buildSegmentSeed(
  m1: Candle[],
  segSliceStartMs: number,
  spec: BacktestRunSpec,
  seedHtf?: HtfSeedMap,
  seedLastClosed = false,
): { seedHtf?: HtfSeedMap; seedLastClosed: boolean } {
  if (m1.length > 0 && segSliceStartMs > m1[0].timestamp) {
    return {
      seedHtf: buildSeedHtfFromM1(
        m1,
        segSliceStartMs,
        spec.htfAlignment,
        seedHtf,
        seedLastClosed,
      ),
      seedLastClosed: false,
    };
  }
  return { seedHtf, seedLastClosed };
}

export function requiredDataRange(spec: BacktestRunSpec): { fromMs: number; toMs: number } {
  return {
    fromMs: spec.fromMs - spec.warmupMs,
    toMs: spec.toMs + spec.runoffMs,
  };
}

/**
 * The spec a run actually walks (E-01). The warm-up is walked too, so a node that is already
 * alive at `spec.fromMs` keeps the time it was first seen instead of counting as new there.
 * Entries are still only taken from `spec.fromMs` on (see `simulateTimelineTrades`).
 * shortcut: a node first seen more than `warmupMs` before the start (1D/1W nodes, whose life is
 * 60+ days) still counts as new there; upgrade when the warm-up history gets longer (E-09).
 */
export function withWalkedWarmup(spec: BacktestRunSpec): BacktestRunSpec {
  return { ...spec, fromMs: spec.fromMs - spec.warmupMs };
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
  seedHtf?: HtfSeedMap;
  seedLastClosed?: boolean;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
}): { timelines: NodeTimeline[]; stepsRun: number } {
  const {
    spec,
    m1,
    segFromMs,
    segToMs,
    seedHtf,
    seedLastClosed = false,
    onProgress,
    shouldCancel,
  } = params;
  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((segToMs - segFromMs) / stepMs));
  if (totalSteps === 0 || m1.length === 0) {
    return { timelines: [], stepsRun: 0 };
  }

  const slicer = new AsOfMtfSlicer(m1, spec.htfAlignment, undefined, seedHtf, seedLastClosed);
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
      // The last 1m bar at T is closed (slicer guarantee); without this every pivot that
      // confirms exactly at T registers one step late vs replay/live (E-05).
      replayTimeMs: T,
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

export function walkSegmentWithStats(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  segFromMs: number;
  segToMs: number;
  seedHtf?: HtfSeedMap;
  seedLastClosed?: boolean;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
}): { timelines: NodeTimeline[]; stepsRun: number } {
  return walkSegmentInternal(params);
}

export function walkSegment(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  segFromMs: number;
  segToMs: number;
  seedHtf?: HtfSeedMap;
  seedLastClosed?: boolean;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
}): NodeTimeline[] {
  return walkSegmentInternal(params).timelines;
}

export function finalizeSegmentsSync(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  segTimelines: NodeTimeline[][];
  segStartsMs: number[];
  onlyNodeKeys?: Set<string>;
  skipNodeKeys?: Set<string>;
  /** E-08: HTF candles carried from before the loaded 1m window, for the ATR series. */
  seedHtf?: HtfSeedMap;
}): { trades: BacktestTrade[]; nodeCount: number; timelines: NodeTimeline[] } {
  const { spec, m1, segTimelines, segStartsMs, onlyNodeKeys, skipNodeKeys, seedHtf } = params;
  const merged = mergeSegmentTimelines(segTimelines, segStartsMs);
  const trades = simulateTimelineTrades({
    timelines: merged,
    m1,
    spec,
    onlyNodeKeys,
    skipNodeKeys,
    seedHtf,
  });
  return { trades, nodeCount: merged.length, timelines: merged };
}

export function runBacktestSync(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  segments?: number;
  seedHtf?: HtfSeedMap;
  seedLastClosed?: boolean;
  /** Node state carried from previous chunks (K-02); when absent the warm-up is walked (E-01). */
  nodeCarry?: NodeCarry;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
  /** Receives the walked timelines before the trade pass (used to continue still-open trades later). */
  collectTimelines?: (segTimelines: NodeTimeline[][], segStartsMs: number[]) => void;
}): BacktestRunResult {
  const {
    spec,
    m1,
    segments = 1,
    seedHtf,
    seedLastClosed = false,
    nodeCarry,
    onProgress,
    shouldCancel,
    collectTimelines,
  } = params;
  const startedAt = Date.now();
  // K-02: with carried timelines the warm-up walk is skipped — its only job was recording
  // first-seen times, which the carry already has. The slice still starts at
  // `fromMs - warmupMs` so the pipeline keeps the warm-up candle history for indicators/ATR.
  const walkSpec = nodeCarry ? spec : withWalkedWarmup(spec);
  const segList = splitSegments(walkSpec, segments);
  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((walkSpec.toMs - walkSpec.fromMs) / stepMs));

  const segTimelines: NodeTimeline[][] = [];
  let completedSegSteps = 0;
  let totalStepsRun = 0;

  for (const seg of segList) {
    const segTotalSteps = Math.max(0, Math.ceil((seg.toMs - seg.fromMs) / stepMs));
    const segSliceStart = seg.fromMs - spec.warmupMs;
    const segSeed = buildSegmentSeed(m1, segSliceStart, spec, seedHtf, seedLastClosed);
    const segM1 = sliceCandlesForSegment(m1, segSliceStart, seg.toMs);
    const { timelines, stepsRun } = walkSegmentInternal({
      spec,
      m1: segM1,
      segFromMs: seg.fromMs,
      segToMs: seg.toMs,
      seedHtf: segSeed.seedHtf,
      seedLastClosed: segSeed.seedLastClosed,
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

  const simM1 = sliceCandlesForSegment(
    m1,
    spec.fromMs - spec.warmupMs,
    spec.toMs + spec.runoffMs,
  );
  collectTimelines?.(segTimelines, segList.map((s) => s.fromMs));
  const allSegTimelines = nodeCarry ? [nodeCarry.timelines, ...segTimelines] : segTimelines;
  const allSegStartsMs = nodeCarry
    ? [spec.fromMs, ...segList.map((s) => s.fromMs)]
    : segList.map((s) => s.fromMs);
  const { trades, nodeCount, timelines } = finalizeSegmentsSync({
    spec,
    m1: simM1.length > 0 ? simM1 : m1,
    segTimelines: allSegTimelines,
    segStartsMs: allSegStartsMs,
    skipNodeKeys: nodeCarry ? new Set(nodeCarry.spentNodeKeys) : undefined,
  });
  const openTrades = trades.filter((t) => t.isOpen).length;

  return {
    spec,
    trades,
    timelines,
    stats: {
      steps: totalStepsRun,
      nodes: nodeCount,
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
  seedHtf?: HtfSeedMap;
  seedLastClosed?: boolean;
  /** Node state carried from previous chunks (K-02); when absent the warm-up is walked (E-01). */
  nodeCarry?: NodeCarry;
  onProgress?: (p: BacktestProgress) => void;
  onStage?: (stage: BacktestStage) => void;
  signal?: AbortSignal;
  /** Follow still-open trades past `m1` with more candles (a chunk of a longer run). */
  extend?: OpenTradeExtension;
}): Promise<BacktestRunResult> {
  const {
    spec,
    m1,
    workers,
    seedHtf,
    seedLastClosed = false,
    nodeCarry,
    onProgress,
    onStage,
    signal,
    extend,
  } = params;

  if (signal?.aborted) {
    throw new Error('cancelled');
  }

  const hw =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4;
  const workerCount = Math.max(1, workers ?? Math.min(8, Math.max(1, hw - 1)));
  const shouldCancel = () => Boolean(signal?.aborted);

  if (typeof Worker === 'undefined') {
    onStage?.('walking');
    const collected: { segTimelines: NodeTimeline[][] | null; segStartsMs: number[] } = {
      segTimelines: null,
      segStartsMs: [],
    };
    const base = runBacktestSync({
      spec,
      m1,
      segments: workerCount,
      seedHtf,
      seedLastClosed,
      nodeCarry,
      onProgress,
      shouldCancel,
      collectTimelines: (segTimelines: NodeTimeline[][], segStartsMs: number[]) => {
        collected.segTimelines = segTimelines;
        collected.segStartsMs = segStartsMs;
      },
    });
    if (!extend || !collected.segTimelines) return base;
    const simSlice = sliceCandlesForSegment(
      m1,
      spec.fromMs - spec.warmupMs,
      spec.toMs + spec.runoffMs,
    );
    const fin = await finalizeWithOpenTradeExtension({
      spec,
      m1: simSlice.length > 0 ? simSlice : m1,
      segTimelines: collected.segTimelines,
      segStartsMs: collected.segStartsMs,
      priorTimelines: nodeCarry?.timelines,
      skipNodeKeys: nodeCarry ? new Set(nodeCarry.spentNodeKeys) : undefined,
      extend,
      shouldCancel,
    });
    return {
      ...base,
      trades: fin.trades,
      timelines: fin.timelines,
      stats: {
        ...base.stats,
        trades: fin.trades.length,
        openTrades: fin.trades.filter((t) => t.isOpen).length,
        boundaryOpenTrades: fin.boundaryOpenTrades,
        boundaryStillOpenTrades: fin.boundaryStillOpenTrades,
      },
    };
  }

  const startedAt = Date.now();
  const walkSpec = nodeCarry ? spec : withWalkedWarmup(spec);
  const segList = splitSegments(walkSpec, workerCount);
  if (segList.length === 0) {
    return {
      spec,
      trades: [],
      stats: { steps: 0, nodes: 0, trades: 0, openTrades: 0, elapsedMs: 0 },
    };
  }

  onStage?.('walking');
  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((walkSpec.toMs - walkSpec.fromMs) / stepMs));

  const perWorkerDone = new Array<number>(segList.length).fill(0);
  const activeWorkers: Worker[] = [];
  const pendingRejects = new Set<(err: Error) => void>();
  let aborted = Boolean(signal?.aborted);

  const reportCombined = () => {
    if (!onProgress) return;
    let sum = 0;
    for (let i = 0; i < perWorkerDone.length; i++) sum += perWorkerDone[i];
    onProgress({ doneSteps: Math.min(totalSteps, sum), totalSteps });
  };

  const terminateAll = () => {
    while (activeWorkers.length > 0) {
      const w = activeWorkers.pop();
      try {
        w?.terminate();
      } catch {
        // ignore
      }
    }
  };

  const rejectAllAsCancelled = () => {
    aborted = true;
    const rejects = Array.from(pendingRejects);
    pendingRejects.clear();
    for (const rej of rejects) {
      rej(new Error('cancelled'));
    }
    terminateAll();
  };

  const runWorkerTask = <T>(
    req: WorkerRequest,
    transfer: Transferable[],
    onMessage: (
      msg: WorkerResponse,
      done: (value: T) => void,
      fail: (err: Error) => void,
    ) => void,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (aborted || signal?.aborted) {
        reject(new Error('cancelled'));
        return;
      }

      let worker: Worker;
      try {
        worker = new Worker(new URL('./backtest.worker.ts', import.meta.url), {
          type: 'module',
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      activeWorkers.push(worker);

      let settled = false;
      const cleanup = () => {
        pendingRejects.delete(fail);
        worker.onmessage = null;
        worker.onerror = null;
        try {
          worker.terminate();
        } catch {
          // ignore
        }
      };
      const done = (value: T) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      pendingRejects.add(fail);

      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === 'cancelled') {
          fail(new Error('cancelled'));
        } else if (msg.type === 'error') {
          fail(new Error(msg.message || 'Backtest worker failed'));
        } else {
          onMessage(msg, done, fail);
        }
      };

      worker.onerror = (err) => {
        fail(new Error(err.message || 'Backtest worker error'));
      };

      if (aborted || signal?.aborted) {
        fail(new Error('cancelled'));
        return;
      }

      worker.postMessage(req, transfer);
    });

  let abortHandler: (() => void) | null = null;

  try {
    if (signal) {
      abortHandler = rejectAllAsCancelled;
      signal.addEventListener('abort', abortHandler, { once: true });
    }
    if (aborted || signal?.aborted) {
      throw new Error('cancelled');
    }

    const promises = segList.map((seg, idx) => {
      const segSliceStart = seg.fromMs - spec.warmupMs;
      const segSeed = buildSegmentSeed(m1, segSliceStart, spec, seedHtf, seedLastClosed);
      const segM1 = sliceCandlesForSegment(m1, segSliceStart, seg.toMs);
      const segBuf = packCandlesToFloat64(segM1);
      const segTotal = Math.max(0, Math.ceil((seg.toMs - seg.fromMs) / stepMs));
      const req: WorkerRequest = {
        type: 'walk',
        spec,
        m1: segBuf,
        segFromMs: seg.fromMs,
        segToMs: seg.toMs,
        seedHtf: segSeed.seedHtf,
        seedLastClosed: segSeed.seedLastClosed,
      };
      return runWorkerTask<{ timelines: NodeTimeline[]; stepsRun: number }>(
        req,
        [segBuf.buffer],
        (msg, done) => {
          if (msg.type === 'progress') {
            perWorkerDone[idx] = msg.doneSteps;
            reportCombined();
          } else if (msg.type === 'done') {
            perWorkerDone[idx] = segTotal;
            reportCombined();
            done({ timelines: msg.timelines, stepsRun: msg.stepsRun });
          }
        },
      );
    });

    const results = await Promise.all(promises);
    if (aborted || signal?.aborted) {
      throw new Error('cancelled');
    }

    onStage?.('finalizing');
    const totalStepsRun = results.reduce((acc, r) => acc + r.stepsRun, 0);
    const segTimelines = results.map((r) => r.timelines);
    const segStartsMs = segList.map((s) => s.fromMs);

    const simSlice = sliceCandlesForSegment(
      m1,
      spec.fromMs - spec.warmupMs,
      spec.toMs + spec.runoffMs,
    );

    const allSegTimelines = nodeCarry ? [nodeCarry.timelines, ...segTimelines] : segTimelines;
    const allSegStartsMs = nodeCarry ? [spec.fromMs, ...segStartsMs] : segStartsMs;

    const fin = await finalizeWithOpenTradeExtension({
      spec,
      m1: simSlice.length > 0 ? simSlice : m1,
      segTimelines: allSegTimelines,
      segStartsMs: allSegStartsMs,
      extend,
      shouldCancel: () => Boolean(aborted || signal?.aborted),
      runFinalize: async (simM1, onlyNodeKeys) => {
        const simBuf = packCandlesToFloat64(simM1);
        return runWorkerTask<{ trades: BacktestTrade[]; nodeCount: number; timelines?: NodeTimeline[] }>(
          {
            type: 'finalize',
            spec,
            m1: simBuf,
            segTimelines: allSegTimelines,
            segStartsMs: allSegStartsMs,
            onlyNodeKeys: onlyNodeKeys ? Array.from(onlyNodeKeys) : undefined,
            skipNodeKeys: nodeCarry ? Array.from(new Set(nodeCarry.spentNodeKeys)) : undefined,
          },
          [simBuf.buffer],
          (msg, done) => {
            if (msg.type === 'finalized') {
              done({ trades: msg.trades, nodeCount: msg.nodeCount, timelines: msg.timelines });
            }
          },
        );
      },
    });

    if (aborted || signal?.aborted) {
      throw new Error('cancelled');
    }

    return {
      spec,
      trades: fin.trades,
      timelines: fin.timelines,
      stats: {
        steps: totalStepsRun,
        nodes: fin.nodeCount,
        trades: fin.trades.length,
        openTrades: fin.trades.filter((t) => t.isOpen).length,
        elapsedMs: Math.max(0, Date.now() - startedAt),
        boundaryOpenTrades: fin.boundaryOpenTrades,
        boundaryStillOpenTrades: fin.boundaryStillOpenTrades,
      },
    };
  } finally {
    if (signal && abortHandler) {
      signal.removeEventListener('abort', abortHandler);
    }
    terminateAll();
  }
}
