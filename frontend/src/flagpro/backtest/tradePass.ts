import { Candle } from '../../types/chart';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';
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

function buildTimelineIndex(timelines: NodeTimeline[]): TimelineIndexEntry[] {
  const entries: TimelineIndexEntry[] = [];
  for (const tl of timelines) {
    if (tl.intervals.length === 0) continue;
    const firstFromMs = tl.intervals[0].fromMs;
    const lastEndMs = tl.intervals[tl.intervals.length - 1].toMs;
    entries.push({
      tl,
      firstFromMs,
      lastEndMs,
      tfSec: FLAGPRO_TF_SECONDS[tl.tf],
    });
  }
  entries.sort((a, b) => a.firstFromMs - b.firstFromMs);
  return entries;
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
export function buildCausalAtrSeries(
  m1: Candle[],
  tf: FlagProTimeframe,
  alignment: HtfAlignment,
  asOfMs: number,
  atrPeriod: number,
  seedHtf?: HtfSeedMap,
): Candle[] {
  // E-08: HTF history carried from before the loaded 1m window (htfCarry / run seed) feeds the
  // ATR series too, so weekly/daily ATR is not silently averaged over a handful of buckets.
  const seedBars = tf !== '1m' && seedHtf ? seedHtf[tf] ?? [] : [];
  const closedBucketEndMs = bucketStartMs(asOfMs, tf, alignment);
  const closedBucketsEnd = countClosedM1By(m1, closedBucketEndMs);
  const endExclusive =
    closedBucketsEnd > 0 ? closedBucketsEnd : countClosedM1By(m1, asOfMs);
  if (endExclusive <= 0) return seedBars;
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
  const keptSeed = seedBars.filter((b) => b.timestamp < builtStartMs);
  const slice = m1.slice(startIdx, endExclusive);
  const built = buildHtfFromM1(slice, tf, alignment);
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
  /** E-08: HTF candles carried from before the loaded 1m window, used to extend the ATR series. */
  seedHtf?: HtfSeedMap;
}): BacktestTrade[] {
  const { timelines, m1, spec, onlyNodeKeys, skipNodeKeys, seedHtf } = params;
  if (m1.length === 0 || timelines.length === 0) return [];

  const safePoint = spec.pointSize > 0 ? spec.pointSize : 0.0001;
  const pipSize =
    spec.digits === 2 || spec.digits === 3 || spec.digits === 5
      ? safePoint * 10
      : safePoint;
  const spreadPriceOverride = Math.max(0, spec.spreadPips * pipSize);
  // E-03: widen the fixed spread during nightly rollover and week open (real broker behavior).
  const spreadMultiplier = backtestSpreadMultiplierFactory(weekOpenTimestamps(m1));
  const atrPeriod = spec.settings.slAtrPeriod || 14;
  const timelineIndex = buildTimelineIndex(timelines);

  const out: BacktestTrade[] = [];

  for (const tl of timelines) {
    if (onlyNodeKeys && !onlyNodeKeys.has(tl.key)) continue;
    if (skipNodeKeys?.has(tl.key)) continue;
    let sameDirChainFromMs: number | undefined = undefined;
    let prevIsBuy: boolean | null = null;
    let prevEndMs: number | null = null;

    for (const interval of tl.intervals) {
      if (interval.fromMs >= spec.toMs) break;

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

      // The simulator reads ATR at the formation time, so the series is anchored on formation.
      // formEndMs <= max(fromMs, formEndMs), so nothing after that causal cut is ever read.
      const formEndMs =
        interval.box.formationTimeMs > 0 ? interval.box.formationTimeMs : interval.box.t1Ms;
      const atrCutMs = formEndMs;
      const atrSeries = buildCausalAtrSeries(
        m1,
        tl.tf,
        spec.htfAlignment,
        atrCutMs,
        atrPeriod,
        seedHtf,
      );
      // E-08: not enough HTF bars for a full ATR average — flag it instead of silently
      // substituting a shorter (or 1m) series.
      const atrInsufficient = atrSeries.length < atrPeriod + 1;

      const priorSameDirFromMs =
        sameDirChainFromMs !== undefined && sameDirChainFromMs < interval.fromMs
          ? sameDirChainFromMs
          : undefined;

      const sim = simulateSingleNodeTrade({
        box: interval.box,
        isBuy: interval.isBuy,
        originAnchorPrice: interval.originAnchorPrice,
        entrySeries: m1,
        exitSeries: m1,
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
        break;
      }

      const passport = buildCausalPassportForTrade({
        timelineIndex,
        targetBox: interval.box,
        targetIdentity: interval.identity,
        entryTimeMs: sim.entryTimeMs,
        spec,
      });

      const trade: BacktestTrade = {
        ...sim,
        id: `bt_${tl.key}_${sim.entryTimeMs}`,
        nodeName: interval.nodeName,
        nodeTypeKey: interval.nodeTypeKey,
        identity: cloneIdentityFast(interval.identity),
        passport,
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

  out.sort((a, b) => {
    if (a.entryTimeMs !== b.entryTimeMs) return a.entryTimeMs - b.entryTimeMs;
    return a.nodeKey.localeCompare(b.nodeKey);
  });

  return out;
}

/**
 * Reconstructs a trade's passport strictly from timeline intervals that already existed by `entryTimeMs`,
 * so fractal nesting, swap lineage, and IP anchors match live runs with zero future look-ahead.
 */
function buildCausalPassportForTrade(params: {
  timelineIndex: TimelineIndexEntry[];
  targetBox: FlagBoxItem;
  targetIdentity: NodeTimeline['intervals'][number]['identity'];
  entryTimeMs: number;
  spec: BacktestRunSpec;
}): BoxNodePassport | undefined {
  const { timelineIndex, targetBox, targetIdentity, entryTimeMs, spec } = params;
  const selfCopy: FlagBoxItem = {
    ...targetBox,
    passport: undefined,
    identity: cloneIdentityFast(targetIdentity),
  };
  const selfSec = FLAGPRO_TF_SECONDS[targetBox.tf];
  const causalPool: FlagBoxItem[] = [selfCopy];

  for (let i = 0; i < timelineIndex.length; i++) {
    const entry = timelineIndex[i];
    if (entry.firstFromMs > entryTimeMs) break;
    const isHtf = entry.tfSec > selfSec;
    if (isHtf && entry.lastEndMs !== null && entry.lastEndMs <= entryTimeMs) {
      continue;
    }
    const latestIv = findLatestIntervalAt(entry.tl.intervals, entryTimeMs);
    if (!latestIv || latestIv.box.id === selfCopy.id) continue;
    const aliveAtEntry = latestIv.toMs === null || latestIv.toMs > entryTimeMs;
    if (isHtf && !aliveAtEntry) continue;
    causalPool.push({
      ...latestIv.box,
      passport: undefined,
      identity: cloneIdentityFast(latestIv.identity),
    });
  }

  buildBoxPassportsAndChains({
    activeBoxes: [selfCopy],
    allComputedBoxes: causalPool,
    settings: spec.settings,
    digits: spec.digits,
  });

  return selfCopy.passport;
}
