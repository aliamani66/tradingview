import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import {
  runBacktestSync,
  splitSegments,
  splitSegmentsByActiveSteps,
} from '../backtest/runner';
import { buildBacktestSettings } from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const M1_MS = 60_000;
const DAY_MS = 86_400_000;

function isWeekendUtc(tsMs: number): boolean {
  const d = new Date(tsMs);
  const dow = d.getUTCDay();
  const h = d.getUTCHours();
  return dow === 6 || (dow === 5 && h >= 22) || (dow === 0 && h < 22);
}

function makeM1WithWeekends(startMs: number, days: number): Candle[] {
  const out: Candle[] = [];
  let price = 2650;
  for (let m = 0; m < days * 1440; m++) {
    const ts = startMs + m * M1_MS;
    if (isWeekendUtc(ts)) continue;
    const wave = Math.sin(m / 17) * 1.6 + Math.cos(m / 41) * 1.1;
    const prevWave = Math.sin((m - 1) / 17) * 1.6 + Math.cos((m - 1) / 41) * 1.1;
    const open = price;
    const close = +(open + (wave - prevWave) * 0.45).toFixed(2);
    out.push({
      timestamp: ts,
      open,
      high: +(Math.max(open, close) + 0.4).toFixed(2),
      low: +(Math.min(open, close) - 0.4).toFixed(2),
      close,
      volume: 120,
    });
    price = close;
  }
  return out;
}

describe('N-50 splitSegmentsByActiveSteps', () => {
  it('balances active steps across 6 segments even with 2 full FX weekends (calendar split leaves a segment empty)', () => {
    // Monday 2026-01-05 through Monday 2026-01-19 (14 days, 2 full weekends)
    const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
    const m1 = makeM1WithWeekends(startMs, 14);
    const spec = {
      id: 'bal_1',
      symbol: 'XAUUSD',
      fromMs: startMs,
      toMs: startMs + 14 * DAY_MS,
      stepSec: 300 as const,
      warmupMs: 0,
      runoffMs: 0,
      settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS),
      pointSize: 0.01,
      digits: 2,
      spreadPips: 1,
      htfAlignment: 'ny_close' as const,
    };

    const countActiveInSeg = (seg: { fromMs: number; toMs: number }) => {
      let prevTs = -Infinity;
      let idx = 0;
      while (idx < m1.length && m1[idx].timestamp + M1_MS <= seg.fromMs - 300_000) {
        prevTs = m1[idx].timestamp;
        idx++;
      }
      let active = 0;
      for (let t = seg.fromMs; t < seg.toMs; t += 300_000) {
        while (idx < m1.length && m1[idx].timestamp + M1_MS <= t) {
          idx++;
        }
        const curTs = idx > 0 ? m1[idx - 1].timestamp : -Infinity;
        if (curTs !== prevTs) {
          active++;
          prevTs = curTs;
        }
      }
      return active;
    };

    // Old calendar split suffers imbalance on 6 workers and leaves empty segments on 16 workers
    const oldCounts6 = splitSegments(spec, 6).map(countActiveInSeg);
    const oldSpread6 = Math.max(...oldCounts6) - Math.min(...oldCounts6);
    expect(oldSpread6).toBeGreaterThan(100);
    const oldCounts16 = splitSegments(spec, 16).map(countActiveInSeg);
    expect(oldCounts16.filter((c) => c === 0).length).toBeGreaterThanOrEqual(1);

    // New balanced split keeps boundaries aligned to stepMs grid and contiguous without gaps
    const balanced = splitSegmentsByActiveSteps(spec, m1, 6);
    expect(balanced).toHaveLength(6);
    expect(balanced[0].fromMs).toBe(spec.fromMs);
    expect(balanced[balanced.length - 1].toMs).toBe(spec.toMs);
    for (let i = 0; i < balanced.length; i++) {
      expect((balanced[i].fromMs - spec.fromMs) % 300_000).toBe(0);
      if (i < balanced.length - 1) {
        expect(balanced[i].toMs).toBe(balanced[i + 1].fromMs);
      }
    }

    const newCounts6 = balanced.map(countActiveInSeg);
    expect(Math.max(...newCounts6) - Math.min(...newCounts6)).toBeLessThanOrEqual(1);
    expect(newCounts6.reduce((a: number, b: number) => a + b, 0)).toBe(
      oldCounts6.reduce((a: number, b: number) => a + b, 0),
    );

    const balanced16 = splitSegmentsByActiveSteps(spec, m1, 16);
    const newCounts16 = balanced16.map(countActiveInSeg);
    expect(newCounts16.every((c) => c > 0)).toBe(true);
    expect(Math.max(...newCounts16) - Math.min(...newCounts16)).toBeLessThanOrEqual(1);
  });

  it('produces 100% bit-for-bit parity across 1, 6, and 16 workers for stepSec 60 and 300', () => {
    const startMs = Date.UTC(2026, 0, 8, 12, 0, 0); // Thursday noon UTC -> spans weekend
    const m1 = makeM1WithWeekends(startMs, 5);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);

    for (const stepSec of [60, 300] as const) {
      const spec = {
        id: `bal_p_${stepSec}`,
        symbol: 'XAUUSD',
        fromMs: startMs + DAY_MS,
        toMs: startMs + 4 * DAY_MS,
        stepSec,
        warmupMs: DAY_MS,
        runoffMs: DAY_MS,
        settings,
        pointSize: 0.01,
        digits: 2,
        spreadPips: 1,
        htfAlignment: 'ny_close' as const,
      };
      const res1 = runBacktestSync({ spec, m1, segments: 1 });
      const res6 = runBacktestSync({ spec, m1, segments: 6 });
      const res16 = runBacktestSync({ spec, m1, segments: 16 });

      expect(res6.stats.steps).toBe(res1.stats.steps);
      expect(res16.stats.steps).toBe(res1.stats.steps);
      expect(res6.timelines).toEqual(res1.timelines);
      expect(res16.timelines).toEqual(res1.timelines);
      expect(res6.trades).toEqual(res1.trades);
      expect(res16.trades).toEqual(res1.trades);
      const s6 = res6.stats.telemetry!.workerStepsRun;
      expect(Math.max(...s6) - Math.min(...s6)).toBeLessThanOrEqual(1);
    }
  }, 60_000);
});
