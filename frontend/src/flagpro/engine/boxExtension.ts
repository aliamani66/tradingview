import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  MtfCandleMap,
  MtfHistoricalSegmentsMap,
} from '../types';
import {
  CandleRangeIndex,
  CandleRangeIndexCache,
  getOrBuildRangeIndex,
} from './candleRangeIndex';
import { packTfMinutePairKey } from './boxDetector';
import { findBarIndexMs } from './pivotTimeMapper';
import { findBestSwapCandidateIndex, SWAP_TF_STEP_IDX } from './swapMatcher';

/**
 * Backward Extension: expands left edge of a box across preceding candles
 * that stay completely inside `[boxBottom, boxTop]`, plus 1 origin candle.
 * Matches `Flag_Boxes.mqh` lines 228-239.
 */
export function extendBoxBackward(
  candles: Candle[],
  idxStart: number,
  boxTop: number,
  boxBottom: number,
  rangeIdx?: CandleRangeIndex
): number {
  if (rangeIdx) {
    return rangeIdx.extendBackwardInside(idxStart, boxTop, boxBottom);
  }
  let leftIdx = idxStart;
  for (let k = idxStart - 1; k >= 0; k--) {
    const inside = candles[k].low >= boxBottom && candles[k].high <= boxTop;
    if (!inside) {
      leftIdx = k + 1;
      break;
    }
    leftIdx = k;
  }
  if (leftIdx > 0) leftIdx -= 1;
  return leftIdx;
}

/**
 * Scans forward from `idxEnd + 1` to find the exact candle where price first breaks
 * above `boxTop` (`brokeUp`) or below `boxBottom` (`brokeDown`).
 */
export function findBreakoutConfirmation(
  candles: Candle[],
  idxEnd: number,
  boxTop: number,
  boxBottom: number,
  rangeIdx?: CandleRangeIndex
): { brokeUp: boolean; brokeDown: boolean; confirmIdx: number } {
  if (rangeIdx) {
    return rangeIdx.findFirstOutsideRange(idxEnd + 1, boxTop, boxBottom);
  }
  for (let k = idxEnd + 1; k < candles.length; k++) {
    if (candles[k].high > boxTop) {
      return { brokeUp: true, brokeDown: false, confirmIdx: k };
    }
    if (candles[k].low < boxBottom) {
      return { brokeUp: false, brokeDown: true, confirmIdx: k };
    }
  }
  return { brokeUp: false, brokeDown: false, confirmIdx: -1 };
}

/**
 * Resolves the effective structural polarity of a box matching `resolveTradeDirection`:
 * `Origin > DP > Swap > RS > LS > box.isBullish`.
 */
export function getEffectiveBoxBullish(
  box: FlagBoxItem,
  settings?: FlagProSettings
): boolean {
  if (box.isOInner && (settings ? settings.enableOInner : true)) return box.isOInnerBull;
  if ((settings ? settings.enableDP : true) && box.dpLinks && box.dpLinks.length > 0) {
    return box.dpLinks[0].breakDir === 'up';
  }
  if (box.isSwap && (settings ? settings.enableSwap : true)) return box.isSwapBull;
  if (box.isBOFlag && (settings ? settings.enableRS : true)) return box.isRSBull;
  if (box.isPreIP && (settings ? settings.enableLS : true)) return box.isLSBull;
  return box.isBullish;
}

/**
 * Forward Mitigation Extension & Universal Swap Detection (`S-Flag`, `S-LS`, `S-RS`, `S-OInner`).
 * Matches `ProcessUniversalSwapLines` in `Flag_Boxes.mqh` lines 645-750:
 * - Bullish box (Support) extends right until a candle breaks `low < box.bottom` (or to live candle).
 * - Bearish box (Resistance) extends right until a candle breaks `high > box.top` (or to live candle).
 * - If broken and `enableSwap` is true, tags the engulfing/reaction box at the break level with `S-<Role>`.
 */
export interface UnmitigatedScanEntry {
  key: number;
  formationTimeMs: number;
  confirmTs: number;
  isBull: boolean;
  breakPrice: number;
  rangeIdx: CandleRangeIndex;
  safeThroughTs: number;
}

export interface SwapWorkspace {
  brokenIdx?: Int32Array;
  brokenTime?: Float64Array;
  brokenPrice?: Float64Array;
  brokenStart?: Float64Array;
  brokenBull?: Uint8Array;
  brokenOrder?: Int32Array;
  mitSlotsAct?: Array<MitigationBreakCacheEntry | undefined>;
  mitKeysAct?: number[];
  unmitSlotsAct?: Array<UnmitigatedScanEntry | undefined>;
}

function hasTag(tags: string[], tag: string): boolean {
  for (let i = 0; i < tags.length; i++) {
    if (tags[i] === tag) return true;
  }
  return false;
}

