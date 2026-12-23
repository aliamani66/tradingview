import type { BacktestTrade } from '../backtest/tradePass';
import {
  ExitStrategyModel,
  FlagProComputedSnapshot,
  FlagProSettings,
  SavedDashboardScenario,
  SimulatedTradeSetup,
  StopLossMode,
} from '../types';

const API_FLAGPRO = 'http://localhost:8000/api/flagpro';
const CHANNEL_NAME = 'flagpro_live_sync_v1';
const LS_FALLBACK_SNAPSHOT_KEY = 'flagpro_latest_snapshot_cache_v1';
export const LS_PENDING_SETTINGS_CMD_KEY = 'flagpro_pending_chart_settings_cmd_v1';
export const LAST_APPLIED_CMD_TS_KEY = 'pro_charts_flagpro_last_applied_cmd_ts_v1';

export interface PendingChartSettingsCommand {
  type: 'apply_settings_to_chart';
  settingsPatch: Partial<FlagProSettings>;
  appliedAtMs: number;
}

export function readPendingChartSettingsCommand(): PendingChartSettingsCommand | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LS_PENDING_SETTINGS_CMD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingChartSettingsCommand>;
    if (
      parsed?.type !== 'apply_settings_to_chart' ||
      !parsed.settingsPatch ||
      typeof parsed.settingsPatch !== 'object' ||
      typeof parsed.appliedAtMs !== 'number'
    ) {
      return null;
    }
    return parsed as PendingChartSettingsCommand;
  } catch {
    return null;
  }
}

export function writeMergedPendingChartSettingsCommand(
  patch: Partial<FlagProSettings>,
  nowMs = Date.now()
): PendingChartSettingsCommand {
  const existing = readPendingChartSettingsCommand();
  let lastAppliedTs = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      const rawTs = Number(localStorage.getItem(LAST_APPLIED_CMD_TS_KEY) ?? 0);
      if (Number.isFinite(rawTs)) lastAppliedTs = rawTs;
    }
  } catch {}

  const prevPatch = existing?.settingsPatch ?? {};
  const mergedPatch: Partial<FlagProSettings> = {
    ...prevPatch,
    ...patch,
    ...(prevPatch.zigzag || patch.zigzag
      ? {
          zigzag: {
            ...(prevPatch.zigzag ?? {}),
            ...(patch.zigzag ?? {}),
          } as FlagProSettings['zigzag'],
        }
      : {}),
    ...(prevPatch.timeframes || patch.timeframes
      ? {
          timeframes: {
            ...(prevPatch.timeframes ?? {}),
            ...(patch.timeframes ?? {}),
          } as FlagProSettings['timeframes'],
        }
      : {}),
  };

  const appliedAtMs = Math.max(
    nowMs,
    (existing?.appliedAtMs ?? 0) + 1,
    lastAppliedTs + 1
  );
  const cmd: PendingChartSettingsCommand = {
    type: 'apply_settings_to_chart',
    settingsPatch: mergedPatch,
    appliedAtMs,
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LS_PENDING_SETTINGS_CMD_KEY, JSON.stringify(cmd));
    }
  } catch {}
  return cmd;
}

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
    }
  | {
      type: 'inspect_backtest_trade';
      symbol: string;
      trade: BacktestTrade;
      exitModel?: ExitStrategyModel;
      slMode?: StopLossMode;
      mode?: 'replay' | 'normal';
      sentAtMs: number;
    }
  | {
      type: 'show_journal_trades_on_chart';
      symbol: string;
      trades: BacktestTrade[];
      sentAtMs: number;
    }
  | {
      type: 'chart_ping';
      sentAtMs: number;
    }
  | {
      type: 'chart_pong';
      symbol: string;
      sentAtMs: number;
    };

type Snapshot = FlagProComputedSnapshot;
type Rows = (number | SimulatedTradeSetup)[];
type Full = { type: 'snapshot_updated'; snapshot: Snapshot; source: string; version: number; sentAtMs: number };
type Patch = {
  type: 'snapshot_patch'; source: string; version: number; base: number; sentAtMs: number;
  header: Omit<Snapshot,'trades'|'allEvaluatedTrades'>;
  trades: Rows; allEvaluatedTrades: Rows;
};
type Wire = FlagProBroadcastMessage | Full | Patch | {type:'snapshot_request'; source?:string};

