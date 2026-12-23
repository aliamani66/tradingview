import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem } from '../types';
import { detectEngulfEventsAndTagBoxes, formatEngulfCanvasLabel } from '../engine/engulfEngine';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';

function makeBox(partial: Partial<FlagBoxItem>): FlagBoxItem {
  return {
    id: partial.id ?? 'b1',
    boxName: partial.boxName ?? 'b1',
    tf: partial.tf ?? '1h',
    tfTag: partial.tfTag ?? 'H1',
    swingIdx: 0,
    t1Ms: partial.t1Ms ?? 1_000_000,
    shapeStartMs: partial.shapeStartMs ?? partial.t1Ms ?? 1_000_000,
    t2Ms: partial.t2Ms ?? 4_600_000,
    formationTimeMs: partial.formationTimeMs ?? 4_600_000,
    confirmationTimeMs: partial.confirmationTimeMs ?? 8_200_000,
    topPivotTimeMs: partial.topPivotTimeMs ?? 4_600_000,
    bottomPivotTimeMs: partial.bottomPivotTimeMs ?? 1_000_000,
    top: partial.top ?? 2020,
    bottom: partial.bottom ?? 2010,
    isMitigated: partial.isMitigated ?? false,
    mitigationTimeMs: partial.mitigationTimeMs ?? 0,
    baseColor: '#22c55e',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: partial.isBullish ?? true,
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
    isSwap: partial.isSwap ?? false,
    isSwapBull: partial.isSwapBull ?? false,
    swapSourceRole: partial.swapSourceRole ?? '',
    swapParentBoxId: partial.swapParentBoxId,
    swapBreakTimeMs: partial.swapBreakTimeMs ?? 0,
    rsTags: [],
    conciseRoleTag: '',
    fullChainRoleTag: '',
    displayLabel: '',
    nodeTypeKey: '',
    drawColor: '#22c55e',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...partial,
  };
}

function makeEngulfReturnCandles(params: {
  mitigationTs: number;
  wickPrice: number;
  returnHigh: number;
}): Candle[] {
  const { mitigationTs, wickPrice, returnHigh } = params;
  return [
    { timestamp: mitigationTs - 60_000, open: 2014, high: 2016, low: 2011, close: 2012, volume: 20 },
    { timestamp: mitigationTs, open: 2012, high: 2013, low: wickPrice, close: 2011, volume: 40 },
    { timestamp: mitigationTs + 60_000, open: 2011, high: returnHigh, low: 2010.5, close: returnHigh - 1, volume: 50 },
  ];
}

