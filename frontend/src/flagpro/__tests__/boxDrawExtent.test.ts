import { describe, expect, it } from 'vitest';
import {
  computeStaggeredLiveRightEdges,
  placeCanvasBadgeRect,
  resolveBoxDrawExtent,
} from '../overlay/boxDrawExtent';
import { FLAGPRO_TF_LABELS, FlagBoxItem, FlagProTimeframe } from '../types';

const T = 1_700_006_400_000;
const MIN = 60_000;

function makeBox(p: Partial<FlagBoxItem> & { id: string; tf: FlagProTimeframe }): FlagBoxItem {
  return {
    boxName: p.id,
    tfTag: FLAGPRO_TF_LABELS[p.tf],
    swingIdx: 0,
    t1Ms: 0,
    t2Ms: 0,
    formationTimeMs: 0,
    confirmationTimeMs: 0,
    topPivotTimeMs: 0,
    bottomPivotTimeMs: 0,
    top: 0,
    bottom: 0,
    isMitigated: false,
    baseColor: '#fff',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: true,
    isPreIP: false,
    isLSBull: false,
    lsSourceTfTag: '',
    targetIPTimeMs: 0,
    targetIPIsHigh: false,
    isBOFlag: false,
    isRSBull: false,
    isOInner: false,
    isOInnerBull: false,
    originSourceTfTag: '',
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    rsTags: [],
    conciseRoleTag: '',
    fullChainRoleTag: '',
    displayLabel: '',
    drawColor: '#fff',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...p,
  };
}

describe('resolveBoxDrawExtent', () => {
  // Replay: the chart already shows candles the engine has not checked yet (the snapshot is one or more steps old)
  const snapshotMaxTimeMs = T + 10 * MIN;
  const liveCandleTs = T + 13 * MIN;
  const unmitigated = makeBox({ id: 'b', tf: '1m', t1Ms: T, t2Ms: snapshotMaxTimeMs });

  it('does not draw an unmitigated box over candles the engine has not checked yet', () => {
    const extent = resolveBoxDrawExtent({
      box: unmitigated,
      extensionMode: 'until_mitigated',
      liveCandleTs,
      snapshotMaxTimeMs,
    });
    expect(extent.effectiveT2Ms).toBe(snapshotMaxTimeMs);
    expect(extent.reachesLiveCandle).toBe(false);
  });

  it('does not run a live_infinite box to the viewport edge while the snapshot is behind the chart', () => {
    const extent = resolveBoxDrawExtent({
      box: unmitigated,
      extensionMode: 'live_infinite',
      liveCandleTs,
      snapshotMaxTimeMs,
    });
    expect(extent.extendInfinite).toBe(false);
    expect(extent.effectiveT2Ms).toBe(snapshotMaxTimeMs);
  });

  it('extends an unmitigated box to the live candle once the snapshot has caught up', () => {
    const extent = resolveBoxDrawExtent({
      box: unmitigated,
      extensionMode: 'until_mitigated',
      liveCandleTs,
      snapshotMaxTimeMs: liveCandleTs,
    });
    expect(extent.effectiveT2Ms).toBe(liveCandleTs);
    expect(extent.reachesLiveCandle).toBe(true);
  });

  it('keeps live_infinite when the snapshot is current', () => {
    const extent = resolveBoxDrawExtent({
      box: unmitigated,
      extensionMode: 'live_infinite',
      liveCandleTs,
      snapshotMaxTimeMs: liveCandleTs,
    });
    expect(extent.extendInfinite).toBe(true);
  });

  it('ends a mitigated box at its break candle even if mitigationTimeMs equals liveCandleTs', () => {
    const mitigated = makeBox({
      id: 'm',
      tf: '1m',
      t1Ms: T,
      t2Ms: T + 6 * MIN,
      isMitigated: true,
      mitigationTimeMs: T + 6 * MIN,
    });
    const extent = resolveBoxDrawExtent({
      box: mitigated,
      extensionMode: 'until_mitigated',
      liveCandleTs,
      snapshotMaxTimeMs: liveCandleTs,
    });
    expect(extent.effectiveT2Ms).toBe(T + 6 * MIN);
    expect(extent.reachesLiveCandle).toBe(false);

    const mitigatedAtLive = makeBox({
      id: 'm-live',
      tf: '1m',
      t1Ms: T,
      t2Ms: liveCandleTs,
      isMitigated: true,
      mitigationTimeMs: liveCandleTs,
    });
    const extentAtLive = resolveBoxDrawExtent({
      box: mitigatedAtLive,
      extensionMode: 'until_mitigated',
      liveCandleTs,
      snapshotMaxTimeMs: liveCandleTs,
    });
    expect(extentAtLive.effectiveT2Ms).toBe(liveCandleTs);
    expect(extentAtLive.reachesLiveCandle).toBe(false);
    expect(extentAtLive.extendInfinite).toBe(false);
  });
});

