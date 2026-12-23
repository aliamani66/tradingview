import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { DEFAULT_FLAGPRO_SETTINGS, ZigZagPivot } from '../types';
import { detectTimeframeFlagBoxes } from '../engine/boxDetector';
import { IndependentPivotRegistry } from '../engine/independentPivots';

const M = 60_000;
const T0 = 1_700_000_000_000;

function makeLinearCandles(points: Array<{ bar: number; high: number; low: number; close?: number }>): Candle[] {
  const maxBar = points[points.length - 1].bar;
  const byBar = new Map(points.map((p) => [p.bar, p]));
  const out: Candle[] = [];
  let lastPrice = points[0].low;
  for (let i = 0; i <= maxBar; i++) {
    const pt = byBar.get(i);
    const high = pt ? pt.high : lastPrice + 0.5;
    const low = pt ? pt.low : lastPrice - 0.5;
    const close = pt?.close ?? (high + low) * 0.5;
    out.push({
      timestamp: T0 + i * M,
      open: lastPrice,
      high,
      low,
      close,
      volume: 10,
    });
    lastPrice = close;
  }
  return out;
}

describe('ABC compound corrective pullback box detection', () => {
  it('detects a bullish Flag box spanning H2..L3 when a rally pullback has an inner micro-bounce (H2 -> L2 -> H3 -> L3 -> breakout UP)', () => {
    // Reproduces the exact chart geometry:
    // L0(2000) -> H1(2018) -> L1(2012) -> H2(2020) -> L2(2013) -> H3(2015) -> L3(2007) -> breakout UP (2026)
    const candles = makeLinearCandles([
      { bar: 0, high: 2002, low: 2000, close: 2001 },
      { bar: 3, high: 2018, low: 2014, close: 2017 },
      { bar: 5, high: 2015, low: 2012, close: 2013 },
      { bar: 8, high: 2020, low: 2016, close: 2019 },
      { bar: 10, high: 2016, low: 2013, close: 2014 },
      { bar: 11, high: 2015, low: 2013.5, close: 2014.5 },
      { bar: 13, high: 2012, low: 2007, close: 2010 },
      { bar: 16, high: 2026, low: 2014, close: 2025 },
      { bar: 20, high: 2028, low: 2022, close: 2027 },
    ]);

    const pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: T0 + 0 * M, price: 2000, isHigh: false, label: 'L', confirmed: true },
      { barIndex: 3, timestampMs: T0 + 3 * M, price: 2018, isHigh: true, label: 'H', confirmed: true },
      { barIndex: 5, timestampMs: T0 + 5 * M, price: 2012, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 8, timestampMs: T0 + 8 * M, price: 2020, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 10, timestampMs: T0 + 10 * M, price: 2013, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 11, timestampMs: T0 + 11 * M, price: 2015, isHigh: true, label: 'LH', confirmed: true },
      { barIndex: 13, timestampMs: T0 + 13 * M, price: 2007, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 16, timestampMs: T0 + 16 * M, price: 2026, isHigh: true, label: 'HH', confirmed: true },
    ];

    const boxes = detectTimeframeFlagBoxes({
      tf: '1m',
      pivots,
      tfCandles: candles,
      chartCandles: candles,
      chartTf: '1m',
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, backwardExtension: false },
      ipRegistry: new IndependentPivotRegistry(DEFAULT_FLAGPRO_SETTINGS, 0.01),
      pointSize: 0.01,
      limitStartTimeMs: 0,
    });

    const abcBox = boxes.find((b) => b.isBullish && b.top === 2020 && b.bottom === 2007);
    expect(abcBox).toBeDefined();
    expect(abcBox?.topPivotTimeMs).toBe(T0 + 8 * M);
    expect(abcBox?.bottomPivotTimeMs).toBe(T0 + 13 * M);
    expect(abcBox?.confirmationTimeMs).toBe(T0 + 16 * M);
  });

  it('does NOT create a bullish ABC box if L3 breaks below the wave origin L0', () => {
    const candles = makeLinearCandles([
      { bar: 0, high: 2002, low: 2000, close: 2001 },
      { bar: 3, high: 2018, low: 2014, close: 2017 },
      { bar: 5, high: 2015, low: 2012, close: 2013 },
      { bar: 8, high: 2020, low: 2016, close: 2019 },
      { bar: 10, high: 2016, low: 2013, close: 2014 },
      { bar: 11, high: 2015, low: 2013.5, close: 2014.5 },
      { bar: 13, high: 2012, low: 1995, close: 2000 }, // breaks below L0 (2000)
      { bar: 16, high: 2026, low: 2014, close: 2025 },
      { bar: 20, high: 2028, low: 2022, close: 2027 },
    ]);

    const pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: T0 + 0 * M, price: 2000, isHigh: false, label: 'L', confirmed: true },
      { barIndex: 3, timestampMs: T0 + 3 * M, price: 2018, isHigh: true, label: 'H', confirmed: true },
      { barIndex: 5, timestampMs: T0 + 5 * M, price: 2012, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 8, timestampMs: T0 + 8 * M, price: 2020, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 10, timestampMs: T0 + 10 * M, price: 2013, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 11, timestampMs: T0 + 11 * M, price: 2015, isHigh: true, label: 'LH', confirmed: true },
      { barIndex: 13, timestampMs: T0 + 13 * M, price: 1995, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 16, timestampMs: T0 + 16 * M, price: 2026, isHigh: true, label: 'HH', confirmed: true },
    ];

    const boxes = detectTimeframeFlagBoxes({
      tf: '1m',
      pivots,
      tfCandles: candles,
      chartCandles: candles,
      chartTf: '1m',
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, backwardExtension: false },
      ipRegistry: new IndependentPivotRegistry(DEFAULT_FLAGPRO_SETTINGS, 0.01),
      pointSize: 0.01,
      limitStartTimeMs: 0,
    });

    const abcBox = boxes.find((b) => b.isBullish && b.top === 2020 && b.bottom === 1995);
    expect(abcBox).toBeUndefined();
  });
});
