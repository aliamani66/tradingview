import { Candle } from '../../types/chart';
import { findBarIndexMs } from './pivotTimeMapper';

const BLOCK_SHIFT = 5;
const BLOCK_SIZE = 1 << BLOCK_SHIFT; // 32 bars per block
const BLOCK_MASK = BLOCK_SIZE - 1;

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

  constructor(candles: Candle[]) {
    this.candles = candles;
    const n = candles.length;
    this.len = n;
    this.firstTs = n > 0 ? candles[0].timestamp : -1;
    this.secondLastTs = n >= 2 ? candles[n - 2].timestamp : -1;
    this.lastTs = n > 0 ? candles[n - 1].timestamp : -1;
    const nb = (n + BLOCK_MASK) >>> BLOCK_SHIFT;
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

  /** Recomputes block min/max only from `fromBarIdx` to the end when a forming tail bar mutates. */
  refreshTailFrom(candles: Candle[], fromBarIdx: number): void {
    const n = candles.length;
    const nb = (n + BLOCK_MASK) >>> BLOCK_SHIFT;
    if (nb !== this.blockMaxHigh.length) {
      const nextMax = new Float64Array(nb);
      const nextMin = new Float64Array(nb);
      const copyLen = Math.min(nb, this.blockMaxHigh.length);
      nextMax.set(this.blockMaxHigh.subarray(0, copyLen));
      nextMin.set(this.blockMinLow.subarray(0, copyLen));
      this.blockMaxHigh = nextMax;
      this.blockMinLow = nextMin;
    }
    this.candles = candles;
    this.len = n;
    this.firstTs = n > 0 ? candles[0].timestamp : -1;
    this.secondLastTs = n >= 2 ? candles[n - 2].timestamp : -1;
    this.lastTs = n > 0 ? candles[n - 1].timestamp : -1;

    const startBlock = Math.max(0, fromBarIdx) >>> BLOCK_SHIFT;
    for (let b = startBlock; b < nb; b++) {
      const start = b << BLOCK_SHIFT;
      const end = Math.min(n, start + BLOCK_SIZE);
      let maxH = Number.NEGATIVE_INFINITY;
      let minL = Number.POSITIVE_INFINITY;
      for (let i = start; i < end; i++) {
        const c = candles[i];
        if (c.high > maxH) maxH = c.high;
        if (c.low < minL) minL = c.low;
      }
      this.blockMaxHigh[b] = maxH;
      this.blockMinLow[b] = minL;
    }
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

  /** First index `k` in `[startIdx, exclusiveStopIdx)` where `candles[k].high > threshold`, else `-1`. */
  findFirstAboveHigh(
    startIdx: number,
    exclusiveStopIdx: number,
    threshold: number
  ): number {
    let k = Math.max(0, startIdx);
    const stop = Math.min(this.len, exclusiveStopIdx);
    if (k >= stop) return -1;

    const aligned = k & BLOCK_MASK ? Math.min(stop, (k | BLOCK_MASK) + 1) : k;
    for (; k < aligned; k++) {
      if (this.candles[k].high > threshold) return k;
    }

    while (k + BLOCK_SIZE <= stop) {
      if (this.blockMaxHigh[k >>> BLOCK_SHIFT] > threshold) {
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

    const aligned = k & BLOCK_MASK ? Math.min(stop, (k | BLOCK_MASK) + 1) : k;
    for (; k < aligned; k++) {
      if (this.candles[k].low < threshold) return k;
    }

    while (k + BLOCK_SIZE <= stop) {
      if (this.blockMinLow[k >>> BLOCK_SHIFT] < threshold) {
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
    if (k >= stop) return { brokeUp: false, brokeDown: false, confirmIdx: -1 };

    const aligned = k & BLOCK_MASK ? Math.min(stop, (k | BLOCK_MASK) + 1) : k;
    for (; k < aligned; k++) {
      const c = this.candles[k];
      if (c.high > boxTop) return { brokeUp: true, brokeDown: false, confirmIdx: k };
      if (c.low < boxBottom) return { brokeUp: false, brokeDown: true, confirmIdx: k };
    }

    while (k + BLOCK_SIZE <= stop) {
      const b = k >>> BLOCK_SHIFT;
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
    let leftIdx = idxStart;
    let k = Math.min(this.len - 1, idxStart - 1);
    while (k >= 0) {
      if ((k & BLOCK_MASK) === BLOCK_MASK) {
        const b = k >>> BLOCK_SHIFT;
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

    const aligned = k & BLOCK_MASK ? Math.min(stop, (k | BLOCK_MASK) + 1) : k;
    for (; k < aligned; k++) {
      const v = this.candles[k].low;
      if (v <= bestLow) {
        bestLow = v;
        bestIdx = k;
      }
    }

    while (k + BLOCK_SIZE <= stop) {
      if (this.blockMinLow[k >>> BLOCK_SHIFT] <= bestLow) {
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

    const aligned = k & BLOCK_MASK ? Math.min(stop, (k | BLOCK_MASK) + 1) : k;
    for (; k < aligned; k++) {
      const v = this.candles[k].high;
      if (v >= bestHigh) {
        bestHigh = v;
        bestIdx = k;
      }
    }

    while (k + BLOCK_SIZE <= stop) {
      if (this.blockMaxHigh[k >>> BLOCK_SHIFT] >= bestHigh) {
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
}

export function getOrRefreshPersistentRangeIndex(
  key: string,
  candles: Candle[],
  persistent: Map<string, CandleRangeIndex>,
  stepCache?: CandleRangeIndexCache
): CandleRangeIndex {
  const n = candles.length;
  const prev = persistent.get(key);
  if (prev && n > 0 && prev.firstTs === candles[0].timestamp) {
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
  }
  const built = new CandleRangeIndex(candles);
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
