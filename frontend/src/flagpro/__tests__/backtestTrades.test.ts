import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { NodeInterval, NodeTimeline } from '../backtest/nodeTimeline';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { simulateTimelineTrades } from '../backtest/tradePass';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';
import { calculateSetupStopLoss } from '../engine/tradeStopLoss';
import { buildChainAnalytics, computePortfolioSimulation } from '../dashboard/analyticsEngine';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem } from '../types';

const M1_MS = 60_000;
const BASE_TS = Date.UTC(2026, 2, 2, 8, 0, 0); // Monday 08:00 UTC

function makeBox(overrides: Partial<FlagBoxItem> = {}): FlagBoxItem {
  const b: FlagBoxItem = {
    id: 'box_m5',
    boxName: 'M5_Box',
    tf: '5m',
    tfTag: 'M5',
    swingIdx: 1,
    t1Ms: BASE_TS + 10 * M1_MS,
    t2Ms: BASE_TS + 30 * M1_MS,
    formationTimeMs: BASE_TS + 20 * M1_MS,
    confirmationTimeMs: BASE_TS + 25 * M1_MS,
    topPivotTimeMs: BASE_TS + 15 * M1_MS,
    bottomPivotTimeMs: BASE_TS + 20 * M1_MS,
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
    displayLabel: 'M5 BU',
    drawColor: '#00e676',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...overrides,
  };
  const identity = buildNodeIdentity(b, DEFAULT_FLAGPRO_SETTINGS);
  b.identity = overrides.identity ?? identity;
  b.nodeTypeKey = overrides.nodeTypeKey ?? formatNodeName(b.identity, { showRefTf: true });
  b.displayLabel = overrides.displayLabel ?? b.nodeTypeKey;
  return b;
}

function makeInterval(
  box: FlagBoxItem,
  fromMs: number,
  toMs: number | null,
  overrides: Partial<NodeInterval> = {},
): NodeInterval {
  const identity = box.identity ?? buildNodeIdentity(box, DEFAULT_FLAGPRO_SETTINGS);
  const nodeTypeKey = box.nodeTypeKey ?? formatNodeName(identity, { showRefTf: true });
  const isBuy = identity.isBullish;
  return {
    fromMs,
    toMs,
    signature: `${nodeTypeKey}|${isBuy ? 'B' : 'S'}`,
    nodeTypeKey,
    nodeName: box.displayLabel || nodeTypeKey,
    isBuy,
    identity,
    originAnchorPrice: 0,
    box,
    dpBreakDir: null,
    mouthBreakDir: null,
    mouthParentTfTag: '',
    ...overrides,
  };
}

function makeSpec(overrides: Partial<BacktestRunSpec> = {}): BacktestRunSpec {
  return {
    id: 'run_test',
    symbol: 'XAUUSD',
    fromMs: BASE_TS,
    toMs: BASE_TS + 120 * M1_MS,
    stepSec: 60,
    spreadPips: 0,
    htfAlignment: 'ny_close',
    warmupMs: DEFAULT_WARMUP_MS,
    runoffMs: DEFAULT_RUNOFF_MS,
    pointSize: 0.01,
    digits: 2,
    settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS),
    ...overrides,
  };
}

/** Builds `count` 1m bars starting at `BASE_TS` with custom bar overrides by minute index. */
function makeSeries(
  count: number,
  byIdx: Record<number, Partial<Candle>> = {},
  defaultPrice = 2008,
): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const ov = byIdx[i] ?? {};
    out.push({
      timestamp: BASE_TS + i * M1_MS,
      open: ov.open ?? defaultPrice,
      high: ov.high ?? defaultPrice + 1,
      low: ov.low ?? defaultPrice - 1,
      close: ov.close ?? defaultPrice,
      volume: ov.volume ?? 100,
      ...(ov.spread !== undefined ? { spread: ov.spread } : {}),
    });
  }
  return out;
}

