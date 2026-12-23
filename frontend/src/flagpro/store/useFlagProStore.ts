import { create } from 'zustand';
import type { BacktestTrade } from '../backtest/tradePass';
import { EXIT_STRATEGY_MODELS, FIXED_EXIT_CONFIGS } from '../engine/exitModelEvaluator';
import { normalizeZoneLock, normalizeZoneLockApplyMode } from '../engine/zoneLock';
import {
  LAST_APPLIED_CMD_TS_KEY,
  readPendingChartSettingsCommand,
} from '../sync/flagProSyncBus';
import {
  ALL_ROLES_VISIBLE,
  BoxRoleVisibility,
  DEFAULT_FLAGPRO_SETTINGS,
  EntryExecutionTimeframe,
  ExitStrategyModel,
  FLAG_LINE_STYLES_ORDER,
  FlagBoxItem,
  FlagLineStyle,
  FlagProComputedSnapshot,
  FlagProSettings,
  FlagProTimeframe,
  SimulatedTradeSetup,
  TF_TOP_DOWN_ORDER,
  TimeframeBoxSetting,
  ZigZagEngineConfig,
} from '../types';

export { LAST_APPLIED_CMD_TS_KEY };

const VALID_EXIT_MODELS = new Set<string>([
  ...EXIT_STRATEGY_MODELS.map((m) => m.model),
  ...Object.keys(FIXED_EXIT_CONFIGS),
]);
const VALID_INDEP_MARKER_STYLES = new Set<string>(['triangle', 'stemmed', 'chevron', 'badge']);
const VALID_INDEP_COLOR_MODES = new Set<string>(['side', 'tf']);
const VALID_SETTING_KEYS = new Set<string>(Object.keys(DEFAULT_FLAGPRO_SETTINGS));

function normalizeExitModel(val: unknown, fallback: ExitStrategyModel): ExitStrategyModel {
  return typeof val === 'string' && VALID_EXIT_MODELS.has(val)
    ? (val as ExitStrategyModel)
    : fallback;
}

function normalizeEntryTimeframe(val: unknown): EntryExecutionTimeframe {
  return val === '5m' ? '5m' : '1m';
}

function enforceEntryTimeframeConstraints(s: FlagProSettings): FlagProSettings {
  const entryTf = normalizeEntryTimeframe(s.entryTimeframe);
  if (entryTf !== '5m') {
    return s.entryTimeframe === '1m' ? s : { ...s, entryTimeframe: '1m' };
  }
  // Cosmetic patches keep the existing timeframe map when M5 is already normalized.
  let nextTimeframes = s.timeframes;
  for (const tf of TF_TOP_DOWN_ORDER) {
    const row = nextTimeframes[tf];
    if (!row) continue;
    if (tf === '1m') {
      if (row.showBoxes === false && row.useAsIndepPivot === false && row.showMouth === false) continue;
      if (nextTimeframes === s.timeframes) nextTimeframes = { ...s.timeframes };
      nextTimeframes[tf] = {
        ...row,
        showBoxes: false,
        useAsIndepPivot: false,
        showMouth: false,
      };
    } else if (row.originIpSource === '1m') {
      if (nextTimeframes === s.timeframes) nextTimeframes = { ...s.timeframes };
      nextTimeframes[tf] = { ...row, originIpSource: 'auto_htf' };
    }
  }
  return {
    ...s,
    entryTimeframe: '5m',
    timeframes: nextTimeframes,
  };
}

function sanitizeExternalSettingsPatch(
  incoming: Partial<FlagProSettings>
): Partial<FlagProSettings> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(incoming as Record<string, unknown>)) {
    if (k === 'zoneLockApplyMode') continue;
    if (!VALID_SETTING_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out as Partial<FlagProSettings>;
}

function readLastAppliedCmdTs(): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const val = Number(localStorage.getItem(LAST_APPLIED_CMD_TS_KEY) ?? 0);
    return Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

function writeLastAppliedCmdTs(ts: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_APPLIED_CMD_TS_KEY, String(ts));
  } catch {}
}

function advanceLastAppliedCmdTs(explicitTs?: number): void {
  const pendingTs = readPendingChartSettingsCommand()?.appliedAtMs ?? 0;
  const nextTs = Math.max(
    readLastAppliedCmdTs(),
    explicitTs ?? Date.now(),
    explicitTs === undefined ? pendingTs : 0
  );
  writeLastAppliedCmdTs(nextTs);
}