function sortBrokenOrder(
  order: Int32Array,
  times: Float64Array,
  idxs: Int32Array,
  lo: number,
  hi: number,
): void {
  if (lo >= hi) return;
  if (hi - lo < 16) {
    for (let i = lo + 1; i <= hi; i++) {
      const x = order[i];
      const xt = times[x];
      const xi = idxs[x];
      let j = i - 1;
      while (j >= lo && (times[order[j]] > xt || (times[order[j]] === xt && idxs[order[j]] > xi))) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = x;
    }
    return;
  }
  const piv = order[(lo + hi) >>> 1];
  const pt = times[piv];
  const pi = idxs[piv];
  let i = lo;
  let j = hi;
  while (i <= j) {
    while (times[order[i]] < pt || (times[order[i]] === pt && idxs[order[i]] < pi)) i++;
    while (times[order[j]] > pt || (times[order[j]] === pt && idxs[order[j]] > pi)) j--;
    if (i <= j) {
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
      i++;
      j--;
    }
  }
  if (lo < j) sortBrokenOrder(order, times, idxs, lo, j);
  if (i < hi) sortBrokenOrder(order, times, idxs, i, hi);
}

export interface MitigationBreakCacheEntry {
  mode: 'chart' | 'mtf' | 'handoff';
  formationTimeMs: number;
  confirmTs: number;
  isBull: boolean;
  breakPrice: number;
  breakTimeMs: number;
  validUntilChartStartTs: number;
}

