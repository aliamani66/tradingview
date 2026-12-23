import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  FLAGPRO_TF_LABELS,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  ZigZagPivot,
} from '../types';
import { extendBoxBackward, findBreakoutConfirmation } from './boxExtension';
import {
  CandleRangeIndex,
  CandleRangeIndexCache,
  getOrBuildRangeIndex,
} from './candleRangeIndex';
import { IndependentPivotRegistry } from './independentPivots';
import { findBarIndexMs, resolveExactPivotOnCandles } from './pivotTimeMapper';
import { stableBoxKey } from './nodeKey';

/**
 * Frontier breakout recovery (live / replay right edge only).
 *
 * The zigzag registers a pivot only after `swingBars` closed candles of its own timeframe. A node
 * whose newest pivot `p2` is that recent is therefore invisible, even when price has ALREADY broken
 * the node's other edge (`p1`) and confirmed it. This adds `p2` as soon as the break happened, so the
 * box is drawn at the break instead of waiting for the next leg.
 *
 * Only `p1` = the last registered pivot and `p2` = the extreme of the still-unregistered tail are
 * considered, and the leg must still pass `isValidFlagLeg`.
 */
const TF_NUM_IDX: Record<FlagProTimeframe, number> = {
  '1W': 0,
  '1D': 1,
  '4h': 2,
  '1h': 3,
  '15m': 4,
  '5m': 5,
  '1m': 6,
};
const MIN25_MOD = 33_554_432; // 2^25 (~63.8 years of 1-minute timestamps)

/** Exact 53-bit integer key for `(tf, tsA, tsB)` at 1-minute resolution — zero string allocation. */
export function packTfMinutePairKey(tf: FlagProTimeframe, tsA: number, tsB: number): number {
  const m1 = Math.floor(tsA / 60_000) & 0x1ffffff;
  const m2 = Math.floor(tsB / 60_000) & 0x1ffffff;
  return (TF_NUM_IDX[tf] * MIN25_MOD + m1) * MIN25_MOD + m2;
}

// isValidFlagLeg(i) reads up to i+4 (continuation bypass of false HTF lock). Store values,
// never references to mutable pivots, and invalidate up to 4 legs before the first change.
class LegPrefix {
  private prices: number[] = [];
  private states: number[] = [];
  private timestamps: number[] = [];
  private legs: boolean[] = [];
  legEntries: Array<LegGeometryCacheEntry | undefined> = [];

  update(pivots: ZigZagPivot[]): boolean[] {
    const n = pivots.length;
    const prevLen = this.prices.length;
    let unchanged = 0;
    for (let i = 0; i < n; i++) {
      const p = pivots[i];
      const state = (p.isHigh ? 1 : 0) | (p.confirmed ? 2 : 0) | (p.lockedByHTF?.length ? 4 : 0);
      if (
        i === unchanged &&
        this.prices[i] === p.price &&
        this.states[i] === state &&
        this.timestamps[i] === p.timestampMs
      ) {
        unchanged++;
      } else {
        this.prices[i] = p.price;
        this.states[i] = state;
        this.timestamps[i] = p.timestampMs;
      }
    }
    this.prices.length = this.states.length = this.timestamps.length = this.legs.length = n;
    const entryLen = Math.max(0, n - 1);
    if (this.legEntries.length > entryLen) this.legEntries.length = entryLen;
    if (unchanged < n || prevLen !== n) {
      const legStart = Math.max(0, unchanged - 4);
      const entryStart = Math.max(0, unchanged - 1);
      for (let i = legStart; i < entryLen; i++) {
        const nextLeg = isValidFlagLeg(i, pivots);
        if (nextLeg !== this.legs[i] || i >= entryStart) {
          this.legEntries[i] = undefined;
        }
        this.legs[i] = nextLeg;
      }
    }
    if (n > 0) this.legs[n - 1] = false;
    return this.legs;
  }
}

// Only the leg decisions survive between calls. Anchor data is overwritten
// for every valid leg before use, including after overlap removal and recovery.
export class BoxGeometryWorkspace {
  private byTf = new Map<FlagProTimeframe, LegPrefix>();
  preIP: boolean[] = [];
  high: boolean[] = [];
  time: number[] = [];
  price: number[] = [];
  firstBreakBuf = new Float64Array(0);
  earliestStartBuf = new Float64Array(0);
  edgeSlots: import('./edgeBreakEngine').EdgeBreakSlotCache = { entries: [], keys: [] };
  swaps: import('./boxExtension').SwapWorkspace = {};

  classify(tf: FlagProTimeframe, pivots: ZigZagPivot[]): boolean[] {
    let prefix = this.byTf.get(tf);
    if (!prefix) this.byTf.set(tf, prefix = new LegPrefix());
    return prefix.update(pivots);
  }

  getLegEntries(tf: FlagProTimeframe): Array<LegGeometryCacheEntry | undefined> {
    let prefix = this.byTf.get(tf);
    if (!prefix) this.byTf.set(tf, prefix = new LegPrefix());
    return prefix.legEntries;
  }

  reset(): void {
    this.byTf.clear();
    this.edgeSlots.entries.length = 0;
    this.edgeSlots.keys.length = 0;
    if (this.swaps.mitSlotsAct) this.swaps.mitSlotsAct.length = 0;
    if (this.swaps.mitKeysAct) this.swaps.mitKeysAct.length = 0;
    if (this.swaps.unmitSlotsAct) this.swaps.unmitSlotsAct.length = 0;
  }
}

export interface LegGeometryCacheEntry {
  useChartSeries: boolean;
  p1Ts: number;
  p1Price: number;
  p1IsHigh: boolean;
  p2Ts: number;
  p2Price: number;
  p2IsHigh: boolean;
  backwardExt: boolean;
  hasStopper: boolean;
  outcome: 'invalid' | 'confirmed';
  t1Ms: number;
  t2Ms: number;
  formationTimeMs: number;
  confirmationTimeMs: number;
  topPivotTimeMs: number;
  bottomPivotTimeMs: number;
  boxTop: number;
  boxBottom: number;
  isBullish: boolean;
  numKey: number;
  idPrefix: string;
  boxNamePlain: string;
  boxNamePreIp: string;
  defaultDisplayLabel: string;
  lastSwingIdx: number;
  lastId: string;
  keyNy?: string;
  keyEpoch?: string;
}

export interface ExactPivotCacheEntry {
  pivotPrice: number;
  isHigh: boolean;
  timestampMs: number;
  exactPrice: number;
}

export interface DetectCacheMeta {
  cacheable: boolean;
  validUntilChartFirstTs: number;
  maxSafeChartHigh: number;
  minSafeChartLow: number;
  maxSafeTfHigh: number;
  minSafeTfLow: number;
  touchesFormingTfTail: boolean;
}

