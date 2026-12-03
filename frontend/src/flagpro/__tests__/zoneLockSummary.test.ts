import { describe, expect, it } from 'vitest';
import { ZoneLockSettings } from '../types';
import { describeZoneLockFa, ZONE_LOCK_APPLY_MODE_LABELS_FA } from '../ui/zoneLockSummary';
import { utcHourToIranLabel } from '../dashboard/backtestAnalyzer';
import { EXIT_MODEL_SHORT_LABELS } from '../dashboard/nodeTypeTable';

function lockWith(extra: Partial<ZoneLockSettings>): ZoneLockSettings {
  return {
    allowedTfs: ['M5', 'M15'],
    allowedHours: [7, 8, 9],
    side: 'BUY',
    selectedZoneKeys: ['a', 'b', 'c'],
    grouping: 'exact',
    exitModel: 'scale_out_be',
    appliedAtMs: 1,
    sourceLabel: 'رتبه #3',
    ...extra,
  } as ZoneLockSettings;
}

describe('describeZoneLockFa', () => {
  it('writes the zone count with Latin digits', () => {
    expect(describeZoneLockFa(lockWith({}))[0]).toBe('3 ناحیه');
  });

  it('says every zone when no zone key is selected', () => {
    expect(describeZoneLockFa(lockWith({ selectedZoneKeys: [] }))[0]).toBe('همه نواحی');
  });

  it('lists the timeframes', () => {
    expect(describeZoneLockFa(lockWith({}))[1]).toBe('تایم‌فریم: M5، M15');
  });

  it('writes three consecutive hours as one range in Iran time', () => {
    const line = describeZoneLockFa(lockWith({ allowedHours: [7, 8, 9] }))[2];
    expect(line).toBe(
      `ساعت (ایران): ${utcHourToIranLabel(7)} تا ${utcHourToIranLabel(9)}`,
    );
  });

  it('lists non-consecutive hours separated by a Persian comma', () => {
    const line = describeZoneLockFa(lockWith({ allowedHours: [2, 5, 9] }))[2];
    expect(line).toBe(
      `ساعت (ایران): ${utcHourToIranLabel(2)}، ${utcHourToIranLabel(5)}، ${utcHourToIranLabel(9)}`,
    );
  });

  it('names the side for BUY, SELL and ALL', () => {
    expect(describeZoneLockFa(lockWith({ side: 'BUY' }))[3]).toBe('جهت: فقط خرید');
    expect(describeZoneLockFa(lockWith({ side: 'SELL' }))[3]).toBe('جهت: فقط فروش');
    expect(describeZoneLockFa(lockWith({ side: 'ALL' }))[3]).toBe('جهت: خرید و فروش');
  });

  it('shows the exit model short label', () => {
    const line = describeZoneLockFa(lockWith({ exitModel: 'scale_out_be' }))[4];
    expect(line).toBe(`خروج: ${EXIT_MODEL_SHORT_LABELS.scale_out_be}`);
    expect(line).toContain('پلکانی ۶ پله');
  });

  it('shows the source label only when it is set', () => {
    const withSource = describeZoneLockFa(lockWith({ sourceLabel: 'رتبه #3' }));
    expect(withSource).toHaveLength(6);
    expect(withSource[5]).toBe('منبع: رتبه #3');

    const withoutSource = describeZoneLockFa(lockWith({ sourceLabel: undefined }));
    expect(withoutSource).toHaveLength(5);
  });

  it('states the apply mode on the last line when given (M-06)', () => {
    expect(ZONE_LOCK_APPLY_MODE_LABELS_FA).toEqual({ reset: 'پاک کردن قبلی‌ها', keep: 'نگه داشتن قبلی‌ها' });
    const keep = describeZoneLockFa(lockWith({}), 'keep');
    expect(keep).toHaveLength(7);
    expect(keep[6]).toBe('معامله‌های قبلی: نگه داشتن قبلی‌ها');
    expect(describeZoneLockFa(lockWith({}), 'reset')[6]).toBe('معامله‌های قبلی: پاک کردن قبلی‌ها');
  });
});
