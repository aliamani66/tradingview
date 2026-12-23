import { Candle, getTimeframeSeconds } from '../../types/chart';

/**
 * Binary search in ascending `candles` array returning greatest index `i`
 * such that `candles[i].timestamp <= targetTsMs` (clamped to `[0, length - 1]`).
 * Matches `FindBarIndex` in `Flag_Pivots.mqh`.
 */
export function findBarIndexMs(candles: Candle[], targetTsMs: number): number {
  const n = candles.length;
  if (n <= 0) return -1;
  if (targetTsMs <= candles[0].timestamp) return 0;
  if (targetTsMs >= candles[n - 1].timestamp) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (candles[mid].timestamp <= targetTsMs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

/**
 * Maps a pivot discovered on `srcTf` (e.g. '4h') onto the exact candle on `targetCandles`
 * (e.g. '15m' or '5m') within `[srcBarTimeMs, srcBarTimeMs + srcTfMs)` that produced
 * the peak (`high`) or valley (`low`).
 * Matches `GetExactPivotChartTime` in `Flag_Pivots.mqh`.
 */
export function resolveExactPivotOnCandles(
  srcBarTimeMs: number,
  srcTf: string,
  pivotPrice: number,
  isHigh: boolean,
  targetCandles: Candle[],
  pointSize = 0.00001
): { barIndex: number; timestampMs: number; exactPrice: number; matchedWithinEps?: boolean } {
  const n = targetCandles.length;
  if (n === 0) {
    return { barIndex: -1, timestampMs: srcBarTimeMs, exactPrice: pivotPrice, matchedWithinEps: false };
  }

  const srcTfMs = getTimeframeSeconds(srcTf) * 1000;
  const srcEndMs = srcBarTimeMs + srcTfMs;

  const startIdx = findBarIndexMs(targetCandles, srcBarTimeMs);
  // Exclusive end of HTF bar window: up to srcEndMs - 1ms
  const endIdx = findBarIndexMs(targetCandles, Math.max(srcBarTimeMs, srcEndMs - 1));

  if (startIdx < 0) {
    return { barIndex: 0, timestampMs: srcBarTimeMs, exactPrice: pivotPrice, matchedWithinEps: false };
  }

  const safeEnd = endIdx >= startIdx ? Math.min(endIdx, n - 1) : n - 1;

  // Ensure the target candles actually overlap this HTF window
  if (targetCandles[safeEnd].timestamp < srcBarTimeMs - srcTfMs) {
    return { barIndex: safeEnd, timestampMs: srcBarTimeMs, exactPrice: pivotPrice, matchedWithinEps: false };
  }

  let bestIdx = startIdx;
  let bestDiff = Number.POSITIVE_INFINITY;
  const eps = Math.max(1e-9, pointSize * 0.5);

  for (let k = startIdx; k <= safeEnd && k < n; k++) {
    // Only inspect sub-bars belonging to `[srcBarTimeMs, srcEndMs)` when targetTf < srcTf
    if (targetCandles[k].timestamp >= srcEndMs && k > startIdx) break;
    const candleExtreme = isHigh ? targetCandles[k].high : targetCandles[k].low;
    const diff = Math.abs(candleExtreme - pivotPrice);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = k;
      if (diff <= eps) break;
    }
  }

  const resolvedCandle = targetCandles[bestIdx];
  const candleExtreme = isHigh ? resolvedCandle.high : resolvedCandle.low;
  return {
    barIndex: bestIdx,
    timestampMs: resolvedCandle.timestamp,
    matchedWithinEps: bestDiff <= eps,
    // When targetCandles cover the HTF bar open yet miss sub-bars around its extreme, keep the HTF pivot price.
    exactPrice:
      bestDiff > eps &&
      srcBarTimeMs >= targetCandles[0].timestamp &&
      Number.isFinite(pivotPrice)
        ? isHigh
          ? Math.max(pivotPrice, candleExtreme)
          : Math.min(pivotPrice, candleExtreme)
        : candleExtreme,
  };
}
