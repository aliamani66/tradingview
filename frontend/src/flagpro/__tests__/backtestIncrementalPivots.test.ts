import { describe, expect, it } from 'vitest';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { IndependentPivotRegistry } from '../engine/independentPivots';
import { buildAlternatingPivots, createZigZagFractalCache } from '../engine/zigzagEngine';
import {
  DEFAULT_FLAGPRO_SETTINGS as settings, FLAGPRO_TF_LABELS, FLAGPRO_TF_SECONDS,
  type FlagProTimeframe, type IndependentPivotItem, type ZigZagPivot,
} from '../types';

const minute = 60_000;
const point = 0.01;
function pivot(t: number, price: number, high = true): ZigZagPivot {
  return { barIndex: t, timestampMs: t * minute, price, isHigh: high, label: high ? 'H' : 'L', confirmed: true };
}

function lock(t: number, price: number, ...sourceTfs: FlagProTimeframe[]): IndependentPivotItem {
  return {
    id: String(t), timestampMs: t * minute, price, isHigh: true, sourceTfs,
    fromBoxEdgeLock: true, hasIP: true, color: '', tfTags: sourceTfs.map(tf => FLAGPRO_TF_LABELS[tf]),
  };
}

// Exhaustive match in input order, including both side effects of each lock.
function exhaustive(pivots: ZigZagPivot[], items: IndependentPivotItem[], tf: FlagProTimeframe) {
  for (const item of items) {
    const higher = item.sourceTfs.filter(src => FLAGPRO_TF_SECONDS[src] > FLAGPRO_TF_SECONDS[tf]);
    if (!item.fromBoxEdgeLock || !higher.length) continue;
    const span = 1000 * Math.max(...higher.map(src => FLAGPRO_TF_SECONDS[src]));
    const tolerance = Math.max(15 * point, Math.abs(item.price) * 0.0002);
    let best: ZigZagPivot | undefined;
    for (const p of pivots) {
      if (p.isHigh !== item.isHigh || Math.abs(p.timestampMs - item.timestampMs) > span) continue;
      const diff = Math.abs(p.price - item.price);
      if (diff <= tolerance && (!best || diff < Math.abs(best.price - item.price))) best = p;
    }
    if (!best) continue;
    best.lockedByHTF = [...new Set([...(best.lockedByHTF ?? []), ...higher])];
    if (!item.tfTags.includes(FLAGPRO_TF_LABELS[tf])) item.tfTags.push(FLAGPRO_TF_LABELS[tf]);
  }
}

