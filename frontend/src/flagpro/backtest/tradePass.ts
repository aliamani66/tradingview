import { Candle } from '../../types/chart';
import { CandleRangeIndex } from '../engine/candleRangeIndex';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';
import { computeEntryMarketContext } from '../engine/entryContextEngine';
import { isLsOnlyRoles } from '../engine/nodeIdentity';
import { simulateSingleNodeTrade } from '../engine/singleNodeSim';
import {
  BoxNodePassport,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProTimeframe,
  SimulatedTradeSetup,
} from '../types';
import { bucketStartMs, buildHtfFromM1, HtfAlignment } from './htfBuilder';
import { HtfSeedMap } from './asOfSlicer';
import { cloneIdentityFast, NodeInterval, NodeTimeline } from './nodeTimeline';
import { BacktestRunSpec } from './runSettings';
import { backtestSpreadMultiplierFactory, weekOpenTimestamps } from './spreadModel';

const M1_MS = 60_000;

export interface BacktestTrade extends SimulatedTradeSetup {
  nodeKey: string;
  labelFirstSeenMs: number; // fromMs of the interval the entry belongs to
  isOpen: boolean; // not closed when the data ended
  boundaryTruncated?: boolean; // open at end of an intermediate chunk; stripped on stitch
  dpBreakDir: 'up' | 'down' | null;
  mouthBreakDir: 'up' | 'down' | null;
  mouthParentTfTag: string;
  /** E-08: the ATR series at formation time had fewer than `atrPeriod + 1` bars, so the stop used a shortened average. */
  atrInsufficient?: boolean;
  boxGeometry: {
    t1Ms: number;
    t2Ms: number;
    top: number;
    bottom: number;
    confirmationTimeMs: number;
  };
}

interface TimelineIndexEntry {
  tl: NodeTimeline;
  firstFromMs: number;
  lastEndMs: number | null;
  tfSec: number;
}

interface TimelineIndexResult {
  entries: TimelineIndexEntry[];
  byBoxId: Map<string, TimelineIndexEntry[]>;
}

function buildTimelineIndex(timelines: NodeTimeline[]): TimelineIndexResult {
  const entries: TimelineIndexEntry[] = [];
  const byBoxId = new Map<string, TimelineIndexEntry[]>();
  for (const tl of timelines) {
    if (tl.intervals.length === 0) continue;
    const firstFromMs = tl.intervals[0].fromMs;
    const lastEndMs = tl.intervals[tl.intervals.length - 1].toMs;
    const entry: TimelineIndexEntry = {
      tl,
      firstFromMs,
      lastEndMs,
      tfSec: FLAGPRO_TF_SECONDS[tl.tf],
    };
    entries.push(entry);
    // Index every box.id appearing on this timeline for O(1) ancestor resolution
    let prevBoxId = '';
    for (let i = 0; i < tl.intervals.length; i++) {
      const id = tl.intervals[i].box?.id;
      if (!id || id === prevBoxId) continue;
      prevBoxId = id;
      const list = byBoxId.get(id);
      if (list) {
        if (list[list.length - 1] !== entry) list.push(entry);
      } else {
        byBoxId.set(id, [entry]);
      }
    }
  }
  entries.sort((a, b) => a.firstFromMs - b.firstFromMs);
  return { entries, byBoxId };
}

function findLatestIntervalAt(
  intervals: NodeInterval[],
  entryTimeMs: number,
): NodeInterval | null {
  const n = intervals.length;
  if (n === 0 || intervals[0].fromMs > entryTimeMs) return null;
  if (n <= 8) {
    let latest: NodeInterval | null = null;
    for (let i = 0; i < n; i++) {
      const iv = intervals[i];
      if (iv.fromMs > entryTimeMs) break;
      latest = iv;
    }
    return latest;
  }
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (intervals[mid].fromMs <= entryTimeMs) lo = mid;
    else hi = mid - 1;
  }
  return intervals[lo];
}

