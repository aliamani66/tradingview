import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { simulateSingleModeLifecycle, simulateSingleNodeTrade } from '../engine/singleNodeSim';
import { advanceEnteredTrade } from '../engine/tradeSimulator';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  SimulatedTradeSetup,
} from '../types';
import goldenOrigin from './fixtures/golden/trades-origin.json';
import goldenPassport from './fixtures/golden/trades-passport.json';
import goldenVisibleRoles from './fixtures/golden/trades-visible-roles.json';
import { runPassportPipeline, runVisibleRolesPipeline } from './fixtures/legacyPipelines';
import { buildOriginScenario, runScenarioAt } from './fixtures/originScenario';

function stripPassport(trades: SimulatedTradeSetup[]) {
  return trades.map(({ passport: _p, slModes, ...rest }) => {
    const cleanSlModes = Object.fromEntries(
      Object.entries(slModes).map(([mode, out]) => {
        const {
          maeR: _maeR,
          maeTimeMs: _maeTimeMs,
          scaleOutClosed: _sc,
          scaleOutExitTimeMs: _se,
          scaleOutMaeR: _sm,
          beOnlyHitTP: _bh,
          beOnlyClosed: _bc,
          beOnlyExitTimeMs: _be,
          beOnlyMaeR: _bm,
          tpTimes: _tt,
          maeBeforeTp: _mbt,
          stoppedOut: _so,
          ...legacyOut
        } = out;
        return [mode, legacyOut];
      })
    );
    return { ...rest, slModes: cleanSlModes };
  });
}

function runOriginWithMicroBoxes() {
  const s = buildOriginScenario({ mouthAtBreak: true });
  const d = DEFAULT_FLAGPRO_SETTINGS;
  return runScenarioAt(s, s.tEnd, {
    timeframes: {
      ...d.timeframes,
      '4h': { ...d.timeframes['4h'], useAsIndepPivot: true },
      '15m': { ...d.timeframes['15m'], showBoxes: true },
      '5m': { ...d.timeframes['5m'], showBoxes: true },
      '1m': { ...d.timeframes['1m'], showBoxes: true },
    },
  });
}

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

