import { Candle } from '../../types/chart';
import { findBarIndexMs } from './pivotTimeMapper';

const BLOCK_SHIFT = 5;
const BLOCK_SIZE = 1 << BLOCK_SHIFT; // 32 bars per block
const BLOCK_MASK = BLOCK_SIZE - 1;
const HEAD_TS_CAP = 9;

function isSlidingCapEnabled(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.FLAGPRO_SLIDING_CAP === '1';
}

export type CandleRangeIndexCache = Map<Candle[], CandleRangeIndex>;

/**
 * 32-bar min/max block index over an ascending `Candle[]` array.
 * Every query yields 100% identical indices to linear bar-by-bar scanning while
 * skipping flat inside ranges in O(N / 32).
 */
export class CandleRangeIndex {
  candles: Candle[];
  len: number;
  firstTs: number;
  secondLastTs: number;
  lastTs: number;
  blockMaxHigh: Float64Array;
  blockMinLow: Float64Array;

  private baseOffset = 0;
  private activeBlockCount = 0;
  private headTs = new Float64Array(HEAD_TS_CAP);
  private headLen = 0;
  private suffix?: Float64Array;
  private suffixStart = Infinity;

  constructor(candles: Candle[], private readonly indexBreaks = false) {
    this.candles = candles;
    const n = candles.length;
    this.len = n;
    this.firstTs = n > 0 ? candles[0].timestamp : -1;
    this.secondLastTs = n >= 2 ? candles[n - 2].timestamp : -1;
    this.lastTs = n > 0 ? candles[n - 1].timestamp : -1;
    this.syncHeadTs(candles);
    const nb = (n + BLOCK_MASK) >>> BLOCK_SHIFT;
    this.activeBlockCount = nb;
    const maxArr = new Float64Array(nb);
    const minArr = new Float64Array(nb);

    for (let b = 0; b < nb; b++) {
      const start = b << BLOCK_SHIFT;
      const end = Math.min(n, start + BLOCK_SIZE);
      let maxH = Number.NEGATIVE_INFINITY;
      let minL = Number.POSITIVE_INFINITY;
      for (let i = start; i < end; i++) {
        const c = candles[i];
        if (c.high > maxH) maxH = c.high;
        if (c.low < minL) minL = c.low;
      }
      maxArr[b] = maxH;
      minArr[b] = minL;
    }

    this.blockMaxHigh = maxArr;
    this.blockMinLow = minArr;
  }

  private syncHeadTs(candles: Candle[]): void {
    const h = Math.min(HEAD_TS_CAP, candles.length);
    this.headLen = h;
    for (let i = 0; i < h; i++) this.headTs[i] = candles[i].timestamp;
  }

  findShiftOffset(firstCandleTs: number): number {
    for (let s = 1; s < this.headLen; s++) {
      if (this.headTs[s] === firstCandleTs) return s;
    }
    return -1;
  }

  private recomputeBlock(b: number): boolean {
    const start = Math.max(0, (b << BLOCK_SHIFT) - this.baseOffset);
    const end = Math.min(this.len, ((b + 1) << BLOCK_SHIFT) - this.baseOffset);
    let maxH = Number.NEGATIVE_INFINITY;
    let minL = Number.POSITIVE_INFINITY;
    for (let i = start; i < end; i++) {
      const c = this.candles[i];
      if (c.high > maxH) maxH = c.high;
      if (c.low < minL) minL = c.low;
    }
    if (this.blockMaxHigh[b] !== maxH || this.blockMinLow[b] !== minL) {
      this.blockMaxHigh[b] = maxH;
      this.blockMinLow[b] = minL;
      return true;
    }
    return false;
  }

  /** Recomputes block min/max only from `fromBarIdx` to the end when a forming tail bar mutates. */
  refreshTailFrom(candles: Candle[], fromBarIdx: number): void {
    const n = candles.length;
    const nb = (n + this.baseOffset + BLOCK_MASK) >>> BLOCK_SHIFT;
    let suffixDirty = nb !== this.activeBlockCount;
    if (nb > this.blockMaxHigh.length) {
      const cap = Math.max(nb, this.blockMaxHigh.length + 4);
      const nextMax = new Float64Array(cap);
      const nextMin = new Float64Array(cap);
      const copyLen = Math.min(this.activeBlockCount, this.blockMaxHigh.length);
      nextMax.set(this.blockMaxHigh.subarray(0, copyLen));
      nextMin.set(this.blockMinLow.subarray(0, copyLen));
      this.blockMaxHigh = nextMax;
      this.blockMinLow = nextMin;
    }
    this.candles = candles;
    this.len = n;
    this.activeBlockCount = nb;
    this.firstTs = n > 0 ? candles[0].timestamp : -1;
    this.secondLastTs = n >= 2 ? candles[n - 2].timestamp : -1;
    this.lastTs = n > 0 ? candles[n - 1].timestamp : -1;
    this.syncHeadTs(candles);

    const startBlock = (Math.max(0, fromBarIdx) + this.baseOffset) >>> BLOCK_SHIFT;
    for (let b = startBlock; b < nb; b++) {
      if (this.recomputeBlock(b)) suffixDirty = true;
    }
    if (suffixDirty) this.suffixStart = Infinity;
  }