/** Upper bound index of 1m bars closed by `asOfMs` (`timestamp + 60_000 <= asOfMs`). */
function countClosedM1By(m1: Candle[], asOfMs: number): number {
  let lo = 0;
  let hi = m1.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (m1[mid].timestamp + M1_MS <= asOfMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index with `timestamp >= targetMs`. */
function lowerBoundM1(m1: Candle[], targetMs: number, maxExclusive: number): number {
  let lo = 0;
  let hi = maxExclusive;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (m1[mid].timestamp < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Builds an ATR candle series for `tf` strictly from 1m bars closed by `asOfMs`
 * (`timestamp + 60_000 <= asOfMs`), bounded to a window generous enough for ATR lookback
 * so stop-loss calculation never peeks into future candles inside a forming HTF bucket.
 */
const PREBUILT_HTF_TFS: FlagProTimeframe[] = ['5m', '15m', '1h', '4h', '1D', '1W'];

function lowerBoundBarTs(bars: Candle[], targetMs: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].timestamp < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Builds closed/forming HTF candle series once per chunk using only real FlagPro timeframes
 * (`5m`, `15m`, `1h`, `4h`, `1D`, `1W` — no `30m`). Causal callers MUST slice strictly before
 * `bucketStartMs(asOfMs, tf, alignment)` so DST 23h/25h days are handled identically.
 */
export function buildPrebuiltHtfMap(
  m1: Candle[],
  alignment: HtfAlignment,
): Partial<Record<FlagProTimeframe, Candle[]>> {
  const out: Partial<Record<FlagProTimeframe, Candle[]>> = {};
  if (m1.length === 0) return out;
  for (const tf of PREBUILT_HTF_TFS) {
    out[tf] = buildHtfFromM1(m1, tf, alignment);
  }
  return out;
}

/**
 * Builds a strictly causal OHLC series for `tf` containing ONLY buckets fully closed by `asOfMs`,
 * so stop-loss calculation never peeks into future candles inside a forming HTF bucket.
 */
export function buildCausalAtrSeries(
  m1: Candle[],
  tf: FlagProTimeframe,
  alignment: HtfAlignment,
  asOfMs: number,
  atrPeriod: number,
  seedHtf?: HtfSeedMap,
  prebuiltHtf?: Partial<Record<FlagProTimeframe, Candle[]>>,
): Candle[] {
  // E-08: HTF history carried from before the loaded 1m window (htfCarry / run seed) feeds the
  // ATR series too, so weekly/daily ATR is not silently averaged over a handful of buckets.
  const seedBars = tf !== '1m' && seedHtf ? seedHtf[tf] ?? [] : [];
  const closedBucketEndMs = bucketStartMs(asOfMs, tf, alignment);
  const closedBucketsEnd = countClosedM1By(m1, closedBucketEndMs);
  const endExclusive =
    closedBucketsEnd > 0 ? closedBucketsEnd : countClosedM1By(m1, asOfMs);
  if (endExclusive <= 0) return seedBars.filter(b => b.timestamp < closedBucketEndMs);
  const tfMs = FLAGPRO_TF_SECONDS[tf] * 1000;
  const lookbackBars = Math.max(30, atrPeriod + 16);
  // Start on a bucket boundary so the first ATR bar is a full bucket, not a partial one.
  const windowStartMs = bucketStartMs(asOfMs - lookbackBars * tfMs, tf, alignment);
  const startIdx = lowerBoundM1(m1, windowStartMs, endExclusive);
  // Seed bars strictly before the first built bucket never duplicate a built one.
  const builtStartMs =
    startIdx < endExclusive
      ? bucketStartMs(m1[startIdx].timestamp, tf, alignment)
      : closedBucketEndMs;
  const keptSeed =
    startIdx === 0
      ? seedBars.filter((b) => b.timestamp < builtStartMs)
      : seedBars.filter((b) => b.timestamp >= windowStartMs && b.timestamp < builtStartMs);

  const prebuilt = closedBucketsEnd > 0 ? prebuiltHtf?.[tf] : undefined;
  let built: Candle[];
  if (prebuilt && prebuilt.length > 0) {
    const bStart = lowerBoundBarTs(prebuilt, windowStartMs);
    const bEnd = lowerBoundBarTs(prebuilt, closedBucketEndMs);
    built = bEnd > bStart ? prebuilt.slice(bStart, bEnd) : [];
  } else {
    const slice = m1.slice(startIdx, endExclusive);
    built = buildHtfFromM1(slice, tf, alignment);
  }
  // A checkpoint can bisect a forming bucket. Complete that bar with the
  // visible suffix only, never with seed prices from after formation.
  const tail = seedBars[seedBars.length - 1];
  if (built.length && tail && tail.timestamp === built[0].timestamp &&
      m1[0].timestamp <= asOfMs) {
    const first = { ...built[0] };
    first.open = tail.open;
    first.high = Math.max(tail.high, first.high);
    first.low = Math.min(tail.low, first.low);
    first.volume += tail.volume || 0;
    built = [first, ...built.slice(1)];
  }
  return keptSeed.length > 0 ? [...keptSeed, ...built] : built;
}

export function simulateTimelineTrades(params: {
  timelines: NodeTimeline[];
  m1: Candle[];
  spec: BacktestRunSpec;
  /** When set, only these nodes are simulated; the others still feed the passport pool of the simulated ones. */
  onlyNodeKeys?: Set<string>;
  /** Nodes already traded in an earlier chunk (K-02); they stay in the list for the passport pool but are not re-simulated. */
  skipNodeKeys?: Set<string>;
  /** Populated with keys of nodes whose first entry happened during warm-up (`< spec.fromMs`) so later chunks skip them. */
  warmupSpentNodeKeys?: Set<string>;
  /** E-08: HTF candles carried from before the loaded 1m window, used to extend the ATR series. */
  seedHtf?: HtfSeedMap;
}): BacktestTrade[] {
  const { timelines, m1, spec, onlyNodeKeys, skipNodeKeys, warmupSpentNodeKeys, seedHtf } = params;
  if (m1.length === 0 || timelines.length === 0) return [];

  const isFiveMinMode = spec.stepSec === 300;
  const execSeries = isFiveMinMode ? buildHtfFromM1(m1, '5m', spec.htfAlignment) : m1;
  if (execSeries.length === 0) return [];
  const prebuiltHtf = !isFiveMinMode ? buildPrebuiltHtfMap(m1, spec.htfAlignment) : undefined;
  const fastTradePass =
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
      ?.FLAGPRO_FAST_TRADEPASS === '1';
  const m1RangeIdx = fastTradePass && !isFiveMinMode ? new CandleRangeIndex(m1) : undefined;

  const safePoint = spec.pointSize > 0 ? spec.pointSize : 0.0001;
  const pipSize =
    spec.digits === 2 || spec.digits === 3 || spec.digits === 5
      ? safePoint * 10
      : safePoint;
  const spreadPriceOverride = Math.max(0, spec.spreadPips * pipSize);
  // E-03: widen the fixed spread during nightly rollover and week open (real broker behavior).
  const spreadMultiplier = backtestSpreadMultiplierFactory(weekOpenTimestamps(execSeries));
  const atrPeriod = spec.settings.slAtrPeriod || 14;
  const { entries: timelineIndex, byBoxId } = buildTimelineIndex(timelines);

  const out: BacktestTrade[] = [];
  const enteredCandidates: Array<{
    tl: NodeTimeline;
    interval: NodeInterval;
    sim: SimulatedTradeSetup;
    atrInsufficient: boolean;
  }> = [];

  for (const tl of timelines) {
    if (isFiveMinMode && tl.tf === '1m') continue;
    if (onlyNodeKeys && !onlyNodeKeys.has(tl.key)) continue;
    if (skipNodeKeys?.has(tl.key)) continue;
    let sameDirChainFromMs: number | undefined = undefined;
    let prevIsBuy: boolean | null = null;
    let prevEndMs: number | null = null;

    for (const interval of tl.intervals) {
      if (interval.fromMs >= spec.toMs) break;
      if (isLsOnlyRoles(interval.identity.roles)) continue;

      if (prevIsBuy === interval.isBuy && prevEndMs === interval.fromMs) {
        if (sameDirChainFromMs === undefined) sameDirChainFromMs = interval.fromMs;
      } else {
        sameDirChainFromMs = interval.fromMs;
      }
      prevIsBuy = interval.isBuy;
      prevEndMs = interval.toMs;

      const searchEndTimeMs =
        interval.toMs !== null ? Math.min(interval.toMs, spec.toMs) : spec.toMs;
      if (searchEndTimeMs <= interval.fromMs) continue;
      // Closed carry intervals describe the past (and may have been compacted).
      // Keep them for ancestry/deadlines, never search them for a new fill.
      if (skipNodeKeys && searchEndTimeMs <= spec.fromMs) continue;

      // The simulator reads ATR at the formation time, so the series is anchored on formation.
      // formEndMs <= max(fromMs, formEndMs), so nothing after that causal cut is ever read.
      const formEndMs =
        interval.box.formationTimeMs > 0 ? interval.box.formationTimeMs : interval.box.t1Ms;
      const atrCutMs = formEndMs;
      let atrInsufficient = false;
      const atrSeries = () => {
        const bars = buildCausalAtrSeries(
          m1,
          tl.tf,
          spec.htfAlignment,
          atrCutMs,
          atrPeriod,
          seedHtf,
          prebuiltHtf,
        );
        atrInsufficient = bars.length < atrPeriod + 1;
        return bars;
      };

      const priorSameDirFromMs =
        sameDirChainFromMs !== undefined && sameDirChainFromMs < interval.fromMs
          ? sameDirChainFromMs
          : undefined;

      const sim = simulateSingleNodeTrade({
        box: interval.box,
        isBuy: interval.isBuy,
        originAnchorPrice: interval.originAnchorPrice,
        entrySeries: execSeries,
        exitSeries: execSeries,
        atrSeries,
        settings: spec.settings,
        pointSize: safePoint,
        pipSize,
        digits: spec.digits,
        searchStartTimeMs: interval.fromMs,
        firstSightingMs: tl.intervals[0].fromMs, // E-04: deadlines count from the physical node's first sighting
        priorSameDirFromMs,
        searchEndTimeMs,
        spreadPriceOverride,
        spreadMultiplier,
      });

      if (!sim) continue;

      // First interval that yields an entry ends the node (even if before spec.fromMs)
      if (sim.entryTimeMs < spec.fromMs) {
        warmupSpentNodeKeys?.add(tl.key);
        break;
      }

      if (fastTradePass) {
        enteredCandidates.push({ tl, interval, sim, atrInsufficient });
        break;
      }

      const { passport, aliveAtEntryPool } = buildCausalPassportForTrade({
        timelineIndex,
        byBoxId,
        targetBox: interval.box,
        targetIdentity: interval.identity,
        entryTimeMs: sim.entryTimeMs,
        spec,
      });

      const entryContext = computeEntryMarketContext({
        targetBox: interval.box,
        isBuy: interval.isBuy,
        entryTimeMs: sim.entryTimeMs,
        entryPrice: sim.entryPrice,
        defaultRiskPrice: sim.risk,
        pipSize,
        aliveBoxesAtEntry: aliveAtEntryPool,
        m1Candles: isFiveMinMode ? [] : m1,
        fallbackCandles: isFiveMinMode ? execSeries : undefined,
        fallbackTf: isFiveMinMode ? '5m' : undefined,
        htfAlignment: spec.htfAlignment,
        settings: spec.settings,
        prebuiltHtf,
      });

      const trade: BacktestTrade = {
        ...sim,
        id: `bt_${tl.key}_${sim.entryTimeMs}`,
        nodeName: interval.nodeName,
        nodeTypeKey: interval.nodeTypeKey,
        identity: cloneIdentityFast(interval.identity),
        passport,
        entryContext,
        isBuy: interval.isBuy,
        passesRoleFilter: true,
        nodeKey: tl.key,
        labelFirstSeenMs: interval.fromMs,
        isOpen: !sim.isClosed,
        dpBreakDir: interval.dpBreakDir,
        mouthBreakDir: interval.mouthBreakDir,
        mouthParentTfTag: interval.mouthParentTfTag,
        atrInsufficient,
        boxGeometry: {
          t1Ms: interval.box.t1Ms,
          t2Ms: interval.box.t2Ms,
          top: interval.box.top,
          bottom: interval.box.bottom,
          confirmationTimeMs: interval.box.confirmationTimeMs,
        },
      };
      out.push(trade);
      break;
    }
  }

  if (fastTradePass) {
    enteredCandidates.sort((a, b) => {
      if (a.sim.entryTimeMs !== b.sim.entryTimeMs) return a.sim.entryTimeMs - b.sim.entryTimeMs;
      return a.tl.key < b.tl.key ? -1 : a.tl.key > b.tl.key ? 1 : 0;
    });
    const activeEntries: TimelineIndexEntry[] = [];
    let cursor = 0;
    const totalIdx = timelineIndex.length;

    for (let i = 0; i < enteredCandidates.length; i++) {
      const { tl, interval, sim, atrInsufficient } = enteredCandidates[i];
      const entryTimeMs = sim.entryTimeMs;
      while (cursor < totalIdx && timelineIndex[cursor].firstFromMs <= entryTimeMs) {
        const cand = timelineIndex[cursor++];
        if (cand.lastEndMs === null || cand.lastEndMs > entryTimeMs) {
          activeEntries.push(cand);
        }
      }
      // In-place order-preserving compaction of timelines that ended by entryTimeMs
      let w = 0;
      for (let r = 0; r < activeEntries.length; r++) {
        const e = activeEntries[r];
        if (e.lastEndMs === null || e.lastEndMs > entryTimeMs) {
          if (w !== r) activeEntries[w] = e;
          w++;
        }
      }
      activeEntries.length = w;

      const { passport, aliveAtEntryPool } = buildCausalPassportForTrade({
        timelineIndex: activeEntries,
        byBoxId,
        targetBox: interval.box,
        targetIdentity: interval.identity,
        entryTimeMs,
        spec,
      });

      const entryContext = computeEntryMarketContext({
        targetBox: interval.box,
        isBuy: interval.isBuy,
        entryTimeMs,
        entryPrice: sim.entryPrice,
        defaultRiskPrice: sim.risk,
        pipSize,
        aliveBoxesAtEntry: aliveAtEntryPool,
        m1Candles: isFiveMinMode ? [] : m1,
        fallbackCandles: isFiveMinMode ? execSeries : undefined,
        fallbackTf: isFiveMinMode ? '5m' : undefined,
        htfAlignment: spec.htfAlignment,
        settings: spec.settings,
        prebuiltHtf,
        m1RangeIdx,
      });

      out.push({
        ...sim,
        id: `bt_${tl.key}_${entryTimeMs}`,
        nodeName: interval.nodeName,
        nodeTypeKey: interval.nodeTypeKey,
        identity: cloneIdentityFast(interval.identity),
        passport,
        entryContext,
        isBuy: interval.isBuy,
        passesRoleFilter: true,
        nodeKey: tl.key,
        labelFirstSeenMs: interval.fromMs,
        isOpen: !sim.isClosed,
        dpBreakDir: interval.dpBreakDir,
        mouthBreakDir: interval.mouthBreakDir,
        mouthParentTfTag: interval.mouthParentTfTag,
        atrInsufficient,
        boxGeometry: {
          t1Ms: interval.box.t1Ms,
          t2Ms: interval.box.t2Ms,
          top: interval.box.top,
          bottom: interval.box.bottom,
          confirmationTimeMs: interval.box.confirmationTimeMs,
        },
      });
    }
    return out;
  }

  out.sort((a, b) => {
    if (a.entryTimeMs !== b.entryTimeMs) return a.entryTimeMs - b.entryTimeMs;
    return a.nodeKey < b.nodeKey ? -1 : a.nodeKey > b.nodeKey ? 1 : 0;
  });

  return out;
}

/**
 * Reconstructs a trade's passport strictly from timeline intervals that already existed by `entryTimeMs`,
 * so fractal nesting, swap lineage, and IP anchors match live runs with zero future look-ahead.
 */
function buildCausalPassportForTrade(params: {
  timelineIndex: TimelineIndexEntry[];
  byBoxId: Map<string, TimelineIndexEntry[]>;
  targetBox: FlagBoxItem;
  targetIdentity: NodeTimeline['intervals'][number]['identity'];
  entryTimeMs: number;
  spec: BacktestRunSpec;
}): { passport: BoxNodePassport | undefined; aliveAtEntryPool: FlagBoxItem[] } {
  const { timelineIndex, byBoxId, targetBox, targetIdentity, entryTimeMs, spec } = params;
  const selfCopy: FlagBoxItem = {
    ...targetBox,
    passport: undefined,
    identity: cloneIdentityFast(targetIdentity),
  };
  const selfSec = FLAGPRO_TF_SECONDS[targetBox.tf];
  const causalPool: FlagBoxItem[] = [selfCopy];
  const aliveAtEntryPool: FlagBoxItem[] = [];
  const addedToCausal = new Set<string>([selfCopy.id]);

  for (let i = 0; i < timelineIndex.length; i++) {
    const entry = timelineIndex[i];
    if (entry.firstFromMs > entryTimeMs) break;
    // Closed timelines whose last interval ended by `entryTimeMs` cannot be alive at entry.
    // Ancestors (`swapParentBoxId` / `rsParentBoxId`) are resolved directly via `byBoxId` below.
    if (entry.lastEndMs !== null && entry.lastEndMs <= entryTimeMs) {
      continue;
    }
    const latestIv = findLatestIntervalAt(entry.tl.intervals, entryTimeMs);
    if (!latestIv || latestIv.box.id === selfCopy.id) continue;
    const aliveAtEntry = latestIv.toMs === null || latestIv.toMs > entryTimeMs;
    if (!aliveAtEntry) continue;
    const boxCopy =
      latestIv.box.identity === undefined
        ? { ...latestIv.box, identity: latestIv.identity }
        : latestIv.box;
    aliveAtEntryPool.push(boxCopy);
    if (entry.tfSec > selfSec) {
      causalPool.push(boxCopy);
      addedToCausal.add(boxCopy.id);
    }
  }

  // Pull only the ancestor chain (`swapParentBoxId` / `rsParentBoxId`) needed by chainEngine.
  const queue: FlagBoxItem[] = [selfCopy];
  const visitedAnc = new Set<string>([selfCopy.id]);
  let hops = 0;
  while (queue.length > 0 && hops < 16) {
    const cur = queue.shift()!;
    hops++;
    const parentIds = [cur.swapParentBoxId, cur.rsParentBoxId];
    for (let p = 0; p < parentIds.length; p++) {
      const pid = parentIds[p];
      if (!pid || visitedAnc.has(pid)) continue;
      visitedAnc.add(pid);
      const candidates = byBoxId.get(pid);
      if (!candidates) continue;
      let resolved: FlagBoxItem | null = null;
      for (let c = 0; c < candidates.length; c++) {
        const ancEntry = candidates[c];
        if (ancEntry.firstFromMs > entryTimeMs) continue;
        const ancIv = findLatestIntervalAt(ancEntry.tl.intervals, entryTimeMs);
        if (!ancIv || ancIv.box.id !== pid) continue;
        const ancAlive = ancIv.toMs === null || ancIv.toMs > entryTimeMs;
        if (ancEntry.tfSec > selfSec && !ancAlive) continue;
        resolved =
          ancIv.box.identity === undefined
            ? { ...ancIv.box, identity: ancIv.identity }
            : ancIv.box;
      }
      if (resolved) {
        if (!addedToCausal.has(resolved.id)) {
          causalPool.push(resolved);
          addedToCausal.add(resolved.id);
        }
        queue.push(resolved);
      }
    }
  }

  buildBoxPassportsAndChains({
    activeBoxes: [selfCopy],
    allComputedBoxes: causalPool,
    settings: spec.settings,
    digits: spec.digits,
    decisionTimeMs: entryTimeMs,
  });

  return { passport: selfCopy.passport, aliveAtEntryPool };
}