function buildPivotsWithFrontierBreakoutRecovery(params: {
  pivots: ZigZagPivot[];
  tf: FlagProTimeframe;
  tfCandles: Candle[];
  chartCandles: Candle[];
  canMapToChart: boolean;
  ipRegistry: IndependentPivotRegistry;
  pointSize: number;
  swingBars: number;
  cacheMeta?: DetectCacheMeta;
  cascadeTight?: boolean;
}): ZigZagPivot[] {
  const { pivots, tf, tfCandles, chartCandles, canMapToChart, ipRegistry, pointSize, swingBars, cacheMeta, cascadeTight } = params;
  let confirmedCount = 0;
  let last: ZigZagPivot | undefined;
  for (let i = pivots.length - 1; i >= 0; i--) {
    if (pivots[i].confirmed) {
      if (!last) last = pivots[i];
      confirmedCount++;
      if (confirmedCount >= 2) break;
    }
  }
  const n = tfCandles.length;
  if (confirmedCount < 2 || !last || n < 3) return pivots;
  if (last.lockedByHTF && last.lockedByHTF.length > 0) return pivots;
  if (last.barIndex >= n - 1) return pivots;

  const tfSec = FLAGPRO_TF_SECONDS[tf];
  const tfMs = tfSec * 1000;
  const useChart = canMapToChart && last.timestampMs >= chartCandles[0].timestamp - tfMs;
  const fine = useChart ? chartCandles : tfCandles;
  if (cacheMeta && useChart && chartCandles.length > 0 && !cascadeTight) {
    const c0 = chartCandles[0].timestamp;
    cacheMeta.validUntilChartFirstTs = Math.min(
      cacheMeta.validUntilChartFirstTs,
      last.timestampMs <= c0 ? c0 + 1 : last.timestampMs
    );
  }
  if (cacheMeta && !useChart) {
    cacheMeta.touchesFormingTfTail = true;
  }

  const exactP1 = resolveExactPivotOnCandles(last.timestampMs, tf, last.price, last.isHigh, fine, pointSize);
  if (cacheMeta && useChart && chartCandles.length > 0 && cascadeTight) {
    const c0 = chartCandles[0].timestamp;
    const pts = last.timestampMs;
    cacheMeta.validUntilChartFirstTs = Math.min(cacheMeta.validUntilChartFirstTs, pts + tfMs + 1);
    if (pts > c0) {
      cacheMeta.validUntilChartFirstTs = Math.min(cacheMeta.validUntilChartFirstTs, pts + 1);
    } else {
      const nextInvalid =
        exactP1.matchedWithinEps && exactP1.timestampMs > c0
          ? Math.min(exactP1.timestampMs, pts + tfMs) + 1
          : c0 + 1;
      cacheMeta.validUntilChartFirstTs = Math.min(cacheMeta.validUntilChartFirstTs, nextInvalid);
    }
  }
  const fromIdx = exactP1.barIndex >= 0 ? exactP1.barIndex : findBarIndexMs(fine, exactP1.timestampMs);
  if (fromIdx < 0) return pivots;
  if (fromIdx >= fine.length - 2) {
    if (cacheMeta) cacheMeta.cacheable = false;
    return pivots;
  }

  // p1 Low  -> bounce to the highest high -> a later candle breaks below p1 (bearish node)
  // p1 High -> pullback to the lowest low -> a later candle breaks above p1 (bullish node)
  const wantHighP2 = !last.isHigh;
  let extPrice = exactP1.exactPrice;
  let extIdx = -1;
  let broke = false;
  let hitBreakCondition = false;
  for (let k = fromIdx + 1; k < fine.length; k++) {
    const c = fine[k];
    const breaksP1 = wantHighP2 ? c.low < exactP1.exactPrice : c.high > exactP1.exactPrice;
    if (breaksP1) {
      hitBreakCondition = true;
      broke = extIdx >= 0;
      break;
    }
    if (wantHighP2 ? c.high > extPrice : c.low < extPrice) {
      extPrice = wantHighP2 ? c.high : c.low;
      extIdx = k;
    }
  }
  if (!broke) {
    if (cacheMeta && !hitBreakCondition && useChart) {
      if (wantHighP2) {
        cacheMeta.minSafeChartLow = Math.max(cacheMeta.minSafeChartLow, exactP1.exactPrice);
      } else {
        cacheMeta.maxSafeChartHigh = Math.min(cacheMeta.maxSafeChartHigh, exactP1.exactPrice);
      }
    }
    return pivots;
  }

  const p2TfIdx = findBarIndexMs(tfCandles, fine[extIdx].timestamp);
  if (p2TfIdx <= last.barIndex) return pivots;
  // Only the zone the zigzag cannot have registered yet (fewer than `swingBars` closed candles after it)
  if (p2TfIdx < n - 1 - (Math.max(1, swingBars) + 1)) return pivots;

  const p2: ZigZagPivot = {
    barIndex: p2TfIdx,
    timestampMs: tfCandles[p2TfIdx].timestamp,
    price: extPrice,
    isHigh: wantHighP2,
    label: wantHighP2 ? 'H' : 'L',
    confirmed: true,
  };
  const probe = [p2];
  ipRegistry.applyHtfLocksToLowerTimeframePivots(probe, tf, tfCandles);

  const lastIdx = pivots.lastIndexOf(last);
  const out = [...pivots.slice(0, lastIdx + 1).map((p) => ({ ...p })), probe[0]];
  if (isValidFlagLeg(out.length - 2, out)) {
    if (cacheMeta) cacheMeta.cacheable = false;
    return out;
  }
  return pivots;
}

/**
 * Returns true when `(pivots[idx], pivots[idx + 1])` is NOT a same-HTF duplicate box AND is
 * confirmed as a continuation pullback past `pivots[idx]` in the trend direction:
 * - Direct 3-pivot breakout: Bullish `H1 -> L2 -> H3` (`H3 > H1`), Bearish `L1 -> H2 -> L3` (`L3 < L1`).
 * - Inside 5-pivot continuation: Bullish `H1 -> L2 -> H2(<H1) -> L3(>L2) -> H3(>H1)` (or mirror).
 */
function isConfirmedInsideContinuation(idx: number, pivots: ZigZagPivot[]): boolean {
  if (idx + 2 >= pivots.length) return false;
  const p1 = pivots[idx];
  const p2 = pivots[idx + 1];
  // Never bypass when BOTH endpoints are locked by the same HTF box (that leg IS the HTF box itself).
  if (p1.lockedByHTF?.length && p2.lockedByHTF?.length) {
    for (const tf of p1.lockedByHTF) {
      if (p2.lockedByHTF.includes(tf)) return false;
    }
  }
  const p3 = pivots[idx + 2];
  if (!p3.confirmed) return false;
  // Direct breakout continuation (`H1 -> L2 -> H3 > H1` or `L1 -> H2 -> L3 < L1`)
  if (p1.isHigh && !p2.isHigh && p3.isHigh && p3.price > p1.price) return true;
  if (!p1.isHigh && p2.isHigh && !p3.isHigh && p3.price < p1.price) return true;

  if (idx + 4 >= pivots.length) return false;
  const p4 = pivots[idx + 3];
  const p5 = pivots[idx + 4];
  if (!p4.confirmed || !p5.confirmed) return false;
  if (p1.isHigh && !p2.isHigh) {
    return p3.isHigh && !p4.isHigh && p5.isHigh && p3.price < p1.price && p4.price > p2.price && p5.price > p1.price;
  }
  if (!p1.isHigh && p2.isHigh) {
    return !p3.isHigh && p4.isHigh && !p5.isHigh && p3.price > p1.price && p4.price < p2.price && p5.price < p1.price;
  }
  return false;
}