describe('computeStaggeredLiveRightEdges', () => {
  it('places smaller unmitigated boxes further right with >= 10px spacing', () => {
    const h1 = makeBox({ id: 'h1', tf: '1h', t1Ms: T, bottom: 2000, top: 2040 });
    const m15 = makeBox({ id: 'm15', tf: '15m', t1Ms: T + MIN, bottom: 2010, top: 2025 });
    const m5 = makeBox({ id: 'm5', tf: '5m', t1Ms: T + 2 * MIN, bottom: 2015, top: 2020 });

    const map = computeStaggeredLiveRightEdges({
      items: [
        { box: m5, reachesLiveCandle: true, extendInfinite: false },
        { box: h1, reachesLiveCandle: true, extendInfinite: false },
        { box: m15, reachesLiveCandle: true, extendInfinite: false },
      ],
      liveCandleX: 700,
      viewRight: 950,
      barSpace: 8,
    });

    expect(map.size).toBe(3);
    const xH1 = map.get('h1')!;
    const xM15 = map.get('m15')!;
    const xM5 = map.get('m5')!;
    expect(xH1).toBeLessThan(xM15);
    expect(xM15).toBeLessThan(xM5);
    expect(xM15 - xH1).toBeGreaterThanOrEqual(10);
    expect(xM5 - xM15).toBeGreaterThanOrEqual(10);
  });

  it('omits mitigated boxes even if reachesLiveCandle or extendInfinite is flagged', () => {
    const mitigated = makeBox({
      id: 'mit',
      tf: '15m',
      t1Ms: T,
      bottom: 2000,
      top: 2010,
      isMitigated: true,
      mitigationTimeMs: T + 13 * MIN,
    });
    const alive = makeBox({
      id: 'alive',
      tf: '5m',
      t1Ms: T,
      bottom: 2000,
      top: 2005,
      isMitigated: false,
    });

    const map = computeStaggeredLiveRightEdges({
      items: [
        { box: mitigated, reachesLiveCandle: false, extendInfinite: false },
        { box: alive, reachesLiveCandle: true, extendInfinite: false },
      ],
      liveCandleX: 700,
      viewRight: 950,
      barSpace: 8,
    });

    expect(map.has('mit')).toBe(false);
    expect(map.has('alive')).toBe(true);
  });

  it('includes reacted but unmitigated boxes ordered by height', () => {
    const large = makeBox({
      id: 'large',
      tf: '1h',
      t1Ms: T,
      bottom: 2000,
      top: 2030,
      hasReaction: true,
      reactionCount: 1,
      isMitigated: false,
    });
    const small = makeBox({
      id: 'small',
      tf: '5m',
      t1Ms: T + MIN,
      bottom: 2005,
      top: 2012,
      hasReaction: true,
      reactionCount: 1,
      isMitigated: false,
    });

    const map = computeStaggeredLiveRightEdges({
      items: [
        { box: small, reachesLiveCandle: true, extendInfinite: false },
        { box: large, reachesLiveCandle: true, extendInfinite: false },
      ],
      liveCandleX: 700,
      viewRight: 950,
      barSpace: 8,
    });

    expect(map.size).toBe(2);
    expect(map.get('large')!).toBeLessThan(map.get('small')!);
  });

  it('compresses stagger span proportionally under tight right margin while preserving monotonic order', () => {
    const boxes = [
      makeBox({ id: 'b1', tf: '1h', t1Ms: T, bottom: 2000, top: 2050 }),
      makeBox({ id: 'b2', tf: '15m', t1Ms: T, bottom: 2000, top: 2030 }),
      makeBox({ id: 'b3', tf: '5m', t1Ms: T, bottom: 2000, top: 2015 }),
      makeBox({ id: 'b4', tf: '1m', t1Ms: T, bottom: 2000, top: 2005 }),
    ];

    const map = computeStaggeredLiveRightEdges({
      items: boxes.map((box) => ({ box, reachesLiveCandle: true, extendInfinite: false })),
      liveCandleX: 880,
      viewRight: 920,
      barSpace: 8,
    });

    const xs = boxes.map((b) => map.get(b.id)!);
    for (const x of xs) {
      expect(x).toBeGreaterThan(880);
      expect(x).toBeLessThanOrEqual(916);
    }
    expect(xs[0]).toBeLessThan(xs[1]);
    expect(xs[1]).toBeLessThan(xs[2]);
    expect(xs[2]).toBeLessThan(xs[3]);
  });

  it('staggers extendInfinite boxes inward from viewRight - 4 so smallest sits furthest right', () => {
    const h1 = makeBox({ id: 'h1', tf: '1h', t1Ms: T, bottom: 2000, top: 2040 });
    const m15 = makeBox({ id: 'm15', tf: '15m', t1Ms: T + MIN, bottom: 2010, top: 2025 });
    const m5 = makeBox({ id: 'm5', tf: '5m', t1Ms: T + 2 * MIN, bottom: 2015, top: 2020 });

    const map = computeStaggeredLiveRightEdges({
      items: [
        { box: h1, reachesLiveCandle: false, extendInfinite: true },
        { box: m15, reachesLiveCandle: false, extendInfinite: true },
        { box: m5, reachesLiveCandle: false, extendInfinite: true },
      ],
      liveCandleX: 700,
      viewRight: 950,
      barSpace: 8,
    });

    const xH1 = map.get('h1')!;
    const xM15 = map.get('m15')!;
    const xM5 = map.get('m5')!;
    expect(xM5).toBeLessThanOrEqual(946);
    expect(xM5).toBeCloseTo(946, 5);
    expect(xH1).toBeLessThan(xM15);
    expect(xM15).toBeLessThan(xM5);
    expect(xM15 - xH1).toBeGreaterThanOrEqual(10);
    expect(xM5 - xM15).toBeGreaterThanOrEqual(10);
  });

  it('extends live edges smoothly off-screen when liveCandleX > viewRight (scrolled left into history)', () => {
    const b1 = makeBox({ id: 'h1', tf: '1h', t1Ms: T, bottom: 2000, top: 2040 });
    const b2 = makeBox({ id: 'm5', tf: '5m', t1Ms: T + MIN, bottom: 2010, top: 2020 });
    const map = computeStaggeredLiveRightEdges({
      items: [
        { box: b1, reachesLiveCandle: true, extendInfinite: false },
        { box: b2, reachesLiveCandle: false, extendInfinite: true },
      ],
      liveCandleX: 2000,
      viewRight: 950,
      barSpace: 8,
    });
    expect(map.get('h1')!).toBeGreaterThan(950);
    expect(map.get('m5')!).toBeGreaterThan(map.get('h1')!);
  });

  it('placeCanvasBadgeRect avoids right-axis collision and resolves >3 overlapping badges', () => {
    const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (let i = 0; i < 6; i++) {
      const rect = placeCanvasBadgeRect({
        anchorNearRight: true,
        clampedX1: 800,
        clampedX2: 948,
        rectTop: 200,
        badgeW: 90,
        badgeH: 13,
        viewLeft: 0,
        viewRight: 950,
        viewTop: 10,
        viewBottom: 500,
        placedBadges: placed,
      });
      // Leaves right clearance >= 12px before viewRight
      expect(rect.x + rect.w).toBeLessThanOrEqual(950 - 12);
      // Must not overlap any earlier placed badge
      for (const prev of placed) {
        const yOverlap = Math.abs(prev.y - rect.y) < rect.h + 1;
        const xOverlap = !(rect.x + rect.w < prev.x - 2 || rect.x > prev.x + prev.w + 2);
        expect(yOverlap && xOverlap).toBe(false);
      }
      placed.push(rect);
    }
  });
});
