import { describe, it, expect } from 'vitest';
import {
  buildValidationExecSig,
  resolveRunButtonState,
  ValidationExecSigParams,
} from '../dashboard/DashboardValidationTab';
import { DEFAULT_VALIDATION_LAB_CONFIG } from '../dashboard/validationLab';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { FixedMarketFilter } from '../dashboard/validationLab';
import { StopLossMode } from '../types';
// Source verification: load the real sources as raw text (Vite ?raw).
import tabSource from '../dashboard/DashboardValidationTab.tsx?raw';
// @ts-expect-error node types are not installed in the frontend tsconfig
import { readFileSync } from 'node:fs';
const cssSource = readFileSync(new URL('../dashboard/dashboard.css', import.meta.url), 'utf8');

const moneyCfg: DashboardMoneyConfig = {
  startingBalance: 10000,
  lotSize: 0.1,
  commissionPerLot: 7,
  pipValuePerStdLot: 10,
  minStopPips: 5,
  swapBuyPerLotPerNight: -2,
  swapSellPerLotPerNight: -2,
} as unknown as DashboardMoneyConfig;

const market: FixedMarketFilter = {
  allowedTfs: ['M5'],
  allowedHours: [],
  side: 'ALL',
  grouping: 'exact',
  slMode: 'atr_buffer' as StopLossMode,
  exitModel: 'scale_out_be',
};

const baseParams: ValidationExecSigParams = {
  config: { ...DEFAULT_VALIDATION_LAB_CONFIG },
  market,
  poolCount: 120,
  minTimeMs: 0,
  maxTimeMs: 1000,
  moneyCfg,
  excludeH4Plus: true,
};

describe('buildValidationExecSig', () => {
  it('trainDays change makes a different signature (dirty)', () => {
    const a = buildValidationExecSig(baseParams);
    const b = buildValidationExecSig({
      ...baseParams,
      config: { ...baseParams.config, trainDays: baseParams.config.trainDays + 1 },
    });
    expect(a).not.toBe(b);
  });

  it('slMode change makes a different signature (dirty)', () => {
    const a = buildValidationExecSig(baseParams);
    const b = buildValidationExecSig({
      ...baseParams,
      market: { ...market, slMode: 'fixed_pips' as StopLossMode },
    });
    expect(a).not.toBe(b);
  });

  it('sessionPresetId (allowedHours) change makes a different signature (dirty)', () => {
    const a = buildValidationExecSig(baseParams);
    const b = buildValidationExecSig({
      ...baseParams,
      market: { ...market, allowedHours: [7, 8] },
    });
    expect(a).not.toBe(b);
  });

  it('activeWfSeries change does NOT change the signature (not dirty)', () => {
    const a = buildValidationExecSig(baseParams);
    const b = buildValidationExecSig({
      ...baseParams,
      config: { ...baseParams.config, activeWfSeries: 'anchored' },
    });
    expect(a).toBe(b);
  });

  it('money / pool / time-range changes change the signature', () => {
    const a = buildValidationExecSig(baseParams);
    expect(
      buildValidationExecSig({ ...baseParams, moneyCfg: { ...moneyCfg, startingBalance: 20000 } })
    ).not.toBe(a);
    expect(buildValidationExecSig({ ...baseParams, poolCount: 121 })).not.toBe(a);
    expect(buildValidationExecSig({ ...baseParams, excludeH4Plus: false })).not.toBe(a);
    expect(buildValidationExecSig({ ...baseParams, minTimeMs: 5 })).not.toBe(a);
  });
});

describe('resolveRunButtonState', () => {
  const sig = 'sig-a';
  it('no previous run -> initial', () => {
    expect(resolveRunButtonState(null, sig, false)).toBe('initial');
  });
  it('same signature -> up_to_date', () => {
    expect(resolveRunButtonState(sig, sig, false)).toBe('up_to_date');
  });
  it('changed signature -> dirty', () => {
    expect(resolveRunButtonState(sig, 'sig-b', false)).toBe('dirty');
  });
  it('isRunning overrides to dirty-agnostic running state handled by caller (returns valid value)', () => {
    const s = resolveRunButtonState(sig, sig, true);
    expect(['initial', 'dirty', 'up_to_date']).toContain(s);
  });
});

describe('validation manual run UI (source verification)', () => {
  it('dashboard.css defines .fp-btn-dirty', () => {
    expect(cssSource).toMatch(/\.fp-btn-dirty/);
  });

  it('DashboardValidationTab has NO useEffect that auto-runs executeValidation', () => {
    // every useEffect body in the tab must not call executeValidation / runValidation
    const effectBlocks = tabSource.match(/useEffect\(\s*\(\)\s*=>\s*\{[\s\S]*?\n\s*\},\s*\[[^\]]*\]\s*\)/g) ?? [];
    for (const block of effectBlocks) {
      expect(block.includes('executeValidation')).toBe(false);
      expect(block.includes('runValidation(')).toBe(false);
    }
    // and the live-run effect with executeValidation timer is gone
    expect(tabSource).not.toMatch(/setTimeout\(executeValidation/);
  });

  it('run button wires resolveRunButtonState and fp-btn-dirty', () => {
    expect(tabSource).toContain('resolveRunButtonState');
    expect(tabSource).toContain('fp-btn-dirty');
    expect(tabSource).toContain('تنظیمات تغییر کرد');
    // V-08: results live on other subtabs, not "below" the button.
    expect(tabSource).toContain('نتیجهٔ فعلی مربوط به تنظیمات قبلی است');
  });
});
