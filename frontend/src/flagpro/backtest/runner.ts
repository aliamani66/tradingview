import { Candle } from '../../types/chart';
import type { ExitState } from '../engine/singleNodeSim';
import { advanceEnteredTrade } from '../engine/tradeSimulator';
import { buildHtfFromM1 } from './htfBuilder';
import { backtestSpreadMultiplierFactory, weekOpenTimestamps } from './spreadModel';
import { createPipelineWalkCache, runFlagProPipeline } from '../engine/pipeline';
import { AsOfMtfSlicer, DEFAULT_BAR_CAPS, exportHtfCarry, HtfSeedMap } from './asOfSlicer';
import {
  mergeSegmentTimelines,
  NodeTimeline,
  SPENT_CARRY_SENTINEL,
  TimelineRecorder,
} from './nodeTimeline';
import { BacktestRunSpec } from './runSettings';
import { BacktestTrade, simulateTimelineTrades } from './tradePass';

const PROGRESS_CADENCE_STEPS = 500;
const M1_MS = 60_000;
/** Size of each extra fetch used to follow a still-open trade to its exit. */
const DEFAULT_EXTENSION_BLOCK_MS = 30 * 86_400_000;
/** Initial threshold for sharding `finalize` across workers (tune after real multi-year benchmark). */
export const MIN_PARALLEL_FINALIZE_NODES = 1500;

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

export interface BacktestTelemetry {
  segmentCache?: SegmentCacheStats[];
  /** Included in walkWallMs. Present only for an explicitly separated warm-up. */
  warmupWalkMs?: number;
  walkWallMs: number;
  workerElapsedMs: number[];
  workerStepsRun: number[];
  workerSkewRatio: number;
  mergeMs: number;
  tradeSimMs: number;
  openExtendMs: number;
  candleLoadMs?: number;
  htfSeedMs?: number;
  dbSaveMs?: number;
  barsPerSec: number;
  peakHeapMb: number | null;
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
    telemetry?: BacktestTelemetry;
  };
  /** Merged node timelines of this run (K-02): the state the next chunk must carry. */
  timelines?: NodeTimeline[];
  /** Node keys whose first entry happened during warm-up (< spec.fromMs) so later chunks skip them. */
  warmupSpentNodeKeys?: string[];
}

function readPeakHeapMb(): number | null {
  try {
    const proc = (globalThis as { process?: { memoryUsage?: () => { heapUsed?: number } } }).process;
    const nodeHeap = proc?.memoryUsage?.()?.heapUsed;
    if (typeof nodeHeap === 'number' && Number.isFinite(nodeHeap)) {
      return +(nodeHeap / (1024 * 1024)).toFixed(1);
    }
  } catch {
    // ignore
  }
  try {
    const perfMem = (globalThis as { performance?: { memory?: { usedJSHeapSize?: number } } }).performance?.memory;
    const jsHeap = perfMem?.usedJSHeapSize;
    if (typeof jsHeap === 'number' && Number.isFinite(jsHeap)) {
      return +(jsHeap / (1024 * 1024)).toFixed(1);
    }
  } catch {
    // ignore
  }
  return null;
}