const source = globalThis.crypto?.randomUUID?.() ?? String(Math.random());
let version = 0;
let latest: Full | undefined;

// Snapshot values are plain data. Preserve optional fields and array order.
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a,b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(b,key) ||
        !sameValue((a as Record<string,unknown>)[key], (b as Record<string,unknown>)[key])) return false;
  }
  return true;
}

// Numeric entries reuse rows at exact indices of the previous version. IDs are only
// lookup hints. This also handles duplicate IDs, deletions and order changes.
function diffRows(before: SimulatedTradeSetup[], next: SimulatedTradeSetup[]): Rows {
  const byId = new Map(before.map((t,i) => [t.id,i]));
  return next.map((row,i) => {
    const index = before[i]?.id === row.id ? i : byId.get(row.id);
    return index !== undefined && sameValue(before[index], row) ? index : row;
  });
}

function restoreRows(before: SimulatedTradeSetup[], rows: Rows) {
  return rows.map(row => typeof row === 'number' ? before[row] : row);
}

function broadcastSnapshot(snapshot: Snapshot) {
  const previous = latest;
  const sentAtMs = Date.now();
  latest = {type:'snapshot_updated', snapshot, source, version:++version, sentAtMs};
  if (!previous || previous.snapshot.symbol !== snapshot.symbol ||
      previous.snapshot.chartTf !== snapshot.chartTf) {
    postToBroadcast(latest);
    return;
  }
  const {trades, allEvaluatedTrades, ...header} = snapshot;
  postToBroadcast({type:'snapshot_patch', source, version, base:previous.version, sentAtMs, header,
    trades:diffRows(previous.snapshot.trades,trades),
    allEvaluatedTrades:diffRows(previous.snapshot.allEvaluatedTrades,allEvaluatedTrades)});
}

function postToBroadcast(payload: Wire): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.postMessage(payload);
    ch.close?.();
  } catch {}
}

let syncTimer: number | null = null;
let broadcastTimer: number | null = null;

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
 * 1. Debounced (350ms) via `BroadcastChannel` to any open Dashboard tab
 * 2. Debounced (900ms) to localStorage fallback + SQLite backend `/api/flagpro/snapshot`
 */
