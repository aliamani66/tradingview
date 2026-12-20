import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CoverageInfo, mapPreset } from '../backtest/backtestApi';
import { DEFAULT_RUNOFF_MS, DEFAULT_WARMUP_MS } from '../backtest/runSettings';
import {
  buildPresetPayloadFromState,
  defaultBacktestTimeframeConfig,
  extractPresetSettingsForApply,
  resolveHeadlessDateRange,
  toggleBacktestTimeframeField,
} from '../dashboard/backtestPanelLogic';
import { BacktestPanel } from '../dashboard/BacktestPanel';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const DAY_MS = 86_400_000;

function makeCoverage(firstMs: number, lastMs: number): CoverageInfo {
  const days: CoverageInfo['days'] = [];
  let bars = 0;
  for (let d = firstMs; d <= lastMs; d += DAY_MS) {
    const dow = new Date(d).getUTCDay();
    if (dow >= 1 && dow <= 5) {
      days.push({ day: new Date(d).toISOString().slice(0, 10), bars: 1440 });
      bars += 1440;
    }
  }
  return { symbol: 'XAUUSD', firstMs, lastMs, bars, days };
}

describe('N-17 backtest presets & headless date range helpers', () => {
  it('buildPresetPayloadFromState and extractPresetSettingsForApply round-trip 5m and 1m settings', () => {
    const base = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    base.slFixedPips = 4.5;
    let btTf = defaultBacktestTimeframeConfig(base, 60);
    // Disable 1m boxes -> switches derived stepSec to 300 (5m+ mode)
    btTf = toggleBacktestTimeframeField(btTf, '1m', 'showBoxes');

    const payload = buildPresetPayloadFromState({
      name: '  طلا ۵ دقیقه  ',
      description: 'تست بدون ۱ دقیقه',
      symbol: 'xauusd',
      spreadPips: 1.1,
      htfAlignment: 'epoch',
      btTfConfig: btTf,
      baseSettings: base,
    });

    expect(payload.name).toBe('طلا ۵ دقیقه');
    expect(payload.symbol).toBe('XAUUSD');
    expect(payload.step_sec).toBe(300);
    expect(payload.spread_pips).toBe(1.1);
    expect(payload.htf_alignment).toBe('epoch');
    expect(payload.config.settings.entryTimeframe).toBe('5m');
    expect(payload.config.settings.slFixedPips).toBe(4.5);

    const mapped = mapPreset({
      id: 'preset_1',
      name: payload.name,
      description: payload.description,
      symbol: payload.symbol,
      step_sec: payload.step_sec,
      spread_pips: payload.spread_pips,
      htf_alignment: payload.htf_alignment,
      config: payload.config,
      created_at_ms: 1000,
      updated_at_ms: 2000,
    });

    const applied = extractPresetSettingsForApply(mapped);
    expect(applied.stepSec).toBe(300);
    expect(applied.spreadPips).toBe(1.1);
    expect(applied.htfAlignment).toBe('epoch');
    expect(applied.symbol).toBe('XAUUSD');
    expect(applied.btTfConfig.tfs['1m'].showBoxes).toBe(false);
    expect(applied.baseSettings.entryTimeframe).toBe('5m');
    expect(applied.baseSettings.slFixedPips).toBe(4.5);
  });

  it('resolveHeadlessDateRange supports explicit dates, range presets, and default 2m range', () => {
    const firstMs = Date.UTC(2025, 0, 1);
    const lastMs = firstMs + 430 * DAY_MS;
    const cov = makeCoverage(firstMs, lastMs);

    const explicit = resolveHeadlessDateRange({
      cov,
      fromDate: '2025-06-01',
      toDate: '2025-09-01',
    });
    expect(explicit).toEqual({
      fromMs: Date.UTC(2025, 5, 1),
      toMs: Date.UTC(2025, 8, 1),
    });

    const yearly = resolveHeadlessDateRange({ cov, rangePreset: '1y' });
    expect(yearly.toMs - yearly.fromMs).toBe(365 * DAY_MS);
    expect(yearly.fromMs).toBeGreaterThanOrEqual(firstMs + DEFAULT_WARMUP_MS);
    expect(yearly.toMs).toBeLessThanOrEqual(lastMs + 60_000 - DEFAULT_RUNOFF_MS);

    const defRange = resolveHeadlessDateRange({ cov });
    expect(defRange.toMs - defRange.fromMs).toBe(60 * DAY_MS);

    expect(() =>
      resolveHeadlessDateRange({ cov, fromDate: '2025-09-01', toDate: '2025-06-01' }),
    ).toThrow();
  });

  it('BacktestPanel renders preset bar with save and select controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'XAUUSD',
        storedRuns: [],
        activeRunId: null,
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
      }),
    );
    expect(html).toContain('data-testid="backtest-presets-bar"');
    expect(html).toContain('پریست تنظیمات');
    expect(html).toContain('ذخیره پریست');
  });
});