function computeWorkerSkewRatio(elapsedMs: number[]): number {
  if (elapsedMs.length === 0) return 1;
  let max = 0;
  let sum = 0;
  for (let i = 0; i < elapsedMs.length; i++) {
    const v = Math.max(0, elapsedMs[i]);
    if (v > max) max = v;
    sum += v;
  }
  const mean = sum / elapsedMs.length;
  if (mean <= 0) return 1;
  return +(max / mean).toFixed(3);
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

type FinalizeOutcome = {
  trades: BacktestTrade[];
  nodeCount: number;
  timelines?: NodeTimeline[];
  warmupSpentNodeKeys?: string[];
  mergeMs?: number;
  tradeSimMs?: number;
  openExtendMs?: number;
};
type FinalizeFn = (
  m1: Candle[],
  onlyNodeKeys?: Set<string>,
) => FinalizeOutcome | Promise<FinalizeOutcome>;

interface ExitBlock {
  trades: BacktestTrade[];
  states: Map<string, ExitState>;
  lastBar?: Candle;
  lastWeekOpen?: number;
}

/** Replay from the original fill once, then stream only new bars. Neither the
 * setup, its ATR nor its passport is recalculated from later data. */
export function advanceExitBlock(spec: BacktestRunSpec, block: ExitBlock, m1: Candle[]): ExitBlock {
  const bars = spec.stepSec === 300 ? buildHtfFromM1(m1, '5m', spec.htfAlignment) : m1;
  const opens = weekOpenTimestamps(block.lastBar ? [block.lastBar, ...bars] : bars);
  if (block.lastWeekOpen !== undefined) opens.unshift(block.lastWeekOpen);
  const spreadMultiplier = backtestSpreadMultiplierFactory(opens);
  const pointSize = spec.pointSize > 0 ? spec.pointSize : 0.0001;
  const pipSize = [2, 3, 5].includes(spec.digits) ? pointSize * 10 : pointSize;
  const spreadPrice = Math.max(0, spec.spreadPips * pipSize);
  const states = new Map<string, ExitState>();
  const trades = block.trades.map(trade => {
    const state = block.states.get(trade.nodeKey) ?? {};
    const advanced = advanceEnteredTrade({
      trade, exitSeries: bars, settings: spec.settings, pointSize, pipSize,
      backtest: { state, spreadPrice, spreadMultiplier },
    });
    states.set(trade.nodeKey, state);
    return { ...trade, ...advanced, isOpen: !advanced.isClosed };
  });
  return { trades, states, lastBar: bars[bars.length - 1], lastWeekOpen: opens[opens.length - 1] };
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
  initialResult?: FinalizeOutcome;
  advance?: (block: ExitBlock, bars: Candle[]) => Promise<ExitBlock>;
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

  const first = params.initialResult ?? await finalize(m1);
  let trades = first.trades;
  const nodeCount = first.nodeCount;
  const timelines = first.timelines;
  const warmupSpentNodeKeys = first.warmupSpentNodeKeys;
  if (!extend) {
    return {
      trades,
      nodeCount,
      timelines,
      warmupSpentNodeKeys,
      boundaryOpenTrades: 0,
      boundaryStillOpenTrades: 0,
      mergeMs: first.mergeMs ?? 0,
      tradeSimMs: first.tradeSimMs ?? 0,
      openExtendMs: 0,
    };
  }

  // A tighter active stop can close before another SL model. Finish every
  // model for dashboard comparisons, but report only active trades as open.
  const needsMore = (t: BacktestTrade) => t.isOpen || Object.values(t.slModes ?? {}).some(m =>
    !m.isClosed || m.scaleOutClosed === false || m.beOnlyClosed === false,
  );
  const boundaryOpenTrades = trades.filter(t => t.isOpen).length;

  let block: ExitBlock = { trades: trades.filter(needsMore), states: new Map() };
  const advanced = new Map<string, BacktestTrade>();
  let lastTs = m1.length > 0 ? m1[m1.length - 1].timestamp : extend.untilMs - M1_MS;
  let fetchFromMs = lastTs + M1_MS;
  const blockMs = Math.max(M1_MS, extend.blockMs ?? DEFAULT_EXTENSION_BLOCK_MS);
  const extendT0 = performance.now();

  while (block.trades.length > 0 && fetchFromMs < extend.untilMs) {
    if (shouldCancel?.()) throw new Error('cancelled');
    const step = spec.stepSec * 1000;
    const fetchToMs = Math.min(extend.untilMs, Math.ceil((fetchFromMs + blockMs) / step) * step);
    const more = await extend.loadMore(fetchFromMs, fetchToMs);
    fetchFromMs = fetchToMs;
    const extra = more.filter((c) => c.timestamp > lastTs && c.timestamp < fetchToMs);
    if (extra.length === 0) continue;

    const bars = block.lastBar ? extra : m1.concat(extra);
    lastTs = extra[extra.length - 1].timestamp;
    block = params.advance
      ? await params.advance(block, bars)
      : advanceExitBlock(spec, block, bars);
    for (const trade of block.trades) {
      advanced.set(trade.nodeKey, trade);
      if (!needsMore(trade)) block.states.delete(trade.nodeKey);
    }
    block.trades = block.trades.filter(needsMore);
    extend.onProgress?.({ openTrades: block.trades.length, loadedBars: extra.length });
  }
  const openExtendMs = Math.max(0, performance.now() - extendT0);

  if (advanced.size) trades = trades.map(t => advanced.get(t.nodeKey) ?? t);
  return {
    trades,
    nodeCount,
    timelines,
    warmupSpentNodeKeys,
    boundaryOpenTrades,
    boundaryStillOpenTrades: trades.filter(t => t.isOpen).length,
    mergeMs: first.mergeMs ?? 0,
    tradeSimMs: first.tradeSimMs ?? 0,
    openExtendMs,
  };
}

export type WorkerRequest =
  | {
      type: 'walk';
      skipCache?: boolean;
      measureSteps?: boolean;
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
      omitTimelines?: boolean;
      seedHtf?: HtfSeedMap;
    }
  | { type: 'advance'; spec: BacktestRunSpec; m1: Float64Array; block: ExitBlock }
  | { type: 'cancel' };

interface SegmentCacheStats {
  hit: boolean;
  readMs: number;
  writeMs: number;
  bytes: number;
  error: boolean;
}

export type WorkerResponse =
  | { type: 'progress'; doneSteps: number; totalSteps: number }
  | { type: 'done'; timelines: NodeTimeline[]; stepsRun: number; firstObservedMs?: number; elapsedMs?: number;
      sample?: { steps: number[]; boxes: number }; cache?: SegmentCacheStats }
  | {
      type: 'finalized';
      trades: BacktestTrade[];
      nodeCount: number;
      timelines?: NodeTimeline[];
      warmupSpentNodeKeys?: string[];
      mergeMs?: number;
      tradeSimMs?: number;
    }
  | { type: 'advanced'; block: ExitBlock }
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

// Advance a single prefix cursor across the ordered segments. Each worker needs
// just the last chart window of raw M1 bars plus an exact (possibly partial)
// HTF seed before it. Counting bars, not minutes, preserves history across gaps.
function segmentDataSource(
  m1: Candle[], spec: BacktestRunSpec, seedHtf?: HtfSeedMap, seedLastClosed = false,
) {
  const prefix = new AsOfMtfSlicer(m1, spec.htfAlignment, undefined, seedHtf, seedLastClosed);
  return (seg: { fromMs: number; toMs: number }) => {
    const start = Math.max(0, lowerBoundCandleTs(m1, seg.fromMs) - DEFAULT_BAR_CAPS['1m']);
    const end = lowerBoundCandleTs(m1, seg.toMs);
    const data = m1.slice(start, end);
    if (start === 0) return { m1: data, seedHtf, seedLastClosed };
    const view = prefix.advanceTo(m1[start - 1].timestamp + M1_MS);
    return { m1: data, seedHtf: exportHtfCarry(view), seedLastClosed: false };
  };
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

/**
 * Splits `[spec.fromMs, spec.toMs)` into up to `count` contiguous segments with equal counts of
 * active steps (steps where a new 1m bar closed since the previous step), keeping every boundary
 * aligned to an exact integer multiple of `stepMs` from `spec.fromMs`.
 */
export function splitSegmentsByActiveSteps(
  spec: BacktestRunSpec,
  m1: Candle[],
  count: number,
): Array<{ fromMs: number; toMs: number }> {
  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((spec.toMs - spec.fromMs) / stepMs));
  if (totalSteps === 0) return [];
  if (m1.length === 0 || count <= 1) {
    return splitSegments(spec, Math.max(1, count));
  }

  // Binary search first m1 index where `timestamp + M1_MS > spec.fromMs - stepMs`
  const preCutoff = spec.fromMs - stepMs;
  let lo = 0;
  let hi = m1.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (m1[mid].timestamp + M1_MS <= preCutoff) lo = mid + 1;
    else hi = mid;
  }
  let idx = lo;
  let prevLastTs = idx > 0 ? m1[idx - 1].timestamp : -Infinity;

  const activeStepIndices: number[] = [];
  for (let k = 0; k < totalSteps; k++) {
    const tMs = spec.fromMs + k * stepMs;
    while (idx < m1.length && m1[idx].timestamp + M1_MS <= tMs) {
      idx++;
    }
    const curLastTs = idx > 0 ? m1[idx - 1].timestamp : -Infinity;
    if (curLastTs !== prevLastTs) {
      activeStepIndices.push(k);
      prevLastTs = curLastTs;
    }
  }

  if (activeStepIndices.length === 0) {
    return [{ fromMs: spec.fromMs, toMs: spec.toMs }];
  }

  const n = Math.max(1, Math.min(Math.floor(count), activeStepIndices.length));
  const base = Math.floor(activeStepIndices.length / n);
  const rem = activeStepIndices.length % n;
  const out: Array<{ fromMs: number; toMs: number }> = [];
  let cursor = 0;
  for (let i = 0; i < n; i++) {
    const segFromMs = i === 0 ? spec.fromMs : spec.fromMs + activeStepIndices[cursor] * stepMs;
    cursor += base + (i < rem ? 1 : 0);
    const segToMs =
      i === n - 1
        ? spec.toMs
        : Math.min(spec.toMs, spec.fromMs + activeStepIndices[cursor] * stepMs);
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
  onStep?: (durationMs: number, boxes: number) => void;
  spec: BacktestRunSpec;
  m1: Candle[];
  segFromMs: number;
  segToMs: number;
  seedHtf?: HtfSeedMap;
  seedLastClosed?: boolean;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
}): { timelines: NodeTimeline[]; stepsRun: number; firstObservedMs?: number } {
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
  const walkCache = createPipelineWalkCache();
  let iterCount = 0;
  let stepsRun = 0;
  let firstObservedMs: number | undefined;

  const isFiveMinMode = spec.stepSec === 300;
  // AsOfMtfSlicer reuses the same `mtfCandles` arrays object across steps, so strip `1m` once.
  const preMtfNoM1: Record<string, Candle[]> = {};
  if (isFiveMinMode) {
    for (const [k, v] of Object.entries(preView.mtfCandles)) {
      if (k !== '1m' && v) preMtfNoM1[k] = v;
    }
  }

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

    const stepStart = params.onStep ? performance.now() : 0;
    const view = slicer.advanceTo(T);
    const curM1 = view.mtfCandles['1m'] ?? [];
    const curLastTs = curM1.length > 0 ? curM1[curM1.length - 1].timestamp : -Infinity;

    // Skip weekend / holiday steps where no new candle closed since the previous step
    if (curLastTs === lastSeenM1Ts) {
      continue;
    }
    lastSeenM1Ts = curLastTs;

    const chartCandles = isFiveMinMode ? (view.mtfCandles['5m'] ?? []) : curM1;
    const mtfCandles = isFiveMinMode ? preMtfNoM1 : view.mtfCandles;

    const snap = runFlagProPipeline({
      symbol: spec.symbol,
      chartTf: isFiveMinMode ? '5m' : '1m',
      chartCandles,
      mtfCandles,
      settings: spec.settings,
      pointSize: spec.pointSize,
      digits: spec.digits,
      mode: 'labels_only',
      // The last bar closing by T has closed (slicer guarantee); without this every pivot that
      // confirms exactly at T registers one step late vs replay/live (E-05).
      replayTimeMs: T,
      walkCache,
    });

    firstObservedMs ??= T;
    recorder.observe(T, snap.boxes, snap.allIndepPivots ?? []);
    params.onStep?.(performance.now() - stepStart, snap.boxes.length);
    stepsRun++;
  }

  if (shouldCancel?.()) {
    throw new Error('cancelled');
  }
  onProgress?.({ doneSteps: totalSteps, totalSteps });

  return { timelines: recorder.finish(), stepsRun, firstObservedMs };
}

