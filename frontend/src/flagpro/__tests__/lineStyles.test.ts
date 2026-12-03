import { describe, expect, it } from 'vitest';
import { finalizeBoxLabelsAndStyles } from '../engine/flagNamingEngine';
import { getLineDashPattern } from '../overlay/flagProCanvasLayer';
import { mergeLoadedSettings } from '../store/useFlagProStore';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FLAGPRO_TF_LABELS,
  FLAG_LINE_STYLES_ORDER,
  FlagBoxItem,
  FlagLineStyle,
  FlagProTimeframe,
} from '../types';

function makeBox(
  p: Partial<FlagBoxItem> & { id: string; tf: FlagProTimeframe }
): FlagBoxItem {
  return {
    boxName: p.id,
    tfTag: FLAGPRO_TF_LABELS[p.tf],
    swingIdx: 0,
    t1Ms: 1_700_006_400_000,
    t2Ms: 1_700_006_700_000,
    formationTimeMs: 1_700_006_400_000,
    confirmationTimeMs: 1_700_006_700_000,
    topPivotTimeMs: 1_700_006_400_000,
    bottomPivotTimeMs: 1_700_006_500_000,
    top: 2010,
    bottom: 2000,
    isMitigated: false,
    baseColor: '#00e5ff',
    baseWidth: 1.5,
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
    drawColor: '#00e5ff',
    drawWidth: 1.5,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...p,
  };
}

describe('FlagLineStyle & dash patterns', () => {
  it('getLineDashPattern returns 6 distinct dash arrays', () => {
    expect(FLAG_LINE_STYLES_ORDER).toEqual([
      'solid',
      'long_dash',
      'dashed',
      'dash_dot',
      'dash_dot_dot',
      'dotted',
    ]);

    expect(getLineDashPattern('solid')).toEqual([]);
    expect(getLineDashPattern('long_dash')).toEqual([11, 5]);
    expect(getLineDashPattern('dashed')).toEqual([6, 4]);
    expect(getLineDashPattern('dash_dot')).toEqual([9, 3, 2, 3]);
    expect(getLineDashPattern('dash_dot_dot')).toEqual([9, 3, 2, 3, 2, 3]);
    expect(getLineDashPattern('dotted')).toEqual([2, 3]);

    const serialized = FLAG_LINE_STYLES_ORDER.map((s) =>
      JSON.stringify(getLineDashPattern(s))
    );
    expect(new Set(serialized).size).toBe(6);
  });

  it('diversifies default timeframe line styles', () => {
    const tf = DEFAULT_FLAGPRO_SETTINGS.timeframes;
    expect(tf['1W'].lineStyle).toBe('solid');
    expect(tf['1D'].lineStyle).toBe('long_dash');
    expect(tf['4h'].lineStyle).toBe('dash_dot');
    expect(tf['1h'].lineStyle).toBe('long_dash');
    expect(tf['15m'].lineStyle).toBe('dashed');
    expect(tf['5m'].lineStyle).toBe('dash_dot');
    expect(tf['1m'].lineStyle).toBe('dotted');
  });

  it('assigns distinct drawStyle per structural role in finalizeBoxLabelsAndStyles', () => {
    const originBox = makeBox({
      id: 'origin',
      tf: '5m',
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H1',
      rsTags: ['Origin'],
      baseStyle: 'solid',
    });
    const lsBox = makeBox({
      id: 'ls',
      tf: '5m',
      isPreIP: true,
      isLSBull: true,
      rsTags: ['LS'],
      baseStyle: 'solid',
    });
    const dpBox = makeBox({
      id: 'dp',
      tf: '5m',
      dpLinks: [
        {
          parentBoxId: 'h1-1',
          parentTf: '1h',
          parentTfTag: 'H1',
          edge: 'bottom',
          edgePrice: 2000,
          breakDir: 'down',
          breakTimeMs: 1_700_006_600_000,
        },
      ],
      baseStyle: 'solid',
    });
    const lsRsBox = makeBox({
      id: 'ls-rs',
      tf: '5m',
      isPreIP: true,
      isLSBull: true,
      isBOFlag: true,
      isRSBull: true,
      rsTags: ['LS', 'RS'],
      baseStyle: 'solid',
    });
    const originRsBox = makeBox({
      id: 'origin-rs',
      tf: '5m',
      isOInner: true,
      isOInnerBull: true,
      isBOFlag: true,
      isRSBull: true,
      rsTags: ['Origin', 'RS'],
      baseStyle: 'solid',
    });
    const rsBox = makeBox({
      id: 'rs',
      tf: '5m',
      isBOFlag: true,
      isRSBull: true,
      rsTags: ['RS'],
      baseStyle: 'solid',
    });
    const swapBox = makeBox({
      id: 'swap',
      tf: '5m',
      isSwap: true,
      isSwapBull: true,
      rsTags: ['S-Flag'],
      baseStyle: 'solid',
    });
    const plainFlagBox = makeBox({
      id: 'plain',
      tf: '5m',
      baseStyle: 'dash_dot' as FlagLineStyle,
    });

    finalizeBoxLabelsAndStyles(
      [originBox, lsBox, dpBox, lsRsBox, originRsBox, rsBox, swapBox, plainFlagBox],
      DEFAULT_FLAGPRO_SETTINGS
    );

    expect(originBox.drawStyle).toBe('long_dash');
    expect(lsBox.drawStyle).toBe('dashed');
    expect(dpBox.drawStyle).toBe('dash_dot');
    expect(lsRsBox.drawStyle).toBe('dash_dot_dot');
    expect(originRsBox.drawStyle).toBe('dash_dot_dot');
    expect(rsBox.drawStyle).toBe('dotted');
    expect(swapBox.drawStyle).toBe('dash_dot_dot');
    expect(plainFlagBox.drawStyle).toBe('dash_dot');
  });

  it('sanitizes malformed stored lineStyle in mergeLoadedSettings while preserving valid values', () => {
    const merged = mergeLoadedSettings({
      timeframes: {
        '15m': { lineStyle: 'unknown_style' },
        '5m': { lineStyle: 'dash_dot' },
        '1h': { lineStyle: 'long_dash' },
      },
    });

    expect(merged.timeframes['15m'].lineStyle).toBe(
      DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'].lineStyle
    );
    expect(merged.timeframes['5m'].lineStyle).toBe('dash_dot');
    expect(merged.timeframes['1h'].lineStyle).toBe('long_dash');
  });
});
