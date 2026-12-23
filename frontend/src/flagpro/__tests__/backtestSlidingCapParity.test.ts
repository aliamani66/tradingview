import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildBacktestSettings } from '../backtest/runSettings';
import {
  CandleRangeIndex,
  getOrRefreshPersistentRangeIndex,
} from '../engine/candleRangeIndex';
import { createPipelineWalkCache, runFlagProPipeline } from '../engine/pipeline';
import {
  buildAlternatingPivots,
  createZigZagFractalCache,
} from '../engine/zigzagEngine';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

import type { FlagBoxItem } from '../types';

function stripInternalBoxFields(boxes: FlagBoxItem[]): Record<string, unknown>[] {
  return boxes.map((b) => {
    const { _keyNy: _kn, _keyEpoch: _ke, _numKey: _nk, _swapParentRef: _sp, ...rest } = b;
    return rest;
  });
}
const MINUTE = 60_000;
const nodeProc = (globalThis as unknown as {
  process: { env: Record<string, string | undefined> };
}).process;

function makeCappedM1(count = 5120): Candle[] {
  const out: Candle[] = new Array(count);
  let price = 1.1000;
  for (let i = 0; i < count; i++) {
    // Include a 2-hour gap right after cap is hit so gap + cap shift are both exercised
    const gapOffset = i >= 5030 ? 120 : 0;
    const wave = Math.sin(i / 7) * 0.0008 + Math.cos(i / 23) * 0.0014 + Math.sin(i / 97) * 0.0022;
    const open = +(price).toFixed(5);
    const close = +(1.1000 + wave).toFixed(5);
    const wick = (i % 19 === 0 ? 0.0009 : 0.00025);
    const high = +(Math.max(open, close) + wick).toFixed(5);
    const low = +(Math.min(open, close) - wick).toFixed(5);
    out[i] = {
      timestamp: Date.UTC(2026, 0, 5, 0, 0, 0) + (i + gapOffset) * MINUTE,
      open,
      high,
      low,
      close,
      volume: 100,
    };
    price = close;
  }
  return out;
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = nodeProc.env[k];
    if (v === undefined) delete nodeProc.env[k];
    else nodeProc.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete nodeProc.env[k];
      else nodeProc.env[k] = v;
    }
  }
}

