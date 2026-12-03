import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { buildHtfFromM1 } from '../backtest/htfBuilder';
import { buildBacktestSettings } from '../backtest/runSettings';
import { runBacktestSync } from '../backtest/runner';
import { detectTimeframeFlagBoxes } from '../engine/boxDetector';
import { getEffectiveBoxBullish } from '../engine/boxExtension';
import { processOriginAndLSBoxes } from '../engine/flagNamingEngine';
import { IndependentPivotRegistry } from '../engine/independentPivots';
import {
  buildNodeIdentity,
  formatNodeName,
  resolveTradeDirection,
} from '../engine/nodeIdentity';
import { resampleCandles } from '../engine/mtfDataManager';
import { runFlagProPipeline } from '../engine/pipeline';
import { detectBoxStructuralReactions } from '../engine/reactionEngine';
import { simulateFlagProTrades } from '../engine/tradeSimulator';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  STOP_LOSS_MODES_ORDER,
  TF_TOP_DOWN_ORDER,
  type FlagBoxItem,
  type FlagProSettings,
  type IndependentPivotItem,
  type MtfCandleMap,
  type ZigZagPivot,
} from '../types';

function makeBox(overrides: Partial<FlagBoxItem> = {}): FlagBoxItem {
  const isBull = overrides.isBullish ?? true;
  return {
    id: overrides.id ?? 'box-1',
    boxName: 'M5_Test',
    tf: '5m',
    tfTag: 'M5',
    swingIdx: 2,
    t1Ms: 1_000_000,
    t2Ms: 1_300_000,
    formationTimeMs: 1_300_000,
    confirmationTimeMs: 1_600_000,
    topPivotTimeMs: 1_000_000,
    bottomPivotTimeMs: 1_300_000,
    top: 2010,
    bottom: 2005,
    isMitigated: false,
    baseColor: isBull ? '#00e676' : '#ff5252',
    baseWidth: 2,
    baseStyle: 'solid',
    isBullish: isBull,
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
    conciseRoleTag: isBull ? 'Flag-BU' : 'Flag-BE',
    fullChainRoleTag: isBull ? 'Flag-BU' : 'Flag-BE',
    displayLabel: isBull ? 'M5 BU' : 'M5 BE',
    drawColor: isBull ? '#00e676' : '#ff5252',
    drawWidth: 2,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    hasReaction: false,
    ...overrides,
  };
}

function makeHourlyZigZagTrend(startMs: number, countBars: number): Candle[] {
  const bars: Candle[] = [];
  for (let i = 0; i < countBars; i++) {
    const t = startMs + i * 60_000;
    const cycle = i % 120;
    let base = 2000 + Math.floor(i / 120) * 6;
    if (cycle < 25) base += cycle * 0.9;
    else if (cycle < 45) base += 22.5 - (cycle - 25) * 0.55;
    else if (cycle < 75) base += 11.5 + (cycle - 45) * 1.1;
    else if (cycle < 95) base += 44.5 - (cycle - 75) * 0.95;
    else base += 25.5 - (cycle - 95) * 0.7;

    const open = base;
    const close = cycle < 25 || (cycle >= 45 && cycle < 75) ? base + 0.6 : base - 0.6;
    const high = Math.max(open, close) + 0.4;
    const low = Math.min(open, close) - 0.4;
    bars.push({ timestamp: t, open, high, low, close, volume: 100 });
  }
  return bars;
}

