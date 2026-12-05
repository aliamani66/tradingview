import { Candle } from '../../types/chart';

/**
 * E-03 backtest spread model: the fixed `spread_pips` stays the base; it is multiplied
 * during the nightly rollover window and the first minutes of the week open, where the
 * real broker spread widens. Windows are anchored on the candle timestamps' own frame
 * (no timezone plumbing): rollover = 23:55–00:10; week open = detected from the weekend
 * gap in the m1 series, first 15 minutes after it.
 */
export const BACKTEST_WIDE_SPREAD_MULTIPLIER = 3;
/** 23:55 in the timestamp frame. */
const ROLLOVER_FROM_MIN = 23 * 60 + 55;
/** 00:10 in the timestamp frame. */
const ROLLOVER_TO_MIN = 10;
/** Minutes after the week's first candle that keep the wide spread. */
const WEEK_OPEN_MINUTES = 15;
/** A gap larger than this between m1 bars is a weekend close (daily maintenance is ~1h). */
const WEEKEND_GAP_MS = 6 * 60 * 60 * 1000;

function isRolloverSpreadWindow(tsMs: number): boolean {
  const d = new Date(tsMs);
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  return min >= ROLLOVER_FROM_MIN || min <= ROLLOVER_TO_MIN;
}

/** Timestamps of each week's first candle, detected by the weekend gap (bar 0 is not one). */
export function weekOpenTimestamps(m1: Candle[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < m1.length; i++) {
    if (m1[i].timestamp - m1[i - 1].timestamp > WEEKEND_GAP_MS) out.push(m1[i].timestamp);
  }
  return out;
}

export function backtestSpreadMultiplierFactory(
  weekOpens: number[],
): (tsMs: number) => number {
  return (tsMs) => {
    if (isRolloverSpreadWindow(tsMs)) return BACKTEST_WIDE_SPREAD_MULTIPLIER;
    let lo = 0;
    let hi = weekOpens.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (weekOpens[mid] <= tsMs) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && tsMs - weekOpens[lo - 1] <= WEEK_OPEN_MINUTES * 60_000) {
      return BACKTEST_WIDE_SPREAD_MULTIPLIER;
    }
    return 1;
  };
}
