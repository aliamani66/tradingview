import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import { buildHtfFromM1, bucketStartMs } from '../backtest/htfBuilder';
import { finalizeSegmentsSync, runBacktestSync } from '../backtest/runner';
import { buildBacktestSettings } from '../backtest/runSettings';
import {
  buildCausalAtrSeries,
  buildPrebuiltHtfMap,
  simulateTimelineTrades,
} from '../backtest/tradePass';
import * as chainEngine from '../engine/chainEngine';
import { computeEntryMarketContext } from '../engine/entryContextEngine';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem, FlagProTimeframe } from '../types';

const M1_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function makeContinuousM1(startMs: number, hours: number): Candle[] {
  const out: Candle[] = [];
  let price = 2700;
  const total = hours * 60;
  for (let i = 0; i < total; i++) {
    const wave = Math.sin(i / 25) * 2.0 + Math.cos(i / 73) * 1.2;
    const prev = Math.sin((i - 1) / 25) * 2.0 + Math.cos((i - 1) / 73) * 1.2;
    const open = price;
    const close = +(open + (wave - prev) * 0.5).toFixed(2);
    out.push({
      timestamp: startMs + i * M1_MS,
      open,
      high: +(Math.max(open, close) + 0.45).toFixed(2),
      low: +(Math.min(open, close) - 0.45).toFixed(2),
      close,
      volume: 80 + (i % 40),
    });
    price = close;
  }
  return out;
}