  /**
   * Updates this instance in place after `shift` oldest candles were shifted off the front
   * (`s.bars.shift()` at cap) and tail bars from `fromBarIdx` onward were appended/updated.
   * Preserves object identity so `unmitSlotsAct` (`prevUnmit.rangeIdx === chartRangeIdxGlobal`) hits.
   */
  slideAndRefresh(candles: Candle[], shift: number, fromBarIdx: number): void {
    const n = candles.length;
    const prevCount = this.activeBlockCount;
    let nextBase = this.baseOffset + shift;
    const shiftBlocks = nextBase >>> BLOCK_SHIFT;
    nextBase &= BLOCK_MASK;
    const nb = (n + nextBase + BLOCK_MASK) >>> BLOCK_SHIFT;

    if (nb > this.blockMaxHigh.length) {
      const cap = Math.max(nb, this.blockMaxHigh.length + 4);
      const nextMax = new Float64Array(cap);
      const nextMin = new Float64Array(cap);
      const copyLen = Math.min(prevCount, this.blockMaxHigh.length);
      nextMax.set(this.blockMaxHigh.subarray(0, copyLen));
      nextMin.set(this.blockMinLow.subarray(0, copyLen));
      this.blockMaxHigh = nextMax;
      this.blockMinLow = nextMin;
    }

    let suffixDirty = shiftBlocks > 0 || nb !== prevCount;
    if (shiftBlocks > 0) {
      const keep = Math.max(0, Math.min(nb, prevCount - shiftBlocks));
      if (keep > 0) {
        this.blockMaxHigh.copyWithin(0, shiftBlocks, shiftBlocks + keep);
        this.blockMinLow.copyWithin(0, shiftBlocks, shiftBlocks + keep);
      }
    }

    this.candles = candles;
    this.len = n;
    this.baseOffset = nextBase;
    this.activeBlockCount = nb;
    this.firstTs = n > 0 ? candles[0].timestamp : -1;
    this.secondLastTs = n >= 2 ? candles[n - 2].timestamp : -1;
    this.lastTs = n > 0 ? candles[n - 1].timestamp : -1;
    this.syncHeadTs(candles);

    // Block 0 lost dropped bars; only suffix[0] depends on block 0.
    if (nb > 0 && this.recomputeBlock(0) && !suffixDirty && this.suffixStart === 0) {
      this.suffixStart = 1;
    }

    const startBlock = (Math.max(0, fromBarIdx) + this.baseOffset) >>> BLOCK_SHIFT;
    for (let b = startBlock; b < nb; b++) {
      if (this.recomputeBlock(b)) suffixDirty = true;
    }
    if (suffixDirty) this.suffixStart = Infinity;
  }

