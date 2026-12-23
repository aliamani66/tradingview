import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { runChunkedBacktest } from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import { NodeTimeline } from '../backtest/nodeTimeline';
import { runBacktestSync } from '../backtest/runner';
import { buildBacktestSettings } from '../backtest/runSettings';
import {
  buildWarmupCacheKey,
  computeM1WindowDigest,
  extractStructuralSettingsForWarmup,
} from '../backtest/warmupCacheKey';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const M1_MS = 60_000;
const DAY_MS = 86_400_000;

function makeM1(startMs: number, days: number, bumpIdx = -1): Candle[] {
  const out: Candle[] = [];
  let price = 2650;
  for (let m = 0; m < days * 1440; m++) {
    const wave = Math.sin(m / 18) * 1.5 + Math.cos(m / 45) * 1.0;
    const prevWave = Math.sin((m - 1) / 18) * 1.5 + Math.cos((m - 1) / 45) * 1.0;
    const open = price;
    const extra = m === bumpIdx ? 0.5 : 0;
    const close = +(open + (wave - prevWave) * 0.4 + extra).toFixed(2);
    out.push({
      timestamp: startMs + m * M1_MS,
      open,
      high: +(Math.max(open, close) + 0.35).toFixed(2),
      low: +(Math.min(open, close) - 0.35).toFixed(2),
      close,
      volume: 100,
    });
    price = close;
  }
  return out;
}

