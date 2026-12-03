import { create } from 'zustand';
import type { BacktestTrade } from '../backtest/tradePass';
import { normalizeZoneLock } from '../engine/zoneLock';
import {
  ALL_ROLES_VISIBLE,
  BoxRoleVisibility,
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProComputedSnapshot,
  FlagProSettings,
  FlagProTimeframe,
  ONLY_ORIGIN_VISIBLE,
  SimulatedTradeSetup,
  TimeframeBoxSetting,
  ZigZagEngineConfig,
} from '../types';

export interface HoveredFlagBoxState {
  box: FlagBoxItem;
  trade: SimulatedTradeSetup | null;
  x: number;
  y: number;
}

const LS_FLAGPRO_KEY = 'pro_charts_flagpro_settings_v3';
const LS_SWING3_MIGRATED_KEY = 'pro_charts_flagpro_mig_swing3_v1';
const LS_ULTRACLEAN_MIGRATED_KEY = 'pro_charts_flagpro_mig_ultraclean_v1';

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

export function mergeLoadedSettings(raw: any): FlagProSettings {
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
    zoneLock: normalizeZoneLock(raw.zoneLock),
  };
}

export function loadStoredSettings(): FlagProSettings {
  try {
    if (typeof localStorage === 'undefined') {
      return structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
    }
    const raw = localStorage.getItem(LS_FLAGPRO_KEY);
    if (!raw) {
      return structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
    }
    return mergeLoadedSettings(JSON.parse(raw));
  } catch {
    return structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
  }
}

function loadInitialSettings(): FlagProSettings {
  try {
    const raw = localStorage.getItem(LS_FLAGPRO_KEY);
    if (!raw) {
      localStorage.setItem(LS_SWING3_MIGRATED_KEY, '1');
      localStorage.setItem(LS_ULTRACLEAN_MIGRATED_KEY, '1');
      return structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
    }
    const merged = mergeLoadedSettings(JSON.parse(raw));
    let migrated = false;
    if (!localStorage.getItem(LS_SWING3_MIGRATED_KEY)) {
      if (merged.zigzag.swingBars === 6) merged.zigzag.swingBars = 3;
      if (merged.zigzag.depth === 12) merged.zigzag.depth = 6;
      localStorage.setItem(LS_SWING3_MIGRATED_KEY, '1');
      migrated = true;
    }
    if (!localStorage.getItem(LS_ULTRACLEAN_MIGRATED_KEY)) {
      // Apply user-selected Ultra-Clean & Fast chart profile once automatically
      merged.smartDisplayMode = true;
      merged.recentBoxesPerTf = 3;
      merged.maxProximityBoxesPerSide = 2;
      merged.proximityAtrMultiplier = 3.5;
      merged.maxReactedBoxes = 2;
      merged.autoDrawTrades = false;
      merged.enableTradeSimulation = true;
      merged.showStructureLabels = false;
      localStorage.setItem(LS_ULTRACLEAN_MIGRATED_KEY, '1');
      migrated = true;
    }
    if (migrated) {
      localStorage.setItem(LS_FLAGPRO_KEY, JSON.stringify(merged));
    }
    return merged;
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
  inspectedTrade: BacktestTrade | null;
  hoveredBoxByPane: Record<string, HoveredFlagBoxState | null>;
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
  setInspectedTrade: (trade: BacktestTrade | null) => void;
  setPaneHoveredBox: (paneId: string, hover: HoveredFlagBoxState | null) => void;
  setPaneSnapshot: (paneId: string, snap: FlagProComputedSnapshot) => void;
  setPaneComputing: (paneId: string, loading: boolean) => void;
}

export const useFlagProStore = create<FlagProStoreState>((set, get) => ({
  settings: loadInitialSettings(),
  focusedBoxId: null,
  inspectedTrade: null,
  hoveredBoxByPane: {},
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
      base.zigzag.swingBars = 3;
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
  setInspectedTrade: (trade) => set({ inspectedTrade: trade }),

  setPaneHoveredBox: (paneId, hover) =>
    set((st) => {
      if (st.hoveredBoxByPane[paneId] === hover) return st;
      return {
        hoveredBoxByPane: {
          ...st.hoveredBoxByPane,
          [paneId]: hover,
        },
      };
    }),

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
