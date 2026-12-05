import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import { StoredRunSummary } from '../backtest/backtestApi';
import { runChunkedBacktest } from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_HTF_HISTORY_MS,
  DEFAULT_RUNOFF_MS,
} from '../backtest/runSettings';
import { BacktestTrade } from '../backtest/tradePass';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;

function makeApi(patches: Array<Record<string, unknown>>, spec: BacktestRunSpec) {
  let storedMeta: Record<string, unknown> = {};
  const summary = (): StoredRunSummary => ({
    id: spec.id,
    symbol: spec.symbol,
    fromMs: spec.fromMs,
    toMs: spec.toMs,
    stepSec: 60,
    spreadPips: 0,
    htfAlignment: 'epoch',
    tradesCount: 0,
    createdAtMs: 1,
    meta: storedMeta,
    status: 'running',
    completedUntilMs: spec.fromMs,
    chunkDays: 30,
    chunksDone: 0,
    chunksTotal: 1,
    updatedAtMs: 1,
  });
  return {
    startRun: vi.fn(async (p: { id: string; meta: Record<string, unknown> }) => {
      storedMeta = { ...p.meta };
      return summary();
    }),
    saveRunChunk: vi.fn(
      async (
        _runId: string,
        p: { trades: BacktestTrade[]; metaPatch?: Record<string, unknown> },
      ) => {
        patches.push(p.metaPatch ?? {});
        if (p.metaPatch) storedMeta = { ...storedMeta, ...p.metaPatch };
        return {
          saved: true,
          chunksDone: patches.length,
          completedUntilMs: spec.toMs,
          tradesCount: 0,
        };
      },
    ),
    setRunStatus: vi.fn(async () => summary()),
    finalizeRun: vi.fn(async () => ({ finalized: true, tradesCount: 0, toMs: spec.toMs })),
  };
}

describe('chunked backtest loads a longer HTF-only history at start (E-09)', () => {
  it('loads DEFAULT_HTF_HISTORY_MS of extra 1m for the seed, carries its weekly bars, and does not walk them', async () => {
    const s = buildOriginScenario({ prependWarmupBars: 480, onlyOneNode: true, pullbackBox1: 'after_reg' });
    const warmupMs = 2 * 86_400_000;
    const spec: BacktestRunSpec = {
      id: 'run_htf_history',
      symbol: 'XAUUSD',
      fromMs: s.tB,
      toMs: s.tB + 2 * 86_400_000,
      stepSec: 60,
      spreadPips: 0,
      htfAlignment: 'epoch',
      warmupMs,
      runoffMs: DEFAULT_RUNOFF_MS,
      pointSize: 0.01,
      digits: 2,
      settings: buildBacktestSettings(scenarioSettings()),
    };
    const histToMs = spec.fromMs - warmupMs;
    // 120 days of pre-window 1m history with multi-week swings (weekly zigzag gets pivots).
    const hist: Candle[] = [];
    for (let ts = histToMs - 120 * 86_400_000; ts < histToMs; ts += M1_MS) {
      const base = 2000 + 25 * Math.sin(ts / (10 * 86_400_000));
      hist.push({ timestamp: ts, open: base, high: base + 1, low: base - 1, close: base, volume: 0 });
    }

    const run = async (withHistory: boolean) => {
      const patches: Array<Record<string, unknown>> = [];
      const api = makeApi(patches, spec);
      const loadM1 = vi.fn(async (_sym: string, f: number, t: number): Promise<Candle[]> => {
        if (t <= histToMs) {
          return withHistory ? hist.filter((c) => c.timestamp >= f && c.timestamp < t) : [];
        }
        return s.candles1m.filter((c) => c.timestamp >= f && c.timestamp < t);
      });
      const res = await runChunkedBacktest({
        spec,
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 30, interChunkCooldownMs: 0 },
        signal: new AbortController().signal,
        onProgress: () => {},
        loadM1,
        api,
      });
      return { res, patches, loadM1 };
    };

    const { res, patches, loadM1 } = await run(true);
    expect(res.status).toBe('completed');

    // The extended history range is requested once, ONLY for the seed.
    expect(
      loadM1.mock.calls.some(
        ([, f, t]) => f === histToMs - DEFAULT_HTF_HISTORY_MS && t === histToMs,
      ),
    ).toBe(true);

    // The weekly seed carried into meta holds bars from the loaded history,
    // i.e. candles older than anything the walk window could build.
    const carry = patches[0].htfCarry as { '1W'?: Candle[] } | undefined;
    expect(carry?.['1W']?.length ?? 0).toBeGreaterThan(0);
    expect(carry!['1W']!.some((b) => b.timestamp < histToMs)).toBe(true);

    // The history is NOT walked: chunk 1 takes exactly as many steps as a run
    // whose history range is empty.
    const { patches: barePatches } = await run(false);
    expect((patches[0].stats as { steps: number }).steps).toBe(
      (barePatches[0].stats as { steps: number }).steps,
    );
  }, 120_000);
});