describe('N-52 warmup cache key & chunked integration', () => {
  it('uses a denylist so structural flags change the key while trade-only fields do not', () => {
    const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
    const warmupBars = makeM1(startMs, 2);
    const base = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
    const mkKey = (settings: typeof base, bars = warmupBars) =>
      buildWarmupCacheKey({
        engineVersion: 3,
        symbol: 'XAUUSD',
        fromMs: startMs + 2 * DAY_MS,
        warmupMs: 2 * DAY_MS,
        stepSec: 300,
        htfAlignment: 'ny_close',
        pointSize: 0.01,
        digits: 2,
        settings,
        m1WarmupSlice: bars,
      });

    const baseKey = mkKey(base);

    // Proven trade-only parameters MUST NOT change the structural cache key
    expect(
      mkKey({
        ...base,
        slFixedPips: base.slFixedPips + 5,
        slAtrPeriod: base.slAtrPeriod + 2,
        slAtrMultiplier: base.slAtrMultiplier + 0.5,
        slBoxPercent: base.slBoxPercent + 10,
        slMinPips: base.slMinPips + 1,
        slMaxPips: base.slMaxPips + 10,
        limitExpirationBars: base.limitExpirationBars + 20,
        brokerCommissionPerLot: 9,
        estimatedSpreadPips: 3.5,
        slMode: 'fixed_pips',
        exitModel: 'fixed_2r',
      }),
    ).toBe(baseKey);

    // Every structural setting (explicitly including the 4 caught by audit!) MUST change the key
    expect(mkKey({ ...base, enableRS: !base.enableRS })).not.toBe(baseKey);
    expect(mkKey({ ...base, enableDP: !base.enableDP })).not.toBe(baseKey);
    expect(mkKey({ ...base, enableSwap: !base.enableSwap })).not.toBe(baseKey);
    expect(mkKey({ ...base, backwardExtension: !base.backwardExtension })).not.toBe(baseKey);
    expect(
      mkKey({ ...base, zigzag: { ...base.zigzag, depth: base.zigzag.depth + 2 } }),
    ).not.toBe(baseKey);

    // Changing even a single candle inside the warm-up window invalidates the key
    const mutatedBars = makeM1(startMs, 2, 120);
    expect(computeM1WindowDigest(mutatedBars)).not.toBe(computeM1WindowDigest(warmupBars));
    expect(mkKey(base, mutatedBars)).not.toBe(baseKey);

    const stripped = extractStructuralSettingsForWarmup(base) as Record<string, unknown>;
    expect('enableRS' in stripped).toBe(true);
    expect('enableDP' in stripped).toBe(true);
    expect('enableSwap' in stripped).toBe(true);
    expect('backwardExtension' in stripped).toBe(true);
    expect('slFixedPips' in stripped).toBe(false);
    expect('limitExpirationBars' in stripped).toBe(false);
  });

  it('skips walking warm-up on cache hit while keeping 100% trade parity even when spread & expiration change', async () => {
    const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
    const fromMs = startMs + 2 * DAY_MS;
    const toMs = startMs + 4 * DAY_MS;
    const m1 = makeM1(startMs, 5);
    const baseSettings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
    const cacheMap = new Map<string, NodeTimeline[]>();
    const warmupCache = {
      get: async (key: string) => cacheMap.get(key) ?? null,
      set: async (key: string, timelines: NodeTimeline[]) => {
        cacheMap.set(key, timelines);
      },
    };

    const runWithCache = async (spreadPips: number, limitExpirationBars: number) => {
      const savedTrades: unknown[] = [];
      let recordedSteps = 0;
      const settings = { ...baseSettings, limitExpirationBars };
      await runChunkedBacktest({
        spec: {
          id: `wc_${spreadPips}_${limitExpirationBars}`,
          symbol: 'XAUUSD',
          fromMs,
          toMs,
          stepSec: 300,
          warmupMs: 2 * DAY_MS,
          runoffMs: DAY_MS,
          settings,
          pointSize: 0.01,
          digits: 2,
          spreadPips,
          htfAlignment: 'ny_close',
        },
        engineSettings: { ...DEFAULT_ENGINE_SETTINGS, chunkDays: 2, interChunkCooldownMs: 0 },
        loadM1: async (_sym, f, t) => m1.filter((c) => c.timestamp >= f && c.timestamp < t),
        warmupCache,
        api: {
          startRun: async () => ({ id: 'wc_run' }),
          setRunStatus: async () => ({}),
          saveRunChunk: async (
            _id: string,
            payload: { trades: unknown[]; metaPatch?: Record<string, unknown> },
          ) => {
            savedTrades.push(...payload.trades);
            recordedSteps = Number((payload.metaPatch?.stats as { steps?: number })?.steps ?? 0);
            return { chunksDone: 1, completedUntilMs: toMs, tradesCount: savedTrades.length };
          },
          finalizeRun: async () => ({ tradesCount: savedTrades.length }),
        } as unknown as Parameters<typeof runChunkedBacktest>[0]['api'],
        executeChunk: async (p) =>
          runBacktestSync({
            spec: p.spec,
            m1: p.m1,
            segments: 1,
            seedHtf: p.seedHtf,
            seedLastClosed: p.seedLastClosed,
            nodeCarry: p.nodeCarry,
          }),
        signal: new AbortController().signal,
        onProgress: () => {},
      });
      return { savedTrades, recordedSteps };
    };

    const uncachedBase = runBacktestSync({
      m1,
      segments: 1,
      spec: {
        id: 'ref_base',
        symbol: 'XAUUSD',
        fromMs,
        toMs,
        stepSec: 300,
        warmupMs: 2 * DAY_MS,
        runoffMs: DAY_MS,
        settings: baseSettings,
        pointSize: 0.01,
        digits: 2,
        spreadPips: 0.8,
        htfAlignment: 'ny_close',
      },
    });

    // Run 1: MISS -> computes & stores warm-up timelines
    const run1 = await runWithCache(0.8, baseSettings.limitExpirationBars);
    expect(cacheMap.size).toBe(1);
    expect(run1.savedTrades).toEqual(uncachedBase.trades);

    // Run 2: HIT (same settings) -> fewer walked steps, exact same trades
    const run2 = await runWithCache(0.8, baseSettings.limitExpirationBars);
    expect(cacheMap.size).toBe(1);
    expect(run2.recordedSteps).toBeLessThan(run1.recordedSteps);
    expect(run2.savedTrades).toEqual(uncachedBase.trades);

    // Run 3: HIT (different spreadPips & limitExpirationBars!) -> matches full uncached run with new spread/expiration
    const altSettings = { ...baseSettings, limitExpirationBars: 15 };
    const uncachedAlt = runBacktestSync({
      m1,
      segments: 1,
      spec: {
        id: 'ref_alt',
        symbol: 'XAUUSD',
        fromMs,
        toMs,
        stepSec: 300,
        warmupMs: 2 * DAY_MS,
        runoffMs: DAY_MS,
        settings: altSettings,
        pointSize: 0.01,
        digits: 2,
        spreadPips: 3.5,
        htfAlignment: 'ny_close',
      },
    });
    const run3 = await runWithCache(3.5, 15);
    expect(cacheMap.size).toBe(1); // still a cache hit!
    expect(run3.recordedSteps).toBeLessThan(run1.recordedSteps);
    expect(run3.savedTrades).toEqual(uncachedAlt.trades);
  }, 60_000);
});
