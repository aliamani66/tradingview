import { Candle } from '../../../types/chart';
import { resampleCandles } from '../../engine/mtfDataManager';
import { runFlagProPipeline } from '../../engine/pipeline';
import {
  ALL_ROLES_VISIBLE,
  DEFAULT_FLAGPRO_SETTINGS,
  FlagProComputedSnapshot,
  FlagProSettings,
  ONLY_ORIGIN_VISIBLE,
} from '../../types';

export function makeSyntheticTrendWithFlags(
  startTsMs: number,
  stepMs: number,
  legs: Array<{ target: number; bars: number }>,
  startPrice = 2000
): Candle[] {
  const out: Candle[] = [];
  let curPrice = startPrice;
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

/** Pipeline of engine test 5 (H1 independent pivots, per-timeframe visibleRoles). */
export function runVisibleRolesPipeline(): FlagProComputedSnapshot {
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
      '1W': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1W'], useAsIndepPivot: false },
      '1D': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1D'], useAsIndepPivot: false },
      '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
      '1h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1h'], useAsIndepPivot: true, showBoxes: false },
      '15m': {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'],
        showBoxes: true,
        useAsIndepPivot: false,
        visibleRoles: { ...ONLY_ORIGIN_VISIBLE },
        originIpSource: '1h',
      },
      '5m': {
        ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'],
        showBoxes: true,
        useAsIndepPivot: false,
        visibleRoles: { ...ALL_ROLES_VISIBLE },
        originIpSource: '1h',
      },
    },
  };

  return runFlagProPipeline({
    symbol: 'EURUSD',
    chartTf: '5m',
    chartCandles: m5Candles,
    mtfCandles: { '1h': h1Candles, '15m': m15Candles, '5m': m5Candles },
    settings,
    pointSize: 0.01,
    digits: 2,
  });
}

/** Pipeline of engine test 7 (H4 anchors, swaps, passports). */
export function passportInputs() {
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

  return {
    chartCandles: m5Candles,
    mtfCandles: { '4h': h4Candles, '15m': m15Candles, '5m': m5Candles },
    settings,
  };
}

export function runPassportPipeline(): FlagProComputedSnapshot {
  const { chartCandles, mtfCandles, settings } = passportInputs();
  return runFlagProPipeline({
    symbol: 'XAUUSD',
    chartTf: '5m',
    chartCandles,
    mtfCandles,
    settings,
    pointSize: 0.01,
    digits: 2,
  });
}
