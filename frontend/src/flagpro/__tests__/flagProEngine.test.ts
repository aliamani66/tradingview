import { describe, expect, it } from 'vitest';
import { buildAlternatingPivots } from '../engine/zigzagEngine';
import { runFlagProPipeline } from '../engine/pipeline';
import { resolveIndepPivotSourceNodes } from '../engine/reactionEngine';
import { resampleCandles } from '../engine/mtfDataManager';
import { findUnmitigatedHistoricalFrontierCenters } from '../engine/smartProximityEngine';
import { calculateSetupStopLoss } from '../engine/tradeStopLoss';
import { isQualifiedGoldenKing, isToxicPattern } from '../engine/tradeFilters';
import { buildFlagProTradesCsv } from '../engine/tradeSimulator';
import {
  makeSyntheticTrendWithFlags,
  runPassportPipeline,
  runVisibleRolesPipeline,
} from './fixtures/legacyPipelines';
import {
  buildChainAnalytics,
  buildFourSlModeBattle,
  buildPatternKingsLeaderboard,
  computePortfolioSimulation,
} from '../dashboard/analyticsEngine';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FLAGPRO_TF_LABELS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  IndependentPivotItem,
  ONLY_ORIGIN_VISIBLE,
} from '../types';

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
    expect(snap.boxes.every((b) => b.displayLabel.startsWith('M15 ') && !b.displayLabel.includes('['))).toBe(true);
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
    const snap = runVisibleRolesPipeline();

    // Every visible 15m box MUST be an Origin box (`isOInner === true`)!
    const visibleM15 = snap.visibleBoxes.filter((b) => b.tf === '15m');
    expect(visibleM15.every((b) => b.isOInner)).toBe(true);
    // Origin boxes anchored to H1 carry `originSourceTfTag === 'H1'`
    const anyH1Origin = snap.boxes.some((b) => b.isOInner && b.originSourceTfTag === 'H1');
    expect(anyH1Origin).toBe(true);
  });

  it('6. populates active trades and 4-mode SL evaluation for Dashboard & click-to-inspect with clean chart default (autoDrawTrades=false)', () => {
    expect(DEFAULT_FLAGPRO_SETTINGS.enableTradeSimulation).toBe(true);
    expect(DEFAULT_FLAGPRO_SETTINGS.autoDrawTrades).toBe(false);
    expect(DEFAULT_FLAGPRO_SETTINGS.tradeMacroTFs).toBe(true);
    expect(DEFAULT_FLAGPRO_SETTINGS.smartDisplayMode).toBe(true);
    expect(DEFAULT_FLAGPRO_SETTINGS.recentBoxesPerTf).toBe(3);
    expect(DEFAULT_FLAGPRO_SETTINGS.maxProximityBoxesPerSide).toBe(2);
    expect(DEFAULT_FLAGPRO_SETTINGS.maxReactedBoxes).toBe(2);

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
    const snap = runPassportPipeline();

    expect(snap.boxes.length).toBeGreaterThan(0);
    // Every active box must carry a populated `passport`
    expect(snap.boxes.every((b) => !!b.passport)).toBe(true);

    // Verify Two-Layer Node Title & Persian Description for H4-anchored LS or Origin boxes
    const h4LinkedBoxes = snap.boxes.filter(
      (b) => b.passport?.anchorIp?.tfLabel === 'H4'
    );
    expect(h4LinkedBoxes.length).toBeGreaterThanOrEqual(1);
    for (const b of h4LinkedBoxes) {
      expect(b.displayLabel.includes('(H4)')).toBe(true);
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

  it('8. surfaces unmitigated boxes from earlier historical legs when live price approaches them while hiding distant clutter', () => {
    // 1. Far-below unmitigated box (~1930..1940), 2. Target historical box (~2018..2028),
    // 3. Eight newer boxes high up (~2090..2220), 4. Sharp drop today right back to ~2030!
    const m5Candles = makeSyntheticTrendWithFlags(1_700_000_000_000, 300_000, [
      { target: 1900, bars: 12 },
      { target: 1945, bars: 14 },
      { target: 1930, bars: 10 }, // Far-away early Flag (~1930..1945)
      { target: 2030, bars: 18 },
      { target: 2018, bars: 10 }, // Target Historical Flag (~2018..2030) on prior leg!
      { target: 2085, bars: 16 }, // Confirms ~2018..2030 Flag and rallies away!
      { target: 2072, bars: 10 }, // Newer box #1
      { target: 2105, bars: 14 },
      { target: 2093, bars: 10 }, // Newer box #2
      { target: 2128, bars: 14 },
      { target: 2115, bars: 10 }, // Newer box #3
      { target: 2150, bars: 14 },
      { target: 2138, bars: 10 }, // Newer box #4
      { target: 2172, bars: 14 },
      { target: 2160, bars: 10 }, // Newer box #5
      { target: 2195, bars: 14 },
      { target: 2182, bars: 10 }, // Newer box #6
      { target: 2215, bars: 14 },
      { target: 2031, bars: 20 }, // Sharp drop today to 2031 -> right above ~2018..2030 box!
    ]);

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      historyDaysBack: 1, // Even with a tight 1-day backtest window, radar still rescues prior-leg boxes!
      smartDisplayMode: true,
      recentBoxesPerTf: 2, // Only keep last 2 recent boxes
      enableProximityRadar: true,
      proximityAtrMultiplier: 3.5,
      maxProximityBoxesPerSide: 3,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: true },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '5m',
      chartCandles: m5Candles,
      mtfCandles: { '5m': m5Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    // Target ~2018..2030 box from the old leg MUST be surfaced by `proximity_radar`!
    const rescuedOldBox = snap.visibleBoxes.find(
      (b) =>
        b.selectionReason === 'proximity_radar' &&
        b.bottom >= 2015 &&
        b.top <= 2034
    );
    expect(rescuedOldBox).toBeDefined();
    expect(rescuedOldBox!.isMitigated).toBe(false);

    // Anti-clutter check: distant old mitigated/far boxes (e.g. ~1930..1945 or ~2115..2150) are NOT shown!
    const farClutter = snap.visibleBoxes.find(
      (b) => b.top < 1960 || (b.bottom > 2105 && b.selectionReason !== 'recent')
    );
    expect(farClutter).toBeUndefined();
    expect(snap.stats.proximityRadarBoxes).toBeGreaterThanOrEqual(1);
  });

  it('9. discovers unmitigated 1m boxes on deep historical swing segments across multi-week gaps via OHLC bridge verification', () => {
    const t0 = 1_700_000_000_000;
    // Deep historical 1m segment (20 days earlier) with two Bullish 1m Flags:
    // - Box A (~2012..2018): NEVER broken during the 20-day gap -> stays UNMITIGATED!
    // - Box B (~2038..2044): broken during the 20-day gap when bridge dipped to 2030 -> MITIGATED!
    const oldM1Segment = makeSyntheticTrendWithFlags(t0, 60_000, [
      { target: 1995, bars: 12 },
      { target: 2018, bars: 14 },
      { target: 2012, bars: 10 }, // Box A (~2012..2018) -> survives!
      { target: 2044, bars: 16 },
      { target: 2038, bars: 10 }, // Box B (~2038..2044) -> will be mitigated by bridge dip to 2030!
      { target: 2065, bars: 16 },
    ]);

    // Continuous 15m bridge spanning from t0 to 20 days later: starts at 2065, dips to 2030 (mitigating Box B, sparing Box A!), rallies to 2120, then returns to 2050!
    const bridgeStart = oldM1Segment[oldM1Segment.length - 1].timestamp + 900_000;
    const m15BridgeMiddle = makeSyntheticTrendWithFlags(
      bridgeStart,
      900_000,
      [
        { target: 2030, bars: 20 }, // Dips to 2030 (< 2038 -> breaks Box B; > 2012 -> spares Box A!)
        { target: 2120, bars: 40 },
        { target: 2050, bars: 25 },
      ],
      2065
    );

    // Recent 1m tail starting at 2050 with 3 newer high boxes (~2055..2095) so Box A is NOT in `recentBoxesPerTf: 2`, then dropping to 2020 right above Box A!
    const tailStart = m15BridgeMiddle[m15BridgeMiddle.length - 1].timestamp + 900_000;
    const recentM1Tail = makeSyntheticTrendWithFlags(
      tailStart,
      60_000,
      [
        { target: 2068, bars: 14 },
        { target: 2058, bars: 10 }, // Recent M1 box 1
        { target: 2082, bars: 14 },
        { target: 2072, bars: 10 }, // Recent M1 box 2
        { target: 2096, bars: 14 },
        { target: 2086, bars: 10 }, // Recent M1 box 3
        { target: 2108, bars: 14 },
        { target: 2020, bars: 18 }, // Live close = 2020 -> just 2 dollars above old 1m Box A (~2012..2018)!
      ],
      2050
    );

    const fullM15Scout = [
      ...resampleCandles(oldM1Segment, '15m'),
      ...m15BridgeMiddle,
      ...resampleCandles(recentM1Tail, '15m'),
    ];

    // Verify Reverse Unmitigated Frontier Scout pinpoints the old t0 leg near livePrice=2020!
    const centers = findUnmitigatedHistoricalFrontierCenters({
      scoutCandles: fullM15Scout,
      olderThanTsMs: recentM1Tail[0].timestamp,
      livePrice: 2020,
      corridorRadius: 15,
      minClusterSeparationMs: 18 * 3_600_000,
    });
    expect(centers.length).toBeGreaterThanOrEqual(1);

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      recentBoxesPerTf: 2,
      enableProximityRadar: true,
      proximityAtrMultiplier: 5,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: false, useAsIndepPivot: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false, useAsIndepPivot: false },
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: true, useAsIndepPivot: false },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: recentM1Tail,
      mtfCandles: { '15m': fullM15Scout, '1m': recentM1Tail },
      historicalSegments: { '1m': [oldM1Segment] },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    // Box A (~2012..2018) from the 20-day-old 1m segment MUST be alive & surfaced by Proximity Radar!
    const boxA = snap.visibleBoxes.find(
      (b) => b.tf === '1m' && b.segmentIdx === 0 && b.bottom < 2015
    );
    expect(boxA).toBeDefined();
    expect(boxA!.isMitigated).toBe(false);
    expect(boxA!.selectionReason).toBe('proximity_radar');

    // Box B (~2038..2044) WAS broken by the 15m bridge dip to 2030 -> MUST NOT appear as unmitigated!
    const brokenBoxBVisible = snap.visibleBoxes.find(
      (b) => b.tf === '1m' && b.segmentIdx === 0 && b.bottom > 2035
    );
    expect(brokenBoxBVisible).toBeUndefined();
  });

  it('9b. treats the last bar of a deep historical segment as closed, so the pivot it confirms is kept', () => {
    const t0 = 1_700_000_000_000;
    const full = makeSyntheticTrendWithFlags(t0, 60_000, [
      { target: 1995, bars: 12 },
      { target: 2018, bars: 14 },
      { target: 2012, bars: 10 },
      { target: 2044, bars: 16 },
    ]);
    // Cut right where the confirming pivot sits on the final bar: only a closed last bar confirms it
    const segment = full.slice(0, 40);
    const tail = makeSyntheticTrendWithFlags(t0 + 30 * 86_400_000, 60_000, [
      { target: 2050, bars: 30 },
      { target: 2060, bars: 30 },
    ], 2050);
    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: true, useAsIndepPivot: false },
      },
    };
    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: tail,
      mtfCandles: { '1m': tail },
      historicalSegments: { '1m': [segment] },
      settings,
      pointSize: 0.01,
      digits: 2,
    });
    const segBoxes = snap.boxes.filter((b) => b.tf === '1m' && b.segmentIdx === 0);
    expect(segBoxes.some((b) => b.bottom < 2015 && b.top > 2015)).toBe(true);
  });

  it('10. auto-reveals the exact 1m node that caused an HH pivot reaction (even when 1m showBoxes is off and price already crashed far away) without cluttering other 1m boxes', () => {
    // Reproduces exact chart scenario:
    // Left peak (2085) -> drops to 2050 (LL) -> rallies to 2062 (LH: 1m Bearish Flag [2050..2062]!) -> drops to 1995
    // -> several lower swings around 1995..2025 -> spikes up to HH @ 2056 (inside [2050..2062]!) -> crashes down to 1985!
    const m1Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      60_000,
      [
        { target: 2085, bars: 16 }, // Initial peak
        { target: 2050, bars: 14 }, // Low 1 (2050)
        { target: 2062, bars: 10 }, // LH pullback (2062 < 2085) -> [2050..2062] Bearish 1m Flag!
        { target: 2020, bars: 16 }, // Breaks < 2050 -> confirms [2050..2062] Bearish 1m Flag!
        { target: 2030, bars: 10 }, // Another lower 1m Flag [2020..2030] that will get sliced through!
        { target: 1995, bars: 16 }, // Trough low
        { target: 2015, bars: 12 }, // Trough bounce
        { target: 2002, bars: 10 }, // Higher low
        { target: 2056, bars: 18 }, // Sharp HH spike right into [2050..2062] (slices straight through [2020..2030]!)
        { target: 1985, bars: 20 }, // Sharp crash down to 1985 (livePrice is now 70 dollars below 2056!)
      ],
      2040
    );

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      recentBoxesPerTf: 3,
      enableProximityRadar: true,
      enableReactionRadar: true,
      autoRevealM1Reactions: true,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false },
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: false }, // Full 1m boxes OFF!
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: m1Candles,
      mtfCandles: { '1m': m1Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    // The [~2050..2062] 1m Bearish Flag that stopped HH @ ~2056 MUST be auto-revealed!
    const reactedM1 = snap.visibleBoxes.find(
      (b) =>
        b.tf === '1m' &&
        b.hasReaction &&
        b.bottom <= 2056 &&
        b.top >= 2055
    );
    expect(reactedM1).toBeDefined();
    expect(reactedM1!.selectionReason).toBe('reacted_node');
    expect(reactedM1!.lastReactionPivotLabel).toBe('HH');
    expect(snap.stats.reactedRadarBoxes).toBeGreaterThanOrEqual(1);

    // Every visible 1m box (since 1m.showBoxes is false) MUST be either a verified reacted node OR an active live-proximity zone (zero random 1m clutter!)
    expect(
      snap.visibleBoxes
        .filter((b) => b.tf === '1m')
        .every((b) => b.hasReaction || b.selectionReason === 'proximity_radar')
    ).toBe(true);
  });

  it('11. draws the reacted 1m source node even when visibleRoles is Origin-Only AND even when depth=12 jumped over a 1-2 candle hidden 1m pause base', () => {
    // Straight fast drop from 2080 down to 1995 with ONLY a 2-candle bullish pause at [2048..2052]
    // (too brief for `depth=12` ZigZag, so `depth=12` draws ONE straight red leg from 2080 to 1995!),
    // followed later by a sharp HH spike to 2050.5 that hits that exact 2-candle 1m base and crashes to 1990!
    const m1Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      60_000,
      [
        { target: 2080, bars: 15 }, // High @ 2080
        { target: 2048, bars: 8 },  // Drop to 2048
        { target: 2052, bars: 2 },  // Tiny 2-bar bullish 1m pause base [2048..2052] (skipped by depth=12!)
        { target: 1995, bars: 14 }, // Plunge to 1995
        { target: 2050.5, bars: 16 }, // Sharp HH spike right into [2048..2052]!
        { target: 1990, bars: 18 }, // Sharp crash down to 1990!
      ],
      2035
    );

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      enableReactionRadar: true,
      autoRevealM1Reactions: true,
      boxDisplayFilter: 'setups_only', // Even with restrictive display filter!
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing', depth: 12, backstep: 2 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false },
        '1m': {
          ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'],
          showBoxes: false,
          visibleRoles: { ...ONLY_ORIGIN_VISIBLE }, // Even with Origin-Only role filter!
        },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: m1Candles,
      mtfCandles: { '1m': m1Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    const drawnReactedNode = snap.visibleBoxes.find(
      (b) =>
        b.tf === '1m' &&
        b.hasReaction &&
        b.bottom <= 2051 &&
        b.top >= 2050
    );
    expect(drawnReactedNode).toBeDefined();
    expect(drawnReactedNode!.selectionReason).toBe('reacted_node');
  });

  it('12. NEVER lets an outer active 15m/5m container box suppress the nested 1m node that HH reacted to, and keeps it visible even as newer candles arrive', () => {
    // Construct a big outer 15m Bearish Flag [2000..2090] wrapping the entire range,
    // AND a surgical nested 1m Bearish Flag [2050..2060] inside it!
    // Later HH hits 2055 (inside BOTH the big 15m box AND the surgical 1m box!), crashes to 1985,
    // and then 15 more swings happen later!
    const m1Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      60_000,
      [
        { target: 2120, bars: 60 }, // Macro peak
        { target: 2000, bars: 60 }, // Macro low (2000)
        { target: 2085, bars: 45 }, // Macro LH (2085 < 2120) -> outer M15/M5 box [2000..2085]!
        { target: 2050, bars: 14 }, // Nested 1m LL (2050)
        { target: 2060, bars: 10 }, // Nested 1m LH (2060) -> surgical 1m box [2050..2060]!
        { target: 1970, bars: 60 }, // Breaks < 2000 -> confirms BOTH outer M15 box AND nested 1m box!
        { target: 2055, bars: 30 }, // Sharp HH spike right into nested 1m box [2050..2060]!
        { target: 1980, bars: 25 }, // Crash from HH!
        { target: 2010, bars: 14 }, // Subsequent swings arriving over time...
        { target: 1995, bars: 12 },
        { target: 2075, bars: 25 }, // Even later price breaks above 2060, yet historical HH reaction at 2055 must NOT vanish!
        { target: 2040, bars: 16 },
      ],
      2090
    );
    const m5Candles = resampleCandles(m1Candles, '5m');
    const m15Candles = resampleCandles(m1Candles, '15m');

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      enableReactionRadar: true,
      autoRevealM1Reactions: true,
      extensionMode: 'confirm_only', // Even in confirm_only mode!
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true }, // Outer container ON!
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: true },   // Outer 5m ON!
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: false },  // 1m OFF (background reaction reveal)!
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: m1Candles,
      mtfCandles: { '15m': m15Candles, '5m': m5Candles, '1m': m1Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    const nestedM1Reacted = snap.visibleBoxes.find(
      (b) =>
        b.tf === '1m' &&
        b.hasReaction &&
        b.bottom <= 2056 &&
        b.top >= 2054
    );
    expect(nestedM1Reacted).toBeDefined();
  });

  it('13. keeps swingBars fallback at 3 with sensitive TV default (depth=2, backstep=1), replaces an earlier box when the next box engulfs/encompasses it, and extends that engulfing 1m box all the way to live market when price returns to it', () => {
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.swingBars).toBe(3);
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.mode).toBe('tv_standard');
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.depth).toBe(2);
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.backstep).toBe(1);

    // Exact user screenshot scenario:
    // L0 (1990) -> H1 (2020) -> L1 (2010: Box 1 = [2010..2020])
    // -> HH / H2 (2029) -> L2 (2009: engulfs Box 1 while staying > L0=1990 -> Box 2 = [2009..2029]!)
    // -> rallies to 2070..2110 -> later near live market returns into 2023 (upper half of Box 2)!
    const m1Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      60_000,
      [
        { target: 1990, bars: 10 }, // L0 = 1990
        { target: 2020, bars: 10 }, // H1 = 2020
        { target: 2010, bars: 8 },  // L1 = 2010 (Box 1)
        { target: 2029, bars: 10 }, // HH / H2 = 2029
        { target: 2009, bars: 8 },  // L2 = 2009 (sweeps L1=2010, engulfs Box 1, stays > 1990!)
        { target: 2075, bars: 18 }, // Strong breakout above 2029 -> confirms engulfing Box 2!
        { target: 2063, bars: 8 },
        { target: 2095, bars: 12 },
        { target: 2082, bars: 8 },
        { target: 2112, bars: 12 },
        { target: 2023, bars: 20 }, // Future return right into [2009..2029] near live market!
      ],
      2015
    );

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      enableProximityRadar: true,
      enableReactionRadar: true,
      autoRevealM1Reactions: true,
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false },
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: false }, // Even with 1m showBoxes OFF!
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: m1Candles,
      mtfCandles: { '1m': m1Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    const liveTs = m1Candles[m1Candles.length - 1].timestamp;

    // Engulfing Box 2 ([~2009..2029]) MUST exist in visibleBoxes, unmitigated, reaching `liveTs`,
    // and old inner Box 1 ([~2010..2020]) MUST have been replaced by Box 2!
    const engulfingBox2 = snap.visibleBoxes.find(
      (b) => b.tf === '1m' && b.top >= 2027 && b.bottom <= 2010.5
    );
    expect(engulfingBox2).toBeDefined();
    expect(engulfingBox2!.isMitigated).toBe(false);
    expect(engulfingBox2!.t2Ms).toBe(liveTs);

    const oldInnerBox1 = snap.visibleBoxes.find(
      (b) => b.tf === '1m' && b.top >= 2018 && b.top <= 2022 && b.bottom >= 2008
    );
    expect(oldInnerBox1).toBeUndefined();
  });

  it('14. enforces Ultra-Clean GLOBAL radar & reaction caps across multiple active timeframes (max 2 above/below + max 2 reactions)', () => {
    const m5Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      300_000,
      [
        { target: 1960, bars: 12 },
        { target: 2010, bars: 12 },
        { target: 1998, bars: 8 },
        { target: 2035, bars: 14 },
        { target: 2022, bars: 8 },
        { target: 2060, bars: 14 },
        { target: 2048, bars: 8 },
        { target: 2090, bars: 14 },
        { target: 2075, bars: 8 },
        { target: 2120, bars: 14 },
        { target: 2068, bars: 16 }, // Pullback right near multiple active + background boxes!
      ],
      1980
    );
    const m15Candles = resampleCandles(m5Candles, '15m');

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      recentBoxesPerTf: 2,
      maxProximityBoxesPerSide: 2,
      maxReactedBoxes: 2,
      proximityAtrMultiplier: 10, // Wide radius, yet global side cap MUST hold <= 2 above + <= 2 below!
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: true },
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: false },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '5m',
      chartCandles: m5Candles,
      mtfCandles: { '15m': m15Candles, '5m': m5Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    const radarOnlyAbove = snap.visibleBoxes.filter(
      (b) => b.selectionReason === 'proximity_radar' && b.pricePositionVsBox === 'below_box'
    );
    const radarOnlyBelow = snap.visibleBoxes.filter(
      (b) => b.selectionReason === 'proximity_radar' && b.pricePositionVsBox === 'above_box'
    );
    expect(radarOnlyAbove.length).toBeLessThanOrEqual(2);
    expect(radarOnlyBelow.length).toBeLessThanOrEqual(2);

    const reactedCount = snap.visibleBoxes.filter(
      (b) => b.selectionReason === 'reacted_node'
    ).length;
    expect(reactedCount).toBeLessThanOrEqual(2);
  });

  it('15. when H1 پیوت مستقل (useAsIndepPivot) is checked, resolves & draws the exact lower-TF node (down to 1m!) that each Independent Pivot reacted to, complete with Node Passport', () => {
    // Realistic H1 swings (~4-6 H1 bars = 240-360 1m bars per H1 leg, >= 20 total H1 bars)
    // with a sharp 1m Bearish Flag `[~2050..2058]` formed inside the first H1 down-leg!
    const m1Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      60_000,
      [
        { target: 2010, bars: 240 }, // 4 H1 bars -> H1 Initial Low
        { target: 2085, bars: 300 }, // 5 H1 bars -> H1 High 0 (`prevH = 2085`)
        { target: 2050, bars: 120 }, // 2 H1 bars down to 2050 (establishes 1m Low)
        { target: 2058, bars: 10 },  // 10m pullback to 2058 (`< 2085` -> 1m Bearish Flag [2050..2058]!)
        { target: 1985, bars: 180 }, // Breaks < 2050 -> confirms 1m [2050..2058] AND completes H1 Low 1 (1985)!
        { target: 2054, bars: 240 }, // 4 H1 bars rally -> H1 Peak 1 @ 2054 RIGHT INSIDE 1m [2050..2058]!
        { target: 2015, bars: 240 }, // 4 H1 bars Higher Low @ 2015 (`> 1985` -> H1 Bullish Flag [2015..2054]!)
        { target: 2098, bars: 300 }, // 5 H1 bars Breakout above 2054 -> registers 2054 as `IP-H(H1)`!
        { target: 2075, bars: 120 }, // Trailing bars
      ],
      2040
    );
    const m5Candles = resampleCandles(m1Candles, '5m');
    const m15Candles = resampleCandles(m1Candles, '15m');
    const h1Candles = resampleCandles(m1Candles, '1h');

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      showIndepPivotSourceNodes: true,
      autoRevealM1Reactions: true,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing', swingBars: 3 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '1h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1h'], useAsIndepPivot: true, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], useAsIndepPivot: false, showBoxes: true },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], useAsIndepPivot: false, showBoxes: false },
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: false }, // 1m hidden by default!
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '1m',
      chartCandles: m1Candles,
      mtfCandles: { '1h': h1Candles, '15m': m15Candles, '5m': m5Candles, '1m': m1Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    // At least one box must be surfaced as an `IP-Reaction Source Node` (`reactedByIps.length >= 1`)!
    const ipSourceNodes = snap.visibleBoxes.filter(
      (b) => b.reactedByIps && b.reactedByIps.length > 0
    );
    expect(ipSourceNodes.length).toBeGreaterThanOrEqual(1);
    expect(snap.stats.ipSourceBoxes).toBeGreaterThanOrEqual(1);

    // Specifically verify the H1 IP-H (~2054) resolved all the way down to a fine intraday (`1m`/`5m`) source node!
    const m1OrM5IpSource = ipSourceNodes.find(
      (b) =>
        (b.tf === '1m' || b.tf === '5m') &&
        b.reactedByIps!.some((r) => r.tfTags.includes('H1') && r.isHigh)
    );
    expect(m1OrM5IpSource).toBeDefined();
    expect(m1OrM5IpSource!.selectionReason).toBe('ip_reaction_source');
    expect(m1OrM5IpSource!.passport).toBeDefined();
    expect(m1OrM5IpSource!.passport!.reactedByIps!.length).toBeGreaterThanOrEqual(1);
    expect(m1OrM5IpSource!.passport!.descriptionFa.includes('سقف مستقل H1')).toBe(true);
    expect(m1OrM5IpSource!.passport!.causalChainText.includes('IP-H(H1)')).toBe(true);
  });

  it('16. cascades cleanly 1m -> 5m -> 15m (including Tier-2 micro-flags) when finer timeframe has no matching node', () => {
    // 16a: Sharp 2-bar 5m Bearish Flag (~2050..2058) formed before `1m` history window begins;
    // `mtfCandles['1m']` covers the IP timestamp so `1m` is tried first, finds NO node,
    // and resolver cleanly falls back to `5m` Tier-2 (`swingBars = 2`).
    const m5Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      300_000,
      [
        { target: 2010, bars: 48 },  // 4h H1 low
        { target: 2085, bars: 60 },  // 5h H1 high 0
        { target: 2050, bars: 24 },  // 2h drop
        { target: 2058, bars: 2 },   // 2-bar 5m micro pullback (detected by 5m Tier-2, missed by 5m swingBars=3!)
        { target: 1985, bars: 36 },  // H1 Low 1
        { target: 2054, bars: 48 },  // H1 Peak 1 (`IP-H(H1)`) right inside 5m [2050..2058]
        { target: 2015, bars: 48 },  // H1 HL
        { target: 2098, bars: 60 },  // Breakout above 2054 -> locks 2054 as `IP-H(H1)`
        { target: 2075, bars: 24 },
      ],
      2040
    );
    const h1FromM5 = resampleCandles(m5Candles, '1h');
    // Monotonic/V-turn `1m` tail covering ONLY the reaction leg (starts AFTER the 5m flag, covering `IP-H`)
    const tailM5 = m5Candles.slice(185);
    const partialM1 = makeSyntheticTrendWithFlags(
      tailM5[0].timestamp,
      60_000,
      [
        { target: 2054, bars: 120 },
        { target: 2015, bars: 240 },
        { target: 2098, bars: 300 },
        { target: 2075, bars: 120 },
      ],
      tailM5[0].open
    );

    const baseSettings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      showIndepPivotSourceNodes: true,
      autoRevealM1Reactions: true,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing', swingBars: 3 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '1h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1h'], useAsIndepPivot: true, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], useAsIndepPivot: false, showBoxes: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], useAsIndepPivot: false, showBoxes: false },
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: false },
      },
    };

    const snap5m = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '5m',
      chartCandles: m5Candles,
      mtfCandles: { '1h': h1FromM5, '5m': m5Candles, '1m': partialM1 },
      settings: baseSettings,
      pointSize: 0.01,
      digits: 2,
    });

    const m5IpSource = snap5m.visibleBoxes.find(
      (b) =>
        b.tf === '5m' &&
        b.reactedByIps?.some((r) => r.tfTags.includes('H1') && r.isHigh)
    );
    expect(m5IpSource).toBeDefined();
    expect(m5IpSource!.selectionReason).toBe('ip_reaction_source');
    expect(m5IpSource!.passport!.descriptionFa.includes('سقف مستقل H1')).toBe(true);

    // 16b: Sharp 2-bar 15m Bearish Flag (~2050..2060); BOTH `1m` and `5m` tails exist at IP timestamp
    // with NO matching node, so resolver cascades `1m (miss) -> 5m (miss) -> 15m (HIT!)`.
    const m15Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      900_000,
      [
        { target: 2010, bars: 16 },
        { target: 2085, bars: 20 },
        { target: 2050, bars: 8 },
        { target: 2060, bars: 2 },   // 2-bar 15m micro pullback (`swingBars = 2` on 15m only!)
        { target: 1985, bars: 12 },
        { target: 2055, bars: 16 },  // H1 Peak 1 (`IP-H(H1)`) inside 15m [2050..2060]
        { target: 2015, bars: 16 },
        { target: 2098, bars: 20 },  // Locks 2055 as `IP-H(H1)`
        { target: 2075, bars: 8 },
      ],
      2040
    );
    const h1FromM15 = resampleCandles(m15Candles, '1h');
    const tailM15Start = m15Candles[48].timestamp;
    const partialM5 = makeSyntheticTrendWithFlags(
      tailM15Start,
      300_000,
      [
        { target: 2055, bars: 36 },
        { target: 2015, bars: 48 },
        { target: 2098, bars: 60 },
        { target: 2075, bars: 24 },
      ],
      m15Candles[48].open
    );
    const partialM1_16b = makeSyntheticTrendWithFlags(
      tailM15Start,
      60_000,
      [
        { target: 2055, bars: 180 },
        { target: 2015, bars: 240 },
        { target: 2098, bars: 300 },
        { target: 2075, bars: 120 },
      ],
      m15Candles[48].open
    );

    const snap15m = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: m15Candles,
      mtfCandles: {
        '1h': h1FromM15,
        '15m': m15Candles,
        '5m': partialM5,
        '1m': partialM1_16b,
      },
      settings: baseSettings,
      pointSize: 0.01,
      digits: 2,
    });

    const m15IpSource = snap15m.visibleBoxes.find(
      (b) =>
        b.tf === '15m' &&
        b.reactedByIps?.some((r) => r.tfTags.includes('H1') && r.isHigh)
    );
    expect(m15IpSource).toBeDefined();
    expect(m15IpSource!.selectionReason).toBe('ip_reaction_source');
    expect(m15IpSource!.passport!.causalChainText.includes('IP-H(H1)')).toBe(true);
  });

  it('17. stops every box strictly at its break candle (including an immediate confirmIdx+1 break and any later S-Flip pullback) and never enters trades after the break', () => {
    // Exact Image-2 & Image-1 structure:
    // L0 (1990) -> P1 High (2025.5) -> P2 Low (2010) -> P3 LH (2025.0 < P1, locking P2!) -> P4 HL (2011 > P2)
    // -> bar `confirmIdx` spikes above P1 (2028 > 2025.5) -> bar `confirmIdx + 1` sweeps below P2 (2008.5 < 2010)
    // -> rockets to 2065 -> pulls back to 2025 (must NOT extend or trade!) -> drops to 1995 -> LH bounce at 2018 (must NOT S-Flip!).
    const m15Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      900_000,
      [
        { target: 1990, bars: 10 },   // L0 = 1990
        { target: 2025.5, bars: 10 }, // P1 High = 2025.5 (bars 10..19)
        { target: 2010, bars: 8 },    // P2 Low = 2010 (bars 20..27) -> Flag [2010..2025.5]
        { target: 2024.5, bars: 8 },  // P3 LH = 2024.5 (< 2025.5, so box isn't confirmed yet, and P2 is locked!)
        { target: 2011.5, bars: 8 },  // P4 HL = 2011.5 (> 2010, bars 36..43)
        { target: 2022, bars: 4 },    // Approach (bars 44..47)
        { target: 2065, bars: 14 },   // Rocket up after spike+sweep
        { target: 2025, bars: 12 },   // Later return to 2025 (must NOT extend or trade the broken box!)
        { target: 1995, bars: 14 },   // Drop below
        { target: 2018, bars: 8 },    // LH retest from underneath into [2010..2025.5] (must NOT revive as S-Flip!)
        { target: 1985, bars: 12 },
      ],
      2005
    );

    // Inject `confirmIdx` at bar 47 (high 2028 > P1) and `confirmIdx + 1` at bar 48 (low 2008 < P2)!
    m15Candles[47] = {
      ...m15Candles[47],
      open: 2022,
      high: 2028,
      low: 2016,
      close: 2024,
    };
    const expectedBreakTs = m15Candles[48].timestamp;
    m15Candles[48] = {
      ...m15Candles[48],
      open: 2024,
      high: 2024.5,
      low: 2008,
      close: 2023,
    };

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: false,
      removeOverlapping: false,
      historyDaysBack: 0,
      slMode: 'fixed_pips',
      slFixedPips: 50, // Wide SL below 2008 sweep so only box-break enforcement prevents late entry!
      slMaxPips: 500,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing', swingBars: 3 },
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

    const targetBox = snap.boxes.find(
      (b) => b.tf === '15m' && b.isBullish && Math.abs(b.bottom - 2010) < 1.5 && Math.abs(b.top - 2025.5) < 1.5
    );
    expect(targetBox).toBeDefined();
    expect(targetBox!.isMitigated).toBe(true);
    expect(targetBox!.mitigationTimeMs).toBe(expectedBreakTs);
    expect(targetBox!.t2Ms).toBe(expectedBreakTs);
    expect(targetBox!.isFlipReaction).toBeFalsy();

    // And no trade may enter on `targetBox` after `expectedBreakTs`!
    const lateTrade = snap.allEvaluatedTrades.find(
      (t) => t.boxId === targetBox!.id && t.entryTimeMs > expectedBreakTs
    );
    expect(lateTrade).toBeUndefined();
  });

  it('18. draws a frontier Flag box immediately once its floor breaks in replay/live without waiting for the next leg or swingBars candles', () => {
    // Macro H1 trend with a clean Bearish Flag `Low (2010) -> High (2032)` whose floor (2010)
    // breaks on the very last 5m candle, while the H1 bounce High (2032) only has 1 closed H1 bar after it
    // (fewer than `swingBars = 3`!) and no subsequent leg exists yet.
    const m5Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      300_000,
      [
        { target: 2080, bars: 72 }, // 6 H1 bars up -> H0 = 2080
        { target: 2010, bars: 72 }, // 6 H1 bars down -> p1 Low = 2010
        { target: 2032, bars: 48 }, // 4 H1 bars bounce -> p2 High = 2032 (< 2080; p1=2010 now has 4 H1 bars!)
        { target: 2006, bars: 12 }, // 1 H1 bar drop breaking strictly below 2010 (`p2` has < 3 H1 bars after it!)
      ],
      2040
    );
    const h1Candles = resampleCandles(m5Candles, '1h');

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: false,
      historyDaysBack: 0,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing', swingBars: 3 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '1h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1h'], showBoxes: true, useAsIndepPivot: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: false, useAsIndepPivot: false },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false, useAsIndepPivot: false },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '5m',
      chartCandles: m5Candles,
      mtfCandles: { '1h': h1Candles, '5m': m5Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
      replayTimeMs: m5Candles[m5Candles.length - 1].timestamp + 300_000,
    });

    const frontierBearH1 = snap.boxes.find(
      (b) =>
        b.tf === '1h' &&
        !b.isBullish &&
        Math.abs(b.bottom - 2010) < 2 &&
        Math.abs(b.top - 2032) < 2
    );
    expect(frontierBearH1).toBeDefined();
    expect(frontierBearH1!.confirmationTimeMs).toBeGreaterThan(frontierBearH1!.formationTimeMs);
  });

  it('19. NEVER fabricates synthetic FTR or swingBars=2 ghost boxes when no real 1m ZigZag box exists at a reacted pivot', () => {
    // Same tight 2-candle 1m pause base `[2048..2052]` as Test 11, but with `swingBars: 6` so NO real
    // 1m ZigZag Flag forms on that 2-candle pause (and only real 15m/1m ZigZag boxes are allowed).
    const m1Candles = makeSyntheticTrendWithFlags(
      1_700_000_000_000,
      60_000,
      [
        { target: 2080, bars: 20 },
        { target: 2048, bars: 12 },
        { target: 2052, bars: 2 },
        { target: 1995, bars: 18 },
        { target: 2050.5, bars: 18 },
        { target: 1990, bars: 18 },
      ],
      2035
    );
    const m15Candles = resampleCandles(m1Candles, '15m');

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      smartDisplayMode: true,
      enableReactionRadar: true,
      autoRevealM1Reactions: true,
      showIndepPivotSourceNodes: true,
      zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing', swingBars: 6 },
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
        '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true },
        '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false },
        '1m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1m'], showBoxes: false },
      },
    };

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: m15Candles,
      mtfCandles: { '15m': m15Candles, '1m': m1Candles },
      settings,
      pointSize: 0.01,
      digits: 2,
    });

    // Zero synthetic `ftr` / `fine` / `ipfine` ghost boxes anywhere in snapshot
    const allBoxes = [...snap.boxes, ...snap.visibleBoxes];
    expect(
      allBoxes.some(
        (b) =>
          b.id.includes('_ftr_') ||
          b.id.startsWith('fine_') ||
          b.id.startsWith('ipfine_') ||
          b.rsTags?.includes('FTR')
      )
    ).toBe(false);
  });

  it('20. NEVER promotes macro timeframes (1W, 1D, 4h) with showBoxes=false onto the chart as IP-reaction source boxes', () => {
    const T0 = 1_700_000_000_000;
    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const DAY = 24 * HOUR;

    const makeBgBox = (id: string, tf: FlagProTimeframe): FlagBoxItem => ({
      id,
      boxName: id,
      tf,
      tfTag: FLAGPRO_TF_LABELS[tf],
      swingIdx: 0,
      t1Ms: T0,
      t2Ms: T0 + 10 * DAY,
      formationTimeMs: T0,
      confirmationTimeMs: T0 + 10 * DAY,
      topPivotTimeMs: T0 + 10 * DAY,
      bottomPivotTimeMs: T0 + 5 * DAY,
      top: 2100,
      bottom: 2050,
      isMitigated: false,
      baseColor: '#2962ff',
      baseWidth: 2,
      baseStyle: 'solid',
      isBullish: false,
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
      conciseRoleTag: 'Flag-BE',
      fullChainRoleTag: 'Flag-BE',
      displayLabel: `${FLAGPRO_TF_LABELS[tf]} ▼ Flag`,
      drawColor: '#2962ff',
      drawWidth: 2,
      drawStyle: 'solid',
      isMacro: true,
      hasTradeEntered: false,
      passesRoleFilter: true,
    });

    const w1Box = makeBgBox('bg-w1', '1W');
    const d1Box = makeBgBox('bg-d1', '1D');
    const h4Box = makeBgBox('bg-h4', '4h');

    const ipTimeMs = T0 + 12 * DAY;
    const candles = makeSyntheticTrendWithFlags(
      ipTimeMs - 10 * HOUR,
      HOUR,
      [
        { target: 2075, bars: 10 },
        { target: 2010, bars: 10 },
      ],
      2040
    );
    candles[10] = {
      timestamp: ipTimeMs,
      open: 2060,
      high: 2075,
      low: 2055,
      close: 2058,
      volume: 100,
    };

    const ip: IndependentPivotItem = {
      id: 'ip-h4-hit',
      timestampMs: ipTimeMs,
      price: 2075,
      isHigh: true,
      hasIP: true,
      fromBoxEdgeLock: true,
      tfTags: ['H4'],
      sourceTfs: ['4h'],
      color: '#ff6d00',
    };

    const settings: FlagProSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      showIndepPivotSourceNodes: true,
      timeframes: {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
        '1W': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1W'], showBoxes: false, useAsIndepPivot: true },
        '1D': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1D'], showBoxes: false, useAsIndepPivot: true },
        '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], showBoxes: false, useAsIndepPivot: true },
      },
    };

    const promoted = resolveIndepPivotSourceNodes({
      activeBoxes: [],
      backgroundBoxes: [w1Box, d1Box, h4Box],
      allIndepPivots: [ip],
      chartCandles: candles,
      chartTf: '1h',
      mtfCandles: {},
      settings,
      pointSize: 0.01,
      pipSize: 0.1,
    });

    expect(promoted).toEqual([]);
    expect(w1Box.reactedByIps).toBeUndefined();
    expect(d1Box.reactedByIps).toBeUndefined();
    expect(h4Box.reactedByIps).toBeUndefined();
  });
});
