import { describe, expect, it } from 'vitest';
// @ts-expect-error Test runner uses Node without project-wide Node types.
import { existsSync, readFileSync } from 'node:fs';
// @ts-expect-error Test runner uses Node without project-wide Node types.
import { resolve } from 'node:path';
import { runBacktestSync } from '../backtest/runner';
import { runChunkedBacktest } from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import { buildBacktestSettings } from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';
import { XAUUSD_1M_2026_11_20 as gold } from './fixtures/xauusd1m20261120';
import { assertExactRows } from './fixtures/backtestExact';

const nodeProc = (globalThis as unknown as {
  process: { env: Record<string, string | undefined>; cwd: () => string };
}).process;

const ALL_SPEED_FLAGS = [
  'FLAGPRO_GEOMETRY',
  'FLAGPRO_ROLES',
  'FLAGPRO_HTF_LOCK_HINTS',
  'FLAGPRO_SLIDING_CAP',
  'FLAGPRO_CASCADE_TIGHT',
  'FLAGPRO_PRUNE_SPENT',
  'FLAGPRO_FAST_TRADEPASS',
  'FLAGPRO_FAST_SATURATED',
] as const;

function withFlags(
  flags: {
    geom: boolean;
    roles: boolean;
    hints: boolean;
    slidingCap?: boolean;
    cascadeTight?: boolean;
    pruneSpent?: boolean;
    fastTradePass?: boolean;
    fastSaturated?: boolean;
  },
  fn: () => void,
) {
  const prev: Record<string, string | undefined> = {};
  for (const k of ALL_SPEED_FLAGS) prev[k] = nodeProc.env[k];
  nodeProc.env.FLAGPRO_GEOMETRY = flags.geom ? '1' : '0';
  nodeProc.env.FLAGPRO_ROLES = flags.roles ? '1' : '0';
  nodeProc.env.FLAGPRO_HTF_LOCK_HINTS = flags.hints ? '1' : '0';
  nodeProc.env.FLAGPRO_SLIDING_CAP = (flags.slidingCap ?? flags.geom) ? '1' : '0';
  nodeProc.env.FLAGPRO_CASCADE_TIGHT = (flags.cascadeTight ?? flags.geom) ? '1' : '0';
  nodeProc.env.FLAGPRO_PRUNE_SPENT = (flags.pruneSpent ?? flags.geom) ? '1' : '0';
  nodeProc.env.FLAGPRO_FAST_TRADEPASS = (flags.fastTradePass ?? flags.geom) ? '1' : '0';
  nodeProc.env.FLAGPRO_FAST_SATURATED = (flags.fastSaturated ?? flags.geom) ? '1' : '0';
  try {
    fn();
  } finally {
    for (const k of ALL_SPEED_FLAGS) {
      if (prev[k] === undefined) delete nodeProc.env[k];
      else nodeProc.env[k] = prev[k];
    }
  }
}