export interface HoveredFlagBoxState {
  box: FlagBoxItem;
  trade: SimulatedTradeSetup | null;
  x: number;
  y: number;
}

const LS_FLAGPRO_KEY = 'pro_charts_flagpro_settings_v3';
const LS_SWING3_MIGRATED_KEY = 'pro_charts_flagpro_mig_swing3_v1';
const LS_ULTRACLEAN_MIGRATED_KEY = 'pro_charts_flagpro_mig_ultraclean_v1';
const LS_ALL_TF_IP_MOUTH_MIGRATED_KEY = 'pro_charts_flagpro_mig_all_tf_ip_mouth_v1';
const LS_ZZ_SENSITIVE_MIGRATED_KEY = 'pro_charts_flagpro_mig_zz_sensitive_v1';

function structuredCloneSettings(s: FlagProSettings): FlagProSettings {
  return JSON.parse(JSON.stringify(s));
}

function normalizeLineStyle(val: unknown, fallback: FlagLineStyle): FlagLineStyle {
  return typeof val === 'string' &&
    (FLAG_LINE_STYLES_ORDER as string[]).includes(val)
    ? (val as FlagLineStyle)
    : fallback;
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
          lineStyle: normalizeLineStyle(
            raw.timeframes[tf].lineStyle,
            mergedTimeframes[tf].lineStyle
          ),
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
  const base: Record<string, unknown> = {};
  for (const key of VALID_SETTING_KEYS) {
    if (key in raw && raw[key] !== undefined) {
      base[key] = raw[key];
    }
  }
  return enforceEntryTimeframeConstraints({
    ...DEFAULT_FLAGPRO_SETTINGS,
    ...(base as Partial<FlagProSettings>),
    entryTimeframe: normalizeEntryTimeframe(raw.entryTimeframe),
    exitModel: normalizeExitModel(raw.exitModel, DEFAULT_FLAGPRO_SETTINGS.exitModel),
    indepMarkerStyle: VALID_INDEP_MARKER_STYLES.has(raw.indepMarkerStyle)
      ? raw.indepMarkerStyle
      : DEFAULT_FLAGPRO_SETTINGS.indepMarkerStyle,
    indepMarkerColorMode: VALID_INDEP_COLOR_MODES.has(raw.indepMarkerColorMode)
      ? raw.indepMarkerColorMode
      : DEFAULT_FLAGPRO_SETTINGS.indepMarkerColorMode,
    zigzag: {
      ...DEFAULT_FLAGPRO_SETTINGS.zigzag,
      ...(raw.zigzag || {}),
    },
    timeframes: mergedTimeframes,
    zoneLock: normalizeZoneLock(raw.zoneLock),
    zoneLockApplyMode: normalizeZoneLockApplyMode(raw.zoneLockApplyMode),
  });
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

export function loadInitialSettings(): FlagProSettings {
  try {
    const raw = localStorage.getItem(LS_FLAGPRO_KEY);
    if (!raw) {
      localStorage.setItem(LS_SWING3_MIGRATED_KEY, '1');
      localStorage.setItem(LS_ULTRACLEAN_MIGRATED_KEY, '1');
      localStorage.setItem(LS_ALL_TF_IP_MOUTH_MIGRATED_KEY, '1');
      localStorage.setItem(LS_ZZ_SENSITIVE_MIGRATED_KEY, '1');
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
    if (!localStorage.getItem(LS_ZZ_SENSITIVE_MIGRATED_KEY)) {
      const z = merged.zigzag;
      if (
        z.mode === 'flagpro_swing' &&
        z.swingBars === 3 &&
        z.depth === 6 &&
        z.backstep === 2 &&
        (z.deviationPct ?? 0) === 0 &&
        (z.deviationPoints ?? 0) === 0
      ) {
        merged.zigzag = {
          ...z,
          mode: 'tv_standard',
          depth: 2,
          deviationPct: 0,
          deviationPoints: 0,
          backstep: 1,
        };
      }
      localStorage.setItem(LS_ZZ_SENSITIVE_MIGRATED_KEY, '1');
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
    if (!localStorage.getItem(LS_ALL_TF_IP_MOUTH_MIGRATED_KEY)) {
      for (const tf of ['1W', '1D', '4h', '1h', '15m', '5m'] as const) {
        merged.timeframes[tf].useAsIndepPivot = true;
        merged.timeframes[tf].showMouth = true;
      }
      merged.timeframes['1m'].useAsIndepPivot = false;
      merged.timeframes['1m'].showMouth = false;
      localStorage.setItem(LS_ALL_TF_IP_MOUTH_MIGRATED_KEY, '1');
      migrated = true;
    }
    if (migrated) {
      localStorage.setItem(LS_FLAGPRO_KEY, JSON.stringify(merged));
    }
    const pending = readPendingChartSettingsCommand();
    if (pending && pending.appliedAtMs > readLastAppliedCmdTs()) {
      const cleanPatch = sanitizeExternalSettingsPatch(pending.settingsPatch);
      const hydrated = mergeLoadedSettings({
        ...merged,
        ...cleanPatch,
        zigzag: { ...merged.zigzag, ...(cleanPatch.zigzag || {}) },
        timeframes: cleanPatch.timeframes
          ? { ...merged.timeframes, ...cleanPatch.timeframes }
          : merged.timeframes,
      });
      localStorage.setItem(LS_FLAGPRO_KEY, JSON.stringify(hydrated));
      writeLastAppliedCmdTs(pending.appliedAtMs);
      return hydrated;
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
  isolatedCausalChain: { rootBoxId: string; boxIds: string[] } | null;
  inspectedTrade: BacktestTrade | null;
  inspectedTrades: BacktestTrade[];
  inspectedMode: 'replay' | 'normal' | null;
  inspectedFocusIndex: number;
  hoveredBoxByPane: Record<string, HoveredFlagBoxState | null>;
  snapshotsByPane: Record<string, FlagProComputedSnapshot>;
  isComputingByPane: Record<string, boolean>;

  updateSettings: (patch: Partial<FlagProSettings>) => void;
  applyExternalSettingsPatch: (
    patch: Partial<FlagProSettings>,
    cmdTs?: number
  ) => void;
  hydratePendingExternalSettingsPatch: () => boolean;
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
  toggleIsolatedCausalChain: (rootBoxId: string, boxIds: string[]) => void;
  clearIsolatedCausalChain: () => void;
  setInspectedTrade: (trade: BacktestTrade | null, mode?: 'replay' | 'normal') => void;
  setInspectedTrades: (
    trades: BacktestTrade[],
    mode?: 'replay' | 'normal',
    focusIndex?: number
  ) => void;
  setInspectedFocusIndex: (idx: number) => void;
  clearInspectedTrades: () => void;
  setPaneHoveredBox: (paneId: string, hover: HoveredFlagBoxState | null) => void;
  setPaneSnapshot: (paneId: string, snap: FlagProComputedSnapshot) => void;
  setPaneComputing: (paneId: string, loading: boolean) => void;
}

export const useFlagProStore = create<FlagProStoreState>((set, get) => ({
  settings: loadInitialSettings(),
  focusedBoxId: null,
  isolatedCausalChain: null,
  inspectedTrade: null,
  inspectedTrades: [],
  inspectedMode: null,
  inspectedFocusIndex: 0,
  hoveredBoxByPane: {},
  snapshotsByPane: {},
  isComputingByPane: {},

  updateSettings: (patch) => {
    const next = enforceEntryTimeframeConstraints({
      ...get().settings,
      ...patch,
    });
    persistSettings(next);
    advanceLastAppliedCmdTs();
    set((st) => ({
      settings: next,
      focusedBoxId: patch.zoneLock !== undefined ? null : st.focusedBoxId,
      isolatedCausalChain: patch.zoneLock !== undefined ? null : st.isolatedCausalChain,
    }));
  },

  applyExternalSettingsPatch: (incoming, cmdTs) => {
    const cur = get().settings;
    // The apply mode is the chart owner's choice in the FlagPro panel; a patch from the dashboard never sets it
    const patch = sanitizeExternalSettingsPatch(incoming);
    const next = mergeLoadedSettings({
      ...cur,
      ...patch,
      zigzag: { ...cur.zigzag, ...(patch.zigzag || {}) },
      timeframes: patch.timeframes
        ? { ...cur.timeframes, ...patch.timeframes }
        : cur.timeframes,
    });
    persistSettings(next);
    advanceLastAppliedCmdTs(cmdTs);
    set((st) => ({
      settings: next,
      focusedBoxId: patch.zoneLock !== undefined ? null : st.focusedBoxId,
      isolatedCausalChain: patch.zoneLock !== undefined ? null : st.isolatedCausalChain,
    }));
  },

  hydratePendingExternalSettingsPatch: () => {
    const pending = readPendingChartSettingsCommand();
    if (!pending) return false;
    const lastApplied = readLastAppliedCmdTs();
    if (pending.appliedAtMs <= lastApplied) return false;
    get().applyExternalSettingsPatch(pending.settingsPatch, pending.appliedAtMs);
    return true;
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
    advanceLastAppliedCmdTs();
    set({ settings: next });
  },

  updateTimeframe: (tf, patch) => {
    const cur = get().settings;
    const next = enforceEntryTimeframeConstraints({
      ...cur,
      timeframes: {
        ...cur.timeframes,
        [tf]: {
          ...cur.timeframes[tf],
          ...patch,
          tf,
        },
      },
    });
    persistSettings(next);
    advanceLastAppliedCmdTs();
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
    advanceLastAppliedCmdTs();
    set({ settings: next });
  },

  toggleBoxesVisible: () => {
    const cur = get().settings;
    const next: FlagProSettings = {
      ...cur,
      boxesVisible: !cur.boxesVisible,
    };
    persistSettings(next);
    advanceLastAppliedCmdTs();
    set({ settings: next });
  },

  resetToDefaults: () => {
    const fresh = structuredCloneSettings(DEFAULT_FLAGPRO_SETTINGS);
    persistSettings(fresh);
    advanceLastAppliedCmdTs();
    set({ settings: fresh, focusedBoxId: null, isolatedCausalChain: null });
  },

  setFocusedBoxId: (boxId) =>
    set((st) => ({
      focusedBoxId: boxId,
      isolatedCausalChain:
        boxId === null
          ? null
          : st.isolatedCausalChain && st.isolatedCausalChain.boxIds.includes(boxId)
          ? st.isolatedCausalChain
          : null,
    })),
  toggleIsolatedCausalChain: (rootBoxId, boxIds) =>
    set((st) => {
      const uniqueIds: string[] = [];
      for (const id of boxIds) {
        if (id && !uniqueIds.includes(id)) uniqueIds.push(id);
      }
      if (rootBoxId && !uniqueIds.includes(rootBoxId)) uniqueIds.push(rootBoxId);
      const prev = st.isolatedCausalChain;
      const sameChain =
        prev !== null &&
        prev.rootBoxId === rootBoxId &&
        prev.boxIds.length === uniqueIds.length &&
        prev.boxIds.every((id, idx) => id === uniqueIds[idx]);
      if (sameChain) {
        return { isolatedCausalChain: null };
      }
      return { isolatedCausalChain: uniqueIds.length > 0 ? { rootBoxId, boxIds: uniqueIds } : null };
    }),
  clearIsolatedCausalChain: () => set({ isolatedCausalChain: null }),
  setInspectedTrade: (trade, mode = 'replay') =>
    set({
      inspectedTrade: trade,
      inspectedTrades: [],
      inspectedMode: trade ? mode : null,
      inspectedFocusIndex: 0,
    }),
  setInspectedTrades: (trades, mode = 'normal', focusIndex) =>
    set({
      inspectedTrade: null,
      inspectedTrades: trades,
      inspectedMode: trades.length > 0 ? mode : null,
      inspectedFocusIndex:
        trades.length > 0
          ? Math.max(0, Math.min(focusIndex ?? trades.length - 1, trades.length - 1))
          : 0,
    }),
  setInspectedFocusIndex: (idx) =>
    set((st) => ({
      inspectedFocusIndex:
        st.inspectedTrades.length > 0
          ? Math.max(0, Math.min(idx, st.inspectedTrades.length - 1))
          : 0,
    })),
  clearInspectedTrades: () =>
    set({
      inspectedTrade: null,
      inspectedTrades: [],
      inspectedMode: null,
      inspectedFocusIndex: 0,
    }),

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
