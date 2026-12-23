import { describe, expect, it } from 'vitest';
import {
  computeTradingViewZigZag,
  createZigZagFractalCache,
} from '../engine/zigzagEngine';
import type { Candle } from '../../types/chart';
import type { ZigZagEngineConfig } from '../types';

const cfg: ZigZagEngineConfig = {
  mode: 'tv_standard',
  depth: 12,
  backstep: 2,
  deviationPoints: 0,
  deviationPct: 0,
  swingBars: 6,
  includeDevelopingLeg: false,
};

function makeBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let close = 1.1;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 5) * 0.006 + Math.sin(i / 13) * 0.003;
    const open = close;
    close = 1.1 + wave + (i % 7 === 0 ? 0.0015 : 0);
    bars.push({
      timestamp: i * 60_000,
      open,
      high: Math.max(open, close) + 0.0012 + (i % 11) * 0.00003,
      low: Math.min(open, close) - 0.0011 - (i % 9) * 0.00002,
      close,
      volume: 100 + i,
    });
  }
  return bars;
}

describe('N-74 incremental ZigZag state', () => {
  it('keeps exact pivots while appending candles to the same series', () => {
    const candles = makeBars(240);
    const growing: Candle[] = [];
    const cache = createZigZagFractalCache();

    for (let length = 80; length <= candles.length; length += 4) {
      growing.push(...candles.slice(growing.length, length));
      const expected = computeTradingViewZigZag(candles.slice(0, length), cfg, 0.0001, false);
      const actual = computeTradingViewZigZag(growing, cfg, 0.0001, false, cache);
      expect(actual).toStrictEqual(expected);
      expect(cache.rawPivots).toBeDefined();
      expect(cache.rawLength).toBe(length);
      expect(cache.sourceCandles).toBe(growing);
    }
  });

  it('falls back to a full result when the previous tail is corrected', () => {
    const candles = makeBars(160);
    const cache = createZigZagFractalCache();
    computeTradingViewZigZag(candles, cfg, 0.0001, false, cache);
    candles[candles.length - 1].high += 0.002;
    const expected = computeTradingViewZigZag(candles, cfg, 0.0001, false);
    const actual = computeTradingViewZigZag(candles, cfg, 0.0001, false, cache);
    expect(actual).toStrictEqual(expected);
  });

  it('falls back when an earlier candle is corrected before appending', () => {
    for (const index of [12, 24, 40, 63, 91, 118]) {
      const candles = makeBars(180);
      const growing = candles.slice(0, 140);
      const cache = createZigZagFractalCache();
      computeTradingViewZigZag(growing, cfg, 0.0001, false, cache);
      growing[index].high = 100 + index;
      growing[index].low = -100 - index;
      growing.push(candles[140]);
      const expected = computeTradingViewZigZag(growing, cfg, 0.0001, false);
      const actual = computeTradingViewZigZag(growing, cfg, 0.0001, false, cache);
      expect(actual).toStrictEqual(expected);
    }
  });
});
