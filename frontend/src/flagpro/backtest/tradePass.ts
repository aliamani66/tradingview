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
import { NodeTimeline } from './nodeTimeline';
import { BacktestRunSpec } from './runSettings';

const M1_MS = 60_000;

export interface BacktestTrade extends SimulatedTradeSetup {
  nodeKey: string;
  labelFirstSeenMs: number; // fromMs of the interval the entry belongs to
  isOpen: boolean; // not closed when the data ended
  dpBreakDir: 'up' | 'down' | null;
  mouthBreakDir: 'up' | 'down' | null;
  mouthParentTfTag: string;
  boxGeometry: {
    t1Ms: number;
    t2Ms: number;
    top: number;
    bottom: number;
    confirmationTimeMs: number;
  };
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
function buildCausalAtrSeries(
  m1: Candle[],
  tf: FlagProTimeframe,
  alignment: HtfAlignment,
  asOfMs: number,
  atrPeriod: number,
): Candle[] {
  const closedBucketEndMs = bucketStartMs(asOfMs, tf, alignment);
  const closedBucketsEnd = countClosedM1By(m1, closedBucketEndMs);
  const endExclusive =
    closedBucketsEnd > 0 ? closedBucketsEnd : countClosedM1By(m1, asOfMs);
  if (endExclusive <= 0) return [];
  const tfMs = FLAGPRO_TF_SECONDS[tf] * 1000;
  const lookbackBars = Math.max(30, atrPeriod + 16);
  // Start on a bucket boundary so the first ATR bar is a full bucket, not a partial one.
  const windowStartMs = bucketStartMs(asOfMs - lookbackBars * tfMs, tf, alignment);
  const startIdx = lowerBoundM1(m1, windowStartMs, endExclusive);
  const slice = m1.slice(startIdx, endExclusive);
  return buildHtfFromM1(slice, tf, alignment);
}

export function simulateTimelineTrades(params: {
  timelines: NodeTimeline[];
  m1: Candle[];
  spec: BacktestRunSpec;
}): BacktestTrade[] {
  const { timelines, m1, spec } = params;
  if (m1.length === 0 || timelines.length === 0) return [];

  const safePoint = spec.pointSize > 0 ? spec.pointSize : 0.0001;
  const pipSize =
    spec.digits === 2 || spec.digits === 3 || spec.digits === 5
      ? safePoint * 10
      : safePoint;
  const spreadPriceOverride = Math.max(0, spec.spreadPips * pipSize);
  const atrPeriod = spec.settings.slAtrPeriod || 14;

  const out: BacktestTrade[] = [];

  for (const tl of timelines) {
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
      );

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
        priorSameDirFromMs,
        searchEndTimeMs,
        spreadPriceOverride,
      });

      if (!sim) continue;

      // First interval that yields an entry ends the node (even if before spec.fromMs)
      if (sim.entryTimeMs < spec.fromMs) {
        break;
      }

      const passport = buildCausalPassportForTrade({
        timelines,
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
        identity: structuredClone(interval.identity),
        passport,
        isBuy: interval.isBuy,
        passesRoleFilter: true,
        nodeKey: tl.key,
        labelFirstSeenMs: interval.fromMs,
        isOpen: !sim.isClosed,
        dpBreakDir: interval.dpBreakDir,
        mouthBreakDir: interval.mouthBreakDir,
        mouthParentTfTag: interval.mouthParentTfTag,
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
  timelines: NodeTimeline[];
  targetBox: FlagBoxItem;
  targetIdentity: NodeTimeline['intervals'][number]['identity'];
  entryTimeMs: number;
  spec: BacktestRunSpec;
}): BoxNodePassport | undefined {
  const { timelines, targetBox, targetIdentity, entryTimeMs, spec } = params;
  const selfCopy: FlagBoxItem = {
    ...targetBox,
    passport: undefined,
    identity: structuredClone(targetIdentity),
  };
  const selfSec = FLAGPRO_TF_SECONDS[targetBox.tf];
  const causalPool: FlagBoxItem[] = [selfCopy];

  for (const tl of timelines) {
    let latestIv: NodeTimeline['intervals'][number] | null = null;
    for (const iv of tl.intervals) {
      if (iv.fromMs > entryTimeMs) break;
      latestIv = iv;
    }
    if (!latestIv || latestIv.box.id === selfCopy.id) continue;
    const isHtf = FLAGPRO_TF_SECONDS[tl.tf] > selfSec;
    const aliveAtEntry = latestIv.toMs === null || latestIv.toMs > entryTimeMs;
    if (isHtf && !aliveAtEntry) continue;
    causalPool.push({
      ...latestIv.box,
      passport: undefined,
      identity: structuredClone(latestIv.identity),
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
