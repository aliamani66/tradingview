import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENGINE_SETTINGS,
  estimateChunkLoad,
  loadEngineSettings,
  recommendSmartChunkConfig,
  resolveEffectiveWorkers,
  saveEngineSettings,
} from '../backtest/engineSettings';
import {
  buildCalibrationCandidates,
  calibrateOptimalWorkers,
  pickBestWorkerCandidate,
} from '../backtest/hardwareCalibrator';
import { resolveResumeEngineSettings } from '../dashboard/backtestPanelLogic';
import type { StoredRunSummary } from '../backtest/backtestApi';

describe('N-51 Smart Auto hardware calibration', () => {
  it('picks fewer workers when speed difference is under 5%', () => {
    const picked = pickBestWorkerCandidate([
      { workers: 6, barsPerSec: 960, elapsedMs: 1200 },
      { workers: 10, barsPerSec: 1000, elapsedMs: 1150 },
      { workers: 14, barsPerSec: 990, elapsedMs: 1160 },
    ]);
    // 960 >= 1000 * 0.95 (950) -> picks 6 workers for lower RAM usage
    expect(picked.workers).toBe(6);

    const pickedFast = pickBestWorkerCandidate([
      { workers: 6, barsPerSec: 800, elapsedMs: 1500 },
      { workers: 10, barsPerSec: 1000, elapsedMs: 1200 },
      { workers: 14, barsPerSec: 1020, elapsedMs: 1180 },
    ]);
    // 1000 >= 1020 * 0.95 (969) -> picks 10, not 14
    expect(pickedFast.workers).toBe(10);
  });

  it('keeps browser chunk recommendations outside the heavy memory zone and respects runtime', () => {
    expect(buildCalibrationCandidates(16, 'browser').every((w) => w <= 14)).toBe(true);
    expect(buildCalibrationCandidates(16, 'node').every((w) => w <= 16)).toBe(true);
    expect(buildCalibrationCandidates(20, 'node')).toEqual([6, 8, 10, 12]);

    for (const workers of [4, 8, 10, 14, 16]) {
      const cfg = recommendSmartChunkConfig({ stepSec: 60, workers, runtime: 'browser' });
      const load = estimateChunkLoad({
        workers,
        chunkDays: cfg.chunkDays,
        stepSec: 60,
        totalSpanDays: 365,
      });
      expect(load.riskLevel).not.toBe('heavy');
      expect(cfg.interChunkCooldownMs).toBe(0);
    }

    expect(recommendSmartChunkConfig({ stepSec: 60, workers: 10, runtime: 'node' }).chunkDays).toBe(42);
    expect(recommendSmartChunkConfig({ stepSec: 60, workers: 16, runtime: 'node' }).chunkDays).toBe(30);
  });

  it('runs calibrateOptimalWorkers cleanly on node runtime and persists smart_auto', async () => {
    const res = await calibrateOptimalWorkers({
      runtime: 'node',
      coresOverride: 16,
      stepSec: 60,
      runProbe: async (workers) => ({
        workers,
        barsPerSec: workers === 8 ? 2400 : workers < 8 ? 1500 : 2420,
        elapsedMs: 100,
      }),
    });
    expect(res.runtime).toBe('node');
    expect(res.samples).toHaveLength(4);
    expect(res.recommendedWorkers).toBe(8);

    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
      saveEngineSettings({
        ...DEFAULT_ENGINE_SETTINGS,
        workerMode: 'smart_auto',
        calibratedWorkers: res.recommendedWorkers,
        calibratedBarsPerSec: res.barsPerSec,
        calibratedAtMs: res.calibratedAtMs,
        chunkDays: res.chunkDays,
        interChunkCooldownMs: res.interChunkCooldownMs,
      });
      const loaded = loadEngineSettings();
      expect(loaded.workerMode).toBe('smart_auto');
      expect(resolveEffectiveWorkers(loaded, 16)).toBe(res.recommendedWorkers);
    }
  });

  it('preserves K-03 chunkDays lock during Resume even under smart_auto', () => {
    const uiSettings = {
      ...DEFAULT_ENGINE_SETTINGS,
      workerMode: 'smart_auto' as const,
      calibratedWorkers: 12,
      chunkDays: 42,
    };
    const pausedRun = {
      id: 'r_paused',
      symbol: 'XAUUSD',
      fromMs: 0,
      toMs: 1000,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 10,
      createdAtMs: 1,
      status: 'paused',
      chunkDays: 14,
      meta: { chunkDays: 14 },
    } as StoredRunSummary;

    const resolved = resolveResumeEngineSettings(uiSettings, pausedRun);
    expect(resolved.chunkDays).toBe(14);
    expect(resolved.workerMode).toBe('smart_auto');
  });
});
