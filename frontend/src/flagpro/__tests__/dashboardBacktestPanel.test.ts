import { afterEach, describe, expect, it } from 'vitest';
import { CoverageInfo } from '../backtest/backtestApi';
import { DEFAULT_RUNOFF_MS, DEFAULT_WARMUP_MS } from '../backtest/runSettings';
import {
  buildRunSpec,
  checkRunnable,
  defaultRunRange,
  presetRunRange,
} from '../dashboard/backtestPanelLogic';
import { loadStoredSettings } from '../store/useFlagProStore';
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

    store.set(
      'pro_charts_flagpro_settings_v3',
      JSON.stringify({ estimatedSpreadPips: 2.3 }),
    );
    const loaded = loadStoredSettings();
    expect(loaded.estimatedSpreadPips).toBe(2.3);
    expect(loaded.timeframes['4h'].visibleRoles.dp).toBe(true);
  });
});
