import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  SimulatedTradeSetup,
  ZoneFilterFields,
  ZoneLockSettings,
} from '../types';
import {
  buildZoneLockFromSelection,
  normalizeZoneLock,
  tradeAllowedByZoneLock,
  tradesToInspectForBox,
  tradeMatchesZoneFilter,
} from '../engine/zoneLock';
import { nodeGroupKeyOf } from '../dashboard/nodeTypeTable';
import { mergeLoadedSettings, useFlagProStore } from '../store/useFlagProStore';

function setup(extra: Partial<SimulatedTradeSetup>): SimulatedTradeSetup {
  return {
    tfTag: 'M5',
    isBuy: true,
    entryTimeMs: Date.UTC(2026, 0, 5, 10, 30),
    nodeTypeKey: 'M5 Origin(H4) BU',
    conciseRole: 'Origin',
    ...extra,
  } as SimulatedTradeSetup;
}

const BASE_FILTER: ZoneFilterFields = {
  allowedTfs: ['M5'],
  allowedHours: [10],
  side: 'ALL',
  selectedZoneKeys: [],
  grouping: 'exact',
};

const VALID_LOCK: ZoneLockSettings = {
  ...BASE_FILTER,
  exitModel: 'scale_25_tp1_75_tp2',
  appliedAtMs: 1700000000000,
  sourceLabel: 'test run',
};

describe('tradeMatchesZoneFilter', () => {
  it('matches a trade that fits the base filter', () => {
    expect(tradeMatchesZoneFilter(setup({}), BASE_FILTER)).toBe(true);
  });

  it('rejects a trade whose TF is not allowed', () => {
    expect(
      tradeMatchesZoneFilter(setup({}), { ...BASE_FILTER, allowedTfs: ['M15'] })
    ).toBe(false);
  });

  it('rejects a trade whose entry hour is not allowed', () => {
    expect(
      tradeMatchesZoneFilter(setup({}), { ...BASE_FILTER, allowedHours: [11] })
    ).toBe(false);
  });

  it('filters by side', () => {
    expect(
      tradeMatchesZoneFilter(setup({ isBuy: true }), { ...BASE_FILTER, side: 'SELL' })
    ).toBe(false);
    expect(
      tradeMatchesZoneFilter(setup({ isBuy: true }), { ...BASE_FILTER, side: 'BUY' })
    ).toBe(true);
  });

  it('matches the exact node type key when it is selected', () => {
    expect(
      tradeMatchesZoneFilter(setup({}), {
        ...BASE_FILTER,
        selectedZoneKeys: ['M5 Origin(H4) BU'],
      })
    ).toBe(true);
    expect(
      tradeMatchesZoneFilter(setup({}), {
        ...BASE_FILTER,
        selectedZoneKeys: ['M5 DP BU'],
      })
    ).toBe(false);
  });

  it('matches a grouped key when grouping is tf_role_family', () => {
    const s = setup({});
    expect(
      tradeMatchesZoneFilter(s, {
        ...BASE_FILTER,
        grouping: 'tf_role_family',
        selectedZoneKeys: [nodeGroupKeyOf(s, 'tf_role_family')],
      })
    ).toBe(true);
  });

  it('treats an empty tfTag as M5 like the dashboard always did', () => {
    expect(tradeMatchesZoneFilter(setup({ tfTag: '' }), BASE_FILTER)).toBe(true);
  });
});

describe('tradeAllowedByZoneLock', () => {
  it('allows every trade when there is no lock', () => {
    expect(tradeAllowedByZoneLock(setup({}), null)).toBe(true);
    expect(tradeAllowedByZoneLock(setup({}), undefined)).toBe(true);
  });

  it('blocks a trade that the lock does not allow', () => {
    expect(
      tradeAllowedByZoneLock(setup({}), { ...VALID_LOCK, allowedTfs: ['H1'] })
    ).toBe(false);
  });
});

describe('normalizeZoneLock', () => {
  it('returns null for anything that is not a complete lock object', () => {
    expect(normalizeZoneLock(null)).toBeNull();
    expect(normalizeZoneLock(undefined)).toBeNull();
    expect(normalizeZoneLock('x')).toBeNull();
    expect(normalizeZoneLock({})).toBeNull();
    expect(normalizeZoneLock({ allowedTfs: 'M5' })).toBeNull();
  });

  it('returns a copy of a valid lock', () => {
    const out = normalizeZoneLock(VALID_LOCK);
    expect(out).toEqual(VALID_LOCK);
    expect(out).not.toBe(VALID_LOCK);
  });

  it('rejects an unknown side', () => {
    expect(normalizeZoneLock({ ...VALID_LOCK, side: 'UP' })).toBeNull();
  });

  it('rejects a lock without selectedZoneKeys', () => {
    const { selectedZoneKeys: _omit, ...rest } = VALID_LOCK;
    expect(normalizeZoneLock(rest)).toBeNull();
  });
});

describe('normalizeZoneLock rejects locks that can never match', () => {
  it('rejects empty timeframes or hours', () => {
    expect(normalizeZoneLock({ ...VALID_LOCK, allowedTfs: [] })).toBeNull();
    expect(normalizeZoneLock({ ...VALID_LOCK, allowedHours: [] })).toBeNull();
  });

  it('rejects non-string timeframes or zone keys', () => {
    expect(normalizeZoneLock({ ...VALID_LOCK, allowedTfs: ['M5', 5] })).toBeNull();
    expect(normalizeZoneLock({ ...VALID_LOCK, selectedZoneKeys: ['a', null] })).toBeNull();
  });

  it('rejects hours that are not integers 0..23', () => {
    for (const bad of [24, -1, 1.5, '10', NaN]) {
      expect(normalizeZoneLock({ ...VALID_LOCK, allowedHours: [10, bad] })).toBeNull();
    }
  });

  it('accepts empty selectedZoneKeys and boundary hours', () => {
    const out = normalizeZoneLock({ ...VALID_LOCK, selectedZoneKeys: [], allowedHours: [0, 23] });
    expect(out).not.toBeNull();
  });
});

