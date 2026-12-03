import { create } from 'zustand';
import type { BacktestTrade } from '../backtest/tradePass';
import { normalizeZoneLock, normalizeZoneLockApplyMode } from '../engine/zoneLock';
import {
  ALL_ROLES_VISIBLE,
  BoxRoleVisibility,
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProComputedSnapshot,
  FlagProSettings,
  FlagProTimeframe,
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
    zoneLockApplyMode: normalizeZoneLockApplyMode(raw.zoneLockApplyMode),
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

  applyExternalSettingsPatch: (incoming) => {
    const cur = get().settings;
    // The apply mode is the chart owner's choice in the FlagPro panel; a patch from the dashboard never sets it
    const { zoneLockApplyMode: _ignored, ...patch } = incoming;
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
