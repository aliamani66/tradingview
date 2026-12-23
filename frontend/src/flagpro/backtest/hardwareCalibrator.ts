import type { Candle } from '../../types/chart';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';
import { buildSeedHtfFromM1 } from './asOfSlicer';
import { recommendSmartChunkConfig } from './engineSettings';
import { runBacktestInWorkers } from './runner';
import { buildBacktestSettings } from './runSettings';

export interface CalibrationSample {
  workers: number;
  barsPerSec: number;
  elapsedMs: number;
}

export interface HardwareCalibrationResult {
  workerMode: 'smart_auto';
  runtime: 'browser' | 'node';
  detectedCores: number;
  recommendedWorkers: number;
  barsPerSec: number;
  chunkDays: number;
  interChunkCooldownMs: number;
  elapsedMs: number;
  samples: CalibrationSample[];
  calibratedAtMs: number;
}

const M1_MS = 60_000;

/** Builds up to 4 distinct, safe worker counts for probing the active runtime. */
export function buildCalibrationCandidates(
  cores: number,
  runtime: 'browser' | 'node',
): number[] {
  const safeCores = Math.max(1, Math.min(128, Math.round(cores || 4)));
  const cap =
    runtime === 'node' ? Math.min(20, safeCores) : Math.min(14, Math.max(1, safeCores - 1));
  if (cap <= 2) return [1, cap].filter((v, i, arr) => arr.indexOf(v) === i);
  if (runtime === 'node' && safeCores >= 12) {
    return [6, 8, 10, Math.min(12, safeCores)]
      .filter((v, i, arr) => v >= 1 && v <= cap && arr.indexOf(v) === i)
      .sort((a, b) => a - b);
  }
  if (runtime === 'node' && safeCores > 8) {
    return [4, 6, 8, cap]
      .filter((v, i, arr) => v >= 1 && v <= cap && arr.indexOf(v) === i)
      .sort((a, b) => a - b);
  }
  const low = Math.max(1, Math.round(cap * 0.4));
  const mid = Math.max(low + 1, Math.round(cap * 0.7));
  const out = [Math.min(cap, low), Math.min(cap, mid), cap];
  return out.filter((v, i, arr) => v >= 1 && arr.indexOf(v) === i).sort((a, b) => a - b);
}

/**
 * Picks the fastest worker count, preferring fewer workers whenever a smaller candidate
 * achieves within 5% of the peak `barsPerSec` (lower memory footprint for negligible loss).
 */
export function pickBestWorkerCandidate(samples: CalibrationSample[]): CalibrationSample {
  if (samples.length === 0) {
    return { workers: 1, barsPerSec: 0, elapsedMs: 0 };
  }
  const sortedByWorkers = [...samples].sort((a, b) => a.workers - b.workers);
  const bestSpeed = sortedByWorkers.reduce((m, s) => Math.max(m, s.barsPerSec), 0);
  const threshold = bestSpeed * 0.95;
  for (const s of sortedByWorkers) {
    if (s.barsPerSec >= threshold) return s;
  }
  return sortedByWorkers[sortedByWorkers.length - 1];
}

function buildSyntheticCalibrationM1(totalBars = 1800): Candle[] {
  const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
  const out: Candle[] = new Array(totalBars);
  let price = 2650;
  for (let i = 0; i < totalBars; i++) {
    const wave = Math.sin(i / 21) * 1.4 + Math.cos(i / 53) * 0.9;
    const prev = Math.sin((i - 1) / 21) * 1.4 + Math.cos((i - 1) / 53) * 0.9;
    const open = price;
    const close = +(open + (wave - prev) * 0.4).toFixed(2);
    out[i] = {
      timestamp: startMs + i * M1_MS,
      open,
      high: +(Math.max(open, close) + 0.35).toFixed(2),
      low: +(Math.min(open, close) - 0.35).toFixed(2),
      close,
      volume: 100,
    };
    price = close;
  }
  return out;
}

/**
 * Benchmarks up to 3 worker counts on the active execution runtime (`node` backend sidecar
 * in production, keeping real `worker_threads` parity with `F-12` deep backtests).
 */
export async function calibrateOptimalWorkers(params: {
  runtime: 'browser' | 'node';
  coresOverride?: number;
  stepSec?: 60 | 300;
  signal?: AbortSignal;
  probeBars?: number;
  onProgress?: (p: { index: number; total: number; workers: number }) => void;
  runProbe?: (workers: number) => Promise<CalibrationSample>;
}): Promise<HardwareCalibrationResult> {
  const { runtime, stepSec = 60, signal, onProgress } = params;
  const useFullNodeProbe = params.probeBars === undefined && runtime === 'node';
  const probeBars = useFullNodeProbe ? 5600 : (params.probeBars ?? 1800);
  const hw =
    params.coresOverride ??
    (typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4);
  const detectedCores = Math.max(1, Math.round(hw));
  const candidates = buildCalibrationCandidates(detectedCores, runtime);
  const startedAt = performance.now();

  const m1 = params.runProbe ? [] : buildSyntheticCalibrationM1(Math.max(400, probeBars));
  const warmupBars = useFullNodeProbe ? 5000 : Math.min(200, Math.floor(m1.length * 0.2));
  const seedHtf =
    !params.runProbe && useFullNodeProbe && m1.length > 1200
      ? buildSeedHtfFromM1(m1, m1[0].timestamp + 1200 * M1_MS, 'ny_close')
      : undefined;
  const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
  const samples: CalibrationSample[] = [];
  const idleWorkers: Worker[] = [];

  try {
    for (let i = 0; i < candidates.length; i++) {
      if (signal?.aborted) throw new Error('cancelled');
      const workers = candidates[i];
      onProgress?.({ index: i + 1, total: candidates.length, workers });

      if (params.runProbe) {
        samples.push(await params.runProbe(workers));
        continue;
      }

      const t0 = performance.now();
      const res = await runBacktestInWorkers({
        skipCache: true,
        m1,
        workers,
        idleWorkers,
        seedHtf,
        signal,
        spec: {
          id: `cal_${runtime}_${workers}`,
          symbol: 'XAUUSD',
          fromMs: m1[warmupBars].timestamp,
          toMs: m1[m1.length - 1].timestamp + M1_MS,
          stepSec,
          warmupMs: warmupBars * M1_MS,
          runoffMs: 0,
          settings,
          pointSize: 0.01,
          digits: 2,
          spreadPips: 0.8,
          htfAlignment: 'ny_close',
        },
      });
      const elapsedMs = Math.max(1, performance.now() - t0);
      const barsPerSec = Math.round((res.stats.steps / elapsedMs) * 1000);
      samples.push({ workers, barsPerSec, elapsedMs: +elapsedMs.toFixed(1) });
    }
  } finally {
    for (const w of idleWorkers) w.terminate();
  }

  const best = pickBestWorkerCandidate(samples);
  const chunkCfg = recommendSmartChunkConfig({
    stepSec,
    workers: best.workers,
    runtime,
  });
  return {
    workerMode: 'smart_auto',
    runtime,
    detectedCores,
    recommendedWorkers: best.workers,
    barsPerSec: best.barsPerSec,
    chunkDays: chunkCfg.chunkDays,
    interChunkCooldownMs: chunkCfg.interChunkCooldownMs,
    elapsedMs: +(performance.now() - startedAt).toFixed(1),
    samples,
    calibratedAtMs: Date.now(),
  };
}