describe('N-78 backtest speed acceptance and rollback guards', () => {
  it('rejects a corrupted trade on the last page, wrong tie order, and incompatible resume state', async () => {
    const pages = [
      [{ nodeKey: 'a', entryTimeMs: 1000, netPips: 5 }],
      [{ nodeKey: 'b', entryTimeMs: 2000, netPips: 3 }],
    ];
    const corruptedLastPage = [
      pages[0],
      [{ nodeKey: 'b', entryTimeMs: 2000, netPips: 3.0001 }],
    ];
    expect(() => assertExactRows(corruptedLastPage[1], pages[1], 'page', 1)).toThrow();

    const tieRef = [
      { nodeKey: 'node_B', entryTimeMs: 1000 },
      { nodeKey: 'node_a', entryTimeMs: 1000 },
    ];
    const tieSwapped = [tieRef[1], tieRef[0]];
    expect(() => assertExactRows(tieSwapped, tieRef, 'trades', 0)).toThrow();

    const baseSettings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    await expect(
      runChunkedBacktest({
        spec: {
          id: 'r1',
          symbol: 'XAUUSD',
          fromMs: gold[20].timestamp,
          toMs: gold[125].timestamp,
          stepSec: 60,
          spreadPips: 0.8,
          htfAlignment: 'ny_close',
          warmupMs: 20 * 60_000,
          runoffMs: 15 * 60_000,
          pointSize: 0.01,
          digits: 2,
          settings: baseSettings,
        },
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 14, interChunkCooldownMs: 0 },
        resumeFromRun: {
          id: 'r1',
          symbol: 'XAUUSD',
          fromMs: gold[20].timestamp,
          toMs: gold[125].timestamp,
          stepSec: 60,
          spreadPips: 0.8,
          htfAlignment: 'ny_close',
          chunkDays: 7,
          chunksDone: 1,
          chunksTotal: 2,
          completedUntilMs: gold[60].timestamp,
          status: 'paused',
          tradesCount: 10,
          createdAtMs: 1,
          updatedAtMs: 2,
          meta: {
            engineVersion: 999,
            settingsFingerprint: 'mismatch',
            chunkDays: 7,
            htfCarry: {},
          },
        } as never,
        loadM1: async () => [],
        api: {
          startRun: async () => ({ id: 'r1' }),
          setRunStatus: async () => ({}),
          saveRunChunk: async () => ({ chunksDone: 1, completedUntilMs: 0, tradesCount: 0 }),
          finalizeRun: async () => ({ tradesCount: 0 }),
        } as never,
        executeChunk: async () => { throw new Error('must not execute'); },
        signal: new AbortController().signal,
        onProgress: () => {},
      }),
    ).rejects.toThrow();
  });

  it.each([60, 300] as const)('matches reference exactly with all fast flags enabled and rolls back cleanly (XAUUSD step=%s)', (stepSec) => {
    const spec = {
      id: `acc_gold_${stepSec}`,
      symbol: 'XAUUSD',
      fromMs: gold[20].timestamp,
      toMs: gold[125].timestamp,
      stepSec,
      spreadPips: 0.8,
      htfAlignment: 'ny_close' as const,
      warmupMs: 20 * 60_000,
      runoffMs: 15 * 60_000,
      pointSize: 0.01,
      digits: 2,
      settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec }),
    };

    let refOut: ReturnType<typeof runBacktestSync> | undefined;
    let fastOut: ReturnType<typeof runBacktestSync> | undefined;
    let rollbackOut: ReturnType<typeof runBacktestSync> | undefined;

    withFlags({ geom: false, roles: false, hints: false }, () => {
      refOut = runBacktestSync({ spec: structuredClone(spec), m1: gold });
    });
    withFlags({ geom: true, roles: true, hints: true }, () => {
      fastOut = runBacktestSync({ spec: structuredClone(spec), m1: gold });
    });
    withFlags({ geom: false, roles: false, hints: false }, () => {
      rollbackOut = runBacktestSync({ spec: structuredClone(spec), m1: gold });
    });

    expect(refOut!.trades.length).toBeGreaterThan(0);
    assertExactRows(fastOut!.trades, refOut!.trades, 'trades', 0);
    assertExactRows(fastOut!.timelines ?? [], refOut!.timelines ?? [], 'timelines', 0);
    assertExactRows(fastOut!.warmupSpentNodeKeys ?? [], refOut!.warmupSpentNodeKeys ?? [], 'spent', 0);
    assertExactRows(rollbackOut!.trades, refOut!.trades, 'rollback_trades', 0);
    assertExactRows(rollbackOut!.timelines ?? [], refOut!.timelines ?? [], 'rollback_timelines', 0);
  });

  it('matches reference exactly on EURUSD slice with all fast flags enabled', () => {
    const eurPath = resolve(nodeProc.cwd(), '../backtests/f15/eurusd-20261014.json');
    if (!existsSync(eurPath)) return;
    const m1 = JSON.parse(readFileSync(eurPath, 'utf8'));
    const spec = {
      id: 'acc_eur_60',
      symbol: 'EURUSD',
      fromMs: m1.at(-420).timestamp,
      toMs: m1.at(-20).timestamp,
      stepSec: 60 as const,
      spreadPips: 0.8,
      htfAlignment: 'ny_close' as const,
      warmupMs: 200 * 60_000,
      runoffMs: 20 * 60_000,
      pointSize: 0.00001,
      digits: 5,
      settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 }),
    };

    let refOut: ReturnType<typeof runBacktestSync> | undefined;
    let fastOut: ReturnType<typeof runBacktestSync> | undefined;
    withFlags({ geom: false, roles: false, hints: false }, () => {
      refOut = runBacktestSync({ spec: structuredClone(spec), m1 });
    });
    withFlags({ geom: true, roles: true, hints: true }, () => {
      fastOut = runBacktestSync({ spec: structuredClone(spec), m1 });
    });
    expect(refOut!.trades.length).toBeGreaterThan(0);
    assertExactRows(fastOut!.trades, refOut!.trades, 'trades', 0);
    assertExactRows(fastOut!.timelines ?? [], refOut!.timelines ?? [], 'timelines', 0);
    assertExactRows(fastOut!.warmupSpentNodeKeys ?? [], refOut!.warmupSpentNodeKeys ?? [], 'spent', 0);
  }, 30_000);
});