export function publishFlagProSnapshot(snap: FlagProComputedSnapshot): void {
  const buildCompact = (): FlagProComputedSnapshot => ({
    ...snap,
    // Omit heavy polygon arrays over BroadcastChannel/DB while keeping 100% of trade & setting telemetry
    chartZigZag: [],
    boxes: [],
    visibleBoxes: [],
    independentPivots: [],
    rsLines: [],
  });

  // 1. Coalesced cross-tab broadcast (350ms)
  if (broadcastTimer !== null) {
    window.clearTimeout(broadcastTimer);
  }
  broadcastTimer = window.setTimeout(() => {
    broadcastTimer = null;
    broadcastSnapshot(buildCompact());
  }, 350);

  // 2. Both persistent destinations still receive a complete snapshot.
  if (syncTimer !== null) {
    window.clearTimeout(syncTimer);
  }
  syncTimer = window.setTimeout(() => {
    syncTimer = null;
    const body = JSON.stringify(buildCompact());
    try {
      localStorage.setItem(LS_FALLBACK_SNAPSHOT_KEY, body);
    } catch {}
    fetch(`${API_FLAGPRO}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }).catch(() => {});
  }, 900);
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
    | {
        type: 'inspect_backtest_trade';
        symbol: string;
        trade: BacktestTrade;
        exitModel?: ExitStrategyModel;
        slMode?: StopLossMode;
        mode?: 'replay' | 'normal';
      }
    | {
        type: 'show_journal_trades_on_chart';
        symbol: string;
        trades: BacktestTrade[];
      }
): void {
  if (msg.type === 'apply_settings_to_chart') {
    const cmd = writeMergedPendingChartSettingsCommand(msg.settingsPatch);
    postToBroadcast({
      type: 'apply_settings_to_chart',
      settingsPatch: msg.settingsPatch,
      sentAtMs: cmd.appliedAtMs,
    });
    return;
  }
  const payload: FlagProBroadcastMessage = {
    ...msg,
    sentAtMs: Date.now(),
  };
  postToBroadcast(payload);
}

export function sendChartPong(symbol: string): void {
  postToBroadcast({
    type: 'chart_pong',
    symbol,
    sentAtMs: Date.now(),
  });
}

export function isChartTabOpen(timeoutMs = 600): Promise<boolean> {
  if (typeof BroadcastChannel === 'undefined') {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let tempCh: BroadcastChannel | null = null;
    try {
      tempCh = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      resolve(false);
      return;
    }

    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      if (tempCh) {
        try {
          if (typeof tempCh.removeEventListener === 'function') {
            tempCh.removeEventListener('message', onMsg as EventListener);
          } else {
            tempCh.onmessage = null;
          }
          tempCh.close?.();
        } catch {}
      }
      resolve(ok);
    };

    const onMsg = (ev: MessageEvent<FlagProBroadcastMessage>) => {
      if (ev?.data?.type === 'chart_pong') {
        finish(true);
      }
    };

    if (typeof tempCh.addEventListener === 'function') {
      tempCh.addEventListener('message', onMsg as EventListener);
    } else {
      tempCh.onmessage = onMsg;
    }

    const timer = globalThis.setTimeout(() => finish(false), timeoutMs);

    try {
      const ping: FlagProBroadcastMessage = {
        type: 'chart_ping',
        sentAtMs: Date.now(),
      };
      tempCh.postMessage(ping);
    } catch {
      finish(false);
    }
  });
}

export function subscribeFlagProSync(
  listener: (msg: FlagProBroadcastMessage) => void,
  receiveSnapshots = true,
): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  let ch: BroadcastChannel;
  try {
    ch = new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return () => {};
  }
  const bases = new Map<string, Full>();
  const accept = (full: Full) => {
    bases.delete(full.source);
    if (bases.size >= 4) bases.delete(bases.keys().next().value!);
    bases.set(full.source,full);
    listener(full);
  };
  const handler = (ev: MessageEvent<Wire>) => {
    const msg = ev?.data;
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'snapshot_request') {
      if (!receiveSnapshots && latest && (!msg.source || msg.source === source)) postToBroadcast(latest);
      return;
    }
    if (msg.type === 'snapshot_patch') {
      if (!receiveSnapshots) return;
      const prev = bases.get(msg.source);
      if (prev && prev.version >= msg.version) return;
      const request = () => postToBroadcast({type:'snapshot_request',source:msg.source});
      if (!prev || prev.version !== msg.base || msg.version !== msg.base+1 ||
          prev.snapshot.symbol !== msg.header.symbol || prev.snapshot.chartTf !== msg.header.chartTf) {
        request();
        return;
      }
      const trades = restoreRows(prev.snapshot.trades,msg.trades);
      const allEvaluatedTrades = restoreRows(prev.snapshot.allEvaluatedTrades,msg.allEvaluatedTrades);
      if (trades.some(t=>!t) || allEvaluatedTrades.some(t=>!t)) { request(); return; }
      accept({type:'snapshot_updated',source:msg.source,version:msg.version,sentAtMs:msg.sentAtMs,
        snapshot:{...msg.header,trades,allEvaluatedTrades}});
      return;
    }
    if (msg.type === 'snapshot_updated') {
      if (!receiveSnapshots) return;
      if ('version' in msg) {
        if ((bases.get(msg.source)?.version ?? -1) < msg.version) accept(msg);
        return;
      }
    }
    listener(msg);
  };
  if (typeof ch.addEventListener === 'function') {
    ch.addEventListener('message', handler);
    if (receiveSnapshots) postToBroadcast({type:'snapshot_request'});
    return () => {
      try {
        ch.removeEventListener('message', handler);
        ch.close?.();
      } catch {}
    };
  }
  ch.onmessage = handler;
  if (receiveSnapshots) postToBroadcast({type:'snapshot_request'});
  return () => {
    try {
      ch.onmessage = null;
      ch.close?.();
    } catch {}
  };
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