describe('N-54 prebuilt HTF with bucketStartMs (DST-safe), codepoint sort, and sharded finalize', () => {
  it('matches buildCausalAtrSeries 100% across US DST 23h (2026-03-08) and 25h (2026-11-01) transitions', () => {
    // Test both Spring Forward (23h trading day: 2026-03-08) and Fall Back (25h trading day: 2026-11-01)
    const dstCases = [
      { label: 'spring_23h', startMs: Date.UTC(2026, 2, 1, 0, 0, 0), asOfMs: Date.UTC(2026, 2, 8, 21, 30, 0) },
      { label: 'fall_25h', startMs: Date.UTC(2026, 9, 25, 0, 0, 0), asOfMs: Date.UTC(2026, 10, 1, 22, 30, 0) },
    ];
    const tfs: FlagProTimeframe[] = ['5m', '15m', '1h', '4h', '1D', '1W'];

    for (const tc of dstCases) {
      const m1 = makeContinuousM1(tc.startMs, 9 * 24);
      const seedHtf = {
        '1D': buildHtfFromM1(makeContinuousM1(tc.startMs - 5 * DAY_MS, 5 * 24 + 2), '1D', 'ny_close'),
        '4h': buildHtfFromM1(makeContinuousM1(tc.startMs - 2 * DAY_MS, 2 * 24 + 2), '4h', 'ny_close'),
      };
      const prebuilt = buildPrebuiltHtfMap(m1, 'ny_close');
      // 30m must never be built
      expect('30m' in (prebuilt as Record<string, unknown>)).toBe(false);

      for (const tf of tfs) {
        const direct = buildCausalAtrSeries(m1, tf, 'ny_close', tc.asOfMs, 14, seedHtf);
        const fast = buildCausalAtrSeries(m1, tf, 'ny_close', tc.asOfMs, 14, seedHtf, prebuilt);
        expect(fast, `${tc.label}:${tf}`).toEqual(direct);
        // Verify no forming bucket leaks in (strictly < bucketStartMs(asOfMs, tf, 'ny_close'))
        const cutStart = bucketStartMs(tc.asOfMs, tf, 'ny_close');
        for (const bar of fast) {
          expect(bar.timestamp).toBeLessThan(cutStart);
        }
      }
    }
  });

  it('matches computeEntryMarketContext 100% with prebuiltHtf on mid-bucket entries including DST days', () => {
    const startMs = Date.UTC(2026, 2, 1, 0, 0, 0);
    const m1 = makeContinuousM1(startMs, 9 * 24);
    const prebuilt = buildPrebuiltHtfMap(m1, 'ny_close');
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
    const entryTimeMs = Date.UTC(2026, 2, 8, 21, 30, 0);

    for (const tf of ['5m', '15m', '1h', '4h', '1D'] as FlagProTimeframe[]) {
      const box = {
        id: `box_${tf}`,
        tf,
        direction: 'bullish',
        top: 2705,
        bottom: 2700,
        t1Ms: entryTimeMs - 4 * HOUR_MS,
        t2Ms: entryTimeMs,
        confirmationTimeMs: entryTimeMs - 2 * HOUR_MS,
        formationTimeMs: entryTimeMs - 2 * HOUR_MS,
        isMitigated: false,
      } as unknown as FlagBoxItem;

      const direct = computeEntryMarketContext({
        targetBox: box,
        isBuy: true,
        entryTimeMs,
        entryPrice: 2705,
        defaultRiskPrice: 5,
        pipSize: 0.1,
        aliveBoxesAtEntry: [],
        m1Candles: m1,
        htfAlignment: 'ny_close',
        settings,
      });
      const fast = computeEntryMarketContext({
        targetBox: box,
        isBuy: true,
        entryTimeMs,
        entryPrice: 2705,
        defaultRiskPrice: 5,
        pipSize: 0.1,
        aliveBoxesAtEntry: [],
        m1Candles: m1,
        htfAlignment: 'ny_close',
        settings,
        prebuiltHtf: prebuilt,
      });
      expect(fast, tf).toEqual(direct);
    }
  });

  it('produces identical trades and warmupSpentNodeKeys under 4-way finalize sharding and codepoint sorting', () => {
    const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
    const m1 = makeContinuousM1(startMs, 4 * 24);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
    const spec = {
      id: 'shard_par_1',
      symbol: 'XAUUSD',
      fromMs: startMs + DAY_MS,
      toMs: startMs + 3 * DAY_MS,
      stepSec: 300 as const,
      warmupMs: DAY_MS,
      runoffMs: DAY_MS,
      settings,
      pointSize: 0.01,
      digits: 2,
      spreadPips: 1,
      htfAlignment: 'ny_close' as const,
    };

    const full = runBacktestSync({ spec, m1, segments: 2 });
    const timelines = full.timelines!;
    expect(timelines.length).toBeGreaterThan(4);

    // Reference single finalize
    const single = finalizeSegmentsSync({
      spec,
      m1,
      segTimelines: [timelines],
      segStartsMs: [spec.fromMs],
    });

    // 4-way shard by node key round-robin, keeping full timelines in every shard
    const shards: Array<Set<string>> = [new Set(), new Set(), new Set(), new Set()];
    timelines.forEach((tl, idx) => shards[idx % 4].add(tl.key));
    const shardedResults = shards.map((onlyNodeKeys) =>
      simulateTimelineTrades({
        timelines,
        m1,
        spec,
        onlyNodeKeys,
      }),
    );
    const combinedTrades = shardedResults.flat().sort((a, b) => {
      if (a.entryTimeMs !== b.entryTimeMs) return a.entryTimeMs - b.entryTimeMs;
      return a.nodeKey < b.nodeKey ? -1 : a.nodeKey > b.nodeKey ? 1 : 0;
    });
    expect(combinedTrades).toEqual(single.trades);

    const warmupSets = shards.map((onlyNodeKeys) => {
      const ws = new Set<string>();
      simulateTimelineTrades({ timelines, m1, spec, onlyNodeKeys, warmupSpentNodeKeys: ws });
      return ws;
    });
    const unionWarmup = Array.from(new Set(warmupSets.flatMap((s) => Array.from(s)))).sort();
    expect(unionWarmup).toEqual([...single.warmupSpentNodeKeys].sort());
  });

  it('skips dead non-ancestor timelines in causal passport pool while keeping 100% trade/passport parity', () => {
    const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
    const m1 = makeContinuousM1(startMs, 4 * 24);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
    const spec = {
      id: 'passport_pool_bound',
      symbol: 'XAUUSD',
      fromMs: startMs + DAY_MS,
      toMs: startMs + 3 * DAY_MS,
      stepSec: 300 as const,
      warmupMs: DAY_MS,
      runoffMs: DAY_MS,
      settings,
      pointSize: 0.01,
      digits: 2,
      spreadPips: 1,
      htfAlignment: 'ny_close' as const,
    };

    const full = runBacktestSync({ spec, m1, segments: 1 });
    const baseTimelines = full.timelines!;
    expect(full.trades.length).toBeGreaterThan(2);

    // Clone 400 dead historical 5m timelines closed strictly before `spec.fromMs`
    const template = baseTimelines.find((t) => t.intervals.length > 0)!;
    const deadTimelines = Array.from({ length: 400 }, (_, i) => {
      const iv0 = template.intervals[0];
      const deadId = `dead_hist_box_${i}`;
      const deadFrom = startMs + i * 60_000;
      const deadTo = deadFrom + 300_000;
      return {
        key: `5m|B|${deadFrom}|${deadTo}|${i}`,
        tf: '5m' as const,
        intervals: [
          {
            ...iv0,
            fromMs: deadFrom,
            toMs: deadTo,
            box: { ...iv0.box, id: deadId, tf: '5m' as const, t1Ms: deadFrom, t2Ms: deadTo },
          },
        ],
      };
    });

    const spy = vi.spyOn(chainEngine, 'buildBoxPassportsAndChains');
    try {
      const tradesWithDead = simulateTimelineTrades({
        timelines: [...baseTimelines, ...deadTimelines],
        m1,
        spec,
        skipNodeKeys: new Set(deadTimelines.map((d) => d.key)),
      });
      expect(tradesWithDead).toEqual(full.trades);
      expect(spy.mock.calls.length).toBe(tradesWithDead.length);
      const maxPoolLen = Math.max(...spy.mock.calls.map((c) => c[0].allComputedBoxes.length));
      // Must NOT include the 400 dead non-ancestor timelines in `allComputedBoxes`!
      expect(maxPoolLen).toBeLessThan(baseTimelines.length + 20);
    } finally {
      spy.mockRestore();
    }
  });
});
