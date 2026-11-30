import { create } from 'zustand';
import {
  ALL_ROLES_VISIBLE,
  BoxRoleVisibility,
  DEFAULT_FLAGPRO_SETTINGS,
  FlagProComputedSnapshot,
  FlagProSettings,
  FlagProTimeframe,
  ONLY_ORIGIN_VISIBLE,
  TimeframeBoxSetting,
  ZigZagEngineConfig,
} from '../types';

const LS_FLAGPRO_KEY = 'pro_charts_flagpro_settings_v3';

export type FlagProPresetId =
  | 'default_intraday'
  | 'origin_15m_all_5m'
  | 'origin_5m_1m_ip_h1'
  | 'scalping_m1_m5'
  | 'swing_h1_h4'
  | 'mt5_kings_sim';

function structuredCloneSettings(s: FlagProSettings): FlagProSettings {
  return JSON.parse(JSON.stringify(s));
}

function mergeLoadedSettings(raw: any): FlagProSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
  }
  const mergedTimeframes = structuredCloneSettings(
    DEFAULT_FLAGPRO_SETTINGS
  ).timeframes;

  if (raw.timeframes && typeof raw.timeframes === 'object') {
    for (const tf of Object.keys(mergedTimeframes) as FlagProTimeframe[]) {
      if (raw.timeframes[tf] && typeof raw.timeframes[tf] === 'object') {
        mergedTimeframes[tf] = {
          ...mergedTimeframes[tf],
          ...raw.timeframes[tf],
          visibleRoles: {
            ...ALL_ROLES_VISIBLE,
            ...(raw.timeframes[tf].visibleRoles || {}),
          },
          originIpSource: raw.timeframes[tf].originIpSource || 'auto_htf',
          tf,
        };
      }
    }
  }
  return {
    ...DEFAULT_FLAGPRO_SETTINGS,
    ...raw,
    zigzag: {
      ...DEFAULT_FLAGPRO_SETTINGS.zigzag,
      ...(raw.zigzag || {}),
    },
    timeframes: mergedTimeframes,
  };
}

function loadInitialSettings(): FlagProSettings {
  try {
    const raw = localStorage.getItem(LS_FLAGPRO_KEY);
    if (!raw) return structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
    return mergeLoadedSettings(JSON.parse(raw));
  } catch {
    return structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
  }
}

function persistSettings(s: FlagProSettings): void {
  try {
    localStorage.setItem(LS_FLAGPRO_KEY, JSON.stringify(s));
  } catch {}
}

interface FlagProStoreState {
  settings: FlagProSettings;
  focusedBoxId: string | null;
  snapshotsByPane: Record<string, FlagProComputedSnapshot>;
  isComputingByPane: Record<string, boolean>;

  updateSettings: (patch: Partial<FlagProSettings>) => void;
  applyExternalSettingsPatch: (patch: Partial<FlagProSettings>) => void;
  updateZigZag: (patch: Partial<ZigZagEngineConfig>) => void;
  updateTimeframe: (
    tf: FlagProTimeframe,
    patch: Partial<TimeframeBoxSetting>
  ) => void;
  updateTimeframeRoles: (
    tf: FlagProTimeframe,
    rolePatch: Partial<BoxRoleVisibility>
  ) => void;
  toggleBoxesVisible: () => void;
  resetToDefaults: () => void;
  applyPreset: (preset: FlagProPresetId) => void;
  setFocusedBoxId: (boxId: string | null) => void;
  setPaneSnapshot: (paneId: string, snap: FlagProComputedSnapshot) => void;
  setPaneComputing: (paneId: string, loading: boolean) => void;
}

