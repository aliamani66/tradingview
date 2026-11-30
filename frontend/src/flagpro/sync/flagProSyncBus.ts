import {
  FlagProComputedSnapshot,
  FlagProSettings,
  SavedDashboardScenario,
} from '../types';

const API_FLAGPRO = 'http://localhost:8000/api/flagpro';
const CHANNEL_NAME = 'flagpro_live_sync_v1';
const LS_FALLBACK_SNAPSHOT_KEY = 'flagpro_latest_snapshot_cache_v1';

export type FlagProBroadcastMessage =
  | {
      type: 'snapshot_updated';
      snapshot: FlagProComputedSnapshot;
      sentAtMs: number;
    }
  | {
      type: 'apply_settings_to_chart';
      settingsPatch: Partial<FlagProSettings>;
      sentAtMs: number;
    }
  | {
      type: 'focus_box_on_chart';
      symbol: string;
      boxId: string;
      entryTimeMs: number;
      sentAtMs: number;
    };

let channelInstance: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  if (!channelInstance) {
    try {
      channelInstance = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      channelInstance = null;
    }
  }
  return channelInstance;
}

let syncTimer: number | null = null;

export interface StoredSymbolSummary {
  symbol: string;
  chart_tf: string;
  total_trades: number;
  raw_trades: number;
  win_rate: number;
  updated_at_ms: number;
}

/**
 * Publishes a freshly computed chart snapshot BOTH:
 * 1. Immediately (< 1ms) via `BroadcastChannel` to any open Dashboard tab
 * 2. Debounced (250ms) to the SQLite backend `/api/flagpro/snapshot` + localStorage fallback
 */
export function publishFlagProSnapshot(snap: FlagProComputedSnapshot): void {
  const compact: FlagProComputedSnapshot = {
    ...snap,
    // Omit heavy polygon arrays over BroadcastChannel/DB while keeping 100% of trade & setting telemetry
    chartZigZag: [],
    boxes: [],
    visibleBoxes: [],
    independentPivots: [],
    rsLines: [],
  };

  // 1. Instant cross-tab broadcast
  const ch = getChannel();
  if (ch) {
    try {
      const msg: FlagProBroadcastMessage = {
        type: 'snapshot_updated',
        snapshot: compact,
        sentAtMs: Date.now(),
      };
      ch.postMessage(msg);
    } catch {}
  }

  // 2. Local fallback cache (in case backend is restarting)
  try {
    localStorage.setItem(LS_FALLBACK_SNAPSHOT_KEY, JSON.stringify(compact));
  } catch {}

  // 3. Debounced SQLite persistence
  if (syncTimer !== null) {
    window.clearTimeout(syncTimer);
  }
  syncTimer = window.setTimeout(() => {
    fetch(`${API_FLAGPRO}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(compact),
    }).catch(() => {});
  }, 250);
}

export function sendDashboardCommandToChart(
  msg:
    | {
        type: 'apply_settings_to_chart';
        settingsPatch: Partial<FlagProSettings>;
      }
    | {
        type: 'focus_box_on_chart';
        symbol: string;
        boxId: string;
        entryTimeMs: number;
      }
): void {
  const payload: FlagProBroadcastMessage = {
    ...msg,
    sentAtMs: Date.now(),
  };
  const ch = getChannel();
  if (ch) {
    try {
      ch.postMessage(payload);
    } catch {}
  }
  fetch(`${API_FLAGPRO}/command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: msg.type, data: payload }),
  }).catch(() => {});
}

export function subscribeFlagProSync(
  listener: (msg: FlagProBroadcastMessage) => void
): () => void {
  const ch = getChannel();
  if (!ch) return () => {};
  const handler = (ev: MessageEvent<FlagProBroadcastMessage>) => {
    if (ev?.data && typeof ev.data.type === 'string') {
      listener(ev.data);
    }
  };
  ch.addEventListener('message', handler);
  return () => ch.removeEventListener('message', handler);
}

export async function fetchFlagProSymbols(): Promise<StoredSymbolSummary[]> {
  try {
    const res = await fetch(`${API_FLAGPRO}/symbols`);
    if (!res.ok) return [];
    return (await res.json()) as StoredSymbolSummary[];
  } catch {
    return [];
  }
}

export async function fetchFlagProSnapshotFromDb(
  symbol?: string
): Promise<FlagProComputedSnapshot | null> {
  try {
    const url = symbol
      ? `${API_FLAGPRO}/snapshot?symbol=${encodeURIComponent(symbol)}`
      : `${API_FLAGPRO}/snapshot`;
    const res = await fetch(url);
    if (res.ok) {
      const json = await res.json();
      if (json?.found && json.snapshot) {
        return json.snapshot as FlagProComputedSnapshot;
      }
    }
  } catch {}

  // Fallback to localStorage cache if SQLite doesn't have it yet
  try {
    const raw = localStorage.getItem(LS_FALLBACK_SNAPSHOT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as FlagProComputedSnapshot;
      if (!symbol || parsed.symbol === symbol) {
        return parsed;
      }
    }
  } catch {}
  return null;
}

export async function fetchSavedScenariosFromDb(): Promise<
  SavedDashboardScenario[]
> {
  try {
    const res = await fetch(`${API_FLAGPRO}/scenarios`);
    if (!res.ok) return [];
    return (await res.json()) as SavedDashboardScenario[];
  } catch {
    return [];
  }
}

export async function saveScenarioToDb(
  scenario: SavedDashboardScenario
): Promise<boolean> {
  try {
    const res = await fetch(`${API_FLAGPRO}/scenarios`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(scenario),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteScenarioFromDb(id: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${API_FLAGPRO}/scenarios/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export function openFlagProDashboardTab(symbol: string): void {
  const url = `${window.location.origin}${window.location.pathname}?view=flagpro-dashboard&symbol=${encodeURIComponent(symbol)}`;
  window.open(url, 'flagpro_analytics_dashboard');
}
