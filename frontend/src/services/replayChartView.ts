/** The part of the klinecharts `Chart` API needed to swap the data list without losing the view */
export interface ViewKeepingChart<T extends { timestamp: number }> {
  getVisibleRange(): { from: number; to: number };
  getDataList(): Array<{ timestamp: number }>;
  applyNewData(data: T[], more?: boolean): void;
  scrollToTimestamp(timestamp: number, animationDuration?: number): void;
}

export interface ViewportTimestamps {
  leftTs: number | null;
  /** Non-null ONLY when the user has scrolled away from the newest bar. */
  rightTs: number | null;
}

/**
 * Captures the left edge timestamp (so switching from HTF to LTF loads enough bars to still
 * cover what was on screen) and the right edge timestamp when scrolled back into history.
 */
export function captureVisibleViewportTimestamps(
  chart: Pick<ViewKeepingChart<{ timestamp: number }>, 'getVisibleRange' | 'getDataList'>,
  tailMarginBars = 3
): ViewportTimestamps {
  const before = chart.getDataList();
  if (!before || before.length === 0) return { leftTs: null, rightTs: null };
  const range = chart.getVisibleRange();
  const leftIdx = Math.max(0, Math.min(before.length - 1, Math.floor(range.from)));
  const rightIdx = Math.max(0, Math.min(before.length - 1, range.to - 1));
  const leftTs = before[leftIdx]?.timestamp ?? null;
  const rightTs = rightIdx < before.length - tailMarginBars ? before[rightIdx]?.timestamp ?? null : null;
  return { leftTs, rightTs };
}

/**
 * Pages backward up to `maxExtraPages` times until `candles[0].timestamp <= targetTs` so
 * lower-timeframe switches don't truncate nodes that were visible on a higher timeframe.
 */
export async function fetchOlderPagesToReach<T extends { timestamp: number }>(
  baseCandles: T[],
  targetTs: number | null,
  hasMore: boolean,
  fetchBefore: (beforeTs: number) => Promise<{ candles: T[]; has_more: boolean }>,
  maxExtraPages = 2
): Promise<{ candles: T[]; hasMore: boolean }> {
  let merged = baseCandles;
  let more = hasMore;
  if (targetTs === null || merged.length === 0) {
    return { candles: merged, hasMore: more };
  }
  for (let page = 0; page < maxExtraPages && more && merged[0].timestamp > targetTs; page++) {
    const oldestTs = merged[0].timestamp;
    const prevRes = await fetchBefore(oldestTs).catch(() => null);
    if (!prevRes || !Array.isArray(prevRes.candles) || prevRes.candles.length === 0) {
      more = false;
      break;
    }
    const older = prevRes.candles.filter((c) => c.timestamp < oldestTs);
    if (older.length === 0) {
      more = false;
      break;
    }
    merged = [...older, ...merged];
    more = Boolean(prevRes.has_more);
  }
  return { candles: merged, hasMore: more };
}

/**
 * Replaces the chart's data list and puts the view back on the bar that was at its right edge.
 *
 * `applyNewData` always jumps to the newest bar of the new list. When the new list reaches far past
 * what was on screen (Bar Replay "Select bar" restores every loaded candle, including the ones after
 * the replay point), that jump throws the user to the far end of the chart.
 */
export function applyNewDataKeepingView<T extends { timestamp: number }>(
  chart: ViewKeepingChart<T>,
  data: T[],
  more: boolean
): void {
  const before = chart.getDataList();
  const range = chart.getVisibleRange();
  const rightIdx = Math.min(before.length - 1, range.to - 1);
  const rightEdgeTs = rightIdx >= 0 ? before[rightIdx]?.timestamp : undefined;

  chart.applyNewData(data, more);

  if (rightEdgeTs === undefined || data.length === 0) return;
  if (rightEdgeTs >= data[data.length - 1].timestamp) return;
  chart.scrollToTimestamp(rightEdgeTs, 0);
}