/**
 * Evaluates whether leg `(pivots[idx], pivots[idx + 1])` is a valid corrective pullback Flag leg:
 * 1. Must NOT touch a Higher-Timeframe Locked Independent Pivot (`lockedByHTF`),
 *    unless confirmed as a non-turning continuation breakout (direct 3-pivot or inside 5-pivot).
 * 2. Both endpoints must be confirmed pivots.
 * 3. Drop (`High -> Low`): pullback Low `p2.price` must hold strictly above previous Low `prevL`.
 * 4. Rally (`Low -> High`): pullback High `p2.price` must hold strictly below previous High `prevH`.
 */
export function isValidFlagLeg(idx: number, pivots: ZigZagPivot[]): boolean {
  if (idx < 0 || idx >= pivots.length - 1) return false;
  const p1 = pivots[idx];
  const p2 = pivots[idx + 1];

  if (!p1.confirmed || !p2.confirmed) return false;

  // Core HTF Box Pivot Lock Rule:
  // If either endpoint is an Independent Pivot from a checked Higher-Timeframe box (e.g. 4h),
  // do NOT draw a lower-timeframe corrective box on that major peak/trough — unless a confirmed
  // continuation breakout proves this pivot is not a structural turn (and not a same-HTF duplicate box).
  if (
    ((p1.lockedByHTF && p1.lockedByHTF.length > 0) ||
      (p2.lockedByHTF && p2.lockedByHTF.length > 0)) &&
    !isConfirmedInsideContinuation(idx, pivots)
  ) {
    return false;
  }

  let prevH = -1;
  let prevL = -1;
  let prevHIdx = -1;
  let prevLIdx = -1;
  for (let j = idx - 1; j >= 0; j--) {
    if (pivots[j].isHigh && prevH < 0) {
      prevH = pivots[j].price;
      prevHIdx = j;
    }
    if (!pivots[j].isHigh && prevL < 0) {
      prevL = pivots[j].price;
      prevLIdx = j;
    }
    if (prevH > 0 && prevL > 0) break;
  }

  // 1. Corrective Drop in Uptrend (High -> Low):
  // Standard Flag (`p2.price > prevL`) OR Engulfing Next Flag (`Ú¯Ø±Ù‡ Ø¨Ø¹Ø¯ÛŒ Ø¯Ø±Ø¨Ø±Ú¯ÛŒØ±Ù†Ø¯Ù‡`) where `p1 >= prevH`,
  // `p2` sweeps `prevL` (engulfing the earlier internal flag!) while holding strictly above the wave's origin Low!
  if (p1.isHigh && !p2.isHigh) {
    if (prevL > 0 && p2.price > prevL) return true;

    if (prevH > 0 && p1.price >= prevH && prevLIdx >= 2) {
      for (let k = prevLIdx - 1; k >= Math.max(0, prevLIdx - 4); k--) {
        const pk = pivots[k];
        if (pk.lockedByHTF && pk.lockedByHTF.length > 0) {
          if (!pk.isHigh) {
            return p2.price > pk.price && prevL > pk.price;
          }
          break;
        }
        if (!pk.isHigh) {
          if (prevL > pk.price && p2.price > pk.price) {
            return true;
          }
          break;
        }
      }
    }
    return false;
  }

  // 2. Corrective Rally in Downtrend (Low -> High):
  // Standard Flag (`p2.price < prevH`) OR Engulfing Next Flag (`Ú¯Ø±Ù‡ Ø¨Ø¹Ø¯ÛŒ Ø¯Ø±Ø¨Ø±Ú¯ÛŒØ±Ù†Ø¯Ù‡`) where `p1 <= prevL`,
  // `p2` sweeps `prevH` (engulfing the earlier internal flag!) while holding strictly below the wave's origin High!
  if (!p1.isHigh && p2.isHigh) {
    if (prevH > 0 && p2.price < prevH) return true;

    if (prevL > 0 && p1.price <= prevL && prevHIdx >= 2) {
      for (let k = prevHIdx - 1; k >= Math.max(0, prevHIdx - 4); k--) {
        const pk = pivots[k];
        if (pk.lockedByHTF && pk.lockedByHTF.length > 0) {
          if (pk.isHigh) {
            return p2.price < pk.price && prevH < pk.price;
          }
          break;
        }
        if (pk.isHigh) {
          if (prevH < pk.price && p2.price < pk.price) {
            return true;
          }
          break;
        }
      }
    }
    return false;
  }

  return false;
}

/**
 * Processes a single timeframe's alternating ZigZag pivots:
 * - Applies HTF Independent Pivot locks (`lockedByHTF`)
 * - Identifies corrective Flag legs & Pre-IP (`LS`) candidates
 * - Validates breakout confirmation & backward extension
 * - Registers this timeframe's confirmed Box Top/Bottom edges as Independent Pivots if `useAsIndepPivot` is checked
 * - Applies `>80%` same-timeframe overlap deduplication
 */
/**
 * Detects a confirmed 2-step (ABC) compound corrective pullback starting at `pivots[idx]`:
 * - Bullish (`H2 -> L2 -> H3 -> L3`): `H3 < H2`, `L3 < L2`, and `L3` still holds strictly above a prior wave-origin Low.
 * - Bearish (`L2 -> H2 -> L3 -> H3`): `L3 > L2`, `H3 > H2`, and `H3` still holds strictly below a prior wave-origin High.
 * Returns `idx + 3` when valid, or `-1` otherwise.
 */
function findAbcCompoundEndPivotIdx(idx: number, pivots: ZigZagPivot[]): number {
  if (idx + 3 >= pivots.length) return -1;
  const p1 = pivots[idx];
  const p2 = pivots[idx + 1];
  const p3 = pivots[idx + 2];
  const p4 = pivots[idx + 3];
  if (!p3.confirmed || !p4.confirmed) return -1;
  if (p4.lockedByHTF && p4.lockedByHTF.length > 0) return -1;

  if (p1.isHigh && !p2.isHigh) {
    if (!(p3.isHigh && !p4.isHigh && p3.price < p1.price && p4.price < p2.price)) return -1;
    for (let k = idx - 1; k >= Math.max(0, idx - 6); k--) {
      const pk = pivots[k];
      if (pk.isHigh && pk.price > p1.price) break;
      if (!pk.isHigh && pk.price < p4.price) return idx + 3;
    }
    return -1;
  }

  if (!p1.isHigh && p2.isHigh) {
    if (!(!p3.isHigh && p4.isHigh && p3.price > p1.price && p4.price > p2.price)) return -1;
    for (let k = idx - 1; k >= Math.max(0, idx - 6); k--) {
      const pk = pivots[k];
      if (!pk.isHigh && pk.price < p1.price) break;
      if (pk.isHigh && pk.price > p4.price) return idx + 3;
    }
    return -1;
  }

  return -1;
}

