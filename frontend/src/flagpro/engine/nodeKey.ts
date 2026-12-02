import { bucketStartMs, HtfAlignment } from '../backtest/htfBuilder';
import { FlagBoxItem } from '../types';

/**
 * Stable identity of a node across recomputes. The box detector reports pivot times to the exact 1m
 * candle while the pivot is inside the 1m window and to the box timeframe's bar open once it has left
 * it, so the same node would get two keys. Flooring both times to the box bar open makes them one.
 */
export function stableBoxKey(box: FlagBoxItem, alignment: HtfAlignment = 'ny_close'): string {
  const a = bucketStartMs(box.topPivotTimeMs, box.tf, alignment);
  const b = bucketStartMs(box.bottomPivotTimeMs, box.tf, alignment);
  return `${box.tf}|${Math.min(a, b)}|${Math.max(a, b)}`;
}
