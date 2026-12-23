import { Candle } from '../../types/chart';
import { HtfAlignment } from './htfBuilder';
import { BacktestRunResult } from './runner';
import { BacktestTrade } from './tradePass';

const envApiRoot = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env?.PROCHARTS_API_BASE;
const API_BASE = envApiRoot
  ? `${envApiRoot.replace(/\/$/, '')}/api/backtest`
  : 'http://127.0.0.1:8000/api/backtest';
const DAY_MS = 86_400_000;

export interface CoverageDay {
  day: string;
  bars: number;
}

export interface CoverageInfo {
  symbol: string;
  firstMs: number;
  lastMs: number;
  bars: number;
  days: CoverageDay[];
}

export interface BacktestInventoryItem {
  symbol: string;
  firstMs: number;
  lastMs: number;
  bars: number;
}

export interface ImportStatus {
  running: boolean;
  progressPct: number;
  symbol: string;
  completedDays: number;
  totalDays: number;
  barsImported: number;
  message: string;
  error: string;
  startedAtMs?: number;
  finishedAtMs?: number;
}

export type StoredRunStatus = 'running' | 'paused' | 'completed' | 'error';

export interface StoredRunSummary {
  id: string;
  symbol: string;
  fromMs: number;
  toMs: number;
  stepSec: number;
  spreadPips: number;
  htfAlignment: HtfAlignment;
  tradesCount: number;
  createdAtMs: number;
  meta: Record<string, unknown>;
  status?: StoredRunStatus;
  /** Original unnormalized status from server payload so strict callers can reject unknown statuses. */
  rawStatus?: unknown;
  completedUntilMs?: number;
  chunkDays?: number;
  chunksDone?: number;
  chunksTotal?: number;
  updatedAtMs?: number;
}

export interface StoredRun extends StoredRunSummary {
  trades: BacktestTrade[];
}

export interface DataGap {
  day: string;
  bars: number;
  expected: number;
}

