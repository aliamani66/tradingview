import { describe, expect, it } from 'vitest';
import { buildHtfFromM1 } from '../backtest/htfBuilder';
import {
  mergeLiveTickIntoTfCandles,
  resampleCandles,
} from '../engine/mtfDataManager';
import { Candle, LiveTick } from '../../types/chart';
import { FlagProTimeframe } from '../types';

function m1Series(startMs: number, endMs: number): Candle[] {
  const out: Candle[] = [];
  for (let ts = startMs; ts < endMs; ts += 60_000) {
    out.push({ timestamp: ts, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 });
  }
  return out;
}

// US DST 2024: springs forward Sun Mar 10, falls back Sun Nov 3
const SPRING_START = Date.UTC(2024, 2, 8, 0);
const SPRING_END = Date.UTC(2024, 2, 12, 0);
const FALL_START = Date.UTC(2024, 10, 1, 0);
const FALL_END = Date.UTC(2024, 10, 5, 0);

describe.each([
  ['spring DST', SPRING_START, SPRING_END],
  ['fall DST', FALL_START, FALL_END],
])('chart resample parity with backtest ny_close (%s)', (_name, start, end) => {
  it.each<FlagProTimeframe>(['1D', '1W', '4h'])('%s boundaries match htfBuilder', (tf) => {
    const m1 = m1Series(start, end);
    const chart = resampleCandles(m1, tf);
    const backtest = buildHtfFromM1(m1, tf, 'ny_close');
    expect(chart.map((c) => c.timestamp)).toEqual(
      backtest.map((c) => c.timestamp)
    );
    // NY-close day opens are never 00:00 UTC
    if (tf === '1D') {
      for (const c of chart) expect(c.timestamp % 86_400_000).not.toBe(0);
    }
  });
});

describe('mergeLiveTickIntoTfCandles', () => {
  it('merges a tick into the NY-close day candle instead of opening an epoch-midnight candle', () => {
    // Sunday 2024-03-10 21:00Z = the first NY-close day open after the DST switch
    const last: Candle = {
      timestamp: Date.UTC(2024, 2, 10, 21),
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 1,
    };
    const tick: LiveTick = {
      symbol: 'XAUUSD',
      bid: 1.6,
      ask: 1.6002,
      tf: '1m',
      spread_points: 2,
      server_time_ms: Date.UTC(2024, 2, 11, 12),
    };
    const merged = mergeLiveTickIntoTfCandles([last], '1D', tick, 'XAUUSD');
    expect(merged.length).toBe(1);
    expect(merged[0].timestamp).toBe(Date.UTC(2024, 2, 10, 21));
    expect(merged[0].close).toBe(1.6);
  });

  it('opens a new W1 candle only at the Sunday NY-close boundary', () => {
    const last: Candle = {
      timestamp: Date.UTC(2024, 10, 3, 22), // Sunday Nov 3 2024 22:00Z (17:00 NY, EST after fallback)
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 1,
    };
    const tick: LiveTick = {
      symbol: 'XAUUSD',
      bid: 1.6,
      ask: 1.6002,
      tf: '1m',
      spread_points: 2,
      server_time_ms: Date.UTC(2024, 10, 8, 12), // Friday same week
    };
    const merged = mergeLiveTickIntoTfCandles([last], '1W', tick, 'XAUUSD');
    expect(merged.length).toBe(1);
    const laterTick: LiveTick = {
      ...tick,
      server_time_ms: Date.UTC(2024, 10, 10, 22), // Sunday 22:00Z = next week open
    };
    const rolled = mergeLiveTickIntoTfCandles([last], '1W', laterTick, 'XAUUSD');
    expect(rolled.length).toBe(2);
    expect(rolled[1].timestamp).toBe(Date.UTC(2024, 10, 10, 22));
  });
});