describe('P2-12: ENG and Pure ENG detection with 2 owner exceptions and Swap boundary', () => {
  it('marks Pure ENG when wick sweeps below H1 ▲ in empty space and returns up, and tags new box', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableEngulf: true };
    const h1Box = makeBox({
      id: 'h1_bull',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      top: 2020,
      bottom: 2010,
      isMitigated: true,
      mitigationTimeMs: 10_000_000,
    });
    const newM5Box = makeBox({
      id: 'm5_from_eng',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 2012,
      bottom: 2005,
      t1Ms: 10_000_000,
      bottomPivotTimeMs: 10_000_000,
      topPivotTimeMs: 10_060_000,
      formationTimeMs: 10_060_000,
      confirmationTimeMs: 10_120_000,
    });
    const candles = makeEngulfReturnCandles({
      mitigationTs: 10_000_000,
      wickPrice: 2005,
      returnHigh: 2022,
    });

    const events = detectEngulfEventsAndTagBoxes({
      boxes: [h1Box, newM5Box],
      mtfCandles: { '1m': candles },
      chartCandles: candles,
      settings,
      pipSize: 0.1,
      latestTimeMs: 10_300_000,
    });

    expect(events).toHaveLength(1);
    expect(events[0].isPureEngulf).toBe(true);
    expect(h1Box.engulfedByEvent?.id).toBe(events[0].id);
    expect(newM5Box.createdFromEngulf?.id).toBe(events[0].id);
    expect(formatNodeName(buildNodeIdentity(newM5Box, settings))).toContain('PureENG(H1)');
  });

  it('sets isPureEngulf=false (ENG, not Pure ENG) when H1 ▲ wick lands inside a pre-existing M5 ▲ or M1 ▲ box', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableEngulf: true };
    const h1Box = makeBox({
      id: 'h1_bull',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      top: 2020,
      bottom: 2010,
      isMitigated: true,
      mitigationTimeMs: 10_000_000,
    });
    const preExistingM5 = makeBox({
      id: 'm5_below',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 2007,
      bottom: 2003,
      t1Ms: 5_000_000,
      confirmationTimeMs: 5_600_000,
      isMitigated: false,
    });
    const candles = makeEngulfReturnCandles({
      mitigationTs: 10_000_000,
      wickPrice: 2005,
      returnHigh: 2022,
    });

    const eventsM5 = detectEngulfEventsAndTagBoxes({
      boxes: [h1Box, preExistingM5],
      mtfCandles: { '1m': candles },
      chartCandles: candles,
      settings,
      pipSize: 0.1,
      latestTimeMs: 10_300_000,
    });

    expect(eventsM5).toHaveLength(1);
    expect(eventsM5[0].isPureEngulf).toBe(false);
    expect(eventsM5[0].landedInBoxId).toBe('m5_below');

    const preExistingM1 = makeBox({
      id: 'm1_below',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      top: 2006,
      bottom: 2004,
      t1Ms: 7_000_000,
      confirmationTimeMs: 7_120_000,
      isMitigated: false,
    });
    const eventsM1 = detectEngulfEventsAndTagBoxes({
      boxes: [h1Box, preExistingM1],
      mtfCandles: { '1m': candles },
      chartCandles: candles,
      settings,
      pipSize: 0.1,
      latestTimeMs: 10_300_000,
    });

    expect(eventsM1).toHaveLength(1);
    expect(eventsM1[0].isPureEngulf).toBe(false);
    expect(eventsM1[0].landedInBoxId).toBe('m1_below');
  });

  it('marks Pure ENG for an M5 ▲ box that was already enclosed inside parent H1 ▲ (Exception 2)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableEngulf: true };
    const parentH1 = makeBox({
      id: 'h1_parent',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      top: 2025,
      bottom: 2000,
      t1Ms: 1_000_000,
      isMitigated: false,
    });
    const innerM5 = makeBox({
      id: 'm5_inner',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 2018,
      bottom: 2010,
      t1Ms: 5_000_000,
      isMitigated: true,
      mitigationTimeMs: 10_000_000,
    });
    const candles = makeEngulfReturnCandles({
      mitigationTs: 10_000_000,
      wickPrice: 2005, // inside parentH1 [2000..2025], below innerM5 [2010..2018]
      returnHigh: 2020,
    });

    const events = detectEngulfEventsAndTagBoxes({
      boxes: [parentH1, innerM5],
      mtfCandles: { '1m': candles },
      chartCandles: candles,
      settings,
      pipSize: 0.1,
      latestTimeMs: 10_300_000,
    });

    expect(events).toHaveLength(1);
    expect(events[0].engulfedBoxId).toBe('m5_inner');
    expect(events[0].isPureEngulf).toBe(true);
  });

  it('does NOT register ENG when breaking H1 ▲ created an opposite Swap box', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableEngulf: true };
    const h1Box = makeBox({
      id: 'h1_bull',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      top: 2020,
      bottom: 2010,
      isMitigated: true,
      mitigationTimeMs: 10_000_000,
    });
    const bearSwap = makeBox({
      id: 'h1_bear_swap',
      tf: '1h',
      tfTag: 'H1',
      isBullish: false,
      isSwap: true,
      isSwapBull: false,
      swapParentBoxId: 'h1_bull',
      top: 2012,
      bottom: 2008,
      t1Ms: 9_800_000,
    });
    const candles = makeEngulfReturnCandles({
      mitigationTs: 10_000_000,
      wickPrice: 2005,
      returnHigh: 2022,
    });

    const events = detectEngulfEventsAndTagBoxes({
      boxes: [h1Box, bearSwap],
      mtfCandles: { '1m': candles },
      chartCandles: candles,
      settings,
      pipSize: 0.1,
      latestTimeMs: 10_300_000,
    });

    expect(events).toHaveLength(0);
    expect(h1Box.engulfedByEvent).toBeUndefined();
  });

  it('ignores 1m boxes for ENG and Pure ENG — only considers timeframes strictly above 1m (M5+)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableEngulf: true };
    const m1Box = makeBox({
      id: 'm1_bull_ignored',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      top: 2020,
      bottom: 2010,
      isMitigated: true,
      mitigationTimeMs: 10_000_000,
    });
    const m5Box = makeBox({
      id: 'm5_bull_kept',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 2020,
      bottom: 2010,
      isMitigated: true,
      mitigationTimeMs: 10_000_000,
    });
    const candles = makeEngulfReturnCandles({
      mitigationTs: 10_000_000,
      wickPrice: 2005,
      returnHigh: 2022,
    });

    const events = detectEngulfEventsAndTagBoxes({
      boxes: [m1Box, m5Box],
      mtfCandles: { '1m': candles },
      chartCandles: candles,
      settings,
      pipSize: 0.1,
      latestTimeMs: 10_300_000,
    });

    expect(events).toHaveLength(1);
    expect(events[0].engulfedBoxId).toBe('m5_bull_kept');
    expect(events[0].engulfedTf).toBe('5m');
    expect(m1Box.engulfedByEvent).toBeUndefined();
  });

  it('does NOT register ENG for secondary broken parents listed in swapParentBoxIds', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableEngulf: true };
    const m15Box = makeBox({
      id: 'm15_primary',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      top: 2020,
      bottom: 2010,
      isMitigated: true,
      mitigationTimeMs: 10_000_000,
    });
    const m5Box = makeBox({
      id: 'm5_secondary',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 2016,
      bottom: 2010,
      isMitigated: true,
      mitigationTimeMs: 10_000_000,
    });
    const sharedBearSwap = makeBox({
      id: 'm1_shared_swap',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      isSwap: true,
      isSwapBull: false,
      swapParentBoxId: 'm15_primary',
      swapParentBoxIds: ['m15_primary', 'm5_secondary'],
      top: 2012,
      bottom: 2008,
      t1Ms: 9_800_000,
    });
    const candles = makeEngulfReturnCandles({
      mitigationTs: 10_000_000,
      wickPrice: 2005,
      returnHigh: 2022,
    });

    const events = detectEngulfEventsAndTagBoxes({
      boxes: [m15Box, m5Box, sharedBearSwap],
      mtfCandles: { '1m': candles },
      chartCandles: candles,
      settings,
      pipSize: 0.1,
      latestTimeMs: 10_300_000,
    });

    expect(events).toHaveLength(0);
    expect(m15Box.engulfedByEvent).toBeUndefined();
    expect(m5Box.engulfedByEvent).toBeUndefined();
  });
});

describe('P2-13: formatEngulfCanvasLabel', () => {
  it('formats standard ENG and Pure ENG labels cleanly', () => {
    expect(
      formatEngulfCanvasLabel({
        id: 'e1',
        engulfedBoxId: 'b1',
        engulfedTf: '1h',
        engulfedTfTag: 'H1',
        isBullish: true,
        wickTimeMs: 1000,
        wickPrice: 2005,
        returnTimeMs: 2000,
        isPureEngulf: false,
      })
    ).toBe('ENG(H1)');

    expect(
      formatEngulfCanvasLabel({
        id: 'e2',
        engulfedBoxId: 'b2',
        engulfedTf: '1h',
        engulfedTfTag: 'H1',
        isBullish: true,
        wickTimeMs: 1000,
        wickPrice: 2005,
        returnTimeMs: 2000,
        isPureEngulf: true,
      })
    ).toBe('Pure ENG(H1)');
  });
});
