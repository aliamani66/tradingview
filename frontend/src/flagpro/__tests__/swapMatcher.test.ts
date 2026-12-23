import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem } from '../types';
import { findBestSwapCandidateIndex } from '../engine/swapMatcher';
import { applyForwardExtensionAndSwaps, type SwapWorkspace } from '../engine/boxExtension';
import { refreshBoxIdentitiesWithSwapGen, buildBoxPassportsAndChains } from '../engine/chainEngine';

function makeBox(partial: Partial<FlagBoxItem>): FlagBoxItem {
  return {
    id: partial.id ?? 'b',
    boxName: partial.boxName ?? 'b',
    tf: partial.tf ?? '1m',
    tfTag: partial.tfTag ?? 'M1',
    swingIdx: 0,
    t1Ms: partial.t1Ms ?? 1_000_000,
    shapeStartMs: partial.shapeStartMs ?? partial.t1Ms ?? 1_000_000,
    t2Ms: partial.t2Ms ?? 1_060_000,
    formationTimeMs: partial.formationTimeMs ?? 1_060_000,
    confirmationTimeMs: partial.confirmationTimeMs ?? 1_120_000,
    topPivotTimeMs: partial.topPivotTimeMs ?? partial.t1Ms ?? 1_000_000,
    bottomPivotTimeMs: partial.bottomPivotTimeMs ?? partial.t2Ms ?? 1_060_000,
    top: partial.top ?? 2010,
    bottom: partial.bottom ?? 2008,
    isMitigated: partial.isMitigated ?? false,
    mitigationTimeMs: partial.mitigationTimeMs ?? 0,
    baseColor: '#ef4444',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: partial.isBullish ?? false,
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
    swapBreakTimeMs: 0,
    rsTags: [],
    conciseRoleTag: '',
    fullChainRoleTag: '',
    displayLabel: '',
    nodeTypeKey: '',
    drawColor: '#ef4444',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...partial,
  };
}

describe('P2-06: findBestSwapCandidateIndex (±2 TF step limit & one-shot origin)', () => {
  it('does not promote a late lower-TF Case-B candidate to Swap, while preserving Case-A', () => {
    const t0 = 1_000_000;
    const srcH1Bear = makeBox({
      id: 'src_h1_bear_p224',
      tf: '1h',
      tfTag: 'H1',
      isBullish: false,
      top: 3594,
      bottom: 3585,
      t1Ms: t0,
      formationTimeMs: t0 + 60 * 60 * 1000,
      confirmationTimeMs: t0 + 2 * 60 * 60 * 1000,
    });
    const candM5Bull = makeBox({
      id: 'cand_m5_bull_p224',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 3586.7,
      bottom: 3575,
      t1Ms: t0 + 3 * 60 * 60 * 1000 + 20 * 60 * 1000,
      formationTimeMs: t0 + 3 * 60 * 60 * 1000 + 25 * 60 * 1000,
      confirmationTimeMs: t0 + 3 * 60 * 60 * 1000 + 30 * 60 * 1000,
    });

    const lateCaseB = findBestSwapCandidateIndex({
      boxes: [srcH1Bear, candM5Bull],
      srcIdx: 0,
      srcIsBull: false,
      startSearchMs: srcH1Bear.confirmationTimeMs,
      breakTimeMs: t0 + 4 * 60 * 60 * 1000,
      breakPrice: 3594,
      pipSize: 0.1,
    });
    expect(lateCaseB).toBe(-1);

    const directCaseA = findBestSwapCandidateIndex({
      boxes: [srcH1Bear, makeBox({ ...candM5Bull, top: 3595, bottom: 3593 })],
      srcIdx: 0,
      srcIsBull: false,
      startSearchMs: srcH1Bear.confirmationTimeMs,
      breakTimeMs: t0 + 3 * 60 * 60 * 1000 + 35 * 60 * 1000,
      breakPrice: 3594,
      pipSize: 0.1,
    });
    expect(directCaseA).toBe(1);
  });

  it('picks same-TF M1 ▲ over a large H4 ▲ when M1 ▼ is broken', () => {
    const srcM1Bear = makeBox({
      id: 'm1_bear',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      top: 2010,
      bottom: 2008,
      t1Ms: 1_000_000,
      t2Ms: 1_060_000,
      formationTimeMs: 1_060_000,
    });
    const h4Bull = makeBox({
      id: 'h4_bull',
      tf: '4h',
      tfTag: 'H4',
      isBullish: true,
      top: 2015,
      bottom: 2000,
      t1Ms: 1_000_000,
      t2Ms: 15_400_000,
      formationTimeMs: 1_120_000,
    });
    const m1Bull = makeBox({
      id: 'm1_bull',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      top: 2010.5,
      bottom: 2009.5,
      t1Ms: 1_120_000,
      t2Ms: 1_180_000,
      formationTimeMs: 1_180_000,
    });

    const boxes = [h4Bull, srcM1Bear, m1Bull];
    const matched = findBestSwapCandidateIndex({
      boxes,
      srcIdx: 1,
      srcIsBull: false,
      startSearchMs: srcM1Bear.formationTimeMs,
      breakTimeMs: 1_200_000,
      breakPrice: 2010,
      pipSize: 0.1,
    });

    expect(matched).toBe(2); // m1Bull wins, NOT h4Bull
  });

  it('rejects entry-edge box that never broke the opposite edge, and matches M15 ▲ formed on/above the broken top of M5 ▼', () => {
    const srcM5Bear = makeBox({
      id: 'm5_bear',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2020,
      bottom: 2012,
      t1Ms: 1_000_000,
      t2Ms: 1_300_000,
      formationTimeMs: 1_300_000,
    });
    // Entry-edge box [2009..2013] never broke srcM5Bear.top (2020) -> NOT a Swap
    const m15BelowTop = makeBox({
      id: 'm15_below_top',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      top: 2013,
      bottom: 2009,
      t1Ms: 1_500_000,
      t2Ms: 2_400_000,
      formationTimeMs: 2_400_000,
      isMitigated: false,
    });
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcM5Bear, m15BelowTop],
        srcIdx: 0,
        srcIsBull: false,
        startSearchMs: srcM5Bear.formationTimeMs,
        breakTimeMs: 2_700_000,
        breakPrice: 2020,
        pipSize: 0.1,
      })
    ).toBe(-1);

    // Post-break pullback M15 ▲ [2019.5..2023] breaking & retesting 2020 -> IS Swap
    const m15PostBreakSwap = makeBox({
      id: 'm15_post_break_swap',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      top: 2023,
      bottom: 2019.5,
      t1Ms: 2_700_000,
      t2Ms: 3_600_000,
      topPivotTimeMs: 2_700_000,
      bottomPivotTimeMs: 3_600_000,
      formationTimeMs: 3_600_000,
      confirmationTimeMs: 4_500_000,
      isMitigated: false,
    });
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcM5Bear, m15PostBreakSwap],
        srcIdx: 0,
        srcIsBull: false,
        startSearchMs: srcM5Bear.formationTimeMs,
        breakTimeMs: 2_700_000,
        breakPrice: 2020,
        pipSize: 0.1,
      })
    ).toBe(1);
  });

  it('steps down one TF at a time (M15 -> M5 first, M1 only if no M5)', () => {
    const srcM15Bear = makeBox({
      id: 'm15_bear',
      tf: '15m',
      tfTag: 'M15',
      isBullish: false,
      top: 2020,
      bottom: 2015,
      t1Ms: 1_000_000,
      t2Ms: 1_900_000,
      formationTimeMs: 1_900_000,
    });
    const m1Bull = makeBox({
      id: 'm1_bull',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      top: 2020.5,
      bottom: 2019.5,
      t1Ms: 2_400_000,
      t2Ms: 2_460_000,
      formationTimeMs: 2_460_000,
    });
    const m5Bull = makeBox({
      id: 'm5_bull',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 2021,
      bottom: 2019,
      t1Ms: 2_200_000,
      t2Ms: 2_500_000,
      formationTimeMs: 2_500_000,
    });

    // When both M5 and M1 exist, M5 wins
    const withBoth = findBestSwapCandidateIndex({
      boxes: [srcM15Bear, m1Bull, m5Bull],
      srcIdx: 0,
      srcIsBull: false,
      startSearchMs: srcM15Bear.formationTimeMs,
      breakTimeMs: 2_520_000,
      breakPrice: 2020,
      pipSize: 0.1,
    });
    expect(withBoth).toBe(2);

    // When only M1 exists (no M15 and no M5), M1 wins (2 steps down)
    const onlyM1 = findBestSwapCandidateIndex({
      boxes: [srcM15Bear, m1Bull],
      srcIdx: 0,
      srcIsBull: false,
      startSearchMs: srcM15Bear.formationTimeMs,
      breakTimeMs: 2_520_000,
      breakPrice: 2020,
      pipSize: 0.1,
    });
    expect(onlyM1).toBe(1);
  });

  it('rejects 3-step TF jumps (M1 broken with only H1 present returns -1)', () => {
    const srcM1Bear = makeBox({
      id: 'm1_bear',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      top: 2010,
      bottom: 2008,
      t1Ms: 1_000_000,
      t2Ms: 1_060_000,
      formationTimeMs: 1_060_000,
    });
    const h1Bull = makeBox({
      id: 'h1_bull',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      top: 2012,
      bottom: 2006,
      t1Ms: 1_000_000,
      t2Ms: 4_600_000,
      formationTimeMs: 4_600_000,
    });

    const matched = findBestSwapCandidateIndex({
      boxes: [srcM1Bear, h1Bull],
      srcIdx: 0,
      srcIsBull: false,
      startSearchMs: srcM1Bear.formationTimeMs,
      breakTimeMs: 1_200_000,
      breakPrice: 2010,
      pipSize: 0.1,
    });

    expect(matched).toBe(-1);
  });
});

