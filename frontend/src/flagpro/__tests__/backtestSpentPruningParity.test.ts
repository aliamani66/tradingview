import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { runChunkedBacktest } from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import {
  NodeTimeline,
  pruneSpentNodeKeys,
  SPENT_CARRY_SENTINEL,
} from '../backtest/nodeTimeline';
import { runBacktestSync } from '../backtest/runner';
import { buildBacktestSettings } from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';
import { assertExactRows } from './fixtures/backtestExact';
import { XAUUSD_1M_2026_11_20 as gold } from './fixtures/xauusd1m20261120';

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
const nodeProc = (globalThis as unknown as {
  process: { env: Record<string, string | undefined> };
}).process;

describe('N-82 spentNodeKeys pruning and multi-chunk parity', () => {
  it('prunes expired spentNodeKeys outside window/htfCarry while keeping live timelines and sentinel guard', () => {
    const windowFromMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    const oldM1 = `1m|${windowFromMs - 10 * DAY_MS}|${windowFromMs - 9 * DAY_MS}`;
    const recentM1 = `1m|${windowFromMs - 2 * MIN_MS}|${windowFromMs + 5 * MIN_MS}`;
    const oldM5 = `5m|${windowFromMs - 60 * DAY_MS}|${windowFromMs - 59 * DAY_MS}`;
    const inCarryM5 = `5m|${windowFromMs - 15 * DAY_MS}|${windowFromMs - 14 * DAY_MS}`;
    const inKeptTimeline = `15m|${windowFromMs - 90 * DAY_MS}|${windowFromMs - 89 * DAY_MS}`;
    const nonStandard = 'custom_legacy_key';

    const keptTimelines: NodeTimeline[] = [
      { key: inKeptTimeline, tf: '15m', intervals: [] },
    ];
    const nextHtfCarry = {
      '5m': [{ timestamp: windowFromMs - 20 * DAY_MS, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 }],
    };

    const pruned = pruneSpentNodeKeys(
      [oldM1, recentM1, oldM5, inCarryM5, inKeptTimeline, nonStandard],
      keptTimelines,
      windowFromMs,
      nextHtfCarry,
    );
    expect(pruned).not.toContain(oldM1);
    expect(pruned).not.toContain(oldM5);
    expect(pruned).toContain(recentM1);
    expect(pruned).toContain(inCarryM5);
    expect(pruned).toContain(inKeptTimeline);
    expect(pruned).toContain(nonStandard);

    // When all spent keys expire, keep sentinel so tradePass.ts:286 skipNodeKeys stays truthy!
    const allExpired = pruneSpentNodeKeys([oldM1, oldM5], [], windowFromMs, nextHtfCarry);
    expect(allExpired).toEqual([SPENT_CARRY_SENTINEL]);

    // When input spent keys are empty (fresh warm-up cache), stay empty!
    expect(pruneSpentNodeKeys([], [], windowFromMs, nextHtfCarry)).toEqual([]);
  });

  it('produces identical trades across multi-chunk runs with spent pruning enabled vs disabled', async () => {
    const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
    // Build 4 days of 1m data (5760 bars) using tiled gold pattern so chunkDays=1 runs 3 chunks
    const m1: Candle[] = [];
    for (let d = 0; d < 4; d++) {
      for (let i = 0; i < 1440; i++) {
        const src = gold[i % gold.length];
        const drift = d * 2 + Math.floor(i / gold.length) * 0.4;
        m1.push({
          timestamp: startMs + (d * 1440 + i) * MIN_MS,
          open: +(src.open + drift).toFixed(2),
          high: +(src.high + drift).toFixed(2),
          low: +(src.low + drift).toFixed(2),
          close: +(src.close + drift).toFixed(2),
          volume: src.volume,
        });
      }
    }

    const spec = {
      id: 'n82_chunked_parity',
      symbol: 'XAUUSD',
      fromMs: startMs + DAY_MS,
      toMs: startMs + 3 * DAY_MS + 12 * 3_600_000,
      stepSec: 300 as const,
      spreadPips: 0.8,
      htfAlignment: 'ny_close' as const,
      warmupMs: DAY_MS,
      runoffMs: 2 * 3_600_000,
      pointSize: 0.01,
      digits: 2,
      settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 300 }),
    };

    const runWithFlag = async (pruneFlag: '0' | '1') => {
      const prev = nodeProc.env.FLAGPRO_PRUNE_SPENT;
      nodeProc.env.FLAGPRO_PRUNE_SPENT = pruneFlag;
      const savedChunks: unknown[][] = [];
      const carrySizes: number[] = [];
      try {
        await runChunkedBacktest({
          spec: structuredClone(spec),
          engineSettings: {
            ...DEFAULT_ENGINE_SETTINGS,
            workerMode: 'manual',
            manualWorkers: 1,
            chunkDays: 1,
            interChunkCooldownMs: 0,
          },
          signal: new AbortController().signal,
          onProgress: () => {},
          loadM1: async (_s, f, t) => m1.filter((c) => c.timestamp >= f && c.timestamp < t),
          executeChunk: async (p) => runBacktestSync({
            spec: p.spec,
            m1: p.m1,
            seedHtf: p.seedHtf,
            seedLastClosed: p.seedLastClosed,
            nodeCarry: p.nodeCarry,
          }),
          api: {
            startRun: async () => ({ id: spec.id } as never),
            saveRunChunk: async (_id, p) => {
              savedChunks.push(p.trades);
              const nc = (p.metaPatch as { nodeCarry?: { spentNodeKeys?: string[] } } | undefined)?.nodeCarry;
              carrySizes.push(nc?.spentNodeKeys?.length ?? 0);
              return {
                saved: true,
                chunksDone: savedChunks.length,
                completedUntilMs: p.toMs,
                tradesCount: savedChunks.reduce((s, c) => s + c.length, 0),
              };
            },
            finalizeRun: async () => ({
              finalized: true,
              id: spec.id,
              tradesCount: savedChunks.reduce((s, c) => s + c.length, 0),
              toMs: spec.toMs,
              chunksDone: savedChunks.length,
              chunksTotal: savedChunks.length,
              partial: false,
            }),
            setRunStatus: async () => ({} as never),
          },
        });
      } finally {
        if (prev === undefined) delete nodeProc.env.FLAGPRO_PRUNE_SPENT;
        else nodeProc.env.FLAGPRO_PRUNE_SPENT = prev;
      }
      return { savedChunks, carrySizes };
    };

    const unpruned = await runWithFlag('0');
    const pruned = await runWithFlag('1');

    expect(unpruned.savedChunks.length).toBeGreaterThanOrEqual(3);
    expect(pruned.savedChunks.length).toBe(unpruned.savedChunks.length);
    for (let i = 0; i < unpruned.savedChunks.length; i++) {
      assertExactRows(pruned.savedChunks[i], unpruned.savedChunks[i], 'chunk_trades', i);
    }
  });
});
