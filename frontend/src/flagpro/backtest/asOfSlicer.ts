import { Candle } from '../../types/chart';
import { FlagProTimeframe, MtfCandleMap, TF_TOP_DOWN_ORDER } from '../types';
import { bucketStartMs, HtfAlignment } from './htfBuilder';

const M1_MS = 60_000;

/** Maximum number of bars kept per timeframe (oldest bars are dropped first). */
export const DEFAULT_BAR_CAPS: Record<FlagProTimeframe, number> = {
  '1m': 5000,
  '5m': 5000,
  '15m': 4000,
  '1h': 3000,
  '4h': 2000,
  '1D': 1500,
  '1W': 500,
};

/**
 * Every timeframe (including `1m`) as it was visible at `tMs`.
 * The arrays are owned by the slicer: treat them as read-only, valid until the next `advanceTo`.
 */
export interface AsOfView {
  tMs: number;
  mtfCandles: MtfCandleMap;
}

interface TfSeries {
  tf: FlagProTimeframe;
  cap: number;
  bars: Candle[];
  /** The newest bar of this series (still forming while its bucket is open); mutated in place */
  last: Candle | null;
}

/**
 * Incremental "as of T" view of all timeframes, built from sorted 1m candles without look-ahead.
 *
 * At `T` the `1m` series holds the bars with `timestamp + 60_000 <= T`. Each higher timeframe holds
 * the bars built from those visible 1m bars: complete buckets plus, when the bucket containing `T - 1`
 * is still open and has a visible 1m bar, one forming bar. This always equals
 * `buildHtfFromM1(visible1m, tf, alignment)` trimmed to the cap, because a bucket's bar only depends
 * on its own 1m bars; so bucket ends never need to be computed (they are irregular on daylight-saving
 * days with `ny_close`).
 *
 * Each `advanceTo` costs time proportional to the newly visible 1m bars: a cursor walks the 1m input,
 * the newest bar of each series is mutated in place and the arrays are reused.
 */
export class AsOfMtfSlicer {
  private readonly m1: Candle[];
  private readonly alignment: HtfAlignment;
  private readonly series: TfSeries[];
  private readonly mtfCandles: MtfCandleMap = {};
  private cursor = 0;
  private lastTMs = -Infinity;

  constructor(m1: Candle[], alignment: HtfAlignment, barCaps?: Partial<Record<FlagProTimeframe, number>>) {
    this.m1 = m1;
    this.alignment = alignment;
    this.series = TF_TOP_DOWN_ORDER.map((tf) => {
      const bars: Candle[] = [];
      this.mtfCandles[tf] = bars;
      return { tf, cap: barCaps?.[tf] ?? DEFAULT_BAR_CAPS[tf], bars, last: null };
    });
  }

  /** Moves the clock to `tMs` (must not go backwards) and returns the view at that time. */
  advanceTo(tMs: number): AsOfView {
    if (tMs < this.lastTMs) {
      throw new Error(`AsOfMtfSlicer: time went backwards (${tMs} < ${this.lastTMs})`);
    }
    this.lastTMs = tMs;

    const m1 = this.m1;
    while (this.cursor < m1.length && m1[this.cursor].timestamp + M1_MS <= tMs) {
      const c = m1[this.cursor++];
      for (const s of this.series) this.ingest(s, c);
    }
    return { tMs, mtfCandles: this.mtfCandles };
  }

  private ingest(s: TfSeries, c: Candle): void {
    if (s.tf === '1m') {
      this.push(s, c);
      return;
    }

    const bucket = bucketStartMs(c.timestamp, s.tf, this.alignment);
    const cur = s.last;
    if (cur && cur.timestamp === bucket) {
      if (c.high > cur.high) cur.high = c.high;
      if (c.low < cur.low) cur.low = c.low;
      cur.close = c.close;
      cur.volume += c.volume || 0;
      return;
    }
    this.push(s, {
      timestamp: bucket,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume || 0,
    });
  }

  private push(s: TfSeries, bar: Candle): void {
    s.last = bar;
    s.bars.push(bar);
    // Normally one bar over the cap; shift() is O(1) in V8 for arrays of this size
    while (s.bars.length > s.cap) s.bars.shift();
  }
}
