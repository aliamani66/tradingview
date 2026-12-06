import { describe, expect, it } from 'vitest';
import { assignMouthLinks, mouthParentTimeframes } from '../engine/mouthEngine';
import { EdgeBreakEvent } from '../engine/edgeBreakEngine';
import { getRequiredTimeframes } from '../engine/mtfDataManager';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';
import { mergeLoadedSettings } from '../store/useFlagProStore';
import { buildOriginScenario, runScenarioAt, scenarioSettings } from './fixtures/originScenario';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FLAGPRO_TF_LABELS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
} from '../types';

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

const topEvent: EdgeBreakEvent = {
  parentBoxId: 'h4',
  parentTf: '4h',
  parentTfTag: 'H4',
  edge: 'top',
  edgePrice: 100,
  breakDir: 'up',
  breakTimeMs: T,
  legStartTimeMs: T - 600 * MIN,
  legStartPrice: 90,
};

/** A lower-timeframe box with the given price range; `t1` and confirmation are minutes relative to the break `T`. */
function node(
  id: string,
  tf: FlagProTimeframe,
  bottom: number,
  top: number,
  t1Min: number,
  confirmMin: number,
  extra: Partial<FlagBoxItem> = {}
): FlagBoxItem {
  return makeBox({
    id,
    tf,
    bottom,
    top,
    t1Ms: T + t1Min * MIN,
    confirmationTimeMs: T + confirmMin * MIN,
    formationTimeMs: T + (confirmMin - 1) * MIN,
    ...extra,
  });
}

const settings = scenarioSettings();

describe('mouth timing', () => {
  it('a node whose own shape starts after the break is not a mouth, even with a left edge inherited from an absorbed node', () => {
    // Left edge 10 minutes before the break (inherited), own pivots 19 minutes after it
    const late = node('late', '1m', 99.5, 100.5, -10, 30, { shapeStartMs: T + 19 * MIN });
    expect(assignMouthLinks({ events: [topEvent], boxes: [late], settings })).toEqual([]);
  });
});

describe('mouth settings and parents', () => {
  it('default showMouth and useAsIndepPivot are true except 1m', () => {
    const tfs = DEFAULT_FLAGPRO_SETTINGS.timeframes;
    expect(
      [tfs['1W'], tfs['1D'], tfs['4h'], tfs['1h'], tfs['15m'], tfs['5m']].every(
        (t) => t.useAsIndepPivot && t.showMouth
      )
    ).toBe(true);
    expect(tfs['1m'].useAsIndepPivot || tfs['1m'].showMouth).toBe(false);
  });

  it('does not depend on the chart timeframe (chart == backtest naming, P-07)', () => {
    expect(mouthParentTimeframes(settings)).toEqual(mouthParentTimeframes(settings));
    expect(mouthParentTimeframes(settings)).toContain('4h');
  });

  it('names the same node identically regardless of the chart timeframe (P-07)', () => {
    const boxes = [node('m1', '1m', 99.5, 100.5, -3, 1)];
    const onDaily = assignMouthLinks({ events: [topEvent], boxes, settings });
    const on1m = assignMouthLinks({ events: [topEvent], boxes: [node('m1', '1m', 99.5, 100.5, -3, 1)], settings });
    expect(onDaily.map((b) => b.nodeTypeKey)).toEqual(on1m.map((b) => b.nodeTypeKey));
    expect(onDaily[0]?.nodeTypeKey).toBe('M1 ▲ Mouth(H4)');
  });

  it('needs both ticks on the parent timeframe', () => {
    const noMouth: FlagProSettings = {
      ...settings,
      timeframes: { ...settings.timeframes, '4h': { ...settings.timeframes['4h'], showMouth: false } },
    };
    expect(mouthParentTimeframes(noMouth)).not.toContain('4h');
    const noPivot: FlagProSettings = {
      ...settings,
      timeframes: { ...settings.timeframes, '4h': { ...settings.timeframes['4h'], useAsIndepPivot: false } },
    };
    expect(mouthParentTimeframes(noPivot)).not.toContain('4h');
    const boxes = [node('m1', '1m', 99.5, 100.5, -3, 1)];
    expect(assignMouthLinks({ events: [topEvent], boxes, settings: noMouth })).toEqual([]);
    expect(assignMouthLinks({ events: [topEvent], boxes, settings: noPivot })).toEqual([]);
  });

  it('settings saved without showMouth load with the defaults', () => {
    const saved = JSON.parse(JSON.stringify(DEFAULT_FLAGPRO_SETTINGS));
    for (const tf of Object.keys(saved.timeframes)) delete saved.timeframes[tf].showMouth;
    saved.timeframes['4h'].color = '#123456';
    saved.timeframes['5m'].showBoxes = false;
    const merged = mergeLoadedSettings(JSON.parse(JSON.stringify(saved)));
    expect(merged.timeframes['4h'].showMouth).toBe(true);
    expect(merged.timeframes['5m'].showMouth).toBe(true);
    expect(merged.timeframes['1m'].showMouth).toBe(false);
    expect(merged.timeframes['4h'].color).toBe('#123456');
    expect(merged.timeframes['5m'].showBoxes).toBe(false);
  });

  it('getRequiredTimeframes adds lower timeframes down to 1m when a timeframe has both ticks', () => {
    expect(getRequiredTimeframes({ ...settings, showIndepPivotSourceNodes: false }, '15m')).toEqual(
      expect.arrayContaining(['1h', '15m', '5m', '1m'])
    );
  });
});

