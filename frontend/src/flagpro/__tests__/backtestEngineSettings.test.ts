import { afterEach, describe, expect, it } from 'vitest';
import {
  BacktestEngineSettings,
  DEFAULT_ENGINE_SETTINGS,
  detectCpuAdvisor,
  estimateChunkLoad,
  loadEngineSettings,
  resolveEffectiveWorkers,
  saveEngineSettings,
} from '../backtest/engineSettings';
import { shouldRecycleWorkerPool } from '../backtest/chunkedRunner';

const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;

afterEach(() => {
  if (origLocalStorage === undefined) {
    delete (globalThis as Record<string, unknown>).localStorage;
  } else {
    (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  }
});

describe('engineSettings & CPU auto-advisor', () => {
  it('detectCpuAdvisor computes safe recommended workers across core counts', () => {
    expect(detectCpuAdvisor(2).recommendedWorkers).toBe(1);
    expect(detectCpuAdvisor(4).recommendedWorkers).toBe(3);
    expect(detectCpuAdvisor(8).recommendedWorkers).toBe(6);
    expect(detectCpuAdvisor(16).recommendedWorkers).toBe(8);
    const high = detectCpuAdvisor(20);
    expect(high.recommendedWorkers).toBe(10);
    expect(high.detectedCores).toBe(20);
    expect(high.maxAllowedWorkers).toBe(20);
    expect(high.reasonFa.length).toBeGreaterThan(0);
    expect(detectCpuAdvisor(32).recommendedWorkers).toBe(10);

    const fallback = detectCpuAdvisor(undefined);
    expect(fallback.detectedCores).toBeGreaterThanOrEqual(1);
    expect(fallback.recommendedWorkers).toBeGreaterThanOrEqual(1);
  });

  it('resolveEffectiveWorkers respects auto vs manual and clamps to max cores', () => {
    const auto = resolveEffectiveWorkers(
      { ...DEFAULT_ENGINE_SETTINGS, workerMode: 'auto', manualWorkers: 2 },
      8,
    );
    expect(auto).toBe(6);

    const manualClamped = resolveEffectiveWorkers(
      { ...DEFAULT_ENGINE_SETTINGS, workerMode: 'manual', manualWorkers: 99 },
      12,
    );
    expect(manualClamped).toBe(12);

    const manualMin = resolveEffectiveWorkers(
      { ...DEFAULT_ENGINE_SETTINGS, workerMode: 'manual', manualWorkers: 0 },
      12,
    );
    expect(manualMin).toBe(1);
  });

  it('estimateChunkLoad calculates chunks, bars and risk level accurately', () => {
    const safe = estimateChunkLoad({
      workers: 8,
      chunkDays: 14,
      stepSec: 60,
      totalSpanDays: 60,
    });
    expect(safe.chunksTotal).toBe(5);
    expect(safe.approxBarsPerChunk).toBe(14 * 1440);
    expect(['light', 'balanced']).toContain(safe.riskLevel);

    const heavy = estimateChunkLoad({
      workers: 16,
      chunkDays: 90,
      stepSec: 60,
      totalSpanDays: 365,
    });
    expect(heavy.chunksTotal).toBe(5);
    expect(heavy.riskLevel).toBe('heavy');
  });

  it('loadEngineSettings and saveEngineSettings round-trip and tolerate bad localStorage', () => {
    delete (globalThis as Record<string, unknown>).localStorage;
    expect(loadEngineSettings()).toEqual(DEFAULT_ENGINE_SETTINGS);

    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };

    store.set('flagpro_backtest_engine_settings_v1', '{bad json');
    expect(loadEngineSettings()).toEqual(DEFAULT_ENGINE_SETTINGS);

    const custom: BacktestEngineSettings = {
      workerMode: 'manual',
      manualWorkers: 5,
      chunkDays: 30,
      interChunkCooldownMs: 300,
      warnBeforeUnload: false,
      autoOpenOnComplete: true,
    };
    saveEngineSettings(custom);
    expect(loadEngineSettings()).toEqual(custom);
  });

  it('shouldRecycleWorkerPool gates Node recycling on RSS threshold and 24-chunk cadence while keeping 8-chunk browser fallback', () => {
    // Low RSS in Node: skip chunk 8 and 16, recycle at chunk 24
    expect(shouldRecycleWorkerPool(8, 1200)).toBe(false);
    expect(shouldRecycleWorkerPool(16, 1500)).toBe(false);
    expect(shouldRecycleWorkerPool(24, 1500)).toBe(true);
    // High RSS in Node: recycle immediately regardless of chunk modulo
    expect(shouldRecycleWorkerPool(3, 3200)).toBe(true);
    // Browser (no RSS): keep conservative 8-chunk cadence
    expect(shouldRecycleWorkerPool(7, null)).toBe(false);
    expect(shouldRecycleWorkerPool(8, null)).toBe(true);
  });
});