export function walkSegmentWithStats(params: {
  onStep?: (durationMs: number, boxes: number) => void;
  spec: BacktestRunSpec;
  m1: Candle[];
  segFromMs: number;
  segToMs: number;
  seedHtf?: HtfSeedMap;
  seedLastClosed?: boolean;
  onProgress?: (p: BacktestProgress) => void;
  shouldCancel?: () => boolean;
}): { timelines: NodeTimeline[]; stepsRun: number; firstObservedMs?: number } {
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
}): {
  trades: BacktestTrade[];
  nodeCount: number;
  timelines: NodeTimeline[];
  warmupSpentNodeKeys: string[];
  mergeMs: number;
  tradeSimMs: number;
} {
  const { spec, m1, segTimelines, segStartsMs, onlyNodeKeys, skipNodeKeys, seedHtf } = params;
  const mergeT0 = performance.now();
  const merged = mergeSegmentTimelines(segTimelines, segStartsMs);
  const mergeMs = Math.max(0, performance.now() - mergeT0);
  const warmupSpent = new Set<string>();
  const simT0 = performance.now();
  const trades = simulateTimelineTrades({
    timelines: merged,
    m1,
    spec,
    onlyNodeKeys,
    skipNodeKeys,
    warmupSpentNodeKeys: warmupSpent,
    seedHtf,
  });
  const tradeSimMs = Math.max(0, performance.now() - simT0);
  return {
    trades,
    nodeCount: merged.length,
    timelines: merged,
    warmupSpentNodeKeys: Array.from(warmupSpent),
    mergeMs,
    tradeSimMs,
  };
}

