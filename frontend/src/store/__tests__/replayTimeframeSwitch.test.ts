import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Candle } from '../../types/chart';

const M15 = 15 * 60_000;
// Tuesday 2026-11-24 12:00 UTC
const ANCHOR = Date.UTC(2026, 10, 24, 12, 0, 0);

function bar(ts: number): Candle {
  return { timestamp: ts, open: 100, high: 101, low: 99, close: 100, volume: 1, spread: 1 };
}

// 1,500 bars of history counted back from the anchor, as the count-based history endpoint returns them
const HISTORY = Array.from({ length: 1500 }, (_, i) => bar(ANCHOR - (1500 - i) * M15));
// The time-span window endpoint: session gaps leave only 60 bars before the anchor, 200 after it
const WINDOW = [
  ...Array.from({ length: 60 }, (_, i) => bar(ANCHOR - (60 - i) * M15)),
  ...Array.from({ length: 200 }, (_, i) => bar(ANCHOR + i * M15)),
];

vi.mock('../../services/api', () => ({
  api: {
    getCandles: vi.fn(async () => ({ candles: HISTORY, has_more: true })),
    getCandlesWindow: vi.fn(async () => ({ candles: WINDOW, has_more: true })),
  },
}));

describe('reloadReplayForTimeframe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps a full screen of history after a timeframe switch even when the window has session gaps', async () => {
    const { useChartStore } = await import('../useChartStore');
    const { api } = await import('../../services/api');

    useChartStore.setState((s) => ({
      symbol: 'XAUUSD',
      timeframe: '15m',
      replay: {
        ...s.replay,
        isActive: true,
        isSelectingCut: false,
        stepTimeframe: '15m',
        replayTimeMs: ANCHOR,
      },
    }));

    await useChartStore.getState().reloadReplayForTimeframe('15m');

    const st = useChartStore.getState();
    // Every revealed bar is closed at the replay clock: no look-ahead
    expect(st.candles[st.candles.length - 1].timestamp + M15).toBeLessThanOrEqual(ANCHOR);
    expect(st.candles.length).toBe(1500);
    // Bars after the anchor are still loaded for stepping forward
    expect(st.replay.allCandles.length).toBe(1700);
    expect(st.replay.cutIndex).toBe(1499);
    expect(api.getCandles).toHaveBeenCalledWith('XAUUSD', '15m', 1500, ANCHOR);
  });
});