describe('N-74 HTF locks', () => {
  it('ignores equal and lower timeframes without creating empty locks or tags', () => {
    const registry = new IndependentPivotRegistry(settings, point, false, new Map());
    const items = [lock(10, 100, '5m'), lock(10, 100, '1m')];
    registry.restoreSnapshot({ items });
    const pivots = [pivot(10, 100)];
    registry.applyHtfLocksToLowerTimeframePivots(pivots, '5m', []);
    expect(pivots).toStrictEqual([pivot(10, 100)]);
    expect(registry.getAll()).toStrictEqual(items);
  });

  it('keeps inclusive edges, first ties, source order and existing locks after snapshot replacement', () => {
    const registry = new IndependentPivotRegistry(settings, point, false, new Map());
    const items = [lock(110, 100, '1h', '5m', '15m'), lock(290, 100, '4h'),
      lock(-11, 100, '1h'), lock(171, 100, '1h'), lock(110, 100.5, '1h')];
    for (const pivots of [
      [pivot(50, 100), pivot(50, 100), pivot(111, 100, false), pivot(170, 100)],
      [pivot(50, 100.125), pivot(51, 100), pivot(52, 100), pivot(170, 99.875)],
      [pivot(170, 100), pivot(50, 100), pivot(110, 100)],
      [pivot(170, 100)],
    ]) {
      const previous: FlagProTimeframe[] = ['1D'];
      pivots[0].lockedByHTF = previous;
      registry.restoreSnapshot({ items });
      const expected = structuredClone({ pivots, items });
      exhaustive(expected.pivots, expected.items, '5m');
      registry.applyHtfLocksToLowerTimeframePivots(pivots, '5m', []);
      expect({ pivots, items: registry.getAll() }).toStrictEqual(expected);
      expect(previous).toStrictEqual(['1D']);
    }
  });

  it('rechecks the wider window and price after an unlocked pivot acquires a higher source', () => {
    const registry = new IndependentPivotRegistry(settings, point, false, new Map());
    const params = { timestampMs: 200 * minute, price: 100, isHigh: true, hasIP: true };
    registry.upsertPivot({ ...params, tf: '5m', fromBoxEdgeLock: false });
    registry.upsertPivot({ ...params, tf: '15m', fromBoxEdgeLock: true });
    const pivots = [pivot(250, 100.1)];
    registry.applyHtfLocksToLowerTimeframePivots(pivots, '5m', []);
    expect(pivots[0]).not.toHaveProperty('lockedByHTF');
    registry.upsertPivot({ ...params, price: 100.1, tf: '1h', fromBoxEdgeLock: false });
    registry.applyHtfLocksToLowerTimeframePivots(pivots, '5m', []);
    expect(pivots[0].lockedByHTF).toStrictEqual(['15m', '1h']);
  });

  it('revalidates stale indices across registry changes, shifts, ties and one-pivot probes', () => {
    const hints = new Map<FlagProTimeframe, Uint32Array>();
    for (const times of [[1, 2, 3, 10, 11], [19], [2, 3, 10, 11], [10, 10, 10], [0, 5], [2, 3, 4, 9, 10]]) {
      const registry = new IndependentPivotRegistry(settings, point, true, hints);
      const items = [lock(15, 100, '5m')];
      registry.restoreSnapshot({items});
      const pivots = times.map(t => pivot(t, 100));
      const expected = structuredClone(pivots);
      exhaustive(expected, items, '1m');
      const before = hints.get('1m')?.[0];
      registry.applyHtfLocksToLowerTimeframePivots(pivots, '1m', []);
      expect(pivots).toStrictEqual(expected);
      expect(registry.getAll()).toStrictEqual(items);
      if (times.length === 1) expect(hints.get('1m')?.[0]).toBe(before);
      if (times.includes(10)) expect(hints.get('1m')?.[0]).toBe(times.indexOf(10));
      for (const p of pivots) if (p.lockedByHTF) expect(p.lockedByHTF).not.toBe(registry.getAll()[0].sourceTfs);
    }
  });

  it.each(['tv_standard', 'flagpro_swing'] as const)('matches every %s pivot across gaps and the M1 cap', mode => {
    const m1 = Array.from({ length: 5016 }, (_, i) => {
      const price = 100 + Math.round(4 * Math.sin(i / 6));
      const wick = i % 23 === 0 ? 8 : 1;
      return { timestamp: (i + (i >= 4998 ? 60 : 0)) * minute, open: price, high: price + wick,
        low: price - wick, close: price + (i % 2 ? 1 : -1), volume: 1 };
    });
    const slicer = new AsOfMtfSlicer(m1, 'epoch');
    const cfg = { ...settings.zigzag, mode, includeDevelopingLeg: true };
    const registry = new IndependentPivotRegistry(settings, point, false, new Map());
    const cache = createZigZagFractalCache();
    const htfCache = createZigZagFractalCache();
    let hits = 0;
    for (const bar of m1.slice(4991)) {
      const t = bar.timestamp + minute;
      const view = slicer.advanceTo(t).mtfCandles;
      const bars = view['1m']!;
      const higher = view['5m']!;
      const closed = higher[higher.length - 1].timestamp + 5 * minute <= t;
      const htf = buildAlternatingPivots(higher, cfg, point, { lastBarClosed: closed, fractalCache: htfCache });
      expect(htf).toStrictEqual(buildAlternatingPivots(higher, cfg, point, { lastBarClosed: closed }));
      const items = htf.slice(-12).map(p => ({
        ...lock(p.timestampMs / minute, p.price, '5m'), isHigh: p.isHigh, pending: !p.confirmed,
      }));
      registry.restoreSnapshot({ items });
      const expected = buildAlternatingPivots(bars, cfg, point, { lastBarClosed: true });
      exhaustive(expected, items, '1m');
      const actual = buildAlternatingPivots(bars, cfg, point, { lastBarClosed: true, fractalCache: cache });
      registry.applyHtfLocksToLowerTimeframePivots(actual, '1m', bars);
      expect(actual).toStrictEqual(expected);
      expect(registry.getAll()).toStrictEqual(items);
      hits += actual.filter(p => p.lockedByHTF).length;
    }
    expect(hits).toBeGreaterThan(0);
  });
});
