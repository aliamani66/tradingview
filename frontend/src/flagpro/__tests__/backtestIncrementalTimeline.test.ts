import { describe, expect, it } from 'vitest';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildBacktestSettings } from '../backtest/runSettings';
import { TimelineRecorder } from '../backtest/nodeTimeline';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';
import { createPipelineWalkCache, runFlagProPipeline } from '../engine/pipeline';
import { DEFAULT_FLAGPRO_SETTINGS, type FlagBoxItem } from '../types';
import { XAUUSD_1M_2026_11_20 as gold } from './fixtures/xauusd1m20261120';

function makeBox(overrides: Partial<FlagBoxItem> = {}): FlagBoxItem {
  const base: FlagBoxItem = {
    id: 'b1',
    boxName: 'M5_1',
    tf: '5m',
    tfTag: 'M5',
    swingIdx: 1,
    t1Ms: 60_000,
    t2Ms: 300_000,
    formationTimeMs: 120_000,
    confirmationTimeMs: 180_000,
    topPivotTimeMs: 60_000,
    bottomPivotTimeMs: 120_000,
    top: 2010,
    bottom: 2005,
    isMitigated: false,
    baseColor: '#00e676',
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
    rsTags: [],
    isOInner: false,
    isOInnerBull: false,
    originSourceTfTag: '',
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    conciseRoleTag: 'Flag-BU',
    fullChainRoleTag: 'Flag-BU',
    displayLabel: 'M5 ▲ Flag',
    drawColor: '#00e676',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...overrides,
  };
  const id = buildNodeIdentity(base, DEFAULT_FLAGPRO_SETTINGS, base.identity?.swapGeneration ?? 0);
  base.identity = overrides.identity ?? id;
  base.nodeTypeKey = overrides.nodeTypeKey ?? formatNodeName(base.identity, { showRefTf: true });
  base.displayLabel = overrides.displayLabel ?? base.nodeTypeKey;
  return base;
}

describe('N-76 incremental roles and timeline', () => {
  it('matches reference TimelineRecorder on parent change, delayed swap, disappearance, rename, flip and duplicate keys', () => {
    const ref = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS, 'ny_close', false);
    const fast = new TimelineRecorder(DEFAULT_FLAGPRO_SETTINGS, 'ny_close', true);
    const observeBoth = (t: number, boxes: FlagBoxItem[]) => {
      ref.observe(t, boxes, []);
      fast.observe(t, boxes, []);
    };

    const flag = makeBox({ id: 'b1', top: 2010, bottom: 2005 });
    const dupLater = makeBox({ id: 'b1_dup', top: 2099, bottom: 2090, isBullish: false });
    const originH1 = makeBox({ id: 'b1', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H1' });
    // Parent changes without price change (H1 -> H4, same direction).
    const originH4 = makeBox({ id: 'b1', isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4' });
    // Delayed swap reverses direction.
    const swap1 = makeBox({
      id: 'b1', isSwap: true, isSwapBull: false, swapSourceRole: 'Flag', swapParentBoxId: 'p1',
      identity: buildNodeIdentity(makeBox({ isSwap: true, isSwapBull: false, swapSourceRole: 'Flag' }), DEFAULT_FLAGPRO_SETTINGS, 1),
    });
    const swap2 = makeBox({
      id: 'b1', isSwap: true, isSwapBull: false, swapSourceRole: 'Swap', swapParentBoxId: 'p2',
      identity: buildNodeIdentity(makeBox({ isSwap: true, isSwapBull: false, swapSourceRole: 'Swap' }), DEFAULT_FLAGPRO_SETTINGS, 2),
    });
    const other = makeBox({ id: 'b2', topPivotTimeMs: 360_000, bottomPivotTimeMs: 420_000, t1Ms: 360_000 });

    observeBoth(1000, [flag, dupLater, other]); // duplicate priority: first entry wins
    observeBoth(2000, [originH1, other]);       // rename, same direction
    observeBoth(3000, [originH4, other]);       // parent change, same price
    observeBoth(4000, [other]);                 // b1 disappears
    observeBoth(5000, [swap1, other]);          // b1 reappears as delayed Swap1 (direction flip)
    observeBoth(6000, [swap2, other]);          // multi-generation Swap2
    observeBoth(7000, [swap2, dupLater]);       // order shift + duplicate while open

    expect(fast.finish()).toStrictEqual(ref.finish());
    const [tl1] = fast.finish();
    expect(tl1.intervals.map((iv) => [iv.fromMs, iv.toMs, iv.nodeTypeKey, iv.isBuy])).toEqual([
      [1000, 2000, 'M5 ▲ Flag', true],
      [2000, 3000, 'M5 ▲ Origin(H1)', true],
      [3000, 4000, 'M5 ▲ Origin(H4)', true],
      [5000, 6000, 'M5 ▼ Swap1[Flag]', false],
      [6000, null, 'M5 ▼ Swap2[Swap1]', false],
    ]);
  });

  it.each([true, false])('matches full labels_only boxes and TimelineRecorder finish at every step, overlap=%s', (removeOverlapping) => {
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    settings.removeOverlapping = removeOverlapping;
    settings.backwardExtension = removeOverlapping;
    settings.timeframes['1m'] = { ...settings.timeframes['1m'], showBoxes: true, useAsIndepPivot: true };
    const bars = gold.map((c, i) => ({ ...c, timestamp: c.timestamp + (i >= 85 ? 3600000 : 0) }));
    const slicer = new AsOfMtfSlicer(bars, 'epoch', { '1m': 96 });
    const controlCache = createPipelineWalkCache(false, false);
    const fastCache = createPipelineWalkCache(false, true);
    const controlRec = new TimelineRecorder(settings, 'epoch', false);
    const fastRec = new TimelineRecorder(settings, 'epoch', true);

    expect(fastCache.roles).toBeDefined();
    expect(controlCache.roles).toBeUndefined();

    for (const bar of bars.slice(32)) {
      const replayTimeMs = bar.timestamp + 60_000;
      const { mtfCandles } = slicer.advanceTo(replayTimeMs);
      const baseInput = {
        symbol: 'XAUUSD', chartTf: '1m', chartCandles: mtfCandles['1m']!, mtfCandles,
        settings, pointSize: 0.01, digits: 2, replayTimeMs, mode: 'labels_only' as const,
      };
      const expected = runFlagProPipeline({ ...baseInput, walkCache: controlCache });
      const actual = runFlagProPipeline({ ...baseInput, walkCache: fastCache });
      expect(actual.boxes, String(replayTimeMs)).toStrictEqual(expected.boxes);
      expect(actual.allIndepPivots, String(replayTimeMs)).toStrictEqual(expected.allIndepPivots);
      controlRec.observe(replayTimeMs, expected.boxes, expected.allIndepPivots ?? []);
      fastRec.observe(replayTimeMs, actual.boxes, actual.allIndepPivots ?? []);
    }
    expect(fastRec.finish()).toStrictEqual(controlRec.finish());
  });
});
