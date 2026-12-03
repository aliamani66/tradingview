import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';
import {
  detectBoxStructuralReactions,
  resolveIndepPivotSourceNodes,
} from '../engine/reactionEngine';
import { FlagProChartHud } from '../overlay/useFlagProChartMount';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FLAGPRO_TF_LABELS,
  FlagBoxItem,
  FlagProTimeframe,
  IndependentPivotItem,
  ZigZagPivot,
} from '../types';

const T = 1_700_006_400_000;
const MIN = 60_000;

function makeBox(
  p: Partial<FlagBoxItem> & { id: string; tf: FlagProTimeframe }
): FlagBoxItem {
  return {
    boxName: p.id,
    tfTag: FLAGPRO_TF_LABELS[p.tf],
    swingIdx: 0,
    t1Ms: T,
    t2Ms: T + 10 * MIN,
    formationTimeMs: T,
    confirmationTimeMs: T + 10 * MIN,
    topPivotTimeMs: T + 5 * MIN,
    bottomPivotTimeMs: T + 10 * MIN,
    top: 2020,
    bottom: 2010,
    isMitigated: false,
    baseColor: '#00e5ff',
    baseWidth: 1.2,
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
    conciseRoleTag: 'Flag-BU',
    fullChainRoleTag: 'Flag-BU',
    displayLabel: `${FLAGPRO_TF_LABELS[p.tf]} ▲ Flag`,
    drawColor: '#00e5ff',
    drawWidth: 1.2,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...p,
  };
}

function makeCandles(count: number, stepMin = 5, basePrice = 2025): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      timestamp: T + i * stepMin * MIN,
      open: basePrice,
      high: basePrice + 2,
      low: basePrice - 2,
      close: basePrice + 0.5,
      volume: 100,
    });
  }
  return out;
}