export const useFlagProStore = create<FlagProStoreState>((set, get) => ({
  settings: loadInitialSettings(),
  focusedBoxId: null,
  snapshotsByPane: {},
  isComputingByPane: {},

  updateSettings: (patch) => {
    const next: FlagProSettings = {
      ...get().settings,
      ...patch,
    };
    persistSettings(next);
    set({ settings: next });
  },

  applyExternalSettingsPatch: (patch) => {
    const cur = get().settings;
    const next = mergeLoadedSettings({
      ...cur,
      ...patch,
      zigzag: { ...cur.zigzag, ...(patch.zigzag || {}) },
      timeframes: patch.timeframes
        ? { ...cur.timeframes, ...patch.timeframes }
        : cur.timeframes,
    });
    persistSettings(next);
    set({ settings: next });
  },

  updateZigZag: (patch) => {
    const cur = get().settings;
    const next: FlagProSettings = {
      ...cur,
      zigzag: {
        ...cur.zigzag,
        ...patch,
      },
    };
    persistSettings(next);
    set({ settings: next });
  },

  updateTimeframe: (tf, patch) => {
    const cur = get().settings;
    const next: FlagProSettings = {
      ...cur,
      timeframes: {
        ...cur.timeframes,
        [tf]: {
          ...cur.timeframes[tf],
          ...patch,
          tf,
        },
      },
    };
    persistSettings(next);
    set({ settings: next });
  },

  updateTimeframeRoles: (tf, rolePatch) => {
    const cur = get().settings;
    const curTf = cur.timeframes[tf];
    const next: FlagProSettings = {
      ...cur,
      timeframes: {
        ...cur.timeframes,
        [tf]: {
          ...curTf,
          visibleRoles: {
            ...curTf.visibleRoles,
            ...rolePatch,
          },
        },
      },
    };
    persistSettings(next);
    set({ settings: next });
  },

  toggleBoxesVisible: () => {
    const cur = get().settings;
    const next: FlagProSettings = {
      ...cur,
      boxesVisible: !cur.boxesVisible,
    };
    persistSettings(next);
    set({ settings: next });
  },

  resetToDefaults: () => {
    const fresh = structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
    persistSettings(fresh);
    set({ settings: fresh, focusedBoxId: null });
  },

  applyPreset: (preset) => {
    const base = structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
    if (preset === 'origin_15m_all_5m') {
      // M15 shows ONLY Origin, M5 shows ALL box types, H4 is Independent Pivot
      base.timeframes['4h'].useAsIndepPivot = true;
      base.timeframes['4h'].showBoxes = false;
      base.timeframes['15m'].showBoxes = true;
      base.timeframes['15m'].visibleRoles = { ...ONLY_ORIGIN_VISIBLE };
      base.timeframes['5m'].showBoxes = true;
      base.timeframes['5m'].visibleRoles = { ...ALL_ROLES_VISIBLE };
      base.timeframes['1m'].showBoxes = false;
    } else if (preset === 'origin_5m_1m_ip_h1') {
      // Exact user setup: 5m Origin & 1m Origin anchored strictly to 1h Independent Pivots!
      base.historyDaysBack = 7;
      base.timeframes['4h'].useAsIndepPivot = false;
      base.timeframes['4h'].showBoxes = false;
      base.timeframes['1h'].useAsIndepPivot = true;
      base.timeframes['1h'].showBoxes = false;
      base.timeframes['15m'].showBoxes = false;
      base.timeframes['5m'].showBoxes = true;
      base.timeframes['5m'].visibleRoles = { ...ONLY_ORIGIN_VISIBLE };
      base.timeframes['5m'].originIpSource = '1h';
      base.timeframes['1m'].showBoxes = true;
      base.timeframes['1m'].visibleRoles = { ...ONLY_ORIGIN_VISIBLE };
      base.timeframes['1m'].originIpSource = '1h';
    } else if (preset === 'scalping_m1_m5') {
      base.historyDaysBack = 5;
      base.timeframes['4h'].useAsIndepPivot = false;
      base.timeframes['1h'].useAsIndepPivot = true;
      base.timeframes['15m'].useAsIndepPivot = true;
      base.timeframes['15m'].showBoxes = false;
      base.timeframes['5m'].showBoxes = true;
      base.timeframes['1m'].showBoxes = true;
    } else if (preset === 'swing_h1_h4') {
      base.historyDaysBack = 60;
      base.tradeMacroTFs = true;
      base.timeframes['1W'].useAsIndepPivot = true;
      base.timeframes['1D'].useAsIndepPivot = true;
      base.timeframes['4h'].showBoxes = true;
      base.timeframes['4h'].useAsIndepPivot = false;
      base.timeframes['1h'].showBoxes = true;
      base.timeframes['15m'].showBoxes = false;
      base.timeframes['5m'].showBoxes = false;
    } else if (preset === 'mt5_kings_sim') {
      base.zigzag.mode = 'flagpro_swing';
      base.zigzag.swingBars = 6;
      base.enableTradeSimulation = true;
      base.autoDrawTrades = true;
      base.onlyTradeKings = true;
      base.boxDisplayFilter = 'traded_only';
      base.timeframes['4h'].useAsIndepPivot = true;
      base.timeframes['15m'].showBoxes = true;
      base.timeframes['5m'].showBoxes = true;
      base.timeframes['1m'].showBoxes = true;
    }
    persistSettings(base);
    set({ settings: base, focusedBoxId: null });
  },

  setFocusedBoxId: (boxId) => set({ focusedBoxId: boxId }),

  setPaneSnapshot: (paneId, snap) =>
    set((st) => ({
      snapshotsByPane: {
        ...st.snapshotsByPane,
        [paneId]: snap,
      },
    })),

  setPaneComputing: (paneId, loading) =>
    set((st) => ({
      isComputingByPane: {
        ...st.isComputingByPane,
        [paneId]: loading,
      },
    })),
}));
