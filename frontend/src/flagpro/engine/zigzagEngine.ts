import { Candle } from '../../types/chart';
import { StructureTag, ZigZagEngineConfig, ZigZagPivot } from '../types';

function passesDeviation(
  fromPrice: number,
  toPrice: number,
  cfg: ZigZagEngineConfig,
  pointSize: number
): boolean {
  const diff = Math.abs(toPrice - fromPrice);
  if (cfg.deviationPoints > 0 && pointSize > 0) {
    if (diff < cfg.deviationPoints * pointSize) return false;
  }
  if (cfg.deviationPct > 0 && fromPrice > 0) {
    const pct = (diff / fromPrice) * 100;
    if (pct < cfg.deviationPct) return false;
  }
  return true;
}

export function assignStructureLabels(pivots: ZigZagPivot[]): ZigZagPivot[] {
  for (let i = 0; i < pivots.length; i++) {
    if (i < 2) {
      pivots[i].label = pivots[i].isHigh ? 'H' : 'L';
      continue;
    }
    const prevSame = pivots[i - 2];
    const tag: StructureTag = pivots[i].isHigh
      ? pivots[i].price >= prevSame.price
        ? 'HH'
        : 'LH'
      : pivots[i].price <= prevSame.price
      ? 'LL'
      : 'HL';
    pivots[i].label = tag;
  }
  return pivots;
}

/**
 * Step 3 Guarantee (matches MarketStructureEngine.mqh & TradingView ZigZag):
 * Ensures every confirmed pivot sits on the true absolute wick extreme between its neighbors.
 */
function lockAbsoluteExtremes(candles: Candle[], pivots: ZigZagPivot[]): void {
  const n = candles.length;
  for (let i = 0; i < pivots.length; i++) {
    if (!pivots[i].confirmed) continue;
    const bPrev = i > 0 ? pivots[i - 1].barIndex : 0;
    const bNext =
      i < pivots.length - 1
        ? pivots[i + 1].barIndex
        : pivots[i].barIndex + 1;
    if (bPrev >= bNext) continue;

    if (pivots[i].isHigh) {
      let maxB = pivots[i].barIndex;
      let maxP = pivots[i].price;
      for (let b = bPrev + 1; b < bNext && b < n; b++) {
        if (candles[b].high >= maxP) {
          maxP = candles[b].high;
          maxB = b;
        }
      }
      pivots[i].barIndex = maxB;
      pivots[i].timestampMs = candles[maxB].timestamp;
      pivots[i].price = maxP;
    } else {
      let minB = pivots[i].barIndex;
      let minP = pivots[i].price;
      for (let b = bPrev + 1; b < bNext && b < n; b++) {
        if (candles[b].low <= minP) {
          minP = candles[b].low;
          minB = b;
        }
      }
      pivots[i].barIndex = minB;
      pivots[i].timestampMs = candles[minB].timestamp;
      pivots[i].price = minP;
    }
  }
}

function appendDevelopingLegIfEnabled(
  candles: Candle[],
  pivots: ZigZagPivot[],
  includeDeveloping: boolean
): void {
  if (!includeDeveloping || pivots.length === 0) return;
  const n = candles.length;
  const last = pivots[pivots.length - 1];
  if (last.barIndex >= n - 1) return;

  let extIdx = last.barIndex + 1;
  let extPrice = last.isHigh ? candles[extIdx].low : candles[extIdx].high;

  for (let b = last.barIndex + 1; b < n; b++) {
    if (last.isHigh && candles[b].low <= extPrice) {
      extPrice = candles[b].low;
      extIdx = b;
    } else if (!last.isHigh && candles[b].high >= extPrice) {
      extPrice = candles[b].high;
      extIdx = b;
    }
  }

  if (
    (last.isHigh && extPrice < last.price) ||
    (!last.isHigh && extPrice > last.price)
  ) {
    pivots.push({
      barIndex: extIdx,
      timestampMs: candles[extIdx].timestamp,
      price: extPrice,
      isHigh: !last.isHigh,
      label: !last.isHigh ? 'H' : 'L',
      confirmed: false,
    });
  }
}