describe('tradesToInspectForBox', () => {
  const t1 = setup({ boxId: 'b1', id: 't1' } as Partial<SimulatedTradeSetup>);
  const lockOut: ZoneLockSettings = { ...VALID_LOCK, allowedTfs: ['W1'] };

  it('without a lock falls back to evaluated trades like before', () => {
    expect(tradesToInspectForBox([], [t1], 'b1', null)).toEqual([t1]);
  });

  it('prefers active trades of the box', () => {
    expect(tradesToInspectForBox([t1], [], 'b1', lockOut)).toEqual([t1]);
  });

  it('does not fall back to an evaluated trade the lock excludes', () => {
    expect(tradesToInspectForBox([], [t1], 'b1', lockOut)).toEqual([]);
  });

  it('keeps evaluated trades the lock allows', () => {
    expect(tradesToInspectForBox([], [t1], 'b1', VALID_LOCK)).toEqual([t1]);
  });
});

describe('zoneLock in FlagPro settings', () => {
  it('defaults to null', () => {
    expect(DEFAULT_FLAGPRO_SETTINGS.zoneLock).toBeNull();
  });

  it('is kept when valid and cleared when garbage is applied', () => {
    const store = useFlagProStore.getState();
    store.applyExternalSettingsPatch({ zoneLock: VALID_LOCK, slMode: 'pure_atr' });
    const after = useFlagProStore.getState().settings;
    expect(after.zoneLock).toEqual(VALID_LOCK);
    expect(after.slMode).toBe('pure_atr');

    useFlagProStore.getState().applyExternalSettingsPatch({
      zoneLock: 'garbage' as never,
    });
    expect(useFlagProStore.getState().settings.zoneLock).toBeNull();
  });
});

describe('zoneLockApplyMode in FlagPro settings (M-06)', () => {
  it('defaults to reset', () => {
    expect(DEFAULT_FLAGPRO_SETTINGS.zoneLockApplyMode).toBe('reset');
  });

  it('old stored settings without the field, or with a bad value, load as reset', () => {
    const { zoneLockApplyMode: _drop, ...old } = { ...DEFAULT_FLAGPRO_SETTINGS } as Record<string, unknown>;
    expect(mergeLoadedSettings(old).zoneLockApplyMode).toBe('reset');
    expect(mergeLoadedSettings({ ...old, zoneLockApplyMode: 'banana' }).zoneLockApplyMode).toBe('reset');
    expect(mergeLoadedSettings({ ...old, zoneLockApplyMode: 'keep' }).zoneLockApplyMode).toBe('keep');
  });

  it('a settings patch from the dashboard never changes it', () => {
    useFlagProStore.getState().updateSettings({ zoneLockApplyMode: 'keep' });
    useFlagProStore.getState().applyExternalSettingsPatch({
      zoneLock: VALID_LOCK,
      slMode: 'pure_atr',
      zoneLockApplyMode: 'reset',
    });
    let s = useFlagProStore.getState().settings;
    expect(s.zoneLockApplyMode).toBe('keep');
    expect(s.zoneLock).toEqual(VALID_LOCK);

    useFlagProStore.getState().applyExternalSettingsPatch({ zoneLock: null });
    s = useFlagProStore.getState().settings;
    expect(s.zoneLockApplyMode).toBe('keep');
    useFlagProStore.getState().updateSettings({ zoneLockApplyMode: 'reset' });
  });
});

describe('buildZoneLockFromSelection', () => {
  const filter: ZoneFilterFields = {
    allowedTfs: ['M5', 'M15'],
    allowedHours: [14, 8, 10],
    side: 'BUY',
    selectedZoneKeys: ['M5 Origin(H4) BU'],
    grouping: 'exact',
  };

  it('copies the five filter fields, sorts hours and stamps the time and label', () => {
    const lock = buildZoneLockFromSelection({
      filter,
      exitModel: 'scale_out_be',
      nowMs: 1234,
      sourceLabel: 'rank',
    });
    expect(lock).toEqual({
      allowedTfs: ['M5', 'M15'],
      allowedHours: [8, 10, 14],
      side: 'BUY',
      selectedZoneKeys: ['M5 Origin(H4) BU'],
      grouping: 'exact',
      exitModel: 'scale_out_be',
      appliedAtMs: 1234,
      sourceLabel: 'rank',
    });
    expect(lock!.allowedTfs).not.toBe(filter.allowedTfs);
    expect(lock!.selectedZoneKeys).not.toBe(filter.selectedZoneKeys);
    expect(filter.allowedHours).toEqual([14, 8, 10]);
  });

  it('returns null when no timeframe or no hour is ticked', () => {
    const p = { exitModel: 'scale_out_be' as const, nowMs: 1 };
    expect(buildZoneLockFromSelection({ ...p, filter: { ...filter, allowedTfs: [] } })).toBeNull();
    expect(buildZoneLockFromSelection({ ...p, filter: { ...filter, allowedHours: [] } })).toBeNull();
  });

  it('allows an empty zone selection', () => {
    const lock = buildZoneLockFromSelection({
      filter: { ...filter, selectedZoneKeys: [] },
      exitModel: 'scale_out_be',
      nowMs: 1,
    });
    expect(lock).not.toBeNull();
    expect(lock!.selectedZoneKeys).toEqual([]);
  });
});
