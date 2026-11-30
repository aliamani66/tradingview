import { Candle } from '../../types/chart';
import {
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  MtfCandleMap,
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
 * Resolves the effective structural polarity of a box based on its highest-priority role.
 */
export function getEffectiveBoxBullish(box: FlagBoxItem): boolean {
  if (box.isPreIP) return box.isLSBull;
  if (box.isSwap) return box.isSwapBull;
  if (box.isOInner) return box.isOInnerBull;
  if (box.isBOFlag) return box.isRSBull;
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
  settings: FlagProSettings;
  pipSize: number;
}): void {
  const { boxes, chartCandles, mtfCandles, settings, pipSize } = params;
  if (boxes.length === 0) return;

  const chooseRefCandles = (box: FlagBoxItem): Candle[] => {
    if (
      chartCandles.length > 0 &&
      box.t1Ms >= chartCandles[0].timestamp - FLAGPRO_TF_SECONDS[box.tf] * 1000
    ) {
      return chartCandles;
    }
    return mtfCandles[box.tf] && mtfCandles[box.tf]!.length > 0
      ? mtfCandles[box.tf]!
      : chartCandles;
  };

  // Pass 1: Extend every box forward to mitigation break or live bar
  const breakRecords: Array<{
    isBroken: boolean;
    breakTimeMs: number;
    breakPrice: number;
    isBull: boolean;
    startSearchTimeMs: number;
  }> = [];

  for (let b = 0; b < boxes.length; b++) {
    const box = boxes[b];
    const refCandles = chooseRefCandles(box);
    if (refCandles.length === 0) {
      breakRecords.push({
        isBroken: false,
        breakTimeMs: box.t2Ms,
        breakPrice: box.bottom,
        isBull: box.isBullish,
        startSearchTimeMs: box.t2Ms,
      });
      continue;
    }

    const isBull = getEffectiveBoxBullish(box);
    const startSearchTimeMs = box.t2Ms;
    let startIdx = findBarIndexMs(refCandles, box.t2Ms);
    if (startIdx < 0) startIdx = findBarIndexMs(refCandles, box.formationTimeMs);
    if (startIdx < 0) startIdx = 0;

    const breakPrice = isBull ? box.bottom : box.top;
    let isBroken = false;
    let breakIdx = refCandles.length - 1;

    for (let k = startIdx + 1; k < refCandles.length; k++) {
      if (isBull) {
        if (refCandles[k].low < breakPrice) {
          isBroken = true;
          breakIdx = k;
          break;
        }
      } else {
        if (refCandles[k].high > breakPrice) {
          isBroken = true;
          breakIdx = k;
          break;
        }
      }
    }

    const liveTimeMs = refCandles[refCandles.length - 1].timestamp;
    let endTimeMs = isBroken ? refCandles[breakIdx].timestamp : liveTimeMs;
    if (endTimeMs <= box.t1Ms) endTimeMs = liveTimeMs;

    box.isMitigated = isBroken;

    if (settings.extensionMode === 'confirm_only') {
      box.t2Ms = Math.max(box.t1Ms + 1000, box.confirmationTimeMs);
    } else {
      // Both 'until_mitigated' and 'live_infinite' extend to breakTimeMs (or liveTimeMs if unbroken)
      box.t2Ms = endTimeMs;
    }

    breakRecords.push({
      isBroken: isBroken && breakIdx < refCandles.length - 1,
      breakTimeMs: isBroken ? refCandles[breakIdx].timestamp : liveTimeMs,
      breakPrice,
      isBull,
      startSearchTimeMs,
    });
  }

  // Pass 2: Universal Swap Tagging (`S-Flag`, `S-LS`, `S-RS`, `S-Origin`, `S-Swap`)
  // Process breaks chronologically so multi-generation swaps (`Gen-1 -> Gen-2 -> Gen-3`) link cleanly!
  if (!settings.enableSwap) return;

  const sortedBreakIndices = breakRecords
    .map((rec, idx) => ({ rec, idx }))
    .filter((item) => item.rec.isBroken)
    .sort((a, b) => a.rec.breakTimeMs - b.rec.breakTimeMs);

  for (const { rec, idx: b } of sortedBreakIndices) {
    const srcBox = boxes[b];

    let srcRole = 'Flag';
    if (srcBox.rsTags.includes('Origin') || srcBox.rsTags.includes('OInner')) {
      srcRole = 'Origin';
    } else if (srcBox.rsTags.includes('RS')) {
      srcRole = 'RS';
    } else if (srcBox.rsTags.includes('LS')) {
      srcRole = 'LS';
    } else if (srcBox.isSwap) {
      srcRole = 'Swap';
    }

    let matchedIdx = -1;
    for (let ob = 0; ob < boxes.length; ob++) {
      if (ob === b) continue;
      const cand = boxes[ob];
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
      target.isSwap = true;
      target.isSwapBull = !rec.isBull;
      target.swapSourceRole = srcRole;
      target.swapParentBoxId = srcBox.id;
      target.swapBreakTimeMs = rec.breakTimeMs;
      const sTag = `S-${srcRole}`;
      if (!target.rsTags.includes(sTag)) {
        target.rsTags.push(sTag);
      }
    }
  }
}