/**
 * Engine 1: TradingView Official ZigZag / ZigZag++ State Machine (Depth, Deviation, Backstep)
 * - Strictly alternating High <-> Low sequence (zero consecutive High-High or Low-Low bugs)
 * - Causal pivot confirmation (zero historical repainting; safe for Bar Replay)
 * - Outside-bar polarity resolution + guaranteed extreme wick lock
 */
export interface ZigZagFractalCache {
  halfDepth: number;
  scanEnd: number;
  timestamps: Float64Array;
  /** Bitmask per bar `p`: 1 = isH, 2 = isL, 3 = both, 0 = neither */
  flags: Uint8Array;
  /** Raw state before extreme locking and developing-leg output. */
  rawPivots?: ZigZagPivot[];
  rawLength?: number;
  rawScanEnd?: number;
  rawConfigSig?: string;
  rawLastBarClosed?: boolean;
  sourceCandles?: Candle[];
  rawTail?: [number, number, number, number, number];
  rawInputs?: Float64Array;
}

export function createZigZagFractalCache(): ZigZagFractalCache {
  return {
    halfDepth: 0,
    scanEnd: 0,
    timestamps: new Float64Array(0),
    flags: new Uint8Array(0),
    rawPivots: undefined,
    rawLength: undefined,
    rawScanEnd: undefined,
    rawConfigSig: undefined,
    rawLastBarClosed: undefined,
    sourceCandles: undefined,
    rawTail: undefined,
    rawInputs: undefined,
  };
}

function cloneRawPivots(src: ZigZagPivot[]): ZigZagPivot[] {
  const out = new Array<ZigZagPivot>(src.length);
  for (let i = 0; i < src.length; i++) {
    const p = src[i];
    out[i] = {
      barIndex: p.barIndex,
      timestampMs: p.timestampMs,
      price: p.price,
      isHigh: p.isHigh,
      label: p.label,
      confirmed: p.confirmed,
    };
  }
  return out;
}

function isSlidingCapEnabled(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.FLAGPRO_SLIDING_CAP === '1';
}