  /**
   * Returns exact `[startIdx, stopIdx)` for bars with
   * `bar.timestamp > afterTs && bar.timestamp < stopBeforeTs`.
   */
  findTimeWindowIndices(
    afterTs: number,
    stopBeforeTs = Number.POSITIVE_INFINITY
  ): { startIdx: number; stopIdx: number } {
    const n = this.len;
    if (n === 0) return { startIdx: 0, stopIdx: 0 };

    let k = findBarIndexMs(this.candles, afterTs);
    if (k < 0) k = 0;
    while (k < n && this.candles[k].timestamp <= afterTs) k++;
    if (k >= n || this.candles[k].timestamp >= stopBeforeTs) {
      return { startIdx: k, stopIdx: k };
    }

    if (
      stopBeforeTs === Number.POSITIVE_INFINITY ||
      this.candles[n - 1].timestamp < stopBeforeTs
    ) {
      return { startIdx: k, stopIdx: n };
    }

    let lo = k;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.candles[mid].timestamp < stopBeforeTs) lo = mid + 1;
      else hi = mid;
    }
    return { startIdx: k, stopIdx: lo };
  }

  // Lazily combine whole blocks, including the partial first/last blocks.
  // This superset can only rule out a break. The original scan decides hits,
  // their order, and the winner when both prices break on the same candle.
  private insideSuffix(start: number, top: number, bottom: number): boolean {
    const count = this.activeBlockCount;
    if (!this.suffix || this.suffix.length < count * 2) {
      this.suffix = new Float64Array(count * 2);
    }
    const data = this.suffix;
    const first = (start + this.baseOffset) >>> BLOCK_SHIFT;
    let b = Math.min(this.suffixStart, count);
    let high = b === count ? -Infinity : data[b * 2];
    let low = b === count ? Infinity : data[b * 2 + 1];
    while (b > first) {
      b--;
      data[b * 2] = high = Math.max(high, this.blockMaxHigh[b]);
      data[b * 2 + 1] = low = Math.min(low, this.blockMinLow[b]);
    }
    this.suffixStart = b;
    return data[first * 2] <= top && data[first * 2 + 1] >= bottom;
  }

  /** First index `k` in `[startIdx, exclusiveStopIdx)` where `candles[k].high > threshold`, else `-1`. */
  findFirstAboveHigh(
    startIdx: number,
    exclusiveStopIdx: number,
    threshold: number
  ): number {
    let k = Math.max(0, startIdx);
    const stop = Math.min(this.len, exclusiveStopIdx);
    if (k >= stop) return -1;
    if (this.indexBreaks && stop - k >= 4 * BLOCK_SIZE && this.insideSuffix(k, threshold, -Infinity)) return -1;

    const bo = this.baseOffset;
    const rem = (k + bo) & BLOCK_MASK;
    const aligned = rem ? Math.min(stop, k + (BLOCK_SIZE - rem)) : k;
    for (; k < aligned; k++) {
      if (this.candles[k].high > threshold) return k;
    }

    while (k + BLOCK_SIZE <= stop) {
      if (this.blockMaxHigh[(k + bo) >>> BLOCK_SHIFT] > threshold) {
        for (let j = k, end = k + BLOCK_SIZE; j < end; j++) {
          if (this.candles[j].high > threshold) return j;
        }
      }
      k += BLOCK_SIZE;
    }

    for (; k < stop; k++) {
      if (this.candles[k].high > threshold) return k;
    }
    return -1;
  }

  /** First index `k` in `[startIdx, exclusiveStopIdx)` where `candles[k].low < threshold`, else `-1`. */
  findFirstBelowLow(
    startIdx: number,
    exclusiveStopIdx: number,
    threshold: number
  ): number {
    let k = Math.max(0, startIdx);
    const stop = Math.min(this.len, exclusiveStopIdx);
    if (k >= stop) return -1;
    if (this.indexBreaks && stop - k >= 4 * BLOCK_SIZE && this.insideSuffix(k, Infinity, threshold)) return -1;

    const bo = this.baseOffset;
    const rem = (k + bo) & BLOCK_MASK;
    const aligned = rem ? Math.min(stop, k + (BLOCK_SIZE - rem)) : k;
    for (; k < aligned; k++) {
      if (this.candles[k].low < threshold) return k;
    }

    while (k + BLOCK_SIZE <= stop) {
      if (this.blockMinLow[(k + bo) >>> BLOCK_SHIFT] < threshold) {
        for (let j = k, end = k + BLOCK_SIZE; j < end; j++) {
          if (this.candles[j].low < threshold) return j;
        }
      }
      k += BLOCK_SIZE;
    }

    for (; k < stop; k++) {
      if (this.candles[k].low < threshold) return k;
    }
    return -1;
  }

  /**
   * Matches `findBreakoutConfirmation` bit-for-bit (`high > boxTop` checked before `low < boxBottom` per bar).
   */
  findFirstOutsideRange(
    startIdx: number,
    boxTop: number,
    boxBottom: number
  ): { brokeUp: boolean; brokeDown: boolean; confirmIdx: number } {
    let k = Math.max(0, startIdx);
    const stop = this.len;
    if (k >= stop || (this.indexBreaks && stop - k >= 4 * BLOCK_SIZE && this.insideSuffix(k, boxTop, boxBottom))) {
      return { brokeUp: false, brokeDown: false, confirmIdx: -1 };
    }

    const bo = this.baseOffset;
    const rem = (k + bo) & BLOCK_MASK;
    const aligned = rem ? Math.min(stop, k + (BLOCK_SIZE - rem)) : k;
    for (; k < aligned; k++) {
      const c = this.candles[k];
      if (c.high > boxTop) return { brokeUp: true, brokeDown: false, confirmIdx: k };
      if (c.low < boxBottom) return { brokeUp: false, brokeDown: true, confirmIdx: k };
    }

    while (k + BLOCK_SIZE <= stop) {
      const b = (k + bo) >>> BLOCK_SHIFT;
      if (this.blockMaxHigh[b] > boxTop || this.blockMinLow[b] < boxBottom) {
        for (let j = k, end = k + BLOCK_SIZE; j < end; j++) {
          const c = this.candles[j];
          if (c.high > boxTop) return { brokeUp: true, brokeDown: false, confirmIdx: j };
          if (c.low < boxBottom) return { brokeUp: false, brokeDown: true, confirmIdx: j };
        }
      }
      k += BLOCK_SIZE;
    }

    for (; k < stop; k++) {
      const c = this.candles[k];
      if (c.high > boxTop) return { brokeUp: true, brokeDown: false, confirmIdx: k };
      if (c.low < boxBottom) return { brokeUp: false, brokeDown: true, confirmIdx: k };
    }
    return { brokeUp: false, brokeDown: false, confirmIdx: -1 };
  }

  /** Matches `extendBoxBackward` bit-for-bit across preceding inside candles plus 1 origin candle. */
  extendBackwardInside(idxStart: number, boxTop: number, boxBottom: number): number {
    const bo = this.baseOffset;
    let leftIdx = idxStart;
    let k = Math.min(this.len - 1, idxStart - 1);
    while (k >= 0) {
      if (k >= BLOCK_MASK && ((k + bo) & BLOCK_MASK) === BLOCK_MASK) {
        const b = (k + bo) >>> BLOCK_SHIFT;
        if (this.blockMinLow[b] >= boxBottom && this.blockMaxHigh[b] <= boxTop) {
          leftIdx = k - BLOCK_MASK;
          k -= BLOCK_SIZE;
          continue;
        }
      }
      const c = this.candles[k];
      const inside = c.low >= boxBottom && c.high <= boxTop;
      if (!inside) {
        leftIdx = k + 1;
        break;
      }
      leftIdx = k;
      k--;
    }
    if (leftIdx > 0) leftIdx -= 1;
    return leftIdx;
  }

  /** Last index in `[fromIdx, toInclusiveIdx]` achieving the minimum `low` (`<=` tie-break). */
  findMinLowLastIdx(fromIdx: number, toInclusiveIdx: number): number {
    const start = Math.max(0, fromIdx);
    const last = Math.min(this.len - 1, toInclusiveIdx);
    if (start >= last) return Math.min(this.len - 1, Math.max(0, start));

    let bestIdx = start;
    let bestLow = this.candles[start].low;
    let k = start + 1;
    const stop = last + 1;

    const bo = this.baseOffset;
    const rem = (k + bo) & BLOCK_MASK;
    const aligned = rem ? Math.min(stop, k + (BLOCK_SIZE - rem)) : k;
    for (; k < aligned; k++) {
      const v = this.candles[k].low;
      if (v <= bestLow) {
        bestLow = v;
        bestIdx = k;
      }
    }

    while (k + BLOCK_SIZE <= stop) {
      if (this.blockMinLow[(k + bo) >>> BLOCK_SHIFT] <= bestLow) {
        for (let j = k, end = k + BLOCK_SIZE; j < end; j++) {
          const v = this.candles[j].low;
          if (v <= bestLow) {
            bestLow = v;
            bestIdx = j;
          }
        }
      }
      k += BLOCK_SIZE;
    }

    for (; k < stop; k++) {
      const v = this.candles[k].low;
      if (v <= bestLow) {
        bestLow = v;
        bestIdx = k;
      }
    }
    return bestIdx;
  }

  /** Last index in `[fromIdx, toInclusiveIdx]` achieving the maximum `high` (`>=` tie-break). */
  findMaxHighLastIdx(fromIdx: number, toInclusiveIdx: number): number {
    const start = Math.max(0, fromIdx);
    const last = Math.min(this.len - 1, toInclusiveIdx);
    if (start >= last) return Math.min(this.len - 1, Math.max(0, start));

    let bestIdx = start;
    let bestHigh = this.candles[start].high;
    let k = start + 1;
    const stop = last + 1;

    const bo = this.baseOffset;
    const rem = (k + bo) & BLOCK_MASK;
    const aligned = rem ? Math.min(stop, k + (BLOCK_SIZE - rem)) : k;
    for (; k < aligned; k++) {
      const v = this.candles[k].high;
      if (v >= bestHigh) {
        bestHigh = v;
        bestIdx = k;
      }
    }

    while (k + BLOCK_SIZE <= stop) {
      if (this.blockMaxHigh[(k + bo) >>> BLOCK_SHIFT] >= bestHigh) {
        for (let j = k, end = k + BLOCK_SIZE; j < end; j++) {
          const v = this.candles[j].high;
          if (v >= bestHigh) {
            bestHigh = v;
            bestIdx = j;
          }
        }
      }
      k += BLOCK_SIZE;
    }

    for (; k < stop; k++) {
      const v = this.candles[k].high;
      if (v >= bestHigh) {
        bestHigh = v;
        bestIdx = k;
      }
    }
    return bestIdx;
  }

  /** Exact `(minLow, maxHigh)` across `[startIdx, exclusiveStopIdx)` in O(N / 32) block reads. */
  getMinLowMaxHigh(
    startIdx: number,
    exclusiveStopIdx: number
  ): { minLow: number; maxHigh: number } {
    let k = Math.max(0, startIdx);
    const stop = Math.min(this.len, exclusiveStopIdx);
    let minLow = Number.POSITIVE_INFINITY;
    let maxHigh = Number.NEGATIVE_INFINITY;
    if (k >= stop) return { minLow, maxHigh };

    const bo = this.baseOffset;
    const rem = (k + bo) & BLOCK_MASK;
    const aligned = rem ? Math.min(stop, k + (BLOCK_SIZE - rem)) : k;
    for (; k < aligned; k++) {
      const c = this.candles[k];
      if (c.low < minLow) minLow = c.low;
      if (c.high > maxHigh) maxHigh = c.high;
    }

    while (k + BLOCK_SIZE <= stop) {
      const b = (k + bo) >>> BLOCK_SHIFT;
      const bLow = this.blockMinLow[b];
      const bHigh = this.blockMaxHigh[b];
      if (bLow < minLow) minLow = bLow;
      if (bHigh > maxHigh) maxHigh = bHigh;
      k += BLOCK_SIZE;
    }

    for (; k < stop; k++) {
      const c = this.candles[k];
      if (c.low < minLow) minLow = c.low;
      if (c.high > maxHigh) maxHigh = c.high;
    }
    return { minLow, maxHigh };
  }
}