describe('P2-07: boxExtension Pass 2 integration with swapMatcher and walkCache parity', () => {
  function makeBreakoutCandles(): Candle[] {
    // 25 1m bars starting at 1_000_000 (every 60_000ms):
    // Bar 0..2: M1 ▼ LS box [2008..2010]
    // Bar 3..4: drops to 2005 and builds M1 ▲ RS box [2005..2008.2]
    // Bar 6: breaks above 2010 (high = 2013) -> mitigates M1 ▼ LS
    // Bar 7..24: stays around 2015
    const out: Candle[] = [];
    for (let i = 0; i < 25; i++) {
      const ts = 1_000_000 + i * 60_000;
      let high = 2009.5;
      let low = 2008.2;
      let open = 2009;
      let close = 2008.5;
      if (i === 3 || i === 4) {
        open = 2007.5;
        high = 2008.2;
        low = 2005.0;
        close = 2006.5;
      } else if (i === 5) {
        open = 2006.5;
        high = 2009.5;
        low = 2006.2;
        close = 2009.2;
      } else if (i === 6) {
        open = 2009.2;
        high = 2013.0;
        low = 2009.0;
        close = 2012.5;
      } else if (i >= 7) {
        open = 2012.5;
        high = 2016.0;
        low = 2012.0;
        close = 2015.0;
      }
      out.push({ timestamp: ts, open, high, low, close, volume: 50 });
    }
    return out;
  }

  it('tags M1 ▲ RS from breaking M1 ▼ LS with Swap1[LS] even in presence of H4 ▲ and matches swapWorkspace parity', () => {
    const candles = makeBreakoutCandles();
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: true, enableRS: true, enableLS: true };

    const buildBoxes = (): FlagBoxItem[] => [
      // H4 ▲ placed FIRST in array (old Pass 2 grabbed first box in pool!)
      makeBox({
        id: 'h4_decoy',
        tf: '4h',
        tfTag: 'H4',
        isBullish: true,
        top: 2012,
        bottom: 2000,
        t1Ms: 1_000_000 + 2 * 60_000,
        t2Ms: 1_000_000 + 10 * 60_000,
        formationTimeMs: 1_000_000 + 5 * 60_000,
        confirmationTimeMs: 1_000_000 + 6 * 60_000,
      }),
      // M1 ▼ LS broken at bar 6 (high 2013 > 2010)
      makeBox({
        id: 'm1_ls_bear',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        isPreIP: true,
        isLSBull: false,
        rsTags: ['LS'],
        top: 2010,
        bottom: 2008,
        t1Ms: 1_000_000,
        t2Ms: 1_000_000 + 2 * 60_000,
        formationTimeMs: 1_000_000 + 2 * 60_000,
        confirmationTimeMs: 1_000_000 + 3 * 60_000,
      }),
      // M1 ▲ RS breaking & retesting M1 ▼ LS top (2010)
      makeBox({
        id: 'm1_rs_bull',
        tf: '1m',
        tfTag: 'M1',
        isBullish: true,
        isBOFlag: true,
        isRSBull: true,
        rsParentBoxId: 'm1_ls_bear',
        rsTags: ['RS'],
        top: 2011.2,
        bottom: 2009.5,
        t1Ms: 1_000_000 + 6 * 60_000,
        t2Ms: 1_000_000 + 7 * 60_000,
        formationTimeMs: 1_000_000 + 7 * 60_000,
        confirmationTimeMs: 1_000_000 + 8 * 60_000,
      }),
    ];

    const boxesNormal = buildBoxes();
    applyForwardExtensionAndSwaps({
      boxes: boxesNormal,
      chartCandles: candles,
      chartTf: '1m',
      mtfCandles: { '1m': candles },
      settings,
      pipSize: 0.1,
    });
    refreshBoxIdentitiesWithSwapGen({
      activeBoxes: boxesNormal,
      allComputedBoxes: boxesNormal,
      settings,
    });

    const boxesFast = buildBoxes();
    const ws: SwapWorkspace = {};
    applyForwardExtensionAndSwaps({
      boxes: boxesFast,
      chartCandles: candles,
      chartTf: '1m',
      mtfCandles: { '1m': candles },
      settings,
      pipSize: 0.1,
      swapWorkspace: ws,
      fastSaturated: true,
    });
    refreshBoxIdentitiesWithSwapGen({
      activeBoxes: boxesFast,
      allComputedBoxes: boxesFast,
      settings,
    });

    expect(boxesNormal[0].isSwap).toBe(false); // H4 decoy did NOT steal swap
    expect(boxesNormal[2].isSwap).toBe(true);
    expect(boxesNormal[2].swapParentBoxId).toBe('m1_ls_bear');
    expect(boxesNormal[2].nodeTypeKey).toContain('Swap1[LS]');

    // Exact parity between normal and fastSaturated + swapWorkspace
    expect(boxesFast[0].isSwap).toBe(boxesNormal[0].isSwap);
    expect(boxesFast[2].isSwap).toBe(boxesNormal[2].isSwap);
    expect(boxesFast[2].swapParentBoxId).toBe(boxesNormal[2].swapParentBoxId);
    expect(boxesFast[2].nodeTypeKey).toBe(boxesNormal[2].nodeTypeKey);
  });

  it('never swaps a larger M5 ▼ box from an inner M1 ▲ RS formed inside its pullback (N-90)', () => {
    const m5Bear = makeBox({
      id: 'm5_outer_bear',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2020,
      bottom: 2010,
      t1Ms: 1_000_000,
      t2Ms: 1_600_000,
      bottomPivotTimeMs: 1_000_000,
      topPivotTimeMs: 1_600_000,
      formationTimeMs: 1_600_000,
      confirmationTimeMs: 1_660_000,
    });
    const innerM1Bull = makeBox({
      id: 'm1_inner_rs',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      isBOFlag: true,
      isRSBull: true,
      rsTags: ['RS'],
      top: 2016,
      bottom: 2012,
      t1Ms: 1_240_000,
      t2Ms: 1_360_000,
      bottomPivotTimeMs: 1_240_000,
      topPivotTimeMs: 1_360_000,
      formationTimeMs: 1_360_000,
      confirmationTimeMs: 1_420_000,
      isMitigated: true,
      mitigationTimeMs: 1_720_000,
    });

    const matched = findBestSwapCandidateIndex({
      boxes: [innerM1Bull, m5Bear],
      srcIdx: 0,
      srcIsBull: true,
      startSearchMs: 1_250_000,
      breakTimeMs: 1_720_000,
      breakPrice: 2012,
      pipSize: 0.1,
    });

    expect(matched).toBe(-1);
  });

  it('allows M5 ▼ to swap a prior M1 ▲ formed strictly before the M5 swing started (N-90)', () => {
    const priorM1Bull = makeBox({
      id: 'm1_prior_bull',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      top: 2022,
      bottom: 2018,
      t1Ms: 500_000,
      t2Ms: 620_000,
      bottomPivotTimeMs: 500_000,
      topPivotTimeMs: 620_000,
      formationTimeMs: 620_000,
      confirmationTimeMs: 680_000,
      isMitigated: true,
      mitigationTimeMs: 1_400_000,
    });
    const m5Bear = makeBox({
      id: 'm5_swaps_prior_m1',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2019,
      bottom: 2015,
      t1Ms: 1_000_000,
      t2Ms: 1_300_000,
      bottomPivotTimeMs: 1_300_000,
      topPivotTimeMs: 1_000_000,
      formationTimeMs: 1_300_000,
      confirmationTimeMs: 1_400_000,
    });

    const matched = findBestSwapCandidateIndex({
      boxes: [priorM1Bull, m5Bear],
      srcIdx: 0,
      srcIsBull: true,
      startSearchMs: priorM1Bull.confirmationTimeMs,
      breakTimeMs: 1_400_000,
      breakPrice: 2018,
      pipSize: 0.1,
    });

    expect(matched).toBe(1);
  });

  it('rejects candidates matching only via the removed 50% box-height tolerance (N-90)', () => {
    const priorBull = makeBox({
      id: 'src_bull_break_2003',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 2005,
      bottom: 2003,
      t1Ms: 1_000_000,
      t2Ms: 1_300_000,
      formationTimeMs: 1_300_000,
      confirmationTimeMs: 1_600_000,
    });
    // Height = 20 ([2010..2030]), old halfHeight=10 gave lo=2000 so breakPrice=2003 falsely matched!
    const tallDecoyBear = makeBox({
      id: 'tall_bear_decoy',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2030,
      bottom: 2010,
      t1Ms: 1_600_000,
      t2Ms: 1_900_000,
      formationTimeMs: 1_900_000,
      confirmationTimeMs: 2_200_000,
    });

    const matched = findBestSwapCandidateIndex({
      boxes: [priorBull, tallDecoyBear],
      srcIdx: 0,
      srcIsBull: true,
      startSearchMs: priorBull.confirmationTimeMs,
      breakTimeMs: 2_100_000,
      breakPrice: 2003,
      pipSize: 0.1,
    });

    expect(matched).toBe(-1);
  });

  it('prioritizes same-TF M5 ▲ Origin over inner M1 ▲ RS when M5 ▼ breaks both (N-90)', () => {
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: true, enableOInner: true, enableRS: true };
    const t0 = 1_000_000;
    const candles: Candle[] = [];
    // Bars 0..25 at 1m (60_000ms each)
    for (let i = 0; i < 25; i++) {
      const ts = t0 + i * 60_000;
      let open = 2015, high = 2016, low = 2014, close = 2015;
      if (i === 12) {
        // Breaks M1 ▲ bottom (2013) first -> low=2012.5
        open = 2014; high = 2014.5; low = 2012.5; close = 2012.8;
      } else if (i === 14) {
        // Breaks M5 ▲ Origin bottom (2011) afterwards -> low=2009
        open = 2012.5; high = 2012.8; low = 2009.0; close = 2009.5;
      } else if (i > 14) {
        open = 2009.5; high = 2010.5; low = 2008.0; close = 2009.0;
      }
      candles.push({ timestamp: ts, open, high, low, close, volume: 50 });
    }

    const buildBoxes = (): FlagBoxItem[] => [
      makeBox({
        id: 'm1_rs_first',
        tf: '1m',
        tfTag: 'M1',
        isBullish: true,
        isBOFlag: true,
        isRSBull: true,
        rsTags: ['RS'],
        top: 2015,
        bottom: 2013,
        t1Ms: t0 + 1 * 60_000,
        t2Ms: t0 + 3 * 60_000,
        bottomPivotTimeMs: t0 + 1 * 60_000,
        topPivotTimeMs: t0 + 3 * 60_000,
        formationTimeMs: t0 + 3 * 60_000,
        confirmationTimeMs: t0 + 4 * 60_000,
      }),
      makeBox({
        id: 'm5_origin_enclosing',
        tf: '5m',
        tfTag: 'M5',
        isBullish: true,
        isOInner: true,
        isOInnerBull: true,
        rsTags: ['Origin'],
        top: 2016,
        bottom: 2011,
        t1Ms: t0 + 0,
        t2Ms: t0 + 5 * 60_000,
        bottomPivotTimeMs: t0 + 0,
        topPivotTimeMs: t0 + 5 * 60_000,
        formationTimeMs: t0 + 5 * 60_000,
        confirmationTimeMs: t0 + 6 * 60_000,
      }),
      makeBox({
        id: 'm5_bear_breaker',
        tf: '5m',
        tfTag: 'M5',
        isBullish: false,
        top: 2014.5,
        bottom: 2010.5,
        t1Ms: t0 + 12 * 60_000,
        t2Ms: t0 + 14 * 60_000,
        topPivotTimeMs: t0 + 12 * 60_000,
        bottomPivotTimeMs: t0 + 14 * 60_000,
        formationTimeMs: t0 + 14 * 60_000,
        confirmationTimeMs: t0 + 15 * 60_000,
      }),
    ];

    const normal = buildBoxes();
    applyForwardExtensionAndSwaps({
      boxes: normal,
      chartCandles: candles,
      chartTf: '1m',
      mtfCandles: { '1m': candles, '5m': candles },
      settings,
      pipSize: 0.1,
    });
    refreshBoxIdentitiesWithSwapGen({ activeBoxes: normal, allComputedBoxes: normal, settings });

    const fast = buildBoxes();
    applyForwardExtensionAndSwaps({
      boxes: fast,
      chartCandles: candles,
      chartTf: '1m',
      mtfCandles: { '1m': candles, '5m': candles },
      settings,
      pipSize: 0.1,
      swapWorkspace: {},
      fastSaturated: true,
    });
    refreshBoxIdentitiesWithSwapGen({ activeBoxes: fast, allComputedBoxes: fast, settings });

    expect(normal[2].isSwap).toBe(true);
    expect(normal[2].swapParentBoxId).toBe('m5_origin_enclosing');
    expect(normal[2].swapSourceRole).toBe('Origin');
    expect(normal[2].rsTags).toContain('S-Origin');
    expect(normal[2].rsTags).not.toContain('S-RS');
    expect(normal[2].nodeTypeKey).toContain('Swap1[Origin]');

    expect(fast[2].swapParentBoxId).toBe(normal[2].swapParentBoxId);
    expect(fast[2].rsTags).toEqual(normal[2].rsTags);
    expect(fast[2].nodeTypeKey).toBe(normal[2].nodeTypeKey);

    // When M15 has NO 15m breaker, major M15 wins the 5m breaker over inner M5;
    // when M15 HAS its own 15m breaker, M15 takes 15m and M5 takes 5m!
    const buildWithM15 = (withOwn15mBreaker: boolean): FlagBoxItem[] => [
      makeBox({
        id: 'm15_parent',
        tf: '15m',
        tfTag: 'M15',
        isBullish: true,
        isBOFlag: true,
        isRSBull: true,
        rsTags: ['RS'],
        top: 2016,
        bottom: 2013,
        t1Ms: t0 + 0,
        t2Ms: t0 + 5 * 60_000,
        bottomPivotTimeMs: t0 + 0,
        topPivotTimeMs: t0 + 5 * 60_000,
        formationTimeMs: t0 + 5 * 60_000,
        confirmationTimeMs: t0 + 6 * 60_000,
      }),
      makeBox({
        id: 'm5_same_tf',
        tf: '5m',
        tfTag: 'M5',
        isBullish: true,
        isOInner: true,
        isOInnerBull: true,
        rsTags: ['Origin'],
        top: 2016,
        bottom: 2011,
        t1Ms: t0 + 0,
        t2Ms: t0 + 5 * 60_000,
        bottomPivotTimeMs: t0 + 0,
        topPivotTimeMs: t0 + 5 * 60_000,
        formationTimeMs: t0 + 5 * 60_000,
        confirmationTimeMs: t0 + 6 * 60_000,
      }),
      makeBox({
        id: 'm5_bear_breaker_2',
        tf: '5m',
        tfTag: 'M5',
        isBullish: false,
        top: 2014.5,
        bottom: 2010.5,
        t1Ms: t0 + 12 * 60_000,
        t2Ms: t0 + 14 * 60_000,
        topPivotTimeMs: t0 + 12 * 60_000,
        bottomPivotTimeMs: t0 + 14 * 60_000,
        formationTimeMs: t0 + 14 * 60_000,
        confirmationTimeMs: t0 + 15 * 60_000,
      }),
      ...(withOwn15mBreaker
        ? [
            makeBox({
              id: 'm15_bear_breaker',
              tf: '15m',
              tfTag: 'M15',
              isBullish: false,
              top: 2014.5,
              bottom: 2012.2,
              t1Ms: t0 + 12 * 60_000,
              t2Ms: t0 + 13 * 60_000,
              topPivotTimeMs: t0 + 12 * 60_000,
              bottomPivotTimeMs: t0 + 13 * 60_000,
              formationTimeMs: t0 + 13 * 60_000,
              confirmationTimeMs: t0 + 14 * 60_000,
            }),
          ]
        : []),
    ];
    const no15mBreaker = buildWithM15(false);
    applyForwardExtensionAndSwaps({
      boxes: no15mBreaker,
      chartCandles: candles,
      chartTf: '1m',
      mtfCandles: { '1m': candles, '5m': candles, '15m': candles },
      settings,
      pipSize: 0.1,
    });
    expect(no15mBreaker[2].swapParentBoxId).toBe('m15_parent');

    const with15mBreaker = buildWithM15(true);
    applyForwardExtensionAndSwaps({
      boxes: with15mBreaker,
      chartCandles: candles,
      chartTf: '1m',
      mtfCandles: { '1m': candles, '5m': candles, '15m': candles },
      settings,
      pipSize: 0.1,
    });
    expect(with15mBreaker[3].swapParentBoxId).toBe('m15_parent');
    expect(with15mBreaker[2].swapParentBoxId).toBe('m5_same_tf');
  });

  it('promotes a 1m Swap to 5m and then 15m, preserving the major parent chain (P2-25)', () => {
    const t0 = 1_000_000;
    const candles: Candle[] = Array.from({ length: 21 }, (_, i) => {
      const timestamp = t0 + i * 60_000;
      const breaksParent = i === 3;
      return {
        timestamp,
        open: 100.4,
        high: 100.6,
        low: breaksParent ? 99 : 100.2,
        close: breaksParent ? 99.4 : 100.4,
        volume: 10,
      };
    });
    const buildBoxes = (): FlagBoxItem[] => [
      makeBox({
        id: 'p25_parent_15m',
        tf: '15m',
        tfTag: 'M15',
        isBullish: true,
        top: 101,
        bottom: 100,
        t1Ms: t0,
        t2Ms: t0 + 60_000,
        topPivotTimeMs: t0,
        bottomPivotTimeMs: t0 + 60_000,
        formationTimeMs: t0 + 60_000,
        confirmationTimeMs: t0 + 120_000,
      }),
      makeBox({
        id: 'p25_minor_1m',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        top: 100.5,
        bottom: 99.5,
        t1Ms: t0 + 120_000,
        t2Ms: t0 + 180_000,
        topPivotTimeMs: t0 + 120_000,
        bottomPivotTimeMs: t0 + 180_000,
        formationTimeMs: t0 + 180_000,
        confirmationTimeMs: t0 + 900_000,
      }),
      makeBox({
        id: 'p25_major_5m',
        tf: '5m',
        tfTag: 'M5',
        isBullish: false,
        top: 102,
        bottom: 98,
        t1Ms: t0 + 500_000,
        t2Ms: t0 + 520_000,
        topPivotTimeMs: t0 + 500_000,
        bottomPivotTimeMs: t0 + 520_000,
        formationTimeMs: t0 + 520_000,
        confirmationTimeMs: t0 + 1_150_000,
      }),
      makeBox({
        id: 'p25_major_15m',
        tf: '15m',
        tfTag: 'M15',
        isBullish: false,
        top: 103,
        bottom: 97,
        t1Ms: t0 + 1_100_000,
        t2Ms: t0 + 1_120_000,
        topPivotTimeMs: t0 + 1_100_000,
        bottomPivotTimeMs: t0 + 1_120_000,
        formationTimeMs: t0 + 1_120_000,
        confirmationTimeMs: t0 + 1_200_000,
      }),
    ];

    for (const fastSaturated of [false, true]) {
      const boxes = buildBoxes();
      applyForwardExtensionAndSwaps({
        boxes,
        chartCandles: candles,
        chartTf: '1m',
        mtfCandles: { '1m': candles, '5m': candles, '15m': candles },
        settings: { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: true },
        pipSize: 0.1,
        swapWorkspace: fastSaturated ? {} : undefined,
        fastSaturated,
      });
      expect(boxes[3].isSwap).toBe(true);
      expect(boxes[3].swapParentBoxId).toBe('p25_parent_15m');
      expect(boxes[3].rsTags).toContain('S-Flag');
      expect(boxes[1].isSwap).toBe(false);
      expect(boxes[1].swapParentBoxId).toBeUndefined();
      expect(boxes[2].isSwap).toBe(false);
      expect(boxes[2].swapParentBoxId).toBeUndefined();
      expect(boxes[1].rsTags).not.toContain('S-Flag');
      expect(boxes[2].rsTags).not.toContain('S-Flag');
    }
  });

  it('never promotes an inner 1m Swap onto an enclosing M15 box whose formation contains the broken 1m parent', () => {
    const t0 = 1_000_000;
    // Candles: M1 ▼ inner parent [1.0691..1.0700] breaks upward at bar 29 (high = 1.0705),
    // and enclosing M15 ▲ [1.0690..1.0715] confirms upward at bar 35 (high = 1.0720).
    const candles: Candle[] = Array.from({ length: 45 }, (_, i) => {
      const timestamp = t0 + i * 60_000;
      let open = 1.0696;
      let high = 1.0699;
      let low = 1.0693;
      let close = 1.0695;
      if (i === 29) {
        open = 1.0699;
        high = 1.0706;
        low = 1.0698;
        close = 1.0704;
      } else if (i >= 35) {
        open = 1.0714;
        high = 1.0722;
        low = 1.0712;
        close = 1.0719;
      }
      return { timestamp, open, high, low, close, volume: 20 };
    });

    const buildBoxes = (): FlagBoxItem[] => [
      // Outer enclosing M15 ▲ box starting at t0 (top-left) down to t0+25m (bottom-right)
      makeBox({
        id: 'm15_enclosing_bull',
        tf: '15m',
        tfTag: 'M15',
        isBullish: true,
        top: 1.0715,
        bottom: 1.0690,
        t1Ms: t0,
        shapeStartMs: t0,
        t2Ms: t0 + 25 * 60_000,
        topPivotTimeMs: t0,
        bottomPivotTimeMs: t0 + 25 * 60_000,
        formationTimeMs: t0 + 25 * 60_000,
        confirmationTimeMs: t0 + 35 * 60_000,
      }),
      // Inner M1 ▲ LS/RS box inside M15
      makeBox({
        id: 'm1_inner_rs',
        tf: '1m',
        tfTag: 'M1',
        isBullish: true,
        isBOFlag: true,
        isRSBull: true,
        rsTags: ['RS'],
        top: 1.0706,
        bottom: 1.0701,
        t1Ms: t0 + 8 * 60_000,
        shapeStartMs: t0 + 8 * 60_000,
        t2Ms: t0 + 10 * 60_000,
        bottomPivotTimeMs: t0 + 8 * 60_000,
        topPivotTimeMs: t0 + 10 * 60_000,
        formationTimeMs: t0 + 10 * 60_000,
        confirmationTimeMs: t0 + 11 * 60_000,
        isMitigated: true,
        mitigationTimeMs: t0 + 15 * 60_000,
      }),
      // Inner M1 ▼ Origin/Swap1[RS] formed inside M15 and broken upward at bar 29
      makeBox({
        id: 'm1_inner_origin_bear',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        isOInner: true,
        isOInnerBull: false,
        rsTags: ['Origin'],
        top: 1.0700,
        bottom: 1.0691,
        t1Ms: t0 + 16 * 60_000,
        shapeStartMs: t0 + 16 * 60_000,
        t2Ms: t0 + 25 * 60_000,
        topPivotTimeMs: t0 + 16 * 60_000,
        bottomPivotTimeMs: t0 + 25 * 60_000,
        formationTimeMs: t0 + 25 * 60_000,
        confirmationTimeMs: t0 + 26 * 60_000,
      }),
      // Inner M1 ▲ minor box breaking M1 ▼ Origin upward at bar 29 inside M15
      makeBox({
        id: 'm1_inner_breaker_bull',
        tf: '1m',
        tfTag: 'M1',
        isBullish: true,
        top: 1.0702,
        bottom: 1.0698,
        t1Ms: t0 + 27 * 60_000,
        shapeStartMs: t0 + 27 * 60_000,
        t2Ms: t0 + 28 * 60_000,
        bottomPivotTimeMs: t0 + 27 * 60_000,
        topPivotTimeMs: t0 + 28 * 60_000,
        formationTimeMs: t0 + 28 * 60_000,
        confirmationTimeMs: t0 + 29 * 60_000,
      }),
    ];

    for (const fastSaturated of [false, true]) {
      const boxes = buildBoxes();
      applyForwardExtensionAndSwaps({
        boxes,
        chartCandles: candles,
        chartTf: '1m',
        mtfCandles: { '1m': candles, '5m': candles, '15m': candles },
        settings: { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: true, enableOInner: true, enableRS: true },
        pipSize: 0.0001,
        swapWorkspace: fastSaturated ? {} : undefined,
        fastSaturated,
      });

      // Enclosing M15 ▲ MUST NOT steal the inner 1m Swap!
      expect(boxes[0].isSwap).toBe(false);
      expect(boxes[0].swapParentBoxId).toBeUndefined();
      expect(boxes[0].rsTags).not.toContain('S-Origin');
      // The 1m breaker keeps its own 1m Swap parent
      expect(boxes[3].isSwap).toBe(true);
      expect(boxes[3].swapParentBoxId).toBe('m1_inner_origin_bear');
    }
  });

  it('rejects strictly-interior lower-TF Case-B boxes floating inside an HTF box away from the broken edge', () => {
    const t0 = 1_000_000;
    const srcM15Bull = makeBox({
      id: 'm15_bull_parent',
      tf: '15m',
      tfTag: 'M15',
      isBullish: true,
      top: 1.0715,
      bottom: 1.0690,
      t1Ms: t0,
      t2Ms: t0 + 30 * 60_000,
      bottomPivotTimeMs: t0,
      topPivotTimeMs: t0 + 15 * 60_000,
      formationTimeMs: t0 + 15 * 60_000,
      confirmationTimeMs: t0 + 30 * 60_000,
    });
    // Floating M5 ▼ strictly inside [1.0690..1.0715] (not touching 1.0690 broken bottom nor 1.0715 top)
    const innerM5Bear = makeBox({
      id: 'm5_interior_bear',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 1.0705,
      bottom: 1.0697,
      t1Ms: t0 + 35 * 60_000,
      t2Ms: t0 + 40 * 60_000,
      topPivotTimeMs: t0 + 35 * 60_000,
      bottomPivotTimeMs: t0 + 40 * 60_000,
      formationTimeMs: t0 + 40 * 60_000,
      confirmationTimeMs: t0 + 45 * 60_000,
    });

    const matched = findBestSwapCandidateIndex({
      boxes: [srcM15Bull, innerM5Bear],
      srcIdx: 0,
      srcIsBull: true,
      startSearchMs: srcM15Bull.confirmationTimeMs,
      breakTimeMs: t0 + 50 * 60_000,
      breakPrice: 1.0690,
      pipSize: 0.0001,
    });
    expect(matched).toBe(-1);
  });

  it('never tags upper Orange H1 ▼ as Swap of Blue H1 ▲; matches post-break pullback M15 ▼ on Blue bottom and keeps Yellow ▲ -> Orange ▼ separate', () => {
    const H1 = 3_600_000;
    const M15 = 900_000;
    const t0 = 10_000_000;

    // 15m candles from t0 to t0 + 16h (65 bars):
    // - Bar 40 (t0 + 10h): drops below Blue bottom (3650) down to 3644
    // - Bar 43 (t0 + 10h45m): hits swing low 3636
    // - Bar 45 (t0 + 11h15m): pulls back up to 3653 (inside Blue bottom)
    // - Bar 46 (t0 + 11h30m): drops to 3632 (confirms postBreakM15Bear [3636..3653])
    // - Bar 56 (t0 + 14h): rallies above Orange top (3700) up to 3715 (mitigates Orange & confirms Yellow)
    const candles: Candle[] = Array.from({ length: 65 }, (_, i) => {
      const timestamp = t0 + i * M15;
      let open = 3675;
      let high = 3680;
      let low = 3670;
      let close = 3674;
      if (i === 40) {
        open = 3668; high = 3669; low = 3644; close = 3645;
      } else if (i === 41 || i === 42) {
        open = 3645; high = 3646; low = 3639; close = 3640;
      } else if (i === 43) {
        open = 3640; high = 3641; low = 3636; close = 3638;
      } else if (i === 44 || i === 45) {
        open = 3642; high = 3653; low = 3641; close = 3651;
      } else if (i >= 46 && i <= 50) {
        open = 3648; high = 3649; low = 3630; close = 3632;
      } else if (i >= 51 && i <= 55) {
        open = 3665; high = 3695; low = 3664; close = 3690;
      } else if (i >= 56) {
        open = 3695; high = 3718; low = 3692; close = 3714;
      }
      return { timestamp, open, high, low, close, volume: 100 };
    });

    const buildBoxes = (): FlagBoxItem[] => [
      // 1. Blue H1 ▲ RS/RTP [3650..3685]
      makeBox({
        id: 'blue_h1_bull',
        tf: '1h',
        tfTag: 'H1',
        isBullish: true,
        isBOFlag: true,
        isRSBull: true,
        rsTags: ['RS'],
        top: 3685,
        bottom: 3650,
        t1Ms: t0,
        shapeStartMs: t0,
        t2Ms: t0 + 2 * H1,
        bottomPivotTimeMs: t0,
        topPivotTimeMs: t0 + 2 * H1,
        formationTimeMs: t0 + 2 * H1,
        confirmationTimeMs: t0 + 3 * H1,
      }),
      // 2. Orange H1 ▼ [3670..3700] sitting on UPPER half of Blue (bottom 3670 >> 3650!)
      makeBox({
        id: 'orange_h1_bear',
        tf: '1h',
        tfTag: 'H1',
        isBullish: false,
        isPreIP: true,
        isLSBull: false,
        isBOFlag: true,
        isRSBull: false,
        rsTags: ['LS', 'RS'],
        top: 3700,
        bottom: 3670,
        t1Ms: t0 + 8 * H1,
        shapeStartMs: t0 + 8 * H1,
        t2Ms: t0 + 9 * H1,
        topPivotTimeMs: t0 + 8 * H1,
        bottomPivotTimeMs: t0 + 9 * H1,
        formationTimeMs: t0 + 9 * H1,
        confirmationTimeMs: t0 + 9 * H1 + 2 * M15,
      }),
      // 3. Real post-break pullback M15 ▼ [3636..3653] breaking Blue bottom (3650), pulling back up, and dropping
      // (with backwardExtension reaching the break bar 40*M15 so there is zero gap from Blue's break)
      makeBox({
        id: 'post_break_m15_bear',
        tf: '15m',
        tfTag: 'M15',
        isBullish: false,
        top: 3653,
        bottom: 3636,
        t1Ms: t0 + 40 * M15,
        shapeStartMs: t0 + 40 * M15,
        t2Ms: t0 + 45 * M15,
        bottomPivotTimeMs: t0 + 43 * M15,
        topPivotTimeMs: t0 + 45 * M15,
        formationTimeMs: t0 + 45 * M15,
        confirmationTimeMs: t0 + 46 * M15,
      }),
      // 4. Yellow H1 ▲ [3665..3710] taller than Orange [3670..3700] with backward-extended t1Ms touching Orange confirm
      makeBox({
        id: 'yellow_h1_bull',
        tf: '1h',
        tfTag: 'H1',
        isBullish: true,
        isOInner: true,
        isOInnerBull: true,
        rsTags: ['Origin'],
        top: 3710,
        bottom: 3665,
        t1Ms: t0 + 9 * H1 + 2 * M15,
        shapeStartMs: t0 + 9 * H1 + 2 * M15,
        t2Ms: t0 + 55 * M15,
        topPivotTimeMs: t0 + 52 * M15,
        bottomPivotTimeMs: t0 + 55 * M15,
        formationTimeMs: t0 + 55 * M15,
        confirmationTimeMs: t0 + 56 * M15,
      }),
    ];

    const settings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      enableSwap: true,
      enableRS: true,
      enableLS: true,
      enableOInner: true,
    };

    for (const fastSaturated of [false, true]) {
      const boxes = buildBoxes();
      applyForwardExtensionAndSwaps({
        boxes,
        chartCandles: candles,
        chartTf: '15m',
        mtfCandles: { '15m': candles, '1h': candles },
        settings,
        pipSize: 0.1,
        swapWorkspace: fastSaturated ? {} : undefined,
        fastSaturated,
      });
      buildBoxPassportsAndChains({
        activeBoxes: boxes,
        allComputedBoxes: boxes,
        settings,
        digits: 2,
      });

      const [blue, orange, postBreakBear, yellow] = boxes;
      // Orange H1 ▼ did NOT break Blue's bottom (3650) -> NEVER Swap of Blue!
      expect(orange.isSwap).toBe(false);
      expect(orange.swapParentBoxId).toBeUndefined();

      // Post-break pullback M15 ▼ [3636..3653] broke Blue bottom, pulled back, and dropped -> IS Swap of Blue!
      expect(postBreakBear.isSwap).toBe(true);
      expect(postBreakBear.swapParentBoxId).toBe('blue_h1_bull');
      expect(postBreakBear.passport?.causalChainBoxIds).toEqual(['blue_h1_bull', 'post_break_m15_bear']);
      // Ancestors + self only: Blue does not pull future descendant postBreakBear into its causal chain
      expect(blue.passport?.causalChainBoxIds).toEqual(['blue_h1_bull']);

      // Yellow H1 ▲ straddles Orange top (3700) -> Swap1 of Orange ONLY (Blue is NOT in Yellow's chain!)
      expect(yellow.isSwap).toBe(true);
      expect(yellow.swapParentBoxId).toBe('orange_h1_bear');
      expect(yellow.passport?.swapGeneration).toBe(1);
      expect(yellow.passport?.causalChainBoxIds).toEqual(['orange_h1_bear', 'yellow_h1_bull']);
      expect(orange.passport?.causalChainBoxIds).toEqual(['orange_h1_bear']);
    }
  });

  it('links continuous multi-TF Swap chain M1 ▲ -> M15 ▼ -> M5 ▲ -> M1 ▼ over inner M5 ▼ Flag decoy (XAUUSD 3-screenshot wave)', () => {
    const MIN = 60_000;
    const t0 = 50_000_000;

    // 1m candles across 90 minutes reproducing the 3719.19 wave:
    // - Bar 5: breaks m1_ls_root top (3691) -> confirms m1_rs_bull [3690.5..3695.2]
    // - Bar 10..20: rallies up to 3719
    // - Bar 25: drops below m1_rs_bull bottom (3690.5) down to 3687.3 -> breaks m1_rs_bull
    // - Bar 35: drops below m15_bear bottom (3687.36) and inner m5_flag_decoy bottom (3689.5) -> confirms both
    // - Bar 50: rallies through 3695 (breaks inner m5_flag_decoy) AND 3700 (breaks major m15_bear) up to 3704.22
    // - Bar 54: pulls back to 3693.8 (forms m5_bull_swap [3693.8..3704.22])
    // - Bar 56: rallies to 3712 (confirms m5_bull_swap)
    // - Bar 70: drops below m5_bull_swap bottom (3693.8) down to 3691.8, pulls back to 3694.0, drops to 3680 (m1_bear_tail)
    const candles: Candle[] = Array.from({ length: 90 }, (_, i) => {
      const timestamp = t0 + i * MIN;
      let open = 3708, high = 3710, low = 3705, close = 3707;
      if (i < 4) {
        open = 3690; high = 3691; low = 3688; close = 3690.5;
      } else if (i >= 4 && i <= 8) {
        open = 3691; high = 3696; low = 3690.6; close = 3695.5;
      } else if (i >= 24 && i <= 32) {
        open = 3698; high = 3699.5; low = 3687.5; close = 3692;
      } else if (i >= 33 && i <= 45) {
        open = 3691; high = i === 40 ? 3695.0 : 3692; low = 3685.5; close = 3686.5;
      } else if (i === 46 || i === 47) {
        // Breaks inner m5_inner_flag_decoy (3695.0) first, before reaching m15_bear_swap2 top (3699.5)
        open = 3690; high = 3697.0; low = 3689.5; close = 3696.5;
      } else if (i >= 48 && i <= 51) {
        open = 3696.5; high = 3704.3; low = 3696.0; close = 3703.5;
      } else if (i >= 52 && i <= 54) {
        open = 3702; high = 3703; low = 3693.8; close = 3694.5;
      } else if (i >= 55 && i <= 65) {
        open = 3696; high = 3712.4; low = 3695.5; close = 3710;
      } else if (i >= 66 && i <= 72) {
        open = 3695; high = 3695.5; low = 3691.8; close = 3693.9;
      } else if (i >= 73) {
        open = 3692; high = 3692.5; low = 3678; close = 3680;
      }
      return { timestamp, open, high, low, close, volume: 80 };
    });

    const buildBoxes = (): FlagBoxItem[] => [
      makeBox({
        id: 'm1_ls_root',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        isPreIP: true,
        isLSBull: false,
        rsTags: ['LS'],
        top: 3691.0,
        bottom: 3688.5,
        t1Ms: t0 + 1 * MIN,
        t2Ms: t0 + 2 * MIN,
        topPivotTimeMs: t0 + 1 * MIN,
        bottomPivotTimeMs: t0 + 2 * MIN,
        formationTimeMs: t0 + 2 * MIN,
        confirmationTimeMs: t0 + 3 * MIN,
      }),
      makeBox({
        id: 'm1_rs_bull',
        tf: '1m',
        tfTag: 'M1',
        isBullish: true,
        isBOFlag: true,
        isRSBull: true,
        rsParentBoxId: 'm1_ls_root',
        rsTags: ['RS'],
        top: 3695.2,
        bottom: 3690.5,
        t1Ms: t0 + 3 * MIN,
        t2Ms: t0 + 4 * MIN,
        topPivotTimeMs: t0 + 3 * MIN,
        bottomPivotTimeMs: t0 + 4 * MIN,
        formationTimeMs: t0 + 4 * MIN,
        confirmationTimeMs: t0 + 5 * MIN,
      }),
      makeBox({
        id: 'm15_bear_swap2',
        tf: '15m',
        tfTag: 'M15',
        isBullish: false,
        isPreIP: true,
        isLSBull: false,
        rsTags: ['LS'],
        top: 3699.5,
        bottom: 3687.36,
        t1Ms: t0 + 25 * MIN,
        t2Ms: t0 + 30 * MIN,
        bottomPivotTimeMs: t0 + 25 * MIN,
        topPivotTimeMs: t0 + 30 * MIN,
        formationTimeMs: t0 + 30 * MIN,
        confirmationTimeMs: t0 + 34 * MIN,
      }),
      // Inner M5 ▼ Flag sitting on the right half INSIDE m15_bear_swap2 (not the initial 25m breaker of m1_rs_bull)
      makeBox({
        id: 'm5_inner_flag_decoy',
        tf: '5m',
        tfTag: 'M5',
        isBullish: false,
        top: 3695.0,
        bottom: 3689.5,
        t1Ms: t0 + 38 * MIN,
        t2Ms: t0 + 41 * MIN,
        bottomPivotTimeMs: t0 + 38 * MIN,
        topPivotTimeMs: t0 + 40 * MIN,
        formationTimeMs: t0 + 40 * MIN,
        confirmationTimeMs: t0 + 42 * MIN,
      }),
      // M5 ▲ [3693.8..3704.22] breaking BOTH inner m5_inner_flag_decoy (3695) AND major m15_bear_swap2 (3699.5)
      makeBox({
        id: 'm5_bull_swap3',
        tf: '5m',
        tfTag: 'M5',
        isBullish: true,
        isPreIP: true,
        isLSBull: true,
        isBOFlag: true,
        isRSBull: true,
        rsTags: ['LS', 'RS'],
        top: 3704.22,
        bottom: 3693.8,
        t1Ms: t0 + 50 * MIN,
        t2Ms: t0 + 53 * MIN,
        topPivotTimeMs: t0 + 50 * MIN,
        bottomPivotTimeMs: t0 + 53 * MIN,
        formationTimeMs: t0 + 53 * MIN,
        confirmationTimeMs: t0 + 55 * MIN,
      }),
      // M1 ▼ breaking m5_bull_swap3 downward at bar 66..73 (zero gap from bar 66 break)
      makeBox({
        id: 'm1_bear_swap4',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        top: 3694.0,
        bottom: 3691.8,
        t1Ms: t0 + 66 * MIN,
        t2Ms: t0 + 71 * MIN,
        bottomPivotTimeMs: t0 + 66 * MIN,
        topPivotTimeMs: t0 + 71 * MIN,
        formationTimeMs: t0 + 71 * MIN,
        confirmationTimeMs: t0 + 73 * MIN,
      }),
    ];

    const settings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      enableSwap: true,
      enableLS: true,
      enableRS: true,
    };

    for (const fastSaturated of [false, true]) {
      const boxes = buildBoxes();
      applyForwardExtensionAndSwaps({
        boxes,
        chartCandles: candles,
        chartTf: '1m',
        mtfCandles: { '1m': candles, '5m': candles, '15m': candles },
        settings,
        pipSize: 0.1,
        swapWorkspace: fastSaturated ? {} : undefined,
        fastSaturated,
      });
      buildBoxPassportsAndChains({
        activeBoxes: boxes,
        allComputedBoxes: boxes,
        settings,
        digits: 2,
      });

      const [, m1Rs, m15Bear, m5Decoy, m5Bull, m1BearTail] = boxes;
      expect(m1Rs.swapParentBoxId).toBe('m1_ls_root');
      expect(m15Bear.swapParentBoxId).toBe('m1_rs_bull');
      // M5 ▲ MUST link to major M15 ▼ (NOT to inner m5_inner_flag_decoy!)
      expect(m5Bull.swapParentBoxId).toBe('m15_bear_swap2');
      expect(m5Bull.passport?.swapGeneration).toBe(3);
      expect(m1BearTail.swapParentBoxId).toBe('m5_bull_swap3');
      expect(m1BearTail.passport?.swapGeneration).toBe(4);

      const expectedFullChain = [
        'm1_ls_root',
        'm1_rs_bull',
        'm15_bear_swap2',
        'm5_bull_swap3',
        'm1_bear_swap4',
      ];
      // Ancestors + self only: each node sees the exact prefix that led up to it
      expect(m1Rs.passport?.causalChainBoxIds).toEqual(expectedFullChain.slice(0, 2));
      expect(m15Bear.passport?.causalChainBoxIds).toEqual(expectedFullChain.slice(0, 3));
      expect(m5Bull.passport?.causalChainBoxIds).toEqual(expectedFullChain.slice(0, 4));
      expect(m1BearTail.passport?.causalChainBoxIds).toEqual(expectedFullChain);
      expect(m5Decoy.passport?.causalChainBoxIds).toEqual(['m5_inner_flag_decoy']);
    }
  });

  it('links M5 ▲ Flag whose backward-extended t1Ms spans M1 ▼ breakTimeMs even when M5 pivots complete 18-25m later (with or without inner 1m box)', () => {
    const MIN = 60_000;
    const t0 = 90_000_000;

    const candles: Candle[] = Array.from({ length: 65 }, (_, i) => {
      const timestamp = t0 + i * MIN;
      let open = 3590, high = 3590.8, low = 3589.8, close = 3590.2;
      if (i >= 5 && i <= 18) {
        open = 3587; high = 3589.6; low = 3585.54; close = 3588.0;
      } else if (i >= 19 && i <= 24) {
        open = 3589.0; high = 3591.2; low = 3588.5; close = 3590.8;
      } else if (i === 25) {
        open = 3591.0; high = 3591.85; low = 3590.5; close = 3591.6;
      } else if (i >= 26 && i <= 42) {
        open = 3590.5; high = 3592.1; low = 3589.2; close = 3591.0;
      } else if (i === 43) {
        open = 3591.8; high = 3592.52; low = 3591.2; close = 3592.0;
      } else if (i >= 44 && i <= 50) {
        open = 3590.0; high = 3591.0; low = 3588.10; close = 3588.8;
      } else if (i >= 51) {
        open = 3592.0; high = 3596.5; low = 3591.5; close = 3595.8;
      }
      return { timestamp, open, high, low, close, volume: 70 };
    });

    for (const includeInnerM1 of [false, true]) {
      const boxes: FlagBoxItem[] = [
        makeBox({
          id: 'm1_bear_rs_swap4',
          tf: '1m',
          tfTag: 'M1',
          isBullish: false,
          isBOFlag: true,
          isRSBull: false,
          rsTags: ['RS'],
          top: 3591.55,
          bottom: 3589.67,
          t1Ms: t0 + 1 * MIN,
          t2Ms: t0 + 3 * MIN,
          topPivotTimeMs: t0 + 1 * MIN,
          bottomPivotTimeMs: t0 + 3 * MIN,
          formationTimeMs: t0 + 3 * MIN,
          confirmationTimeMs: t0 + 5 * MIN,
        }),
        ...(includeInnerM1
          ? [
              makeBox({
                id: 'm1_inner_left_of_m5_pivots',
                tf: '1m',
                tfTag: 'M1',
                isBullish: true,
                top: 3591.85,
                bottom: 3589.2,
                t1Ms: t0 + 24 * MIN,
                shapeStartMs: t0 + 24 * MIN,
                t2Ms: t0 + 27 * MIN,
                topPivotTimeMs: t0 + 25 * MIN,
                bottomPivotTimeMs: t0 + 27 * MIN,
                formationTimeMs: t0 + 27 * MIN,
                confirmationTimeMs: t0 + 30 * MIN,
              }),
            ]
          : []),
        makeBox({
          id: 'm5_bull_flag_enclosing',
          tf: '5m',
          tfTag: 'M5',
          isBullish: true,
          top: 3592.52,
          bottom: 3588.10,
          t1Ms: t0 + 20 * MIN,
          shapeStartMs: t0 + 20 * MIN,
          t2Ms: t0 + 50 * MIN,
          topPivotTimeMs: t0 + 43 * MIN,
          bottomPivotTimeMs: t0 + 50 * MIN,
          formationTimeMs: t0 + 50 * MIN,
          confirmationTimeMs: t0 + 53 * MIN,
        }),
      ];

      const settings = {
        ...DEFAULT_FLAGPRO_SETTINGS,
        enableSwap: true,
        enableRS: true,
      };
      applyForwardExtensionAndSwaps({
        boxes,
        chartCandles: candles,
        chartTf: '1m',
        mtfCandles: { '1m': candles, '5m': candles },
        settings,
        pipSize: 0.1,
      });
      buildBoxPassportsAndChains({
        activeBoxes: boxes,
        allComputedBoxes: boxes,
        settings,
        digits: 2,
      });

      const m1Parent = boxes[0];
      const m5Target = boxes[boxes.length - 1];
      expect(m5Target.isSwap).toBe(true);
      expect(m5Target.swapParentBoxId).toBe('m1_bear_rs_swap4');
      expect(m5Target.passport?.causalChainBoxIds).toEqual([
        'm1_bear_rs_swap4',
        'm5_bull_flag_enclosing',
      ]);
      expect(m1Parent.passport?.causalChainBoxIds).toEqual(['m1_bear_rs_swap4']);
    }
  });

  it('records all broken parents in swapParentBoxIds when one Swap breaks both M15 ▲ and M5 ▲, keeping both chains continuous', () => {
    const MIN = 60_000;
    const t0 = 120_000_000;

    // 1m candles:
    // - M15 ▲ [3588.10..3596.00] and M5 ▲ [3588.10..3592.50] both confirmed by bar 15
    // - Bar 25: drops below 3588.10 to 3586.86 (breaks BOTH M15 ▲ and M5 ▲!)
    // - Bar 26..29: bounces to 3589.16 and breaks down to 3582.77 -> confirms M1 ▼ [3586.86..3589.16]
    // - Bar 35..40: rallies above 3589.16 to 3592.0 -> breaks M1 ▼ and confirms M5 ▲ Next [3585.0..3590.0]
    const candles: Candle[] = Array.from({ length: 45 }, (_, i) => {
      const timestamp = t0 + i * MIN;
      let open = 3592, high = 3594, low = 3590, close = 3591;
      if (i === 15) {
        open = 3593; high = 3597; low = 3592; close = 3596.5;
      } else if (i === 25) {
        open = 3589; high = 3589.2; low = 3586.86; close = 3587.2;
      } else if (i >= 26 && i <= 28) {
        open = 3587.5; high = 3589.16; low = 3587.0; close = 3588.5;
      } else if (i >= 29 && i <= 33) {
        open = 3587.0; high = 3587.2; low = 3582.77; close = 3584.0;
      } else if (i >= 34 && i <= 36) {
        open = 3585.0; high = 3590.0; low = 3584.8; close = 3589.5;
      } else if (i >= 37) {
        open = 3589.5; high = 3593.0; low = 3589.0; close = 3592.0;
      }
      return { timestamp, open, high, low, close, volume: 60 };
    });

    const buildBoxes = (): FlagBoxItem[] => [
      makeBox({
        id: 'm15_bull_parent',
        tf: '15m',
        tfTag: 'M15',
        isBullish: true,
        isBOFlag: true,
        isRSBull: true,
        rsTags: ['RS'],
        top: 3596.0,
        bottom: 3588.1,
        t1Ms: t0,
        t2Ms: t0 + 10 * MIN,
        topPivotTimeMs: t0,
        bottomPivotTimeMs: t0 + 10 * MIN,
        formationTimeMs: t0 + 10 * MIN,
        confirmationTimeMs: t0 + 15 * MIN,
      }),
      makeBox({
        id: 'm5_bull_parent',
        tf: '5m',
        tfTag: 'M5',
        isBullish: true,
        isBOFlag: true,
        isRSBull: true,
        rsTags: ['RS'],
        top: 3592.5,
        bottom: 3588.1,
        t1Ms: t0 + 8 * MIN,
        t2Ms: t0 + 13 * MIN,
        topPivotTimeMs: t0 + 8 * MIN,
        bottomPivotTimeMs: t0 + 13 * MIN,
        formationTimeMs: t0 + 13 * MIN,
        confirmationTimeMs: t0 + 15 * MIN,
      }),
      makeBox({
        id: 'm1_bear_shared_swap',
        tf: '1m',
        tfTag: 'M1',
        isBullish: false,
        isBOFlag: true,
        isRSBull: false,
        rsTags: ['RS'],
        top: 3589.16,
        bottom: 3586.86,
        t1Ms: t0 + 25 * MIN,
        t2Ms: t0 + 28 * MIN,
        bottomPivotTimeMs: t0 + 25 * MIN,
        topPivotTimeMs: t0 + 28 * MIN,
        formationTimeMs: t0 + 28 * MIN,
        confirmationTimeMs: t0 + 29 * MIN,
      }),
      makeBox({
        id: 'm5_bull_next_swap',
        tf: '5m',
        tfTag: 'M5',
        isBullish: true,
        top: 3590.0,
        bottom: 3585.0,
        t1Ms: t0 + 34 * MIN,
        t2Ms: t0 + 36 * MIN,
        bottomPivotTimeMs: t0 + 34 * MIN,
        topPivotTimeMs: t0 + 36 * MIN,
        formationTimeMs: t0 + 36 * MIN,
        confirmationTimeMs: t0 + 37 * MIN,
      }),
    ];

    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: true, enableRS: true };
    for (const fastSaturated of [false, true]) {
      const boxes = buildBoxes();
      applyForwardExtensionAndSwaps({
        boxes,
        chartCandles: candles,
        chartTf: '1m',
        mtfCandles: { '1m': candles, '5m': candles, '15m': candles },
        settings,
        pipSize: 0.1,
        swapWorkspace: fastSaturated ? {} : undefined,
        fastSaturated,
      });
      buildBoxPassportsAndChains({
        activeBoxes: boxes,
        allComputedBoxes: boxes,
        settings,
        digits: 2,
      });

      const [m15Bull, m5Bull, m1Bear, m5Next] = boxes;
      // Primary parent remains major M15 ▲ so naming/dashboard stay clean
      expect(m1Bear.swapParentBoxId).toBe('m15_bull_parent');
      // Both broken parents are preserved in swapParentBoxIds
      expect(m1Bear.swapParentBoxIds).toEqual(
        expect.arrayContaining(['m15_bull_parent', 'm5_bull_parent'])
      );
      // Leaf M5 Next resolves the unified chain picking the higher-TF tie-breaker (M15 ▲ -> M1 ▼ -> M5 ▲)
      expect(m5Next.passport?.causalChainBoxIds).toEqual([
        'm15_bull_parent',
        'm1_bear_shared_swap',
        'm5_bull_next_swap',
      ]);
      expect(m15Bull.passport?.causalChainBoxIds).toEqual(['m15_bull_parent']);
      expect(m5Bull.passport?.causalChainBoxIds).toEqual(['m5_bull_parent']);
    }
  });

  it('allows downward H1 ▲ -> M1 ▼ Swap directly on broken edge when no H1/M15/M5 breaker exists, while preferring M5 ▼ if present', () => {
    const MIN = 60_000;
    const H1 = 3_600_000;
    const t0 = 150_000_000;
    const srcH1Bull = makeBox({
      id: 'h1_bull_src',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      top: 3607.0,
      bottom: 3593.5,
      t1Ms: t0,
      t2Ms: t0 + H1,
      bottomPivotTimeMs: t0,
      topPivotTimeMs: t0 + H1,
      formationTimeMs: t0 + H1,
      confirmationTimeMs: t0 + 2 * H1,
    });
    const m1BearOnEdge = makeBox({
      id: 'm1_bear_on_h1_edge',
      tf: '1m',
      tfTag: 'M1',
      isBullish: false,
      top: 3594.0,
      bottom: 3591.66,
      t1Ms: t0 + 4 * H1,
      t2Ms: t0 + 4 * H1 + 3 * MIN,
      bottomPivotTimeMs: t0 + 4 * H1,
      topPivotTimeMs: t0 + 4 * H1 + 3 * MIN,
      formationTimeMs: t0 + 4 * H1 + 3 * MIN,
      confirmationTimeMs: t0 + 4 * H1 + 4 * MIN,
    });
    const m5BearOnEdge = makeBox({
      id: 'm5_bear_on_h1_edge',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 3594.5,
      bottom: 3591.5,
      t1Ms: t0 + 4 * H1,
      t2Ms: t0 + 4 * H1 + 5 * MIN,
      bottomPivotTimeMs: t0 + 4 * H1,
      topPivotTimeMs: t0 + 4 * H1 + 5 * MIN,
      formationTimeMs: t0 + 4 * H1 + 5 * MIN,
      confirmationTimeMs: t0 + 4 * H1 + 10 * MIN,
    });

    // Only M1 ▼ on the broken H1 edge -> M1 ▼ wins!
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcH1Bull, m1BearOnEdge],
        srcIdx: 0,
        srcIsBull: true,
        startSearchMs: srcH1Bull.confirmationTimeMs,
        breakTimeMs: t0 + 4 * H1,
        breakPrice: 3593.5,
        pipSize: 0.1,
      })
    ).toBe(1);

    // When M5 ▼ is also on the broken H1 edge -> M5 ▼ still beats M1 ▼!
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcH1Bull, m1BearOnEdge, m5BearOnEdge],
        srcIdx: 0,
        srcIsBull: true,
        startSearchMs: srcH1Bull.confirmationTimeMs,
        breakTimeMs: t0 + 4 * H1,
        breakPrice: 3593.5,
        pipSize: 0.1,
      })
    ).toBe(2);
  });

  it('prefers earlier edge-straddle M1 ▲ over a later higher non-enclosing M5 ▲ (order-independent)', () => {
    const MIN = 60_000;
    const t0 = 1_700_000_000_000;
    const srcM15Bear = makeBox({
      id: 'src_m15_bear',
      tf: '15m',
      tfTag: 'M15',
      isBullish: false,
      top: 3594.8,
      bottom: 3586.0,
      t1Ms: t0,
      t2Ms: t0 + 15 * MIN,
      topPivotTimeMs: t0,
      bottomPivotTimeMs: t0 + 15 * MIN,
      formationTimeMs: t0 + 15 * MIN,
      confirmationTimeMs: t0 + 30 * MIN,
    });
    const breakTimeMs = t0 + 120 * MIN;
    const m1Early = makeBox({
      id: 'm1_early_on_edge',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      top: 3595.4,
      bottom: 3591.5,
      t1Ms: breakTimeMs,
      t2Ms: breakTimeMs + 4 * MIN,
      topPivotTimeMs: breakTimeMs + 1 * MIN,
      bottomPivotTimeMs: breakTimeMs + 4 * MIN,
      formationTimeMs: breakTimeMs + 4 * MIN,
      confirmationTimeMs: breakTimeMs + 10 * MIN,
    });
    const m5LaterNonEnclosing = makeBox({
      id: 'm5_later_higher',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 3598.5,
      bottom: 3592.3, // strictly above m1Early.bottom (3591.5) -> does NOT enclose m1Early
      t1Ms: breakTimeMs + 10 * MIN,
      t2Ms: breakTimeMs + 22 * MIN,
      topPivotTimeMs: breakTimeMs + 13 * MIN,
      bottomPivotTimeMs: breakTimeMs + 20 * MIN,
      formationTimeMs: breakTimeMs + 20 * MIN,
      confirmationTimeMs: breakTimeMs + 25 * MIN,
    });

    // Regardless of candidate order, m1Early (on the broken edge & formed before m5Later started) wins!
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcM15Bear, m1Early, m5LaterNonEnclosing],
        srcIdx: 0,
        srcIsBull: false,
        startSearchMs: srcM15Bear.confirmationTimeMs,
        breakTimeMs,
        breakPrice: 3594.8,
        pipSize: 0.1,
      })
    ).toBe(1);
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcM15Bear, m5LaterNonEnclosing, m1Early],
        srcIdx: 0,
        srcIsBull: false,
        startSearchMs: srcM15Bear.confirmationTimeMs,
        breakTimeMs,
        breakPrice: 3594.8,
        pipSize: 0.1,
      })
    ).toBe(2);

    // If M5 DOES enclose m1Early (bottom <= m1Early.bottom && top >= m1Early.top), M5 wins as before
    const m5Enclosing = makeBox({
      ...m5LaterNonEnclosing,
      id: 'm5_enclosing',
      bottom: 3591.0,
    });
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcM15Bear, m1Early, m5Enclosing],
        srcIdx: 0,
        srcIsBull: false,
        startSearchMs: srcM15Bear.confirmationTimeMs,
        breakTimeMs,
        breakPrice: 3594.8,
        pipSize: 0.1,
      })
    ).toBe(2);
  });

  it('rejects a late M5 box formed long after an H1 break (on a subsequent leg)', () => {
    const H = 3_600_000;
    const M = 60_000;
    const t0 = 1_700_000_000_000;
    const srcH1Bear = makeBox({
      id: 'h1_bear_src',
      tf: '1h',
      tfTag: 'H1',
      isBullish: false,
      top: 3605,
      bottom: 3588,
      t1Ms: t0,
      topPivotTimeMs: t0,
      bottomPivotTimeMs: t0 + H,
      formationTimeMs: t0 + H,
      confirmationTimeMs: t0 + 2 * H,
    });
    const breakTimeMs = t0 + 3 * H;
    // M5 bullish box formed 90 minutes AFTER the H1 break (on a later swing/leg)
    const lateM5Bull = makeBox({
      id: 'm5_late_bull',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 3614,
      bottom: 3606,
      t1Ms: breakTimeMs + 90 * M,
      bottomPivotTimeMs: breakTimeMs + 90 * M,
      topPivotTimeMs: breakTimeMs + 95 * M,
      formationTimeMs: breakTimeMs + 95 * M,
      confirmationTimeMs: breakTimeMs + 100 * M,
    });
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcH1Bear, lateM5Bull],
        srcIdx: 0,
        srcIsBull: false,
        startSearchMs: srcH1Bear.confirmationTimeMs,
        breakTimeMs,
        breakPrice: 3605,
        pipSize: 0.1,
      })
    ).toBe(-1);
  });

  it('does NOT rewire an inner child Swap to a promoted outer major box that the child never broke', () => {
    const M = 60_000;
    const t0 = 1_700_000_000_000;
    // Bar 5 breaks priorBearRoot upward (2012); bar 15 breaks innerM5Bull downward (2006) while staying strictly INSIDE outerH1Bull [2000..2020]
    const candles: Candle[] = Array.from({ length: 30 }, (_, i) => {
      const timestamp = t0 + i * M;
      let open = 2010;
      let high = 2011;
      let low = 2009;
      let close = 2010;
      if (i === 5) {
        open = 2009; high = 2016; low = 2008.5; close = 2015;
      } else if (i === 15) {
        open = 2012; high = 2013; low = 2005; close = 2006;
      }
      return { timestamp, open, high, low, close, volume: 20 };
    });

    const priorBearRoot = makeBox({
      id: 'prior_bear_root',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 2012,
      bottom: 2007,
      t1Ms: t0,
      t2Ms: t0 + 2 * M,
      topPivotTimeMs: t0,
      bottomPivotTimeMs: t0 + 2 * M,
      formationTimeMs: t0 + 2 * M,
      confirmationTimeMs: t0 + 3 * M,
    });
    const innerM5Bull = makeBox({
      id: 'inner_m5_bull',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 2015,
      bottom: 2008,
      t1Ms: t0 + 4 * M,
      t2Ms: t0 + 6 * M,
      bottomPivotTimeMs: t0 + 4 * M,
      topPivotTimeMs: t0 + 6 * M,
      formationTimeMs: t0 + 6 * M,
      confirmationTimeMs: t0 + 7 * M,
    });
    const outerH1Bull = makeBox({
      id: 'outer_h1_bull',
      tf: '1h',
      tfTag: 'H1',
      isBullish: true,
      top: 2020,
      bottom: 2000,
      t1Ms: t0 + 4 * M,
      t2Ms: t0 + 8 * M,
      bottomPivotTimeMs: t0 + 4 * M,
      topPivotTimeMs: t0 + 8 * M,
      formationTimeMs: t0 + 8 * M,
      confirmationTimeMs: t0 + 9 * M,
    });
    // M15 ▼ completely inside outerH1Bull [2000..2020]: breaks innerM5Bull bottom (2008) at bar 15, NEVER breaks outerH1Bull bottom (2000)
    const innerM15Bear = makeBox({
      id: 'inner_m15_bear',
      tf: '15m',
      tfTag: 'M15',
      isBullish: false,
      top: 2013,
      bottom: 2005,
      t1Ms: t0 + 14 * M,
      t2Ms: t0 + 16 * M,
      topPivotTimeMs: t0 + 14 * M,
      bottomPivotTimeMs: t0 + 16 * M,
      formationTimeMs: t0 + 16 * M,
      confirmationTimeMs: t0 + 17 * M,
    });

    const boxes = [priorBearRoot, innerM5Bull, outerH1Bull, innerM15Bear];
    applyForwardExtensionAndSwaps({
      boxes,
      chartCandles: candles,
      chartTf: '1m',
      mtfCandles: { '1m': candles, '5m': candles, '15m': candles, '1h': candles },
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: true },
      pipSize: 0.1,
    });

    // outerH1Bull received the promoted Swap from innerM5Bull
    expect(outerH1Bull.isSwap).toBe(true);
    expect(outerH1Bull.swapParentBoxId).toBe('prior_bear_root');
    // innerM15Bear broke innerM5Bull, NOT outerH1Bull -> must NEVER be rewired to outerH1Bull!
    expect(innerM15Bear.isSwap).toBe(true);
    expect(innerM15Bear.swapParentBoxId).toBe('inner_m5_bull');
    expect(innerM15Bear.swapParentBoxIds ?? []).not.toContain('outer_h1_bull');
  });

  it('prefers a same-TF enclosing ABC box over a tiny earlier M1 box that it engulfed on the same break', () => {
    const M = 60_000;
    const t0 = 1_700_000_000_000;
    const srcM5Bear = makeBox({
      id: 'm5_bear_src',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      top: 3601,
      bottom: 3598,
      t1Ms: t0,
      t2Ms: t0 + 5 * M,
      topPivotTimeMs: t0,
      bottomPivotTimeMs: t0 + 5 * M,
      formationTimeMs: t0 + 5 * M,
      confirmationTimeMs: t0 + 6 * M,
    });
    const breakTimeMs = t0 + 10 * M;
    const tinyM1Early = makeBox({
      id: 'm1_tiny_engulfed',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      top: 3602,
      bottom: 3599,
      t1Ms: breakTimeMs,
      t2Ms: breakTimeMs + 2 * M,
      topPivotTimeMs: breakTimeMs,
      bottomPivotTimeMs: breakTimeMs + 2 * M,
      formationTimeMs: breakTimeMs + 2 * M,
      confirmationTimeMs: breakTimeMs + 3 * M,
      isMitigated: true,
      mitigationTimeMs: breakTimeMs + 6 * M,
    });
    const abcM1Enclosing = makeBox({
      id: 'm1_abc_enclosing',
      tf: '1m',
      tfTag: 'M1',
      isBullish: true,
      top: 3603,
      bottom: 3596,
      t1Ms: breakTimeMs + 3 * M,
      t2Ms: breakTimeMs + 8 * M,
      topPivotTimeMs: breakTimeMs + 3 * M,
      bottomPivotTimeMs: breakTimeMs + 8 * M,
      formationTimeMs: breakTimeMs + 8 * M,
      confirmationTimeMs: breakTimeMs + 10 * M,
    });

    expect(
      findBestSwapCandidateIndex({
        boxes: [srcM5Bear, tinyM1Early, abcM1Enclosing],
        srcIdx: 0,
        srcIsBull: false,
        startSearchMs: srcM5Bear.confirmationTimeMs,
        breakTimeMs,
        breakPrice: 3601,
        pipSize: 0.1,
      })
    ).toBe(2);
    expect(
      findBestSwapCandidateIndex({
        boxes: [srcM5Bear, abcM1Enclosing, tinyM1Early],
        srcIdx: 0,
        srcIsBull: false,
        startSearchMs: srcM5Bear.confirmationTimeMs,
        breakTimeMs,
        breakPrice: 3601,
        pipSize: 0.1,
      })
    ).toBe(1);
  });

  it('rejects a bullish post-break box formed on the reverse down-leg BELOW a prior upward spike peak', () => {
    const M = 60_000;
    const t0 = 1_700_000_000_000;
    // Orange H1 ▼ [3600..3610] breaks UP at bar 5 (high=3613), spikes to 3622 at bar 7,
    // then reverses DOWNWARD and forms yellow M5 ▲ [3611..3615] on the down-leg at bars 10..14.
    const candles: Candle[] = Array.from({ length: 25 }, (_, i) => {
      const timestamp = t0 + i * M;
      let open = 3605, high = 3607, low = 3603, close = 3605;
      if (i === 4) { open = 3602; high = 3603; low = 3596; close = 3598; }
      else if (i === 5) { open = 3608; high = 3613; low = 3607; close = 3612; }
      else if (i === 7) { open = 3612; high = 3622; low = 3611; close = 3618; }
      else if (i >= 8 && i <= 14) { open = 3614; high = 3615; low = 3611; close = 3613; }
      else if (i >= 15) { open = 3612; high = 3613; low = 3598; close = 3600; }
      return { timestamp, open, high, low, close, volume: 20 };
    });

    const orangeH1Bear = makeBox({
      id: 'orange_h1_bear',
      tf: '1h',
      tfTag: 'H1',
      isBullish: false,
      top: 3610,
      bottom: 3600,
      t1Ms: t0,
      t2Ms: t0 + 3 * M,
      topPivotTimeMs: t0,
      bottomPivotTimeMs: t0 + 3 * M,
      formationTimeMs: t0 + 3 * M,
      confirmationTimeMs: t0 + 4 * M,
    });
    const yellowM5OnDownLeg = makeBox({
      id: 'yellow_m5_downleg',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      top: 3615,
      bottom: 3610,
      t1Ms: t0 + 10 * M,
      t2Ms: t0 + 14 * M,
      topPivotTimeMs: t0 + 10 * M,
      bottomPivotTimeMs: t0 + 14 * M,
      formationTimeMs: t0 + 14 * M,
      confirmationTimeMs: t0 + 15 * M,
    });

    const boxes = [orangeH1Bear, yellowM5OnDownLeg];
    applyForwardExtensionAndSwaps({
      boxes,
      chartCandles: candles,
      chartTf: '1m',
      mtfCandles: { '1m': candles, '5m': candles, '1h': candles },
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, enableSwap: true },
      pipSize: 0.1,
    });

    expect(orangeH1Bear.isMitigated).toBe(true);
    expect(orangeH1Bear.mitigationTimeMs).toBe(t0 + 5 * M);
    expect(yellowM5OnDownLeg.isSwap).toBe(false);
    expect(yellowM5OnDownLeg.swapParentBoxId).toBeUndefined();
  });

});
