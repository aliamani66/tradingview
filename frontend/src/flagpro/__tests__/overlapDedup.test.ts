import { describe, expect, it } from 'vitest';
import { runFlagProPipeline } from '../engine/pipeline';
import { DEFAULT_FLAGPRO_SETTINGS, FlagProSettings } from '../types';
import { XAUUSD_1M_2026_11_20 } from './fixtures/xauusd1m20261120';

const at = (h: number, m: number) => Date.UTC(2026, 10, 20, h, m, 0);

function run(removeOverlapping: boolean) {
  const d = DEFAULT_FLAGPRO_SETTINGS;
  const settings: FlagProSettings = {
    ...d,
    zigzag: {
      ...d.zigzag,
      mode: 'flagpro_swing',
      depth: 6,
      swingBars: 3,
      backstep: 2,
    },
    smartDisplayMode: false,
    historyDaysBack: 0,
    removeOverlapping,
    enableReactionRadar: false,
    autoRevealM1Reactions: false,
    timeframes: {
      ...d.timeframes,
      '4h': { ...d.timeframes['4h'], useAsIndepPivot: false },
      '1m': { ...d.timeframes['1m'], showBoxes: true },
    },
  };
  return runFlagProPipeline({
    symbol: 'XAUUSD',
    chartTf: '1m',
    chartCandles: XAUUSD_1M_2026_11_20,
    mtfCandles: { '1m': XAUUSD_1M_2026_11_20 },
    settings,
    pointSize: 0.01,
    digits: 2,
    replayTimeMs: at(5, 50),
  });
}

describe('overlap deduplication on real XAUUSD 1m candles (2026-11-20)', () => {
  // Bearish node 05:09 -> 05:10 (3521.5 / 3526.8) is broken upward at 05:25 (high 3529.5).
  // Bearish node 05:32 -> 05:36 (3515.3 / 3526.7) forms after that break and covers its whole height.
  const earlier = (snap: ReturnType<typeof run>) =>
    snap.boxes.find((b) => b.tf === '1m' && b.bottomPivotTimeMs === at(5, 9) && b.topPivotTimeMs === at(5, 10));
  const later = (snap: ReturnType<typeof run>) =>
    snap.boxes.find((b) => b.tf === '1m' && b.bottomPivotTimeMs === at(5, 32) && b.topPivotTimeMs === at(5, 36));

  it('fixture sanity: both nodes exist without deduplication', () => {
    const snap = run(false);
    expect(earlier(snap)).toBeDefined();
    expect(later(snap)).toBeDefined();
  });

  it('a later node does not replace an earlier node that was already broken before it formed', () => {
    const snap = run(true);
    expect(earlier(snap)).toBeDefined();
    const b = later(snap);
    expect(b).toBeDefined();
    // The later node keeps its own left edge instead of inheriting the dead node's
    expect(b!.t1Ms).toBeGreaterThanOrEqual(at(5, 29));
  });

  it('N-02: replacing a live earlier node never pulls t1Ms back over candles protruding outside the new box', () => {
    const snap = run(true);
    const b = earlier(snap);
    expect(b).toBeDefined();
    const pivotEndMs = Math.max(b!.topPivotTimeMs, b!.bottomPivotTimeMs);
    expect(b!.t1Ms).toBeGreaterThan(at(5, 3));
    for (const c of XAUUSD_1M_2026_11_20) {
      if (c.timestamp > b!.t1Ms && c.timestamp <= pivotEndMs) {
        expect(c.high).toBeLessThanOrEqual(b!.top);
        expect(c.low).toBeGreaterThanOrEqual(b!.bottom);
      }
    }
  });
});