export function applyForwardExtensionAndSwaps(params: {
  boxes: FlagBoxItem[];
  chartCandles: Candle[];
  chartTf: string;
  mtfCandles: MtfCandleMap;
  historicalSegments?: MtfHistoricalSegmentsMap;
  settings: FlagProSettings;
  pipSize: number;
  /** Skip quadratic Pass 2 Swap scan for background/micro verification pools */
  skipSwaps?: boolean;
  rangeCache?: CandleRangeIndexCache;
  mitigationCache?: Map<number, MitigationBreakCacheEntry>;
  swapWorkspace?: SwapWorkspace;
  fastSaturated?: boolean;
}): void {
  const {
    boxes,
    chartCandles,
    chartTf,
    mtfCandles,
    historicalSegments,
    settings,
    pipSize,
    skipSwaps = false,
    rangeCache,
    mitigationCache,
    fastSaturated = false,
  } = params;
  if (boxes.length === 0) return;

  const localCache: CandleRangeIndexCache =
    rangeCache ?? new Map<Candle[], CandleRangeIndex>();

  const chartSec = getTimeframeSeconds(chartTf);
  const globalLiveTimeMs =
    chartCandles.length > 0
      ? chartCandles[chartCandles.length - 1].timestamp
      : 0;

  // Pick finest continuous bridge series covering deep history gaps (for `1m` / `5m` historical windows)
  const bridgeCandidates: Candle[][] = [
    mtfCandles['5m'] || [],
    mtfCandles['15m'] || [],
    mtfCandles['1h'] || [],
    mtfCandles['4h'] || [],
    mtfCandles['1D'] || [],
  ].filter((arr) => arr.length > 0);

  // Pass 1: Extend every box forward across its full chronological timeline to mitigation break or live bar
  const swapWs = params.swapWorkspace;
  interface BrokenBoxRecord {
    idx: number;
    breakTimeMs: number;
    breakPrice: number;
    isBull: boolean;
    startSearchTimeMs: number;
  }
  const brokenRecords: BrokenBoxRecord[] = swapWs ? [] : [];
  let brokenCount = 0;
  let brokenNeedSort = false;
  let lastBrokenTime = -Infinity;
  let lastBrokenIdx = -1;
  let brokenIdxArr: Int32Array | undefined;
  let brokenTimeArr: Float64Array | undefined;
  let brokenPriceArr: Float64Array | undefined;
  let brokenStartArr: Float64Array | undefined;
  let brokenBullArr: Uint8Array | undefined;
  let brokenOrderArr: Int32Array | undefined;
  if (swapWs) {
    const needBrokenCap = boxes.length;
    if (!swapWs.brokenIdx || swapWs.brokenIdx.length < needBrokenCap) {
      const cap = Math.max(needBrokenCap, (swapWs.brokenIdx?.length ?? 0) * 2);
      swapWs.brokenIdx = new Int32Array(cap);
      swapWs.brokenTime = new Float64Array(cap);
      swapWs.brokenPrice = new Float64Array(cap);
      swapWs.brokenStart = new Float64Array(cap);
      swapWs.brokenBull = new Uint8Array(cap);
      swapWs.brokenOrder = new Int32Array(cap);
    }
    brokenIdxArr = swapWs.brokenIdx;
    brokenTimeArr = swapWs.brokenTime!;
    brokenPriceArr = swapWs.brokenPrice!;
    brokenStartArr = swapWs.brokenStart!;
    brokenBullArr = swapWs.brokenBull!;
    brokenOrderArr = swapWs.brokenOrder!;
  }
  const pushBroken = (idx: number, bTime: number, bPrice: number, bBull: boolean, bStart: number) => {
    if (brokenIdxArr && brokenTimeArr && brokenPriceArr && brokenStartArr && brokenBullArr && brokenOrderArr) {
      if (brokenCount > 0 && (bTime < lastBrokenTime || (bTime === lastBrokenTime && idx < lastBrokenIdx))) {
        brokenNeedSort = true;
      }
      lastBrokenTime = bTime;
      lastBrokenIdx = idx;
      brokenIdxArr[brokenCount] = idx;
      brokenTimeArr[brokenCount] = bTime;
      brokenPriceArr[brokenCount] = bPrice;
      brokenStartArr[brokenCount] = bStart;
      brokenBullArr[brokenCount] = bBull ? 1 : 0;
      brokenOrderArr[brokenCount] = brokenCount;
      brokenCount++;
    } else {
      brokenRecords.push({ idx, breakTimeMs: bTime, breakPrice: bPrice, isBull: bBull, startSearchTimeMs: bStart });
    }
  };
  const mitSlots = swapWs && !skipSwaps ? (swapWs.mitSlotsAct ?? (swapWs.mitSlotsAct = [])) : undefined;
  const mitKeys = swapWs && !skipSwaps ? (swapWs.mitKeysAct ?? (swapWs.mitKeysAct = [])) : undefined;
  const unmitSlots = swapWs && !skipSwaps ? (swapWs.unmitSlotsAct ?? (swapWs.unmitSlotsAct = [])) : undefined;
  const canHandOffChartGlobal = chartCandles.length > 0;
  const chartRangeIdxGlobal =
    unmitSlots && canHandOffChartGlobal ? getOrBuildRangeIndex(chartCandles, localCache) : undefined;

  for (let b = 0; b < boxes.length; b++) {
    const box = boxes[b];
    const tfSec = FLAGPRO_TF_SECONDS[box.tf];
    const boxTfMs = tfSec * 1000;
    const isBull = getEffectiveBoxBullish(box, settings);
    const confirmTs =
      box.confirmationTimeMs > 0 ? box.confirmationTimeMs : box.formationTimeMs;
    const startSearchTimeMs = confirmTs;
    const breakPrice = isBull ? box.bottom : box.top;

    // Start scanning strictly after the confirmation candle itself (NOT `box.t2Ms`, which is
    // `confirmIdx + 1` and would otherwise skip a break on the very next candle after confirmation!).
    let cursorTs = confirmTs;
    let resolvedFineConfirm = false;
    let isBroken = false;
    let breakTimeMs = globalLiveTimeMs || box.t2Ms;
    let brokenStrictlyBeforeLive = false;

    const scanSegment = (
      series: Candle[] | undefined,
      stopBeforeTs = Number.POSITIVE_INFINITY
    ): boolean => {
      if (!series || series.length === 0) return false;
      const lastBarTs = series[series.length - 1].timestamp;
      if (lastBarTs <= cursorTs) return false;

      if (!resolvedFineConfirm && series.length >= 2) {
        const approxSeriesStepMs = Math.max(1, series[1].timestamp - series[0].timestamp);
        if (approxSeriesStepMs < boxTfMs && series[0].timestamp <= confirmTs + boxTfMs) {
          const cFrom = Math.max(0, findBarIndexMs(series, Math.max(box.formationTimeMs, confirmTs)));
          for (let m = cFrom; m < series.length; m++) {
            const sb = series[m];
            if (sb.timestamp >= confirmTs + boxTfMs) break;
            if (sb.timestamp <= box.formationTimeMs) continue;
            if (box.isBullish ? sb.high > box.top : sb.low < box.bottom) {
              if (sb.timestamp > cursorTs) cursorTs = sb.timestamp;
              break;
            }
          }
          resolvedFineConfirm = true;
        }
      }

      const rangeIdx = getOrBuildRangeIndex(series, localCache);
      const { startIdx, stopIdx } = rangeIdx.findTimeWindowIndices(
        cursorTs,
        stopBeforeTs
      );
      if (stopIdx <= startIdx) return false;

      const hitK = isBull
        ? rangeIdx.findFirstBelowLow(startIdx, stopIdx, breakPrice)
        : rangeIdx.findFirstAboveHigh(startIdx, stopIdx, breakPrice);
      if (hitK >= 0) {
        const breakTs = series[hitK].timestamp;
        isBroken = true;
        breakTimeMs = breakTs;
        brokenStrictlyBeforeLive =
          globalLiveTimeMs > 0
            ? breakTs < globalLiveTimeMs
            : hitK < series.length - 1;
        return true;
      }

      cursorTs = series[stopIdx - 1].timestamp;
      return false;
    };

    const mtfTail = mtfCandles[box.tf];
    const mtfTailStartTs =
      mtfTail && mtfTail.length > 0
        ? mtfTail[0].timestamp
        : Number.POSITIVE_INFINITY;
    const canHandOffToChart =
      chartCandles.length > 0 && chartSec <= tfSec;
    const chartStartTs =
      canHandOffToChart && chartCandles.length > 0
        ? chartCandles[0].timestamp
        : Number.POSITIVE_INFINITY;

    const hasMitCache =
      mitigationCache !== undefined && box.segmentIdx === undefined && !historicalSegments;
    const mitCacheKey = hasMitCache || unmitSlots
      ? (box._numKey ?? (box._numKey = packTfMinutePairKey(box.tf, box.topPivotTimeMs, box.bottomPivotTimeMs)))
      : 0;
    const canTrackUnmit =
      unmitSlots !== undefined &&
      chartRangeIdxGlobal !== undefined &&
      box.segmentIdx === undefined &&
      !historicalSegments &&
      canHandOffToChart &&
      chartCandles.length >= 4 &&
      chartStartTs <= box.formationTimeMs &&
      chartStartTs <= confirmTs &&
      !(confirmTs + tfSec * 2000 < mtfTailStartTs);
    let matchedUnmit: UnmitigatedScanEntry | undefined;
    if (canTrackUnmit) {
      const prevUnmit = unmitSlots![b];
      if (
        prevUnmit &&
        prevUnmit.key === mitCacheKey &&
        prevUnmit.formationTimeMs === box.formationTimeMs &&
        prevUnmit.confirmTs === confirmTs &&
        prevUnmit.isBull === isBull &&
        prevUnmit.breakPrice === breakPrice &&
        prevUnmit.rangeIdx === chartRangeIdxGlobal &&
        prevUnmit.safeThroughTs >= confirmTs + boxTfMs &&
        prevUnmit.safeThroughTs < chartCandles[chartCandles.length - 2].timestamp
      ) {
        matchedUnmit = prevUnmit;
      }
    }
    if (hasMitCache && !matchedUnmit) {
      let hit = mitSlots && mitKeys && mitKeys[b] === mitCacheKey ? mitSlots[b] : undefined;
      if (
        !hit ||
        hit.formationTimeMs !== box.formationTimeMs ||
        hit.confirmTs !== confirmTs ||
        hit.isBull !== isBull ||
        hit.breakPrice !== breakPrice
      ) {
        hit = mitigationCache!.get(mitCacheKey);
        if (mitSlots && mitKeys && hit) {
          mitKeys[b] = mitCacheKey;
          mitSlots[b] = hit;
        }
      }
      if (
        hit &&
        hit.formationTimeMs === box.formationTimeMs &&
        hit.confirmTs === confirmTs &&
        hit.isBull === isBull &&
        hit.breakPrice === breakPrice
      ) {
        const validChart =
          hit.mode === 'chart' &&
          canHandOffToChart &&
          chartStartTs <= box.formationTimeMs &&
          chartStartTs <= confirmTs &&
          !(cursorTs + tfSec * 2000 < mtfTailStartTs);
        const validMtf =
          hit.mode === 'mtf' &&
          mtfTail !== undefined &&
          mtfTail.length > 1 &&
          mtfTailStartTs <= box.formationTimeMs &&
          mtfTailStartTs <= confirmTs &&
          hit.breakTimeMs < chartStartTs;
        const validHandoff =
          hit.mode === 'handoff' &&
          canHandOffToChart &&
          mtfTail !== undefined &&
          mtfTail.length > 1 &&
          mtfTailStartTs <= box.formationTimeMs &&
          mtfTailStartTs <= confirmTs &&
          chartStartTs > confirmTs &&
          chartStartTs <= hit.validUntilChartStartTs;
        if (validChart || validMtf || validHandoff) {
          if (unmitSlots) unmitSlots[b] = undefined;
          const cachedBreakTs = hit.breakTimeMs;
          const cachedStrictlyBefore =
            globalLiveTimeMs > 0 ? cachedBreakTs < globalLiveTimeMs : true;
          const fallbackLiveTs =
            globalLiveTimeMs ||
            (mtfTail && mtfTail.length > 0
              ? mtfTail[mtfTail.length - 1].timestamp
              : box.t2Ms);
          let endTimeMs = cachedBreakTs;
          if (endTimeMs <= box.t1Ms) endTimeMs = fallbackLiveTs;
          box.isMitigated = true;
          box.mitigationTimeMs = cachedBreakTs;
          box.t2Ms =
            settings.extensionMode === 'confirm_only'
              ? Math.max(box.t1Ms + 1000, box.confirmationTimeMs)
              : endTimeMs;
          if (!skipSwaps && settings.enableSwap && cachedStrictlyBefore) {
            pushBroken(b, cachedBreakTs, breakPrice, isBull, startSearchTimeMs);
          }
          continue;
        }
      }
    }

    if (matchedUnmit) {
      cursorTs = matchedUnmit.safeThroughTs;
      resolvedFineConfirm = true;
    }

    let lastHitIdx = -1;
    let lastHitSeriesLen = 0;
    const scanSegmentTracked = (
      series: Candle[] | undefined,
      stopBeforeTs = Number.POSITIVE_INFINITY
    ): boolean => {
      const ok = scanSegment(series, stopBeforeTs);
      if (ok && series) {
        lastHitSeriesLen = series.length;
        lastHitIdx = findBarIndexMs(series, breakTimeMs);
      }
      return ok;
    };

    // 1. If box originated in a deep historical segment window (`historicalSegments`), scan it first
    if (box.segmentIdx !== undefined) {
      const originSeg = historicalSegments?.[box.tf]?.[box.segmentIdx];
      scanSegmentTracked(originSeg, mtfTailStartTs);
    }

    // 2. If there is a gap before `mtfTail` starts, scan continuous OHLC bridge candles (`5m`/`15m`/`1h`)
    let usedBridge = false;
    if (!isBroken && cursorTs + tfSec * 2000 < mtfTailStartTs) {
      for (const bridge of bridgeCandidates) {
        if (bridge[0].timestamp <= cursorTs) {
          usedBridge = true;
          scanSegmentTracked(bridge, mtfTailStartTs);
          break;
        }
      }
    }

    // 3. Scan `mtfCandles[box.tf]` (stopping at `chartCandles[0]` if `chartCandles` has finer/equal resolution)
    let brokeOnMtf = false;
    if (!isBroken && mtfTail && mtfTail.length > 0) {
      brokeOnMtf = scanSegmentTracked(mtfTail, chartStartTs);
    }

    // 4. Scan `chartCandles` up to the latest live bar
    let brokeOnChart = false;
    if (!isBroken && chartCandles.length > 0) {
      brokeOnChart = scanSegmentTracked(chartCandles);
    }

    if (hasMitCache && isBroken && !usedBridge) {
      if (
        brokeOnChart &&
        canHandOffToChart &&
        chartStartTs <= box.formationTimeMs &&
        chartStartTs <= confirmTs &&
        (chartSec === 60 || lastHitIdx < lastHitSeriesLen - 1)
      ) {
        const entry: MitigationBreakCacheEntry = {
          mode: 'chart',
          formationTimeMs: box.formationTimeMs,
          confirmTs,
          isBull,
          breakPrice,
          breakTimeMs,
          validUntilChartStartTs: Number.POSITIVE_INFINITY,
        };
        mitigationCache!.set(mitCacheKey, entry);
        if (mitSlots && mitKeys) {
          mitKeys[b] = mitCacheKey;
          mitSlots[b] = entry;
        }
      } else if (
        brokeOnMtf &&
        mtfTail &&
        mtfTailStartTs <= box.formationTimeMs &&
        mtfTailStartTs <= confirmTs &&
        breakTimeMs < chartStartTs &&
        lastHitIdx < lastHitSeriesLen - 1
      ) {
        const entry: MitigationBreakCacheEntry = {
          mode: 'mtf',
          formationTimeMs: box.formationTimeMs,
          confirmTs,
          isBull,
          breakPrice,
          breakTimeMs,
          validUntilChartStartTs: Number.POSITIVE_INFINITY,
        };
        mitigationCache!.set(mitCacheKey, entry);
        if (mitSlots && mitKeys) {
          mitKeys[b] = mitCacheKey;
          mitSlots[b] = entry;
        }
      } else if (
        brokeOnChart &&
        canHandOffToChart &&
        mtfTail &&
        mtfTail.length > 1 &&
        mtfTailStartTs <= box.formationTimeMs &&
        mtfTailStartTs <= confirmTs &&
        chartStartTs > confirmTs &&
        (chartSec === 60 || lastHitIdx < lastHitSeriesLen - 1)
      ) {
        const safeChartCeiling = breakTimeMs - boxTfMs;
        if (chartStartTs <= safeChartCeiling) {
          const entry: MitigationBreakCacheEntry = {
            mode: 'handoff',
            formationTimeMs: box.formationTimeMs,
            confirmTs,
            isBull,
            breakPrice,
            breakTimeMs,
            validUntilChartStartTs: safeChartCeiling,
          };
          mitigationCache!.set(mitCacheKey, entry);
          if (mitSlots && mitKeys) {
            mitKeys[b] = mitCacheKey;
            mitSlots[b] = entry;
          }
        }
      }
    }

    if (unmitSlots) {
      if (canTrackUnmit && !isBroken && !usedBridge && chartRangeIdxGlobal) {
        const safeTs = chartCandles[chartCandles.length - 3].timestamp;
        if (safeTs >= confirmTs + boxTfMs) {
          if (matchedUnmit) {
            matchedUnmit.safeThroughTs = safeTs;
          } else {
            unmitSlots[b] = {
              key: mitCacheKey,
              formationTimeMs: box.formationTimeMs,
              confirmTs,
              isBull,
              breakPrice,
              rangeIdx: chartRangeIdxGlobal,
              safeThroughTs: safeTs,
            };
          }
        } else {
          unmitSlots[b] = undefined;
        }
      } else {
        unmitSlots[b] = undefined;
      }
    }

    const fallbackLiveTs =
      globalLiveTimeMs ||
      (mtfTail && mtfTail.length > 0
        ? mtfTail[mtfTail.length - 1].timestamp
        : box.t2Ms);

    let endTimeMs = isBroken ? breakTimeMs : fallbackLiveTs;
    if (endTimeMs <= box.t1Ms) endTimeMs = fallbackLiveTs;

    box.isMitigated = isBroken;
    box.mitigationTimeMs = isBroken ? breakTimeMs : 0;

    if (settings.extensionMode === 'confirm_only') {
      box.t2Ms = Math.max(box.t1Ms + 1000, box.confirmationTimeMs);
    } else {
      box.t2Ms = endTimeMs;
    }

    if (!skipSwaps && settings.enableSwap && isBroken && brokenStrictlyBeforeLive) {
      pushBroken(b, breakTimeMs, breakPrice, isBull, startSearchTimeMs);
    }
  }

  // Pass 2: Universal Swap Tagging (`S-Flag`, `S-LS`, `S-RS`, `S-Origin`, `S-Swap`)
  // Process breaks chronologically so multi-generation swaps (`Gen-1 -> Gen-2 -> Gen-3`) link cleanly!
  const totalBroken = swapWs ? brokenCount : brokenRecords.length;
  if (skipSwaps || !settings.enableSwap) return;

  if (swapWs && brokenOrderArr && brokenTimeArr && brokenIdxArr) {
    if (brokenNeedSort) sortBrokenOrder(brokenOrderArr, brokenTimeArr, brokenIdxArr, 0, brokenCount - 1);
  } else {
    brokenRecords.sort((a, b) => a.breakTimeMs - b.breakTimeMs || a.idx - b.idx);
  }

  const bullCandIndices: number[] = [];
  const bearCandIndices: number[] = [];
  for (let k = 0; k < boxes.length; k++) {
    if (boxes[k].isBullish) bullCandIndices.push(k);
    else bearCandIndices.push(k);
  }

  const swapRangeCandles =
    mtfCandles['1m'] && mtfCandles['1m'].length > 0 ? mtfCandles['1m'] : chartCandles;
  const getSwapPriceRange =
    swapRangeCandles.length > 0
      ? (fromMs: number, toMs: number): { high: number; low: number } | null => {
          if (toMs < fromMs) return null;
          let lo = 0;
          let hi = swapRangeCandles.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (swapRangeCandles[mid].timestamp < fromMs) lo = mid + 1;
            else hi = mid;
          }
          if (lo >= swapRangeCandles.length || swapRangeCandles[lo].timestamp > toMs) return null;
          let maxH = -Infinity;
          let minL = Infinity;
          for (let k = lo; k < swapRangeCandles.length; k++) {
            const c = swapRangeCandles[k];
            if (c.timestamp > toMs) break;
            if (c.high > maxH) maxH = c.high;
            if (c.low < minL) minL = c.low;
          }
          return maxH > -Infinity ? { high: maxH, low: minL } : null;
        }
      : undefined;

  for (let i = 0; i < totalBroken; i++) {
    let b: number;
    let recIsBull: boolean;
    let recBreakTimeMs: number;
    let recStartMs: number;
    let recBreakPrice: number;
    if (swapWs && brokenOrderArr && brokenIdxArr && brokenBullArr && brokenTimeArr && brokenStartArr && brokenPriceArr) {
      const ri = brokenOrderArr[i];
      b = brokenIdxArr[ri];
      recIsBull = brokenBullArr[ri] === 1;
      recBreakTimeMs = brokenTimeArr[ri];
      recStartMs = brokenStartArr[ri];
      recBreakPrice = brokenPriceArr[ri];
    } else {
      const rec = brokenRecords[i];
      b = rec.idx;
      recIsBull = rec.isBull;
      recBreakTimeMs = rec.breakTimeMs;
      recStartMs = rec.startSearchTimeMs;
      recBreakPrice = rec.breakPrice;
    }
    const srcBox = boxes[b];
    const srcTags = srcBox.rsTags;
    let tagMask = 0;
    for (let t = 0; t < srcTags.length; t++) {
      const tag = srcTags[t];
      if (tag === 'Origin' || tag === 'OInner') { tagMask = 1; break; }
      if (tag === 'RS') tagMask |= 2;
      else if (tag === 'LS') tagMask |= 4;
    }

    let srcRole = 'Flag';
    if (tagMask & 1) {
      srcRole = 'Origin';
    } else if (settings.enableDP && srcBox.dpLinks && srcBox.dpLinks.length > 0) {
      srcRole = 'DP';
    } else if (tagMask & 2) {
      srcRole = 'RS';
    } else if (tagMask & 4) {
      srcRole = 'LS';
    } else if (srcBox.isSwap) {
      srcRole = srcBox.swapSourceRole || 'Flag';
    } else if (srcBox.mouthLinks && srcBox.mouthLinks.length > 0) {
      srcRole = 'Mouth';
    }

    const wantSwapBull = !recIsBull;
    const matchedIdx = findBestSwapCandidateIndex({
      boxes,
      srcIdx: b,
      srcIsBull: recIsBull,
      startSearchMs: recStartMs,
      breakTimeMs: recBreakTimeMs,
      breakPrice: recBreakPrice,
      pipSize,
      candidateIndices: wantSwapBull ? bullCandIndices : bearCandIndices,
      getPriceRange: getSwapPriceRange,
    });

    if (matchedIdx >= 0) {
      const target = boxes[matchedIdx];
      const wouldCycle =
        (target.id !== '' && target.id === srcBox.swapParentBoxId) ||
        target === srcBox._swapParentRef;
      if (!wouldCycle) {
        if (srcBox.id !== '') {
          if (!target.swapParentBoxIds) {
            target.swapParentBoxIds = [srcBox.id];
          } else if (!hasTag(target.swapParentBoxIds, srcBox.id)) {
            target.swapParentBoxIds.push(srcBox.id);
          }
        }
        const prevParent = target._swapParentRef;
        const prevParentTfSec = prevParent ? FLAGPRO_TF_SECONDS[prevParent.tf] : -1;
        // Major-Parent Swap Precedence: a higher-or-equal TF broken parent always supersedes
        // an inner lower-TF broken parent on the shared breaker node.
        const shouldReplace =
          !target.isSwap || FLAGPRO_TF_SECONDS[srcBox.tf] >= prevParentTfSec;
        if (shouldReplace) {
          const prevRole = target.swapSourceRole;
          target.isSwap = true;
          target.isSwapBull = wantSwapBull;
          target.swapSourceRole = srcRole;
          target.swapParentBoxId = srcBox.id;
          target._swapParentRef = srcBox;
          target.swapBreakTimeMs = recBreakTimeMs;
          const oldSTag = prevRole ? `S-${prevRole}` : '';
          const newSTag = `S-${srcRole}`;
          if (oldSTag && oldSTag !== newSTag) {
            target.rsTags = target.rsTags.filter((t) => t !== oldSTag);
          }
          if (!hasTag(target.rsTags, newSTag)) {
            target.rsTags.push(newSTag);
          }
        }
      }
    }
  }

  // Pass 2.5: promote a minor Swap to the nearest enclosing major box,
  // strictly enforcing causal formation after `parentA` and forbidding promotion
  // onto any outer box that encloses `parentA` (inner nodes inside an outer node are never a Swap chain).
  const maxPromotionPasses = Math.min(6, boxes.length);
  for (let pass = 0; pass < maxPromotionPasses; pass++) {
    let changed = false;
    for (let i = 0; i < boxes.length; i++) {
      const m = boxes[i];
      if (!m.isSwap || !m._swapParentRef) continue;
      const parentA = m._swapParentRef;
      const parentATfSec = FLAGPRO_TF_SECONDS[parentA.tf];
      const parentAStart = parentA.shapeStartMs ?? parentA.t1Ms;
      const parentALeft = Math.min(
        parentA.topPivotTimeMs || parentAStart,
        parentA.bottomPivotTimeMs || parentAStart
      );
      const sameDirIndices = m.isBullish ? bullCandIndices : bearCandIndices;
      let bestMajor: FlagBoxItem | undefined;
      let bestMajorIdx = -1;
      let bestMajorTfSec = Number.POSITIVE_INFINITY;
      let bestFormationDist = Number.POSITIVE_INFINITY;

      const mStart = m.shapeStartMs ?? m.t1Ms;
      const mLeft = Math.min(m.topPivotTimeMs || mStart, m.bottomPivotTimeMs || mStart);
      const mRight = Math.max(
        m.topPivotTimeMs || 0,
        m.bottomPivotTimeMs || 0,
        m.formationTimeMs || 0,
        m.confirmationTimeMs || 0
      );

      for (let j = 0; j < sameDirIndices.length; j++) {
        const k = sameDirIndices[j];
        const major = boxes[k];
        if (major === m || major === parentA) continue;
        const majorTfSec = FLAGPRO_TF_SECONDS[major.tf];
        if (majorTfSec <= FLAGPRO_TF_SECONDS[m.tf]) continue;
        if (Math.abs(SWAP_TF_STEP_IDX[major.tf] - SWAP_TF_STEP_IDX[parentA.tf]) > 2) continue;
        if (
          major.confirmationTimeMs <= 0 ||
          (globalLiveTimeMs !== 0 && major.confirmationTimeMs > globalLiveTimeMs)
        ) {
          continue;
        }
        if (major.bottom > m.bottom || major.top < m.top) continue;

        const majorStart = major.shapeStartMs ?? major.t1Ms;
        const majorLeft = Math.min(
          major.topPivotTimeMs || majorStart,
          major.bottomPivotTimeMs || majorStart
        );
        const majorRight = Math.max(
          major.topPivotTimeMs || 0,
          major.bottomPivotTimeMs || 0,
          major.formationTimeMs || 0,
          major.confirmationTimeMs || 0
        );
        if ((majorLeft > mRight && majorStart > mRight) || majorRight < mLeft) continue;

        // Causal & non-nesting guard relative to `parentA`:
        // `major`'s own pivot swing (`majorLeft`) must start after `parentA` formed (for HTF `major`)
        // or strictly after `parentA` started (for same/lower TF), preventing an outer HTF container
        // from stealing the Swap of an inner node without blocking sequential engulfing Swaps.
        if (major.formationTimeMs < parentA.formationTimeMs) continue;
        if (majorTfSec > parentATfSec) {
          if (majorLeft < parentA.formationTimeMs) continue;
        } else if (majorLeft <= parentALeft) {
          continue;
        }
        if (
          (major.id !== '' && major.id === parentA.swapParentBoxId) ||
          major === parentA._swapParentRef
        ) {
          continue;
        }
        // Protect an existing strictly-higher-TF Swap parent already assigned to `major`
        if (major.isSwap && major._swapParentRef) {
          const prevParentTfSec = FLAGPRO_TF_SECONDS[major._swapParentRef.tf];
          if (
            parentATfSec < prevParentTfSec ||
            (parentATfSec === prevParentTfSec &&
              (m.swapBreakTimeMs ?? 0) < (major.swapBreakTimeMs ?? 0))
          ) {
            continue;
          }
        }

        const formationDist = Math.abs(major.formationTimeMs - m.formationTimeMs);
        if (
          majorTfSec < bestMajorTfSec ||
          (majorTfSec === bestMajorTfSec &&
            (formationDist < bestFormationDist ||
              (formationDist === bestFormationDist && (bestMajorIdx < 0 || k < bestMajorIdx))))
        ) {
          bestMajor = major;
          bestMajorIdx = k;
          bestMajorTfSec = majorTfSec;
          bestFormationDist = formationDist;
        }
      }

      if (!bestMajor) continue;
      const oldRole = m.swapSourceRole;
      const oldMajorRole = bestMajor.swapSourceRole;
      if (oldMajorRole) {
        bestMajor.rsTags = bestMajor.rsTags.filter((tag) => tag !== `S-${oldMajorRole}`);
      }
      bestMajor.isSwap = true;
      bestMajor.isSwapBull = m.isSwapBull;
      bestMajor.swapSourceRole = oldRole;
      bestMajor.swapParentBoxId = parentA.id;
      bestMajor._swapParentRef = parentA;
      bestMajor.swapBreakTimeMs = m.swapBreakTimeMs;
      const mergedParentIds = m.swapParentBoxIds && m.swapParentBoxIds.length > 0
        ? m.swapParentBoxIds
        : parentA.id ? [parentA.id] : [];
      if (mergedParentIds.length > 0) {
        if (!bestMajor.swapParentBoxIds) bestMajor.swapParentBoxIds = [];
        for (let p = 0; p < mergedParentIds.length; p++) {
          const pid = mergedParentIds[p];
          if (pid && pid !== bestMajor.id && !hasTag(bestMajor.swapParentBoxIds, pid)) {
            bestMajor.swapParentBoxIds.push(pid);
          }
        }
      }
      const promotedTag = `S-${oldRole}`;
      if (oldRole && !hasTag(bestMajor.rsTags, promotedTag)) bestMajor.rsTags.push(promotedTag);

      const majorBreakPrice = bestMajor.isBullish ? bestMajor.bottom : bestMajor.top;
      const majorMitMs = bestMajor.mitigationTimeMs ?? 0;
      const majorEdgeTol = pipSize * 2;
      for (let c = 0; c < boxes.length; c++) {
        const child = boxes[c];
        if (child === m || child === bestMajor) continue;
        // Only rewire `child` from `m` to `bestMajor` if `child` actually broke `bestMajor`'s invalidated edge;
        // an inner child sitting inside `bestMajor` broke `m`, never `bestMajor`!
        const childBrokeBestMajor =
          bestMajor.isMitigated &&
          majorMitMs > 0 &&
          (bestMajor.isBullish
            ? child.bottom <= majorBreakPrice + majorEdgeTol
            : child.top >= majorBreakPrice - majorEdgeTol) &&
          Math.max(child.confirmationTimeMs || 0, child.formationTimeMs, child.t2Ms) >= majorMitMs;
        if (!childBrokeBestMajor) continue;
        if (
          child._swapParentRef === m ||
          (m.id !== '' && child.swapParentBoxId === m.id)
        ) {
          child.swapParentBoxId = bestMajor.id;
          child._swapParentRef = bestMajor;
        }
        if (m.id !== '' && child.swapParentBoxIds && hasTag(child.swapParentBoxIds, m.id)) {
          const nextIds: string[] = [];
          for (let p = 0; p < child.swapParentBoxIds.length; p++) {
            const pid = child.swapParentBoxIds[p] === m.id ? bestMajor.id : child.swapParentBoxIds[p];
            if (pid && pid !== child.id && !hasTag(nextIds, pid)) nextIds.push(pid);
          }
          child.swapParentBoxIds = nextIds;
        }
      }

      const oldTag = oldRole ? `S-${oldRole}` : '';
      if (oldTag) m.rsTags = m.rsTags.filter((tag) => tag !== oldTag);
      m.isSwap = false;
      m.isSwapBull = false;
      m.swapSourceRole = '';
      m.swapParentBoxId = undefined;
      m.swapParentBoxIds = undefined;
      m._swapParentRef = undefined;
      m.swapBreakTimeMs = 0;
      changed = true;
    }
    if (!changed) break;
  }
}