export function computeTradingViewZigZag(
  candles: Candle[],
  cfg: ZigZagEngineConfig,
  pointSize = 0.0001,
  lastBarClosed = false,
  fractalCache?: ZigZagFractalCache
): ZigZagPivot[] {
  const n = candles.length;
  const halfDepth = Math.max(1, Math.floor(Math.max(2, cfg.depth) / 2));
  const backstep = Math.max(1, cfg.backstep);
  if (n < halfDepth * 2 + 3) return [];

  // A forming last candle cannot be part of the right side of a fractal.
  const scanEnd = n - (lastBarClosed ? 0 : 1);
  const pMax = scanEnd - 1 - halfDepth;
  const slidingCap = isSlidingCapEnabled();

  const cacheSig = [
    cfg.depth,
    cfg.backstep,
    cfg.deviationPoints,
    cfg.deviationPct,
    cfg.includeDevelopingLeg ? 1 : 0,
    pointSize,
  ].join('|');
  const previousRawLength = fractalCache?.rawLength ?? 0;
  const previousRawScanEnd = fractalCache?.rawScanEnd ?? 0;
  const previousRawPMax = previousRawScanEnd - 1 - halfDepth;
  const previousTail = fractalCache?.rawTail;
  const currentPreviousTail =
    previousRawLength > 0 && previousRawLength <= n
      ? candles[previousRawLength - 1]
      : undefined;

  let detectedShift = 0;
  let sharedClosed = 0;
  let inputMutationDetected = false;
  let rawCanAppend = false;
  const cachedRawInputs = fractalCache?.rawInputs;

  if (slidingCap && fractalCache) {
    if (cachedRawInputs && previousRawScanEnd > 0) {
      const c0Ts = candles[0].timestamp;
      let shift = -1;
      const maxProbe = Math.min(8, previousRawScanEnd - 1);
      for (let s = 0; s <= maxProbe; s++) {
        if (cachedRawInputs[s * 5] === c0Ts) {
          shift = s;
          break;
        }
      }
      if (shift < 0) {
        inputMutationDetected = true;
      } else {
        detectedShift = shift;
        sharedClosed = Math.min(scanEnd, previousRawScanEnd - shift);
        if (sharedClosed <= halfDepth * 2 || cachedRawInputs.length < previousRawScanEnd * 5) {
          inputMutationDetected = true;
        } else {
          for (let i = 0; i < sharedClosed; i++) {
            const c = candles[i];
            const j = (i + shift) * 5;
            if (
              cachedRawInputs[j] !== c.timestamp ||
              cachedRawInputs[j + 1] !== c.open ||
              cachedRawInputs[j + 2] !== c.high ||
              cachedRawInputs[j + 3] !== c.low ||
              cachedRawInputs[j + 4] !== c.close
            ) {
              inputMutationDetected = true;
              break;
            }
          }
        }
      }
    }
    if (
      !inputMutationDetected &&
      fractalCache.rawPivots &&
      fractalCache.rawConfigSig === cacheSig &&
      fractalCache.halfDepth === halfDepth &&
      previousRawPMax >= halfDepth &&
      scanEnd >= previousRawScanEnd - detectedShift
    ) {
      let droppedFractal = false;
      if (detectedShift > 0) {
        for (let d = halfDepth; d < halfDepth + detectedShift; d++) {
          if (fractalCache.flags[d] !== 0) {
            droppedFractal = true;
            break;
          }
        }
      }
      if (
        !droppedFractal &&
        (detectedShift === 0 ||
          fractalCache.rawPivots.length === 0 ||
          fractalCache.rawPivots[0].barIndex >= detectedShift)
      ) {
        rawCanAppend = true;
        if (detectedShift > 0) {
          const rp = fractalCache.rawPivots;
          for (let i = 0; i < rp.length; i++) rp[i].barIndex -= detectedShift;
        }
      }
    }
  } else {
    rawCanAppend = Boolean(
      fractalCache?.rawPivots &&
        fractalCache.sourceCandles === candles &&
        n > previousRawLength &&
        fractalCache.rawConfigSig === cacheSig &&
        fractalCache.rawLastBarClosed === lastBarClosed &&
        previousRawScanEnd > 0 &&
        previousTail &&
        currentPreviousTail &&
        previousTail[0] === currentPreviousTail.timestamp &&
        previousTail[1] === currentPreviousTail.open &&
        previousTail[2] === currentPreviousTail.high &&
        previousTail[3] === currentPreviousTail.low &&
        previousTail[4] === currentPreviousTail.close
    );
    if (cachedRawInputs && previousRawLength > 0) {
      if (n < previousRawLength || cachedRawInputs.length < previousRawLength * 5) {
        inputMutationDetected = true;
      } else {
        for (let i = 0; i < previousRawLength; i++) {
          const c = candles[i];
          const j = i * 5;
          if (
            cachedRawInputs[j] !== c.timestamp ||
            cachedRawInputs[j + 1] !== c.open ||
            cachedRawInputs[j + 2] !== c.high ||
            cachedRawInputs[j + 3] !== c.low ||
            cachedRawInputs[j + 4] !== c.close
          ) {
            inputMutationDetected = true;
            break;
          }
        }
      }
    }
    if (inputMutationDetected) rawCanAppend = false;
  }
  let pivots: ZigZagPivot[] = rawCanAppend
    ? fractalCache!.rawPivots!
    : [];

  const pushOrUpdatePivot = (barIdx: number, price: number, isHigh: boolean) => {
    const ts = candles[barIdx].timestamp;
    if (pivots.length === 0) {
      pivots.push({
        barIndex: barIdx,
        timestampMs: ts,
        price,
        isHigh,
        label: isHigh ? 'H' : 'L',
        confirmed: true,
      });
      return;
    }

    const last = pivots[pivots.length - 1];
    if (last.isHigh === isHigh) {
      // Same direction: extend/shift to the stronger extreme
      if ((isHigh && price >= last.price) || (!isHigh && price <= last.price)) {
        last.barIndex = barIdx;
        last.timestampMs = ts;
        last.price = price;
      }
      return;
    }

    // Opposite direction: validate directional progress, backstep, and deviation
    if ((isHigh && price <= last.price) || (!isHigh && price >= last.price)) {
      return;
    }
    if (barIdx - last.barIndex < backstep) return;
    if (!passesDeviation(last.price, price, cfg, pointSize)) return;

    // Before locking new opposite pivot, ensure no deeper same-polarity wick occurred between previous leg and here
    if (pivots.length >= 2) {
      const prevSame = pivots[pivots.length - 2];
      for (let b = prevSame.barIndex + 1; b < barIdx; b++) {
        if (!isHigh && candles[b].high > last.price) {
          last.barIndex = b;
          last.timestampMs = candles[b].timestamp;
          last.price = candles[b].high;
        } else if (isHigh && candles[b].low < last.price) {
          last.barIndex = b;
          last.timestampMs = candles[b].timestamp;
          last.price = candles[b].low;
        }
      }
      if (barIdx - last.barIndex < 1) return;
    }

    pivots.push({
      barIndex: barIdx,
      timestampMs: ts,
      price,
      isHigh,
      label: isHigh ? 'H' : 'L',
      confirmed: true,
    });
  };

  if (fractalCache && pMax >= halfDepth) {
    let reusedUntilP = halfDepth - 1;
    if (
      !inputMutationDetected &&
      fractalCache.halfDepth === halfDepth &&
      fractalCache.scanEnd >= halfDepth * 2 + 1 &&
      fractalCache.timestamps.length >= fractalCache.scanEnd
    ) {
      const prevTs = fractalCache.timestamps;
      const prevScanEnd = fractalCache.scanEnd;
      const c0Ts = candles[0].timestamp;
      let shift = -1;
      const maxProbe = Math.min(8, prevScanEnd - 1);
      for (let s = 0; s <= maxProbe; s++) {
        if (prevTs[s] === c0Ts) {
          shift = s;
          break;
        }
      }
      if (shift >= 0) {
        const sharedBars = Math.min(scanEnd, prevScanEnd - shift);
        if (
          sharedBars > halfDepth * 2 &&
          candles[sharedBars - 1].timestamp === prevTs[sharedBars - 1 + shift]
        ) {
          const validOldMaxP = sharedBars - 1 - halfDepth;
          if (shift > 0 && validOldMaxP >= halfDepth) {
            fractalCache.flags.copyWithin(
              halfDepth,
              halfDepth + shift,
              validOldMaxP + 1 + shift
            );
          }
          reusedUntilP = validOldMaxP;
        }
      }
    }

    let tsReallocated = false;
    if (fractalCache.flags.length < n) {
      const nextFlags = new Uint8Array(Math.max(n, 5120));
      if (reusedUntilP >= halfDepth) {
        nextFlags.set(fractalCache.flags.subarray(0, reusedUntilP + 1));
      }
      fractalCache.flags = nextFlags;
      fractalCache.timestamps = new Float64Array(Math.max(n, 5120));
      tsReallocated = true;
    }

    const flags = fractalCache.flags;
    for (let p = Math.max(halfDepth, reusedUntilP + 1); p <= pMax; p++) {
      let isH = true;
      let isL = true;
      const ph = candles[p].high;
      const pl = candles[p].low;
      for (let d = 1; d <= halfDepth; d++) {
        if (isH && (candles[p - d].high > ph || candles[p + d].high > ph)) isH = false;
        if (isL && (candles[p - d].low < pl || candles[p + d].low < pl)) isL = false;
        if (!isH && !isL) break;
      }
      flags[p] = (isH ? 1 : 0) | (isL ? 2 : 0);
    }

    const tsBuf = fractalCache.timestamps;
    if (slidingCap && !tsReallocated && !inputMutationDetected && sharedClosed > 0 && tsBuf.length >= Math.max(scanEnd, previousRawScanEnd)) {
      if (detectedShift > 0) tsBuf.copyWithin(0, detectedShift, detectedShift + sharedClosed);
      for (let i = sharedClosed; i < scanEnd; i++) tsBuf[i] = candles[i].timestamp;
    } else {
      for (let i = 0; i < scanEnd; i++) tsBuf[i] = candles[i].timestamp;
    }
    fractalCache.halfDepth = halfDepth;
    fractalCache.scanEnd = scanEnd;

    const startP = rawCanAppend && previousRawPMax >= halfDepth
      ? Math.max(halfDepth, previousRawPMax - detectedShift + 1)
      : halfDepth;
    for (let p = startP; p <= pMax; p++) {
      const f = flags[p];
      if (f === 0) continue;
      if (f === 1) {
        pushOrUpdatePivot(p, candles[p].high, true);
      } else if (f === 2) {
        pushOrUpdatePivot(p, candles[p].low, false);
      } else {
        if (candles[p].close >= candles[p].open) {
          pushOrUpdatePivot(p, candles[p].low, false);
          pushOrUpdatePivot(p, candles[p].high, true);
        } else {
          pushOrUpdatePivot(p, candles[p].high, true);
          pushOrUpdatePivot(p, candles[p].low, false);
        }
      }
    }
  } else {
    for (let i = halfDepth * 2; i < scanEnd; i++) {
      const p = i - halfDepth;
      let isH = true;
      let isL = true;

      const ph = candles[p].high;
      const pl = candles[p].low;
      for (let d = 1; d <= halfDepth; d++) {
        if (isH && (candles[p - d].high > ph || candles[p + d].high > ph)) isH = false;
        if (isL && (candles[p - d].low < pl || candles[p + d].low < pl)) isL = false;
        if (!isH && !isL) break;
      }

      if (isH && isL) {
        if (candles[p].close >= candles[p].open) {
          pushOrUpdatePivot(p, candles[p].low, false);
          pushOrUpdatePivot(p, candles[p].high, true);
        } else {
          pushOrUpdatePivot(p, candles[p].high, true);
          pushOrUpdatePivot(p, candles[p].low, false);
        }
      } else if (isH) {
        pushOrUpdatePivot(p, candles[p].high, true);
      } else if (isL) {
        pushOrUpdatePivot(p, candles[p].low, false);
      }
    }
  }

  if (fractalCache) {
    fractalCache.rawPivots = pivots;
    fractalCache.rawLength = n;
    fractalCache.rawScanEnd = scanEnd;
    fractalCache.rawConfigSig = cacheSig;
    fractalCache.rawLastBarClosed = lastBarClosed;
    fractalCache.sourceCandles = candles;
    const tail = candles[n - 1];
    fractalCache.rawTail = [
      tail.timestamp,
      tail.open,
      tail.high,
      tail.low,
      tail.close,
    ];
    let rawInputs = fractalCache.rawInputs;
    const writeEnd = slidingCap ? scanEnd : n;
    if (!rawInputs || rawInputs.length < writeEnd * 5) {
      rawInputs = new Float64Array(Math.max(writeEnd * 5, 5120 * 5));
      for (let i = 0; i < writeEnd; i++) {
        const c = candles[i];
        const j = i * 5;
        rawInputs[j] = c.timestamp;
        rawInputs[j + 1] = c.open;
        rawInputs[j + 2] = c.high;
        rawInputs[j + 3] = c.low;
        rawInputs[j + 4] = c.close;
      }
    } else if (slidingCap && !inputMutationDetected && sharedClosed > 0) {
      if (detectedShift > 0) {
        rawInputs.copyWithin(0, detectedShift * 5, (detectedShift + sharedClosed) * 5);
      }
      for (let i = sharedClosed; i < writeEnd; i++) {
        const c = candles[i];
        const j = i * 5;
        rawInputs[j] = c.timestamp;
        rawInputs[j + 1] = c.open;
        rawInputs[j + 2] = c.high;
        rawInputs[j + 3] = c.low;
        rawInputs[j + 4] = c.close;
      }
    } else {
      for (let i = 0; i < writeEnd; i++) {
        const c = candles[i];
        const j = i * 5;
        rawInputs[j] = c.timestamp;
        rawInputs[j + 1] = c.open;
        rawInputs[j + 2] = c.high;
        rawInputs[j + 3] = c.low;
        rawInputs[j + 4] = c.close;
      }
    }
    fractalCache.rawInputs = rawInputs;
  }
  const outputPivots = fractalCache ? cloneRawPivots(pivots) : pivots;
  lockAbsoluteExtremes(candles, outputPivots);
  appendDevelopingLegIfEnabled(candles, outputPivots, cfg.includeDevelopingLeg);
  return assignStructureLabels(outputPivots);
}

