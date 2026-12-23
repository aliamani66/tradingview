import { describe, expect, it, vi, beforeEach } from 'vitest';
import { useChartStore } from '../../store/useChartStore';
import { filterSafeReplayOlderCandles } from '../replayChartView';
import type { Candle } from '../../types/chart';

function makeCandles(fromTs: number, count: number): Candle[] {
  return Array.from({ length: count }, (_, idx) => {
    const ts = fromTs + idx;
    return {
      timestamp: ts,
      open: 2000 + idx,
      high: 2001 + idx,
      low: 1999 + idx,
      close: 2000.5 + idx,
      volume: 10,
    };
  });
}

describe('P2-01: useChartStore prependCandles & stepReplayBackward in Replay mode', () => {
  beforeEach(() => {
    useChartStore.setState((state) => ({
      candles: [],
      hasMoreHistory: true,
      replay: {
        ...state.replay,
        isActive: false,
        isSelectingCut: false,
        isPlaying: false,
        allCandles: [],
        cutIndex: -1,
        replayTimeMs: 0,
        subCandles: [],
        subIndex: -1,
      },
      bridge: {},
    }));
  });

  it('prepends older candles in Replay mode without shifting the cut candle or leaking future candles', () => {
    const allCandles = makeCandles(1000, 100); // 1000..1099
    const visible = allCandles.slice(0, 51); // 1000..1050 (cutIndex = 50)
    useChartStore.setState((state) => ({
      candles: visible,
      hasMoreHistory: true,
      replay: {
        ...state.replay,
        isActive: true,
        isSelectingCut: false,
        allCandles,
        cutIndex: 50,
        replayTimeMs: 1050 + 60_000,
      },
    }));

    const older = makeCandles(970, 30); // 970..999
    useChartStore.getState().prependCandles(older, true);

    const next = useChartStore.getState();
    expect(next.candles).toHaveLength(81);
    expect(next.candles[0].timestamp).toBe(970);
    expect(next.candles[next.candles.length - 1].timestamp).toBe(1050);
    expect(next.replay.allCandles).toHaveLength(130);
    expect(next.replay.cutIndex).toBe(80);
    expect(next.replay.allCandles[80].timestamp).toBe(1050);
    expect(next.hasMoreHistory).toBe(true);
  });

  it('keeps cutIndex unchanged and marks hasMoreHistory false when older is empty', () => {
    const allCandles = makeCandles(1000, 60);
    useChartStore.setState((state) => ({
      candles: allCandles.slice(0, 31),
      hasMoreHistory: true,
      replay: {
        ...state.replay,
        isActive: true,
        isSelectingCut: false,
        allCandles,
        cutIndex: 30,
      },
    }));

    useChartStore.getState().prependCandles([], false);

    const next = useChartStore.getState();
    expect(next.hasMoreHistory).toBe(false);
    expect(next.replay.cutIndex).toBe(30);
    expect(next.replay.allCandles).toHaveLength(60);
  });

  it('triggers loadMoreDeepHistory when stepping backward near start and allows stepping below index 20 down to 1', () => {
    const allCandles = makeCandles(1000, 40);
    const loadMoreDeepHistory = vi.fn();
    const applyReplaySlice = vi.fn();
    useChartStore.setState((state) => ({
      candles: allCandles.slice(0, 21),
      hasMoreHistory: true,
      bridge: { loadMoreDeepHistory, applyReplaySlice },
      replay: {
        ...state.replay,
        isActive: true,
        isSelectingCut: false,
        allCandles,
        cutIndex: 20,
      },
    }));

    useChartStore.getState().stepReplayBackward();

    const next = useChartStore.getState();
    expect(loadMoreDeepHistory).toHaveBeenCalledWith(5000);
    expect(next.replay.cutIndex).toBe(19);
    expect(next.candles).toHaveLength(20);
  });
});

describe('P2-02: filterSafeReplayOlderCandles', () => {
  it('filters out candles >= beforeTs or > replayTimeMs and keeps strictly older candles', () => {
    const incoming = makeCandles(995, 15); // 995..1009
    const safe = filterSafeReplayOlderCandles(incoming, 1002, 1005);
    expect(safe.map((c) => c.timestamp)).toEqual([995, 996, 997, 998, 999, 1000, 1001]);

    // When replayTimeMs is earlier than beforeTs, clamp at replayTimeMs as well
    const clamped = filterSafeReplayOlderCandles(incoming, 1008, 1000);
    expect(clamped.map((c) => c.timestamp)).toEqual([995, 996, 997, 998, 999, 1000]);
  });
});
