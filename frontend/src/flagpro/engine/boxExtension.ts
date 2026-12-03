import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  MtfCandleMap,
  MtfHistoricalSegmentsMap,
} from '../types';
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
  boxBottom: number
): number {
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
  boxBottom: number
): { brokeUp: boolean; brokeDown: boolean; confirmIdx: number } {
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
  } = params;
  if (boxes.length === 0) return;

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
  const breakRecords: Array<{
    isBroken: boolean;
    breakTimeMs: number;
    breakPrice: number;
    isBull: boolean;
    startSearchTimeMs: number;
  }> = [];

  for (let b = 0; b < boxes.length; b++) {
    const box = boxes[b];
    const tfSec = FLAGPRO_TF_SECONDS[box.tf];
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

      // If `confirmTs` came from a coarser HTF bar (e.g. `1h` open `10:00`) and we are now scanning
      // a finer series (`15m`/`5m`/`1m`) covering `[confirmTs, confirmTs + tfSec * 1000)`, advance
      // `cursorTs` to the exact sub-bar that first confirmed the box so earlier pre-breakout sub-bars
      // inside that same HTF candle are not treated as post-confirmation breaks.
      if (!resolvedFineConfirm && series.length >= 2) {
        const approxSeriesStepMs = Math.max(1, series[1].timestamp - series[0].timestamp);
        const boxTfMs = tfSec * 1000;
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

      let startIdx = findBarIndexMs(series, cursorTs);
      if (startIdx < 0) startIdx = 0;

      for (let k = startIdx; k < series.length; k++) {
        const bar = series[k];
        if (bar.timestamp <= cursorTs) continue;
        if (bar.timestamp >= stopBeforeTs) break;

        if (isBull) {
          if (bar.low < breakPrice) {
            isBroken = true;
            breakTimeMs = bar.timestamp;
            brokenStrictlyBeforeLive =
              globalLiveTimeMs > 0
                ? bar.timestamp < globalLiveTimeMs
                : k < series.length - 1;
            return true;
          }
        } else {
          if (bar.high > breakPrice) {
            isBroken = true;
            breakTimeMs = bar.timestamp;
            brokenStrictlyBeforeLive =
              globalLiveTimeMs > 0
                ? bar.timestamp < globalLiveTimeMs
                : k < series.length - 1;
            return true;
          }
        }
        cursorTs = bar.timestamp;
      }
      return false;
    };

    const mtfTail = mtfCandles[box.tf];
    const mtfTailStartTs =
      mtfTail && mtfTail.length > 0
        ? mtfTail[0].timestamp
        : Number.POSITIVE_INFINITY;

    // 1. If box originated in a deep historical segment window (`historicalSegments`), scan it first
    if (box.segmentIdx !== undefined) {
      const originSeg = historicalSegments?.[box.tf]?.[box.segmentIdx];
      scanSegment(originSeg, mtfTailStartTs);
    }

    // 2. If there is a gap before `mtfTail` starts, scan continuous OHLC bridge candles (`5m`/`15m`/`1h`)
    if (!isBroken && cursorTs + tfSec * 2000 < mtfTailStartTs) {
      for (const bridge of bridgeCandidates) {
        if (bridge[0].timestamp <= cursorTs) {
          scanSegment(bridge, mtfTailStartTs);
          break;
        }
      }
    }

    // 3. Scan `mtfCandles[box.tf]` (stopping at `chartCandles[0]` if `chartCandles` has finer/equal resolution)
    const canHandOffToChart =
      chartCandles.length > 0 && chartSec <= tfSec;
    const chartStartTs =
      canHandOffToChart && chartCandles.length > 0
        ? chartCandles[0].timestamp
        : Number.POSITIVE_INFINITY;

    if (!isBroken && mtfTail && mtfTail.length > 0) {
      scanSegment(mtfTail, chartStartTs);
    }

    // 4. Scan `chartCandles` up to the latest live bar
    if (!isBroken && chartCandles.length > 0) {
      scanSegment(chartCandles);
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

    breakRecords.push({
      isBroken: isBroken && brokenStrictlyBeforeLive,
      breakTimeMs: isBroken ? breakTimeMs : fallbackLiveTs,
      breakPrice,
      isBull,
      startSearchTimeMs,
    });
  }

  // Pass 2: Universal Swap Tagging (`S-Flag`, `S-LS`, `S-RS`, `S-Origin`, `S-Swap`)
  // Process breaks chronologically so multi-generation swaps (`Gen-1 -> Gen-2 -> Gen-3`) link cleanly!
  if (skipSwaps || !settings.enableSwap) return;

  const sortedBreakIndices = breakRecords
    .map((rec, idx) => ({ rec, idx }))
    .filter((item) => item.rec.isBroken)
    .sort((a, b) => a.rec.breakTimeMs - b.rec.breakTimeMs);

  for (const { rec, idx: b } of sortedBreakIndices) {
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
    let matchedIdx = -1;
    for (let ob = 0; ob < boxes.length; ob++) {
      if (ob === b) continue;
      const cand = boxes[ob];
      if (cand.isBullish !== wantSwapBull) continue;
      const candTfMs = FLAGPRO_TF_SECONDS[cand.tf] * 1000;
      if (
        cand.t1Ms >= rec.startSearchTimeMs &&
        rec.breakTimeMs >= cand.t1Ms &&
        rec.breakTimeMs <= cand.t2Ms + candTfMs * 5
      ) {
        const tol = Math.max(pipSize * 2.0, (cand.top - cand.bottom) * 0.5);
        if (
          rec.breakPrice >= cand.bottom - tol &&
          rec.breakPrice <= cand.top + tol
        ) {
          matchedIdx = ob;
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
        target.swapBreakTimeMs = rec.breakTimeMs;
      }
      const sTag = `S-${srcRole}`;
      if (!target.rsTags.includes(sTag)) {
        target.rsTags.push(sTag);
      }
    }
  }
}
