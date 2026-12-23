import type { Candle } from '../../types/chart';
import {
  mapRunSummary,
  type DataGap,
  type StoredRunSummary,
} from '../backtest/backtestApi';
import {
  type ChunkedApiAdapter,
  type ChunkedBacktestResult,
  type ChunkedRunProgress,
  runChunkedBacktest,
} from '../backtest/chunkedRunner';
import type { BacktestEngineSettings } from '../backtest/engineSettings';
import {
  calibrateOptimalWorkers,
  type HardwareCalibrationResult,
} from '../backtest/hardwareCalibrator';
import type { BacktestRunSpec } from '../backtest/runSettings';

export interface ServerBacktestExecStatus {
  running: boolean;
  runId: string | null;
  symbol: string | null;
  status: 'idle' | 'running' | 'completed' | 'paused' | 'cancelled' | 'error';
  chunkProgress: ChunkedRunProgress | null;
  startedAtMs: number;
  stoppingMode: 'pausing' | 'cancelling' | null;
  error: string;
  lastResult: ChunkedBacktestResult | null;
}

export interface StartServerBacktestPayload {
  spec: BacktestRunSpec;
  engineSettings: BacktestEngineSettings;
  resumeRunId?: string;
  gapsAccepted?: DataGap[];
  apiBase?: string;
  coresOverride?: number;
}

async function fetchJsonHttp<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as T;
}

