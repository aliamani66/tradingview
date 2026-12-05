import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Candle, ReplayState } from '../../types/chart';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const mockGetCandles = vi.fn();
const mockGetCandlesWindow = vi.fn();

vi.mock('../../services/api', () => ({
  api: {
    getCandles: (...args: unknown[]) => mockGetCandles(...args),
    getCandlesWindow: (...args: unknown[]) => mockGetCandlesWindow(...args),
  },
}));

function makeSeries(count: number, stepMs: number, endTs: number): Candle[] {
  const start = endTs - (count - 1) * stepMs;
  return Array.from({ length: count }, (_, i) => ({
    timestamp: start + i * stepMs,
    open: 2000,
    high: 2002,
    low: 1998,
    close: 2001,
    volume: 10,
    spread: 10,
  }));
}

describe('mtfDataManager replay cache TTL (N-04)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps MTF cache alive past 20s in Replay mode while still expiring after 20s in Live mode', async () => {
    const { clearFlagProMtfCache, loadMtfCandleBundle } = await import('../engine/mtfDataManager');
    clearFlagProMtfCache();

    const anchor = Date.UTC(2026, 11, 4, 10, 0);
    const h1Bars = makeSeries(200, 3_600_000, anchor);
    const m15Bars = makeSeries(200, 900_000, anchor);

    mockGetCandles.mockImplementation(async (_sym: string, tf: string) => ({
      candles: tf === '1h' ? h1Bars : m15Bars,
      digits: 2,
      has_more: false,
    }));
    mockGetCandlesWindow.mockResolvedValue({ candles: [], digits: 2, has_more: false });

    const settings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: false,
      enableProximityRadar: false,
      enableReactionRadar: false,
      showIndepPivotSourceNodes: false,
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '1W': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1W'], showBoxes: false, useAsIndepPivot: false, showMouth: false },
        '1D': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1D'], showBoxes: false, useAsIndepPivot: false, showMouth: false },
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], showBoxes: false, useAsIndepPivot: false, showMouth: false },
        '1h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1h'], showBoxes: true, useAsIndepPivot: false, showMouth: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true, useAsIndepPivot: false, showMouth: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false, useAsIndepPivot: false, showMouth: false },
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: false, useAsIndepPivot: false, showMouth: false },
      },
    };

    const replay: ReplayState = {
      isActive: true,
      isSelectingCut: false,
      isPlaying: false,
      isLoadingReplayData: false,
      speedMs: 500,
      replayTimeMs: anchor,
      stepTimeframe: '15m',
      cutIndex: 199,
      allCandles: m15Bars,
      subCandles: [],
      subIndex: -1,
      hasMoreForward: true,
    };

    await loadMtfCandleBundle({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: m15Bars,
      settings,
      liveTick: null,
      replay,
    });
    expect(mockGetCandles).toHaveBeenCalledTimes(2); // fetched 15m prefix + 1h once

    // Advance 35 seconds (> 20s CACHE_TTL_MS): replay should NOT refetch 15m or 1h
    vi.advanceTimersByTime(35_000);
    await loadMtfCandleBundle({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: m15Bars,
      settings,
      liveTick: null,
      replay: { ...replay, replayTimeMs: anchor - 900_000 },
    });
    expect(mockGetCandles).toHaveBeenCalledTimes(2);

    // In Live mode after >20s, it DOES refresh from backend
    await loadMtfCandleBundle({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: m15Bars,
      settings,
      liveTick: null,
      replay: null,
    });
    expect(mockGetCandles).toHaveBeenCalledTimes(4);
  });
});
