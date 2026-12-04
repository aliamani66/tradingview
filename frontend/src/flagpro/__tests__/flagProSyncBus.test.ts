import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  readPendingChartSettingsCommand,
  sendDashboardCommandToChart,
} from '../sync/flagProSyncBus';
import {
  LAST_APPLIED_CMD_TS_KEY,
  mergeLoadedSettings,
  useFlagProStore,
} from '../store/useFlagProStore';
import { DEFAULT_FLAGPRO_SETTINGS, ZoneLockSettings } from '../types';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

const origLocalStorage = globalThis.localStorage;

const SAMPLE_LOCK: ZoneLockSettings = {
  allowedTfs: ['M5'],
  allowedHours: [8, 9, 10],
  side: 'BUY',
  selectedZoneKeys: ['M5 ▲ Origin(H1)'],
  grouping: 'exact',
  exitModel: 'scale_50_tp1_50_tp2',
  appliedAtMs: 1700000000000,
  sourceLabel: 'تست سبد',
  rules: [
    {
      id: 'r1',
      label: 'Rule 1',
      allowedTfs: ['M5'],
      allowedHours: [8, 9, 10],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H1)'],
      grouping: 'exact',
      slMode: 'fixed_pips',
      exitModel: 'scale_50_tp1_50_tp2',
      profileKeys: ['pk1'],
    },
  ],
};

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  });
  useFlagProStore.getState().resetToDefaults();
});

afterEach(() => {
  if (origLocalStorage === undefined) {
    delete (globalThis as Record<string, unknown>).localStorage;
  } else {
    Object.defineProperty(globalThis, 'localStorage', {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
  }
});

describe('flagProSyncBus atomic merge & persistent store timestamp', () => {
  it('atomically merges sequential apply_settings_to_chart commands in localStorage without losing zoneLock', () => {
    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: { zoneLock: SAMPLE_LOCK },
    });
    const first = readPendingChartSettingsCommand();
    expect(first).not.toBeNull();
    expect(first!.settingsPatch.zoneLock).toEqual(SAMPLE_LOCK);

    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: { exitModel: 'scale_50_tp1_50_tp2' },
    });
    const merged = readPendingChartSettingsCommand();
    expect(merged).not.toBeNull();
    expect(merged!.settingsPatch.zoneLock).toEqual(SAMPLE_LOCK);
    expect(merged!.settingsPatch.exitModel).toBe('scale_50_tp1_50_tp2');
    expect(merged!.appliedAtMs).toBeGreaterThan(first!.appliedAtMs);
  });

  it('applyExternalSettingsPatch strips zoneLockApplyMode and non-FlagProSettings dashboard keys, and mergeLoadedSettings validates exitModel', () => {
    useFlagProStore.getState().updateSettings({ zoneLockApplyMode: 'keep' });

    useFlagProStore.getState().applyExternalSettingsPatch({
      zoneLock: SAMPLE_LOCK,
      exitModel: 'scale_50_tp1_50_tp2',
      zoneLockApplyMode: 'reset',
      basketOverrideMode: 'per_rule',
      tablesUseActiveFilter: true,
      unknownDashboardProp: 123,
    } as never);

    const st = useFlagProStore.getState().settings as unknown as Record<string, unknown>;
    expect(st.zoneLockApplyMode).toBe('keep');
    expect(st.exitModel).toBe('scale_50_tp1_50_tp2');
    expect(st.zoneLock).toEqual(SAMPLE_LOCK);
    expect('basketOverrideMode' in st).toBe(false);
    expect('tablesUseActiveFilter' in st).toBe(false);
    expect('unknownDashboardProp' in st).toBe(false);

    expect(
      mergeLoadedSettings({ ...DEFAULT_FLAGPRO_SETTINGS, exitModel: 'invalid_model' }).exitModel
    ).toBe('scale_out_be');
    expect(
      mergeLoadedSettings({ ...DEFAULT_FLAGPRO_SETTINGS, exitModel: 'fixed_2r' }).exitModel
    ).toBe('scale_out_be');
    expect(
      mergeLoadedSettings({ ...DEFAULT_FLAGPRO_SETTINGS, exitModel: 'be_tp1_full_tp2' }).exitModel
    ).toBe('scale_out_be');
  });

  it('manual sidebar mutations advance LAST_APPLIED_CMD_TS_KEY so re-hydrating older pending commands never overwrites newer edits', () => {
    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: { slMode: 'fixed_pips', exitModel: 'scale_50_tp1_50_tp2' },
    });
    expect(useFlagProStore.getState().hydratePendingExternalSettingsPatch()).toBe(true);
    expect(useFlagProStore.getState().settings.slMode).toBe('fixed_pips');

    const tsAfterHydrate = Number(localStorage.getItem(LAST_APPLIED_CMD_TS_KEY));
    expect(tsAfterHydrate).toBeGreaterThan(0);

    // User manually changes SL mode and timeframe in the sidebar
    useFlagProStore.getState().updateSettings({ slMode: 'pure_atr' });
    useFlagProStore.getState().updateTimeframe('5m', { showBoxes: false });
    const tsAfterManual = Number(localStorage.getItem(LAST_APPLIED_CMD_TS_KEY));
    expect(tsAfterManual).toBeGreaterThanOrEqual(tsAfterHydrate);

    // Re-hydrating must NOT overwrite manual edits with the older pending command
    expect(useFlagProStore.getState().hydratePendingExternalSettingsPatch()).toBe(false);
    expect(useFlagProStore.getState().settings.slMode).toBe('pure_atr');
    expect(useFlagProStore.getState().settings.timeframes['5m'].showBoxes).toBe(false);

    // Resetting to defaults also advances timestamp so old pending command stays ignored
    useFlagProStore.getState().resetToDefaults();
    expect(useFlagProStore.getState().hydratePendingExternalSettingsPatch()).toBe(false);
    expect(useFlagProStore.getState().settings.slMode).toBe(DEFAULT_FLAGPRO_SETTINGS.slMode);

    // A NEW dashboard command sent afterwards DOES hydrate cleanly
    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: { slMode: 'box_percent' },
    });
    expect(useFlagProStore.getState().hydratePendingExternalSettingsPatch()).toBe(true);
    expect(useFlagProStore.getState().settings.slMode).toBe('box_percent');
  });
});
