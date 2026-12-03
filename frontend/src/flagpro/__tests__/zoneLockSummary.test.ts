import { describe, expect, it } from 'vitest';
import { FlagBoxItem, SimulatedTradeSetup, ZoneFilterRule, ZoneLockSettings } from '../types';
import {
  buildZoneLockSummaryModel,
  collectAvailableBoxChoices,
  describeZoneLockFa,
  extractZoneLockRules,
  removeZoneLockRule,
  upsertZoneLockRule,
  ZONE_LOCK_APPLY_MODE_LABELS_FA,
} from '../ui/zoneLockSummary';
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

  it('lists each rule on its own line when multiple isolated rules are locked', () => {
    const multi = lockWith({
      rules: [
        {
          id: 'r1',
          label: 'کم‌ریسک #1',
          allowedTfs: ['M5'],
          allowedHours: [7, 8, 9],
          side: 'BUY',
          selectedZoneKeys: ['M5 ▲ Origin(H1)'],
          grouping: 'exact',
        },
        {
          id: 'r2',
          label: 'پرریسک #2',
          allowedTfs: ['M1'],
          allowedHours: [14, 15],
          side: 'SELL',
          selectedZoneKeys: ['M1 ▼ Flag', 'M1 ▼ LS(H1)'],
          grouping: 'exact',
        },
      ],
      sourceLabel: '۲ ردیف (کم‌ریسک #1 + پرریسک #2)',
    });
    const lines = describeZoneLockFa(multi);
    expect(lines[0]).toContain('کم‌ریسک #1: 1 ناحیه · M5');
    expect(lines[0]).toContain(`${utcHourToIranLabel(7)} تا ${utcHourToIranLabel(9)}`);
    expect(lines[0]).toContain('فقط خرید');
    expect(lines[1]).toContain('پرریسک #2: 2 ناحیه · M1');
    expect(lines[1]).toContain(`${utcHourToIranLabel(14)}، ${utcHourToIranLabel(15)}`);
    expect(lines[1]).toContain('فقط فروش');
    expect(lines[2]).toContain('خروج:');
    expect(lines[3]).toBe('منبع: ۲ ردیف (کم‌ریسک #1 + پرریسک #2)');
  });
});