describe('singleNodeSim shared trade logic', () => {
  it('golden: live simulator output is byte-identical after the extraction', () => {
    expect(stripPassport(runVisibleRolesPipeline().allEvaluatedTrades)).toEqual(
      goldenVisibleRoles,
    );
    expect(stripPassport(runPassportPipeline().allEvaluatedTrades)).toEqual(
      goldenPassport,
    );
    expect(stripPassport(runOriginWithMicroBoxes().allEvaluatedTrades)).toEqual(
      goldenOrigin,
    );
  });

  it('searchStartTimeMs delays the entry scan', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000; // 5m
    const box = makeSimpleBox();
    const series: Candle[] = [];
    for (let i = 0; i < 30; i++) {
      const ts = baseTs + i * step;
      // Confirm at i=3, depart at i=4, first pullback touch at i=6, second pullback at i=20
      let open = 2008;
      let high = 2009;
      let low = 2006;
      let close = 2008;
      if (i === 4) {
        open = 2010;
        high = 2016;
        low = 2009.5;
        close = 2015;
      } else if (i === 5) {
        open = 2015;
        high = 2017;
        low = 2012;
        close = 2014;
      } else if (i === 6) {
        open = 2014;
        high = 2014.5;
        low = 2009.5; // touches 2010 entry
        close = 2012;
      } else if (i >= 7 && i < 18) {
        open = 2013;
        high = 2016;
        low = 2011.5;
        close = 2014;
      } else if (i === 18) {
        open = 2014;
        high = 2018;
        low = 2013;
        close = 2017;
      } else if (i === 19) {
        open = 2017;
        high = 2018;
        low = 2012;
        close = 2016;
      } else if (i === 20) {
        open = 2016;
        high = 2016.5;
        low = 2009.6; // second pullback touch
        close = 2013;
      } else if (i > 20) {
        open = 2014;
        high = 2025;
        low = 2012;
        close = 2022;
      }
      series.push({ timestamp: ts, open, high, low, close, volume: 100 });
    }

    const first = simulateSingleNodeTrade({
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
    expect(first).not.toBeNull();
    const tE = first!.entryTimeMs;
    expect(tE).toBe(baseTs + 6 * step);

    const delayed = simulateSingleNodeTrade({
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
      searchStartTimeMs: tE + 10 * step,
      spreadPriceOverride: 0,
    });
    expect(delayed).not.toBeNull();
    expect(delayed!.entryTimeMs).toBeGreaterThan(tE);
    expect(delayed!.entryTimeMs).toBe(baseTs + 20 * step);
  });

  it('searchEndTimeMs blocks a later entry', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const box = makeSimpleBox();
    const series: Candle[] = [];
    for (let i = 0; i < 12; i++) {
      const ts = baseTs + i * step;
      if (i === 4) {
        series.push({ timestamp: ts, open: 2010, high: 2016, low: 2010, close: 2015, volume: 100 });
      } else if (i === 5) {
        series.push({ timestamp: ts, open: 2015, high: 2016, low: 2012, close: 2015, volume: 100 });
      } else if (i === 6) {
        series.push({ timestamp: ts, open: 2015, high: 2015, low: 2009.5, close: 2012, volume: 100 });
      } else if (i > 6) {
        series.push({ timestamp: ts, open: 2012, high: 2015, low: 2011, close: 2014, volume: 100 });
      } else {
        series.push({ timestamp: ts, open: 2008, high: 2009.5, low: 2006, close: 2008.5, volume: 100 });
      }
    }
    const tE = baseTs + 6 * step;

    const blocked = simulateSingleNodeTrade({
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
      searchEndTimeMs: tE,
      spreadPriceOverride: 0,
    });
    expect(blocked).toBeNull();

    const allowed = simulateSingleNodeTrade({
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
      searchEndTimeMs: tE + 1,
      spreadPriceOverride: 0,
    });
    expect(allowed).not.toBeNull();
    expect(allowed!.entryTimeMs).toBe(tE);
  });

  it('spreadPriceOverride replaces candle spread and the setting', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const box = makeSimpleBox(); // buy entry = 2010
    const settings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      estimatedSpreadPips: 50, // 5.0 price units
    };

    // Bar 5 has low = 2011.0 (does NOT touch 2010 with 0 spread, WOULD touch with 500pt spread!)
    // Bar 7 has low = 2010.0 (touches 2010 with 0 spread)
    const series: Candle[] = [];
    for (let i = 0; i < 12; i++) {
      const ts = baseTs + i * step;
      if (i === 4) {
        series.push({ timestamp: ts, open: 2011, high: 2018, low: 2011, close: 2017, volume: 100, spread: 500 });
      } else if (i === 5 || i === 6) {
        series.push({ timestamp: ts, open: 2017, high: 2017, low: 2011.0, close: 2015, volume: 100, spread: 500 });
      } else if (i === 7) {
        series.push({ timestamp: ts, open: 2015, high: 2015, low: 2010.0, close: 2013, volume: 100, spread: 500 });
      } else if (i > 7) {
        series.push({ timestamp: ts, open: 2013, high: 2016, low: 2012.0, close: 2015, volume: 100, spread: 500 });
      } else {
        series.push({ timestamp: ts, open: 2008, high: 2009.5, low: 2006, close: 2008.5, volume: 100, spread: 500 });
      }
    }

    const trade = simulateSingleNodeTrade({
      box,
      isBuy: true,
      originAnchorPrice: 0,
      entrySeries: series,
      exitSeries: series,
      atrSeries: series,
      settings,
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
      spreadPriceOverride: 0,
    });
    expect(trade).not.toBeNull();
    expect(trade!.entryTimeMs).toBe(baseTs + 7 * step);
    expect(trade!.spreadPips).toBe(0);
  });

  it('waiting limits count from the search start', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const box = makeSimpleBox(); // confirms at i=3
    const series: Candle[] = [];

    // 100 bars after confirmation (well past 40-bar & 60-bar limits from confirmTimeMs),
    // price departs at i=102 and pulls back at i=104
    for (let i = 0; i < 110; i++) {
      const ts = baseTs + i * step;
      if (i === 102) {
        series.push({ timestamp: ts, open: 2010, high: 2018, low: 2009.5, close: 2016, volume: 100 });
      } else if (i === 103) {
        series.push({ timestamp: ts, open: 2016, high: 2017, low: 2012, close: 2016, volume: 100 });
      } else if (i === 104) {
        series.push({ timestamp: ts, open: 2016, high: 2016, low: 2009.8, close: 2013, volume: 100 });
      } else if (i > 104) {
        series.push({ timestamp: ts, open: 2013, high: 2016, low: 2012, close: 2015, volume: 100 });
      } else {
        series.push({ timestamp: ts, open: 2008, high: 2009.5, low: 2006.5, close: 2008, volume: 100 });
      }
    }

    // Without searchStartTimeMs, the 40-bar / 60-bar limit expires long before i=102
    const withoutSearchStart = simulateSingleNodeTrade({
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
    expect(withoutSearchStart).toBeNull();

    // With searchStartTimeMs at i=100, departure at i=102 and pullback at i=104 succeed!
    const withSearchStart = simulateSingleNodeTrade({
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
      searchStartTimeMs: baseTs + 100 * step,
      spreadPriceOverride: 0,
    });
    expect(withSearchStart).not.toBeNull();
    expect(withSearchStart!.entryTimeMs).toBe(baseTs + 104 * step);
  });

  it('marks standardR = -1 and stoppedOut = true when BUY hits TP2 then stops out before TP4', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const exitSeries: Candle[] = [
      { timestamp: baseTs, open: 2010, high: 2011, low: 2010, close: 2010, volume: 100 },
      { timestamp: baseTs + step, open: 2010, high: 2021, low: 2010.5, close: 2020, volume: 100 }, // hits TP1(2015) & TP2(2020), not TP4(2030)
      { timestamp: baseTs + 2 * step, open: 2020, high: 2020, low: 2004, close: 2005, volume: 100 }, // hits SL(2005)
    ];

    const { outcome } = simulateSingleModeLifecycle({
      mode: 'atr_buffer',
      isBuy: true,
      entryPrice: 2010,
      slPrice: 2005,
      risk: 5,
      riskPips: 50,
      exitSeries,
      exitStartIdx: 1,
      pointSize: 0.01,
      fallbackSpread: 0,
      spreadPriceOverride: 0,
    });

    expect(outcome.hitTP).toBe(2);
    expect(outcome.isClosed).toBe(true);
    expect(outcome.stoppedOut).toBe(true);
    expect(outcome.standardR).toBe(-1);
  });

  it('didDepart requires high >= minDeparturePrice and ignores close 0.02 above box.top', () => {
    const baseTs = 1_700_000_000_000;
    const step = 60_000; // 1m
    const box = makeSimpleBox({
      tf: '1m',
      tfTag: 'M1',
      top: 2010,
      bottom: 2005, // height = 5 -> minDeparturePrice = 2010.75
      t1Ms: baseTs,
      t2Ms: baseTs + 10 * step,
      formationTimeMs: baseTs + 2 * step,
      confirmationTimeMs: baseTs + 3 * step,
    });

    const series: Candle[] = [
      { timestamp: baseTs, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 3 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      // Close is 0.02 above box.top (2010.02), but high (2010.2) < minDeparturePrice (2010.75) -> must NOT depart!
      { timestamp: baseTs + 4 * step, open: 2009.5, high: 2010.2, low: 2009, close: 2010.02, volume: 100 },
      // Pulls back to entry (2010) at i=5; must NOT enter because no real departure happened yet
      { timestamp: baseTs + 5 * step, open: 2010.02, high: 2010.3, low: 2009.8, close: 2009.9, volume: 100 },
      { timestamp: baseTs + 6 * step, open: 2009.9, high: 2010.1, low: 2009.5, close: 2009.8, volume: 100 },
    ];

    const noTrade = simulateSingleNodeTrade({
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
    expect(noTrade).toBeNull();
  });

  it('closes immediately at -1R on the entry candle when entry candle also breaks activeSlPrice', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000; // 5m
    const box = makeSimpleBox(); // top=2010, bottom=2005, confirms at i=3
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'fixed_pips' as const, slFixedPips: 10 }; // activeSlPrice = 2004

    const series: Candle[] = [
      { timestamp: baseTs, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 3 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 4 * step, open: 2010, high: 2016, low: 2009.5, close: 2015, volume: 100 }, // departs
      // Sharp spike bar: touches entryPrice (2010) AND breaks activeSlPrice (2004)!
      { timestamp: baseTs + 5 * step, open: 2015, high: 2015, low: 2002, close: 2012, volume: 100 },
      // Subsequent candles rally past TP4
      { timestamp: baseTs + 6 * step, open: 2012, high: 2060, low: 2012, close: 2055, volume: 100 },
      { timestamp: baseTs + 7 * step, open: 2055, high: 2070, low: 2050, close: 2065, volume: 100 },
    ];

    const trade = simulateSingleNodeTrade({
      box,
      isBuy: true,
      originAnchorPrice: 0,
      entrySeries: series,
      exitSeries: series,
      atrSeries: series,
      settings,
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
      spreadPriceOverride: 0,
    });

    expect(trade).not.toBeNull();
    expect(trade!.entryTimeMs).toBe(baseTs + 5 * step);
    expect(trade!.hitTP).toBe(0);
    expect(trade!.isClosed).toBe(true);
    expect(trade!.exitTimeMs).toBe(trade!.entryTimeMs);
    expect(trade!.scaleOutAvgR).toBe(-1);
    expect(trade!.realizedR).toBe(-1);
  });

  it('tracks TP1..TP6 (1R,2R,3R,4R,6R,10R), 6-step weighted scale-out R, trailing SL at TP4, and mfeR', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    // entry=2010, sl=2005 -> risk=5:
    // TP1=2015, TP2=2020, TP3=2025, TP4=2030, TP5=2040, TP6=2060
    const fullRunSeries: Candle[] = [
      { timestamp: baseTs, open: 2010, high: 2012, low: 2009, close: 2011, volume: 100 },
      { timestamp: baseTs + step, open: 2011, high: 2042, low: 2031, close: 2040, volume: 100 }, // hits TP1..TP5 (mfeR = 6.4); low stays above the moved stop (TP4 = 2030)
      { timestamp: baseTs + 2 * step, open: 2040, high: 2065, low: 2039, close: 2060, volume: 100 }, // hits TP6 (10R, mfeR = 11.0)
    ];

    const fullRes = simulateSingleModeLifecycle({
      mode: 'atr_buffer',
      isBuy: true,
      entryPrice: 2010,
      slPrice: 2005,
      risk: 5,
      riskPips: 50,
      exitSeries: fullRunSeries,
      exitStartIdx: 1,
      pointSize: 0.01,
      fallbackSpread: 0,
      spreadPriceOverride: 0,
    });
    expect(fullRes.outcome.hitTP).toBe(6);
    expect(fullRes.outcome.isClosed).toBe(true);
    expect(fullRes.outcome.standardR).toBe(10);
    expect(fullRes.outcome.scaleOutHitTP).toBe(6);
    expect(fullRes.outcome.scaleOutAvgR).toBe(4.33);
    expect(fullRes.outcome.outcomeLabel).toBe('Win_1:10');
    expect(fullRes.outcome.mfeR).toBe(11);
    expect(fullRes.tpTimes[4]).toBe(baseTs + step);
    expect(fullRes.tpTimes[5]).toBe(baseTs + 2 * step);

    // Hit TP5 (2040); the candle's low (2010.5) dips below the trailing SL locked at TP4 (2030),
    // so the scale-out track exits on that same candle (E-06 pessimistic stop check)
    const tp5TrailSeries: Candle[] = [
      { timestamp: baseTs, open: 2010, high: 2012, low: 2009, close: 2011, volume: 100 },
      { timestamp: baseTs + step, open: 2011, high: 2042, low: 2010.5, close: 2038, volume: 100 }, // hits TP1..TP5, trailing SL -> TP4 (2030), low 2010.5 pierces it -> exit
      { timestamp: baseTs + 2 * step, open: 2038, high: 2039, low: 2029, close: 2031, volume: 100 }, // (only the fixed/open tracks would reach this bar)
    ];

    const trailRes = simulateSingleModeLifecycle({
      mode: 'atr_buffer',
      isBuy: true,
      entryPrice: 2010,
      slPrice: 2005,
      risk: 5,
      riskPips: 50,
      exitSeries: tp5TrailSeries,
      exitStartIdx: 1,
      pointSize: 0.01,
      fallbackSpread: 0,
      spreadPriceOverride: 0,
    });
    expect(trailRes.outcome.hitTP).toBe(5);
    expect(trailRes.outcome.isClosed).toBe(false); // fixed SL (2005) not hit and TP6 (2060) not hit
    expect(trailRes.outcome.scaleOutHitTP).toBe(5);
    expect(trailRes.outcome.scaleOutClosed).toBe(true);
    expect(trailRes.outcome.scaleOutAvgR).toBe(3.33);
    expect(trailRes.outcome.scaleOutExitTimeMs).toBe(baseTs + step); // E-06: pierced trailing stop on the TP5 candle itself
    expect(trailRes.outcome.mfeR).toBe(6.4);

    // Zero-wick green breakout marubozu hitting TP1 & TP2: the candle's low (2010) touches the
    // trailing SL moved to TP1 (2015) on that same candle -> pessimistic stop exit (E-06).
    const marubozuSeries: Candle[] = [
      { timestamp: baseTs, open: 2010, high: 2010, low: 2010, close: 2010, volume: 100 },
      { timestamp: baseTs + step, open: 2010, high: 2021, low: 2010, close: 2021, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 2021, high: 2061, low: 2021, close: 2060, volume: 100 },
    ];
    const marubozuRes = simulateSingleModeLifecycle({
      mode: 'atr_buffer',
      isBuy: true,
      entryPrice: 2010,
      slPrice: 2005,
      risk: 5,
      riskPips: 50,
      exitSeries: marubozuSeries,
      exitStartIdx: 1,
      pointSize: 0.01,
      fallbackSpread: 0,
      spreadPriceOverride: 0,
    });
    expect(marubozuRes.outcome.scaleOutHitTP).toBe(2);
    expect(marubozuRes.outcome.scaleOutClosed).toBe(true);
    expect(marubozuRes.outcome.scaleOutExitTimeMs).toBe(baseTs + step);
    expect(marubozuRes.outcome.scaleOutAvgR).toBe(1.17); // (1 + 2 + 4*1) / 6 (equal 1/6 tranches)
  });

  describe('S-06: fixed track maeR is 1 whenever the stop is hit', () => {
    it('BUY: stop after TP1 still reports maeR = 1', () => {
      const baseTs = 1_700_000_000_000;
      const step = 300_000;
      const exitSeries: Candle[] = [
        { timestamp: baseTs, open: 2010, high: 2011, low: 2010, close: 2010, volume: 100 },
        { timestamp: baseTs + step, open: 2010, high: 2016, low: 2009, close: 2015, volume: 100 }, // TP1, adverse 0.2R
        { timestamp: baseTs + 2 * step, open: 2015, high: 2015, low: 2004, close: 2005, volume: 100 }, // stop
      ];
      const { outcome } = simulateSingleModeLifecycle({
        mode: 'atr_buffer',
        isBuy: true,
        entryPrice: 2010,
        slPrice: 2005,
        risk: 5,
        riskPips: 50,
        exitSeries,
        exitStartIdx: 1,
        pointSize: 0.01,
        fallbackSpread: 0,
        spreadPriceOverride: 0,
      });
      expect(outcome.hitTP).toBe(1);
      expect(outcome.stoppedOut).toBe(true);
      expect(outcome.maeR).toBe(1);
      expect(outcome.maeTimeMs).toBe(baseTs + 2 * step);
    });

    it('SELL: stop after TP1 still reports maeR = 1', () => {
      const baseTs = 1_700_000_000_000;
      const step = 300_000;
      const exitSeries: Candle[] = [
        { timestamp: baseTs, open: 2010, high: 2010, low: 2009, close: 2010, volume: 100 },
        { timestamp: baseTs + step, open: 2010, high: 2011, low: 2004, close: 2005, volume: 100 }, // TP1, adverse 0.2R
        { timestamp: baseTs + 2 * step, open: 2005, high: 2016, low: 2005, close: 2015, volume: 100 }, // stop
      ];
      const { outcome } = simulateSingleModeLifecycle({
        mode: 'atr_buffer',
        isBuy: false,
        entryPrice: 2010,
        slPrice: 2015,
        risk: 5,
        riskPips: 50,
        exitSeries,
        exitStartIdx: 1,
        pointSize: 0.01,
        fallbackSpread: 0,
        spreadPriceOverride: 0,
      });
      expect(outcome.hitTP).toBe(1);
      expect(outcome.stoppedOut).toBe(true);
      expect(outcome.maeR).toBe(1);
      expect(outcome.maeTimeMs).toBe(baseTs + 2 * step);
    });
  });

  describe('S-03: a stop moved by a TP is checked on the same candle (pessimistic)', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const common = {
      mode: 'atr_buffer' as const,
      riskPips: 50,
      exitStartIdx: 1,
      pointSize: 0.01,
      fallbackSpread: 0,
      spreadPriceOverride: 0,
    };

    // BUY entry 100, SL 95 (risk 5): TP1 = 105, TP6 = 150.
    const buySeries: Candle[] = [
      { timestamp: baseTs, open: 100, high: 101, low: 100, close: 100, volume: 100 },
      { timestamp: baseTs + step, open: 100, high: 105.5, low: 99, close: 105, volume: 100 }, // TP1 and back through entry
      { timestamp: baseTs + 2 * step, open: 105, high: 151, low: 105, close: 150, volume: 100 },
    ];
    // SELL mirror: entry 100, SL 105, TP1 = 95, TP6 = 50.
    const sellSeries: Candle[] = [
      { timestamp: baseTs, open: 100, high: 100, low: 99, close: 100, volume: 100 },
      { timestamp: baseTs + step, open: 100, high: 101, low: 94.5, close: 95, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 95, high: 95, low: 49, close: 50, volume: 100 },
    ];

    it('BUY: be_only and scale_out exit at entry on the TP1 candle, fixed is unchanged', () => {
      const { outcome } = simulateSingleModeLifecycle({
        ...common,
        isBuy: true,
        entryPrice: 100,
        slPrice: 95,
        risk: 5,
        exitSeries: buySeries,
      });
      expect(outcome.beOnlyHitTP).toBe(1);
      expect(outcome.beOnlyClosed).toBe(true);
      expect(outcome.beOnlyExitTimeMs).toBe(baseTs + step);
      expect(outcome.scaleOutHitTP).toBe(1);
      expect(outcome.scaleOutClosed).toBe(true);
      expect(outcome.scaleOutExitTimeMs).toBe(baseTs + step);
      expect(outcome.hitTP).toBe(6); // fixed track: stop never moves
      expect(outcome.stoppedOut).toBe(false);
    });

    it('SELL: be_only and scale_out exit at entry on the TP1 candle, fixed is unchanged', () => {
      const { outcome } = simulateSingleModeLifecycle({
        ...common,
        isBuy: false,
        entryPrice: 100,
        slPrice: 105,
        risk: 5,
        exitSeries: sellSeries,
      });
      expect(outcome.beOnlyHitTP).toBe(1);
      expect(outcome.beOnlyClosed).toBe(true);
      expect(outcome.beOnlyExitTimeMs).toBe(baseTs + step);
      expect(outcome.scaleOutHitTP).toBe(1);
      expect(outcome.scaleOutClosed).toBe(true);
      expect(outcome.scaleOutExitTimeMs).toBe(baseTs + step);
      expect(outcome.hitTP).toBe(6);
      expect(outcome.stoppedOut).toBe(false);
    });

    it('BUY: candle that stays above the moved stop does not exit', () => {
      const series = [buySeries[0], { ...buySeries[1], low: 100.5 }, buySeries[2]];
      const { outcome } = simulateSingleModeLifecycle({
        ...common,
        isBuy: true,
        entryPrice: 100,
        slPrice: 95,
        risk: 5,
        exitSeries: series,
      });
      expect(outcome.beOnlyHitTP).toBe(6);
      expect(outcome.scaleOutHitTP).toBe(6);
    });

    // E-06: the TP candle opens below the freshly moved stop (99.6 < entry 100) and closes back
    // above it. The old optimistic gate (open/close plausibility) skipped the stop check entirely;
    // pessimistic rule: the low (99) reaches the moved stop -> SL assumed filled before TP.
    it('BUY: TP candle opening below the moved stop still exits at the stop (E-06)', () => {
      const series = [
        buySeries[0],
        { ...buySeries[1], open: 99.6, close: 104 },
        buySeries[2],
      ];
      const { outcome } = simulateSingleModeLifecycle({
        ...common,
        isBuy: true,
        entryPrice: 100,
        slPrice: 95,
        risk: 5,
        exitSeries: series,
      });
      expect(outcome.beOnlyHitTP).toBe(1);
      expect(outcome.beOnlyClosed).toBe(true);
      expect(outcome.beOnlyExitTimeMs).toBe(baseTs + step);
      expect(outcome.scaleOutHitTP).toBe(1);
      expect(outcome.scaleOutClosed).toBe(true);
      expect(outcome.scaleOutExitTimeMs).toBe(baseTs + step);
    });
  });

  describe('S-05: the entry candle counts toward maeR', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'fixed_pips' as const, slFixedPips: 10 };

    // Same box as makeSimpleBox (zone 2005..2010). BUY entry 2010, SL 2004.
    const buySeries: Candle[] = [
      { timestamp: baseTs, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 3 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
      { timestamp: baseTs + 4 * step, open: 2010, high: 2016, low: 2009.5, close: 2015, volume: 100 }, // departs
      // entry candle: touches 2010 and dips to 2006, stop (2004) not hit
      { timestamp: baseTs + 5 * step, open: 2015, high: 2015, low: 2006, close: 2012, volume: 100 },
      { timestamp: baseTs + 6 * step, open: 2012, high: 2060, low: 2012, close: 2055, volume: 100 },
      { timestamp: baseTs + 7 * step, open: 2055, high: 2070, low: 2050, close: 2065, volume: 100 },
    ];
    const mirror = (c: Candle): Candle => ({
      ...c,
      open: 4015 - c.open,
      high: 4015 - c.low,
      low: 4015 - c.high,
      close: 4015 - c.close,
    });

    function run(isBuy: boolean) {
      const series = isBuy ? buySeries : buySeries.map(mirror);
      return simulateSingleNodeTrade({
        box: makeSimpleBox({ isBullish: isBuy }),
        isBuy,
        originAnchorPrice: 0,
        entrySeries: series,
        exitSeries: series,
        atrSeries: series,
        settings,
        pointSize: 0.01,
        pipSize: 0.1,
        digits: 2,
        spreadPriceOverride: 0,
      });
    }

    it('BUY: low of the entry candle is reported as maeR on all three tracks', () => {
      const trade = run(true);
      expect(trade).not.toBeNull();
      expect(trade!.entryTimeMs).toBe(baseTs + 5 * step);
      expect(trade!.slPrice).toBeCloseTo(2004, 6);
      const out = trade!.slModes.fixed_pips;
      expect(out.hitTP).toBeGreaterThan(0);
      const expected = (2010 - 2006) / (2010 - 2004);
      expect(out.maeR).toBeCloseTo(expected, 3);
      expect(out.scaleOutMaeR).toBeCloseTo(expected, 3);
      expect(out.beOnlyMaeR).toBeCloseTo(expected, 3);
      expect(out.maeTimeMs).toBe(baseTs + 5 * step);
    });

    it('SELL: high of the entry candle is reported as maeR on all three tracks', () => {
      const trade = run(false);
      expect(trade).not.toBeNull();
      expect(trade!.entryTimeMs).toBe(baseTs + 5 * step);
      expect(trade!.slPrice).toBeCloseTo(2011, 6);
      const out = trade!.slModes.fixed_pips;
      expect(out.hitTP).toBeGreaterThan(0);
      const expected = (2009 - 2005) / (2011 - 2005);
      expect(out.maeR).toBeCloseTo(expected, 3);
      expect(out.scaleOutMaeR).toBeCloseTo(expected, 3);
      expect(out.beOnlyMaeR).toBeCloseTo(expected, 3);
      expect(out.maeTimeMs).toBe(baseTs + 5 * step);
    });
  });
  describe('S-04: exits start at the real fill minute, not at the start of the coarse entry candle', () => {
    const baseTs = 1_700_000_000_000;
    const step = 900_000; // 15m entry series
    const mirror = (c: Candle): Candle => ({
      ...c,
      open: 4015 - c.open,
      high: 4015 - c.low,
      low: 4015 - c.high,
      close: 4015 - c.close,
    });
    const settings = { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'fixed_pips' as const, slFixedPips: 10 };

    // BUY box zone 2005..2010 on M15, entry 2010, SL 2004 (risk 6), TP1 = 2016.
    const coarse: Candle[] = [];
    for (let i = 0; i < 10; i++) {
      const ts = baseTs + i * step;
      if (i === 4) coarse.push({ timestamp: ts, open: 2010, high: 2016, low: 2009.5, close: 2015, volume: 100 });
      else if (i === 5) coarse.push({ timestamp: ts, open: 2016, high: 2017, low: 2009.5, close: 2012, volume: 100 });
      else if (i > 5) coarse.push({ timestamp: ts, open: 2012, high: 2013, low: 2011.5, close: 2012, volume: 100 });
      else coarse.push({ timestamp: ts, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 });
    }
    // 1m series for the entry candle (bar 5) and after. Minutes 0..8 trade high (>= TP1) and never reach
    // the entry; minute 9 is the first minute that touches 2010.
    const fine: Candle[] = [];
    for (let m = 0; m < 5 * 15; m++) {
      const ts = baseTs + 5 * step + m * 60_000;
      if (m < 9) fine.push({ timestamp: ts, open: 2016, high: 2017, low: 2012, close: 2016, volume: 10 });
      else if (m === 9) fine.push({ timestamp: ts, open: 2012, high: 2012, low: 2009.5, close: 2011, volume: 10 });
      else fine.push({ timestamp: ts, open: 2012, high: 2013, low: 2011.5, close: 2012, volume: 10 });
    }

    function run(isBuy: boolean) {
      const entry = isBuy ? coarse : coarse.map(mirror);
      const exit = isBuy ? fine : fine.map(mirror);
      return simulateSingleNodeTrade({
        box: makeSimpleBox({
          isBullish: isBuy,
          tf: '15m',
          tfTag: 'M15',
          t1Ms: baseTs,
          t2Ms: baseTs + 10 * step,
          formationTimeMs: baseTs + 2 * step,
          confirmationTimeMs: baseTs + 3 * step,
        }),
        isBuy,
        originAnchorPrice: 0,
        entrySeries: entry,
        exitSeries: exit,
        atrSeries: entry,
        settings,
        pointSize: 0.01,
        pipSize: 0.1,
        digits: 2,
        spreadPriceOverride: 0,
      });
    }

    it('BUY: minutes before the touch do not count as TP hits; entry time is the touching minute', () => {
      const trade = run(true);
      expect(trade).not.toBeNull();
      expect(trade!.entryTimeMs).toBe(baseTs + 5 * step + 9 * 60_000);
      expect(trade!.hitTP).toBe(0);
      expect(trade!.isClosed).toBe(false);
    });

    it('SELL: minutes before the touch do not count as TP hits; entry time is the touching minute', () => {
      const trade = run(false);
      expect(trade).not.toBeNull();
      expect(trade!.entryTimeMs).toBe(baseTs + 5 * step + 9 * 60_000);
      expect(trade!.hitTP).toBe(0);
      expect(trade!.isClosed).toBe(false);
    });
  });

  it('pure_atr SL inside box bounds does not kill other SL modes before departure', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000; // 5m
    const box = makeSimpleBox(); // top=2010, bottom=2005, confirms at i=3
    // Tiny ATR (~1) -> pure_atr SL ~ 2009 (inside [2005, 2010]), while atr_buffer SL ~ 2004.5
    const series: Candle[] = [
      { timestamp: baseTs, open: 2008, high: 2009, low: 2008, close: 2008.5, volume: 100 },
      { timestamp: baseTs + step, open: 2008.5, high: 2009.5, low: 2008.5, close: 2009, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 2009, high: 2009.5, low: 2008.5, close: 2009, volume: 100 },
      { timestamp: baseTs + 3 * step, open: 2009, high: 2009.5, low: 2008.5, close: 2009, volume: 100 },
      // Before departing (high < 2010.75): dips to 2007 (above box.bottom=2005, below pure_atr=2009!)
      { timestamp: baseTs + 4 * step, open: 2009, high: 2010.2, low: 2007, close: 2009.5, volume: 100 },
      // Departs above 2010.75
      { timestamp: baseTs + 5 * step, open: 2010, high: 2015, low: 2009.5, close: 2014, volume: 100 },
      // Pullback touches entry=2010, holds above box.bottom=2005
      { timestamp: baseTs + 6 * step, open: 2014, high: 2014, low: 2009.8, close: 2013, volume: 100 },
      // Rally hits TP1+ under atr_buffer
      { timestamp: baseTs + 7 * step, open: 2013, high: 2025, low: 2012, close: 2024, volume: 100 },
    ];
    const common = {
      box,
      isBuy: true,
      originAnchorPrice: 0,
      entrySeries: series,
      exitSeries: series,
      atrSeries: series,
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
      spreadPriceOverride: 0,
    };
    const asPureAtr = simulateSingleNodeTrade({
      ...common,
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'pure_atr' },
    });
    const asAtrBuffer = simulateSingleNodeTrade({
      ...common,
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'atr_buffer' },
    });
    expect(asAtrBuffer).not.toBeNull();
    expect(asPureAtr).not.toBeNull();
    expect(asPureAtr!.entryTimeMs).toBe(asAtrBuffer!.entryTimeMs);
    expect(asPureAtr!.slModes.atr_buffer.hitTP).toBe(asAtrBuffer!.slModes.atr_buffer.hitTP);
  });

  it('advanceEnteredTrade keeps entry-closed modes closed, preserves entry MAE, and honors appliedSlMode', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const box = makeSimpleBox(); // top=2010, bottom=2005
    // Initial 6 bars: bar 4 departs, bar 5 enters at 2010 and dips to 2008 -> stops pure_atr (~2009) at entry, while atr_buffer (2004.5) stays open with maeR > 0
    const initialSeries: Candle[] = [
      { timestamp: baseTs, open: 2008, high: 2009, low: 2008, close: 2008.5, volume: 100 },
      { timestamp: baseTs + step, open: 2008.5, high: 2009.5, low: 2008.5, close: 2009, volume: 100 },
      { timestamp: baseTs + 2 * step, open: 2009, high: 2009.5, low: 2008.5, close: 2009, volume: 100 },
      { timestamp: baseTs + 3 * step, open: 2009, high: 2009.5, low: 2008.5, close: 2009, volume: 100 },
      { timestamp: baseTs + 4 * step, open: 2010, high: 2015, low: 2009.5, close: 2014, volume: 100 },
      { timestamp: baseTs + 5 * step, open: 2014, high: 2014, low: 2008, close: 2012, volume: 100 },
    ];
    const initial = simulateSingleNodeTrade({
      box,
      isBuy: true,
      originAnchorPrice: 0,
      entrySeries: initialSeries,
      exitSeries: initialSeries,
      atrSeries: initialSeries,
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'fixed_pips', slFixedPips: 50 },
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
      spreadPriceOverride: 0,
    })!;
    expect(initial).not.toBeNull();
    expect(initial.slModes.pure_atr.isClosed).toBe(true);
    expect(initial.slModes.pure_atr.standardR).toBe(-1);
    expect(initial.slModes.fixed_pips.isClosed).toBe(false);
    const entryMae = initial.slModes.fixed_pips.maeR ?? 0;
    expect(entryMae).toBeGreaterThan(0);

    const lockedTrade: SimulatedTradeSetup = {
      ...initial,
      appliedSlMode: 'fixed_pips',
      appliedExitModel: 'fixed_2r',
      slPrice: initial.slModes.fixed_pips.slPrice,
      riskPips: initial.slModes.fixed_pips.riskPips,
    };

    // Extend series with clean rally to +2R (2030) without touching 2009 again
    const extendedSeries: Candle[] = [
      ...initialSeries,
      { timestamp: baseTs + 6 * step, open: 2012, high: 2032, low: 2011, close: 2031, volume: 100 },
    ];
    const advanced = advanceEnteredTrade({
      trade: lockedTrade,
      exitSeries: extendedSeries,
      // UI settings moved to atr_buffer, while trade itself is locked to fixed_pips
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'atr_buffer', slFixedPips: 50 },
      pointSize: 0.01,
      pipSize: 0.1,
    });

    // Already-closed pure_atr MUST remain closed at -1R (not resurrected into a winner)
    expect(advanced.slModes.pure_atr.isClosed).toBe(true);
    expect(advanced.slModes.pure_atr.standardR).toBe(-1);
    // Open mode MUST preserve MAE accumulated on entry bar
    expect(advanced.slModes.fixed_pips.maeR).toBeCloseTo(entryMae, 3);
    // Output must follow lockedTrade.appliedSlMode ('fixed_pips'), NOT UI settings.slMode ('atr_buffer')
    expect(advanced.slPrice).toBe(lockedTrade.slPrice);
  });

  describe('E-02: a stop gapped through fills at the bar open (broker parity)', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const common = {
      mode: 'atr_buffer' as const,
      riskPips: 50,
      exitStartIdx: 1,
      pointSize: 0.01,
      fallbackSpread: 0,
    };

    it('BUY: fixed-track stop fills at the gap open, realizedR < -1, maeR > 1', () => {
      const exitSeries: Candle[] = [
        { timestamp: baseTs, open: 2010, high: 2011, low: 2010, close: 2010, volume: 100 },
        // opens far below the stop 2005: a broker fills at the open 1985, not at 2005
        { timestamp: baseTs + step, open: 1985, high: 1986, low: 1980, close: 1983, volume: 100 },
      ];
      const { outcome } = simulateSingleModeLifecycle({
        ...common,
        isBuy: true,
        entryPrice: 2010,
        slPrice: 2005,
        risk: 5,
        exitSeries,
        spreadPriceOverride: 0,
      });
      expect(outcome.stoppedOut).toBe(true);
      expect(outcome.exitPrice).toBe(1985);
      expect(outcome.standardR).toBeCloseTo(-5, 4);
      expect(outcome.maeR).toBeCloseTo(5, 4);
      expect(outcome.maeTimeMs).toBe(baseTs + step);
    });

    it('SELL: stop fills at gap open plus spread, realizedR < -1', () => {
      const exitSeries: Candle[] = [
        { timestamp: baseTs, open: 2010, high: 2010, low: 2009, close: 2010, volume: 100 },
        // opens above the stop 2015: fill = open + spread = 2022.5
        { timestamp: baseTs + step, open: 2022, high: 2023, low: 2020, close: 2021, volume: 100 },
      ];
      const { outcome } = simulateSingleModeLifecycle({
        ...common,
        isBuy: false,
        entryPrice: 2010,
        slPrice: 2015,
        risk: 5,
        exitSeries,
        spreadPriceOverride: 0.5,
      });
      expect(outcome.stoppedOut).toBe(true);
      expect(outcome.exitPrice).toBe(2022.5);
      expect(outcome.standardR).toBeCloseTo(-2.5, 4);
      expect(outcome.maeR).toBeCloseTo(2.5, 4);
    });

    it('BE/trailing stops fill at the gap open after TP1 (maeR > 0, not a synthetic 0R exit)', () => {
      const exitSeries: Candle[] = [
        { timestamp: baseTs, open: 100, high: 101, low: 100, close: 100, volume: 100 },
        { timestamp: baseTs + step, open: 100, high: 105.5, low: 100.5, close: 105, volume: 100 }, // TP1 -> BE stop 100
        { timestamp: baseTs + 2 * step, open: 98, high: 99, low: 97, close: 98, volume: 100 }, // gaps under the BE stop
      ];
      const { outcome } = simulateSingleModeLifecycle({
        ...common,
        isBuy: true,
        entryPrice: 100,
        slPrice: 95,
        risk: 5,
        exitSeries,
        spreadPriceOverride: 0,
      });
      expect(outcome.beOnlyHitTP).toBe(1);
      expect(outcome.beOnlyClosed).toBe(true);
      expect(outcome.beOnlyMaeR).toBeCloseTo(0.4, 4);
      expect(outcome.scaleOutHitTP).toBe(1);
      expect(outcome.scaleOutClosed).toBe(true);
      expect(outcome.scaleOutMaeR).toBeCloseTo(0.4, 4);
    });

    it('entry-candle stop hit through a gap realizes worse than -1R', () => {
      const settings = { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'fixed_pips' as const, slFixedPips: 10 };
      // Same box as makeSimpleBox / S-05: BUY entry 2010, SL 2004 (risk 6).
      const series: Candle[] = [
        { timestamp: baseTs, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
        { timestamp: baseTs + step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
        { timestamp: baseTs + 2 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
        { timestamp: baseTs + 3 * step, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 },
        { timestamp: baseTs + 4 * step, open: 2010, high: 2016, low: 2009.5, close: 2015, volume: 100 }, // departs
        // entry candle opens 1985, below the stop 2004: fill at the open 1985
        { timestamp: baseTs + 5 * step, open: 1985, high: 2015, low: 1980, close: 2012, volume: 100 },
      ];
      const trade = simulateSingleNodeTrade({
        box: makeSimpleBox(),
        isBuy: true,
        originAnchorPrice: 0,
        entrySeries: series,
        exitSeries: series,
        atrSeries: series,
        settings,
        pointSize: 0.01,
        pipSize: 0.1,
        digits: 2,
        spreadPriceOverride: 0,
      });
      expect(trade).not.toBeNull();
      const out = trade!.slModes.fixed_pips;
      expect(out.isClosed).toBe(true);
      expect(out.exitPrice).toBe(1985);
      expect(trade!.realizedR).toBeCloseTo(-25 / 6, 3);
      expect(out.maeR).toBeCloseTo(25 / 6, 3);
    });
  });
});
