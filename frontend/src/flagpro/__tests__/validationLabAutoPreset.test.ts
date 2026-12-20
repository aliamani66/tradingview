import { describe, it, expect } from 'vitest';
import {
  buildAutoValidationConfig,
  DEFAULT_VALIDATION_LAB_CONFIG,
  ValidationPresetLevel,
} from '../dashboard/validationLab';
// Source verification: load the real sources as raw text (Vite ?raw).
import tabSource from '../dashboard/DashboardValidationTab.tsx?raw';
// vitest strips CSS imports to '' even with ?raw, so read the file; no node types in this tsconfig.
// @ts-expect-error node types are not installed in the frontend tsconfig
import { readFileSync } from 'node:fs';
const cssSource = readFileSync(new URL('../dashboard/dashboard.css', import.meta.url), 'utf8');
const DAY = 86_400_000;
const T0 = Date.UTC(2024, 0, 1);
const span = (days: number, poolCount: number, level?: ValidationPresetLevel) => ({
  minTimeMs: T0,
  maxTimeMs: T0 + days * DAY,
  poolCount,
  level,
});

describe('buildAutoValidationConfig', () => {
  it('short backtest (10 days, 60 trades): small train window, step >= 1', () => {
    const c = buildAutoValidationConfig(span(10, 60));
    expect(c.trainDays).toBeLessThan(10);
    expect(c.stepDays).toBeGreaterThanOrEqual(1);
    expect(c.kFolds).toBe(3);
  });

  it('one-year backtest (365 days, 2000 trades): bigger train window (90 < trainDays <= 180) and 5 folds', () => {
    const c = buildAutoValidationConfig(span(365, 2000));
    expect(c.trainDays).toBeGreaterThan(buildAutoValidationConfig(span(10, 60)).trainDays);
    expect(c.trainDays).toBeGreaterThan(90);
    expect(c.trainDays).toBeLessThanOrEqual(180);
    expect(c.kFolds).toBe(5);
  });

  it('strict > balanced > relaxed', () => {
    const p = span(120, 900);
    const s = buildAutoValidationConfig({ ...p, level: 'strict' });
    const b = buildAutoValidationConfig(p);
    const r = buildAutoValidationConfig({ ...p, level: 'relaxed' });
    expect(s.minTrainPf).toBeGreaterThan(b.minTrainPf);
    expect(b.minTrainPf).toBeGreaterThan(r.minTrainPf);
    expect(s.stableMinSelectPct).toBeGreaterThan(b.stableMinSelectPct);
    expect(b.stableMinSelectPct).toBeGreaterThan(r.stableMinSelectPct);
    expect(s.stableMinOosTrades).toBeGreaterThan(r.stableMinOosTrades);
  });

  it('keeps the non-tuning choices of base (test kind, grouping, series)', () => {
    const c = buildAutoValidationConfig({
      ...span(10, 60),
      base: { ...DEFAULT_VALIDATION_LAB_CONFIG, testKind: 'purged_kfold', grouping: 'role_family' },
    });
    expect(c.testKind).toBe('purged_kfold');
    expect(c.grouping).toBe('role_family');
    expect(c.activeWfSeries).toBe(DEFAULT_VALIDATION_LAB_CONFIG.activeWfSeries);
  });
});

describe('validation tab UI (source verification)', () => {
  it('dashboard.css lights up active secondary buttons', () => {
    const css = cssSource;
    expect(cssSource).toMatch(/\.fp-btn-secondary\[data-active='true'\]/);
  });

  it('DashboardValidationTab has the auto-setup button and collapsed technical drawer by default, and NO auto-run on config change (V-07/A-04)', () => {
    const src = tabSource;
    expect(src).toContain('buildAutoValidationConfig');
    expect(src).toContain('تنظیم خودکار');
    // A-04: technical drawer starts closed and can be toggled on demand
    expect(src).toContain('showTechnicalDrawer');
    expect(src).not.toMatch(/showAdvanced/);
    // No effect may auto-start the validation computation.
    expect(src).not.toMatch(/setTimeout\(executeValidation/);
    // Dirty-state logic is wired.
    expect(src).toContain('resolveRunButtonState');
    expect(src).toContain('fp-btn-dirty');
  });
});