describe('indicator direct zone-lock rules editor helpers', () => {
  it('extracts editable rules from null, legacy flat lock, and multi-rule lock', () => {
    expect(extractZoneLockRules(null)).toEqual([]);

    const flat = lockWith({
      allowedTfs: ['M5'],
      allowedHours: [8, 9, 10],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
      sourceLabel: 'دستی',
    });
    const extractedFlat = extractZoneLockRules(flat);
    expect(extractedFlat).toHaveLength(1);
    expect(extractedFlat[0].allowedTfs).toEqual(['M5']);
    expect(extractedFlat[0].allowedHours).toEqual([8, 9, 10]);
    expect(extractedFlat[0].selectedZoneKeys).toEqual(['M5 ▲ Origin(H1)']);

    const withRules = lockWith({
      rules: [
        {
          id: 'r1',
          label: 'قانون ۱',
          allowedTfs: ['M1'],
          allowedHours: [14],
          side: 'SELL',
          selectedZoneKeys: ['M1 ▼ Flag'],
          grouping: 'exact',
        },
      ],
    });
    expect(extractZoneLockRules(withRules)).toHaveLength(1);
    expect(extractZoneLockRules(withRules)[0].id).toBe('r1');
  });

  it('upserts and removes rules independently without losing existing exitModel or leaking hours', () => {
    const r1: ZoneFilterRule = {
      id: 'ind-1',
      label: 'اوریجین صبح',
      allowedTfs: ['M5'],
      allowedHours: [7, 8, 9],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
      grouping: 'exact',
    };
    const r2: ZoneFilterRule = {
      id: 'ind-2',
      label: 'فلگ عصر',
      allowedTfs: ['M1'],
      allowedHours: [14, 15],
      side: 'SELL',
      selectedZoneKeys: ['M1 ▼ Flag'],
      grouping: 'exact',
    };

    const first = upsertZoneLockRule(null, r1, 1000);
    expect(first).not.toBeNull();
    expect(first!.rules).toHaveLength(1);
    expect(first!.allowedHours).toEqual([7, 8, 9]);
    expect(first!.exitModel).toBe('scale_out_be');

    const second = upsertZoneLockRule(first, r2, 2000);
    expect(second!.rules).toHaveLength(2);
    expect(second!.rules![0].allowedHours).toEqual([7, 8, 9]);
    expect(second!.rules![0].side).toBe('BUY');
    expect(second!.rules![1].allowedHours).toEqual([14, 15]);
    expect(second!.rules![1].side).toBe('SELL');

    // Update r1 in place
    const updatedR1: ZoneFilterRule = { ...r1, allowedHours: [8, 9] };
    const edited = upsertZoneLockRule(second, updatedR1, 3000);
    expect(edited!.rules).toHaveLength(2);
    expect(edited!.rules![0].allowedHours).toEqual([8, 9]);
    expect(edited!.rules![1].allowedHours).toEqual([14, 15]);

    // Removing r1 leaves only r2; removing r2 yields null
    const afterDel1 = removeZoneLockRule(edited, 'ind-1', 4000);
    expect(afterDel1!.rules).toHaveLength(1);
    expect(afterDel1!.rules![0].id).toBe('ind-2');
    expect(afterDel1!.allowedHours).toEqual([14, 15]);

    expect(removeZoneLockRule(afterDel1, 'ind-2', 5000)).toBeNull();
  });

  it('collects real chart boxes & role families filtered by selected TF and side', () => {
    const boxes = [
      { tfTag: 'M5', isBullish: true, conciseRoleTag: '▲ Origin(H1)', nodeTypeKey: 'M5 ▲ Origin(H1)', identity: { isBullish: true, roles: ['Origin'] } },
      { tfTag: 'M5', isBullish: true, conciseRoleTag: '▲ Origin(H1)', nodeTypeKey: 'M5 ▲ Origin(H1)', identity: { isBullish: true, roles: ['Origin'] } },
      { tfTag: 'M1', isBullish: false, conciseRoleTag: '▼ Flag', nodeTypeKey: 'M1 ▼ Flag', identity: { isBullish: false, roles: [] } },
    ] as unknown as FlagBoxItem[];
    const evaluatedTrades = [
      { tfTag: 'M5', isBuy: true, conciseRole: '▲ Origin(H1)', nodeTypeKey: 'M5 ▲ Origin(H1)', identity: { roles: ['Origin'] } },
      { tfTag: 'M1', isBuy: false, conciseRole: '▼ Flag', nodeTypeKey: 'M1 ▼ Flag', identity: { roles: [] } },
    ] as unknown as SimulatedTradeSetup[];

    const exactM5Buy = collectAvailableBoxChoices({
      boxes,
      evaluatedTrades,
      allowedTfs: ['M5'],
      side: 'BUY',
      grouping: 'exact',
    });
    expect(exactM5Buy).toEqual([{ key: 'M5 ▲ Origin(H1)', count: 2, tradeCount: 1 }]);

    const famM5All = collectAvailableBoxChoices({
      boxes,
      evaluatedTrades,
      allowedTfs: ['M5'],
      side: 'ALL',
      grouping: 'role_family',
    });
    expect(famM5All.some((c) => c.key === 'Origin' && c.count === 2 && c.tradeCount === 1)).toBe(true);
    expect(famM5All.some((c) => c.key === 'Swap')).toBe(true);
  });

  it('uses passed fallback exitModel instead of hardcoded scale_out_be and builds per-rule summary badges', () => {
    const rule: ZoneFilterRule = {
      id: 'r-custom',
      label: 'استراتژی ۱',
      allowedTfs: ['M5'],
      allowedHours: [8],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
      grouping: 'exact',
      slMode: 'fixed_pips',
      exitModel: 'fixed_2r',
    };
    const lock = upsertZoneLockRule(null, rule, 1000, 'fixed_4r');
    expect(lock).not.toBeNull();
    expect(lock!.exitModel).toBe('fixed_4r');

    const model = buildZoneLockSummaryModel(lock!, 'fixed_4r');
    expect(model.rules).toHaveLength(1);
    expect(model.rules[0].slLabel).toContain('SL');
    expect(model.rules[0].exitLabel).toBe(EXIT_MODEL_SHORT_LABELS.fixed_2r);
    // Single-rule describeZoneLockFa also displays the rule label and per-rule SL mode
    expect(model.lines[0]).toContain('استراتژی ۱');
    expect(model.lines[0]).toContain('SL:');
  });

  it('buildZoneLockFromRules leaves top-level selectedZoneKeys empty when any rule allows all zones', () => {
    const rSpecific: ZoneFilterRule = {
      id: 'r-spec',
      allowedTfs: ['M5'],
      allowedHours: [8],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H4)'],
      grouping: 'exact',
    };
    const rAll: ZoneFilterRule = {
      id: 'r-all',
      allowedTfs: ['M1'],
      allowedHours: [14],
      side: 'SELL',
      selectedZoneKeys: [],
      grouping: 'exact',
    };
    const l1 = upsertZoneLockRule(null, rSpecific, 1000);
    const l2 = upsertZoneLockRule(l1, rAll, 2000)!;
    expect(l2.selectedZoneKeys).toEqual([]);
  });
});