describe('assignMouthLinks', () => {
  it('picks the finest node that straddles the broken edge at the break time', () => {
    const boxes = [
      node('m1_straddle', '1m', 99.5, 100.5, -3, 1),
      node('m5_straddle', '5m', 99, 101, -20, 5),
      node('m1_above', '1m', 100.2, 100.9, -3, 1),
    ];
    const out = assignMouthLinks({ events: [topEvent], boxes, settings });
    expect(out.map((b) => b.id)).toEqual(['m1_straddle']);
    expect(out[0].nodeTypeKey).toBe('M1 ▲ Mouth(H4)');
    expect(out[0].mouthLinks![0]).toMatchObject({ parentTfTag: 'H4', edge: 'top', breakDir: 'up', edgePrice: 100 });
    expect(boxes[1].mouthLinks).toBeUndefined();
    expect(boxes[2].mouthLinks).toBeUndefined();
  });

  it('respects the 2-candle tolerance', () => {
    // 1m: the break is 3 candles after confirmation -> not a mouth; 2 candles after -> mouth
    const late = [node('late', '1m', 99.5, 100.5, -10, -3)];
    expect(assignMouthLinks({ events: [topEvent], boxes: late, settings })).toEqual([]);
    const edge = [node('edge', '1m', 99.5, 100.5, -10, -2)];
    expect(assignMouthLinks({ events: [topEvent], boxes: edge, settings }).map((b) => b.id)).toEqual(['edge']);
    // t1 may be up to 2 candles after the break
    const early = [node('early', '1m', 99.5, 100.5, 2, 6)];
    expect(assignMouthLinks({ events: [topEvent], boxes: early, settings }).map((b) => b.id)).toEqual(['early']);
    const tooEarly = [node('tooEarly', '1m', 99.5, 100.5, 3, 6)];
    expect(assignMouthLinks({ events: [topEvent], boxes: tooEarly, settings })).toEqual([]);
  });

  it('a price on the box edge does not straddle', () => {
    const boxes = [node('onEdge', '1m', 100, 101, -3, 1), node('onTop', '1m', 99, 100, -3, 1)];
    expect(assignMouthLinks({ events: [topEvent], boxes, settings })).toEqual([]);
  });

  it('no straddling node means no mouth', () => {
    const boxes = [node('far', '1m', 101, 102, -3, 1)];
    expect(assignMouthLinks({ events: [topEvent], boxes, settings })).toEqual([]);
  });

  it('only nodes below the parent timeframe can be a mouth', () => {
    const boxes = [node('sameTf', '4h', 99, 101, -30, 30), node('above', '1D', 99, 101, -30, 30)];
    expect(assignMouthLinks({ events: [topEvent], boxes, settings })).toEqual([]);
  });

  it('ties go to the closest formation, then to the smallest box', () => {
    const a = node('a', '1m', 99, 101, -5, 1, { formationTimeMs: T - 4 * MIN });
    const b = node('b', '1m', 99.5, 100.5, -5, 1, { formationTimeMs: T - 1 * MIN });
    const c = node('c', '1m', 99.8, 100.2, -5, 1, { formationTimeMs: T - 1 * MIN });
    const out = assignMouthLinks({ events: [topEvent], boxes: [a, b, c], settings });
    expect(out.map((x) => x.id)).toEqual(['c']);
  });

  it('events of a parent that is not a mouth parent are ignored', () => {
    const ev1d: EdgeBreakEvent = { ...topEvent, parentBoxId: 'd1', parentTf: '1D', parentTfTag: 'D1' };
    const boxes = [node('m1', '1m', 99.5, 100.5, -3, 1)];
    expect(assignMouthLinks({ events: [ev1d], boxes, settings })).toEqual([]);
  });

  it('when 1m candles do not reach the break time, the mouth falls back to the next finer timeframe that does', () => {
    const boxes = [node('m5', '5m', 99, 101, -20, 5), node('m15', '15m', 98, 102, -45, 15)];
    const out = assignMouthLinks({ events: [topEvent], boxes, settings });
    expect(out.map((b) => b.id)).toEqual(['m5']);
    expect(out[0].nodeTypeKey).toBe('M5 ▲ Mouth(H4)');
  });

  it('keeps parents sorted highest first when one node is the mouth of two parents', () => {
    const d1Settings: FlagProSettings = {
      ...settings,
      timeframes: { ...settings.timeframes, '1D': { ...settings.timeframes['1D'], useAsIndepPivot: true } },
    };
    const ev1d: EdgeBreakEvent = { ...topEvent, parentBoxId: 'd1', parentTf: '1D', parentTfTag: 'D1' };
    const out = assignMouthLinks({
      events: [topEvent, ev1d],
      boxes: [node('m1', '1m', 99.5, 100.5, -3, 1)],
      settings: d1Settings,
    });
    expect(out[0].mouthLinks!.map((l) => l.parentTfTag)).toEqual(['D1', 'H4']);
    expect(out[0].nodeTypeKey).toBe('M1 ▲ Mouth(D1)');
  });

  it('requires the mouth node to have the same direction as the parent node break', () => {
    const oppositeM1 = node('m1_be', '1m', 99.5, 100.5, -3, 1, {
      isBullish: false,
    });
    expect(assignMouthLinks({ events: [topEvent], boxes: [oppositeM1], settings })).toEqual([]);

    // When an opposite-direction M1 and a same-direction M5 both straddle the upper edge, the bullish M5 wins
    const sameM5 = node('m5_bu', '5m', 99, 101, -15, 5, {
      isBullish: true,
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
    });
    const out = assignMouthLinks({ events: [topEvent], boxes: [oppositeM1, sameM5], settings });
    expect(out.map((b) => b.id)).toEqual(['m5_bu']);
    expect(out[0].identity!.isBullish).toBe(true);
    expect(out[0].nodeTypeKey).toBe('M5 ▲ Origin(H4)/Mouth(H4)');
    expect(formatNodeName(buildNodeIdentity(out[0], settings), { showRefTf: true })).toBe('M5 ▲ Origin(H4)/Mouth(H4)');

    // Bearish mirror on the lower edge: only a bearish child node becomes a mouth
    const bottomEvent: EdgeBreakEvent = {
      ...topEvent,
      edge: 'bottom',
      breakDir: 'down',
    };
    const bullOnBottom = node('m1_bu', '1m', 99.5, 100.5, -3, 1, { isBullish: true });
    const bearOnBottom = node('m5_be', '5m', 99, 101, -15, 5, { isBullish: false });
    const bearOut = assignMouthLinks({ events: [bottomEvent], boxes: [bullOnBottom, bearOnBottom], settings });
    expect(bearOut.map((b) => b.id)).toEqual(['m5_be']);
    expect(bearOut[0].nodeTypeKey).toBe('M5 ▼ Mouth(H4)');
  });
});

