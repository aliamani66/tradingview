import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { buildAlternatingPivots } from '../engine/zigzagEngine';
import { runFlagProPipeline } from '../engine/pipeline';
import { resampleCandles } from '../engine/mtfDataManager';
import { calculateSetupStopLoss } from '../engine/tradeStopLoss';
import { isQualifiedGoldenKing, isToxicPattern } from '../engine/tradeFilters';
import { buildFlagProTradesCsv } from '../engine/tradeSimulator';
import {
  buildChainAnalytics,
  buildFourSlModeBattle,
  buildPatternKingsLeaderboard,
  computePortfolioSimulation,
} from '../dashboard/analyticsEngine';
import {
  ALL_ROLES_VISIBLE,
  DEFAULT_FLAGPRO_SETTINGS,
  FlagProSettings,
  ONLY_ORIGIN_VISIBLE,
} from '../types';

function makeSyntheticTrendWithFlags(
  startTsMs: number,
  stepMs: number,
  legs: Array<{ target: number; bars: number }>
): Candle[] {
  const out: Candle[] = [];
  let curPrice = 2000;
  let ts = startTsMs;

  for (const leg of legs) {
    const delta = (leg.target - curPrice) / leg.bars;
    for (let i = 0; i < leg.bars; i++) {
      const open = curPrice;
      const close = curPrice + delta;
      const wick = Math.abs(delta) * 0.25 + 0.2;
      const high = Math.max(open, close) + wick;
      const low = Math.min(open, close) - wick;
      out.push({
        timestamp: ts,
        open: Number(open.toFixed(2)),
        high: Number(high.toFixed(2)),
        low: Number(low.toFixed(2)),
        close: Number(close.toFixed(2)),
        volume: 100,
        spread: 15,
      });
      curPrice = close;
      ts += stepMs;
    }
  }
  return out;
}

