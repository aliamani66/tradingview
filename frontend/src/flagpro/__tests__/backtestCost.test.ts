import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildBacktestSettings } from '../backtest/runSettings';
import { createPipelineWalkCache, runFlagProPipeline } from '../engine/pipeline';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const M1_MS = 60_000;

/** Mulberry32 deterministic PRNG */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isForexWeekendUtc(tsMs: number): boolean {
  const d = new Date(tsMs);
  const dow = d.getUTCDay(); // 0 = Sun, 5 = Fri, 6 = Sat
  const hour = d.getUTCHours();
  if (dow === 6) return true;
  if (dow === 5 && hour >= 22) return true;
  if (dow === 0 && hour < 22) return true;
  return false;
}

/**
 * Builds ~80,000 synthetic 1m XAUUSD bars (~11 weeks with realistic FX weekend gaps,
 * exceeding the 8-week warm-up window) using a fixed-seed random walk with swings.
 */
function buildSyntheticM1(startMs: number, targetBars: number, seed = 20261201): Candle[] {
  const rng = makeRng(seed);
  const candles: Candle[] = [];
  let price = 2650.0;
  let drift = 0;
  let ts = startMs;

  while (candles.length < targetBars) {
    if (!isForexWeekendUtc(ts)) {
      if (candles.length % 45 === 0) {
        drift = (rng() - 0.5) * 0.18;
      }
      const delta = drift + (rng() - 0.5) * 0.9;
      const open = price;
      const close = Math.max(1500, +(open + delta).toFixed(2));
      const wickUp = +(rng() * 0.55).toFixed(2);
      const wickDn = +(rng() * 0.55).toFixed(2);
      const high = +(Math.max(open, close) + wickUp).toFixed(2);
      const low = +(Math.max(1499, Math.min(open, close) - wickDn)).toFixed(2);
      candles.push({
        timestamp: ts,
        open,
        high,
        low,
        close,
        volume: Math.floor(50 + rng() * 250),
      });
      price = close;
    }
    ts += M1_MS;
  }
  return candles;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)));
  return sorted[idx];
}

describe('backtest per-step cost benchmark', () => {
  it(
    'measures median and p95 step time across 2,000 1m walk-forward steps after warm-up',
    async () => {
      const startMs = Date.UTC(2026, 0, 5, 0, 0, 0); // Monday 2026-01-05 00:00 UTC
      const m1 = buildSyntheticM1(startMs, 80_000);
      const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
      const stepsToMeasure = env?.FULL_COST_BENCH === '1' ? 2_000 : 250;

      const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
      const measureStartIdx = m1.length - stepsToMeasure;
      const warmupEndTMs = m1[measureStartIdx].timestamp;

      const runLoop = (useWalkCache: boolean) => {
        const slicer = new AsOfMtfSlicer(m1, 'ny_close');
        slicer.advanceTo(warmupEndTMs);
        const walkCache = useWalkCache ? createPipelineWalkCache() : undefined;
        const stepTimesMs: number[] = [];
        let lastBoxCount = 0;
        let totalBoxesAcrossSteps = 0;

        for (let i = measureStartIdx; i < m1.length; i++) {
          const tMs = m1[i].timestamp + M1_MS;
          const t0 = performance.now();
          const view = slicer.advanceTo(tMs);
          const snap = runFlagProPipeline({
            symbol: 'XAUUSD',
            chartTf: '1m',
            chartCandles: view.mtfCandles['1m'] ?? [],
            mtfCandles: view.mtfCandles,
            settings,
            pointSize: 0.01,
            digits: 2,
            mode: 'labels_only',
            replayTimeMs: tMs,
            walkCache,
          });
          stepTimesMs.push(performance.now() - t0);
          lastBoxCount = snap.boxes.length;
          totalBoxesAcrossSteps += snap.boxes.length;
        }
        const sorted = [...stepTimesMs].sort((a, b) => a - b);
        const medianMs = quantile(sorted, 0.5);
        const p95Ms = quantile(sorted, 0.95);
        const meanMs = stepTimesMs.reduce((acc, v) => acc + v, 0) / stepTimesMs.length;
        return {
          stepTimesMs,
          medianMs,
          p95Ms,
          meanMs,
          avgBoxes: totalBoxesAcrossSteps / stepTimesMs.length,
          lastBoxCount,
        };
      };

      const uncached = runLoop(false);
      const cached = runLoop(true);
      const projected3MoSingleThreadMin = (cached.medianMs * 90_000) / 1000 / 60;
      const projected3MoFourWorkersMin = projected3MoSingleThreadMin / 4;

      const report = [
        `bars_total: ${m1.length}`,
        `steps_measured: ${cached.stepTimesMs.length}`,
        `uncached_median_step_ms: ${uncached.medianMs.toFixed(3)}`,
        `uncached_p95_step_ms: ${uncached.p95Ms.toFixed(3)}`,
        `uncached_mean_step_ms: ${uncached.meanMs.toFixed(3)}`,
        `median_step_ms: ${cached.medianMs.toFixed(3)}`,
        `p95_step_ms: ${cached.p95Ms.toFixed(3)}`,
        `mean_step_ms: ${cached.meanMs.toFixed(3)}`,
        `speedup_factor: ${(uncached.medianMs / Math.max(0.001, cached.medianMs)).toFixed(2)}x`,
        `avg_boxes_per_step: ${cached.avgBoxes.toFixed(1)}`,
        `last_step_boxes: ${cached.lastBoxCount}`,
        `projected_3mo_90k_steps_single_thread_min: ${projected3MoSingleThreadMin.toFixed(2)}`,
        `projected_3mo_90k_steps_4_workers_min: ${projected3MoFourWorkersMin.toFixed(2)}`,
        '',
      ].join('\n');

      const fsId = 'node:' + 'fs';
      const fsMod = (await import(/* @vite-ignore */ fsId)) as {
        writeFileSync: (path: URL, data: string, enc: string) => void;
      };
      const outUrl = new URL('../../../backtest-cost.txt', import.meta.url);
      fsMod.writeFileSync(outUrl, report, 'utf8');

      expect(cached.stepTimesMs.length).toBe(stepsToMeasure);
      expect(cached.lastBoxCount).toBe(uncached.lastBoxCount);
      expect(cached.medianMs).toBeGreaterThan(0);
      expect(uncached.medianMs).toBeGreaterThan(0);
    },
    180_000,
  );
});
