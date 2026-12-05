import { afterEach, describe, expect, it } from 'vitest';
import { CoverageInfo, StoredRunSummary } from '../backtest/backtestApi';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import { DEFAULT_RUNOFF_MS, DEFAULT_WARMUP_MS } from '../backtest/runSettings';
import {
  buildRunSpec,
  checkRunnable,
  defaultRunRange,
  formatEngineSummaryLabel,
  formatRunProgressBadge,
  isRunResumable,
  presetRunRange,
  resetEngineSettingsToRecommended,
  stepAccuracyWarning,
} from '../dashboard/backtestPanelLogic';
import { loadInitialSettings, loadStoredSettings } from '../store/useFlagProStore';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const DAY_MS = 86_400_000;
const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;

afterEach(() => {
  if (origLocalStorage === undefined) {
    delete (globalThis as Record<string, unknown>).localStorage;
  } else {
    (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  }
});

function makeEvenCoverage(firstMs: number, lastMs: number, barsPerWeekday = 1400): CoverageInfo {
  const days: CoverageInfo['days'] = [];
  let total = 0;
  const startDay = Math.floor(firstMs / DAY_MS) * DAY_MS;
  for (let d = startDay; d <= lastMs; d += DAY_MS) {
    const dow = new Date(d).getUTCDay();
    if (dow >= 1 && dow <= 5) {
      days.push({ day: new Date(d).toISOString().slice(0, 10), bars: barsPerWeekday });
      total += barsPerWeekday;
    }
  }
  return {
    symbol: 'XAUUSD',
    firstMs,
    lastMs,
    bars: total,
    days,
  };
}

describe('backtestPanelLogic', () => {
  it('defaultRunRange leaves warm-up before and run-off after', () => {
    const firstMs = Date.UTC(2026, 0, 1);
    const lastMs = firstMs + 180 * DAY_MS;
    const cov = makeEvenCoverage(firstMs, lastMs);
    const r = defaultRunRange(cov, Date.now());
    expect(r).not.toBeNull();
    expect(r!.fromMs).toBeGreaterThanOrEqual(firstMs + DEFAULT_WARMUP_MS);
    expect(r!.toMs).toBeLessThanOrEqual(lastMs + 60_000 - DEFAULT_RUNOFF_MS);
    expect(r!.toMs - r!.fromMs).toBe(60 * DAY_MS);
  });

  it('defaultRunRange is null when coverage is shorter than warm-up + 1 week + run-off', () => {
    const firstMs = Date.UTC(2026, 0, 1);
    const tooShortLastMs = firstMs + DEFAULT_WARMUP_MS + 5 * DAY_MS + DEFAULT_RUNOFF_MS;
    const cov = makeEvenCoverage(firstMs, tooShortLastMs);
    expect(defaultRunRange(cov, Date.now())).toBeNull();
  });

  it('stepAccuracyWarning: warns only for 5-minute step', () => {
    expect(stepAccuracyWarning(300)).toContain('⚠');
    expect(stepAccuracyWarning(60)).toBeNull();
  });

  it('presetRunRange computes 1y/2y/3y/all cleanly within warmup & runoff bounds', () => {
    const firstMs = Date.UTC(2023, 0, 1);
    const lastMs = firstMs + 850 * DAY_MS; // ~2.3 years total -> runnable ~2.1 years
    const cov = makeEvenCoverage(firstMs, lastMs);

    const r1y = presetRunRange(cov, '1y');
    expect(r1y).not.toBeNull();
    expect(r1y!.toMs - r1y!.fromMs).toBe(365 * DAY_MS);
    expect(r1y!.fromMs).toBeGreaterThanOrEqual(firstMs + DEFAULT_WARMUP_MS);
    expect(r1y!.toMs).toBeLessThanOrEqual(lastMs + 60_000 - DEFAULT_RUNOFF_MS);

    const r2y = presetRunRange(cov, '2y');
    expect(r2y).not.toBeNull();

    const r3y = presetRunRange(cov, '3y');
    expect(r3y).toBeNull();

    const rAll = presetRunRange(cov, 'all');
    expect(rAll).not.toBeNull();
    expect(rAll!.fromMs).toBeGreaterThanOrEqual(firstMs + DEFAULT_WARMUP_MS);
    expect(rAll!.toMs - rAll!.fromMs).toBeGreaterThan(700 * DAY_MS);
  });

  it('checkRunnable: no data', () => {
    const cov: CoverageInfo = { symbol: 'XAUUSD', firstMs: 0, lastMs: 0, bars: 0, days: [] };
    const spec = buildRunSpec({
      symbol: 'XAUUSD',
      fromMs: Date.UTC(2026, 3, 1),
      toMs: Date.UTC(2026, 4, 1),
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      pointSize: 0.01,
      digits: 2,
      base: DEFAULT_FLAGPRO_SETTINGS,
    });
    expect(checkRunnable({ cov, importRunning: false, spec, gapsAccepted: false })).toEqual({
      kind: 'no_data',
    });
  });

  it('checkRunnable: import running', () => {
    const firstMs = Date.UTC(2026, 0, 1);
    const cov = makeEvenCoverage(firstMs, firstMs + 200 * DAY_MS);
    const spec = buildRunSpec({
      symbol: 'XAUUSD',
      fromMs: firstMs + 70 * DAY_MS,
      toMs: firstMs + 100 * DAY_MS,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      pointSize: 0.01,
      digits: 2,
      base: DEFAULT_FLAGPRO_SETTINGS,
    });
    expect(checkRunnable({ cov, importRunning: true, spec, gapsAccepted: false })).toEqual({
      kind: 'import_running',
    });
  });

  it('checkRunnable: range needs data outside coverage', () => {
    const firstMs = Date.UTC(2026, 2, 1);
    const lastMs = Date.UTC(2026, 5, 1);
    const cov = makeEvenCoverage(firstMs, lastMs);
    // `fromMs` only 10 days after `firstMs` -> `fromMs - warmupMs < firstMs`
    const spec = buildRunSpec({
      symbol: 'XAUUSD',
      fromMs: firstMs + 10 * DAY_MS,
      toMs: firstMs + 30 * DAY_MS,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      pointSize: 0.01,
      digits: 2,
      base: DEFAULT_FLAGPRO_SETTINGS,
    });
    const blk = checkRunnable({ cov, importRunning: false, spec, gapsAccepted: false });
    expect(blk).toEqual({
      kind: 'range_outside_data',
      neededFromMs: spec.fromMs - DEFAULT_WARMUP_MS,
      neededToMs: spec.toMs + DEFAULT_RUNOFF_MS,
    });
  });

  it('checkRunnable: gaps block until accepted', () => {
    const firstMs = Date.UTC(2026, 0, 1);
    const lastMs = firstMs + 120 * DAY_MS;
    const cov = makeEvenCoverage(firstMs, lastMs);
    // Drop one weekday inside the range
    const targetDay = cov.days[45].day;
    cov.days = cov.days.filter((d) => d.day !== targetDay);

    const spec = buildRunSpec({
      symbol: 'XAUUSD',
      fromMs: firstMs + 60 * DAY_MS,
      toMs: firstMs + 90 * DAY_MS,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      pointSize: 0.01,
      digits: 2,
      base: DEFAULT_FLAGPRO_SETTINGS,
    });

    const blocked = checkRunnable({ cov, importRunning: false, spec, gapsAccepted: false });
    expect(blocked?.kind).toBe('gaps');
    if (blocked?.kind === 'gaps') {
      expect(blocked.gaps.some((g) => g.day === targetDay)).toBe(true);
    }

    expect(checkRunnable({ cov, importRunning: false, spec, gapsAccepted: true })).toBeNull();
  });

  it('buildRunSpec passes settings through buildBacktestSettings and sets defaults', () => {
    const spec = buildRunSpec({
      symbol: 'XAUUSD',
      fromMs: 1000,
      toMs: 2000,
      stepSec: 300,
      spreadPips: 1.0,
      htfAlignment: 'epoch',
      pointSize: 0.01,
      digits: 2,
      base: DEFAULT_FLAGPRO_SETTINGS,
    });
    expect(spec.settings.timeframes['1m'].showBoxes).toBe(true);
    expect(spec.warmupMs).toBe(DEFAULT_WARMUP_MS);
    expect(spec.runoffMs).toBe(DEFAULT_RUNOFF_MS);
    expect(spec.id).toMatch(/^run_XAUUSD_1000_/);
  });

  it('loadStoredSettings returns defaults when nothing is stored and merges new keys', () => {
    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };

    const empty = loadStoredSettings();
    expect(empty.estimatedSpreadPips).toBe(DEFAULT_FLAGPRO_SETTINGS.estimatedSpreadPips);
    expect(empty.zigzag).toEqual({
      mode: 'tv_standard',
      depth: 2,
      swingBars: 3,
      deviationPct: 0,
      deviationPoints: 0,
      backstep: 1,
      includeDevelopingLeg: true,
    });

    store.set(
      'pro_charts_flagpro_settings_v3',
      JSON.stringify({ estimatedSpreadPips: 2.3 }),
    );
    const loaded = loadStoredSettings();
    expect(loaded.estimatedSpreadPips).toBe(2.3);
    expect(loaded.timeframes['4h'].visibleRoles.dp).toBe(true);

    // One-time migration upgrades legacy default flagpro_swing -> tv_standard sensitive preset
    store.clear();
    store.set(
      'pro_charts_flagpro_settings_v3',
      JSON.stringify({
        zigzag: {
          mode: 'flagpro_swing',
          depth: 6,
          swingBars: 3,
          deviationPct: 0,
          deviationPoints: 0,
          backstep: 2,
          includeDevelopingLeg: true,
        },
      }),
    );
    const migrated = loadInitialSettings();
    expect(migrated.zigzag).toMatchObject({
      mode: 'tv_standard',
      depth: 2,
      deviationPct: 0,
      backstep: 1,
    });

    // Preserves deliberate custom ZigZag configuration when sensitive migration hasn't run yet
    store.clear();
    store.set('pro_charts_flagpro_mig_swing3_v1', '1');
    store.set(
      'pro_charts_flagpro_settings_v3',
      JSON.stringify({
        zigzag: {
          mode: 'tv_standard',
          depth: 12,
          swingBars: 3,
          deviationPct: 0.25,
          deviationPoints: 0,
          backstep: 3,
          includeDevelopingLeg: true,
        },
      }),
    );
    const custom = loadInitialSettings();
    expect(custom.zigzag).toMatchObject({
      mode: 'tv_standard',
      depth: 12,
      deviationPct: 0.25,
      backstep: 3,
    });
  });

  it('isRunResumable detects paused, errored, and crashed running jobs while ignoring completed or active-in-tab runs', () => {
    const baseRun: StoredRunSummary = {
      id: 'run_1',
      symbol: 'EURUSD',
      fromMs: Date.UTC(2026, 0, 1),
      toMs: Date.UTC(2026, 2, 1),
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 120,
      createdAtMs: 1,
      meta: {},
      status: 'paused',
      completedUntilMs: Date.UTC(2026, 1, 1),
      chunkDays: 14,
      chunksDone: 2,
      chunksTotal: 4,
      updatedAtMs: 2,
    };

    expect(isRunResumable(baseRun, null)).toBe(true);
    expect(isRunResumable(baseRun, 'run_1')).toBe(false);
    expect(isRunResumable({ ...baseRun, status: 'running' }, null)).toBe(true); // crashed/reloaded run
    expect(isRunResumable({ ...baseRun, status: 'error' }, null)).toBe(true);
    expect(isRunResumable({ ...baseRun, status: 'completed' }, null)).toBe(false);
  });

  it('formatRunProgressBadge, formatEngineSummaryLabel, and resetEngineSettingsToRecommended work cleanly', () => {
    const jan1 = Date.UTC(2026, 0, 1);
    const jan11 = Date.UTC(2026, 0, 11);
    const jan21 = Date.UTC(2026, 0, 21);
    const partial: StoredRunSummary = {
      id: 'r_p',
      symbol: 'EURUSD',
      fromMs: jan1,
      toMs: jan21,
      stepSec: 60,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 42,
      createdAtMs: 1,
      meta: {},
      status: 'paused',
      completedUntilMs: jan11,
      chunkDays: 10,
      chunksDone: 1,
      chunksTotal: 2,
      updatedAtMs: 2,
    };
    const badge = formatRunProgressBadge(partial);
    expect(badge).toContain('ناتمام');
    expect(badge).toContain('50%');
    expect(badge).toContain('2026-01-11');

    expect(formatRunProgressBadge({ ...partial, status: 'completed' })).toBe('کامل');
    expect(formatEngineSummaryLabel({ ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14 }, 8)).toContain('6 کارگر');
    expect(formatEngineSummaryLabel({ ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14 }, 8)).toContain('14 روز');
    expect(resetEngineSettingsToRecommended()).toEqual(DEFAULT_ENGINE_SETTINGS);
  });
});
