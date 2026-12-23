import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { runChunkedBacktest } from '../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../backtest/engineSettings';
import { runBacktestSync, walkSegmentWithStats } from '../backtest/runner';
import { summarizeWorkerTimings } from './fixtures/backtestMetrics';
import { XAUUSD_1M_2026_11_20 } from './fixtures/xauusd1m20261120';
import { buildBacktestSettings } from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const M1_MS = 60_000;
const DAY_MS = 86_400_000;

function isWeekendUtc(tsMs: number): boolean {
  const d = new Date(tsMs);
  const dow = d.getUTCDay();
  const h = d.getUTCHours();
  return dow === 6 || (dow === 5 && h >= 22) || (dow === 0 && h < 22);
}

function makeM1WithWeekend(startMs: number, days: number): Candle[] {
  const out: Candle[] = [];
  let price = 2600;
  for (let m = 0; m < days * 1440; m++) {
    const ts = startMs + m * M1_MS;
    if (isWeekendUtc(ts)) continue;
    const wave = Math.sin(m / 18) * 1.4 + Math.cos(m / 47) * 0.9;
    const open = price;
    const close = +(open + (wave - Math.sin((m - 1) / 18) * 1.4) * 0.4).toFixed(2);
    out.push({
      timestamp: ts,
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

describe('N-49 backtest telemetry', () => {
  it('counts overlapping workers once and keeps gaps out of step percentiles', () => {
    const report = summarizeWorkerTimings([
      { start: 5, end: 15, work: 8, steps: [1, 2, 5], boxes: 9 },
      { start: 6, end: 14, work: 7, steps: [1, 6], boxes: 4 },
    ]);
    expect(report).toMatchObject({ wallMs: 10, workerMs: 15, steps: 5, p95Ms: 6, boxes: 13 });
    expect(summarizeWorkerTimings([])).toMatchObject({ wallMs: 0, steps: 0, p95Ms: null });
  });

  it('observes closed bars only, with identical output when instrumentation is off', () => {
    const m1 = XAUUSD_1M_2026_11_20;
    const segFromMs = m1[0].timestamp;
    const segToMs = m1[m1.length - 1].timestamp + 20 * M1_MS;
    const spec = { id: 'samples', symbol: 'XAUUSD', stepSec: 60, htfAlignment: 'ny_close',
      fromMs: segFromMs, toMs: segToMs, settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS),
      spreadPips: 0.8, digits: 2, pointSize: 0.01, warmupMs: 0, runoffMs: 0 } as const;
    const p = { spec, m1, segFromMs, segToMs };
    const counts: number[] = [];
    const plain = walkSegmentWithStats(p);
    const observed = walkSegmentWithStats({ ...p, onStep: (_ms, boxes) => counts.push(boxes) });
    expect(counts.length).toBe(m1.length);
    expect(Math.max(...counts)).toBeGreaterThan(0);
    expect(observed).toStrictEqual(plain);
  });
  it('populates per-phase telemetry in runBacktestSync with 4 segments', () => {
    // Thursday 2026-01-01 00:00 UTC through Wednesday 2026-01-07 00:00 UTC (includes full FX weekend)
    const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const m1 = makeM1WithWeekend(startMs, 7);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);

    const res = runBacktestSync({
      m1,
      segments: 4,
      spec: {
        id: 'tel_sync_1',
        symbol: 'XAUUSD',
        fromMs: startMs + 2 * DAY_MS,
        toMs: startMs + 5 * DAY_MS,
        stepSec: 300,
        warmupMs: 2 * DAY_MS,
        runoffMs: DAY_MS,
        settings,
        pointSize: 0.01,
        digits: 2,
        spreadPips: 1,
        htfAlignment: 'ny_close',
      },
    });

    const t = res.stats.telemetry;
    expect(t).toBeDefined();
    expect(t!.workerStepsRun).toHaveLength(4);
    expect(t!.workerElapsedMs).toHaveLength(4);
    expect(t!.workerStepsRun.reduce((a, b) => a + b, 0)).toBe(res.stats.steps);
    expect(t!.walkWallMs).toBeGreaterThanOrEqual(0);
    expect(t!.mergeMs).toBeGreaterThanOrEqual(0);
    expect(t!.tradeSimMs).toBeGreaterThanOrEqual(0);
    expect(t!.openExtendMs).toBeGreaterThanOrEqual(0);
    expect(t!.workerSkewRatio).toBeGreaterThanOrEqual(1);
    expect(t!.barsPerSec).toBeGreaterThan(0);
    expect(t!.peakHeapMb === null || t!.peakHeapMb > 0).toBe(true);
  });

  it('aggregates candleLoadMs, dbSaveMs, and chunksTelemetry in runChunkedBacktest', async () => {
    const startMs = Date.UTC(2026, 0, 5, 0, 0, 0);
    const m1 = makeM1WithWeekend(startMs, 6);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
    const savedChunks: Array<{ metaPatch?: Record<string, unknown> }> = [];

    const mockApi = {
      startRun: async () => ({ id: 'tel_run_1' }),
      setRunStatus: async () => ({}),
      saveRunChunk: async (_id: string, payload: { chunkIdx: number; trades: unknown[]; metaPatch?: Record<string, unknown> }) => {
        savedChunks.push(payload);
        return {
          chunksDone: payload.chunkIdx + 1,
          completedUntilMs: startMs + 5 * DAY_MS,
          tradesCount: payload.trades.length,
        };
      },
      finalizeRun: async () => ({ tradesCount: 0 }),
    };

    const res = await runChunkedBacktest({
      spec: {
        id: 'tel_chunk_1',
        symbol: 'XAUUSD',
        fromMs: startMs + 2 * DAY_MS,
        toMs: startMs + 4 * DAY_MS,
        stepSec: 300,
        warmupMs: 2 * DAY_MS,
        runoffMs: DAY_MS,
        settings,
        pointSize: 0.01,
        digits: 2,
        spreadPips: 1,
        htfAlignment: 'ny_close',
      },
      engineSettings: {
        ...DEFAULT_ENGINE_SETTINGS,
        chunkDays: 2,
        interChunkCooldownMs: 0,
      },
      loadM1: async (_sym, fromMs, toMs) =>
        m1.filter((c) => c.timestamp >= fromMs && c.timestamp < toMs),
      api: mockApi as unknown as Parameters<typeof runChunkedBacktest>[0]['api'],
      executeChunk: async (p) =>
        runBacktestSync({
          spec: p.spec,
          m1: p.m1,
          segments: 2,
          seedHtf: p.seedHtf,
          seedLastClosed: p.seedLastClosed,
          nodeCarry: p.nodeCarry,
        }),
      signal: new AbortController().signal,
      onProgress: () => {},
    });

    expect(res.status).toBe('completed');
    expect(savedChunks.length).toBeGreaterThanOrEqual(1);
    const stats = (savedChunks[0].metaPatch?.stats ?? {}) as {
      telemetry?: {
        candleLoadMs?: number;
        dbSaveMs?: number;
        chunksTelemetry?: Array<{ chunkIdx: number; steps: number; walkWallMs: number }>;
      };
    };
    expect(stats.telemetry).toBeDefined();
    expect(stats.telemetry!.candleLoadMs).toBeGreaterThanOrEqual(0);
    expect(stats.telemetry!.dbSaveMs).toBeGreaterThanOrEqual(0);
    expect(stats.telemetry!.chunksTelemetry?.length).toBe(1);
    expect(stats.telemetry!.chunksTelemetry![0].chunkIdx).toBe(0);
  });
});
