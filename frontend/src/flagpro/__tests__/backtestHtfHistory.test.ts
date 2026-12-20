import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import { StoredRunSummary } from '../backtest/backtestApi';
import { AsOfMtfSlicer, buildSeedHtfFromM1 } from '../backtest/asOfSlicer';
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
  it('reuses overlapping M1 ranges and restores a partially formed week without future bars', async () => {
    const day = 1440 * M1_MS;
    const start = Date.UTC(2026, 2, 4, 12, 17);
    const spec: BacktestRunSpec = {
      id: 'rolling', symbol: 'XAUUSD', fromMs: start + 5 * day, toMs: start + 8 * day,
      stepSec: 60, htfAlignment: 'ny_close', warmupMs: 5 * day, runoffMs: day,
      pointSize: 0.01, digits: 2, spreadPips: 0, settings: buildBacktestSettings(scenarioSettings()),
    };
    const all = Array.from({ length: 10 * 1440 }, (_, i) => ({
      timestamp: start - day + i * M1_MS, open: i, high: i + 1, low: i - 1, close: i, volume: 1,
    }));
    const loaded = new Set<number>();
    const reference = new AsOfMtfSlicer(all, spec.htfAlignment);
    await runChunkedBacktest({
      spec, api: makeApi([], spec), signal: new AbortController().signal, onProgress: () => {},
      engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 1, interChunkCooldownMs: 0 },
      loadM1: async (_, from, to) => {
        const bars = all.filter(c => c.timestamp >= from && c.timestamp < to);
        expect(bars.some(b => loaded.has(b.timestamp))).toBe(false);
        bars.forEach(b => loaded.add(b.timestamp));
        return bars;
      },
      executeChunk: async ({ spec: s, m1, seedHtf, seedLastClosed, extend }) => {
        const first = s.fromMs - s.warmupMs;
        expect(seedHtf).toEqual(buildSeedHtfFromM1(all, first, spec.htfAlignment));
        const slicer = new AsOfMtfSlicer(m1, spec.htfAlignment, undefined, seedHtf, seedLastClosed);
        expect(slicer.advanceTo(s.fromMs).mtfCandles).toEqual(reference.advanceTo(s.fromMs).mtfCandles);
        expect(m1[m1.length - 1].timestamp).toBe(s.toMs + day - M1_MS);
        if (extend) await extend.loadMore(s.toMs + day, extend.untilMs);
        return { spec: s, trades: [], timelines: [],
          stats: { steps: 0, nodes: 0, trades: 0, openTrades: 0, elapsedMs: 0 } };
      },
    });
    expect(loaded.size).toBe(all.length);
  });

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
