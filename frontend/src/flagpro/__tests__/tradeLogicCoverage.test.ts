import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { simulateSingleNodeTrade } from '../engine/singleNodeSim';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem } from '../types';

function makeSimpleBox(overrides: Partial<FlagBoxItem> = {}): FlagBoxItem {
  const baseTs = 1_700_000_000_000;
  return {
    id: 'test_box_1',
    tf: '5m',
    tfTag: 'M5',
    boxName: 'M5_Test',
    swingIdx: 1,
    isBullish: true,
    top: 2010,
    bottom: 2005,
    topPivotTimeMs: baseTs + 300_000,
    bottomPivotTimeMs: baseTs + 600_000,
    t1Ms: baseTs,
    t2Ms: baseTs + 3_000_000,
    formationTimeMs: baseTs + 600_000,
    confirmationTimeMs: baseTs + 900_000,
    isMitigated: false,
    baseColor: '#00e676',
    baseWidth: 1,
    baseStyle: 'solid',
    isOInner: false,
    isOInnerBull: false,
    originSourceTfTag: '',
    isPreIP: false,
    isLSBull: false,
    lsSourceTfTag: '',
    targetIPTimeMs: 0,
    targetIPIsHigh: false,
    isBOFlag: false,
    isRSBull: false,
    rsTags: [],
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    hasTradeEntered: false,
    passesRoleFilter: true,
    conciseRoleTag: 'Flag-BU',
    fullChainRoleTag: 'Flag-BU',
    displayLabel: 'M5 BU',
    nodeTypeKey: 'M5 BU',
    drawColor: '#00e676',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    ...overrides,
  };
}

describe('F-02 trade-logic coverage gaps', () => {
  it('limit entry fills at the box edge even when the fill candle gaps past it (BUY open above entry)', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const box = makeSimpleBox(); // top=2010, bottom=2005, confirms at i=3

    const series: Candle[] = [
      { timestamp: baseTs, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 3 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 4 * step, open: 2010, high: 2016, low: 2009.5, close: 2015, volume: 100 }, // departs (high >= 2010.75)
      // Gap-up candle: opens 2012 (past the 2010 limit), low taps 2010 -> fills at the edge, not at 2012
      { timestamp: baseTs + 5 * step, open: 2012, high: 2013, low: 2010, close: 2011, volume: 100 },
      { timestamp: baseTs + 6 * step, open: 2011, high: 2012, low: 2010.5, close: 2011, volume: 100 },
    ];

    const trade = simulateSingleNodeTrade({
      box,
      isBuy: true,
      originAnchorPrice: 0,
      entrySeries: series,
      exitSeries: series,
      atrSeries: series,
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
      spreadPriceOverride: 0,
    });

    expect(trade).not.toBeNull();
    expect(trade!.entryTimeMs).toBe(baseTs + 5 * step);
    expect(trade!.entryPrice).toBe(2010);
  });

  it('SELL entry-candle MAE includes the spread on the adverse high (high + spread)', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const box = makeSimpleBox({ isBullish: false }); // SELL entry 2005, SL 2011, risk 6

    const series: Candle[] = [
      { timestamp: baseTs, open: 2012, high: 2013.5, low: 2011, close: 2012, volume: 100 },
      { timestamp: baseTs + step, open: 2012, high: 2013.5, low: 2011, close: 2012, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 2012, high: 2013.5, low: 2011, close: 2012, volume: 100 },
      { timestamp: baseTs + 3 * step, open: 2012, high: 2013.5, low: 2011, close: 2012, volume: 100 },
      { timestamp: baseTs + 4 * step, open: 2010, high: 2010, low: 2004, close: 2005, volume: 100 }, // departs (low <= 2004.25), high stays at box.top
      // entry candle: high 2009; with spread 1.0 adverse extreme is 2010 -> maeR = 5/6
      { timestamp: baseTs + 5 * step, open: 2005, high: 2009, low: 2005, close: 2006, volume: 100 },
      { timestamp: baseTs + 6 * step, open: 2006, high: 2006.5, low: 2000, close: 2001, volume: 100 },
    ];

    const trade = simulateSingleNodeTrade({
      box,
      isBuy: false,
      originAnchorPrice: 0,
      entrySeries: series,
      exitSeries: series,
      atrSeries: series,
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'fixed_pips' as const, slFixedPips: 10 },
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
      spreadPriceOverride: 1.0,
    });

    expect(trade).not.toBeNull();
    expect(trade!.entryPrice).toBe(2005);
    const out = trade!.slModes.fixed_pips;
    const risk = trade!.slPrice - trade!.entryPrice;
    expect(risk).toBeGreaterThan(0);
    expect(out.maeR).toBeCloseTo((2009 + 1.0 - 2005) / risk, 3);
    expect(out.maeR).toBeGreaterThan(4 / risk); // spread widens the adverse extreme past the raw high
  });
});