export function walkRangeTimelines(params: {
  spec: BacktestRunSpec;
  m1: Candle[];
  fromMs: number;
  toMs: number;
  segments?: number;
  seedHtf?: HtfSeedMap;
  seedLastClosed?: boolean;
  shouldCancel?: () => boolean;
}): { timelines: NodeTimeline[]; stepsRun: number } {
  const { spec, m1, fromMs, toMs, segments = 1, seedHtf, seedLastClosed = false, shouldCancel } = params;
  const rangeSpec: BacktestRunSpec = { ...spec, fromMs, toMs };
  const segList = splitSegmentsByActiveSteps(rangeSpec, m1, segments);
  const segTimelines: NodeTimeline[][] = [];
  const segStartsMs: number[] = [];
  const segmentData = segmentDataSource(m1, spec, seedHtf, seedLastClosed);
  let stepsRunTotal = 0;
  for (const seg of segList) {
    const walked = walkSegmentInternal({
      spec,
      ...segmentData(seg),
      segFromMs: seg.fromMs,
      segToMs: seg.toMs,
      shouldCancel,
    });
    if (walked.firstObservedMs !== undefined) {
      segTimelines.push(walked.timelines);
      segStartsMs.push(walked.firstObservedMs);
    }
    stepsRunTotal += walked.stepsRun;
  }
  return {
    timelines: mergeSegmentTimelines(segTimelines, segStartsMs),
    stepsRun: stepsRunTotal,
  };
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
  const segList = splitSegmentsByActiveSteps(walkSpec, m1, segments);
  const stepMs = spec.stepSec * 1000;
  const totalSteps = Math.max(0, Math.ceil((walkSpec.toMs - walkSpec.fromMs) / stepMs));

  const segTimelines: NodeTimeline[][] = [];
  const segStartsMs: number[] = [];
  const segmentData = segmentDataSource(m1, spec, seedHtf, seedLastClosed);
  const workerElapsedMs: number[] = [];
  const workerStepsRun: number[] = [];
  let completedSegSteps = 0;
  let totalStepsRun = 0;
  const walkT0 = performance.now();

  for (const seg of segList) {
    const segTotalSteps = Math.max(0, Math.ceil((seg.toMs - seg.fromMs) / stepMs));
    const segT0 = performance.now();
    const { timelines, stepsRun, firstObservedMs } = walkSegmentInternal({
      spec,
      ...segmentData(seg),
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
    workerElapsedMs.push(Math.max(0, performance.now() - segT0));
    workerStepsRun.push(stepsRun);
    if (firstObservedMs !== undefined) {
      segTimelines.push(timelines);
      segStartsMs.push(firstObservedMs);
    }
    completedSegSteps += segTotalSteps;
    totalStepsRun += stepsRun;
  }
  const walkWallMs = Math.max(0, performance.now() - walkT0);

  const simM1 = sliceCandlesForSegment(
    m1,
    spec.fromMs - spec.warmupMs,
    spec.toMs + spec.runoffMs,
  );
  collectTimelines?.(segTimelines, segStartsMs);
  const allSegTimelines = nodeCarry ? [nodeCarry.timelines, ...segTimelines] : segTimelines;
  const allSegStartsMs = nodeCarry ? [spec.fromMs, ...segStartsMs] : segStartsMs;
  const { trades, nodeCount, timelines, warmupSpentNodeKeys, mergeMs, tradeSimMs } = finalizeSegmentsSync({
    spec,
    m1: simM1.length > 0 ? simM1 : m1,
    segTimelines: allSegTimelines,
    segStartsMs: allSegStartsMs,
    // Empty spentNodeKeys (e.g. from structural warm-up cache) must pass undefined so tradePass
  // still evaluates warm-up entries under the current spread/expiration (N-52).
  skipNodeKeys:
    nodeCarry && nodeCarry.spentNodeKeys.length > 0 ? new Set(nodeCarry.spentNodeKeys) : undefined,
    seedHtf,
  });
  const openTrades = trades.filter((t) => t.isOpen).length;
  const elapsedMs = Math.max(0, Date.now() - startedAt);

  return {
    spec,
    trades,
    timelines,
    warmupSpentNodeKeys,
    stats: {
      steps: totalStepsRun,
      nodes: nodeCount,
      trades: trades.length,
      openTrades,
      elapsedMs,
      telemetry: {
        walkWallMs: +walkWallMs.toFixed(1),
        workerElapsedMs: workerElapsedMs.map((v) => +v.toFixed(1)),
        workerStepsRun,
        workerSkewRatio: computeWorkerSkewRatio(workerElapsedMs),
        mergeMs: +mergeMs.toFixed(1),
        tradeSimMs: +tradeSimMs.toFixed(1),
        openExtendMs: 0,
        barsPerSec: Math.round((totalStepsRun / Math.max(1, elapsedMs)) * 1000),
        peakHeapMb: readPeakHeapMb(),
      },
    },
  };
}

export async function runBacktestInWorkers(params: {
  skipCache?: boolean;
  separateWarmup?: boolean;
  spec: BacktestRunSpec;
  m1: Candle[];
  workers?: number;
  /** Owned and drained by the chunked run. Never share threads across runs. */
  idleWorkers?: Worker[];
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
    const startedAt = Date.now();
    const base = runBacktestSync({
      spec,
      m1,
      segments: workerCount,
      seedHtf,
      seedLastClosed,
      nodeCarry,
      onProgress,
      shouldCancel,
    });
    if (!extend || !base.timelines) return base;
    onStage?.('finalizing');
    const simSlice = sliceCandlesForSegment(
      m1,
      spec.fromMs - spec.warmupMs,
      spec.toMs + spec.runoffMs,
    );
    const fin = await finalizeWithOpenTradeExtension({
      spec,
      m1: simSlice.length > 0 ? simSlice : m1,
      initialResult: { ...base, nodeCount: base.stats.nodes },
      segTimelines: [base.timelines],
      segStartsMs: [spec.fromMs],
      // Empty spentNodeKeys (e.g. from structural warm-up cache) must pass undefined so tradePass
  // still evaluates warm-up entries under the current spread/expiration (N-52).
  skipNodeKeys:
    nodeCarry && nodeCarry.spentNodeKeys.length > 0 ? new Set(nodeCarry.spentNodeKeys) : undefined,
      seedHtf,
      extend,
      shouldCancel,
    });
      const finElapsedMs = Date.now() - startedAt;
      return {
        ...base,
        trades: fin.trades,
        timelines: fin.timelines,
        warmupSpentNodeKeys: fin.warmupSpentNodeKeys ?? base.warmupSpentNodeKeys,
        stats: {
          ...base.stats,
          elapsedMs: finElapsedMs,
          trades: fin.trades.length,
          openTrades: fin.trades.filter((t) => t.isOpen).length,
          boundaryOpenTrades: fin.boundaryOpenTrades,
          boundaryStillOpenTrades: fin.boundaryStillOpenTrades,
          telemetry: base.stats.telemetry
            ? {
                ...base.stats.telemetry,
                openExtendMs: +(fin.openExtendMs ?? 0).toFixed(1),
                barsPerSec: Math.round((base.stats.steps / Math.max(1, finElapsedMs)) * 1000),
                peakHeapMb: readPeakHeapMb(),
              }
            : undefined,
        },
      };
  }

  const startedAt = Date.now();
  const walkSpec = nodeCarry ? spec : withWalkedWarmup(spec);
  // Preserve the original step grid and a single trade pass. Only an aligned,
  // fresh run can reuse a warm-up independently of the requested end date.
  const splitWarmup = params.separateWarmup && !nodeCarry && spec.warmupMs > 0 &&
    spec.warmupMs % (spec.stepSec * 1000) === 0;
  const warmup = splitWarmup
    ? splitSegmentsByActiveSteps({ ...walkSpec, toMs: spec.fromMs }, m1, workerCount)
    : [];
  const segList = warmup.concat(splitSegmentsByActiveSteps(splitWarmup ? spec : walkSpec, m1, workerCount));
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
  const activeWorkers = new Set<Worker>();
  const pendingRejects = new Set<(err: Error) => void>();
  let aborted = Boolean(signal?.aborted);

  const reportCombined = () => {
    if (!onProgress) return;
    let sum = 0;
    for (let i = 0; i < perWorkerDone.length; i++) sum += perWorkerDone[i];
    onProgress({ doneSteps: Math.min(totalSteps, sum), totalSteps });
  };

  const terminateAll = () => {
    for (const worker of activeWorkers) worker.terminate();
    activeWorkers.clear();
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
        worker = params.idleWorkers?.pop() ?? new Worker(new URL('./backtest.worker.ts', import.meta.url), {
          type: 'module',
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      activeWorkers.add(worker);

      let settled = false;
      const cleanup = (reuse = false) => {
        activeWorkers.delete(worker);
        pendingRejects.delete(fail);
        worker.onmessage = null;
        worker.onerror = null;
        if (reuse && params.idleWorkers) params.idleWorkers.push(worker);
        else worker.terminate();
      };
      const done = (value: T) => {
        if (settled) return;
        settled = true;
        cleanup(true);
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

    const walkT0 = performance.now();
    const segmentData = segmentDataSource(m1, spec, seedHtf, seedLastClosed);
    const dispatch = (seg: typeof segList[number], idx: number) => {
      const segSeed = segmentData(seg);
      const segBuf = packCandlesToFloat64(segSeed.m1);
      const segTotal = Math.max(0, Math.ceil((seg.toMs - seg.fromMs) / stepMs));
      const req: WorkerRequest = {
        type: 'walk',
        ...(params.skipCache ? { skipCache: true } : {}),
        spec,
        m1: segBuf,
        segFromMs: seg.fromMs,
        segToMs: seg.toMs,
        seedHtf: segSeed.seedHtf,
        seedLastClosed: segSeed.seedLastClosed,
      };
      return runWorkerTask<{
        timelines: NodeTimeline[];
        stepsRun: number;
        firstObservedMs: number;
        elapsedMs: number;
        cache?: SegmentCacheStats;
      }>(
        req,
        [segBuf.buffer],
        (msg, done) => {
          if (msg.type === 'progress') {
            perWorkerDone[idx] = msg.doneSteps;
            reportCombined();
          } else if (msg.type === 'done') {
            perWorkerDone[idx] = segTotal;
            reportCombined();
            done({
              timelines: msg.timelines,
              stepsRun: msg.stepsRun,
              firstObservedMs: msg.firstObservedMs ?? seg.fromMs,
              elapsedMs: msg.elapsedMs ?? 0,
              cache: msg.cache,
            });
          }
        },
      );
    };

    // Two batches reuse the same pool. Filter out gaps by firstObservedMs
    // below, exactly as with a single batch. Do not invent a join at fromMs.
    const prefix = warmup.length ? await Promise.all(warmup.map(dispatch)) : [];
    const warmupWalkMs = warmup.length ? performance.now() - walkT0 : undefined;
    if (aborted || signal?.aborted) throw new Error('cancelled');
    const suffix = await Promise.all(segList.slice(warmup.length).map((seg,i) => dispatch(seg, i + warmup.length)));
    const results = prefix.concat(suffix);
    const walkWallMs = Math.max(0, performance.now() - walkT0);
    if (aborted || signal?.aborted) {
      throw new Error('cancelled');
    }

    onStage?.('finalizing');
    const totalStepsRun = results.reduce((acc, r) => acc + r.stepsRun, 0);
    const workerElapsedMs = results.map((r) => +r.elapsedMs.toFixed(1));
    const workerStepsRun = results.map((r) => r.stepsRun);
    const observed = results.filter(r => r.stepsRun > 0);
    const segTimelines = observed.map(r => r.timelines);
    const segStartsMs = observed.map(r => r.firstObservedMs);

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
      seedHtf,
      extend,
      shouldCancel: () => Boolean(aborted || signal?.aborted),
      advance: async (block, bars) => {
        const buf = packCandlesToFloat64(bars);
        return runWorkerTask<ExitBlock>(
          { type: 'advance', spec, m1: buf, block }, [buf.buffer],
          (msg, done) => { if (msg.type === 'advanced') done(msg.block); },
        );
      },
      runFinalize: async (simM1, onlyNodeKeys) => {
        const skipList =
          nodeCarry && nodeCarry.spentNodeKeys.length > 0
            ? Array.from(new Set(nodeCarry.spentNodeKeys))
            : undefined;
        const dispatchSingle = async (
          srcTimelines: NodeTimeline[][],
          srcStarts: number[],
          shardKeys?: string[],
          omitTimelines?: boolean,
          simBufOverride?: Float64Array,
          skipListOverride?: string[],
        ) => {
          const simBuf = simBufOverride ?? packCandlesToFloat64(simM1);
          return runWorkerTask<{
            trades: BacktestTrade[];
            nodeCount: number;
            timelines?: NodeTimeline[];
            warmupSpentNodeKeys?: string[];
            mergeMs?: number;
            tradeSimMs?: number;
          }>(
            {
              type: 'finalize',
              spec,
              m1: simBuf,
              segTimelines: srcTimelines,
              segStartsMs: srcStarts,
              onlyNodeKeys: shardKeys,
              skipNodeKeys: skipListOverride !== undefined ? skipListOverride : skipList,
              ...(omitTimelines ? { omitTimelines: true } : {}),
              seedHtf,
            },
            [simBuf.buffer],
            (msg, done) => {
              if (msg.type === 'finalized') {
                done({
                  trades: msg.trades,
                  nodeCount: msg.nodeCount,
                  timelines: msg.timelines,
                  warmupSpentNodeKeys: msg.warmupSpentNodeKeys,
                  mergeMs: msg.mergeMs,
                  tradeSimMs: msg.tradeSimMs,
                });
              }
            },
          );
        };

        if (onlyNodeKeys || workerCount < 2) {
          return dispatchSingle(
            allSegTimelines,
            allSegStartsMs,
            onlyNodeKeys ? Array.from(onlyNodeKeys) : undefined,
          );
        }

        const mergeT0 = performance.now();
        const merged = mergeSegmentTimelines(allSegTimelines, allSegStartsMs);
        const mergeMs = Math.max(0, performance.now() - mergeT0);
        const skipSet = skipList ? new Set(skipList) : null;
        const candidateKeys: string[] = [];
        for (const tl of merged) {
          if (!skipSet?.has(tl.key)) candidateKeys.push(tl.key);
        }

        if (candidateKeys.length < MIN_PARALLEL_FINALIZE_NODES) {
          const single = await dispatchSingle([merged], [spec.fromMs], undefined, true);
          return { ...single, timelines: single.timelines ?? merged, mergeMs };
        }

        const shardCount = Math.min(4, workerCount);
        const shards: string[][] = Array.from({ length: shardCount }, () => []);
        for (let i = 0; i < candidateKeys.length; i++) {
          shards[i % shardCount].push(candidateKeys[i]);
        }
        // Pack simM1 once and clone bytes for shards 0..shardCount-2; candidateKeys already
        // filtered out skipSet, so send only the 1-item sentinel to preserve tradePass.ts:286.
        const baseSimBuf = packCandlesToFloat64(simM1);
        const shardSkip = skipList && skipList.length > 0 ? [SPENT_CARRY_SENTINEL] : undefined;
        const shardResults = await Promise.all(
          shards.map((keys, idx) =>
            dispatchSingle(
              [merged],
              [spec.fromMs],
              keys,
              true,
              idx === shardCount - 1 ? baseSimBuf : baseSimBuf.slice(),
              shardSkip,
            ),
          ),
        );
        const combinedTrades = shardResults
          .flatMap((r) => r.trades)
          .sort((a, b) => {
            if (a.entryTimeMs !== b.entryTimeMs) return a.entryTimeMs - b.entryTimeMs;
            return a.nodeKey < b.nodeKey ? -1 : a.nodeKey > b.nodeKey ? 1 : 0;
          });
        const unionWarmup = Array.from(
          new Set(shardResults.flatMap((r) => r.warmupSpentNodeKeys ?? [])),
        );
        const tradeSimMs = shardResults.reduce((acc, r) => acc + (r.tradeSimMs ?? 0), 0);
        return {
          trades: combinedTrades,
          nodeCount: merged.length,
          timelines: merged,
          warmupSpentNodeKeys: unionWarmup,
          mergeMs,
          tradeSimMs,
        };
      },
    });

    if (aborted || signal?.aborted) {
      throw new Error('cancelled');
    }

    const elapsedMs = Math.max(0, Date.now() - startedAt);
    return {
      spec,
      trades: fin.trades,
      timelines: fin.timelines,
      warmupSpentNodeKeys: fin.warmupSpentNodeKeys,
      stats: {
        steps: totalStepsRun,
        nodes: fin.nodeCount,
        trades: fin.trades.length,
        openTrades: fin.trades.filter((t) => t.isOpen).length,
        elapsedMs,
        boundaryOpenTrades: fin.boundaryOpenTrades,
        boundaryStillOpenTrades: fin.boundaryStillOpenTrades,
        telemetry: {
          walkWallMs: +walkWallMs.toFixed(1),
          ...(results.some(r => r.cache) ? { segmentCache: results.flatMap(r => r.cache ?? []) } : {}),
          ...(warmupWalkMs === undefined ? {} : { warmupWalkMs }),
          workerElapsedMs,
          workerStepsRun,
          workerSkewRatio: computeWorkerSkewRatio(workerElapsedMs),
          mergeMs: +(fin.mergeMs ?? 0).toFixed(1),
          tradeSimMs: +(fin.tradeSimMs ?? 0).toFixed(1),
          openExtendMs: +(fin.openExtendMs ?? 0).toFixed(1),
          barsPerSec: Math.round((totalStepsRun / Math.max(1, elapsedMs)) * 1000),
          peakHeapMb: readPeakHeapMb(),
        },
      },
    };
  } finally {
    if (signal && abortHandler) {
      signal.removeEventListener('abort', abortHandler);
    }
    terminateAll();
  }
}
