import { Candle } from '../../types/chart';
import { FlagProSettings, StopLossMode } from '../types';
import { findBarIndexMs } from './pivotTimeMapper';

export const DISTINCT_TRADE_PALETTE: string[] = [
  '#1e90ff', // DodgerBlue
  '#ff8c00', // DarkOrange
  '#ff00ff', // Magenta
  '#00ffff', // Cyan
  '#ffd700', // Gold
  '#ff1493', // DeepPink
  '#7b68ee', // MediumSlateBlue
  '#f4a460', // SandyBrown
  '#40e0d0', // Turquoise
  '#ff7f50', // Coral
  '#ee82ee', // Violet
  '#6495ed', // CornflowerBlue
];

export function getDistinctTradeColor(index: number): string {
  return DISTINCT_TRADE_PALETTE[Math.abs(index) % DISTINCT_TRADE_PALETTE.length];
}

/**
 * Memory-free historical ATR calculation at `evalTimeMs` over `period` bars.
 */
export function calculateHistoricalAtr(
  candles: Candle[],
  evalTimeMs: number,
  period = 14
): number {
  const n = candles.length;
  if (n < 2) return 0;
  const p = Math.max(1, Math.round(period));
  const tfMs = Math.max(1, candles[1].timestamp - candles[0].timestamp);

  // Causal cut (P-02): only bars fully closed by evalTimeMs count, so chart and backtest
  // agree; the bar still forming at eval time must never shift the stop by one candle.
  const endIdx = evalTimeMs > 0 ? findBarIndexMs(candles, evalTimeMs - tfMs) : n - 1;
  if (endIdx < 1) return 0;

  let sumTR = 0;
  let count = 0;
  for (let i = endIdx; i >= 1 && count < p; i--) {
    const h = candles[i].high;
    const l = candles[i].low;
    const prevClose = candles[i - 1].close;
    const tr = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
    sumTR += tr;
    count++;
  }

  return count > 0 ? sumTR / count : 0;
}

/**
 * Multi-Mode Stop Loss Engine with Structural Integrity Guarantee:
 * - Never allows `slPrice` to be clamped INSIDE `[patternLow, patternHigh]` on volatile instruments (like XAUUSD, BTCUSD, US30).
 */
export function calculateSetupStopLoss(params: {
  isBuy: boolean;
  entryPrice: number;
  patternHigh: number;
  patternLow: number;
  boxHeight: number;
  evalTimeMs: number;
  atrCandles: Candle[];
  settings: FlagProSettings;
  pipSize: number;
  pointSize: number;
  digits: number;
  overrideMode?: StopLossMode;
}): number {
  const {
    isBuy,
    entryPrice,
    patternHigh,
    patternLow,
    boxHeight,
    evalTimeMs,
    atrCandles,
    settings,
    pipSize,
    pointSize,
    digits,
    overrideMode,
  } = params;

  const mode = overrideMode ?? settings.slMode;
  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const fixedBuffer = settings.slFixedPips * safePip;
  const minSafeDist = Math.max(1e-8, pointSize * 2);

  let slPrice = 0;

  switch (mode) {
    case 'fixed_pips': {
      slPrice = isBuy ? patternLow - fixedBuffer : patternHigh + fixedBuffer;
      break;
    }
    case 'atr_buffer': {
      const atr = calculateHistoricalAtr(
        atrCandles,
        evalTimeMs,
        settings.slAtrPeriod
      );
      const buffer = atr > 0 ? atr * settings.slAtrMultiplier : fixedBuffer;
      slPrice = isBuy ? patternLow - buffer : patternHigh + buffer;
      break;
    }
    case 'pure_atr': {
      const atr = calculateHistoricalAtr(
        atrCandles,
        evalTimeMs,
        settings.slAtrPeriod
      );
      const buffer =
        atr > 0 ? atr * Math.max(0.8, settings.slAtrMultiplier * 2) : fixedBuffer;
      slPrice = isBuy ? entryPrice - buffer : entryPrice + buffer;
      break;
    }
    case 'box_percent': {
      const bH =
        boxHeight > 0
          ? boxHeight
          : Math.max(fixedBuffer, patternHigh - patternLow);
      const buffer = bH * settings.slBoxPercent;
      slPrice = isBuy ? patternLow - buffer : patternHigh + buffer;
      break;
    }
    default: {
      slPrice = isBuy ? patternLow - fixedBuffer : patternHigh + fixedBuffer;
      break;
    }
  }

  // 1. Minimum SL distance in pips
  const riskDist = Math.abs(entryPrice - slPrice);
  const riskPips = safePip > 0 ? riskDist / safePip : 0;

  if (settings.slMinPips > 0 && riskPips < settings.slMinPips) {
    slPrice = isBuy
      ? entryPrice - settings.slMinPips * safePip
      : entryPrice + settings.slMinPips * safePip;
  }

  // 2. Optional Maximum SL distance in pips (ONLY if > 0, and NEVER inside the box structure!)
  if (settings.slMaxPips > 0 && riskPips > settings.slMaxPips) {
    const capped = isBuy
      ? entryPrice - settings.slMaxPips * safePip
      : entryPrice + settings.slMaxPips * safePip;
    if (mode === 'pure_atr') {
      slPrice = capped;
    } else {
      // Never place SL inside [patternLow, patternHigh]!
      slPrice = isBuy
        ? Math.min(capped, patternLow - minSafeDist)
        : Math.max(capped, patternHigh + minSafeDist);
    }
  }

  // 3. Guarantee SL sits strictly on the protective side of entryPrice
  if (isBuy && slPrice >= entryPrice - minSafeDist) {
    slPrice = Math.min(patternLow, entryPrice) - Math.max(fixedBuffer, minSafeDist);
  } else if (!isBuy && slPrice <= entryPrice + minSafeDist) {
    slPrice = Math.max(patternHigh, entryPrice) + Math.max(fixedBuffer, minSafeDist);
  }

  return Number(slPrice.toFixed(Math.max(0, Math.min(10, digits))));
}
