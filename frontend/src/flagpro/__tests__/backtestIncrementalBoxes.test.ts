import { describe, expect, it } from 'vitest';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildBacktestSettings } from '../backtest/runSettings';
import { CandleRangeIndex } from '../engine/candleRangeIndex';
import { BoxGeometryWorkspace, isValidFlagLeg } from '../engine/boxDetector';
import { applyForwardExtensionAndSwaps, type SwapWorkspace } from '../engine/boxExtension';
import { computeEdgeBreakEvents } from '../engine/edgeBreakEngine';
import { createPipelineWalkCache, runFlagProPipeline } from '../engine/pipeline';
import { DEFAULT_FLAGPRO_SETTINGS, type FlagBoxItem } from '../types';
import { XAUUSD_1M_2026_11_20 as gold } from './fixtures/xauusd1m20261120';

describe('N-75 incremental boxes', () => {
  it('invalidates leg decisions after locks, price corrections, a shorter window and reappend', () => {
    const workspace = new BoxGeometryWorkspace();
    const pivots = [10, 4, 12, 6, 11, 5, 15, 9].map((price,i) => ({
      price, isHigh:i%2===0, confirmed:true, timestampMs:i*60000, barIndex:i, label:'H' as const,
      lockedByHTF: [] as ('4h')[],
    }));
    const check = () => expect(workspace.classify('1m', pivots)).toStrictEqual(
      pivots.map((_,i) => isValidFlagLeg(i,pivots)));
    check();
    pivots[3].lockedByHTF.push('4h');
    check();
    pivots[3].lockedByHTF.pop();
    pivots[1].price = 8;
    check();
    const tail = pivots.splice(4);
    check();
    pivots.push(...tail);
    check();
    pivots.shift();
    pivots[5].confirmed = false;
    check();
  });

  it.each([true, false])('matches full boxes, independent pivots and breaks at every step, overlap=%s', removeOverlapping => {
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    settings.removeOverlapping = removeOverlapping;
    settings.backwardExtension = removeOverlapping;
    settings.timeframes['1m'] = { ...settings.timeframes['1m'], showBoxes: true, useAsIndepPivot: true };
    const bars = gold.map((c, i) => ({...c, timestamp: c.timestamp + (i >= 85 ? 3600000 : 0)}));
    const slicer = new AsOfMtfSlicer(bars, 'epoch', { '1m': 96 });
    const control = createPipelineWalkCache(false);
    const fast = createPipelineWalkCache(true);
    expect(fast.geometry).toBeDefined();
    expect(control.geometry).toBeUndefined();
    let events = 0;
    for (const bar of bars.slice(32)) {
      const replayTimeMs = bar.timestamp + 60000;
      const {mtfCandles} = slicer.advanceTo(replayTimeMs);
      const input = {symbol:'XAUUSD', chartTf:'1m', chartCandles:mtfCandles['1m']!, mtfCandles,
        settings, pointSize:0.01, digits:2, replayTimeMs, mode:'labels_only' as const};
      const run = (walkCache: typeof control) => {
        const {boxes, allIndepPivots} = runFlagProPipeline({...input, walkCache});
        const breaks = computeEdgeBreakEvents({...input, boxes, edgeBreakCache:walkCache.edgeBreakByBox});
        return {boxes, allIndepPivots, breaks};
      };
      const expected = run(control);
      expect(run(fast), String(replayTimeMs)).toStrictEqual(expected);
      events += expected.breaks.length;
    }
    expect(events).toBeGreaterThan(0);
  });

  it('handles quiet blocks, simultaneous strict breaks, mutable tails and bounded windows', () => {
    const candles = Array.from({length: 513}, (_, i) =>
      ({timestamp:i*60000,open:10,close:10,high:11,low:9,volume:1}));
    const index = new CandleRangeIndex(candles, true);
    for (const [high,low] of [[11,9],[13,7],[11,9]]) {
      Object.assign(candles[512], {high,low});
      index.refreshTailFrom(candles, 512);
      for (const start of [0,1,31,32,63,128,510]) {
        for (const stop of [511,512,513]) {
          expect(index.findFirstAboveHigh(start,stop,11)).toBe(stop===513 && high>11 ? 512 : -1);
          expect(index.findFirstBelowLow(start,stop,9)).toBe(stop===513 && low<9 ? 512 : -1);
        }
        expect(index.findFirstOutsideRange(start,11,9)).toStrictEqual({
          brokeUp:high>11, brokeDown:false, confirmIdx:high>11 ? 512 : -1,
        });
      }
    }
  });

  it('handles empty pivots and timestamp-only pivot changes in BoxGeometryWorkspace', () => {
    const workspace = new BoxGeometryWorkspace();
    const emptyLegs = workspace.classify('1m', []);
    expect(emptyLegs.length).toBe(0);
    expect(Object.keys(emptyLegs)).not.toContain('-1');

    const pivots = [10, 4, 12, 6].map((price, i) => ({
      price,
      isHigh: i % 2 === 0,
      confirmed: true,
      timestampMs: i * 60000,
      barIndex: i,
      label: 'H' as const,
      lockedByHTF: [] as ('4h')[],
    }));
    const entries = workspace.getLegEntries('1m');
    workspace.classify('1m', pivots);
    const sentinel = { outcome: 'invalid' } as never;
    entries[0] = sentinel;
    entries[1] = sentinel;
    entries[2] = sentinel;
    // Unchanged pivot list preserves direct leg entries.
    workspace.classify('1m', pivots);
    expect(entries[0]).toBe(sentinel);
    expect(entries[1]).toBe(sentinel);
    // Changing only timestampMs at pivot 2 must invalidate legs 1 and 2, keeping leg 0.
    pivots[2].timestampMs += 60000;
    workspace.classify('1m', pivots);
    expect(entries[0]).toBe(sentinel);
    expect(entries[1]).toBeUndefined();
    expect(entries[2]).toBeUndefined();
  });

  it('keeps suffix pruning exact across quiet, expanding and shrinking tail block mutations', () => {
    const candles = Array.from({ length: 192 }, (_, i) => ({
      timestamp: i * 60000, open: 10, close: 10, high: 11, low: 9, volume: 1,
    }));
    candles[190].high = 15;
    candles[190].low = 5;
    const index = new CandleRangeIndex(candles, true);
    expect(index.findFirstAboveHigh(0, 192, 15)).toBe(-1);
    expect(index.findFirstAboveHigh(0, 192, 14)).toBe(190);
    // Tail mutates strictly inside the last block's range [5, 15].
    candles[191].high = 12;
    candles[191].low = 8;
    index.refreshTailFrom(candles, 191);
    expect(index.findFirstAboveHigh(0, 192, 15)).toBe(-1);
    expect(index.findFirstBelowLow(0, 192, 5)).toBe(-1);
    // Tail expands beyond the block high and must immediately be visible.
    candles[191].high = 16;
    index.refreshTailFrom(candles, 191);
    expect(index.findFirstAboveHigh(0, 192, 15)).toBe(191);
    // Tail shrinks back inside [5, 15]; old break must disappear.
    candles[191].high = 11;
    index.refreshTailFrom(candles, 191);
    expect(index.findFirstAboveHigh(0, 192, 15)).toBe(-1);
    // Append a new bar breaking low; must be detected immediately.
    candles.push({ timestamp: 192 * 60000, open: 10, close: 4, high: 10, low: 4, volume: 1 });
    index.refreshTailFrom(candles, 191);
    expect(index.findFirstBelowLow(0, 193, 5)).toBe(192);
  });

  it('matches uncached forward extension and multi-gen swaps across unmitigated growth, breaks and shrinking lists', () => {
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    settings.enableSwap = true;
    const makeBox = (
      id: string, isBullish: boolean, top: number, bottom: number, t1Bar: number, confirmBar: number, rsTags: string[] = []
    ): FlagBoxItem => ({
      id, boxName: id, tf: '5m', tfTag: 'M5', swingIdx: t1Bar,
      t1Ms: t1Bar * 60000, shapeStartMs: t1Bar * 60000, t2Ms: (confirmBar + 1) * 60000,
      formationTimeMs: (confirmBar - 1) * 60000, confirmationTimeMs: confirmBar * 60000,
      topPivotTimeMs: t1Bar * 60000, bottomPivotTimeMs: (t1Bar + 1) * 60000,
      top, bottom, isMitigated: false, baseColor: '#fff', baseWidth: 1, baseStyle: 'solid',
      isBullish, isPreIP: rsTags.includes('LS'), isLSBull: isBullish, lsSourceTfTag: '',
      targetIPTimeMs: 0, targetIPIsHigh: false, isBOFlag: rsTags.includes('RS'), isRSBull: isBullish,
      isOInner: rsTags.includes('Origin'), isOInnerBull: isBullish, originSourceTfTag: '',
      isSwap: false, isSwapBull: false, swapSourceRole: '', rsTags: [...rsTags],
      conciseRoleTag: '', fullChainRoleTag: '', displayLabel: id, drawColor: '#fff',
      drawWidth: 1, drawStyle: 'solid', isMacro: false, hasTradeEntered: false, passesRoleFilter: true,
    });

    const baseBars = Array.from({ length: 40 }, (_, i) => ({
      timestamp: i * 60000, open: 100, close: 100, high: 101, low: 99, volume: 1,
    }));
    // Create unmitigated, later-broken, multi-gen swap, and simultaneous-break boxes.
    const templates = [
      makeBox('b0', true, 105, 98, 1, 3, ['Origin']),
      makeBox('b1', false, 102, 95, 4, 6, ['LS']),
      makeBox('b2', true, 104, 97, 5, 7, ['RS']),
      makeBox('b3', false, 108, 100, 10, 12, []),
      makeBox('b4', true, 109, 98, 12, 14, []),
    ];
    const swapWorkspace: SwapWorkspace = {};
    const fastMit = new Map();
    const fastRanges = new Map();
    const ctrlMit = new Map();
    const ctrlRanges = new Map();

    for (let end = 16; end <= 40; end++) {
      const slice = baseBars.slice(0, end).map((c) => ({ ...c }));
      if (end >= 22) { slice[21].low = 94; slice[21].high = 109; } // simultaneous break
      if (end >= 26) { slice[25].high = 112; }
      if (end === 32) { slice[31].low = 90; } // forming tail break on unmitigated box
      const runList = (items: FlagBoxItem[], mit: Map<number, never>, ranges: Map<string, CandleRangeIndex>, ws?: SwapWorkspace) => {
        const rangeCache = new Map();
        const cloned = items.map((b) => ({ ...b, rsTags: [...b.rsTags] }));
        // Populate persistent range index just like runFlagProPipeline does.
        const key = 'chart:1m';
        const prev = ranges.get(key);
        if (prev && prev.len === slice.length - 1 && prev.lastTs === slice[slice.length - 2].timestamp) {
          prev.refreshTailFrom(slice, Math.max(0, slice.length - 2));
          rangeCache.set(slice, prev);
        } else {
          const built = new CandleRangeIndex(slice, Boolean(ws));
          ranges.set(key, built);
          rangeCache.set(slice, built);
        }
        applyForwardExtensionAndSwaps({
          boxes: cloned, chartCandles: slice, chartTf: '1m', mtfCandles: { '5m': slice },
          settings, pipSize: 0.1, rangeCache, mitigationCache: mit, swapWorkspace: ws,
        });
        // Strip internal object ref before strict comparison (still verify id match).
        return cloned.map(({ _swapParentRef, ...rest }) => ({ ...rest, swapRefId: _swapParentRef?.id }));
      };
      // Also shrink list on end === 30 to ensure no stale slot leaks across index shifts.
      const active = end === 30 ? templates.slice(1, 4) : templates;
      const expected = runList(active, ctrlMit as Map<number, never>, ctrlRanges);
      const actual = runList(active, fastMit as Map<number, never>, fastRanges, swapWorkspace);
      expect(actual, `end=${end}`).toStrictEqual(expected);
    }
  });
});
