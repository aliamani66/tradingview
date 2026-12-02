import { beforeEach, describe, expect, it } from 'vitest';
import {
  resolveOverlayCoordinates,
  setOverlayActiveTimeframe,
  setOverlayPixelConverter,
} from '../index';
import { useChartStore } from '../../store/useChartStore';
import { Candle } from '../../types/chart';

const M1 = 60_000;
const BASE = Date.UTC(2026, 11, 1, 5, 0, 0);

function bar(i: number): Candle {
  return {
    timestamp: BASE + i * M1,
    open: 3600,
    high: 3605,
    low: 3595,
    close: 3602,
    volume: 100,
    spread: 15,
  };
}

describe('resolveOverlayCoordinates', () => {
  beforeEach(() => {
    setOverlayActiveTimeframe('1m');
    useChartStore.setState({
      candles: Array.from({ length: 100 }, (_, i) => bar(i)),
    });
    // Linear pixel converter: x = dataIndex * 10, y = 500 - (value - 3600)
    setOverlayPixelConverter((pts) =>
      pts.map((p) => ({
        x: typeof p.dataIndex === 'number' ? p.dataIndex * 10 : 0,
        y: typeof p.value === 'number' ? 500 - (p.value - 3600) : 0,
      }))
    );
  });

  it('keeps coordinates unchanged when all overlay points lie within loaded candles', () => {
    const coords = [
      { x: 100, y: 490 },
      { x: 250, y: 510 },
    ];
    const resolved = resolveOverlayCoordinates(coords, {
      points: [
        { timestamp: BASE + 10 * M1, value: 3610 },
        { timestamp: BASE + 25 * M1, value: 3590 },
      ],
    });
    expect(resolved).toEqual(coords);
  });

  it('projects points older than first candle off-screen left instead of clamping to bar 0', () => {
    // KLineCharts binarySearchNearest clamps points before BASE onto dataIndex 0 -> x = 0
    const clampedCoords = [
      { x: 0, y: 670 },
      { x: 0, y: 680 },
    ];
    const resolved = resolveOverlayCoordinates(clampedCoords, {
      points: [
        { timestamp: BASE - 180 * M1, value: 3430 },
        { timestamp: BASE - 160 * M1, value: 3420 },
      ],
    });
    expect(resolved[0].x).toBe(-1800);
    expect(resolved[1].x).toBe(-1600);
    expect(resolved[0].y).toBe(670);
    expect(resolved[1].y).toBe(680);
  });

  it('projects future points beyond last candle into future space instead of clamping to last bar', () => {
    const clampedCoords = [
      { x: 980, y: 495 },
      { x: 980, y: 505 },
    ];
    const resolved = resolveOverlayCoordinates(clampedCoords, {
      points: [
        { timestamp: BASE + 110 * M1, value: 3605 },
        { timestamp: BASE + 120 * M1, value: 3595 },
      ],
    });
    // Last candle is index 99 (BASE + 99 * M1); +11 and +21 bars forward -> index 110 and 120
    expect(resolved[0].x).toBe(1100);
    expect(resolved[1].x).toBe(1200);
  });
});
