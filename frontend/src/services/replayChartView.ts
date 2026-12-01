/** The part of the klinecharts `Chart` API needed to swap the data list without losing the view */
export interface ViewKeepingChart<T extends { timestamp: number }> {
  getVisibleRange(): { from: number; to: number };
  getDataList(): Array<{ timestamp: number }>;
  applyNewData(data: T[], more?: boolean): void;
  scrollToTimestamp(timestamp: number, animationDuration?: number): void;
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
