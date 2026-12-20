import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';

const rawDashboardSources = import.meta.glob('../dashboard/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
import { CoverageInfo, StoredRunSummary } from '../backtest/backtestApi';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import { DEFAULT_RUNOFF_MS, DEFAULT_WARMUP_MS } from '../backtest/runSettings';
import {
  applyBacktestTimeframeConfigToSettings,
  applyStepSecToTimeframeConfig,
  buildPresetPayloadFromState,
  buildRunSpec,
  checkRunnable,
  defaultBacktestTimeframeConfig,
  defaultRunRange,
  deriveStepSecFromTimeframeConfig,
  extractPresetSettingsForApply,
  formatEngineSummaryLabel,
  formatRunProgressBadge,
  isRunResumable,
  loadBacktestTimeframeConfig,
  LS_BACKTEST_SETTINGS_KEY,
  presetRunRange,
  resetEngineSettingsToRecommended,
  resolveInstrumentPrecision,
  resolveRequestedSymbolOnRunLoad,
  saveBacktestTimeframeConfig,
  stepAccuracyWarning,
  toggleBacktestTimeframeField,
  findExternalRunningJobs,
  shouldPollStoredRuns,
  formatExternalRunSummary,
  isPartialCompletedRun,
} from '../dashboard/backtestPanelLogic';
import { BacktestGapsInlineBanner, BacktestPanel } from '../dashboard/BacktestPanel';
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

  it('stepAccuracyWarning: describes 5m+ pure mode for step 300 and is null for 60', () => {
    const note = stepAccuracyWarning(300);
    expect(note).not.toBeNull();
    expect(note).toContain('۵');
    expect(note).not.toContain('دقیق نیست');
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

  it('buildRunSpec enforces 5m+ exclusion of 1m on step 300 and enables 1m on step 60', () => {
    const baseWith4hOff = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    baseWith4hOff.timeframes['4h'].showBoxes = false;
    baseWith4hOff.timeframes['5m'].originIpSource = '1m';

    const spec300 = buildRunSpec({
      symbol: 'EURUSD',
      fromMs: 1000,
      toMs: 2000,
      stepSec: 300,
      spreadPips: 1.0,
      htfAlignment: 'epoch',
      pointSize: 0.00001,
      digits: 5,
      base: baseWith4hOff,
      respectTimeframeToggles: true,
    });
    expect(spec300.settings.timeframes['1m'].showBoxes).toBe(false);
    expect(spec300.settings.timeframes['1m'].useAsIndepPivot).toBe(false);
    expect(spec300.settings.timeframes['1m'].showMouth).toBe(false);
    expect(spec300.settings.timeframes['5m'].originIpSource).toBe('auto_htf');
    expect(spec300.settings.timeframes['4h'].showBoxes).toBe(false);
    expect(spec300.warmupMs).toBe(DEFAULT_WARMUP_MS);
    expect(spec300.runoffMs).toBe(DEFAULT_RUNOFF_MS);
    expect(spec300.id).toMatch(/^run_EURUSD_1000_/);

    const spec60 = buildRunSpec({
      symbol: 'EURUSD',
      fromMs: 1000,
      toMs: 2000,
      stepSec: 60,
      spreadPips: 1.0,
      htfAlignment: 'epoch',
      pointSize: 0.00001,
      digits: 5,
      base: DEFAULT_FLAGPRO_SETTINGS,
    });
    expect(spec60.settings.timeframes['1m'].showBoxes).toBe(true);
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

    expect(formatRunProgressBadge({ ...partial, status: 'completed', chunksDone: 2 })).toBe('کامل');
    expect(formatEngineSummaryLabel({ ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14 }, 8)).toContain('6 کارگر');
    expect(formatEngineSummaryLabel({ ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14 }, 8)).toContain('14 روز');
    expect(resetEngineSettingsToRecommended()).toEqual(DEFAULT_ENGINE_SETTINGS);
  });

  it('N-15: derives stepSec (60/300) directly from 1m showBoxes toggle without separate dropdown', () => {
    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };

    const liveBase = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    liveBase.timeframes['1m'].showBoxes = false;
    liveBase.timeframes['1m'].useAsIndepPivot = true;

    const initialCfg = defaultBacktestTimeframeConfig(liveBase);
    expect(initialCfg.tfs['1m'].showBoxes).toBe(true);
    expect(initialCfg.tfs['4h'].showBoxes).toBe(true);
    expect(liveBase.timeframes['1m'].showBoxes).toBe(false);
    expect(deriveStepSecFromTimeframeConfig(initialCfg)).toBe(60);

    // Unchecking 1m.showBoxes turns off all 1m flags and switches stepSec -> 300 / entryTimeframe -> 5m
    const off1m = toggleBacktestTimeframeField(initialCfg, '1m', 'showBoxes');
    expect(off1m.tfs['1m']).toEqual({
      showBoxes: false,
      useAsIndepPivot: false,
      showMouth: false,
    });
    expect(deriveStepSecFromTimeframeConfig(off1m)).toBe(300);

    const merged300 = applyBacktestTimeframeConfigToSettings(liveBase, off1m);
    expect(merged300.entryTimeframe).toBe('5m');
    expect(merged300.timeframes['1m'].showBoxes).toBe(false);
    expect(merged300.timeframes['5m'].showBoxes).toBe(true);

    const spec300 = buildRunSpec({
      symbol: 'EURUSD',
      fromMs: Date.UTC(2026, 0, 1),
      toMs: Date.UTC(2026, 1, 1),
      stepSec: deriveStepSecFromTimeframeConfig(off1m),
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      pointSize: 0.00001,
      digits: 5,
      base: merged300,
      respectTimeframeToggles: true,
    });
    expect(spec300.stepSec).toBe(300);
    expect(spec300.settings.entryTimeframe).toBe('5m');

    // Persisting & reloading honors 1m toggles even if legacy stepSec in localStorage disagrees
    saveBacktestTimeframeConfig({ ...off1m, stepSec: 60 });
    const loadedOff = loadBacktestTimeframeConfig(liveBase);
    expect(deriveStepSecFromTimeframeConfig(loadedOff)).toBe(300);
    expect(store.has(LS_BACKTEST_SETTINGS_KEY)).toBe(true);
    expect(store.has('pro_charts_flagpro_settings_v3')).toBe(false);

    // Checking 1m.showMouth (or showBoxes) brings 1m.showBoxes and stepSec=60 back
    const backOn = toggleBacktestTimeframeField(loadedOff, '1m', 'showMouth');
    expect(backOn.tfs['1m'].showBoxes).toBe(true);
    expect(backOn.tfs['1m'].showMouth).toBe(true);
    expect(deriveStepSecFromTimeframeConfig(backOn)).toBe(60);
    const merged60 = applyBacktestTimeframeConfigToSettings(liveBase, backOn);
    expect(merged60.entryTimeframe).toBe('1m');
  });

  it('resolveRequestedSymbolOnRunLoad keeps URL ?symbol=EURUSD when saved run belongs to XAUUSD', () => {
    expect(resolveRequestedSymbolOnRunLoad('EURUSD', 'XAUUSD')).toEqual({
      useLiveForSymbol: 'EURUSD',
    });
    expect(resolveRequestedSymbolOnRunLoad('EURUSD', 'eurusd')).toEqual({
      useLiveForSymbol: null,
    });
    expect(resolveRequestedSymbolOnRunLoad('', 'XAUUSD')).toEqual({
      useLiveForSymbol: null,
    });
  });

  it('BacktestPanel renders visible timeframe settings strip for 1W..1m without redundant entry dropdown or disabled 1m checkboxes', () => {
    const html = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'EURUSD',
        storedRuns: [],
        activeRunId: null,
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
      })
    );
    expect(html).toContain('data-testid="backtest-tf-settings"');
    expect(html).toContain('1W');
    expect(html).toContain('5m');
    expect(html).toContain('1m');
    expect(html).toContain('value="EURUSD"');
    expect(html).toContain('تایم ورود: ۱ دقیقه (1m+ کامل)');
    expect(html).not.toContain('تایم ورود و شبیه‌سازی');
    expect(html).not.toContain('دقیق نیست');
    const tfSection = html.slice(html.indexOf('data-testid="backtest-tf-settings"'));
    const tfCardEnd = tfSection.indexOf('شروع ورودها (UTC)');
    expect(tfSection.slice(0, tfCardEnd)).not.toContain('disabled=""');
  });

  it('N-14: BacktestGapsInlineBanner renders compactly without justify-between and sits above timeframe settings', () => {
    const html = renderToStaticMarkup(
      React.createElement(BacktestGapsInlineBanner, {
        gapsCount: 3,
        gapsAccepted: false,
        onChangeAccepted: () => {},
      }),
    );
    expect(html).toContain('data-testid="backtest-gaps-inline-banner"');
    expect(html).toContain('در بازه موردنیاز');
    expect(html).toContain('با همین داده اجرا شود');
    expect(html).toContain('inline-flex');
    expect(html).toContain('w-fit');
    expect(html).not.toContain('justify-between');

    const src = rawDashboardSources['../dashboard/BacktestPanel.tsx'];
    expect(src).toBeDefined();
    const bannerIdx = src.indexOf('BacktestGapsInlineBanner');
    const inlineRenderIdx = src.indexOf('<BacktestGapsInlineBanner');
    const tfIdx = src.indexOf('data-testid="backtest-tf-settings"');
    const startInputsIdx = src.indexOf('شروع ورودها (UTC)');
    expect(bannerIdx).toBeGreaterThan(-1);
    expect(inlineRenderIdx).toBeGreaterThan(-1);
    expect(tfIdx).toBeGreaterThan(inlineRenderIdx);
    expect(startInputsIdx).toBeGreaterThan(inlineRenderIdx);
    expect(src).not.toContain("blocker.kind === 'gaps'");
  });

  it('resolveInstrumentPrecision ignores stale snapshot precision from another symbol when switching symbols', () => {
    // Reproduces XAUUSD snapshot (0.01 / 2) still mounted right after switching BacktestPanel to EURUSD.
    expect(
      resolveInstrumentPrecision({
        symbol: 'EURUSD',
        defaultSymbol: 'EURUSD',
        knownSymbol: 'XAUUSD',
        knownPointSize: 0.01,
        knownDigits: 2,
      }),
    ).toEqual({ pointSize: 0.00001, digits: 5 });

    expect(
      resolveInstrumentPrecision({
        symbol: 'EURUSD',
        defaultSymbol: 'EURUSD',
        knownSymbol: 'EURUSD',
        knownPointSize: 0.0001,
        knownDigits: 4,
      }),
    ).toEqual({ pointSize: 0.0001, digits: 4 });

    expect(
      resolveInstrumentPrecision({
        symbol: 'USDJPY',
        defaultSymbol: 'USDJPY',
        knownSymbol: 'EURUSD',
        knownPointSize: 0.00001,
        knownDigits: 5,
      }),
    ).toEqual({ pointSize: 0.001, digits: 3 });

    const html = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'EURUSD',
        knownSymbol: 'XAUUSD',
        knownPointSize: 0.01,
        knownDigits: 2,
        storedRuns: [],
        activeRunId: null,
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
      }),
    );
    expect(html).toMatch(/aria-label="اندازه پوینت"[^>]*value="0\.00001"/);
    expect(html).toMatch(/aria-label="اعشار قیمت"[^>]*value="5"/);
    expect(html).not.toMatch(/aria-label="اندازه پوینت"[^>]*value="0\.01"/);

    const appSrc = rawDashboardSources['../dashboard/FlagProDashboardApp.tsx'];
    expect(appSrc).toBeDefined();
    expect(appSrc).toContain('knownSymbol={snapshot?.symbol}');
  });

  it('tracks external/CLI running backtests, polls stored runs automatically, and renders a live background banner', () => {
    const runningRun: StoredRunSummary = {
      id: 'run_EURUSD_1_2',
      symbol: 'EURUSD',
      fromMs: Date.UTC(2025, 10, 27),
      toMs: Date.UTC(2026, 10, 27),
      stepSec: 300,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 145,
      createdAtMs: 1000,
      meta: {},
      status: 'running',
      completedUntilMs: Date.UTC(2025, 11, 25),
      chunkDays: 14,
      chunksDone: 2,
      chunksTotal: 27,
      updatedAtMs: 2000,
    };
    const doneRun: StoredRunSummary = { ...runningRun, id: 'run_done', status: 'completed', chunksDone: 27 };

    expect(findExternalRunningJobs([runningRun, doneRun], null).map((r) => r.id)).toEqual(['run_EURUSD_1_2']);
    expect(findExternalRunningJobs([runningRun, doneRun], 'run_EURUSD_1_2')).toEqual([]);

    expect(shouldPollStoredRuns('backtest', [doneRun], null)).toBe(true);
    expect(shouldPollStoredRuns('analyzer', [runningRun, doneRun], null)).toBe(true);
    expect(shouldPollStoredRuns('analyzer', [doneRun], null)).toBe(false);
    expect(shouldPollStoredRuns('analyzer', [runningRun], 'run_EURUSD_1_2')).toBe(false);

    const summary = formatExternalRunSummary(runningRun);
    expect(summary).toContain('EURUSD');
    expect(summary).toContain('2/27');
    expect(summary).toContain('145');

    const html = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'XAUUSD',
        storedRuns: [runningRun, doneRun],
        activeRunId: null,
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
      }),
    );
    expect(html).toContain('data-testid="external-backtest-banner"');
    expect(html).toContain('در حال اجرا در پس‌زمینه');
    expect(html).toContain('2/27');

    const appSrc = rawDashboardSources['../dashboard/FlagProDashboardApp.tsx'];
    expect(appSrc).toContain('shouldPollStoredRuns');
  });

  it('marks early-finalized or chunk-incomplete completed runs as partial in badge and table', () => {
    const partialCompleted: StoredRunSummary = {
      id: 'run_partial',
      symbol: 'EURUSD',
      fromMs: Date.UTC(2025, 10, 27),
      toMs: Date.UTC(2026, 10, 12),
      stepSec: 300,
      spreadPips: 0.8,
      htfAlignment: 'ny_close',
      tradesCount: 387,
      createdAtMs: 1000,
      meta: { partial: true, originalChunksTotal: 27, finalizedChunksDone: 25 },
      status: 'completed',
      completedUntilMs: Date.UTC(2026, 10, 12),
      chunkDays: 14,
      chunksDone: 25,
      chunksTotal: 25,
    };
    const mismatchChunks: StoredRunSummary = {
      ...partialCompleted,
      id: 'run_mismatch',
      meta: {},
      chunksDone: 2,
      chunksTotal: 25,
    };
    const cleanDone: StoredRunSummary = {
      ...partialCompleted,
      id: 'run_clean',
      meta: {},
      chunksDone: 25,
      chunksTotal: 25,
    };

    expect(isPartialCompletedRun(partialCompleted)).toBe(true);
    expect(isPartialCompletedRun(mismatchChunks)).toBe(true);
    expect(isPartialCompletedRun(cleanDone)).toBe(false);

    expect(formatRunProgressBadge(partialCompleted)).toContain('ناقص');
    expect(formatRunProgressBadge(mismatchChunks)).toContain('ناقص');
    expect(formatRunProgressBadge(cleanDone)).toBe('کامل');

    const html = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'EURUSD',
        storedRuns: [partialCompleted],
        activeRunId: null,
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
      }),
    );
    expect(html).toContain('ناقص');
    expect(html).toContain('fp-badge-warn');
  });

  describe('N-20 BacktestPanel run vs data sub-tabs', () => {
    it('renders run sub-tab by default with symbol controls, presets, tf settings, and stored runs without download form', () => {
      const html = renderToStaticMarkup(
        React.createElement(BacktestPanel, {
          defaultSymbol: 'EURUSD',
          storedRuns: [],
          activeRunId: null,
          onSelectRun: () => {},
          onRunsChanged: async () => {},
          onNotify: () => {},
        }),
      );
      expect(html).toContain('role="tablist"');
      expect(html).toContain('data-testid="backtest-tf-settings"');
      expect(html).toContain('data-testid="backtest-presets-bar"');
      expect(html).toContain('value="EURUSD"');
      expect(html).toContain('اجراهای بک‌تست ذخیره‌شده');
      expect(html).not.toContain('شروع واردکردن تاریخچه');
      expect(html).not.toContain('پراکسی اختیاری');
    });

    it('renders data sub-tab with import form and coverage when initialSubTab is data, hiding run settings and stored runs', () => {
      const html = renderToStaticMarkup(
        React.createElement(BacktestPanel, {
          defaultSymbol: 'EURUSD',
          storedRuns: [],
          activeRunId: null,
          initialSubTab: 'data',
          onSelectRun: () => {},
          onRunsChanged: async () => {},
          onNotify: () => {},
        }),
      );
      expect(html).toContain('شروع واردکردن تاریخچه');
      expect(html).toContain('پوشش داده مخزن بک‌تست');
      expect(html).not.toContain('data-testid="backtest-tf-settings"');
      expect(html).not.toContain('اجراهای بک‌تست ذخیره‌شده');
    });
  });

  it('BacktestPanel resumes chunked runs using includeTrades: false and activates live running state before awaiting getRun', () => {
    const src = rawDashboardSources['../dashboard/BacktestPanel.tsx'];
    expect(src).toBeDefined();
    const startFnIdx = src.indexOf('const handleStartRun');
    const getRunIdx = src.indexOf('backtestApi.getRun(resumeRun.id', startFnIdx);
    const setRunningIdx = src.indexOf('setRunningBacktest(true)', startFnIdx);
    expect(startFnIdx).toBeGreaterThan(-1);
    expect(getRunIdx).toBeGreaterThan(-1);
    expect(setRunningIdx).toBeGreaterThan(-1);
    expect(setRunningIdx).toBeLessThan(getRunIdx);
    expect(src).toContain('includeTrades: false');
  });

  it('presets round-trip runFromDate, runToDate, and symbol without overwriting dates on apply', () => {
    const btCfg = defaultBacktestTimeframeConfig(DEFAULT_FLAGPRO_SETTINGS, 60);
    const payload = buildPresetPayloadFromState({
      name: 'تست طلا ۲۰۲۵',
      symbol: 'XAUUSD',
      spreadPips: 1.2,
      htfAlignment: 'ny_close',
      btTfConfig: btCfg,
      baseSettings: DEFAULT_FLAGPRO_SETTINGS,
      runFromDate: '2025-01-01',
      runToDate: '2025-12-31',
    });
    expect(payload.config.runFromDate).toBe('2025-01-01');
    expect(payload.config.runToDate).toBe('2025-12-31');

    const applied = extractPresetSettingsForApply({
      id: 'p1',
      name: payload.name,
      description: payload.description ?? '',
      symbol: payload.symbol ?? '',
      stepSec: payload.step_sec,
      spreadPips: payload.spread_pips,
      htfAlignment: payload.htf_alignment,
      config: payload.config,
      createdAtMs: 1,
      updatedAtMs: 1,
    });
    expect(applied.symbol).toBe('XAUUSD');
    expect(applied.runFromDate).toBe('2025-01-01');
    expect(applied.runToDate).toBe('2025-12-31');
    expect(applied.spreadPips).toBe(1.2);
  });
});