describe('FlagPro Isolated Engine Suite', () => {
  it('1. guarantees 100% strict High <-> Low alternation in both ZigZag modes with zero consecutive same-polarity pivots', () => {
    const candles = makeSyntheticTrendWithFlags(1_700_000_000_000, 900_000, [
      { target: 2050, bars: 12 },
      { target: 2025, bars: 8 },
      { target: 2080, bars: 14 },
      { target: 2060, bars: 7 },
      { target: 2110, bars: 15 },
      { target: 2040, bars: 16 },
      { target: 2065, bars: 8 },
      { target: 2010, bars: 15 },
    ]);

    // Inject an outside bar in the middle to verify outside-bar handling
    candles[25] = {
      ...candles[25],
      open: 2040,
      close: 2055,
      high: 2095,
      low: 2018,
    };

    const tvPivots = buildAlternatingPivots(
      candles,
      {
        ...DEFAULT_FLAGPRO_SETTINGS.zigzag,
        mode: 'tv_standard',
        depth: 8,
        backstep: 2,
      },
      0.01
    );

    expect(tvPivots.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < tvPivots.length; i++) {
      expect(tvPivots[i].isHigh).not.toBe(tvPivots[i - 1].isHigh);
    }

    const fpPivots = buildAlternatingPivots(
      candles,
      {
        ...DEFAULT_FLAGPRO_SETTINGS.zigzag,
        mode: 'flagpro_swing',
        swingBars: 4,
      },
      0.01
    );

    expect(fpPivots.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < fpPivots.length; i++) {
      expect(fpPivots[i].isHigh).not.toBe(fpPivots[i - 1].isHigh);
    }
  });

  it('2. detects confirmed corrective Flag Boxes, extends until mitigation, and assigns structural labels', () => {
    const m15Candles = makeSyntheticTrendWithFlags(1_700_000_000_000, 900_000, [
      { target: 1980, bars: 10 }, // initial Low
      { target: 2040, bars: 14 }, // High 1
      { target: 2015, bars: 9 },  // Higher Low pullback (Flag 1)
      { target: 2075, bars: 15 }, // Breakout above 2040 -> confirms Bullish Flag 1!
      { target: 2050, bars: 9 },  // Higher Low pullback (Flag 2)
      { target: 2105, bars: 14 }, // Breakout above 2075 -> confirms Bullish Flag 2!
      { target: 2005, bars: 20 }, // Deep drop mitigating Flag 2 and Flag 1!
    ]);

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      historyDaysBack: 0,
      zigzag: {
        ...DEFAULT_FLAGPRO_SETTINGS.zigzag,
        mode: 'tv_standard',
        depth: 8,
        backstep: 2,
      },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true, useAsIndepPivot: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false, useAsIndepPivot: false },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: m15Candles,
      mtfCandles: { '15m': m15Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    expect(snap.boxes.length).toBeGreaterThanOrEqual(2);
    expect(snap.boxes.some((b) => b.isMitigated)).toBe(true);
    expect(snap.boxes.every((b) => b.displayLabel.startsWith('M15 ['))).toBe(true);
  });

  it('3. locks 4h Box Top/Bottom as Independent Pivots (when 4h useAsIndepPivot is checked) and suppresses 15m corrective boxes on those exact 4h pivots', () => {
    // Construct a macro 4h wave (~260 H4 bars -> resampled from M15 or generated on M15)
    // Easier: generate M15 candles with large macro legs (each leg 10 H4 bars = 160 M15 bars)
    const m15Candles = makeSyntheticTrendWithFlags(1_700_000_000_000, 900_000, [
      { target: 1950, bars: 96 },  // Macro Low
      { target: 2060, bars: 128 }, // Macro High (P1 of H4 Flag)
      { target: 2010, bars: 96 },  // Macro Higher Low (P2 of H4 Flag)
      { target: 2120, bars: 144 }, // Macro Breakout above 2060 -> confirms H4 Flag!
      { target: 2090, bars: 80 },
    ]);
    const h4Candles = resampleCandles(m15Candles, '4h');

    const baseSettings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      historyDaysBack: 0,
      zigzag: {
        ...DEFAULT_FLAGPRO_SETTINGS.zigzag,
        mode: 'tv_standard',
        depth: 8,
        backstep: 2,
      },
      removeOverlapping: false,
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'],
          showBoxes: false, // Even with 4h box display OFF, lock still works!
          useAsIndepPivot: true,
        },
        '15m': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'],
          showBoxes: true,
          useAsIndepPivot: false,
        },
        '5m': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'],
          showBoxes: false,
          useAsIndepPivot: false,
        },
      },
    };

    const withLock = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: m15Candles,
      mtfCandles: { '4h': h4Candles, '15m': m15Candles },
      settings: baseSettings,
      pointSize: 0.01,
      digits: 2,
    });

    // Verify 4h Box edges produced at least 2 Locked Independent Pivots (IP-H and IP-L)
    expect(withLock.stats.lockedIndepPivots).toBeGreaterThanOrEqual(2);
    // Verify 4h boxes themselves are NOT rendered because `4h.showBoxes === false`
    expect(withLock.visibleBoxes.every((b) => b.tf === '15m')).toBe(true);
    // Verify no 15m box uses the locked 4h IP-H or IP-L as its Top/Bottom pivot!
    for (const ip of withLock.independentPivots) {
      if (!ip.fromBoxEdgeLock) continue;
      const collidingM15Box = withLock.boxes.find(
        (b) =>
          b.tf === '15m' &&
          ((ip.isHigh && Math.abs(b.topPivotTimeMs - ip.timestampMs) === 0 && Math.abs(b.top - ip.price) < 0.02) ||
            (!ip.isHigh && Math.abs(b.bottomPivotTimeMs - ip.timestampMs) === 0 && Math.abs(b.bottom - ip.price) < 0.02))
      );
      expect(collidingM15Box).toBeUndefined();
    }
  });

  it('4. computes Phase 6 4-mode Stop Loss with Min/Max pip clamping, Golden Kings filtering, and CSV export', () => {
    const candles = makeSyntheticTrendWithFlags(1_700_000_000_000, 300_000, [
      { target: 2010, bars: 20 },
      { target: 2002, bars: 10 },
      { target: 2025, bars: 20 },
      { target: 2008, bars: 10 }, // pullback touching entry
      { target: 2045, bars: 25 }, // rally to TP4
    ]);

    const slFixed = calculateSetupStopLoss({
      isBuy: true,
      entryPrice: 2010,
      patternHigh: 2010,
      patternLow: 2002,
      boxHeight: 8,
      evalTimeMs: candles[29].timestamp,
      atrCandles: candles,
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'fixed_pips', slFixedPips: 3, slMaxPips: 200 },
      pipSize: 0.1,
      pointSize: 0.01,
      digits: 2,
    });
    expect(slFixed).toBeCloseTo(2001.7, 2);

    const slAtr = calculateSetupStopLoss({
      isBuy: true,
      entryPrice: 2010,
      patternHigh: 2010,
      patternLow: 2002,
      boxHeight: 8,
      evalTimeMs: candles[29].timestamp,
      atrCandles: candles,
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'atr_buffer', slAtrMultiplier: 0.5, slMaxPips: 200 },
      pipSize: 0.1,
      pointSize: 0.01,
      digits: 2,
    });
    expect(slAtr).toBeLessThan(2002);

    expect(isQualifiedGoldenKing('5m', 'OInner-BU > RS-BU', DEFAULT_FLAGPRO_SETTINGS)).toBe(true);
    expect(isQualifiedGoldenKing('15m', 'Flag-BU', DEFAULT_FLAGPRO_SETTINGS)).toBe(false);
    expect(isToxicPattern('LS-BE > RS-BE')).toBe(true);

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '5m',
      chartCandles: candles,
      mtfCandles: { '5m': candles },
      settings: {
        ...DEFAULT_FLAGPRO_SETTINGS,
        historyDaysBack: 0,
        zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
        timeframes: {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
          '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false },
          '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: false },
          '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: true },
        },
      },
      pointSize: 0.01,
      digits: 2,
    });

    const csv = buildFlagProTradesCsv('XAUUSD', snap.trades, 2);
    expect(csv.startsWith('Symbol,Timeframe,Role')).toBe(true);

    const sim = computePortfolioSimulation(snap.allEvaluatedTrades, {
      startingBalance: 100,
      lotSize: 0.04,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      exitModel: 'scale_out_be',
    });
    expect(sim.curve.length).toBe(snap.allEvaluatedTrades.length + 1);
    const kings = buildPatternKingsLeaderboard(sim.evaluatedTrades);
    expect(Array.isArray(kings)).toBe(true);
    const battle = buildFourSlModeBattle(snap.allEvaluatedTrades, {
      startingBalance: 100,
      lotSize: 0.04,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      exitModel: 'scale_out_be',
    });
    expect(battle.length).toBe(4);
  });

  it('5. supports per-timeframe visibleRoles (e.g. ONLY Origin on 15m, ALL on 5m) and cross-TF 5m Origin for 1h Independent Pivots', () => {
    const m5Candles = makeSyntheticTrendWithFlags(1_700_000_000_000, 300_000, [
      { target: 1960, bars: 60 },
      { target: 2050, bars: 84 }, // H1 High 1
      { target: 2010, bars: 60 }, // H1 Higher Low (confirms H1 Flag -> locks IP-H & IP-L!)
      { target: 2100, bars: 96 }, // Breakout above 2050 + internal M5 pullbacks
      { target: 2080, bars: 12 }, // M5 pullback after peak
      { target: 2060, bars: 16 }, // Bearish break -> M5 Origin-BE!
      { target: 2070, bars: 10 }, // Second M5 pullback (non-Origin plain Flag)
      { target: 2040, bars: 18 },
    ]);
    const m15Candles = resampleCandles(m5Candles, '15m');
    const h1Candles = resampleCandles(m5Candles, '1h');

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      historyDaysBack: 0,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '1h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1h'], useAsIndepPivot: true, showBoxes: false },
        '15m': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'],
          showBoxes: true,
          visibleRoles: { ...ONLY_ORIGIN_VISIBLE },
          originIpSource: '1h',
        },
        '5m': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'],
          showBoxes: true,
          visibleRoles: { ...ALL_ROLES_VISIBLE },
          originIpSource: '1h',
        },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'EURUSD',
      chartTf: '5m',
      chartCandles: m5Candles,
      mtfCandles: { '1h': h1Candles, '15m': m15Candles, '5m': m5Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    // Every visible 15m box MUST be an Origin box (`isOInner === true`)!
    const visibleM15 = snap.visibleBoxes.filter((b) => b.tf === '15m');
    expect(visibleM15.every((b) => b.isOInner)).toBe(true);
    // Origin boxes anchored to H1 carry `originSourceTfTag === 'H1'`
    const anyH1Origin = snap.boxes.some((b) => b.isOInner && b.originSourceTfTag === 'H1');
    expect(anyH1Origin).toBe(true);
  });

  it('6. generates non-zero active chart trades on XAUUSD (2-digit wide-range instrument) with autoDrawTrades enabled by default', () => {
    expect(DEFAULT_FLAGPRO_SETTINGS.autoDrawTrades).toBe(true);
    expect(DEFAULT_FLAGPRO_SETTINGS.tradeMacroTFs).toBe(true);

    // Wide-range Gold ($14 box height) starting from 2000 -> 1975 (prevL) -> 2030 -> 2016 -> 2048 -> 2029 (pullback!) -> 2095!
    const goldM15 = makeSyntheticTrendWithFlags(1_700_000_000_000, 900_000, [
      { target: 1975, bars: 10 }, // Establishes initial prevL = 1975
      { target: 2030, bars: 14 }, // High 1 = 2030
      { target: 2016, bars: 10 }, // Higher Low = 2016 ($14 box height > old 40*0.01=$0.40 cap!)
      { target: 2048, bars: 12 }, // Breakout above 2030!
      { target: 2029, bars: 8 },  // Pullback into 2030 entry without hitting < 2016 SL!
      { target: 2095, bars: 18 }, // Surge hitting TP1..TP4!
    ]);

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: goldM15,
      mtfCandles: { '15m': goldM15 },
      settings: {
        ...DEFAULT_FLAGPRO_SETTINGS,
        historyDaysBack: 0,
        zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 8, backstep: 2 },
        timeframes: {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
          '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false },
          '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true },
          '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false },
        },
      },
      pointSize: 0.01,
      digits: 2,
    });

    expect(snap.trades.length).toBeGreaterThanOrEqual(1);
    for (const tr of snap.trades) {
      if (tr.isBuy) {
        expect(tr.slPrice).toBeLessThan(tr.entryPrice);
      } else {
        expect(tr.slPrice).toBeGreaterThan(tr.entryPrice);
      }
    }
  });

  it('7. builds Two-Layer Node Passports (LS ➔ H4 / Origin ⬅ H4 + Persian description) and all 3 Structural Chains (Evolution, Causal/Swap Gen, Fractal HTF ⊃ LTF)', () => {
    // Macro H4 structure (48 M5 bars = 1 H4 bar; 8..10 H4 bars per macro leg = 384..480 M5 bars)
    // with internal M15 & M5 flags, pullbacks into unmitigated H4 Flag zone, and swap breaks!
    const m5Candles = makeSyntheticTrendWithFlags(1_700_000_000_000, 300_000, [
      { target: 1940, bars: 384 }, // 8 H4 bars -> Macro Low @ 1940
      { target: 2060, bars: 480 }, // 10 H4 bars -> Macro High 1 (locks H4 IP-H @ ~2060)
      { target: 2010, bars: 384 }, // 8 H4 bars -> Macro Higher Low (locks H4 IP-L @ ~2010)
      { target: 2035, bars: 20 },  // M5 rally inside H4 Flag zone
      { target: 2022, bars: 14 },  // M5 Higher Low inside H4 Flag zone!
      { target: 2115, bars: 480 }, // 10 H4 bars -> Breakout above 2060 confirms H4 Flag!
      { target: 2092, bars: 18 },  // M5 pullback after 2115 peak
      { target: 2075, bars: 22 },  // Bearish break -> M5 Origin / Flag
      { target: 2088, bars: 14 },  // M5 pullback
      { target: 2018, bars: 192 }, // 4 H4 bars -> Drop into unmitigated H4 Flag zone (2010..2060), creating Swap!
      { target: 2042, bars: 20 },  // M5 bounce inside H4 Flag
      { target: 2026, bars: 14 },  // M5 HL inside H4 Flag!
      { target: 2075, bars: 96 },  // Bullish break -> M5 Flag nested inside H4[Flag-BU]!
    ]);
    const m15Candles = resampleCandles(m5Candles, '15m');
    const h4Candles = resampleCandles(m5Candles, '4h');

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      historyDaysBack: 0,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
      removeOverlapping: false,
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'],
          showBoxes: false, // Hidden on chart, yet still powers IP locks AND Fractal Nesting!
          useAsIndepPivot: true,
        },
        '15m': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'],
          showBoxes: true,
          useAsIndepPivot: false,
        },
        '5m': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'],
          showBoxes: true,
          useAsIndepPivot: false,
        },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '5m',
      chartCandles: m5Candles,
      mtfCandles: { '4h': h4Candles, '15m': m15Candles, '5m': m5Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    expect(snap.boxes.length).toBeGreaterThan(0);
    // Every active box must carry a populated `passport`
    expect(snap.boxes.every((b) => !!b.passport)).toBe(true);

    // Verify Two-Layer Node Title & Persian Description for H4-anchored LS or Origin boxes
    const h4LinkedBoxes = snap.boxes.filter(
      (b) => b.passport?.anchorIp?.tfLabel === 'H4'
    );
    expect(h4LinkedBoxes.length).toBeGreaterThanOrEqual(1);
    for (const b of h4LinkedBoxes) {
      expect(
        b.displayLabel.includes('➔ H4') || b.displayLabel.includes('⬅ H4')
      ).toBe(true);
      expect(b.passport!.descriptionFa.includes('تایم H4')).toBe(true);
      expect(b.passport!.evolutionChain.length).toBeGreaterThanOrEqual(2);
    }

    // Verify Fractal MTF Nesting (`H4[...] ⊃ ...`) works even when `4h.showBoxes === false`!
    const nestedInH4 = snap.boxes.filter((b) =>
      b.passport?.fractalParents.some((p) => p.tf === '4h')
    );
    expect(nestedInH4.length).toBeGreaterThanOrEqual(1);
    expect(nestedInH4[0].passport!.fractalChainText.includes('H4[')).toBe(true);
    expect(nestedInH4[0].passport!.fractalChainText.includes('⊃')).toBe(true);

    // Verify Dashboard Chain Analytics runs cleanly
    const sim = computePortfolioSimulation(snap.allEvaluatedTrades, {
      startingBalance: 100,
      lotSize: 0.04,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      exitModel: 'scale_out_be',
    });
    const chainStats = buildChainAnalytics(sim.evaluatedTrades);
    expect(Array.isArray(chainStats.byFractalAlignment)).toBe(true);
    expect(Array.isArray(chainStats.bySwapGeneration)).toBe(true);
    expect(Array.isArray(chainStats.byAnchorIpTf)).toBe(true);
  });
});