function createApiClient(rootUrl: string) {
  const apiBase = `${rootUrl.replace(/\/$/, '')}/api/backtest`;

  const loadM1 = async (
    symbol: string,
    fromMs: number,
    toMs: number,
    onPage?: (loaded: number) => void,
    signal?: AbortSignal
  ): Promise<Candle[]> => {
    const out: Candle[] = [];
    let cursor: number | null = fromMs;
    while (cursor !== null && cursor < toMs) {
      if (signal?.aborted) throw new Error('cancelled');
      const qs = new URLSearchParams({
        symbol,
        from_ms: String(cursor),
        to_ms: String(toMs),
        limit: '50000',
      });
      const page: { candles?: Candle[]; next_from_ms?: number | null } = await fetchJsonHttp(
        `${apiBase}/candles?${qs.toString()}`,
        { signal }
      );
      const list = Array.isArray(page.candles) ? page.candles : [];
      for (let i = 0; i < list.length; i++) out.push(list[i]);
      onPage?.(out.length);
      cursor = typeof page.next_from_ms === 'number' ? page.next_from_ms : null;
    }
    return out;
  };

  const getRunWithCarry = async (runId: string): Promise<StoredRunSummary> => {
    const raw = await fetchJsonHttp<Record<string, unknown>>(
      `${apiBase}/runs/${encodeURIComponent(runId)}?include_carry=true&include_trades=false`
    );
    return mapRunSummary(raw);
  };

  const deleteRun = async (runId: string): Promise<void> => {
    await fetchJsonHttp(`${apiBase}/runs/${encodeURIComponent(runId)}`, { method: 'DELETE' });
  };

  const adapter: ChunkedApiAdapter = {
    async startRun(p) {
      const raw = await fetchJsonHttp<Record<string, unknown>>(`${apiBase}/runs/start`, {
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
    async saveRunChunk(runId, p) {
      const raw = await fetchJsonHttp<Record<string, unknown>>(
        `${apiBase}/runs/${encodeURIComponent(runId)}/chunks`,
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
        }
      );
      return {
        saved: Boolean(raw.saved),
        chunksDone: Number(raw.chunks_done ?? raw.chunksDone ?? 0),
        completedUntilMs: Number(raw.completed_until_ms ?? raw.completedUntilMs ?? p.toMs),
        tradesCount: Number(raw.trades_count ?? raw.tradesCount ?? 0),
      };
    },
    async finalizeRun(runId, opts) {
      const raw = await fetchJsonHttp<Record<string, unknown>>(
        `${apiBase}/runs/${encodeURIComponent(runId)}/finalize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            early_finalize: Boolean(opts?.earlyFinalize),
            ...(opts?.metaPatch ? { meta_patch: opts.metaPatch } : {}),
          }),
        }
      );
      return {
        finalized: Boolean(raw.finalized),
        id: String(raw.id ?? runId),
        tradesCount: Number(raw.trades_count ?? raw.tradesCount ?? 0),
        toMs: Number(raw.to_ms ?? raw.toMs ?? 0),
        chunksDone: Number(raw.chunks_done ?? raw.chunksDone ?? 0),
        chunksTotal: Number(raw.chunks_total ?? raw.chunksTotal ?? 0),
        partial: Boolean(raw.partial),
      };
    },
    async setRunStatus(runId, status, metaPatch) {
      const raw = await fetchJsonHttp<Record<string, unknown>>(
        `${apiBase}/runs/${encodeURIComponent(runId)}/status`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status,
            ...(metaPatch ? { meta_patch: metaPatch } : {}),
          }),
        }
      );
      return mapRunSummary(raw);
    },
  };

  return { loadM1, getRunWithCarry, deleteRun, adapter };
}

export class BacktestExecutionManager {
  private abortController: AbortController | null = null;
  private abortReason: 'pause' | 'cancel' = 'cancel';
  private state: ServerBacktestExecStatus = {
    running: false,
    runId: null,
    symbol: null,
    status: 'idle',
    chunkProgress: null,
    startedAtMs: 0,
    stoppingMode: null,
    error: '',
    lastResult: null,
  };

  getStatus(): ServerBacktestExecStatus {
    return { ...this.state };
  }

  start(payload: StartServerBacktestPayload): { started: boolean; runId: string | null; reason?: string } {
    if (this.state.running) {
      return { started: false, runId: this.state.runId, reason: 'already_running' };
    }
    const spec = payload.spec;
    const ac = new AbortController();
    this.abortController = ac;
    this.abortReason = 'cancel';
    this.state = {
      running: true,
      runId: spec.id,
      symbol: spec.symbol,
      status: 'running',
      chunkProgress: {
        chunkIdx: 0,
        chunksDone: 0,
        chunksTotal: 1,
        overallPct: 0,
        stage: 'loading',
        stageFa: payload.resumeRunId
          ? 'در حال دریافت وضعیت تکهٔ قبلی و ادامهٔ اجرا...'
          : 'در حال آماده‌سازی تکه اول در بک‌اند...',
        completedUntilMs: spec.fromMs,
        savedTradesCount: 0,
      },
      startedAtMs: Date.now(),
      stoppingMode: null,
      error: '',
      lastResult: null,
    };

    const env = (
      globalThis as { process?: { env?: Record<string, string | undefined> } }
    ).process?.env;
    const apiRoot = payload.apiBase || env?.PROCHARTS_API_BASE || 'http://127.0.0.1:8000';
    const client = createApiClient(apiRoot);

    void (async () => {
      try {
        const resumeFromRun = payload.resumeRunId
          ? await client.getRunWithCarry(payload.resumeRunId)
          : undefined;
        const result = await runChunkedBacktest({
          // The worker store handles both batches. Never round-trip raw
          // warm-up timelines through the older JSON cache as well.
          separateWarmup: env?.FLAGPRO_STRUCTURE_CACHE === '1' &&
            env.FLAGPRO_SEPARATE_WARMUP === '1' && !!env.FLAGPRO_SQLITE_PATH,
          spec,
          engineSettings: payload.engineSettings,
          resumeFromRun,
          gapsAccepted: payload.gapsAccepted ?? [],
          signal: ac.signal,
          getAbortReason: () => this.abortReason,
          coresOverride: payload.coresOverride,
          loadM1: client.loadM1,
          api: client.adapter,
          onProgress: (p) => {
            this.state = { ...this.state, chunkProgress: p };
          },
        });
        this.state = {
          ...this.state,
          running: false,
          stoppingMode: null,
          status: result.status,
          lastResult: result,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === 'cancelled') {
          const pausedBeforeStart = Boolean(payload.resumeRunId) && this.abortReason === 'pause';
          if (!pausedBeforeStart && spec.id) {
            await client.deleteRun(spec.id).catch(() => {});
          }
          this.state = {
            ...this.state,
            running: false,
            stoppingMode: null,
            status: pausedBeforeStart ? 'paused' : 'cancelled',
            error: '',
          };
        } else {
          this.state = {
            ...this.state,
            running: false,
            stoppingMode: null,
            status: 'error',
            error: msg,
          };
        }
      } finally {
        if (this.abortController === ac) {
          this.abortController = null;
        }
      }
    })();

    return { started: true, runId: spec.id };
  }

  pause(): { ok: boolean } {
    if (!this.abortController || !this.state.running) return { ok: false };
    this.abortReason = 'pause';
    this.state = { ...this.state, stoppingMode: 'pausing' };
    this.abortController.abort();
    return { ok: true };
  }

  cancel(): { ok: boolean } {
    if (!this.abortController || !this.state.running) return { ok: false };
    this.abortReason = 'cancel';
    this.state = { ...this.state, stoppingMode: 'cancelling' };
    this.abortController.abort();
    return { ok: true };
  }

  async calibrate(params: {
    stepSec?: 60 | 300;
    coresOverride?: number;
    probeBars?: number;
  }): Promise<HardwareCalibrationResult> {
    if (this.state.running) {
      throw new Error('هنگام اجرای بک‌تست نمی‌توان کالیبراسیون انجام داد.');
    }
    return calibrateOptimalWorkers({
      runtime: 'node',
      stepSec: params.stepSec === 300 ? 300 : 60,
      coresOverride:
        params.coresOverride ??
        (globalThis as { __prochartsCpuCount?: number }).__prochartsCpuCount,
      probeBars: params.probeBars,
    });
  }
}
