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

  it('fetches back to visible right-edge timestamp on LTF switch and scrolls back to it', async () => {
    const { useChartStore } = await import('../useChartStore');
    const { api } = await import('../../services/api');

    const M1 = 60_000;
    const viewedTs = ANCHOR - 2000 * M1; // Older than initial 1,500 1m bars!
    const recent1m = Array.from({ length: 1500 }, (_, i) => bar(ANCHOR - (1500 - i) * M1));
    const older1m = Array.from({ length: 1000 }, (_, i) => bar(ANCHOR - (2500 - i) * M1));
    const win1m = [
      ...Array.from({ length: 60 }, (_, i) => bar(ANCHOR - (60 - i) * M1)),
      ...Array.from({ length: 200 }, (_, i) => bar(ANCHOR + i * M1)),
    ];

    (api.getCandles as any).mockImplementation(async (_sym: string, _tf: string, _lim: number, beforeTs?: number) => {
      if (beforeTs && beforeTs <= recent1m[0].timestamp) {
        return { candles: older1m, has_more: true };
      }
      return { candles: recent1m, has_more: true };
    });
    (api.getCandlesWindow as any).mockResolvedValueOnce({ candles: win1m, has_more: true });

    const scrollToTimestamp = vi.fn();
    useChartStore.setState((s) => ({
      symbol: 'XAUUSD',
      timeframe: '1m',
      bridge: {
        ...s.bridge,
        getVisibleRightTimestamp: () => viewedTs,
        scrollToTimestamp,
      },
      replay: {
        ...s.replay,
        isActive: true,
        isSelectingCut: false,
        stepTimeframe: '1m',
        replayTimeMs: ANCHOR,
      },
    }));

    await useChartStore.getState().reloadReplayForTimeframe('1m');

    const st = useChartStore.getState();
    expect(st.candles[0].timestamp).toBeLessThanOrEqual(viewedTs);
    expect(st.candles[st.candles.length - 1].timestamp + M1).toBeLessThanOrEqual(ANCHOR);
    expect(scrollToTimestamp).toHaveBeenCalledWith(viewedTs);
  });
});