describe('Direction consistency guarantees (Bullish=BUY, Bearish=SELL)', () => {
  it('never lets an opposite-direction box absorb a node or inherit cross-polarity isLSBull in Step 4', () => {
    const settings: FlagProSettings = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    settings.removeOverlapping = true;
    settings.overlapThreshold = 0.7;
    settings.enableLS = true;

    const tfMs = 300_000; // 5m
    const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
    const rawBars: Array<[number, number, number, number]> = [
      [120, 121, 118, 119], // 0
      [119, 119, 114, 115], // 1
      [115, 115, 108, 109], // 2
      [109, 110, 100, 105], // 3: p1 Low @ 100
      [105, 115, 104, 113], // 4: p2 High @ 115
      [113, 114, 110.0, 112], // 5: p3 Low @ 110.0 -> bull flag [110..115]
      [112, 122, 111.5, 121], // 6: bullish BO (>115) & p4 High @ 122
      [121, 121, 110.6, 112], // 7: p5 Low @ 110.6 (above 110.0)
      [112, 115.3, 111.2, 114.5], // 8: p6 High @ 115.3 -> overlaps [110..115]
      [114.5, 114.8, 104, 105], // 9: bearish BO (<110.6) -> bear flag [110.6..115.3]
      [105, 106, 101, 102], // 10: p7 Low @ 101
      [102, 104, 100, 101], // 11
    ];

    const tfCandles: Candle[] = rawBars.map(([o, h, l, c], idx) => ({
      timestamp: t0 + idx * tfMs,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: 100,
    }));

    const pivots: ZigZagPivot[] = [
      { barIndex: 0, timestampMs: tfCandles[0].timestamp, price: 121, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 3, timestampMs: tfCandles[3].timestamp, price: 100, isHigh: false, label: 'LL', confirmed: true },
      { barIndex: 4, timestampMs: tfCandles[4].timestamp, price: 115, isHigh: true, label: 'LH', confirmed: true },
      { barIndex: 5, timestampMs: tfCandles[5].timestamp, price: 110, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 6, timestampMs: tfCandles[6].timestamp, price: 122, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 7, timestampMs: tfCandles[7].timestamp, price: 110.6, isHigh: false, label: 'HL', confirmed: true },
      { barIndex: 8, timestampMs: tfCandles[8].timestamp, price: 115.3, isHigh: true, label: 'LH', confirmed: true },
      { barIndex: 10, timestampMs: tfCandles[10].timestamp, price: 101, isHigh: false, label: 'LL', confirmed: true },
    ];

    const ipRegistry = new IndependentPivotRegistry(settings, 0.01);
    ipRegistry.upsertPivot({
      timestampMs: tfCandles[0].timestamp,
      price: 121,
      isHigh: true,
      tf: '5m',
      hasIP: true,
      fromBoxEdgeLock: true,
    });

    const boxes = detectTimeframeFlagBoxes({
      tf: '5m',
      pivots,
      tfCandles,
      chartCandles: tfCandles,
      chartTf: '5m',
      settings,
      ipRegistry,
      pointSize: 0.01,
      limitStartTimeMs: 0,
    });

    const bullBoxes = boxes.filter((b) => b.isBullish);
    const bearBoxes = boxes.filter((b) => !b.isBullish);
    expect(bullBoxes.length).toBeGreaterThanOrEqual(1);
    expect(bearBoxes.length).toBeGreaterThanOrEqual(1);

    const hasOverlappingOppositePair = bullBoxes.some((bull) =>
      bearBoxes.some((bear) => {
        const timeOverlap = !(bull.t2Ms < bear.t1Ms || bear.t2Ms < bull.t1Ms);
        const interH = Math.min(bull.top, bear.top) - Math.max(bull.bottom, bear.bottom);
        const r1 = bull.top > bull.bottom ? interH / (bull.top - bull.bottom) : 0;
        return timeOverlap && r1 > settings.overlapThreshold;
      }),
    );
    expect(hasOverlappingOppositePair).toBe(true);

    for (const b of boxes) {
      expect(resolveTradeDirection(b, settings)).toBe(b.isBullish);
      expect(getEffectiveBoxBullish(b, settings)).toBe(b.isBullish);
      if (b.isPreIP) {
        expect(b.isLSBull).toBe(b.isBullish);
      }
    }
    for (const bear of bearBoxes) {
      expect(bear.isLSBull).toBe(false);
    }
  });

  it('clears stale isLSBull & targetIPIsHigh when usingCrossTf recomputes LS/Origin', () => {
    const settings: FlagProSettings = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    settings.timeframes['4h'].useAsIndepPivot = true;

    const staleBox = makeBox({
      id: 'bear-with-stale-ls',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      isPreIP: true,
      isLSBull: true,
      targetIPTimeMs: 2_000_000,
      targetIPIsHigh: true,
      rsTags: ['LS'],
    });

    const h4Ip: IndependentPivotItem = {
      id: 'ip-h4-1',
      timestampMs: 500_000,
      price: 2050,
      isHigh: true,
      tfTags: ['H4'],
      sourceTfs: ['4h'],
      hasIP: true,
      fromBoxEdgeLock: true,
      pending: false,
      color: '#ffffff',
    };

    processOriginAndLSBoxes({
      boxes: [staleBox],
      indepPivots: [h4Ip],
      settings,
    });

    expect(staleBox.isPreIP).toBe(false);
    expect(staleBox.isLSBull).toBe(false);
    expect(staleBox.targetIPIsHigh).toBe(false);
    expect(staleBox.rsTags).not.toContain('LS');
    expect(resolveTradeDirection(staleBox, settings)).toBe(false);
    expect(getEffectiveBoxBullish(staleBox, settings)).toBe(false);
  });

  it('evaluates direct node reaction using settings-aware getEffectiveBoxBullish', () => {
    const settings: FlagProSettings = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    settings.enableSwap = false;
    settings.enableProximityRadar = false;
    settings.enableReactionRadar = true;

    // A bullish Demand box with leftover isSwap=true, isSwapBull=false when enableSwap=false
    const box = makeBox({
      id: 'bull-swap-disabled',
      isBullish: true,
      isSwap: true,
      isSwapBull: false,
      top: 2010,
      bottom: 2005,
      confirmationTimeMs: 1_180_000,
    });

    const chartCandles: Candle[] = [
      { timestamp: 1_000_000, open: 2000, high: 2012, low: 1999, close: 2011, volume: 50 },
      { timestamp: 1_300_000, open: 2011, high: 2014, low: 2004, close: 2009, volume: 50 },
      { timestamp: 1_600_000, open: 2009, high: 2012, low: 2007, close: 2011, volume: 50 },
      { timestamp: 1_900_000, open: 2011, high: 2018, low: 2010, close: 2017, volume: 50 },
    ];

    const highPivotOnly: ZigZagPivot[] = [
      { barIndex: 2, timestampMs: 1_600_000, price: 2011, isHigh: true, label: 'HH', confirmed: true },
      { barIndex: 3, timestampMs: 1_900_000, price: 2004, isHigh: false, label: 'LL', confirmed: true },
    ];

    detectBoxStructuralReactions({
      activeBoxes: [box],
      backgroundMicroBoxes: [],
      chartZigZag: highPivotOnly,
      chartCandles,
      chartTf: '5m',
      mtfCandles: { '5m': chartCandles },
      settings,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    expect(box.hasReaction).toBe(false);
    expect(getEffectiveBoxBullish(box, settings)).toBe(true);
  });

  it('enforces Buy/Sell geometry, labels, and identity across simulateFlagProTrades & runBacktestSync', () => {
    const startMs = Date.UTC(2026, 1, 1, 0, 0, 0);
    const m1 = makeHourlyZigZagTrend(startMs, 60 * 48); // 48 hours of 1m bars
    const mtfCandles: MtfCandleMap = {};
    for (const tf of TF_TOP_DOWN_ORDER) {
      mtfCandles[tf] = buildHtfFromM1(m1, tf, 'ny_close');
    }

    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS);
    settings.enableOInner = true;
    settings.enableLS = true;
    settings.enableRS = true;
    settings.enableSwap = true;
    settings.enableDP = true;
    settings.timeframes['4h'].showMouth = true;
    settings.timeframes['1h'].showMouth = true;

    const bullNode = makeBox({
      id: 'synth-bull-rs',
      tf: '5m',
      tfTag: 'M5',
      isBullish: true,
      isBOFlag: true,
      isRSBull: true,
      top: 2020,
      bottom: 2015,
      t1Ms: startMs + 30 * 60_000,
      t2Ms: startMs + 45 * 60_000,
      confirmationTimeMs: startMs + 50 * 60_000,
    });
    const bearNode = makeBox({
      id: 'synth-bear-origin',
      tf: '5m',
      tfTag: 'M5',
      isBullish: false,
      isOInner: true,
      isOInnerBull: false,
      originSourceTfTag: 'H1',
      top: 2045,
      bottom: 2040,
      t1Ms: startMs + 40 * 60_000,
      t2Ms: startMs + 55 * 60_000,
      confirmationTimeMs: startMs + 60 * 60_000,
    });

    for (const b of [bullNode, bearNode]) {
      const id = buildNodeIdentity(b, settings, 0);
      b.identity = id;
      b.nodeTypeKey = formatNodeName(id, { showRefTf: true });
      b.displayLabel = formatNodeName(id, { showRefTf: true });
    }

    const { allEvaluatedTrades } = simulateFlagProTrades({
      boxes: [bullNode, bearNode],
      indepPivots: [],
      chartCandles: m1,
      mtfCandles,
      settings,
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
    });

    expect(allEvaluatedTrades.length).toBeGreaterThanOrEqual(1);
    for (const t of allEvaluatedTrades) {
      const box = t.boxId === bullNode.id ? bullNode : bearNode;
      expect(t.isBuy).toBe(box.isBullish);
      expect(t.identity?.isBullish).toBe(t.isBuy);
      expect(t.nodeName?.includes(t.isBuy ? ' ▲ ' : ' ▼ ')).toBe(true);
      expect(t.entryPrice).toBe(t.isBuy ? box.top : box.bottom);
      if (t.isBuy) {
        expect(t.slPrice).toBeLessThan(t.entryPrice);
        expect(t.tp1).toBeGreaterThan(t.entryPrice);
      } else {
        expect(t.slPrice).toBeGreaterThan(t.entryPrice);
        expect(t.tp1).toBeLessThan(t.entryPrice);
      }
      for (const mode of STOP_LOSS_MODES_ORDER) {
        const m = t.slModes[mode];
        expect(m).toBeDefined();
        if (t.isBuy) expect(m.slPrice).toBeLessThan(t.entryPrice);
        else expect(m.slPrice).toBeGreaterThan(t.entryPrice);
      }
    }

    const bt = runBacktestSync({
      spec: {
        id: 'dir-consistency-synth',
        symbol: 'XAUUSD',
        fromMs: startMs + 12 * 3_600_000,
        toMs: startMs + 36 * 3_600_000,
        stepSec: 300,
        spreadPips: 2,
        htfAlignment: 'ny_close',
        warmupMs: 12 * 3_600_000,
        runoffMs: 12 * 3_600_000,
        pointSize: 0.01,
        digits: 2,
        settings,
      },
      m1,
      segments: 1,
    });

    expect(bt.trades.length).toBeGreaterThanOrEqual(1);
    for (const tr of bt.trades) {
      expect(tr.identity?.isBullish ?? tr.isBuy).toBe(tr.isBuy);
      expect(tr.nodeName?.includes(tr.isBuy ? ' ▲ ' : ' ▼ ')).toBe(true);
      if (tr.isBuy) {
        expect(tr.entryPrice).toBeCloseTo(tr.boxGeometry.top, 6);
        expect(tr.slPrice).toBeLessThan(tr.entryPrice);
        expect(tr.tp1).toBeGreaterThan(tr.entryPrice);
      } else {
        expect(tr.entryPrice).toBeCloseTo(tr.boxGeometry.bottom, 6);
        expect(tr.slPrice).toBeGreaterThan(tr.entryPrice);
        expect(tr.tp1).toBeLessThan(tr.entryPrice);
      }
      for (const mode of STOP_LOSS_MODES_ORDER) {
        const m = tr.slModes[mode];
        expect(m).toBeDefined();
        if (tr.isBuy) expect(m.slPrice).toBeLessThan(tr.entryPrice);
        else expect(m.slPrice).toBeGreaterThan(tr.entryPrice);
      }
    }
  });

  it('simulates BUY for M1 ▲ Mouth(H4) and SELL for M1 ▼ Mouth(H4) even when 1m showBoxes is false', () => {
    for (const bearish of [false, true]) {
      const s = buildOriginScenario({ mouthAtBreak: true, bearish });
      const d = scenarioSettings();
      const settings: FlagProSettings = {
        ...d,
        smartDisplayMode: true,
        historyDaysBack: 0,
        timeframes: {
          ...d.timeframes,
          '4h': { ...d.timeframes['4h'], useAsIndepPivot: true, showMouth: true },
          '5m': { ...d.timeframes['5m'], showBoxes: true },
          '1m': { ...d.timeframes['1m'], showBoxes: false, visibleRoles: { ...d.timeframes['1m'].visibleRoles, flag: false } },
        },
      };

      const runWith1m = (candles1m: Candle[]) => {
        const m5 = resampleCandles(candles1m, '5m');
        return runFlagProPipeline({
          symbol: 'XAUUSD',
          chartTf: '5m',
          chartCandles: m5,
          mtfCandles: {
            '4h': resampleCandles(candles1m, '4h'),
            '1h': resampleCandles(candles1m, '1h'),
            '15m': resampleCandles(candles1m, '15m'),
            '5m': m5,
            '1m': candles1m,
          },
          settings,
          pointSize: 0.01,
          digits: 2,
        });
      };

      const probe = runWith1m(s.candles1m);
      const mouthBox = probe.visibleBoxes.find((b) => b.tf === '1m' && b.mouthLinks?.length);
      expect(mouthBox).toBeDefined();
      expect(mouthBox!.isBullish).toBe(!bearish);

      // Inject a clean pullback candle to the mouth box's entry edge after it departs in the tail leg
      const pbTime = mouthBox!.confirmationTimeMs + 5 * 60_000;
      const pbIdx = s.candles1m.findIndex((c) => c.timestamp >= pbTime);
      expect(pbIdx).toBeGreaterThan(0);
      const candlesWithPb = s.candles1m.map((c, idx) =>
        idx === pbIdx
          ? bearish
            ? { ...c, high: mouthBox!.bottom + 0.3 }
            : { ...c, low: mouthBox!.top - 0.3 }
          : c,
      );

      const snap = runWith1m(candlesWithPb);
      const mouthTradeActive = snap.trades.find((t) => t.boxId === mouthBox!.id);
      const mouthTradeEval = snap.allEvaluatedTrades.find((t) => t.boxId === mouthBox!.id);
      expect(mouthTradeActive).toBeDefined();
      expect(mouthTradeEval).toBeDefined();
      expect(mouthTradeActive!.isBuy).toBe(!bearish);
      expect(mouthTradeActive!.nodeName).toMatch(bearish ? /^M1 ▼ .*Mouth\(H4\)$/ : /^M1 ▲ .*Mouth\(H4\)$/);

      const boxById = new Map(snap.boxes.map((b) => [b.id, b]));
      for (const tr of snap.allEvaluatedTrades) {
        const box = boxById.get(tr.boxId);
        expect(box).toBeDefined();
        expect(tr.isBuy).toBe(box!.isBullish);
        expect(tr.identity?.isBullish).toBe(tr.isBuy);
        if (tr.isBuy) {
          expect(tr.entryPrice).toBe(box!.top);
          expect(tr.slPrice).toBeLessThan(box!.bottom);
        } else {
          expect(tr.entryPrice).toBe(box!.bottom);
          expect(tr.slPrice).toBeGreaterThan(box!.top);
        }
      }
    }
  });
});
