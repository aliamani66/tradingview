import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import { StoredRunSummary } from '../backtest/backtestApi';
import { runChunkedBacktest, stitchClientTrades } from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import {
  NodeTimeline,
  pruneNodeCarryTimelines,
} from '../backtest/nodeTimeline';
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

  it(
    'records warmup-entered nodes in spentNodeKeys so later chunks never re-trade them',
    () => {
      const s = buildOriginScenario({ prependWarmupBars: 480, onlyOneNode: true, pullbackBox1: 'before_reg' });
      const baseSpec = makeSpecForScenario(s, { fromMs: s.tB, toMs: s.tEnd });
      const oneShot = runBacktestSync({ spec: baseSpec, m1: s.candles1m });
      expect(oneShot.trades.length).toBeGreaterThan(0);
      const ref = oneShot.trades[0];

      // Construct chunk 1 starting AFTER ref.entryTimeMs so ref enters during chunk 1's warmup:
      // chunk 1 emits no trades of its own, yet ref is ALREADY spent and must be carried in spentNodeKeys.
      const chunk1FromMs = ref.entryTimeMs + 10 * M1_MS;
      const chunk1ToMs = ref.entryTimeMs + 20 * M1_MS;
      const chunk1Spec = makeSpecForScenario(s, {
        fromMs: chunk1FromMs,
        toMs: chunk1ToMs,
        warmupMs: chunk1FromMs - s.candles1m[0].timestamp,
      });
      const chunk1Res = runBacktestSync({ spec: chunk1Spec, m1: s.candles1m }) as ReturnType<
        typeof runBacktestSync
      > & { warmupSpentNodeKeys?: string[] };

      expect(chunk1Res.trades).toEqual([]);
      expect(chunk1Res.warmupSpentNodeKeys ?? []).toContain(ref.nodeKey);

      // Now synthesize a chunk-2 window starting at chunk1ToMs (ignoring candles before chunk1FromMs)
      // where price revisits the box zone again; carrying spentNodeKeys must block re-entry.
      const chunk2Spec = makeSpecForScenario(s, {
        fromMs: chunk1ToMs,
        toMs: chunk1ToMs + 120 * M1_MS,
        warmupMs: 10 * M1_MS,
      });
      const baseTail = s.candles1m.filter(
        (c) => c.timestamp >= chunk1FromMs && c.timestamp < chunk1ToMs
      );
      const revisitBars: Candle[] = Array.from({ length: 120 }, (_, i) => ({
        timestamp: chunk1ToMs + i * M1_MS,
        open: ref.entryPrice,
        high: ref.entryPrice + 3,
        low: ref.entryPrice - 0.5,
        close: ref.entryPrice + 1,
        volume: 100,
      }));
      const chunk2Res = runBacktestSync({
        spec: chunk2Spec,
        m1: [...baseTail, ...revisitBars],
        nodeCarry: {
          timelines: chunk1Res.timelines ?? [],
          spentNodeKeys: [
            ...chunk1Res.trades.map((t) => t.nodeKey),
            ...(chunk1Res.warmupSpentNodeKeys ?? []),
          ],
        },
      });
      expect(chunk2Res.trades.some((t) => t.nodeKey === ref.nodeKey)).toBe(false);
    },
    180_000,
  );

  it.each([60, 300] as const)('matches a single walk across three chunks and workers with short history (%is)', async (stepSec) => {
    const s = buildOriginScenario({ prependWarmupBars: 480, onlyOneNode: true, pullbackBox1: 'before_reg' });
    const spec = makeSpecForScenario(s, {
      fromMs: s.candles1m[0].timestamp + 60 * M1_MS,
      toMs: s.candles1m[0].timestamp + 3000 * M1_MS,
      warmupMs: 60 * M1_MS, runoffMs: 30 * M1_MS, stepSec,
      settings: buildBacktestSettings(scenarioSettings(), { stepSec }),
    });
    const m1 = Array.from({ length: 3030 }, (_, i) => {
      const base = 2050 + Math.sin(i / 16) * 7 + Math.sin(i / 65) * 3;
      return { timestamp: s.candles1m[0].timestamp + i * M1_MS, open: base,
        high: base + 0.6, low: base - 0.6, close: base, volume: 1 };
    }).filter((_, i) => i % 1440 < 200 || i % 1440 >= 1260);
    const reference = runBacktestSync({ spec, m1 });
    const chunks: BacktestTrade[][] = [];
    const checkpoint: Record<string, unknown> = {};
    const controller = new AbortController();
    const common: Parameters<typeof runChunkedBacktest>[0] = {
      spec, engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 1, interChunkCooldownMs: 0 },
      coresOverride: 4, signal: controller.signal, getAbortReason: () => 'pause', onProgress: () => {},
      loadM1: async (_, from, to) => {
        const bars = m1.filter(c => c.timestamp >= from && c.timestamp < to);
        return bars;
      },
      api: {
        startRun: async p => {
          Object.assign(checkpoint, p.meta);
          return {} as StoredRunSummary;
        },
        saveRunChunk: async (_, p) => {
          chunks.push(p.trades);
          Object.assign(checkpoint, p.metaPatch);
          if (chunks.length === 1) controller.abort();
          return { saved: true, chunksDone: chunks.length, completedUntilMs: p.toMs, tradesCount: chunks.flat().length };
        },
        finalizeRun: async () => ({ finalized: true, tradesCount: chunks.flat().length, toMs: spec.toMs }),
        setRunStatus: async () => ({} as StoredRunSummary),
      },
    };
    const paused = await runChunkedBacktest(common);
    expect(paused.status).toBe('paused');
    const result = await runChunkedBacktest({
      ...common, coresOverride: 2, signal: new AbortController().signal,
      resumeFromRun: {
        ...spec, meta: JSON.parse(JSON.stringify(checkpoint)), createdAtMs: 1,
        status: 'paused', chunksDone: 1, chunksTotal: 3, chunkDays: 1,
        tradesCount: paused.tradesCount, completedUntilMs: paused.completedUntilMs,
      },
    });
    expect(reference.trades.length).toBeGreaterThan(0);
    expect(chunks).toHaveLength(3);
    expect(result.tradesCount).toBe(reference.trades.length);
    expect(stitchClientTrades(chunks)).toEqual(reference.trades);
  }, 30_000);

  it('pruneNodeCarryTimelines drops stale closed timelines, keeps open timelines and swap/rs ancestors, and compacts long interval histories', () => {
    const DAY_MS = 86_400_000;
    const asOfMs = Date.UTC(2026, 6, 20);
    const makeBox = (id: string, extra: Record<string, unknown> = {}) =>
      ({
        id,
        tf: '5m',
        tfTag: 'M5',
        t1Ms: asOfMs - 10 * DAY_MS,
        t2Ms: asOfMs,
        top: 1.1,
        bottom: 1.09,
        isBullish: true,
        rsTags: [],
        ...extra,
      }) as unknown as NodeTimeline['intervals'][number]['box'];
    const makeIv = (
      fromMs: number,
      toMs: number | null,
      boxId: string,
      isBuy = true,
      extraBox: Record<string, unknown> = {},
    ): NodeTimeline['intervals'][number] => ({
      fromMs,
      toMs,
      signature: `M5 ▲ Flag|${isBuy ? 'B' : 'S'}`,
      nodeTypeKey: 'M5 ▲ Flag',
      nodeName: 'M5 ▲ Flag',
      isBuy,
      identity: {
        tf: '5m',
        tfTag: 'M5',
        roles: [],
        lsRefTfTag: '',
        originRefTfTag: '',
        dpRefTfTag: '',
        mouthParentTfTag: '',
        swapSourceRole: '',
        swapGeneration: 0,
        isBullish: isBuy,
      },
      originAnchorPrice: 0,
      box: makeBox(boxId, extraBox),
      dpBreakDir: null,
      mouthBreakDir: null,
      mouthParentTfTag: '',
    });

    const openWithHistory: NodeTimeline = {
      key: '5m|open_hist',
      tf: '5m',
      intervals: [
        makeIv(asOfMs - 5 * DAY_MS, asOfMs - 4 * DAY_MS, 'b_open', true),
        makeIv(asOfMs - 4 * DAY_MS, asOfMs - 3 * DAY_MS, 'b_open', true),
        makeIv(asOfMs - 3 * DAY_MS, asOfMs - 2 * DAY_MS, 'b_open', true),
        makeIv(asOfMs - 2 * DAY_MS, null, 'b_open', true, {
          swapParentBoxId: 'b_swap_anc',
          rsParentBoxId: 'b_rs_anc',
        }),
      ],
    };
    const closedSwapAnc: NodeTimeline = {
      key: '5m|swap_anc',
      tf: '5m',
      intervals: [makeIv(asOfMs - 20 * DAY_MS, asOfMs - 10 * DAY_MS, 'b_swap_anc', false)],
    };
    const closedRsAnc: NodeTimeline = {
      key: '5m|rs_anc',
      tf: '5m',
      intervals: [makeIv(asOfMs - 20 * DAY_MS, asOfMs - 10 * DAY_MS, 'b_rs_anc', false)],
    };
    const staleClosed1m: NodeTimeline = {
      key: '1m|stale',
      tf: '1m',
      intervals: [
        {
          ...makeIv(asOfMs - 10 * DAY_MS, asOfMs - 3 * DAY_MS, 'b_stale', true),
          box: makeBox('b_stale', { tf: '1m', tfTag: 'M1' }),
        },
      ],
    };
    const recentClosed1m: NodeTimeline = {
      key: '1m|recent',
      tf: '1m',
      intervals: [
        {
          ...makeIv(asOfMs - 120_000, asOfMs - 60_000, 'b_recent', true),
          box: makeBox('b_recent', { tf: '1m', tfTag: 'M1' }),
        },
      ],
    };

    const pruned = pruneNodeCarryTimelines(
      [openWithHistory, closedSwapAnc, closedRsAnc, staleClosed1m, recentClosed1m],
      asOfMs,
    );
    const byKey = new Map(pruned.map((t) => [t.key, t]));

    expect(byKey.has('1m|stale')).toBe(false);
    expect(byKey.has('5m|swap_anc')).toBe(true);
    expect(byKey.has('5m|rs_anc')).toBe(true);
    expect(byKey.has('1m|recent')).toBe(true);

    const compactedOpen = byKey.get('5m|open_hist')!;
    expect(compactedOpen.intervals.length).toBeLessThanOrEqual(2);
    expect(compactedOpen.intervals[0].fromMs).toBe(asOfMs - 5 * DAY_MS);
    expect(compactedOpen.intervals[compactedOpen.intervals.length - 1].toMs).toBeNull();
    expect(compactedOpen.intervals[compactedOpen.intervals.length - 1].fromMs).toBe(
      asOfMs - 2 * DAY_MS,
    );
  });
});
