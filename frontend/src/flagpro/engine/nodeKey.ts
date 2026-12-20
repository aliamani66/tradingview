import { bucketStartMs, HtfAlignment } from '../backtest/htfBuilder';
import { FLAGPRO_TF_SECONDS, FlagBoxItem } from '../types';

const H4_MS = 14_400_000;

/**
 * Stable identity of a node across recomputes. The box detector reports pivot times to the exact 1m
 * candle while the pivot is inside the 1m window and to the box timeframe's bar open once it has left
 * it, so the same node would get two keys. Flooring both times to the box bar open makes them one.
 */
export function stableBoxKey(box: FlagBoxItem, alignment: HtfAlignment = 'ny_close'): string {
  const hit = alignment === 'epoch' ? box._keyEpoch : box._keyNy;
  if (hit !== undefined) return hit;

  const tfMs = FLAGPRO_TF_SECONDS[box.tf] * 1000;
  let a: number;
  let b: number;
  if (alignment === 'epoch' || tfMs < H4_MS) {
    a = Math.floor(box.topPivotTimeMs / tfMs) * tfMs;
    b = Math.floor(box.bottomPivotTimeMs / tfMs) * tfMs;
  } else {
    a = bucketStartMs(box.topPivotTimeMs, box.tf, alignment);
    b = bucketStartMs(box.bottomPivotTimeMs, box.tf, alignment);
  }
  const key = a <= b ? `${box.tf}|${a}|${b}` : `${box.tf}|${b}|${a}`;
  if (alignment === 'epoch') {
    box._keyEpoch = key;
  } else {
    box._keyNy = key;
    if (tfMs < H4_MS) box._keyEpoch = key;
  }
  return key;
}
