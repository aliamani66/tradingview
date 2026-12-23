import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { runBacktestSync } from '../backtest/runner';
import { buildBacktestSettings } from '../backtest/runSettings';
import { CandleRangeIndex } from '../engine/candleRangeIndex';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';
import { assertExactRows } from './fixtures/backtestExact';
import { XAUUSD_1M_2026_11_20 as gold } from './fixtures/xauusd1m20261120';

const MINUTE = 60_000;
const nodeProc = (globalThis as unknown as {
  process: { env: Record<string, string | undefined> };
}).process;

function withFastTradePass<T>(enabled: boolean, fn: () => T): T {
  const prev = nodeProc.env.FLAGPRO_FAST_TRADEPASS;
  nodeProc.env.FLAGPRO_FAST_TRADEPASS = enabled ? '1' : '0';
  try {
    return fn();
  } finally {
    if (prev === undefined) delete nodeProc.env.FLAGPRO_FAST_TRADEPASS;
    else nodeProc.env.FLAGPRO_FAST_TRADEPASS = prev;
  }
}

function makeDstAndGapM1(startIso: string, count = 420): Candle[] {
  const startMs = Date.parse(startIso);
  const out: Candle[] = new Array(count);
  let price = 2650;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 8) * 3.5 + Math.cos(i / 21) * 5.2;
    const gap = i === 180 ? 8.5 : i === 260 ? -9.0 : 0;
    const open = +(price + gap).toFixed(2);
    const close = +(2650 + wave + (i >= 180 ? 2 : 0)).toFixed(2);
    const wick = i % 13 === 0 ? 3.2 : 0.9;
    out[i] = {
      timestamp: startMs + i * MINUTE,
      open,
      high: +(Math.max(open, close) + wick).toFixed(2),
      low: +(Math.min(open, close) - wick).toFixed(2),
      close,
      volume: 100,
    };
    price = close;
  }
  return out;
}

describe('N-85 fast tradePass parity and CandleRangeIndex.getMinLowMaxHigh', () => {
  it('matches linear scan bit-for-bit on getMinLowMaxHigh across non-32-aligned bounds and slid offsets', () => {
    const candles: Candle[] = Array.from({ length: 520 }, (_, i) => {
      const base = 100 + Math.sin(i / 11) * 15 + (i % 37 === 0 ? 12 : 0) - (i % 41 === 0 ? 11 : 0);
      return {
        timestamp: i * MINUTE,
        open: base,
        high: base + 1.5,
        low: base - 1.5,
        close: base,
        volume: 10,
      };
    });

    const idx = new CandleRangeIndex(candles, true);
    const bounds = [0, 1, 31, 32, 33, 63, 64, 65, 200, 511, 519, 520];
    const checkAll = (arr: Candle[], rangeIdx: CandleRangeIndex) => {
      for (const s of bounds) {
        for (const e of bounds) {
          if (e > arr.length) continue;
          let expLow = Number.POSITIVE_INFINITY;
          let expHigh = Number.NEGATIVE_INFINITY;
          for (let k = Math.max(0, s); k < e; k++) {
            if (arr[k].low < expLow) expLow = arr[k].low;
            if (arr[k].high > expHigh) expHigh = arr[k].high;
          }
          expect(rangeIdx.getMinLowMaxHigh(s, e), `[${s}, ${e})`).toStrictEqual({
            minLow: expLow,
            maxHigh: expHigh,
          });
        }
      }
    };

    checkAll(candles, idx);

    // Also verify after sliding by 7 bars (non-zero baseOffset!)
    const slid = candles.slice(7);
    idx.slideAndRefresh(slid, 7, slid.length - 1);
    checkAll(slid, idx);
  });

  it.each([60, 300] as const)(
    'matches unoptimized tradePass bit-for-bit on XAUUSD step=%s across all 4 SL modes, passports, and entryContext',
    (stepSec) => {
      const spec = {
        id: `n85_gold_${stepSec}`,
        symbol: 'XAUUSD',
        fromMs: gold[20].timestamp,
        toMs: gold[125].timestamp,
        stepSec,
        spreadPips: 0.8,
        htfAlignment: 'ny_close' as const,
        warmupMs: 20 * MINUTE,
        runoffMs: 15 * MINUTE,
        pointSize: 0.01,
        digits: 2,
        settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec }),
      };

      const ref = withFastTradePass(false, () => runBacktestSync({ spec: structuredClone(spec), m1: gold }));
      const fast = withFastTradePass(true, () => runBacktestSync({ spec: structuredClone(spec), m1: gold }));

      expect(ref.trades.length).toBeGreaterThan(0);
      assertExactRows(fast.trades, ref.trades, 'trades', 0);
      assertExactRows(fast.warmupSpentNodeKeys ?? [], ref.warmupSpentNodeKeys ?? [], 'spent', 0);
    },
  );

  it.each(['2026-03-08T20:00:00Z', '2026-11-01T20:00:00Z'])(
    'preserves exact trade parity across DST boundary %s and gap fills',
    (startIso) => {
      const m1 = makeDstAndGapM1(startIso, 420);
      const spec = {
        id: `n85_dst_${startIso}`,
        symbol: 'XAUUSD',
        fromMs: m1[100].timestamp,
        toMs: m1[380].timestamp,
        stepSec: 60 as const,
        spreadPips: 1.2,
        htfAlignment: 'ny_close' as const,
        warmupMs: 100 * MINUTE,
        runoffMs: 40 * MINUTE,
        pointSize: 0.01,
        digits: 2,
        settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 }),
      };

      const ref = withFastTradePass(false, () => runBacktestSync({ spec: structuredClone(spec), m1 }));
      const fast = withFastTradePass(true, () => runBacktestSync({ spec: structuredClone(spec), m1 }));

      expect(ref.trades.length).toBeGreaterThan(0);
      assertExactRows(fast.trades, ref.trades, 'dst_trades', 0);
    },
  );
});