describe('tradePass simulateTimelineTrades', () => {
  it('stop-loss does not look past evalTimeMs', () => {
    const evalIdx = 25;
    const evalTimeMs = BASE_TS + evalIdx * M1_MS;
    const shortCandles = makeSeries(evalIdx + 1);
    // Append wild giant 500-dollar range bars strictly AFTER evalTimeMs
    const wildTail: Record<number, Partial<Candle>> = {};
    for (let i = evalIdx + 1; i < 60; i++) {
      wildTail[i] = { open: 2008, high: 2600, low: 1500, close: 2100 };
    }
    const fullCandles = makeSeries(60, wildTail);

    const slShort = calculateSetupStopLoss({
      isBuy: true,
      entryPrice: 2010,
      patternHigh: 2010,
      patternLow: 2005,
      boxHeight: 5,
      evalTimeMs,
      atrCandles: shortCandles,
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pipSize: 0.1,
      pointSize: 0.01,
      digits: 2,
      overrideMode: 'atr_buffer',
    });
    const slFull = calculateSetupStopLoss({
      isBuy: true,
      entryPrice: 2010,
      patternHigh: 2010,
      patternLow: 2005,
      boxHeight: 5,
      evalTimeMs,
      atrCandles: fullCandles,
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pipSize: 0.1,
      pointSize: 0.01,
      digits: 2,
      overrideMode: 'atr_buffer',
    });
    expect(slFull).toBe(slShort);
  });

  it('an entry before the Origin label appears is typed by the plain name', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const tReg = BASE_TS + 45 * M1_MS;
    const plain = makeBox();
    const origin = makeBox({
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
    });
    const tl: NodeTimeline = {
      key: '5m|1|2',
      tf: '5m',
      intervals: [
        makeInterval(plain, t0, tReg),
        makeInterval(origin, tReg, null),
      ],
    };

    // Depart at i=28, pullback touch at i=32 (< tReg=45), rally to TP4 at i=50
    const m1 = makeSeries(70, {
      28: { open: 2010, high: 2016, low: 2010, close: 2015 },
      29: { open: 2015, high: 2016, low: 2013, close: 2014 },
      30: { open: 2014, high: 2015, low: 2013, close: 2014 },
      31: { open: 2014, high: 2015, low: 2013, close: 2014 },
      32: { open: 2014, high: 2014, low: 2009.5, close: 2012 },
      50: { open: 2015, high: 2060, low: 2014, close: 2055 },
    });
    for (let i = 33; i < 50; i++) {
      m1[i] = { ...m1[i], open: 2013, high: 2015, low: 2012, close: 2014 };
    }

    const trades = simulateTimelineTrades({ timelines: [tl], m1, spec: makeSpec() });
    expect(trades).toHaveLength(1);
    expect(trades[0].nodeTypeKey).toBe('M5 ▲ Flag');
    expect(trades[0].labelFirstSeenMs).toBe(t0);
  });

  it('an entry after the label appears is typed Origin', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const tReg = BASE_TS + 40 * M1_MS;
    const plain = makeBox();
    const origin = makeBox({
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
    });
    const tl: NodeTimeline = {
      key: '5m|1|2',
      tf: '5m',
      intervals: [
        makeInterval(plain, t0, tReg),
        makeInterval(origin, tReg, null),
      ],
    };

    // Stays high above entry during [t0, tReg), departs at i=42 and pulls back at i=46
    const m1 = makeSeries(70);
    for (let i = 26; i < 70; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1[46] = { ...m1[46], open: 2014, high: 2014, low: 2009.5, close: 2012 };

    const trades = simulateTimelineTrades({ timelines: [tl], m1, spec: makeSpec() });
    expect(trades).toHaveLength(1);
    expect(trades[0].nodeTypeKey).toBe('M5 ▲ Origin(H4)');
    expect(trades[0].labelFirstSeenMs).toBe(tReg);
  });

  it('a name change restarts the wait under the new name and direction', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const tSwap = BASE_TS + 40 * M1_MS;
    const buyBox = makeBox({ isBullish: true });
    const sellBox = makeBox({
      isBullish: false,
      isSwap: true,
      isSwapBull: false,
      swapSourceRole: 'Flag',
    });
    const tl: NodeTimeline = {
      key: '5m|1|2',
      tf: '5m',
      intervals: [
        makeInterval(buyBox, t0, tSwap),
        makeInterval(sellBox, tSwap, null),
      ],
    };

    // During [26, 40) price stays above 2010 (departs up, no buy pullback).
    // At i=42 price drops below bottom (2005) -> sell departure, then pulls back up to 2005 at i=45!
    const m1 = makeSeries(70);
    for (let i = 26; i < 40; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1[40] = { ...m1[40], open: 2007, high: 2008, low: 2006, close: 2007 };
    m1[41] = { ...m1[41], open: 2007, high: 2008, low: 2006, close: 2006.5 };
    m1[42] = { ...m1[42], open: 2005, high: 2005.5, low: 2001, close: 2002 };
    m1[43] = { ...m1[43], open: 2002, high: 2003.5, low: 2001, close: 2003 };
    m1[44] = { ...m1[44], open: 2003, high: 2004, low: 2002, close: 2003.5 };
    m1[45] = { ...m1[45], open: 2004, high: 2005.2, low: 2003, close: 2003.5 };
    for (let i = 46; i < 70; i++) {
      m1[i] = { ...m1[i], open: 2002, high: 2003, low: 2001, close: 2002 };
    }

    const trades = simulateTimelineTrades({ timelines: [tl], m1, spec: makeSpec() });
    expect(trades).toHaveLength(1);
    expect(trades[0].isBuy).toBe(false);
    expect(trades[0].entryTimeMs).toBeGreaterThanOrEqual(tSwap);
    expect(trades[0].nodeTypeKey).toBe('M5 ▼ Swap1[Flag]');
  });

  it('a rename does not revive an expired deadline (deadlines count from the first sighting)', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const tRen = BASE_TS + 400 * M1_MS;
    const plain = makeBox();
    const origin = makeBox({ isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4' });
    const tl: NodeTimeline = {
      key: '5m|revive|1',
      tf: '5m',
      intervals: [makeInterval(plain, t0, tRen), makeInterval(origin, tRen, null)],
    };
    // Price stays inside the box during [t0, tRen): the 60-bar (5m) wait window from t0
    // expires at t0 + 300min. At the rename price is already beyond the departure
    // threshold and pulls back at i=410.
    const m1 = makeSeries(430);
    for (let i = 400; i < 430; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1[410] = { ...m1[410], open: 2014, high: 2014, low: 2009.5, close: 2012 };

    const trades = simulateTimelineTrades({
      timelines: [tl],
      m1,
      spec: makeSpec({ toMs: BASE_TS + 430 * M1_MS }),
    });
    expect(trades).toHaveLength(0);
  });

  it('one trade per node', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const tMid = BASE_TS + 45 * M1_MS;
    const plain = makeBox();
    const origin = makeBox({ isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4' });
    const tl: NodeTimeline = {
      key: '5m|1|2',
      tf: '5m',
      intervals: [makeInterval(plain, t0, tMid), makeInterval(origin, tMid, null)],
    };

    const m1 = makeSeries(80);
    for (let i = 26; i < 80; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1[30] = { ...m1[30], low: 2009.5 }; // touch 1
    m1[55] = { ...m1[55], low: 2009.5 }; // touch 2

    const trades = simulateTimelineTrades({ timelines: [tl], m1, spec: makeSpec() });
    expect(trades).toHaveLength(1);
    expect(trades[0].entryTimeMs).toBe(BASE_TS + 30 * M1_MS);
  });

  it('a node removed before entry has no trade; removed after entry keeps it', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const m1 = makeSeries(80);
    for (let i = 26; i < 80; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1[35] = { ...m1[35], low: 2009.5 }; // touch at i=35

    const removedBefore: NodeTimeline = {
      key: '5m|before|1',
      tf: '5m',
      intervals: [makeInterval(makeBox(), t0, BASE_TS + 32 * M1_MS)],
    };
    const removedAfter: NodeTimeline = {
      key: '5m|after|2',
      tf: '5m',
      intervals: [makeInterval(makeBox(), t0, BASE_TS + 40 * M1_MS)],
    };

    const trades = simulateTimelineTrades({
      timelines: [removedBefore, removedAfter],
      m1,
      spec: makeSpec(),
    });
    expect(trades).toHaveLength(1);
    expect(trades[0].nodeKey).toBe('5m|after|2');
  });

  it('no entry at or after spec.toMs; exit may be later', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const toMs = BASE_TS + 40 * M1_MS;
    const m1 = makeSeries(90);
    for (let i = 26; i < 90; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1[35] = { ...m1[35], low: 2009.5 }; // entry before toMs
    m1[60] = { ...m1[60], high: 2120, close: 2110 }; // TP6 (10R) hit in runoff AFTER toMs!

    const tl1: NodeTimeline = {
      key: '5m|early|1',
      tf: '5m',
      intervals: [makeInterval(makeBox(), t0, null)],
    };

    const m1Late = makeSeries(90);
    for (let i = 26; i < 90; i++) {
      m1Late[i] = { ...m1Late[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1Late[40] = { ...m1Late[40], low: 2009.5 }; // touch AT toMs -> blocked!

    expect(
      simulateTimelineTrades({ timelines: [tl1], m1: m1Late, spec: makeSpec({ toMs }) }),
    ).toHaveLength(0);

    const earlyTrades = simulateTimelineTrades({
      timelines: [tl1],
      m1,
      spec: makeSpec({ toMs }),
    });
    expect(earlyTrades).toHaveLength(1);
    expect(earlyTrades[0].isClosed).toBe(true);
    expect(earlyTrades[0].isOpen).toBe(false);
    expect(earlyTrades[0].exitTimeMs).toBe(BASE_TS + 60 * M1_MS);
  });

  it('an entry before spec.fromMs is dropped and the node is spent', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const fromMs = BASE_TS + 40 * M1_MS;
    const plain = makeBox();
    const origin = makeBox({ isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4' });
    const tl: NodeTimeline = {
      key: '5m|spent|1',
      tf: '5m',
      intervals: [
        makeInterval(plain, t0, fromMs + 5 * M1_MS),
        makeInterval(origin, fromMs + 5 * M1_MS, null),
      ],
    };

    const m1 = makeSeries(80);
    for (let i = 26; i < 80; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1[30] = { ...m1[30], low: 2009.5 }; // enters BEFORE spec.fromMs
    m1[50] = { ...m1[50], low: 2009.5 }; // second touch inside range, must NOT enter because node is spent

    const trades = simulateTimelineTrades({
      timelines: [tl],
      m1,
      spec: makeSpec({ fromMs }),
    });
    expect(trades).toHaveLength(0);
  });

  it('a trade still open at the end of data has isOpen true', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const m1 = makeSeries(50);
    for (let i = 26; i < 50; i++) {
      m1[i] = { ...m1[i], open: 2012, high: 2013, low: 2011, close: 2012 };
    }
    m1[30] = { ...m1[30], low: 2009.8 }; // enters at 2010, then stays flat around 2012 (neither SL nor TP4)

    const tl: NodeTimeline = {
      key: '5m|open|1',
      tf: '5m',
      intervals: [makeInterval(makeBox(), t0, null)],
    };
    const trades = simulateTimelineTrades({ timelines: [tl], m1, spec: makeSpec() });
    expect(trades).toHaveLength(1);
    expect(trades[0].isClosed).toBe(false);
    expect(trades[0].isOpen).toBe(true);
  });

  it('spread is the run spread', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const m1 = makeSeries(60, {}, 2008);
    for (let i = 26; i < 60; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015, spread: 999 };
    }
    m1[32] = { ...m1[32], low: 2009.5, spread: 999 };

    const tl: NodeTimeline = {
      key: '5m|sp|1',
      tf: '5m',
      intervals: [makeInterval(makeBox(), t0, null)],
    };
    const trades = simulateTimelineTrades({
      timelines: [tl],
      m1,
      spec: makeSpec({ spreadPips: 1.4 }),
    });
    expect(trades).toHaveLength(1);
    expect(trades[0].spreadPips).toBe(1.4);
  });

  it('output is sorted and deterministic', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const m1 = makeSeries(60);
    for (let i = 26; i < 60; i++) {
      m1[i] = { ...m1[i], open: 2014, high: 2016, low: 2012, close: 2015 };
    }
    m1[35] = { ...m1[35], low: 2009.5 };

    const tlB: NodeTimeline = {
      key: '5m|z_second|2',
      tf: '5m',
      intervals: [makeInterval(makeBox({ id: 'b2' }), t0, null)],
    };
    const tlA: NodeTimeline = {
      key: '5m|a_first|1',
      tf: '5m',
      intervals: [makeInterval(makeBox({ id: 'b1' }), t0, null)],
    };

    const r1 = simulateTimelineTrades({ timelines: [tlB, tlA], m1, spec: makeSpec() });
    const r2 = simulateTimelineTrades({ timelines: [tlA, tlB], m1, spec: makeSpec() });
    expect(r1).toEqual(r2);
    expect(r1.map((t) => t.nodeKey)).toEqual(['5m|a_first|1', '5m|z_second|2']);
  });

  describe('S-02 ATR window anchored on formation', () => {
    const FORM_IDX = 120;
    const LATE_IDX = FORM_IDX + 240; // interval starts 4h after formation
    const TOUCH_IDX = LATE_IDX + 20;

    // Calm bars (range 2) before formation, wild bars (range 18) after it.
    function volatilityShiftSeries(): Candle[] {
      const m1 = makeSeries(420);
      for (let i = FORM_IDX; i < m1.length; i++) {
        m1[i] = { ...m1[i], open: 2020, high: 2030, low: 2012, close: 2020 };
      }
      m1[TOUCH_IDX] = { ...m1[TOUCH_IDX], low: 2009.5 };
      return m1;
    }

    function formationBox(): FlagBoxItem {
      return makeBox({
        t1Ms: BASE_TS + (FORM_IDX - 20) * M1_MS,
        t2Ms: BASE_TS + (FORM_IDX + 20) * M1_MS,
        formationTimeMs: BASE_TS + FORM_IDX * M1_MS,
        confirmationTimeMs: BASE_TS + (FORM_IDX + 5) * M1_MS,
        topPivotTimeMs: BASE_TS + (FORM_IDX - 5) * M1_MS,
        bottomPivotTimeMs: BASE_TS + FORM_IDX * M1_MS,
      });
    }

    function runWithFrom(fromIdx: number, m1: Candle[]) {
      const tl: NodeTimeline = {
        key: `5m|s02|${fromIdx}`,
        tf: '5m',
        intervals: [makeInterval(formationBox(), BASE_TS + fromIdx * M1_MS, null)],
      };
      const trades = simulateTimelineTrades({
        timelines: [tl],
        m1,
        spec: makeSpec({ toMs: BASE_TS + 420 * M1_MS }),
      });
      expect(trades).toHaveLength(1);
      return trades[0];
    }

    it('uses the ATR of the bars ending at formation, not bars after it', () => {
      const m1 = volatilityShiftSeries();
      const trade = runWithFrom(LATE_IDX, m1);
      // Calm ATR = 2 -> buffer 2 * 0.5 = 1 -> SL = patternLow(2005) - 1 -> risk 2010 - 2004 = 6 = 60 pips.
      expect(trade.slModes.atr_buffer.riskPips).toBeCloseTo(60, 6);
    });

    it('the stop of a node does not depend on when its interval starts', () => {
      const m1 = volatilityShiftSeries();
      const atFormation = runWithFrom(FORM_IDX, m1);
      const fourHoursLater = runWithFrom(LATE_IDX, m1);
      for (const mode of ['atr_buffer', 'pure_atr', 'fixed_pips', 'box_percent'] as const) {
        expect(fourHoursLater.slModes[mode].riskPips).toBe(atFormation.slModes[mode].riskPips);
      }
    });

    it('mid-bucket formation ignores incomplete forming HTF candle when computing ATR', () => {
      const m1 = volatilityShiftSeries();
      // Shift formation 2 minutes inside the 5m bucket (FORM_IDX + 2) while calm regime ends at FORM_IDX + 5
      for (let i = FORM_IDX; i < FORM_IDX + 5; i++) {
        m1[i] = { ...m1[i], open: 2008, high: 2009, low: 2007, close: 2008 };
      }
      const boundaryBox = makeBox({
        t1Ms: BASE_TS + (FORM_IDX - 20) * M1_MS,
        t2Ms: BASE_TS + (FORM_IDX + 20) * M1_MS,
        formationTimeMs: BASE_TS + FORM_IDX * M1_MS,
        confirmationTimeMs: BASE_TS + (FORM_IDX + 5) * M1_MS,
      });
      const midBucketBox = makeBox({
        t1Ms: BASE_TS + (FORM_IDX - 20) * M1_MS,
        t2Ms: BASE_TS + (FORM_IDX + 20) * M1_MS,
        formationTimeMs: BASE_TS + (FORM_IDX + 2) * M1_MS,
        confirmationTimeMs: BASE_TS + (FORM_IDX + 5) * M1_MS,
      });
      // Replace the two minutes inside the current 5m bucket with near-zero range (0.1 instead of 2.0)
      m1[FORM_IDX] = { ...m1[FORM_IDX], open: 2008, high: 2008.05, low: 2007.95, close: 2008 };
      m1[FORM_IDX + 1] = { ...m1[FORM_IDX + 1], open: 2008, high: 2008.05, low: 2007.95, close: 2008 };

      const atBoundary = simulateTimelineTrades({
        timelines: [{ key: '5m|b|1', tf: '5m', intervals: [makeInterval(boundaryBox, BASE_TS + LATE_IDX * M1_MS, null)] }],
        m1,
        spec: makeSpec({ toMs: BASE_TS + 420 * M1_MS }),
      })[0];
      const atMidBucket = simulateTimelineTrades({
        timelines: [{ key: '5m|m|1', tf: '5m', intervals: [makeInterval(midBucketBox, BASE_TS + LATE_IDX * M1_MS, null)] }],
        m1,
        spec: makeSpec({ toMs: BASE_TS + 420 * M1_MS }),
      })[0];
      expect(atMidBucket.slModes.atr_buffer.riskPips).toBeCloseTo(atBoundary.slModes.atr_buffer.riskPips, 6);
    });
  });

  it('stops entry scan causally when opposite box edge breaks before fill even if mitigationTimeMs is 0', () => {
    // Small BUY box [2005.0, 2005.5] with 1.0 spread (10 pips):
    // low = 2004.8 breaks box.bottom (2005.0), yet low + spread (2005.8) > box.top (2005.5) so limit didn't fill,
    // and low > activeSlPrice (~2003). Must break scan before later bar touches entry!
    const t0 = BASE_TS + 26 * M1_MS;
    const smallBox = makeBox({
      top: 2005.5,
      bottom: 2005.0,
      isMitigated: false,
      mitigationTimeMs: 0,
    });
    const tl: NodeTimeline = {
      key: '5m|causal_mit|1',
      tf: '5m',
      intervals: [makeInterval(smallBox, t0, null)],
    };

    const m1 = makeSeries(60, {}, 2005.2);
    for (let i = 26; i < 60; i++) {
      m1[i] = { ...m1[i], open: 2006, high: 2007, low: 2005.8, close: 2006.5 };
    }
    // i=30: breaks box.bottom (2004.8 < 2005.0), but with spread 1.0 ask=2005.8 > 2005.5 (not filled) & > SL
    m1[30] = { ...m1[30], open: 2006, high: 2006.2, low: 2004.8, close: 2005.9 };
    // i=35: drops lower to 2004.2 (would fill limit if loop hadn't stopped at i=30)
    m1[35] = { ...m1[35], open: 2005.9, high: 2006, low: 2004.2, close: 2005.5 };

    const trades = simulateTimelineTrades({
      timelines: [tl],
      m1,
      spec: makeSpec({ spreadPips: 10 }), // 10 pips * 0.1 = 1.0 price spread
    });
    expect(trades).toHaveLength(0);
  });

  it('reconstructs causal passport (alignment, swap generation, anchor IP) on BacktestTrade and falls back cleanly in buildChainAnalytics', () => {
    const h4Box = makeBox({
      id: 'htf_h4',
      tf: '4h',
      tfTag: 'H4',
      isBullish: true,
      top: 2020,
      bottom: 2000,
      t1Ms: BASE_TS,
      t2Ms: BASE_TS + 200 * M1_MS,
      formationTimeMs: BASE_TS + 5 * M1_MS,
      confirmationTimeMs: BASE_TS + 10 * M1_MS,
    });
    const prevOrigin = makeBox({
      id: 'm5_prev_origin',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      isOInner: true,
      isOInnerBull: false,
      originSourceTfTag: 'H4',
      rsTags: ['Origin'],
      t1Ms: BASE_TS + 12 * M1_MS,
      t2Ms: BASE_TS + 24 * M1_MS,
      formationTimeMs: BASE_TS + 15 * M1_MS,
      confirmationTimeMs: BASE_TS + 18 * M1_MS,
    });
    const childSwapOrigin = makeBox({
      id: 'm5_child',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
      isSwap: true,
      isSwapBull: true,
      swapSourceRole: 'Origin',
      swapParentBoxId: 'm5_prev_origin',
      rsTags: ['Origin', 'S-Origin'],
      t1Ms: BASE_TS + 20 * M1_MS,
      t2Ms: BASE_TS + 60 * M1_MS,
      formationTimeMs: BASE_TS + 22 * M1_MS,
      confirmationTimeMs: BASE_TS + 25 * M1_MS,
      identity: buildNodeIdentity(
        makeBox({
          isOInner: true, isOInnerBull: true, originSourceTfTag: 'H4',
          isSwap: true, isSwapBull: true, swapSourceRole: 'Origin', rsTags: ['Origin', 'S-Origin'],
        }),
        DEFAULT_FLAGPRO_SETTINGS,
        1,
      ),
    });

    const t0 = BASE_TS + 26 * M1_MS;
    const m1 = makeSeries(70);
    m1[28] = { ...m1[28], open: 2010, high: 2016, low: 2010, close: 2015 };
    m1[32] = { ...m1[32], open: 2014, high: 2014, low: 2009.5, close: 2012 };
    for (let i = 33; i < 65; i++) {
      m1[i] = { ...m1[i], open: 2013, high: 2030, low: 2012, close: 2028 };
    }

    const trades = simulateTimelineTrades({
      timelines: [
        { key: '4h|parent|1', tf: '4h', intervals: [makeInterval(h4Box, BASE_TS + 10 * M1_MS, null)] },
        { key: '5m|prev|1', tf: '5m', intervals: [makeInterval(prevOrigin, BASE_TS + 18 * M1_MS, BASE_TS + 28 * M1_MS)] },
        { key: '5m|child|1', tf: '5m', intervals: [makeInterval(childSwapOrigin, t0, null)] },
      ],
      m1,
      spec: makeSpec({ toMs: BASE_TS + 80 * M1_MS }),
    });
    const childTrade = trades.find((t) => t.nodeKey === '5m|child|1');
    expect(childTrade).toBeDefined();
    expect(childTrade!.passport).toBeDefined();
    expect(childTrade!.passport!.mtfAlignment).toBe('aligned');
    expect(childTrade!.passport!.swapGeneration).toBe(1);
    expect(childTrade!.passport!.anchorIp?.relation).toBe('ORIGIN_AFTER_IP');

    // Even when a stored trade has no passport (legacy saved run), buildChainAnalytics recovers swapGen & anchor from identity
    const stripped = { ...childTrade!, passport: undefined };
    const sim = computePortfolioSimulation([stripped], {
      startingBalance: 1000,
      lotSize: 0.1,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'scale_out_be',
      slModeOverride: 'atr_buffer',
    });
    const chains = buildChainAnalytics(sim.evaluatedTrades);
    expect(chains.bySwapGeneration[0]?.periodKey).toBe('1_gen1');
    expect(chains.byAnchorIpTf[0]?.periodKey).toBe('ORIGIN_H4');
  });

  it('carries forward same-direction departure across interval upgrade without requiring a second departure', () => {
    const t0 = BASE_TS + 26 * M1_MS;
    const tReg = BASE_TS + 35 * M1_MS;
    const plain = makeBox({ isBullish: true });
    const origin = makeBox({
      isBullish: true,
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
      rsTags: ['Origin'],
    });
    const tl: NodeTimeline = {
      key: '5m|carry|1',
      tf: '5m',
      intervals: [
        makeInterval(plain, t0, tReg),
        makeInterval(origin, tReg, null),
      ],
    };

    const m1 = makeSeries(70);
    // Departs strongly at i=28 (>= 2010.75) during Flag interval [26, 35)
    m1[28] = { ...m1[28], open: 2010, high: 2014, low: 2010, close: 2012 };
    // Then hovers cleanly just above box.top (2010.2..2010.5 < 2010.75) across tReg=35!
    for (let i = 29; i <= 37; i++) {
      m1[i] = { ...m1[i], open: 2010.3, high: 2010.5, low: 2010.1, close: 2010.3 };
    }
    // Pulls back to 2009.5 at i=38 (after Origin appeared, no second departure >= 2010.75 after tReg!)
    m1[38] = { ...m1[38], open: 2010.3, high: 2010.4, low: 2009.5, close: 2011 };
    m1[45] = { ...m1[45], open: 2011, high: 2030, low: 2011, close: 2028 };

    const trades = simulateTimelineTrades({ timelines: [tl], m1, spec: makeSpec() });
    expect(trades).toHaveLength(1);
    expect(trades[0].nodeTypeKey).toBe('M5 ▲ Origin(H4)');
    expect(trades[0].entryTimeMs).toBe(BASE_TS + 38 * M1_MS);
  });

  it('indexed buildCausalPassportForTrade handles >8 intervals per timeline and 20+ timelines identically', () => {
    // Build an H4 parent with 12 intervals (testing binary search branch > 8) and 20 extra unrelated timelines
    const h4Box = makeBox({
      id: 'h4_parent',
      tf: '4h',
      tfTag: 'H4',
      t1Ms: BASE_TS - 240 * M1_MS,
      t2Ms: BASE_TS + 120 * M1_MS,
      formationTimeMs: BASE_TS - 120 * M1_MS,
      confirmationTimeMs: BASE_TS - 60 * M1_MS,
      topPivotTimeMs: BASE_TS - 180 * M1_MS,
      bottomPivotTimeMs: BASE_TS - 120 * M1_MS,
      top: 2020,
      bottom: 2000,
      isBullish: true,
    });
    const h4Intervals: NodeInterval[] = [];
    for (let k = 0; k < 12; k++) {
      const ivFrom = BASE_TS + k * 2 * M1_MS;
      const ivTo = k < 11 ? BASE_TS + (k + 1) * 2 * M1_MS : null;
      h4Intervals.push(makeInterval(h4Box, ivFrom, ivTo));
    }
    const h4Tl: NodeTimeline = { key: '4h|parent|1', tf: '4h', intervals: h4Intervals };

    const extraTimelines: NodeTimeline[] = [];
    for (let i = 0; i < 22; i++) {
      const exBox = makeBox({
        id: `ex_${i}`,
        tf: i % 2 === 0 ? '15m' : '1h',
        tfTag: i % 2 === 0 ? 'M15' : 'H1',
        t1Ms: BASE_TS + (60 + i) * M1_MS,
        t2Ms: BASE_TS + (80 + i) * M1_MS,
        top: 2500 + i,
        bottom: 2490 + i,
      });
      extraTimelines.push({
        key: `extra|${i}`,
        tf: exBox.tf,
        intervals: [makeInterval(exBox, BASE_TS + (60 + i) * M1_MS, null)],
      });
    }

    const childBox = makeBox({
      id: 'm5_child',
      tf: '5m',
      tfTag: 'M5',
      top: 2010,
      bottom: 2005,
      isBullish: true,
      isOInner: true,
      isOInnerBull: true,
      originSourceTfTag: 'H4',
      rsTags: ['Origin'],
    });
    const childTl: NodeTimeline = {
      key: '5m|child_idx|1',
      tf: '5m',
      intervals: [makeInterval(childBox, BASE_TS + 15 * M1_MS, null)],
    };

    const m1 = makeSeries(70);
    m1[16] = { ...m1[16], open: 2010, high: 2014, low: 2010, close: 2012 };
    m1[20] = { ...m1[20], open: 2011, high: 2011, low: 2009.5, close: 2010.5 };
    m1[30] = { ...m1[30], open: 2010.5, high: 2030, low: 2010, close: 2028 };

    const trades = simulateTimelineTrades({
      timelines: [childTl, h4Tl, ...extraTimelines],
      m1,
      spec: makeSpec(),
    });
    const tr = trades.find((t) => t.nodeKey === '5m|child_idx|1');
    expect(tr).toBeDefined();
    expect(tr!.boundaryTruncated).toBeUndefined();
    expect(tr!.passport?.fractalParents.some((p) => p.boxId === 'h4_parent')).toBe(true);
    expect(tr!.passport?.mtfAlignment).toBe('aligned');
  });
});