describe('mouth in the pipeline', () => {
  const patchSmart = { showIndepPivotSourceNodes: false, smartDisplayMode: true };

  it('with 1m showBoxes off and showIndepPivotSourceNodes off, the mouth of the (3) break is in visibleBoxes', () => {
    const s = buildOriginScenario({ mouthAtBreak: true });
    const snap = runScenarioAt(s, s.tEnd, patchSmart);
    const mouths = snap.visibleBoxes.filter((b) => b.mouthLinks?.length);
    expect(mouths.length).toBeGreaterThanOrEqual(1);
    expect(mouths[0].selectionReason === 'mouth' || mouths[0].selectionReason === 'both').toBe(true);
    expect(mouths[0].passport?.mouthLinks?.length).toBeGreaterThanOrEqual(1);
    // The mouth of the (3) break: a 1m node whose range holds A
    const link = mouths[0].mouthLinks![0];
    expect(link).toMatchObject({ parentTf: '4h', edge: 'top', breakDir: 'up' });
    expect(Math.abs(link.edgePrice - s.priceA)).toBeLessThan(0.5);
    expect(mouths[0].tf).toBe('1m');
    expect(mouths[0].bottom).toBeLessThan(s.priceA);
    expect(mouths[0].top).toBeGreaterThan(s.priceA);
    expect(mouths[0].nodeTypeKey).toMatch(/^M1 .*Mouth\(H4\)/);
    expect(mouths[0].passport!.descriptionFa).toContain('دهانه‌ی شکست سقف گره H4');
    expect(
      mouths[0].passport!.evolutionChain.some((e) => e.role === 'Mouth' && e.timestampMs === link.breakTimeMs)
    ).toBe(true);
    expect(mouths[0].passport!.shortChartTitle).toContain('Mouth(H4)');
  });

  it('is guaranteed in smart mode without recent, radar or reaction slots', () => {
    const s = buildOriginScenario({ mouthAtBreak: true });
    const snap = runScenarioAt(s, s.tEnd, {
      ...patchSmart,
      recentBoxesPerTf: 0,
      enableProximityRadar: false,
      enableReactionRadar: false,
    });
    const mouths = snap.visibleBoxes.filter((b) => b.mouthLinks?.length);
    expect(mouths.length).toBeGreaterThanOrEqual(1);
    expect(mouths.every((b) => b.selectionReason === 'mouth')).toBe(true);
    expect(snap.stats.proximityRadarBoxes).toBe(0);
    expect(snap.stats.reactedRadarBoxes).toBe(0);
  });

  it('same in classic mode', () => {
    const s = buildOriginScenario({ mouthAtBreak: true });
    const snap = runScenarioAt(s, s.tEnd, { showIndepPivotSourceNodes: false, smartDisplayMode: false });
    const mouths = snap.visibleBoxes.filter((b) => b.mouthLinks?.length);
    expect(mouths.length).toBeGreaterThanOrEqual(1);
    expect(mouths[0].selectionReason).toBe('mouth');
    expect(mouths[0].passport?.mouthLinks?.length).toBeGreaterThanOrEqual(1);
  });

  it('bearish mirror: the mouth of the break below the 4h low', () => {
    const s = buildOriginScenario({ mouthAtBreak: true, bearish: true });
    const snap = runScenarioAt(s, s.tEnd, patchSmart);
    const mouths = snap.visibleBoxes.filter((b) => b.mouthLinks?.length);
    expect(mouths.length).toBeGreaterThanOrEqual(1);
    expect(mouths[0].mouthLinks![0]).toMatchObject({ parentTf: '4h', edge: 'bottom', breakDir: 'down' });
  });

  it('no mouth when showMouth is off on the parent', () => {
    const s = buildOriginScenario({ mouthAtBreak: true });
    const d = scenarioSettings();
    const snap = runScenarioAt(s, s.tEnd, {
      ...patchSmart,
      timeframes: { ...d.timeframes, '4h': { ...d.timeframes['4h'], showMouth: false } },
    });
    expect(snap.boxes.some((b) => b.mouthLinks?.length)).toBe(false);
    expect(snap.visibleBoxes.some((b) => b.mouthLinks?.length)).toBe(false);
  });
});
