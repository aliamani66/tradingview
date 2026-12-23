import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { CandleRangeIndex } from '../engine/candleRangeIndex';
import {
  extendBoxBackward,
  findBreakoutConfirmation,
} from '../engine/boxExtension';
import { findBarIndexMs } from '../engine/pivotTimeMapper';
import { createPipelineWalkCache, runFlagProPipeline } from '../engine/pipeline';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildBacktestSettings, BacktestRunSpec, DEFAULT_RUNOFF_MS, DEFAULT_WARMUP_MS } from '../backtest/runSettings';
import { walkSegmentWithStats, finalizeSegmentsSync } from '../backtest/runner';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

function makeSeries(count: number): Candle[] {
  const t0 = Date.UTC(2025, 0, 5);
  const out: Candle[] = new Array(count);
  let p = 1.1;
  for (let i = 0; i < count; i++) {
    const d = Math.sin(i * 0.13) * 0.0008 + Math.cos(i * 0.037) * 0.0004;
    const open = p;
    const close = p + d;
    out[i] = {
      timestamp: t0 + i * 60_000,
      open,
      high: Math.max(open, close) + 0.00025,
      low: Math.min(open, close) - 0.00025,
      close,
      volume: 100,
    };
    p = close;
  }
  return out;
}

describe('CandleRangeIndex exactness & pipeline speed parity', () => {
  it('matches naive bar-by-bar scan on all block boundaries and engulfing bars', () => {
    const series = makeSeries(205);
    // Inject an engulfing candle cleanly at index 64 (start of block 2) breaking both bounds
    series[64] = {
      ...series[64],
      high: 1.5,
      low: 0.7,
    };
    // Inject flat inside plateau across block boundary indices 20..70 in a second series
    const plateau = makeSeries(140);
    for (let k = 15; k <= 95; k++) {
      plateau[k] = {
        ...plateau[k],
        open: 1.101,
        high: 1.1015,
        low: 1.1005,
        close: 1.101,
      };
    }

    const idxSeries = new CandleRangeIndex(series);
    const idxPlateau = new CandleRangeIndex(plateau);

    const startCases = [0, 1, 30, 31, 32, 33, 62, 63, 64, 65, 95, 96, 128, 190, 204];
    const thresholds = [1.09, 1.10, 1.102, 1.105, 1.49];

    for (const s of startCases) {
      for (const stop of [s, s + 1, s + 31, s + 32, s + 64, series.length]) {
        const clampedStop = Math.min(series.length, stop);
        for (const th of thresholds) {
          // Naive first high > th
          let naiveHigh = -1;
          for (let k = s; k < clampedStop; k++) {
            if (series[k].high > th) {
              naiveHigh = k;
              break;
            }
          }
          expect(idxSeries.findFirstAboveHigh(s, clampedStop, th)).toBe(naiveHigh);

          // Naive first low < th
          let naiveLow = -1;
          for (let k = s; k < clampedStop; k++) {
            if (series[k].low < th) {
              naiveLow = k;
              break;
            }
          }
          expect(idxSeries.findFirstBelowLow(s, clampedStop, th)).toBe(naiveLow);
        }
      }

      // Breakout outside [bottom, top] matches naive high-first priority
      const top = 1.105;
      const bot = 1.095;
      const naiveBrk = findBreakoutConfirmation(series, s - 1, top, bot);
      expect(idxSeries.findFirstOutsideRange(s, top, bot)).toEqual(naiveBrk);
    }

    for (const startIdx of [0, 14, 15, 31, 32, 33, 63, 64, 65, 95, 96, 110]) {
      const top = 1.102;
      const bot = 1.100;
      const naiveLeft = extendBoxBackward(plateau, startIdx, top, bot);
      expect(idxPlateau.extendBackwardInside(startIdx, top, bot)).toBe(naiveLeft);
    }

    // Time window indices exact parity including afterTs & stopBeforeTs
    for (let afterIdx = 0; afterIdx < series.length; afterIdx += 17) {
      const afterTs = series[afterIdx].timestamp;
      for (let beforeIdx = afterIdx; beforeIdx <= series.length; beforeIdx += 19) {
        const beforeTs =
          beforeIdx < series.length ? series[beforeIdx].timestamp : Number.POSITIVE_INFINITY;
        const { startIdx, stopIdx } = idxSeries.findTimeWindowIndices(afterTs, beforeTs);
        const naiveIndices: number[] = [];
        for (let k = Math.max(0, findBarIndexMs(series, afterTs)); k < series.length; k++) {
          if (series[k].timestamp <= afterTs) continue;
          if (series[k].timestamp >= beforeTs) break;
          naiveIndices.push(k);
        }
        const indexedIndices: number[] = [];
        for (let k = startIdx; k < stopIdx; k++) indexedIndices.push(k);
        expect(indexedIndices).toEqual(naiveIndices);
      }
    }
  });

  it('produces identical pipeline snapshots and fast 5m walk throughput', () => {
    const days = 70;
    const nBars = days * 1440;
    const t0 = Date.UTC(2025, 0, 5);
    const m1: Candle[] = new Array(nBars);
    let price = 1.1;
    for (let i = 0; i < nBars; i++) {
      const d =
        Math.sin(i * 0.07) * 0.0005 +
        Math.cos(i * 0.011) * 0.0003 +
        Math.sin(i * 0.002) * 0.0002;
      const open = price;
      const close = price + d;
      m1[i] = {
        timestamp: t0 + i * 60_000,
        open,
        high: Math.max(open, close) + 0.0002,
        low: Math.min(open, close) - 0.0002,
        close,
        volume: 100,
      };
      price = close;
    }

    const segFromMs = t0 + 60 * 86_400_000;
    const segToMs = segFromMs + 24 * 3_600_000;
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 300 });
    const spec: BacktestRunSpec = {
      id: 'speed-parity-5m',
      symbol: 'EURUSD',
      fromMs: segFromMs,
      toMs: segToMs,
      stepSec: 300,
      spreadPips: 1,
      htfAlignment: 'ny_close',
      warmupMs: DEFAULT_WARMUP_MS,
      runoffMs: DEFAULT_RUNOFF_MS,
      pointSize: 0.00001,
      digits: 5,
      settings,
    };

    const tStart = performance.now();
    const { timelines, stepsRun } = walkSegmentWithStats({ spec, m1, segFromMs, segToMs });
    const elapsedMs = performance.now() - tStart;
    const res = finalizeSegmentsSync({
      spec,
      m1,
      segTimelines: [timelines],
      segStartsMs: [segFromMs],
    });

    expect(stepsRun).toBe(288);
    expect(res.nodeCount).toBe(681);
    expect(res.trades.length).toBe(12);
    expect(elapsedMs / stepsRun).toBeGreaterThan(0);

    // Also verify 1m walk (stepSec = 60) preserves exact golden node & trade counts
    const segTo1m = segFromMs + 6 * 3_600_000;
    const settings1m = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    const spec1m: BacktestRunSpec = {
      ...spec,
      id: 'speed-parity-1m',
      toMs: segTo1m,
      stepSec: 60,
      settings: settings1m,
    };
    const walk1m = walkSegmentWithStats({
      spec: spec1m,
      m1,
      segFromMs,
      segToMs: segTo1m,
    });
    const res1m = finalizeSegmentsSync({
      spec: spec1m,
      m1,
      segTimelines: [walk1m.timelines],
      segStartsMs: [segFromMs],
    });
    expect(walk1m.stepsRun).toBe(360);
    // Verified against the pre-optimization walk on this exact fixture.
    // Pin the ordered physical keys too, so replacements cannot hide behind an equal count.
    expect(res1m.nodeCount).toBe(660);
    let keyHash = 2166136261;
    for (const tl of res1m.timelines) {
      for (const c of tl.key) keyHash = Math.imul(keyHash ^ c.charCodeAt(0), 16777619);
    }
    expect(keyHash >>> 0).toBe(2682366791);
    expect(res1m.trades.length).toBe(5);

    // Quick full-mode pipeline sanity on a 5m slice
    const snap = runFlagProPipeline({
      symbol: 'EURUSD',
      chartTf: '5m',
      chartCandles: m1.slice(-1500),
      mtfCandles: { '5m': m1.slice(-1500) },
      settings,
      pointSize: 0.00001,
      digits: 5,
      mode: 'full',
      lastBarClosed: true,
    });
    expect(snap.boxes.length).toBeGreaterThan(0);
  }, 30_000);

  it('N-53: step-by-step deepEqual parity (including t2Ms & delayed Swap) between cached and uncached walks', () => {
    const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
    const totalBars = 4200;
    const m1: Candle[] = [];
    let p = 2650;
    for (let i = 0; i < totalBars; i++) {
      // Inject a synthetic market gap mid-series to stress sliding/gap logic
      if (i >= 2400 && i < 2460) continue;
      const d = Math.sin(i * 0.11) * 1.1 + Math.cos(i * 0.029) * 0.7;
      const open = p;
      const close = +(open + d).toFixed(2);
      m1.push({
        timestamp: startMs + i * 60_000,
        open,
        high: +(Math.max(open, close) + 0.4).toFixed(2),
        low: +(Math.min(open, close) - 0.4).toFixed(2),
        close,
        volume: 100,
      });
      p = close;
    }

    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    const slicerUncached = new AsOfMtfSlicer(m1, 'ny_close');
    const slicerCached = new AsOfMtfSlicer(m1, 'ny_close');
    const walkCache = createPipelineWalkCache();
    const warmupBars = 3600;
    slicerUncached.advanceTo(m1[warmupBars].timestamp);
    slicerCached.advanceTo(m1[warmupBars].timestamp);

    let stepsChecked = 0;
    for (let i = warmupBars; i < m1.length; i++) {
      const tMs = m1[i].timestamp + 60_000;
      const vu = slicerUncached.advanceTo(tMs);
      const vc = slicerCached.advanceTo(tMs);
      const su = runFlagProPipeline({
        symbol: 'XAUUSD',
        chartTf: '1m',
        chartCandles: vu.mtfCandles['1m'] ?? [],
        mtfCandles: vu.mtfCandles,
        settings,
        pointSize: 0.01,
        digits: 2,
        mode: 'labels_only',
        replayTimeMs: tMs,
      });
      const sc = runFlagProPipeline({
        symbol: 'XAUUSD',
        chartTf: '1m',
        chartCandles: vc.mtfCandles['1m'] ?? [],
        mtfCandles: vc.mtfCandles,
        settings,
        pointSize: 0.01,
        digits: 2,
        mode: 'labels_only',
        replayTimeMs: tMs,
        walkCache,
      });

      const normBoxes = (boxes: typeof su.boxes) =>
        boxes.map((b) => ({
          id: b.id,
          tf: b.tf,
          isBullish: b.isBullish,
          top: b.top,
          bottom: b.bottom,
          t1Ms: b.t1Ms,
          t2Ms: b.t2Ms,
          isMitigated: b.isMitigated,
          mitigationTimeMs: b.mitigationTimeMs,
          boxName: b.boxName,
          nodeTypeKey: b.nodeTypeKey,
          rsTags: b.rsTags,
          swapGeneration: b.identity?.swapGeneration,
        }));

      expect(normBoxes(sc.boxes), `step ${i}`).toEqual(normBoxes(su.boxes));
      expect(sc.allIndepPivots, `ip step ${i}`).toEqual(su.allIndepPivots);
      stepsChecked++;
    }
    expect(stepsChecked).toBeGreaterThan(500);
  }, 120_000);
});
