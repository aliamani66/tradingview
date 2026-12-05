import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import { StoredRunSummary } from '../backtest/backtestApi';
import { runChunkedBacktest, stitchClientTrades } from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import { runBacktestSync } from '../backtest/runner';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { BacktestTrade } from '../backtest/tradePass';
import { buildOriginScenario, OriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;

function makeSpecForScenario(
  s: OriginScenario,
  overrides: Partial<BacktestRunSpec> = {},
): BacktestRunSpec {
  const base = scenarioSettings();
  return {
    id: 'run_node_carry',
    symbol: 'XAUUSD',
    fromMs: s.tB,
    toMs: s.tEnd,
    stepSec: 60,
    spreadPips: 0,
    htfAlignment: 'epoch',
    warmupMs: DEFAULT_WARMUP_MS,
    runoffMs: DEFAULT_RUNOFF_MS,
    pointSize: 0.01,
    digits: 2,
    settings: buildBacktestSettings(base),
    ...overrides,
  };
}

describe('backtestNodeCarry (K-02)', () => {
  it(
    'chunked [A, B) with carried node state equals one-shot [A-1d, B); the node born in chunk 1 keeps its first-seen and is not re-walked in chunk 2',
    async () => {
      const s = buildOriginScenario({ prependWarmupBars: 480, onlyOneNode: true, pullbackBox1: 'before_reg' });
      // In this scenario the node is first seen at tB+134m and enters at tB+203m; the border sits
      // between the two, so the node's birth must be carried from chunk 1 into chunk 2.
      // (E-04: the `after_reg` variant's entry was a rename-revived expired order and no longer trades.)
      const a = s.tB + 170 * M1_MS;
      const x = 1440 * M1_MS; // exactly 1 day -> chunkDays 1 splits [a-1d, tEnd) at a
      const spec = makeSpecForScenario(s, { fromMs: a - x, toMs: s.tEnd });

      const oneShot = runBacktestSync({ spec, m1: s.candles1m });
      expect(oneShot.trades.length).toBeGreaterThan(0);

      const savedChunks: BacktestTrade[][] = [];
      const patches: Array<Record<string, unknown>> = [];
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
        chunkDays: 1,
        chunksDone: 0,
        chunksTotal: 2,
        updatedAtMs: 1,
      });

      const apiMock = {
        startRun: vi.fn(async (p: { id: string; meta: Record<string, unknown> }) => {
          storedMeta = { ...p.meta };
          return summary();
        }),
        saveRunChunk: vi.fn(
          async (
            _runId: string,
            p: { chunkIdx: number; fromMs: number; toMs: number; trades: BacktestTrade[]; metaPatch?: Record<string, unknown> },
          ) => {
            savedChunks.push(p.trades);
            patches.push(p.metaPatch ?? {});
            if (p.metaPatch) storedMeta = { ...storedMeta, ...p.metaPatch };
            return {
              saved: true,
              chunksDone: savedChunks.length,
              completedUntilMs: p.toMs,
              tradesCount: savedChunks.reduce((acc, c) => acc + c.length, 0),
            };
          },
        ),
        setRunStatus: vi.fn(async () => summary()),
        finalizeRun: vi.fn(async () => ({ finalized: true, tradesCount: savedChunks.flat().length, toMs: spec.toMs })),
      };

      const loadM1Mock = vi.fn(async (_sym: string, f: number, t: number): Promise<Candle[]> =>
        s.candles1m.filter((c) => c.timestamp >= f && c.timestamp < t),
      );

      const res = await runChunkedBacktest({
        spec,
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 1, interChunkCooldownMs: 0 },
        signal: new AbortController().signal,
        onProgress: () => {},
        loadM1: loadM1Mock,
        api: apiMock,
      });
      expect(res.status).toBe('completed');

      const sorted = (list: BacktestTrade[]) =>
        [...list].sort((p, q) => p.entryTimeMs - q.entryTimeMs || p.nodeKey.localeCompare(q.nodeKey));

      // Parity guard: the stitched chunked trades must equal the one-shot trades exactly
      // (node identity, entry, and labelFirstSeenMs of the node born in chunk 1).
      const stitched = stitchClientTrades(savedChunks);
      expect(sorted(stitched)).toEqual(sorted(oneShot.trades));

      // Carry is persisted after chunk 1 so a resumed run restores node state.
      const carry = storedMeta.nodeCarry as { timelines: unknown[]; spentNodeKeys: string[] } | undefined;
      expect(carry).toBeDefined();
      expect(carry!.spentNodeKeys.length).toBeGreaterThan(0);

      // The carried chunk must not re-walk the warm-up: without carry, chunk 2 re-walks the whole
      // warm-up (as many steps as the entire one-shot run); with carry it walks only [a, tEnd).
      const steps2 =
        (patches[1].stats as { steps: number }).steps - (patches[0].stats as { steps: number }).steps;
      expect(steps2).toBeLessThan((oneShot.stats as { steps: number }).steps);
    },
    120_000,
  );

  it(
    'K-05: with the REAL executeChunk, a multi-node run with a long trade open across the chunk border equals the one-shot run',
    async () => {
      const s = buildOriginScenario({ prependWarmupBars: 480, onlyOneNode: true, pullbackBox1: 'before_reg' });

      // Probe run to find a long-held trade, so the border can be placed inside its holding period.
      // A trade still open at the end of the series (exitTimeMs 0) effectively exits at `tEnd`.
      const probe = runBacktestSync({
        spec: makeSpecForScenario(s, { fromMs: s.tB - 1440 * M1_MS, toMs: s.tEnd }),
        m1: s.candles1m,
      });
      const effExit = (t: { isClosed: boolean; exitTimeMs: number }) =>
        t.isClosed ? t.exitTimeMs : s.tEnd;
      const crossing = [...probe.trades]
        .filter((t) => effExit(t) - t.entryTimeMs >= 120 * M1_MS)
        .sort((p, q) => effExit(q) - q.entryTimeMs - (effExit(p) - p.entryTimeMs))[0];
      expect(crossing).toBeDefined();
      // Border strictly inside [entry, exit), and at most one chunk-day after the entry so chunk 1
      // sees the entry itself (the extension path, K-01, follows it past the border).
      const hold = effExit(crossing) - crossing.entryTimeMs;
      const a = Math.min(
        crossing.entryTimeMs + Math.min(Math.floor(hold / 2 / M1_MS) * M1_MS, 1400 * M1_MS),
        s.tEnd - M1_MS,
      );
      expect(crossing.entryTimeMs).toBeGreaterThanOrEqual(a - 1440 * M1_MS);
      expect(effExit(crossing)).toBeGreaterThan(a);

      const spec = makeSpecForScenario(s, { fromMs: a - 1440 * M1_MS, toMs: s.tEnd });
      const oneShot = runBacktestSync({ spec, m1: s.candles1m });
      expect(oneShot.trades.length).toBeGreaterThan(0);
      // Premise on the compared run itself: several distinct nodes, and the long trade really is
      // still open at the border in this run too.
      expect(new Set(oneShot.trades.map((t) => t.nodeKey)).size).toBeGreaterThanOrEqual(2);
      const ref = oneShot.trades.find((t) => t.nodeKey === crossing.nodeKey)!;
      expect(ref).toBeDefined();
      expect(ref.entryTimeMs).toBeLessThan(a);
      expect(effExit(ref)).toBeGreaterThan(a);

      const savedChunks: BacktestTrade[][] = [];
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
        chunkDays: 1,
        chunksDone: 0,
        chunksTotal: 6,
        updatedAtMs: 1,
      });

      const apiMock = {
        startRun: vi.fn(async (p: { id: string; meta: Record<string, unknown> }) => {
          storedMeta = { ...p.meta };
          return summary();
        }),
        saveRunChunk: vi.fn(
          async (
            _runId: string,
            p: { toMs: number; trades: BacktestTrade[]; metaPatch?: Record<string, unknown> },
          ) => {
            savedChunks.push(p.trades);
            if (p.metaPatch) storedMeta = { ...storedMeta, ...p.metaPatch };
            return {
              saved: true,
              chunksDone: savedChunks.length,
              completedUntilMs: p.toMs,
              tradesCount: savedChunks.reduce((acc, c) => acc + c.length, 0),
            };
          },
        ),
        setRunStatus: vi.fn(async () => summary()),
        finalizeRun: vi.fn(async () => ({ finalized: true, tradesCount: savedChunks.flat().length, toMs: spec.toMs })),
      };

      const loadM1Mock = vi.fn(async (_sym: string, f: number, t: number): Promise<Candle[]> =>
        s.candles1m.filter((c) => c.timestamp >= f && c.timestamp < t),
      );

      const res = await runChunkedBacktest({
        spec,
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 1, interChunkCooldownMs: 0 },
        signal: new AbortController().signal,
        onProgress: () => {},
        loadM1: loadM1Mock,
        api: apiMock, // no `executeChunk` -> real workers, exactly like production
      });
      expect(res.status).toBe('completed');

      const sorted = (list: BacktestTrade[]) =>
        [...list].sort((p, q) => p.entryTimeMs - q.entryTimeMs || p.nodeKey.localeCompare(q.nodeKey));

      // The chunked trade list must equal the one-shot trade list exactly.
      const stitched = stitchClientTrades(savedChunks);
      expect(sorted(stitched)).toEqual(sorted(oneShot.trades));

      // Explicit parity on the fields K-05 names, per trade.
      expect(stitched.length).toBe(oneShot.trades.length);
      for (const t of sorted(stitched)) {
        const o = oneShot.trades.find((x) => x.nodeKey === t.nodeKey)!;
        expect(t.nodeKey).toBe(o.nodeKey);
        expect(t.entryTimeMs).toBe(o.entryTimeMs);
        expect(t.entryPrice).toBe(o.entryPrice);
        expect(t.slPrice).toBe(o.slPrice);
        expect(t.exitTimeMs).toBe(o.exitTimeMs);
        expect(t.realizedR).toBe(o.realizedR);
      }

      // K-01 path: the border-crossing trade was followed past the border, not dropped.
      expect(res.boundaryTradesCount).toBeGreaterThanOrEqual(1);
      // K-02 path: the crossing node is marked spent, so later chunks never re-trade it.
      const carry = storedMeta.nodeCarry as { spentNodeKeys: string[] } | undefined;
      expect(carry).toBeDefined();
      expect(carry!.spentNodeKeys).toContain(ref.nodeKey);
    },
    300_000,
  );
});