export interface BacktestPresetRecord {
  id: string;
  name: string;
  description: string;
  symbol: string;
  stepSec: 60 | 300;
  spreadPips: number;
  htfAlignment: HtfAlignment;
  config: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SaveBacktestPresetInput {
  id?: string;
  name: string;
  description?: string;
  symbol?: string;
  step_sec: 60 | 300;
  spread_pips: number;
  htf_alignment: HtfAlignment;
  config: Record<string, unknown>;
}

export function mapPreset(raw: Record<string, unknown>): BacktestPresetRecord {
  const stepRaw = Number(raw.step_sec ?? raw.stepSec ?? 60);
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    description: String(raw.description ?? ''),
    symbol: String(raw.symbol ?? '').toUpperCase(),
    stepSec: stepRaw === 300 ? 300 : 60,
    spreadPips: Number(raw.spread_pips ?? raw.spreadPips ?? 0.8),
    htfAlignment: ((raw.htf_alignment ?? raw.htfAlignment) === 'epoch'
      ? 'epoch'
      : 'ny_close') as HtfAlignment,
    config:
      raw.config && typeof raw.config === 'object'
        ? (raw.config as Record<string, unknown>)
        : {},
    createdAtMs: Number(raw.created_at_ms ?? raw.createdAtMs ?? 0),
    updatedAtMs: Number(raw.updated_at_ms ?? raw.updatedAtMs ?? 0),
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const maxAttempts = 3;
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init);
      if (!res.ok) {
        let detail = '';
        try {
          const txt = await res.text();
          if (txt) detail = `: ${txt}`;
        } catch {
          // ignore
        }
        throw new Error(`HTTP ${res.status}${detail}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
      const isNetworkTypeErr = err instanceof TypeError;
      if (!isNetworkTypeErr || init?.signal?.aborted || attempt >= maxAttempts - 1) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function normalizeRunStatus(raw: unknown): StoredRunStatus {
  if (raw === 'running' || raw === 'paused' || raw === 'completed' || raw === 'error') {
    return raw;
  }
  return 'completed';
}

export function mapRunSummary(raw: Record<string, unknown>): StoredRunSummary {
  const toMs = Number(raw.to_ms ?? raw.toMs ?? 0);
  const completedRaw = raw.completed_until_ms ?? raw.completedUntilMs;
  const completedUntilMs =
    completedRaw !== undefined && completedRaw !== null
      ? Number(completedRaw)
      : toMs;
  return {
    id: String(raw.id ?? ''),
    symbol: String(raw.symbol ?? ''),
    fromMs: Number(raw.from_ms ?? raw.fromMs ?? 0),
    toMs,
    stepSec: Number(raw.step_sec ?? raw.stepSec ?? 60),
    // E-03: a missing spread_pips must fail loudly — silently trading with 0 spread is wrong.
    spreadPips: (() => {
      const v = raw.spread_pips ?? raw.spreadPips;
      if (v === undefined || v === null) {
        throw new Error('backtest run is missing spread_pips: refusing to simulate with 0 spread');
      }
      return Number(v);
    })(),
    htfAlignment: ((raw.htf_alignment ?? raw.htfAlignment) === 'epoch'
      ? 'epoch'
      : 'ny_close') as HtfAlignment,
    tradesCount: Number(raw.trades_count ?? raw.tradesCount ?? 0),
    createdAtMs: Number(raw.created_at_ms ?? raw.createdAtMs ?? 0),
    meta:
      raw.meta && typeof raw.meta === 'object'
        ? (raw.meta as Record<string, unknown>)
        : {},
    status: normalizeRunStatus(raw.status),
    ...(raw.status !== undefined ? { rawStatus: raw.status } : {}),
    completedUntilMs,
    chunkDays: Number(raw.chunk_days ?? raw.chunkDays ?? 0),
    chunksDone: Number(raw.chunks_done ?? raw.chunksDone ?? 0),
    chunksTotal: Number(raw.chunks_total ?? raw.chunksTotal ?? 0),
    updatedAtMs: Number(raw.updated_at_ms ?? raw.updatedAtMs ?? 0),
  };
}

export const backtestApi = {
  async startImport(p: {
    symbol: string;
    startDate: string;
    endDate: string;
    source?: 'dukascopy' | 'local_hcc';
    proxyUrl?: string;
  }): Promise<{ started: boolean; message: string }> {
    const raw = await fetchJson<Record<string, unknown>>(`${API_BASE}/import/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: p.symbol,
        start_date: p.startDate,
        end_date: p.endDate,
        ...(p.source ? { source: p.source } : {}),
        ...(p.proxyUrl !== undefined ? { proxy_url: p.proxyUrl } : {}),
      }),
    });
    return {
      started: Boolean(raw.started),
      message: String(raw.message ?? ''),
    };
  },

  async importStatus(): Promise<ImportStatus> {
    const raw = await fetchJson<Record<string, unknown>>(`${API_BASE}/import/status`);
    return {
      running: Boolean(raw.running),
      progressPct: Number(raw.progress_pct ?? raw.progressPct ?? 0),
      symbol: String(raw.symbol ?? ''),
      completedDays: Number(raw.completed_days ?? raw.completedDays ?? 0),
      totalDays: Number(raw.total_days ?? raw.totalDays ?? 0),
      barsImported: Number(raw.bars_imported ?? raw.barsImported ?? 0),
      message: String(raw.message ?? ''),
      error: String(raw.error ?? ''),
      startedAtMs: Number(raw.started_at_ms ?? 0),
      finishedAtMs: Number(raw.finished_at_ms ?? 0),
    };
  },

  async cancelImport(): Promise<void> {
    await fetchJson(`${API_BASE}/import/cancel`, { method: 'POST' });
  },

  async inventory(): Promise<BacktestInventoryItem[]> {
    const raw = await fetchJson<{ symbols?: Array<Record<string, unknown>> }>(`${API_BASE}/symbols`);
    const list = Array.isArray(raw.symbols) ? raw.symbols : [];
    return list.map((s) => ({
      symbol: String(s.symbol ?? ''),
      firstMs: Number(s.first_ms ?? s.firstMs ?? 0),
      lastMs: Number(s.last_ms ?? s.lastMs ?? 0),
      bars: Number(s.bars ?? 0),
    })).filter((s) => s.symbol.length > 0 && s.bars > 0);
  },

  async coverage(symbol: string): Promise<CoverageInfo> {
    const q = encodeURIComponent(symbol);
    const raw = await fetchJson<Record<string, unknown>>(`${API_BASE}/coverage?symbol=${q}`);
    const daysRaw = Array.isArray(raw.days) ? raw.days : [];
    return {
      symbol: String(raw.symbol ?? symbol),
      firstMs: Number(raw.first_ms ?? raw.firstMs ?? 0),
      lastMs: Number(raw.last_ms ?? raw.lastMs ?? 0),
      bars: Number(raw.bars ?? 0),
      days: daysRaw.map((d: Record<string, unknown>) => ({
        day: String(d.day ?? ''),
        bars: Number(d.bars ?? 0),
      })),
    };
  },

  async loadM1(
    symbol: string,
    fromMs: number,
    toMs: number,
    onPage?: (loaded: number) => void,
    signal?: AbortSignal,
  ): Promise<Candle[]> {
    const all: Candle[] = [];
    let cursorMs: number | null = fromMs;
    const symQ = encodeURIComponent(symbol);

    while (cursorMs !== null && cursorMs < toMs) {
      if (signal?.aborted) throw new Error('cancelled');
      const url: string = `${API_BASE}/candles?symbol=${symQ}&from_ms=${cursorMs}&to_ms=${toMs}&limit=100000`;
      const page: { candles: Candle[]; next_from_ms: number | null } = await fetchJson<{
        candles: Candle[];
        next_from_ms: number | null;
      }>(url, signal ? { signal } : undefined);
      if (Array.isArray(page.candles) && page.candles.length > 0) {
        for (const c of page.candles) all.push(c);
        onPage?.(all.length);
      }
      if (
        page.next_from_ms !== null &&
        page.next_from_ms !== undefined &&
        page.next_from_ms > cursorMs &&
        page.next_from_ms < toMs
      ) {
        cursorMs = page.next_from_ms;
      } else {
        cursorMs = null;
      }
    }
    return all;
  },

  async saveRun(
    result: BacktestRunResult,
    extraMeta?: { gapsAccepted?: DataGap[] },
  ): Promise<void> {
    const { spec, trades, stats } = result;
    const meta = {
      settings: spec.settings,
      stats,
      warmupMs: spec.warmupMs,
      runoffMs: spec.runoffMs,
      pointSize: spec.pointSize,
      digits: spec.digits,
      pipSize:
        spec.digits === 2 || spec.digits === 3 || spec.digits === 5
          ? spec.pointSize * 10
          : spec.pointSize,
      gapsAccepted: extraMeta?.gapsAccepted ?? [],
    };
    await fetchJson(`${API_BASE}/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: spec.id,
        symbol: spec.symbol,
        from_ms: spec.fromMs,
        to_ms: spec.toMs,
        step_sec: spec.stepSec,
        spread_pips: spec.spreadPips,
        htf_alignment: spec.htfAlignment,
        meta,
        trades,
      }),
    });
  },

  async listRuns(symbol?: string): Promise<StoredRunSummary[]> {
    const qs = symbol ? `?symbol=${encodeURIComponent(symbol)}` : '';
    const rows = await fetchJson<Array<Record<string, unknown>>>(`${API_BASE}/runs${qs}`);
    return (Array.isArray(rows) ? rows : []).map(mapRunSummary);
  },

  async getRun(
    id: string,
    opts?: {
      includeCarry?: boolean;
      includeTrades?: boolean;
      onProgress?: (loaded: number, total: number, pct: number) => void;
    },
  ): Promise<StoredRun> {
    const encodedId = encodeURIComponent(id);
    const fullQp: string[] = [];
    if (opts?.includeCarry === false) fullQp.push('include_carry=false');
    if (opts?.includeTrades === false) fullQp.push('include_trades=false');
    const fullQs = fullQp.length > 0 ? `?${fullQp.join('&')}` : '';

    if (opts?.includeTrades === false) {
      const raw = await fetchJson<Record<string, unknown>>(`${API_BASE}/runs/${encodedId}${fullQs}`);
      const summary = mapRunSummary(raw);
      return { ...summary, trades: [] };
    }

    const summaryQp: string[] = ['include_trades=false'];
    if (opts?.includeCarry === false) summaryQp.push('include_carry=false');
    const summaryUrl = `${API_BASE}/runs/${encodedId}?${summaryQp.join('&')}`;
    const pagesUrl = `${API_BASE}/runs/${encodedId}/trades/pages`;

    type PagesMeta = {
      total_trades?: number;
      total_pages?: number;
      use_full_run?: boolean;
    };

    const pagesPromise = fetchJson<PagesMeta>(pagesUrl).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : '';
      if (/^HTTP (404|405|501)\b/.test(msg)) return null;
      return null;
    });

    const [summaryRaw, pagesMeta] = await Promise.all([
      fetchJson<Record<string, unknown>>(summaryUrl),
      pagesPromise,
    ]);

    if (
      !pagesMeta ||
      pagesMeta.use_full_run === true ||
      !Number.isInteger(pagesMeta.total_pages)
    ) {
      const raw = await fetchJson<Record<string, unknown>>(`${API_BASE}/runs/${encodedId}${fullQs}`);
      const summary = mapRunSummary(raw);
      const trades = Array.isArray(raw.trades) ? (raw.trades as BacktestTrade[]) : [];
      opts?.onProgress?.(trades.length, trades.length, 100);
      return { ...summary, trades };
    }

    const summary = mapRunSummary(summaryRaw);
    const totalPages = Math.max(0, Number(pagesMeta.total_pages ?? 0));
    const expectedTotal = Math.max(0, Number(pagesMeta.total_trades ?? summary.tradesCount ?? 0));
    if (totalPages === 0) {
      opts?.onProgress?.(0, 0, 100);
      return { ...summary, trades: [] };
    }

    const pageArrays: BacktestTrade[][] = new Array(totalPages);
    const concurrency = Math.min(4, totalPages);
    let nextIdx = 0;
    let donePages = 0;
    let loadedTrades = 0;

    const worker = async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= totalPages) return;
        const page = await fetchJson<BacktestTrade[]>(`${API_BASE}/runs/${encodedId}/trades/page/${idx}`);
        const list = Array.isArray(page) ? page : [];
        pageArrays[idx] = list;
        donePages += 1;
        loadedTrades += list.length;
        const pct = Math.round((donePages / totalPages) * 100);
        opts?.onProgress?.(loadedTrades, Math.max(expectedTotal, loadedTrades), pct);
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const trades: BacktestTrade[] = [];
    for (let p = 0; p < totalPages; p++) {
      const list = pageArrays[p];
      if (!list) continue;
      pageArrays[p] = [];
      for (let i = 0; i < list.length; i++) {
        trades.push(list[i]);
      }
    }
    return { ...summary, trades };
  },

  async deleteRun(id: string): Promise<void> {
    await fetchJson(`${API_BASE}/runs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  async startRun(p: {
    id: string;
    symbol: string;
    fromMs: number;
    toMs: number;
    stepSec: number;
    spreadPips: number;
    htfAlignment: HtfAlignment;
    chunkDays: number;
    chunksTotal: number;
    meta: Record<string, unknown>;
  }): Promise<StoredRunSummary> {
    const raw = await fetchJson<Record<string, unknown>>(`${API_BASE}/runs/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: p.id,
        symbol: p.symbol,
        from_ms: p.fromMs,
        to_ms: p.toMs,
        step_sec: p.stepSec,
        spread_pips: p.spreadPips,
        htf_alignment: p.htfAlignment,
        chunk_days: p.chunkDays,
        chunks_total: p.chunksTotal,
        meta: p.meta,
      }),
    });
    return mapRunSummary(raw);
  },

  async saveRunChunk(
    runId: string,
    p: {
      chunkIdx: number;
      fromMs: number;
      toMs: number;
      trades: BacktestTrade[];
      metaPatch?: Record<string, unknown>;
    },
  ): Promise<{ saved: boolean; chunksDone: number; completedUntilMs: number; tradesCount: number }> {
    const raw = await fetchJson<Record<string, unknown>>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/chunks`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chunk_idx: p.chunkIdx,
          from_ms: p.fromMs,
          to_ms: p.toMs,
          trades: p.trades,
          ...(p.metaPatch ? { meta_patch: p.metaPatch } : {}),
        }),
      },
    );
    return {
      saved: Boolean(raw.saved),
      chunksDone: Number(raw.chunks_done ?? raw.chunksDone ?? 0),
      completedUntilMs: Number(raw.completed_until_ms ?? raw.completedUntilMs ?? p.toMs),
      tradesCount: Number(raw.trades_count ?? raw.tradesCount ?? 0),
    };
  },

  async finalizeRun(
    runId: string,
    opts?: { earlyFinalize?: boolean; metaPatch?: Record<string, unknown> },
  ): Promise<{ finalized: boolean; tradesCount: number; toMs: number }> {
    const raw = await fetchJson<Record<string, unknown>>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/finalize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          early_finalize: Boolean(opts?.earlyFinalize),
          ...(opts?.metaPatch ? { meta_patch: opts.metaPatch } : {}),
        }),
      },
    );
    return {
      finalized: Boolean(raw.finalized),
      tradesCount: Number(raw.trades_count ?? raw.tradesCount ?? 0),
      toMs: Number(raw.to_ms ?? raw.toMs ?? 0),
    };
  },

  async setRunStatus(
    runId: string,
    status: StoredRunStatus,
    metaPatch?: Record<string, unknown>,
  ): Promise<StoredRunSummary> {
    const raw = await fetchJson<Record<string, unknown>>(
      `${API_BASE}/runs/${encodeURIComponent(runId)}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status,
          ...(metaPatch ? { meta_patch: metaPatch } : {}),
        }),
      },
    );
    return mapRunSummary(raw);
  },

  async inspectWindow(
    symbol: string,
    fromMs: number,
    toMs: number,
  ): Promise<{ copiedM1: number; rebuilt: Record<string, number> }> {
    const raw = await fetchJson<Record<string, unknown>>(`${API_BASE}/inspect-window`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol,
        from_ms: fromMs,
        to_ms: toMs,
      }),
    });
    return {
      copiedM1: Number(raw.copied_m1 ?? raw.copiedM1 ?? 0),
      rebuilt:
        raw.rebuilt && typeof raw.rebuilt === 'object'
          ? (raw.rebuilt as Record<string, number>)
          : {},
    };
  },

  async listPresets(): Promise<BacktestPresetRecord[]> {
    const rows = await fetchJson<Array<Record<string, unknown>>>(`${API_BASE}/presets`);
    return (Array.isArray(rows) ? rows : []).map(mapPreset);
  },

  async getPreset(presetRef: string): Promise<BacktestPresetRecord> {
    const raw = await fetchJson<Record<string, unknown>>(
      `${API_BASE}/presets/${encodeURIComponent(presetRef)}`,
    );
    return mapPreset(raw);
  },

  async savePreset(input: SaveBacktestPresetInput): Promise<BacktestPresetRecord> {
    const raw = await fetchJson<Record<string, unknown>>(`${API_BASE}/presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return mapPreset(raw);
  },

  async deletePreset(presetRef: string): Promise<boolean> {
    const raw = await fetchJson<{ deleted?: boolean }>(
      `${API_BASE}/presets/${encodeURIComponent(presetRef)}`,
      { method: 'DELETE' },
    );
    return Boolean(raw.deleted);
  },

  async startServerRun(payload: {
    spec: unknown;
    engineSettings: unknown;
    resumeRunId?: string;
    gapsAccepted?: DataGap[];
    coresOverride?: number;
  }): Promise<{ started: boolean; runId: string | null; reason?: string }> {
    return fetchJson<{ started: boolean; runId: string | null; reason?: string }>(
      `${API_BASE}/exec/start`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
  },

  async getServerRunProgress(): Promise<{
    running: boolean;
    runId: string | null;
    symbol: string | null;
    status: 'idle' | 'running' | 'completed' | 'paused' | 'cancelled' | 'error';
    chunkProgress: {
      chunkIdx: number;
      chunksDone: number;
      chunksTotal: number;
      overallPct: number;
      stage: string;
      stageFa: string;
      completedUntilMs: number;
      savedTradesCount: number;
    } | null;
    startedAtMs: number;
    stoppingMode: 'pausing' | 'cancelling' | null;
    error: string;
  }> {
    return fetchJson(`${API_BASE}/exec/status`);
  },

  async pauseServerRun(): Promise<{ ok: boolean }> {
    return fetchJson<{ ok: boolean }>(`${API_BASE}/exec/pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  },

  async cancelServerRun(): Promise<{ ok: boolean }> {
    return fetchJson<{ ok: boolean }>(`${API_BASE}/exec/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  },

  async calibrateServerHardware(
    payload: { stepSec?: 60 | 300; probeBars?: number },
    signal?: AbortSignal,
  ): Promise<{
    workerMode: 'smart_auto';
    runtime: 'node';
    detectedCores: number;
    recommendedWorkers: number;
    barsPerSec: number;
    chunkDays: number;
    interChunkCooldownMs: number;
    elapsedMs: number;
    samples: Array<{ workers: number; barsPerSec: number; elapsedMs: number }>;
    calibratedAtMs: number;
  }> {
    return fetchJson(`${API_BASE}/exec/calibrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  },

  async getWarmupCache(cacheKey: string, signal?: AbortSignal): Promise<unknown[] | null> {
    const res = await fetch(`${API_BASE}/warmup-cache/${encodeURIComponent(cacheKey)}`, { signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { timelines?: unknown[] };
    return Array.isArray(data.timelines) ? data.timelines : null;
  },

  async saveWarmupCache(cacheKey: string, timelines: unknown[], signal?: AbortSignal): Promise<void> {
    await fetchJson<{ ok: boolean }>(`${API_BASE}/warmup-cache`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cacheKey, timelines }),
      signal,
    });
  },
};

function formatUtcDay(tsMs: number): string {
  return new Date(tsMs).toISOString().slice(0, 10);
}

/**
 * Flags weekdays (Mon-Fri UTC) in `[fromMs, toMs)` whose bar count is strictly below 60%
 * of the median bar count of all weekdays in `[fromMs, toMs)`. Saturdays are ignored;
 * Sundays are not required.
 */
export function findDataGaps(
  cov: CoverageInfo,
  fromMs: number,
  toMs: number,
): DataGap[] {
  if (toMs <= fromMs) return [];

  const barsByDay = new Map<string, number>();
  for (const d of cov.days) {
    barsByDay.set(d.day, d.bars);
  }

  const startDayMs = Math.floor(fromMs / DAY_MS) * DAY_MS;
  const endDayExclusiveMs = Math.ceil(toMs / DAY_MS) * DAY_MS;

  const weekdays: Array<{ day: string; bars: number }> = [];
  for (let dayMs = startDayMs; dayMs < endDayExclusiveMs; dayMs += DAY_MS) {
    // Only include UTC days that actually overlap `[fromMs, toMs)`
    if (dayMs + DAY_MS <= fromMs || dayMs >= toMs) continue;
    const dow = new Date(dayMs).getUTCDay(); // 0=Sun, 1..5=Mon..Fri, 6=Sat
    if (dow === 0 || dow === 6) continue;
    const dayStr = formatUtcDay(dayMs);
    weekdays.push({ day: dayStr, bars: barsByDay.get(dayStr) ?? 0 });
  }

  if (weekdays.length === 0) return [];

  const sortedCounts = weekdays.map((w) => w.bars).sort((a, b) => a - b);
  const mid = Math.floor(sortedCounts.length / 2);
  const median =
    sortedCounts.length % 2 === 1
      ? sortedCounts[mid]
      : Math.round((sortedCounts[mid - 1] + sortedCounts[mid]) / 2);

  if (median <= 0) {
    return weekdays.map((w) => ({ day: w.day, bars: w.bars, expected: 1440 }));
  }

  const threshold = median * 0.6;
  return weekdays
    .filter((w) => w.bars < threshold)
    .map((w) => ({ day: w.day, bars: w.bars, expected: median }));
}