export function getOrRefreshPersistentRangeIndex(
  key: string,
  candles: Candle[],
  persistent: Map<string, CandleRangeIndex>,
  stepCache?: CandleRangeIndexCache,
  indexBreaks = false,
  slidingCap?: boolean,
): CandleRangeIndex {
  const n = candles.length;
  const prev = persistent.get(key);
  if (prev && n > 0) {
    if (prev.firstTs === candles[0].timestamp) {
      if (
        prev.len === n &&
        prev.lastTs === candles[n - 1].timestamp &&
        (n < 2 || prev.secondLastTs === candles[n - 2].timestamp)
      ) {
        prev.refreshTailFrom(candles, n - 1);
        stepCache?.set(candles, prev);
        return prev;
      }
      if (prev.len === n - 1 && prev.lastTs === candles[n - 2].timestamp) {
        prev.refreshTailFrom(candles, Math.max(0, n - 2));
        stepCache?.set(candles, prev);
        return prev;
      }
    } else if (slidingCap ?? isSlidingCapEnabled()) {
      const shift = prev.findShiftOffset(candles[0].timestamp);
      if (shift > 0) {
        const oldLastPos = prev.len - 1 - shift;
        if (
          oldLastPos >= 0 &&
          oldLastPos < n &&
          candles[oldLastPos].timestamp === prev.lastTs &&
          (oldLastPos < 1 || candles[oldLastPos - 1].timestamp === prev.secondLastTs)
        ) {
          prev.slideAndRefresh(candles, shift, Math.max(0, oldLastPos));
          stepCache?.set(candles, prev);
          return prev;
        }
      }
    }
  }
  const built = new CandleRangeIndex(candles, indexBreaks);
  persistent.set(key, built);
  stepCache?.set(candles, built);
  return built;
}

export function getOrBuildRangeIndex(
  candles: Candle[],
  cache?: CandleRangeIndexCache
): CandleRangeIndex {
  if (cache) {
    const hit = cache.get(candles);
    if (hit && hit.len === candles.length) return hit;
  }
  const built = new CandleRangeIndex(candles);
  cache?.set(candles, built);
  return built;
}