export function detectTimeframeFlagBoxes(params: {
  tf: FlagProTimeframe;
  pivots: ZigZagPivot[];
  tfCandles: Candle[];
  chartCandles: Candle[];
  chartTf: string;
  settings: FlagProSettings;
  ipRegistry: IndependentPivotRegistry;
  pointSize: number;
  limitStartTimeMs: number;
  /** Whether this TF is explicitly referenced as an `originIpSource` by another active TF */
  forceRegisterBoxEdgesAsIp?: boolean;
  /** Optional index into `historicalSegments[tf]` when scanning a deep historical swing leg */
  segmentIdx?: number;
  rangeCache?: CandleRangeIndexCache;
  cacheMeta?: DetectCacheMeta;
  cascadeTight?: boolean;
  legCache?: Map<number, LegGeometryCacheEntry>;
  geometry?: BoxGeometryWorkspace;
  exactPivotCache?: Map<number, ExactPivotCacheEntry>;
}): FlagBoxItem[] {
  const {
    tf,
    pivots: rawPivots,
    tfCandles,
    chartCandles,
    chartTf,
    settings,
    ipRegistry,
    pointSize,
    limitStartTimeMs,
    forceRegisterBoxEdgesAsIp = false,
    segmentIdx,
    rangeCache,
    cacheMeta,
    cascadeTight = false,
    legCache,
    exactPivotCache,
  } = params;

  if (rawPivots.length < 2 || tfCandles.length < 3) return [];

  const localCache: CandleRangeIndexCache =
    rangeCache ?? new Map<Candle[], CandleRangeIndex>();

  const tfCfg = settings.timeframes[tf];
  if (!tfCfg) return [];

  const chartSec = getTimeframeSeconds(chartTf);
  const tfSec = FLAGPRO_TF_SECONDS[tf];
  const canMapToChart =
    chartCandles.length > 0 && chartSec <= tfSec;

  // Step 0: Mark pivots locked by higher-timeframe boxes (`useAsIndepPivot`)
  ipRegistry.applyHtfLocksToLowerTimeframePivots(rawPivots, tf, tfCandles);

  // Step 0b: At the live/replay right edge, immediately recover a Flag leg whose floor/ceiling has
  // ALREADY broken without waiting for right-hand confirmation bars or the next leg to finish!
  const effectiveRightBars =
    settings.zigzag.mode === 'tv_standard'
      ? Math.max(1, Math.floor(Math.max(2, settings.zigzag.depth) / 2))
      : settings.zigzag.swingBars;
  const pivots =
    segmentIdx === undefined
      ? buildPivotsWithFrontierBreakoutRecovery({
          pivots: rawPivots,
          tf,
          tfCandles,
          chartCandles,
          canMapToChart,
          ipRegistry,
          pointSize,
          swingBars: effectiveRightBars,
          cacheMeta,
          cascadeTight,
        })
      : rawPivots;

  const count = pivots.length;
  if (count < 2) return [];

  if (cacheMeta && canMapToChart && chartCandles.length > 0) {
    const c0 = chartCandles[0].timestamp;
    const tfMsLocal = tfSec * 1000;
    for (let i = 0; i < count; i++) {
      if (!pivots[i].confirmed) continue;
      if (!cascadeTight) {
        const pts = pivots[i].timestampMs;
        if (pts >= c0 - tfMsLocal) {
          cacheMeta.validUntilChartFirstTs = Math.min(
            cacheMeta.validUntilChartFirstTs,
            pts <= c0 ? c0 + 1 : pts
          );
        }
      }
      if (pivots[i].barIndex >= tfCandles.length - 1) {
        cacheMeta.touchesFormingTfTail = true;
      }
    }
  }

  // Step 1: Identify candidate Flag legs & mark which pivots belong to boxes
  const {geometry} = params;
  const isLegBox = geometry?.classify(tf, pivots) ?? new Array<boolean>(count).fill(false);
  const isPreIPBox = geometry?.preIP ?? new Array<boolean>(count).fill(false);
  const targetIPIsHighArr = geometry?.high ?? new Array<boolean>(count).fill(false);
  const targetIPTimeArr = geometry?.time ?? new Array<number>(count).fill(0);
  const targetIPPriceArr = geometry?.price ?? new Array<number>(count).fill(0);

  for (let i = 0; i < count - 1; i++) {
    if (!geometry) isLegBox[i] = isValidFlagLeg(i, pivots);
    else if (isLegBox[i]) {
      isPreIPBox[i] = targetIPIsHighArr[i] = false;
      targetIPTimeArr[i] = targetIPPriceArr[i] = 0;
    }
  }

  type ResolvedExact = { barIndex: number; timestampMs: number; exactPrice: number; matchedWithinEps?: boolean };
  const exactOnChart: Array<ResolvedExact | undefined> = new Array(count);
  const exactOnTf: Array<ResolvedExact | undefined> = new Array(count);
  const tfMs = tfSec * 1000;
  const chartIsSameSeries = canMapToChart && chartCandles === tfCandles;

  const recordChartPivotValidity = (srcPivotTs: number, resolved: ResolvedExact): void => {
    if (!cascadeTight || !cacheMeta || !canMapToChart || chartCandles.length === 0) return;
    const c0 = chartCandles[0].timestamp;
    cacheMeta.validUntilChartFirstTs = Math.min(cacheMeta.validUntilChartFirstTs, srcPivotTs + tfMs + 1);
    if (srcPivotTs > c0) {
      cacheMeta.validUntilChartFirstTs = Math.min(cacheMeta.validUntilChartFirstTs, srcPivotTs + 1);
    } else {
      const nextInvalid =
        resolved.matchedWithinEps && resolved.timestampMs > c0
          ? Math.min(resolved.timestampMs, srcPivotTs + tfMs) + 1
          : c0 + 1;
      cacheMeta.validUntilChartFirstTs = Math.min(cacheMeta.validUntilChartFirstTs, nextInvalid);
    }
  };

  const resolveExactForIdx = (idx: number, useChart: boolean): ResolvedExact => {
    const p = pivots[idx];
    if (!useChart || chartIsSameSeries) {
      const hit = exactOnTf[idx];
      if (hit) return hit;
      let res: ResolvedExact;
      const bi = p.barIndex;
      if (
        bi >= 0 &&
        bi < tfCandles.length &&
        tfCandles[bi].timestamp === p.timestampMs &&
        (bi === 0 || tfCandles[bi - 1].timestamp < p.timestampMs) &&
        (bi === tfCandles.length - 1 || tfCandles[bi + 1].timestamp >= p.timestampMs + tfMs)
      ) {
        const c = tfCandles[bi];
        res = {
          barIndex: bi,
          timestampMs: c.timestamp,
          exactPrice: p.isHigh ? c.high : c.low,
        };
      } else {
        res = resolveExactPivotOnCandles(
          p.timestampMs,
          tf,
          p.price,
          p.isHigh,
          tfCandles,
          pointSize
        );
      }
      exactOnTf[idx] = res;
      if (chartIsSameSeries) exactOnChart[idx] = res;
      return res;
    }

    const hit = exactOnChart[idx];
    if (hit) return hit;
    if (
      exactPivotCache &&
      chartCandles.length > 0 &&
      p.timestampMs >= chartCandles[0].timestamp &&
      p.timestampMs + tfMs <= chartCandles[chartCandles.length - 1].timestamp
    ) {
      const pKey = packTfMinutePairKey(tf, p.timestampMs, p.isHigh ? 60_000 : 0);
      const cHit = exactPivotCache.get(pKey);
      if (cHit && cHit.pivotPrice === p.price && cHit.isHigh === p.isHigh) {
        // barIndex is resolved lazily (-1 triggers findBarIndexMs only if Step 3 misses legCache)
        const fastRes: ResolvedExact = {
          barIndex: -1,
          timestampMs: cHit.timestampMs,
          exactPrice: cHit.exactPrice,
        };
        exactOnChart[idx] = fastRes;
        recordChartPivotValidity(p.timestampMs, fastRes);
        return fastRes;
      }
      const res = resolveExactPivotOnCandles(
        p.timestampMs,
        tf,
        p.price,
        p.isHigh,
        chartCandles,
        pointSize
      );
      exactPivotCache.set(pKey, {
        pivotPrice: p.price,
        isHigh: p.isHigh,
        timestampMs: res.timestampMs,
        exactPrice: res.exactPrice,
      });
      exactOnChart[idx] = res;
      recordChartPivotValidity(p.timestampMs, res);
      return res;
    }
    const res = resolveExactPivotOnCandles(
      p.timestampMs,
      tf,
      p.price,
      p.isHigh,
      chartCandles,
      pointSize
    );
    exactOnChart[idx] = res;
    recordChartPivotValidity(p.timestampMs, res);
    return res;
  };

  // Step 2: Identify Pre-IP (`LS`) boxes leading into Independent Pivots on this timeframe
  const chartMinMatchTs = canMapToChart ? chartCandles[0].timestamp - tfMs : Number.POSITIVE_INFINITY;

  let latestHighLeg = -1;
  let latestLowLeg = -1;
  for (let p = 0; p < count; p++) {
    if (isLegBox[p]) {
      if (geometry) {
        if (pivots[p].isHigh) latestHighLeg = p;
        else latestLowLeg = p;
      }
      continue;
    }
    if (!pivots[p].confirmed) continue;
    // Any pivot NOT absorbed into a corrective box on this TF (including HTF-locked pivots!) is an IP boundary
    if (p > 0 && isLegBox[p - 1]) continue;
    let prevBoxLegIdx = pivots[p].isHigh ? latestHighLeg : latestLowLeg;
    if (!geometry) {
      for (let k = p - 1; k >= 0; k--) {
        if (isLegBox[k] && pivots[k].isHigh === pivots[p].isHigh) {
          prevBoxLegIdx = k;
          break;
        }
      }
    }

    const exactIP = resolveExactForIdx(p, canMapToChart && pivots[p].timestampMs >= chartMinMatchTs);

    if (prevBoxLegIdx >= 0 && !isPreIPBox[prevBoxLegIdx]) {
      isPreIPBox[prevBoxLegIdx] = true;
      targetIPIsHighArr[prevBoxLegIdx] = pivots[p].isHigh;
      targetIPTimeArr[prevBoxLegIdx] = exactIP.timestampMs;
      targetIPPriceArr[prevBoxLegIdx] = exactIP.exactPrice;
    }

    // Register structural pivot in IP registry (filtered visually if `onlyBoxLockedIndepPivots` is true)
    const htfLocks = pivots[p].lockedByHTF;
    const isLocked = Array.isArray(htfLocks) && htfLocks.length > 0;
    ipRegistry.upsertPivot({
      timestampMs: exactIP.timestampMs,
      price: exactIP.exactPrice,
      isHigh: pivots[p].isHigh,
      tf,
      hasIP: true,
      fromBoxEdgeLock: isLocked,
      isStructuralTurn: true,
    });
  }

  // Step 3: Validate breakout confirmation, extend backward, and build confirmed FlagBoxItems
  const tfTag = FLAGPRO_TF_LABELS[tf];
  const createdBoxes: FlagBoxItem[] = [];
  const tfRangeIdx = getOrBuildRangeIndex(tfCandles, localCache);
  const chartRangeIdx = canMapToChart
    ? getOrBuildRangeIndex(chartCandles, localCache)
    : tfRangeIdx;
  const legEntries = geometry && legCache !== undefined && segmentIdx === undefined
    ? geometry.getLegEntries(tf)
    : undefined;

  for (let i = 0; i < count - 1; i++) {
    if (!isLegBox[i]) continue;
    const p1 = pivots[i];
    const abcEndIdx = findAbcCompoundEndPivotIdx(i, pivots);
    const p2Idx = abcEndIdx >= 0 ? abcEndIdx : i + 1;
    const p2 = pivots[p2Idx];

    // Note: Do NOT discard boxes older than `limitStartTimeMs` here when Smart Proximity Radar is enabled,
    // because unmitigated boxes from prior historical legs must remain discoverable when price returns to them!
    if (
      !settings.enableProximityRadar &&
      !settings.smartDisplayMode &&
      limitStartTimeMs > 0 &&
      p1.timestampMs < limitStartTimeMs
    ) {
      continue;
    }

    // Choose reference candle array covering `[p1..live]` with finest available resolution
    const useChartSeries =
      canMapToChart &&
      p1.timestampMs >= chartMinMatchTs;
    const refCandles = useChartSeries ? chartCandles : tfCandles;
    const refLen = refCandles.length;
    const refFirstTs = refCandles[0].timestamp;
    const refLastTs = refCandles[refLen - 1].timestamp;

    const canUseLegCache =
      legCache !== undefined &&
      segmentIdx === undefined &&
      p1.timestampMs >= refFirstTs &&
      p2.timestampMs >= refFirstTs &&
      (useChartSeries || (p1.barIndex < refLen - 1 && p2.barIndex < refLen - 1));
    let legKey = 0;

    let t1Ms: number;
    let t2Ms: number;
    let formationTimeMs: number;
    let confirmationTimeMs: number;
    let topPivotTimeMs: number;
    let bottomPivotTimeMs: number;
    let boxTop: number;
    let boxBottom: number;
    let isBullish: boolean;
    let hitEntry: LegGeometryCacheEntry | undefined;

    const legEntryMatches = (entry: LegGeometryCacheEntry | undefined): boolean =>
      Boolean(
        entry &&
          entry.useChartSeries === useChartSeries &&
          entry.p1Ts === p1.timestampMs &&
          entry.p1Price === p1.price &&
          entry.p1IsHigh === p1.isHigh &&
          entry.p2Ts === p2.timestampMs &&
          entry.p2Price === p2.price &&
          entry.p2IsHigh === p2.isHigh &&
          entry.backwardExt === settings.backwardExtension &&
          (entry.outcome === 'invalid' ||
            (entry.t2Ms <= refLastTs &&
              (!settings.backwardExtension || (entry.hasStopper && refFirstTs <= entry.t1Ms))))
      );

    let cachedLeg = canUseLegCache && legEntries ? legEntries[i] : undefined;
    let legMatched = canUseLegCache && legEntryMatches(cachedLeg);
    if (canUseLegCache && !legMatched) {
      legKey = packTfMinutePairKey(tf, p1.timestampMs, p2.timestampMs);
      cachedLeg = legCache!.get(legKey);
      legMatched = legEntryMatches(cachedLeg);
      if (legMatched && legEntries) legEntries[i] = cachedLeg;
    }
    if (legMatched && cachedLeg) {
      if (cachedLeg.outcome === 'invalid') {
        if (cacheMeta && useChartSeries && cascadeTight) {
          cacheMeta.validUntilChartFirstTs = Math.min(
            cacheMeta.validUntilChartFirstTs,
            p1.timestampMs + tfMs + 1,
            Math.min(p1.timestampMs, p2.timestampMs) + 1
          );
        }
        continue;
      }
      hitEntry = cachedLeg;
      t1Ms = cachedLeg.t1Ms;
      t2Ms = cachedLeg.t2Ms;
      formationTimeMs = cachedLeg.formationTimeMs;
      confirmationTimeMs = cachedLeg.confirmationTimeMs;
      topPivotTimeMs = cachedLeg.topPivotTimeMs;
      bottomPivotTimeMs = cachedLeg.bottomPivotTimeMs;
      boxTop = cachedLeg.boxTop;
      boxBottom = cachedLeg.boxBottom;
      isBullish = cachedLeg.isBullish;
      if (cacheMeta && useChartSeries) {
        if (cascadeTight) {
          cacheMeta.validUntilChartFirstTs = Math.min(
            cacheMeta.validUntilChartFirstTs,
            p1.timestampMs + tfMs + 1,
            Math.min(p1.timestampMs, p2.timestampMs) + 1
          );
          if (settings.backwardExtension) {
            cacheMeta.validUntilChartFirstTs = Math.min(cacheMeta.validUntilChartFirstTs, t1Ms + 1);
          }
        } else if (settings.backwardExtension) {
          cacheMeta.validUntilChartFirstTs = Math.min(cacheMeta.validUntilChartFirstTs, t1Ms);
        }
      }
    } else {
      const refRangeIdx = useChartSeries ? chartRangeIdx : tfRangeIdx;

      const exact1 = resolveExactForIdx(i, useChartSeries);
      const exact2 = resolveExactForIdx(p2Idx, useChartSeries);

      const idx1 = exact1.barIndex >= 0 ? exact1.barIndex : findBarIndexMs(refCandles, exact1.timestampMs);
      const idx2 = exact2.barIndex >= 0 ? exact2.barIndex : findBarIndexMs(refCandles, exact2.timestampMs);
      if (idx1 < 0 || idx2 < 0) continue;

      const exactP1 = exact1.exactPrice;
      const exactP2 = exact2.exactPrice;
      boxTop = Math.max(exactP1, exactP2);
      boxBottom = Math.min(exactP1, exactP2);
      if (boxTop <= boxBottom) continue;

      topPivotTimeMs = p1.isHigh ? exact1.timestampMs : exact2.timestampMs;
      bottomPivotTimeMs = p1.isHigh ? exact2.timestampMs : exact1.timestampMs;

      const idxStart = Math.min(idx1, idx2);
      const idxEnd = Math.max(idx1, idx2);

      // Backward Extension
      const leftIdx = settings.backwardExtension
        ? extendBoxBackward(refCandles, idxStart, boxTop, boxBottom, refRangeIdx)
        : idxStart;

      // Forward Breakout Confirmation
      const breakout = findBreakoutConfirmation(refCandles, idxEnd, boxTop, boxBottom, refRangeIdx);

      // Pending node (spec 6.1 rule 2): both ends registered, neither edge broken yet. On an
      // independent-pivot source TF its edges are independent pivots from now on; no box yet.
      // A leg broken on the wrong side registers nothing (the pipeline recomputes every run).
      // A deep historical segment ends before "now", so its unbroken legs are not pending.
      if (!breakout.brokeUp && !breakout.brokeDown) {
        if (cacheMeta) {
          if (useChartSeries) {
            cacheMeta.maxSafeChartHigh = Math.min(cacheMeta.maxSafeChartHigh, boxTop);
            cacheMeta.minSafeChartLow = Math.max(cacheMeta.minSafeChartLow, boxBottom);
            if (settings.backwardExtension) {
              const c0 = chartCandles[0].timestamp;
              cacheMeta.validUntilChartFirstTs = Math.min(
                cacheMeta.validUntilChartFirstTs,
                leftIdx <= 1 ? c0 + 1 : refCandles[leftIdx].timestamp
              );
            }
          } else {
            cacheMeta.maxSafeTfHigh = Math.min(cacheMeta.maxSafeTfHigh, boxTop);
            cacheMeta.minSafeTfLow = Math.max(cacheMeta.minSafeTfLow, boxBottom);
          }
        }
        if ((tfCfg.useAsIndepPivot || forceRegisterBoxEdgesAsIp) && segmentIdx === undefined) {
          ipRegistry.registerBoxEdgesAsIndependentPivots({
            tf,
            topPivotTimeMs,
            topPrice: boxTop,
            bottomPivotTimeMs,
            bottomPrice: boxBottom,
            pending: true,
          });
        }
        continue;
      }

      if (cacheMeta && !useChartSeries && breakout.confirmIdx >= tfCandles.length - 1) {
        cacheMeta.touchesFormingTfTail = true;
      }

      // Fundamental RTM / FlagPro Confirmation Rule:
      // Drop (High -> Low) MUST break above `boxTop` to confirm Bullish Flag.
      // Rally (Low -> High) MUST break below `boxBottom` to confirm Bearish Flag.
      let wrongSide = false;
      if (p1.isHigh && !p2.isHigh) {
        if (!breakout.brokeUp) wrongSide = true;
      } else if (!p1.isHigh && p2.isHigh) {
        if (!breakout.brokeDown) wrongSide = true;
      } else if (!breakout.brokeUp && !breakout.brokeDown) {
        wrongSide = true;
      }
      if (wrongSide) {
        if (canUseLegCache && breakout.confirmIdx >= 0 && breakout.confirmIdx < refLen - 2) {
          const invEntry: LegGeometryCacheEntry = {
            useChartSeries,
            p1Ts: p1.timestampMs,
            p1Price: p1.price,
            p1IsHigh: p1.isHigh,
            p2Ts: p2.timestampMs,
            p2Price: p2.price,
            p2IsHigh: p2.isHigh,
            backwardExt: settings.backwardExtension,
            hasStopper: false,
            outcome: 'invalid',
            t1Ms: 0,
            t2Ms: 0,
            formationTimeMs: 0,
            confirmationTimeMs: 0,
            topPivotTimeMs: 0,
            bottomPivotTimeMs: 0,
            boxTop: 0,
            boxBottom: 0,
            isBullish: false,
            numKey: 0,
            idPrefix: '',
            boxNamePlain: '',
            boxNamePreIp: '',
            defaultDisplayLabel: '',
            lastSwingIdx: -1,
            lastId: '',
          };
          legCache!.set(legKey, invEntry);
          if (legEntries) legEntries[i] = invEntry;
        }
        continue;
      }

      if (cacheMeta) {
        if (useChartSeries) {
          if (breakout.confirmIdx >= chartCandles.length - 1 || idxEnd >= chartCandles.length - 1) {
            cacheMeta.cacheable = false;
          }
          const c0 = chartCandles[0].timestamp;
          if (settings.backwardExtension) {
            cacheMeta.validUntilChartFirstTs = Math.min(
              cacheMeta.validUntilChartFirstTs,
              leftIdx <= 1 ? c0 + 1 : refCandles[leftIdx].timestamp
            );
          }
        } else if (breakout.confirmIdx >= tfCandles.length - 2 || idxEnd >= tfCandles.length - 2) {
          cacheMeta.touchesFormingTfTail = true;
        }
      }

      let rightIdx = breakout.confirmIdx >= 0 ? breakout.confirmIdx : idxEnd;
      if (rightIdx <= leftIdx && leftIdx < refLen - 1) {
        rightIdx = leftIdx + 1;
      }
      if (rightIdx < refLen - 1) {
        rightIdx += 1;
      }

      t1Ms = refCandles[leftIdx].timestamp;
      t2Ms = refCandles[rightIdx].timestamp;
      formationTimeMs = refCandles[idxEnd].timestamp;
      confirmationTimeMs =
        breakout.confirmIdx >= 0
          ? refCandles[breakout.confirmIdx].timestamp
          : formationTimeMs;

      isBullish = breakout.brokeUp ? true : breakout.brokeDown ? false : !p1.isHigh && p2.isHigh;

      if (
        canUseLegCache &&
        breakout.confirmIdx >= 0 &&
        breakout.confirmIdx < refLen - 2 &&
        rightIdx < refLen - 1
      ) {
        const bKey = `${Math.floor(p1.timestampMs / 1000)}_${Math.floor(p2.timestampMs / 1000)}`;
        const bType = p1.isHigh ? 'B' : 'R';
        const idPref = `${tf}_${bKey}_`;
        const entryObj: LegGeometryCacheEntry = {
          useChartSeries,
          p1Ts: p1.timestampMs,
          p1Price: p1.price,
          p1IsHigh: p1.isHigh,
          p2Ts: p2.timestampMs,
          p2Price: p2.price,
          p2IsHigh: p2.isHigh,
          backwardExt: settings.backwardExtension,
          hasStopper: leftIdx > 0,
          outcome: 'confirmed',
          t1Ms,
          t2Ms,
          formationTimeMs,
          confirmationTimeMs,
          topPivotTimeMs,
          bottomPivotTimeMs,
          boxTop,
          boxBottom,
          isBullish,
          numKey: packTfMinutePairKey(tf, topPivotTimeMs, bottomPivotTimeMs),
          idPrefix: idPref,
          boxNamePlain: `FLAGPRO_BOX_${tfTag}_${bType}_${bKey}`,
          boxNamePreIp: `FLAGPRO_BOX_${tfTag}_PREIP_${bType}_${bKey}`,
          defaultDisplayLabel: `${tfTag} ${isBullish ? '▲' : '▼'} Flag`,
          lastSwingIdx: i,
          lastId: `${idPref}${i}`,
        };
        legCache!.set(legKey, entryObj);
        if (legEntries) legEntries[i] = entryObj;
        hitEntry = entryObj;
      }
    }

    const usePreIp = isPreIPBox[i] && settings.enableLS;
    let boxId: string;
    let boxName: string;
    let defaultLabel: string;
    let numKey: number;
    if (hitEntry) {
      if (hitEntry.lastSwingIdx !== i) {
        hitEntry.lastSwingIdx = i;
        hitEntry.lastId = `${hitEntry.idPrefix}${i}`;
      }
      boxId = hitEntry.lastId;
      boxName = usePreIp ? hitEntry.boxNamePreIp : hitEntry.boxNamePlain;
      defaultLabel = hitEntry.defaultDisplayLabel;
      numKey = hitEntry.numKey;
    } else {
      const boxKey = `${Math.floor(p1.timestampMs / 1000)}_${Math.floor(p2.timestampMs / 1000)}`;
      const boxType = p1.isHigh ? 'B' : 'R';
      const preTag = usePreIp ? '_PREIP_' : '_';
      const segPrefix = segmentIdx !== undefined ? `seg${segmentIdx}_` : '';
      boxId = `${tf}_${segPrefix}${boxKey}_${i}`;
      boxName = `FLAGPRO_BOX_${tfTag}${preTag}${boxType}_${boxKey}`;
      defaultLabel = `${tfTag} ${isBullish ? '▲' : '▼'} Flag`;
      numKey = packTfMinutePairKey(tf, topPivotTimeMs, bottomPivotTimeMs);
    }

    const rsTags: string[] = usePreIp ? ['LS'] : [];

    const boxItem: FlagBoxItem = {
      id: boxId,
      boxName,
      tf,
      tfTag,
      swingIdx: i,
      segmentIdx,
      t1Ms,
      shapeStartMs: t1Ms,
      t2Ms,
      formationTimeMs,
      confirmationTimeMs,
      topPivotTimeMs,
      bottomPivotTimeMs,
      top: boxTop,
      bottom: boxBottom,
      isMitigated: false,
      baseColor: tfCfg.color,
      baseWidth: tfCfg.lineWidth,
      baseStyle: tfCfg.lineStyle,
      isBullish,
      isPreIP: isPreIPBox[i],
      isLSBull: targetIPIsHighArr[i],
      lsSourceTfTag: isPreIPBox[i] ? tfTag : '',
      lsAnchorIpPrice: isPreIPBox[i] ? targetIPPriceArr[i] : undefined,
      targetIPTimeMs: targetIPTimeArr[i],
      targetIPIsHigh: targetIPIsHighArr[i],
      isBOFlag: false,
      isRSBull: false,
      isOInner: false,
      isOInnerBull: false,
      originSourceTfTag: '',
      isSwap: false,
      isSwapBull: false,
      swapSourceRole: '',
      rsTags,
      conciseRoleTag: '',
      fullChainRoleTag: '',
      displayLabel: defaultLabel,
      drawColor: tfCfg.color,
      drawWidth: tfCfg.lineWidth,
      drawStyle: tfCfg.lineStyle,
      isMacro: tf === '1W' || tf === '1D' || tf === '4h',
      hasTradeEntered: false,
      passesRoleFilter: true,
      _numKey: numKey,
      _keyNy: hitEntry ? (hitEntry.keyNy ?? (hitEntry.keyNy = `${tf}|${Math.min(Math.floor(topPivotTimeMs / tfMs) * tfMs, Math.floor(bottomPivotTimeMs / tfMs) * tfMs)}|${Math.max(Math.floor(topPivotTimeMs / tfMs) * tfMs, Math.floor(bottomPivotTimeMs / tfMs) * tfMs)}`)) : undefined,
    };
    if (hitEntry && tfMs >= 14_400_000) {
      // H4/D1/W1 ny_close uses bucketStartMs instead of epoch floor
      boxItem._keyNy = hitEntry.keyNy && hitEntry.keyNy.startsWith('ny:')
        ? hitEntry.keyNy.slice(3)
        : (() => {
            const k = stableBoxKey({ tf, topPivotTimeMs, bottomPivotTimeMs } as FlagBoxItem, 'ny_close');
            hitEntry.keyNy = `ny:${k}`;
            return k;
          })();
    }

    createdBoxes.push(boxItem);
    if (!cascadeTight && cacheMeta && canMapToChart && chartCandles.length > 0) {
      const c0 = chartCandles[0].timestamp;
      if (confirmationTimeMs >= c0) {
        cacheMeta.validUntilChartFirstTs = Math.min(
          cacheMeta.validUntilChartFirstTs,
          confirmationTimeMs + 1
        );
      }
    }
  }

  // Step 4: Overlapping Box Deduplication (>80% vertical overlap within overlapping time span)
  let survivingBoxes = createdBoxes;
  if (settings.removeOverlapping && survivingBoxes.length > 1) {
    const removed = new Set<number>();
    const thresh = Math.max(0.5, Math.min(0.99, settings.overlapThreshold || 0.8));

    // A node whose far edge (top of a bearish node, bottom of a bullish one) was broken before the
    // newer node started is dead: the two are separate zones, neither absorbs the other.
    let firstBreakCache: Float64Array;
    if (geometry) {
      if (geometry.firstBreakBuf.length < survivingBoxes.length) {
        geometry.firstBreakBuf = new Float64Array(Math.max(survivingBoxes.length, geometry.firstBreakBuf.length * 2));
      }
      firstBreakCache = geometry.firstBreakBuf;
      firstBreakCache.fill(-1, 0, survivingBoxes.length);
    } else {
      firstBreakCache = new Float64Array(survivingBoxes.length).fill(-1);
    }
    const wasBrokenBefore = (bIdx: number, b: FlagBoxItem, untilTs: number): boolean => {
      if (geometry && untilTs <= b.confirmationTimeMs) return false;
      let breakTs = firstBreakCache[bIdx];
      if (breakTs === -1) {
        const useChartForBreak = canMapToChart && b.confirmationTimeMs >= chartCandles[0].timestamp;
        if (cascadeTight && cacheMeta && useChartForBreak) {
          cacheMeta.validUntilChartFirstTs = Math.min(
            cacheMeta.validUntilChartFirstTs,
            b.confirmationTimeMs + 1
          );
        }
        const series = useChartForBreak ? chartCandles : tfCandles;
        const rIdx = getOrBuildRangeIndex(series, localCache);
        const { startIdx, stopIdx } = rIdx.findTimeWindowIndices(b.confirmationTimeMs);
        const hitK =
          stopIdx > startIdx
            ? b.isBullish
              ? rIdx.findFirstBelowLow(startIdx, stopIdx, b.bottom)
              : rIdx.findFirstAboveHigh(startIdx, stopIdx, b.top)
            : -1;
        breakTs = hitK >= 0 ? series[hitK].timestamp : Number.POSITIVE_INFINITY;
        firstBreakCache[bIdx] = breakTs;
      }
      return breakTs < untilTs;
    };

    // swingIdx increases, but backward extension can move a later t1 left
    // of an earlier one. Only stop once the entire suffix is out of range.
    const sbLen = survivingBoxes.length;
    let earliestStart: Float64Array;
    if (geometry) {
      if (geometry.earliestStartBuf.length < sbLen) {
        geometry.earliestStartBuf = new Float64Array(Math.max(sbLen, geometry.earliestStartBuf.length * 2));
      }
      earliestStart = geometry.earliestStartBuf;
    } else {
      earliestStart = new Float64Array(sbLen);
    }
    let earliest = Infinity;
    for (let j = sbLen - 1; j >= 0; j--) {
      const t1 = survivingBoxes[j].t1Ms;
      if (t1 < earliest) earliest = t1;
      earliestStart[j] = earliest;
    }
    for (let i = 0; i < survivingBoxes.length; i++) {
      if (removed.has(i)) continue;
      const b1 = survivingBoxes[i];
      const h1 = b1.top - b1.bottom;
      if (h1 <= 0) continue;

      for (let j = i + 1; j < survivingBoxes.length; j++) {
        const b2 = survivingBoxes[j];
        if (b2.swingIdx - b1.swingIdx > 4 && earliestStart[j] > b1.t2Ms) break;
        if (removed.has(j)) continue;
        // Opposite-polarity nodes (bullish Demand vs bearish Supply) must never absorb
        // or copy directional LS polarity from each other during overlap deduplication.
        if (b1.isBullish !== b2.isBullish) continue;
        const h2 = b2.top - b2.bottom;
        if (h2 <= 0) continue;

        const timeOverlap = !(b1.t2Ms < b2.t1Ms || b2.t2Ms < b1.t1Ms);
        const adjacentSameDirWave =
          b1.isBullish === b2.isBullish && b2.swingIdx - b1.swingIdx <= 4;
        if (!timeOverlap && !adjacentSameDirWave) continue;

        const interTop = Math.min(b1.top, b2.top);
        const interBot = Math.max(b1.bottom, b2.bottom);
        if (interTop <= interBot) continue;

        const interH = interTop - interBot;
        const r1 = interH / h1; // Fraction of earlier `b1` covered by newer `b2`
        const r2 = interH / h2; // Fraction of newer `b2` covered by earlier `b1`

        if (
          (r1 > thresh || r2 > thresh) &&
          wasBrokenBefore(i, b1, Math.min(b2.topPivotTimeMs, b2.bottomPivotTimeMs))
        ) {
          continue;
        }

        if (r1 > thresh || r2 > thresh) {
          // RTM Engulfing Rule: If newer box `b2` (`Ú¯Ø±Ù‡ Ø¨Ø¹Ø¯ÛŒ`) encompasses/covers `>= thresh` of `b1`
          // (and is at least ~92% as tall or taller), `b2` absorbed `b1` => `b2` MUST replace `b1`!
          const b2EncompassesB1 = r1 > thresh && h2 >= h1 * 0.92;

          if (b2EncompassesB1) {
            if (b1.isPreIP && !b2.isPreIP && b1.isLSBull === b2.isBullish && b1.targetIPTimeMs > b2.t1Ms) {
              b2.isPreIP = true;
              b2.isLSBull = b1.isLSBull;
              b2.lsSourceTfTag = b1.lsSourceTfTag;
              b2.lsAnchorIpPrice = b1.lsAnchorIpPrice;
              b2.targetIPTimeMs = b1.targetIPTimeMs;
              b2.targetIPIsHigh = b1.targetIPIsHigh;
              if (!b2.rsTags.includes('LS') && settings.enableLS) {
                b2.rsTags.push('LS');
              }
            }
            removed.add(i);
            break;
          } else if (r2 > thresh && r1 <= thresh) {
            // `b1` is the larger outer encompassing box (`b2` sits nested inside `b1`):
            // ALWAYS keep `b1`, and inherit `LS` (`isPreIP`) if nested `b2` carried it.
            if (!b1.isPreIP && b2.isPreIP && b2.isLSBull === b1.isBullish && b2.targetIPTimeMs > b1.t1Ms) {
              b1.isPreIP = true;
              b1.isLSBull = b2.isLSBull;
              b1.lsSourceTfTag = b2.lsSourceTfTag;
              b1.lsAnchorIpPrice = b2.lsAnchorIpPrice;
              b1.targetIPTimeMs = b2.targetIPTimeMs;
              b1.targetIPIsHigh = b2.targetIPIsHigh;
              if (!b1.rsTags.includes('LS') && settings.enableLS) {
                b1.rsTags.push('LS');
              }
            }
            removed.add(j);
          } else if (b1.isPreIP && !b2.isPreIP) {
            removed.add(j);
          } else if (!b1.isPreIP && b2.isPreIP) {
            removed.add(i);
            break;
          } else {
            // Keep earlier `b1` on near-equal overlap tie
            removed.add(j);
          }
        }
      }
    }
    survivingBoxes = survivingBoxes.filter((_, idx) => !removed.has(idx));
  }

  // Step 5: NEW RULE â€” If `useAsIndepPivot` checkbox is checked on this timeframe (e.g. `4h` or `1h`),
  // OR another timeframe explicitly requested this TF as its `originIpSource`,
  // register the Top & Bottom pivots of every surviving confirmed box as Locked Independent Pivots!
  if (tfCfg.useAsIndepPivot || forceRegisterBoxEdgesAsIp) {
    for (const box of survivingBoxes) {
      ipRegistry.registerBoxEdgesAsIndependentPivots({
        tf,
        topPivotTimeMs: box.topPivotTimeMs,
        topPrice: box.top,
        bottomPivotTimeMs: box.bottomPivotTimeMs,
        bottomPrice: box.bottom,
      });
    }
  }

  return survivingBoxes;
}