/**
 * Engine 2: Exact 1:1 Port of MT5 `BuildAlternatingPivots` (`MarketStructureEngine.mqh`)
 * - Symmetric fractal scan (`swingBars` left & right)
 * - Balanced Intra-Swing Recovery (recovers real pullback valleys/bounces >= 3 bars between consecutive peaks/troughs)
 * - Guaranteed Absolute Extreme Lock
 */
export function computeFlagProSwings(
  candles: Candle[],
  cfg: ZigZagEngineConfig,
  pointSize = 0.0001,
  lastBarClosed = false,
  fractalCache?: ZigZagFractalCache
): ZigZagPivot[] {
  const n = candles.length;
  const sBars = Math.max(1, Math.round(cfg.swingBars || 6));
  if (n < sBars * 2 + 5) return [];

  const startBar = sBars;
  // A forming last candle cannot be part of the right side of a fractal.
  const scanEnd = n - (lastBarClosed ? 0 : 1);
  const endBar = scanEnd - sBars - 1;

  interface RawPivot {
    bar: number;
    timestampMs: number;
    price: number;
    isHigh: boolean;
  }

  // Step 1: Detect candidate fractal extremes (reusing cached flags when FLAGPRO_SLIDING_CAP=1)
  const rawList: RawPivot[] = [];
  if (fractalCache && isSlidingCapEnabled() && endBar >= startBar) {
    const prevScanEnd = fractalCache.rawScanEnd ?? 0;
    const cachedRawInputs = fractalCache.rawInputs;
    let detectedShift = 0;
    let sharedClosed = 0;
    let mutated = true;
    if (
      cachedRawInputs &&
      fractalCache.halfDepth === sBars &&
      prevScanEnd >= sBars * 2 + 1 &&
      cachedRawInputs.length >= prevScanEnd * 5
    ) {
      const c0Ts = candles[0].timestamp;
      let shift = -1;
      const maxProbe = Math.min(8, prevScanEnd - 1);
      for (let s = 0; s <= maxProbe; s++) {
        if (cachedRawInputs[s * 5] === c0Ts) {
          shift = s;
          break;
        }
      }
      if (shift >= 0) {
        sharedClosed = Math.min(scanEnd, prevScanEnd - shift);
        if (sharedClosed > sBars * 2) {
          mutated = false;
          for (let i = 0; i < sharedClosed; i++) {
            const c = candles[i];
            const j = (i + shift) * 5;
            if (
              cachedRawInputs[j] !== c.timestamp ||
              cachedRawInputs[j + 1] !== c.open ||
              cachedRawInputs[j + 2] !== c.high ||
              cachedRawInputs[j + 3] !== c.low ||
              cachedRawInputs[j + 4] !== c.close
            ) {
              mutated = true;
              break;
            }
          }
          detectedShift = shift;
        }
      }
    }
    let reusedUntil = startBar - 1;
    if (!mutated) {
      const validOldMax = sharedClosed - 1 - sBars;
      if (detectedShift > 0 && validOldMax >= startBar) {
        fractalCache.flags.copyWithin(startBar, startBar + detectedShift, validOldMax + 1 + detectedShift);
      }
      reusedUntil = validOldMax;
    }
    if (fractalCache.flags.length < n) {
      const nextFlags = new Uint8Array(Math.max(n, 5120));
      if (reusedUntil >= startBar) nextFlags.set(fractalCache.flags.subarray(0, reusedUntil + 1));
      fractalCache.flags = nextFlags;
    }
    const flags = fractalCache.flags;
    for (let i = Math.max(startBar, reusedUntil + 1); i <= endBar; i++) {
      let isH = true;
      let isL = true;
      const ih = candles[i].high;
      const il = candles[i].low;
      for (let k = 1; k <= sBars; k++) {
        if (isH && (candles[i - k].high > ih || candles[i + k].high > ih)) isH = false;
        if (isL && (candles[i - k].low < il || candles[i + k].low < il)) isL = false;
        if (!isH && !isL) break;
      }
      flags[i] = (isH ? 1 : 0) | (isL ? 2 : 0);
    }
    let rawInputs = fractalCache.rawInputs;
    if (!rawInputs || rawInputs.length < scanEnd * 5) {
      rawInputs = new Float64Array(Math.max(scanEnd * 5, 5120 * 5));
      for (let i = 0; i < scanEnd; i++) {
        const c = candles[i];
        const j = i * 5;
        rawInputs[j] = c.timestamp;
        rawInputs[j + 1] = c.open;
        rawInputs[j + 2] = c.high;
        rawInputs[j + 3] = c.low;
        rawInputs[j + 4] = c.close;
      }
    } else if (!mutated && sharedClosed > 0) {
      if (detectedShift > 0) rawInputs.copyWithin(0, detectedShift * 5, (detectedShift + sharedClosed) * 5);
      for (let i = sharedClosed; i < scanEnd; i++) {
        const c = candles[i];
        const j = i * 5;
        rawInputs[j] = c.timestamp;
        rawInputs[j + 1] = c.open;
        rawInputs[j + 2] = c.high;
        rawInputs[j + 3] = c.low;
        rawInputs[j + 4] = c.close;
      }
    } else {
      for (let i = 0; i < scanEnd; i++) {
        const c = candles[i];
        const j = i * 5;
        rawInputs[j] = c.timestamp;
        rawInputs[j + 1] = c.open;
        rawInputs[j + 2] = c.high;
        rawInputs[j + 3] = c.low;
        rawInputs[j + 4] = c.close;
      }
    }
    fractalCache.halfDepth = sBars;
    fractalCache.rawScanEnd = scanEnd;
    fractalCache.rawInputs = rawInputs;
    fractalCache.rawPivots = undefined;
    fractalCache.scanEnd = 0;
    for (let i = startBar; i <= endBar; i++) {
      const f = flags[i];
      if (f === 0) continue;
      if (f === 1) {
        rawList.push({ bar: i, timestampMs: candles[i].timestamp, price: candles[i].high, isHigh: true });
      } else if (f === 2) {
        rawList.push({ bar: i, timestampMs: candles[i].timestamp, price: candles[i].low, isHigh: false });
      } else {
        const bull = candles[i].close >= candles[i].open;
        rawList.push({
          bar: i,
          timestampMs: candles[i].timestamp,
          price: bull ? candles[i].high : candles[i].low,
          isHigh: bull,
        });
      }
    }
  } else {
    for (let i = startBar; i <= endBar; i++) {
      let isH = true;
      let isL = true;

      for (let k = 1; k <= sBars; k++) {
        if (candles[i - k].high > candles[i].high || candles[i + k].high > candles[i].high) {
          isH = false;
        }
        if (candles[i - k].low < candles[i].low || candles[i + k].low < candles[i].low) {
          isL = false;
        }
        if (!isH && !isL) break;
      }

      if (isH && !isL) {
        rawList.push({
          bar: i,
          timestampMs: candles[i].timestamp,
          price: candles[i].high,
          isHigh: true,
        });
      } else if (isL && !isH) {
        rawList.push({
          bar: i,
          timestampMs: candles[i].timestamp,
          price: candles[i].low,
          isHigh: false,
        });
      } else if (isH && isL) {
        const bull = candles[i].close >= candles[i].open;
        rawList.push({
          bar: i,
          timestampMs: candles[i].timestamp,
          price: bull ? candles[i].high : candles[i].low,
          isHigh: bull,
        });
      }
    }
  }

  if (rawList.length < 2) return [];

  // Step 2: Build Alternating Swings Sequence (Balanced Intra-Swing Recovery)
  const swings: ZigZagPivot[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const cur = rawList[i];
    if (swings.length === 0) {
      swings.push({
        barIndex: cur.bar,
        timestampMs: cur.timestampMs,
        price: cur.price,
        isHigh: cur.isHigh,
        label: cur.isHigh ? 'H' : 'L',
        confirmed: true,
      });
      continue;
    }

    const last = swings[swings.length - 1];
    if (cur.bar === last.barIndex) continue;

    if (cur.isHigh === last.isHigh) {
      if (cur.isHigh) {
        // Two consecutive Highs -> check for real pullback valley in between
        let minB = last.barIndex;
        let minP = candles[last.barIndex].low;
        for (let b = last.barIndex + 1; b < cur.bar; b++) {
          if (candles[b].low < minP) {
            minP = candles[b].low;
            minB = b;
          }
        }
        if (
          minB > last.barIndex &&
          minP < last.price &&
          cur.price > minP &&
          cur.bar - last.barIndex >= 3 &&
          passesDeviation(last.price, minP, cfg, pointSize)
        ) {
          swings.push({
            barIndex: minB,
            timestampMs: candles[minB].timestamp,
            price: minP,
            isHigh: false,
            label: 'L',
            confirmed: true,
          });
          swings.push({
            barIndex: cur.bar,
            timestampMs: cur.timestampMs,
            price: cur.price,
            isHigh: true,
            label: 'H',
            confirmed: true,
          });
        } else if (cur.price >= last.price) {
          swings[swings.length - 1] = {
            barIndex: cur.bar,
            timestampMs: cur.timestampMs,
            price: cur.price,
            isHigh: true,
            label: 'H',
            confirmed: true,
          };
        }
      } else {
        // Two consecutive Lows -> check for real bounce peak in between
        let maxB = last.barIndex;
        let maxP = candles[last.barIndex].high;
        for (let b = last.barIndex + 1; b < cur.bar; b++) {
          if (candles[b].high > maxP) {
            maxP = candles[b].high;
            maxB = b;
          }
        }
        if (
          maxB > last.barIndex &&
          maxP > last.price &&
          cur.price < maxP &&
          cur.bar - last.barIndex >= 3 &&
          passesDeviation(last.price, maxP, cfg, pointSize)
        ) {
          swings.push({
            barIndex: maxB,
            timestampMs: candles[maxB].timestamp,
            price: maxP,
            isHigh: true,
            label: 'H',
            confirmed: true,
          });
          swings.push({
            barIndex: cur.bar,
            timestampMs: cur.timestampMs,
            price: cur.price,
            isHigh: false,
            label: 'L',
            confirmed: true,
          });
        } else if (cur.price <= last.price) {
          swings[swings.length - 1] = {
            barIndex: cur.bar,
            timestampMs: cur.timestampMs,
            price: cur.price,
            isHigh: false,
            label: 'L',
            confirmed: true,
          };
        }
      }
    } else {
      if (cur.isHigh && cur.price <= last.price) continue;
      if (!cur.isHigh && cur.price >= last.price) continue;
      if (!passesDeviation(last.price, cur.price, cfg, pointSize)) continue;

      swings.push({
        barIndex: cur.bar,
        timestampMs: cur.timestampMs,
        price: cur.price,
        isHigh: cur.isHigh,
        label: cur.isHigh ? 'H' : 'L',
        confirmed: true,
      });
    }
  }

  if (swings.length < 2) return [];

  // Step 3: Guaranteed Absolute Extreme Lock
  lockAbsoluteExtremes(candles, swings);
  appendDevelopingLegIfEnabled(candles, swings, cfg.includeDevelopingLeg);
  return assignStructureLabels(swings);
}

/**
 * Unified entry point dispatching to selected ZigZag engine.
 */
export function buildAlternatingPivots(
  candles: Candle[],
  cfg: ZigZagEngineConfig,
  pointSize = 0.0001,
  opts: { lastBarClosed?: boolean; fractalCache?: ZigZagFractalCache } = {}
): ZigZagPivot[] {
  if (!candles || candles.length < 5) return [];
  const lastBarClosed = opts.lastBarClosed ?? false;
  if (cfg.mode === 'flagpro_swing') {
    return computeFlagProSwings(candles, cfg, pointSize, lastBarClosed, opts.fractalCache);
  }
  return computeTradingViewZigZag(candles, cfg, pointSize, lastBarClosed, opts.fractalCache);
}