describe('N-81 sliding-cap (5000 bars) cache retention and exact parity', () => {
  it('reuses the exact same CandleRangeIndex instance in place across cap shift() steps and matches fresh queries bit-for-bit', () => {
    const m1 = makeCappedM1(5080);
    const slicer = new AsOfMtfSlicer(m1, 'ny_close');
    const persistent = new Map<string, CandleRangeIndex>();

    // Advance right up to cap (5000 bars)
    slicer.advanceTo(m1[4999].timestamp + MINUTE);

    let prevIdx: CandleRangeIndex | null = null;
    let sameInstanceSteps = 0;

    withEnv({ FLAGPRO_SLIDING_CAP: '1' }, () => {
      for (let i = 4999; i < 5075; i++) {
        const view = slicer.advanceTo(m1[i].timestamp + MINUTE);
        const cur = view.mtfCandles['1m']!;
        expect(cur.length).toBe(5000);

        const idx = getOrRefreshPersistentRangeIndex('chart:1m', cur, persistent, undefined, true);
        if (prevIdx !== null && idx === prevIdx) {
          sameInstanceSteps++;
        }
        prevIdx = idx;

        // Verify bit-for-bit parity on every 5th step and across the 32-bar wrap boundary
        if (i === 5000 || i === 5030 || i === 5031 || i === 5032 || i % 10 === 0) {
          const fresh = new CandleRangeIndex(cur, true);
          const probes: Array<[number, number]> = [
            [0, 5000],
            [1, 4999],
            [31, 4969],
            [32, 4968],
            [100, 4900],
            [4900, 5000],
            [4960, 4998],
          ];
          const midBar = cur[2500];
          const hiThresh = midBar.high + 0.0005;
          const loThresh = midBar.low - 0.0005;
          for (const [s, e] of probes) {
            expect(idx.findFirstAboveHigh(s, e, hiThresh)).toBe(fresh.findFirstAboveHigh(s, e, hiThresh));
            expect(idx.findFirstBelowLow(s, e, loThresh)).toBe(fresh.findFirstBelowLow(s, e, loThresh));
            expect(idx.findMinLowLastIdx(s, e - 1)).toBe(fresh.findMinLowLastIdx(s, e - 1));
            expect(idx.findMaxHighLastIdx(s, e - 1)).toBe(fresh.findMaxHighLastIdx(s, e - 1));
          }
          expect(idx.findFirstOutsideRange(2500, hiThresh, loThresh)).toStrictEqual(
            fresh.findFirstOutsideRange(2500, hiThresh, loThresh),
          );
          expect(idx.extendBackwardInside(4950, hiThresh, loThresh)).toBe(
            fresh.extendBackwardInside(4950, hiThresh, loThresh),
          );
        }
      }
    });

    // Must keep the exact same instance across all 75 shift() steps at cap 5000
    expect(sameInstanceSteps).toBe(75);
  });

  it.each(['tv_standard', 'flagpro_swing'] as const)(
    'matches uncached ZigZag (%s) across 5000-bar cap shifts, forming HTF ticks, and catches middle-candle mutation',
    (mode) => {
      const m1 = makeCappedM1(5060);
      const slicer = new AsOfMtfSlicer(m1, 'ny_close');
      const cfg = { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode, includeDevelopingLeg: true };
      const point = 0.00001;

      slicer.advanceTo(m1[4998].timestamp + MINUTE);

      const m1Cache = createZigZagFractalCache();
      const m5Cache = createZigZagFractalCache();

      let m1RawRefReused = 0;
      let m5RawRefReused = 0;
      let prevM1Raw: unknown;
      let prevM5Raw: unknown;

      withEnv({ FLAGPRO_SLIDING_CAP: '1' }, () => {
        for (let i = 4999; i < 5045; i++) {
          const t = m1[i].timestamp + MINUTE;
          const view = slicer.advanceTo(t);
          const curM1 = view.mtfCandles['1m']!;
          const curM5 = view.mtfCandles['5m']!;
          const m5Closed = curM5[curM5.length - 1].timestamp + 300_000 <= t;

          const gotM1 = buildAlternatingPivots(curM1, cfg, point, {
            lastBarClosed: true,
            fractalCache: m1Cache,
          });
          if (prevM1Raw && m1Cache.rawPivots === prevM1Raw) m1RawRefReused++;
          prevM1Raw = m1Cache.rawPivots;
          const expM1 = buildAlternatingPivots(curM1, cfg, point, { lastBarClosed: true });
          expect(gotM1, `m1 step ${i}`).toStrictEqual(expM1);

          const gotM5 = buildAlternatingPivots(curM5, cfg, point, {
            lastBarClosed: m5Closed,
            fractalCache: m5Cache,
          });
          if (prevM5Raw && m5Cache.rawPivots === prevM5Raw) m5RawRefReused++;
          prevM5Raw = m5Cache.rawPivots;
          const expM5 = buildAlternatingPivots(curM5, cfg, point, { lastBarClosed: m5Closed });
          expect(gotM5, `m5 step ${i}`).toStrictEqual(expM5);
        }

        if (mode === 'tv_standard') {
          expect(m1RawRefReused).toBeGreaterThan(15);
          expect(m5RawRefReused).toBeGreaterThan(25);
        }

        // Middle-candle in-place mutation must still be caught and produce exact output
        const curM1 = slicer.advanceTo(m1[5045].timestamp + MINUTE).mtfCandles['1m']!;
        const mutated = curM1.map((c) => ({ ...c }));
        mutated[2500] = {
          ...mutated[2500],
          high: mutated[2500].high + 0.02,
          low: mutated[2500].low - 0.02,
        };
        const gotMut = buildAlternatingPivots(mutated, cfg, point, {
          lastBarClosed: true,
          fractalCache: m1Cache,
        });
        const expMut = buildAlternatingPivots(mutated, cfg, point, { lastBarClosed: true });
        expect(gotMut).toStrictEqual(expMut);
      });
    },
  );

  it('preserves unmitSlotsAct tracking and 100% pipeline parity across cap 5000 steps', () => {
    const m1 = makeCappedM1(5040);
    const slicer = new AsOfMtfSlicer(m1, 'ny_close');
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    settings.timeframes['1m'] = { ...settings.timeframes['1m'], showBoxes: true };

    slicer.advanceTo(m1[4998].timestamp + MINUTE);

    withEnv(
      { FLAGPRO_GEOMETRY: '1', FLAGPRO_ROLES: '1', FLAGPRO_SLIDING_CAP: '1' },
      () => {
        const fastCache = createPipelineWalkCache();
        let trackedUnmitMatchedRangeIdx = 0;
        let prevChartRangeIdx: CandleRangeIndex | undefined;

        for (let i = 4999; i < 5035; i++) {
          const t = m1[i].timestamp + MINUTE;
          const view = slicer.advanceTo(t);
          const curM1 = view.mtfCandles['1m']!;

          const fastSnap = runFlagProPipeline({
            symbol: 'EURUSD',
            chartTf: '1m',
            chartCandles: curM1,
            mtfCandles: view.mtfCandles,
            settings,
            pointSize: 0.00001,
            digits: 5,
            mode: 'labels_only',
            replayTimeMs: t,
            walkCache: fastCache,
          });

          const chartRangeIdx = fastCache.rangeByTf.get('chart:1m');
          if (i >= 5002 && prevChartRangeIdx && chartRangeIdx === prevChartRangeIdx) {
            const slots = fastCache.geometry?.swaps.unmitSlotsAct ?? [];
            const matching = slots.filter((s) => s && s.rangeIdx === chartRangeIdx).length;
            if (matching > 0) trackedUnmitMatchedRangeIdx++;
          }
          prevChartRangeIdx = chartRangeIdx;

          // Spot-check full uncached parity on key steps across the cap and gap
          if (i === 5000 || i === 5005 || i === 5015 || i === 5030 || i === 5034) {
            const refSnap = runFlagProPipeline({
              symbol: 'EURUSD',
              chartTf: '1m',
              chartCandles: curM1,
              mtfCandles: view.mtfCandles,
              settings,
              pointSize: 0.00001,
              digits: 5,
              mode: 'labels_only',
              replayTimeMs: t,
            });
            expect(stripInternalBoxFields(fastSnap.boxes), `step ${i} boxes`).toStrictEqual(
              stripInternalBoxFields(refSnap.boxes),
            );
            expect(fastSnap.allIndepPivots, `step ${i} ips`).toStrictEqual(refSnap.allIndepPivots);
          }
        }

        expect(trackedUnmitMatchedRangeIdx).toBeGreaterThan(20);
      },
    );
  });

  it('preserves fractalCache.timestamps prefix when growing past initial 5120 capacity and across ZigZag mode switches', () => {
    const m1 = makeCappedM1(5145);
    const point = 0.00001;
    const tvCfg = {
      ...DEFAULT_FLAGPRO_SETTINGS.zigzag,
      mode: 'tv_standard' as const,
      depth: 12,
      backstep: 1,
      deviationPoints: 0,
      deviationPct: 0,
    };
    const swingCfg = {
      ...tvCfg,
      mode: 'flagpro_swing' as const,
      swingBars: 6,
    };

    withEnv({ FLAGPRO_SLIDING_CAP: '1' }, () => {
      const fCache = createZigZagFractalCache();
      // 1. Grow past 5120 initial buffer allocation (5120 -> 5121 -> 5122)
      const slice5120 = m1.slice(0, 5120);
      const slice5121 = m1.slice(0, 5121);
      const slice5122 = m1.slice(0, 5122);
      buildAlternatingPivots(slice5120, tvCfg, point, { lastBarClosed: true, fractalCache: fCache });
      buildAlternatingPivots(slice5121, tvCfg, point, { lastBarClosed: true, fractalCache: fCache });
      const got5122 = buildAlternatingPivots(slice5122, tvCfg, point, {
        lastBarClosed: true,
        fractalCache: fCache,
      });
      const exp5122 = buildAlternatingPivots(slice5122, tvCfg, point, { lastBarClosed: true });
      expect(fCache.timestamps[0]).toBe(slice5122[0].timestamp);
      expect(got5122).toStrictEqual(exp5122);

      // 2. Switch tv_standard (halfDepth=6) -> flagpro_swing (swingBars=6) -> tv_standard (halfDepth=6) on same cache
      const sharedCache = createZigZagFractalCache();
      buildAlternatingPivots(m1.slice(0, 400), tvCfg, point, {
        lastBarClosed: true,
        fractalCache: sharedCache,
      });
      buildAlternatingPivots(m1.slice(0, 460), swingCfg, point, {
        lastBarClosed: true,
        fractalCache: sharedCache,
      });
      const gotAfterSwitch = buildAlternatingPivots(m1.slice(0, 470), tvCfg, point, {
        lastBarClosed: true,
        fractalCache: sharedCache,
      });
      const expAfterSwitch = buildAlternatingPivots(m1.slice(0, 470), tvCfg, point, {
        lastBarClosed: true,
      });
      expect(gotAfterSwitch).toStrictEqual(expAfterSwitch);
    });
  });
});
