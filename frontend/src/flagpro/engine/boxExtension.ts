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
const SWAP_BLK_SHIFT = 4;
const SWAP_BLK_SIZE = 1 << SWAP_BLK_SHIFT; // 16

interface SwapCandidate {
  ob: number;
  t1Ms: number;
  maxEndMs: number;
  lo: number;
  hi: number;
}

interface SwapCandidatePool {
  cands: SwapCandidate[];
  blkMinT1: Float64Array;
  blkMaxT1: Float64Array;
  blkMaxEnd: Float64Array;
  blkMinLo: Float64Array;
  blkMaxHi: Float64Array;
}

function buildSwapPool(
  boxes: FlagBoxItem[],
  wantBull: boolean,
  pipSize: number
): SwapCandidatePool {
  const cands: SwapCandidate[] = [];
  for (let ob = 0; ob < boxes.length; ob++) {
    const cand = boxes[ob];
    if (cand.isBullish !== wantBull) continue;
    const candTfMs = FLAGPRO_TF_SECONDS[cand.tf] * 1000;
    const tol = Math.max(pipSize * 2.0, (cand.top - cand.bottom) * 0.5);
    cands.push({
      ob,
      t1Ms: cand.t1Ms,
      maxEndMs: cand.t2Ms + candTfMs * 5,
      lo: cand.bottom - tol,
      hi: cand.top + tol,
    });
  }
  const nb = (cands.length + SWAP_BLK_SIZE - 1) >>> SWAP_BLK_SHIFT;
  const blkMinT1 = new Float64Array(nb);
  const blkMaxT1 = new Float64Array(nb);
  const blkMaxEnd = new Float64Array(nb);
  const blkMinLo = new Float64Array(nb);
  const blkMaxHi = new Float64Array(nb);

  for (let b = 0; b < nb; b++) {
    const s = b << SWAP_BLK_SHIFT;
    const e = Math.min(cands.length, s + SWAP_BLK_SIZE);
    let minT1 = Number.POSITIVE_INFINITY;
    let maxT1 = Number.NEGATIVE_INFINITY;
    let maxEnd = Number.NEGATIVE_INFINITY;
    let minLo = Number.POSITIVE_INFINITY;
    let maxHi = Number.NEGATIVE_INFINITY;
    for (let k = s; k < e; k++) {
      const c = cands[k];
      if (c.t1Ms < minT1) minT1 = c.t1Ms;
      if (c.t1Ms > maxT1) maxT1 = c.t1Ms;
      if (c.maxEndMs > maxEnd) maxEnd = c.maxEndMs;
      if (c.lo < minLo) minLo = c.lo;
      if (c.hi > maxHi) maxHi = c.hi;
    }
    blkMinT1[b] = minT1;
    blkMaxT1[b] = maxT1;
    blkMaxEnd[b] = maxEnd;
    blkMinLo[b] = minLo;
    blkMaxHi[b] = maxHi;
  }

  return { cands, blkMinT1, blkMaxT1, blkMaxEnd, blkMinLo, blkMaxHi };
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
  interface BrokenBoxRecord {
    idx: number;
    breakTimeMs: number;
    breakPrice: number;
    isBull: boolean;
    startSearchTimeMs: number;
  }
  const brokenRecords: BrokenBoxRecord[] = [];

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
    const mitCacheKey = hasMitCache
      ? (box._numKey ?? (box._numKey = packTfMinutePairKey(box.tf, box.topPivotTimeMs, box.bottomPivotTimeMs)))
      : 0;
    if (hasMitCache) {
      const hit = mitigationCache!.get(mitCacheKey);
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
            brokenRecords.push({
              idx: b,
              breakTimeMs: cachedBreakTs,
              breakPrice,
              isBull,
              startSearchTimeMs,
            });
          }
          continue;
        }
      }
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
        mitigationCache!.set(mitCacheKey, {
          mode: 'chart',
          formationTimeMs: box.formationTimeMs,
          confirmTs,
          isBull,
          breakPrice,
          breakTimeMs,
          validUntilChartStartTs: Number.POSITIVE_INFINITY,
        });
      } else if (
        brokeOnMtf &&
        mtfTail &&
        mtfTailStartTs <= box.formationTimeMs &&
        mtfTailStartTs <= confirmTs &&
        breakTimeMs < chartStartTs &&
        lastHitIdx < lastHitSeriesLen - 1
      ) {
        mitigationCache!.set(mitCacheKey, {
          mode: 'mtf',
          formationTimeMs: box.formationTimeMs,
          confirmTs,
          isBull,
          breakPrice,
          breakTimeMs,
          validUntilChartStartTs: Number.POSITIVE_INFINITY,
        });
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
          mitigationCache!.set(mitCacheKey, {
            mode: 'handoff',
            formationTimeMs: box.formationTimeMs,
            confirmTs,
            isBull,
            breakPrice,
            breakTimeMs,
            validUntilChartStartTs: safeChartCeiling,
          });
        }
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
      brokenRecords.push({
        idx: b,
        breakTimeMs,
        breakPrice,
        isBull,
        startSearchTimeMs,
      });
    }
  }

  // Pass 2: Universal Swap Tagging (`S-Flag`, `S-LS`, `S-RS`, `S-Origin`, `S-Swap`)
  // Process breaks chronologically so multi-generation swaps (`Gen-1 -> Gen-2 -> Gen-3`) link cleanly!
  if (skipSwaps || !settings.enableSwap || brokenRecords.length === 0) return;

  brokenRecords.sort((a, b) => a.breakTimeMs - b.breakTimeMs || a.idx - b.idx);

  const bullSwapPool = buildSwapPool(boxes, true, pipSize);
  const bearSwapPool = buildSwapPool(boxes, false, pipSize);

  for (let i = 0; i < brokenRecords.length; i++) {
    const rec = brokenRecords[i];
    const b = rec.idx;
    const srcBox = boxes[b];

    let srcRole = 'Flag';
    if (srcBox.rsTags.includes('Origin') || srcBox.rsTags.includes('OInner')) {
      srcRole = 'Origin';
    } else if (settings.enableDP && srcBox.dpLinks && srcBox.dpLinks.length > 0) {
      srcRole = 'DP';
    } else if (srcBox.rsTags.includes('RS')) {
      srcRole = 'RS';
    } else if (srcBox.rsTags.includes('LS')) {
      srcRole = 'LS';
    } else if (srcBox.isSwap) {
      srcRole = 'Swap';
    } else if (srcBox.mouthLinks && srcBox.mouthLinks.length > 0) {
      srcRole = 'Mouth';
    }

    const wantSwapBull = !rec.isBull;
    const pool = wantSwapBull ? bullSwapPool : bearSwapPool;
    const { cands, blkMinT1, blkMaxT1, blkMaxEnd, blkMinLo, blkMaxHi } = pool;
    const nb = blkMinT1.length;
    const recBreakTimeMs = rec.breakTimeMs;
    const recStartMs = rec.startSearchTimeMs;
    const recBreakPrice = rec.breakPrice;

    let matchedIdx = -1;
    for (let blk = 0; blk < nb && matchedIdx < 0; blk++) {
      if (
        recBreakTimeMs < blkMinT1[blk] ||
        recStartMs > blkMaxT1[blk] ||
        recBreakTimeMs > blkMaxEnd[blk] ||
        recBreakPrice < blkMinLo[blk] ||
        recBreakPrice > blkMaxHi[blk]
      ) {
        continue;
      }
      const s = blk << SWAP_BLK_SHIFT;
      const e = Math.min(cands.length, s + SWAP_BLK_SIZE);
      for (let k = s; k < e; k++) {
        const c = cands[k];
        if (
          c.ob !== b &&
          c.t1Ms >= recStartMs &&
          recBreakTimeMs >= c.t1Ms &&
          recBreakTimeMs <= c.maxEndMs &&
          recBreakPrice >= c.lo &&
          recBreakPrice <= c.hi
        ) {
          matchedIdx = c.ob;
          break;
        }
      }
    }

    if (matchedIdx >= 0) {
      const target = boxes[matchedIdx];
      if (!target.isSwap) {
        target.isSwap = true;
        target.isSwapBull = !rec.isBull;
        target.swapSourceRole = srcRole;
        target.swapParentBoxId = srcBox.id;
        target._swapParentRef = srcBox;
        target.swapBreakTimeMs = rec.breakTimeMs;
      }
      const sTag = `S-${srcRole}`;
      if (!target.rsTags.includes(sTag)) {
        target.rsTags.push(sTag);
      }
    }
  }
}