describe('Box Passport Reaction Telemetry & Deduplication', () => {
  it('sets reactionCount = 0 and reactions = [] for a freshly confirmed box with no bounces', () => {
    const box = makeBox({ id: 'fresh-1', tf: '5m' });
    buildBoxPassportsAndChains({
      activeBoxes: [box],
      allComputedBoxes: [box],
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });

    expect(box.passport).toBeDefined();
    expect(box.passport?.reactionCount).toBe(0);
    expect(box.passport?.reactions).toEqual([]);
  });

  it('deduplicates coincident IP and chart ZigZag reaction into reactionCount = 1', () => {
    const bearBox = makeBox({
      id: 'bear-ip',
      tf: '5m',
      isBullish: false,
      top: 2030,
      bottom: 2020,
      topPivotTimeMs: T + 10 * MIN,
      bottomPivotTimeMs: T + 5 * MIN,
      confirmationTimeMs: T + 10 * MIN,
    });

    const candles = makeCandles(16, 5, 2015);
    const t1 = T + 25 * MIN; // idx 5
    candles[5] = {
      timestamp: t1,
      open: 2022,
      high: 2026,
      low: 2018,
      close: 2019,
      volume: 150,
    };
    candles[6] = {
      timestamp: T + 30 * MIN,
      open: 2019,
      high: 2020,
      low: 2000,
      close: 2002,
      volume: 200,
    };

    const ip: IndependentPivotItem = {
      id: 'ip-h1-1',
      timestampMs: t1,
      price: 2026,
      isHigh: true,
      hasIP: true,
      fromBoxEdgeLock: true,
      tfTags: ['H1'],
      sourceTfs: ['1h'],
      color: '#ff6d00',
    };

    const zz: ZigZagPivot[] = [
      {
        barIndex: 2,
        timestampMs: T + 10 * MIN,
        price: 2010,
        isHigh: false,
        label: 'LL',
        confirmed: true,
      },
      {
        barIndex: 5,
        timestampMs: t1,
        price: 2026,
        isHigh: true,
        label: 'HH',
        confirmed: true,
      },
      {
        barIndex: 6,
        timestampMs: T + 30 * MIN,
        price: 2000,
        isHigh: false,
        label: 'LL',
        confirmed: true,
      },
    ];

    resolveIndepPivotSourceNodes({
      activeBoxes: [bearBox],
      backgroundBoxes: [],
      allIndepPivots: [ip],
      chartCandles: candles,
      chartTf: '5m',
      mtfCandles: {},
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    detectBoxStructuralReactions({
      activeBoxes: [bearBox],
      backgroundMicroBoxes: [],
      chartZigZag: zz,
      chartCandles: candles,
      chartTf: '5m',
      mtfCandles: {},
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    buildBoxPassportsAndChains({
      activeBoxes: [bearBox],
      allComputedBoxes: [bearBox],
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });

    expect(bearBox.reactionCount).toBe(1);
    expect(bearBox.passport?.reactionCount).toBe(1);
    expect(bearBox.passport?.reactions).toHaveLength(1);
    expect(bearBox.passport?.reactions[0].isIp).toBe(true);
    expect(bearBox.passport?.reactions[0].pivotLabel).toContain('IP-H(H1)');
  });

  it('tracks multiple distinct bounces (2+) in chronological order with evolutionChain steps', () => {
    const bullBox = makeBox({
      id: 'bull-multi',
      tf: '5m',
      isBullish: true,
      top: 2020,
      bottom: 2010,
      topPivotTimeMs: T + 5 * MIN,
      bottomPivotTimeMs: T + 10 * MIN,
      confirmationTimeMs: T + 10 * MIN,
      isMitigated: false,
    });

    const candles = makeCandles(20, 5, 2025);
    const t1 = T + 25 * MIN; // idx 5
    const t2 = T + 55 * MIN; // idx 11
    candles[5] = { timestamp: t1, open: 2018, high: 2022, low: 2014, close: 2021, volume: 120 };
    candles[7] = { timestamp: T + 35 * MIN, open: 2028, high: 2040, low: 2027, close: 2038, volume: 120 };
    candles[11] = { timestamp: t2, open: 2016, high: 2020, low: 2012, close: 2019, volume: 120 };
    candles[13] = { timestamp: T + 65 * MIN, open: 2030, high: 2045, low: 2029, close: 2043, volume: 120 };

    const zz: ZigZagPivot[] = [
      { barIndex: 2, timestampMs: T + 10 * MIN, price: 2030, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 5, timestampMs: t1, price: 2014, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 7, timestampMs: T + 35 * MIN, price: 2040, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 11, timestampMs: t2, price: 2012, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 13, timestampMs: T + 65 * MIN, price: 2045, isHigh: true, label: 'HH', confirmed: true },
    ];

    resolveIndepPivotSourceNodes({
      activeBoxes: [bullBox],
      backgroundBoxes: [],
      allIndepPivots: [],
      chartCandles: candles,
      chartTf: '5m',
      mtfCandles: {},
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    detectBoxStructuralReactions({
      activeBoxes: [bullBox],
      backgroundMicroBoxes: [],
      chartZigZag: zz,
      chartCandles: candles,
      chartTf: '5m',
      mtfCandles: {},
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    buildBoxPassportsAndChains({
      activeBoxes: [bullBox],
      allComputedBoxes: [bullBox],
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });

    expect(bullBox.isMitigated).toBe(false);
    expect(bullBox.reactionCount).toBe(2);
    expect(bullBox.passport?.reactionCount).toBe(2);
    expect(bullBox.passport?.reactions).toHaveLength(2);
    expect(bullBox.passport?.reactions[0]).toMatchObject({
      timestampMs: t1,
      price: 2014,
      pivotLabel: 'HL',
      isIp: false,
    });
    expect(bullBox.passport?.reactions[1]).toMatchObject({
      timestampMs: t2,
      price: 2012,
      pivotLabel: 'HL',
      isIp: false,
    });
    expect(bullBox.passport?.reactions[0].movePips).toBeGreaterThan(0);
    expect(bullBox.passport?.reactions[1].movePips).toBeGreaterThan(0);

    const evoTimestamps = bullBox.passport?.evolutionChain.map((s) => s.timestampMs) ?? [];
    expect(evoTimestamps).toContain(t1);
    expect(evoTimestamps).toContain(t2);
  });

  it('resets stale reaction telemetry cleanly across recomputations', () => {
    const staleBox = makeBox({
      id: 'stale-1',
      tf: '5m',
      hasReaction: true,
      reactionCount: 9,
      lastReactionTimeMs: T + 5 * MIN,
      lastReactionPrice: 2015,
      lastReactionPivotLabel: 'STALE',
      lastReactionMovePips: 99,
      isFlipReaction: true,
      reactedByIps: [
        {
          ipId: 'old-ip',
          tfTags: ['H1'],
          sourceTfs: ['1h'],
          isHigh: false,
          price: 2015,
          timestampMs: T + 5 * MIN,
          matchType: 'direct',
          moveAfterPips: 99,
        },
      ],
      reactions: [
        {
          timestampMs: T + 5 * MIN,
          price: 2015,
          pivotLabel: 'STALE',
          movePips: 99,
          isIp: false,
        },
      ],
    });

    const candles = makeCandles(10, 5, 2025);

    resolveIndepPivotSourceNodes({
      activeBoxes: [staleBox],
      backgroundBoxes: [],
      allIndepPivots: [],
      chartCandles: candles,
      chartTf: '5m',
      mtfCandles: {},
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    detectBoxStructuralReactions({
      activeBoxes: [staleBox],
      backgroundMicroBoxes: [],
      chartZigZag: [],
      chartCandles: candles,
      chartTf: '5m',
      mtfCandles: {},
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    expect(staleBox.hasReaction).toBe(false);
    expect(staleBox.reactionCount).toBe(0);
    expect(staleBox.reactions).toBeUndefined();
    expect(staleBox.reactedByIps).toBeUndefined();
    expect(staleBox.lastReactionTimeMs).toBeUndefined();
    expect(staleBox.isFlipReaction).toBeUndefined();
  });

  it('renders both 0-reaction (untouched) and 1-reaction badges in Hover Tooltip and Focus HUD', () => {
    const zeroBox = makeBox({ id: 'hud-zero', tf: '5m' });
    const oneBox = makeBox({
      id: 'hud-one',
      tf: '5m',
      hasReaction: true,
      reactionCount: 1,
      lastReactionTimeMs: T + 25 * MIN,
      lastReactionPrice: 2014,
      lastReactionPivotLabel: 'HL',
      lastReactionMovePips: 260,
      reactions: [
        {
          timestampMs: T + 25 * MIN,
          price: 2014,
          pivotLabel: 'HL',
          movePips: 260,
          isIp: false,
        },
      ],
    });

    buildBoxPassportsAndChains({
      activeBoxes: [zeroBox, oneBox],
      allComputedBoxes: [zeroBox, oneBox],
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });

    const clearFocus = (() => {}) as (() => void) & { __paneId?: string };
    clearFocus.__paneId = 'pane-1';

    const zeroHtml = renderToStaticMarkup(
      React.createElement(FlagProChartHud, {
        hoveredBox: { box: zeroBox, trade: null, x: 100, y: 100 },
        focusedBoxId: zeroBox.id,
        focusedBox: zeroBox,
        onClearFocus: clearFocus,
        digits: 2,
        paneId: 'pane-1',
      })
    );
    expect(zeroHtml).toContain('بدون واکنش (۰ بار — دست‌نخورده)');
    expect(zeroHtml).toContain('بدون واکنش (۰ بار)');
    expect(zeroHtml).toContain('تازه (Fresh)');
    expect(zeroHtml).not.toContain('تست‌شده (Tested)');

    const oneHtml = renderToStaticMarkup(
      React.createElement(FlagProChartHud, {
        hoveredBox: { box: oneBox, trade: null, x: 100, y: 100 },
        focusedBoxId: oneBox.id,
        focusedBox: oneBox,
        onClearFocus: clearFocus,
        digits: 2,
        paneId: 'pane-1',
      })
    );
    expect(oneHtml).toContain('1 بار واکنش');
    expect(oneHtml).toContain('⚡ 1 بار واکنش');
    expect(oneHtml).toContain('HL');
    expect(oneHtml).toContain('تست‌شده (Tested)');
    expect(oneHtml).not.toContain('تازه (Fresh)');

    const mitBox = makeBox({
      id: 'hud-mit',
      tf: '5m',
      isMitigated: true,
      mitigationTimeMs: T + 30 * MIN,
      hasReaction: true,
      reactionCount: 1,
      reactions: [
        {
          timestampMs: T + 25 * MIN,
          price: 2014,
          pivotLabel: 'HL',
          movePips: 260,
          isIp: false,
        },
      ],
    });
    buildBoxPassportsAndChains({
      activeBoxes: [mitBox],
      allComputedBoxes: [mitBox],
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });
    const mitHtml = renderToStaticMarkup(
      React.createElement(FlagProChartHud, {
        hoveredBox: { box: mitBox, trade: null, x: 100, y: 100 },
        focusedBoxId: null,
        onClearFocus: clearFocus,
        digits: 2,
        paneId: 'pane-1',
      })
    );
    expect(mitHtml).toContain('مصرف‌شده (Mitigated)');
    expect(mitHtml).not.toContain('تازه (Fresh)');
    expect(mitHtml).not.toContain('تست‌شده (Tested)');
  });

  it('tracks reactions on promoted mouth/active boxes even when another hidden 1m box overlaps and >60 newer pivots exist', () => {
    const mouthBox = makeBox({
      id: 'm1-mouth-be',
      tf: '1m',
      isBullish: false,
      top: 3628.18,
      bottom: 3617.88,
      t1Ms: T,
      t2Ms: T + 300 * 15 * MIN,
      topPivotTimeMs: T + 2 * MIN,
      bottomPivotTimeMs: T + 4 * MIN,
      confirmationTimeMs: T + 6 * MIN,
      mouthLinks: [
        {
          parentBoxId: 'm15-parent',
          parentTf: '15m',
          parentTfTag: 'M15',
          edge: 'bottom',
          edgePrice: 3627.02,
          breakDir: 'down',
          breakTimeMs: T + 2 * MIN,
        },
      ],
    });

    // Smaller overlapping hidden 1m box that would otherwise win `bestBgMatch`
    const smallerHiddenBox = makeBox({
      id: 'm1-smaller-bg',
      tf: '1m',
      isBullish: false,
      top: 3626,
      bottom: 3620,
      t1Ms: T + 10 * MIN,
      t2Ms: T + 300 * 15 * MIN,
      topPivotTimeMs: T + 12 * MIN,
      bottomPivotTimeMs: T + 14 * MIN,
      confirmationTimeMs: T + 16 * MIN,
    });

    // Build 15m chart candles covering 200 bars (~2 days)
    const candles = makeCandles(200, 15, 3605);
    const tBounce1 = T + 4 * 15 * MIN;
    const tBounce2 = T + 8 * 15 * MIN;

    candles[4] = { timestamp: tBounce1, open: 3615, high: 3624, low: 3614, close: 3616, volume: 100 };
    candles[6] = { timestamp: T + 6 * 15 * MIN, open: 3612, high: 3613, low: 3598, close: 3600, volume: 100 };
    candles[8] = { timestamp: tBounce2, open: 3612, high: 3623, low: 3611, close: 3614, volume: 100 };
    candles[10] = { timestamp: T + 10 * 15 * MIN, open: 3610, high: 3612, low: 3595, close: 3596, volume: 100 };

    const zz: ZigZagPivot[] = [
      { barIndex: 2, timestampMs: T + 2 * 15 * MIN, price: 3605, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 4, timestampMs: tBounce1, price: 3624, isHigh: true, label: 'LH', confirmed: true },
      { barIndex: 6, timestampMs: T + 6 * 15 * MIN, price: 3598, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 8, timestampMs: tBounce2, price: 3623, isHigh: true, label: 'LH', confirmed: true },
      { barIndex: 10, timestampMs: T + 10 * 15 * MIN, price: 3595, isHigh: false, label: 'LL', confirmed: true },
    ];

    // Add 70 newer ZigZag pivots (>60 cap) occurring well below the box
    for (let k = 0; k < 70; k++) {
      const barIdx = 20 + k * 2;
      const isHigh = k % 2 === 0;
      zz.push({
        barIndex: barIdx,
        timestampMs: T + barIdx * 15 * MIN,
        price: isHigh ? 3608 : 3590,
        isHigh,
        label: isHigh ? 'LH' : 'LL',
        confirmed: true,
      });
    }

    detectBoxStructuralReactions({
      activeBoxes: [],
      extraTrackedBoxes: [mouthBox],
      backgroundMicroBoxes: [mouthBox, smallerHiddenBox],
      chartZigZag: zz,
      chartCandles: candles,
      chartTf: '15m',
      mtfCandles: {},
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    buildBoxPassportsAndChains({
      activeBoxes: [mouthBox],
      allComputedBoxes: [mouthBox],
      settings: DEFAULT_FLAGPRO_SETTINGS,
      digits: 2,
    });

    expect(mouthBox.reactionCount).toBe(2);
    expect(mouthBox.passport?.reactionCount).toBe(2);
    expect(mouthBox.passport?.reactions.map((r) => r.timestampMs)).toEqual([
      tBounce1,
      tBounce2,
    ]);
  });
});
