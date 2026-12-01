import { Candle } from '../../types/chart';
import { ZigZagEngineConfig, ZigZagPivot } from '../types';
import { buildAlternatingPivots } from './zigzagEngine';

export interface PivotMoveSample {
  firstSeenAtBar: number;
  from: { timestampMs: number; price: number; isHigh: boolean };
  to: { timestampMs: number; price: number } | null;
}

export interface PivotStabilityReport {
  registered: number;
  moved: number;
  removed: number;
  samples: PivotMoveSample[];
}

// Smallest series length buildAlternatingPivots accepts (it returns [] below 5 candles).
const MIN_PREFIX = 5;

const pivotKey = (p: { timestampMs: number; price: number }): string => `${p.timestampMs}|${p.price}`;

/**
 * Replays the series bar by bar (the last candle of each prefix is treated as still forming,
 * as on a live chart) and counts registered pivots that later change time/price or disappear.
 * Each pivot is counted at most once.
 */
export function measureRegisteredPivotStability(
  candles: Candle[],
  cfg: ZigZagEngineConfig,
  pointSize: number,
  maxSamples = 20
): PivotStabilityReport {
  const report: PivotStabilityReport = { registered: 0, moved: 0, removed: 0, samples: [] };
  const liveCfg = { ...cfg, includeDevelopingLeg: false };
  const seen = new Set<string>();
  // Registered pivots still being watched, with their last known position in the sequence.
  let watched: Array<{ pivot: ZigZagPivot; index: number; firstSeenAtBar: number }> = [];

  for (let k = MIN_PREFIX; k <= candles.length; k++) {
    const pivots = buildAlternatingPivots(candles.slice(0, k), liveCfg, pointSize);
    const byKey = new Map<string, number>();
    pivots.forEach((p, i) => byKey.set(pivotKey(p), i));

    const stillWatched: typeof watched = [];
    for (const w of watched) {
      const sameIdx = byKey.get(pivotKey(w.pivot));
      if (sameIdx !== undefined) {
        stillWatched.push({ ...w, index: sameIdx });
        continue;
      }
      const atSlot = pivots[w.index];
      const to = atSlot && atSlot.isHigh === w.pivot.isHigh ? atSlot : null;
      if (to) report.moved++;
      else report.removed++;
      if (report.samples.length < maxSamples) {
        report.samples.push({
          firstSeenAtBar: w.firstSeenAtBar,
          from: { timestampMs: w.pivot.timestampMs, price: w.pivot.price, isHigh: w.pivot.isHigh },
          to: to ? { timestampMs: to.timestampMs, price: to.price } : null,
        });
      }
    }
    watched = stillWatched;

    pivots.forEach((p, i) => {
      const key = pivotKey(p);
      if (seen.has(key)) return;
      seen.add(key);
      report.registered++;
      watched.push({ pivot: p, index: i, firstSeenAtBar: k - 1 });
    });
  }
  return report;
}
