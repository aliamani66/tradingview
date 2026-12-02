import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  FLAGPRO_TF_LABELS,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  ZigZagPivot,
} from '../types';
import { extendBoxBackward, findBreakoutConfirmation } from './boxExtension';
import { IndependentPivotRegistry } from './independentPivots';
import { findBarIndexMs, resolveExactPivotOnCandles } from './pivotTimeMapper';

/**
 * Frontier breakout recovery (live / replay right edge only).
 *
 * The zigzag registers a pivot only after `swingBars` closed candles of its own timeframe. A node
 * whose newest pivot `p2` is that recent is therefore invisible, even when price has ALREADY broken
 * the node's other edge (`p1`) and confirmed it. This adds `p2` as soon as the break happened, so the
 * box is drawn at the break instead of waiting for the next leg.
 *
 * Only `p1` = the last registered pivot and `p2` = the extreme of the still-unregistered tail are
 * considered, and the leg must still pass `isValidFlagLeg`.
 */
function buildPivotsWithFrontierBreakoutRecovery(params: {
  pivots: ZigZagPivot[];
  tf: FlagProTimeframe;
  tfCandles: Candle[];
  chartCandles: Candle[];
  canMapToChart: boolean;
  ipRegistry: IndependentPivotRegistry;
  pointSize: number;
  swingBars: number;
}): ZigZagPivot[] {
  const { pivots, tf, tfCandles, chartCandles, canMapToChart, ipRegistry, pointSize, swingBars } = params;
  const confirmed = pivots.filter((p) => p.confirmed);
  const n = tfCandles.length;
  if (confirmed.length < 2 || n < 3) return pivots;

  const last = confirmed[confirmed.length - 1];
  if (last.lockedByHTF && last.lockedByHTF.length > 0) return pivots;
  if (last.barIndex >= n - 1) return pivots;

  const tfSec = FLAGPRO_TF_SECONDS[tf];
  const fine =
    canMapToChart && last.timestampMs >= chartCandles[0].timestamp - tfSec * 1000
      ? chartCandles
      : tfCandles;

  const exactP1 = resolveExactPivotOnCandles(last.timestampMs, tf, last.price, last.isHigh, fine, pointSize);
  const fromIdx = exactP1.barIndex >= 0 ? exactP1.barIndex : findBarIndexMs(fine, exactP1.timestampMs);
  if (fromIdx < 0 || fromIdx >= fine.length - 2) return pivots;

  // p1 Low  -> bounce to the highest high -> a later candle breaks below p1 (bearish node)
  // p1 High -> pullback to the lowest low -> a later candle breaks above p1 (bullish node)
  const wantHighP2 = !last.isHigh;
  let extPrice = exactP1.exactPrice;
  let extIdx = -1;
  let broke = false;
  for (let k = fromIdx + 1; k < fine.length; k++) {
    const c = fine[k];
    const breaksP1 = wantHighP2 ? c.low < exactP1.exactPrice : c.high > exactP1.exactPrice;
    if (breaksP1) {
      broke = extIdx >= 0;
      break;
    }
    if (wantHighP2 ? c.high > extPrice : c.low < extPrice) {
      extPrice = wantHighP2 ? c.high : c.low;
      extIdx = k;
    }
  }
  if (!broke) return pivots;

  const p2TfIdx = findBarIndexMs(tfCandles, fine[extIdx].timestamp);
  if (p2TfIdx <= last.barIndex) return pivots;
  // Only the zone the zigzag cannot have registered yet (fewer than `swingBars` closed candles after it)
  if (p2TfIdx < n - 1 - (Math.max(1, swingBars) + 1)) return pivots;

  const p2: ZigZagPivot = {
    barIndex: p2TfIdx,
    timestampMs: tfCandles[p2TfIdx].timestamp,
    price: extPrice,
    isHigh: wantHighP2,
    label: wantHighP2 ? 'H' : 'L',
    confirmed: true,
  };
  const probe = [p2];
  ipRegistry.applyHtfLocksToLowerTimeframePivots(probe, tf, tfCandles);

  const lastIdx = pivots.lastIndexOf(last);
  const out = [...pivots.slice(0, lastIdx + 1).map((p) => ({ ...p })), probe[0]];
  return isValidFlagLeg(out.length - 2, out) ? out : pivots;
}

/**
 * Evaluates whether leg `(pivots[idx], pivots[idx + 1])` is a valid corrective pullback Flag leg:
 * 1. Must NOT touch a Higher-Timeframe Locked Independent Pivot (`lockedByHTF`).
 * 2. Both endpoints must be confirmed pivots.
 * 3. Drop (`High -> Low`): pullback Low `p2.price` must hold strictly above previous Low `prevL`.
 * 4. Rally (`Low -> High`): pullback High `p2.price` must hold strictly below previous High `prevH`.
 */
export function isValidFlagLeg(idx: number, pivots: ZigZagPivot[]): boolean {
  if (idx < 0 || idx >= pivots.length - 1) return false;
  const p1 = pivots[idx];
  const p2 = pivots[idx + 1];

  if (!p1.confirmed || !p2.confirmed) return false;

  // Core HTF Box Pivot Lock Rule:
  // If either endpoint is an Independent Pivot from a checked Higher-Timeframe box (e.g. 4h),
  // do NOT draw a lower-timeframe corrective box on that major peak/trough!
  if (
    (p1.lockedByHTF && p1.lockedByHTF.length > 0) ||
    (p2.lockedByHTF && p2.lockedByHTF.length > 0)
  ) {
    return false;
  }

  let prevH = -1;
  let prevL = -1;
  let prevHIdx = -1;
  let prevLIdx = -1;
  for (let j = idx - 1; j >= 0; j--) {
    if (pivots[j].isHigh && prevH < 0) {
      prevH = pivots[j].price;
      prevHIdx = j;
    }
    if (!pivots[j].isHigh && prevL < 0) {
      prevL = pivots[j].price;
      prevLIdx = j;
    }
    if (prevH > 0 && prevL > 0) break;
  }

  // 1. Corrective Drop in Uptrend (High -> Low):
  // Standard Flag (`p2.price > prevL`) OR Engulfing Next Flag (`Ú¯Ø±Ù‡ Ø¨Ø¹Ø¯ÛŒ Ø¯Ø±Ø¨Ø±Ú¯ÛŒØ±Ù†Ø¯Ù‡`) where `p1 >= prevH`,
  // `p2` sweeps `prevL` (engulfing the earlier internal flag!) while holding strictly above the wave's origin Low!
  if (p1.isHigh && !p2.isHigh) {
    if (prevL > 0 && p2.price > prevL) return true;

    if (prevH > 0 && p1.price >= prevH && prevLIdx >= 2) {
      for (let k = prevLIdx - 1; k >= Math.max(0, prevLIdx - 4); k--) {
        const pk = pivots[k];
        if (pk.lockedByHTF && pk.lockedByHTF.length > 0) {
          if (!pk.isHigh) {
            return p2.price > pk.price && prevL > pk.price;
          }
          break;
        }
        if (!pk.isHigh) {
          if (prevL > pk.price && p2.price > pk.price) {
            return true;
          }
          break;
        }
      }
    }
    return false;
  }

  // 2. Corrective Rally in Downtrend (Low -> High):
  // Standard Flag (`p2.price < prevH`) OR Engulfing Next Flag (`Ú¯Ø±Ù‡ Ø¨Ø¹Ø¯ÛŒ Ø¯Ø±Ø¨Ø±Ú¯ÛŒØ±Ù†Ø¯Ù‡`) where `p1 <= prevL`,
  // `p2` sweeps `prevH` (engulfing the earlier internal flag!) while holding strictly below the wave's origin High!
  if (!p1.isHigh && p2.isHigh) {
    if (prevH > 0 && p2.price < prevH) return true;

    if (prevL > 0 && p1.price <= prevL && prevHIdx >= 2) {
      for (let k = prevHIdx - 1; k >= Math.max(0, prevHIdx - 4); k--) {
        const pk = pivots[k];
        if (pk.lockedByHTF && pk.lockedByHTF.length > 0) {
          if (pk.isHigh) {
            return p2.price < pk.price && prevH < pk.price;
          }
          break;
        }
        if (pk.isHigh) {
          if (prevH < pk.price && p2.price < pk.price) {
            return true;
          }
          break;
        }
      }
    }
    return false;
  }

  return false;
}

/**
 * Processes a single timeframe's alternating ZigZag pivots:
 * - Applies HTF Independent Pivot locks (`lockedByHTF`)
 * - Identifies corrective Flag legs & Pre-IP (`LS`) candidates
 * - Validates breakout confirmation & backward extension
 * - Registers this timeframe's confirmed Box Top/Bottom edges as Independent Pivots if `useAsIndepPivot` is checked
 * - Applies `>80%` same-timeframe overlap deduplication
 */
export function detectTimeframeFlagBoxes(params: {
  tf: FlagProTimeframe;
  pivots: ZigZagPivot[];
  tfCandles: Candle[];
  chartCandles: Candle[];
  chartTf: string;
  settings: FlagProSettings;
  ipRegistry: IndependentPivotRegistry;
  pointSize: number;
  limitStartTimeMs: number;
  /** Whether this TF is explicitly referenced as an `originIpSource` by another active TF */
  forceRegisterBoxEdgesAsIp?: boolean;
  /** Optional index into `historicalSegments[tf]` when scanning a deep historical swing leg */
  segmentIdx?: number;
}): FlagBoxItem[] {
  const {
    tf,
    pivots: rawPivots,
    tfCandles,
    chartCandles,
    chartTf,
    settings,
    ipRegistry,
    pointSize,
    limitStartTimeMs,
    forceRegisterBoxEdgesAsIp = false,
    segmentIdx,
  } = params;

  if (rawPivots.length < 2 || tfCandles.length < 3) return [];

  const tfCfg = settings.timeframes[tf];
  if (!tfCfg) return [];

  const chartSec = getTimeframeSeconds(chartTf);
  const tfSec = FLAGPRO_TF_SECONDS[tf];
  const canMapToChart =
    chartCandles.length > 0 && chartSec <= tfSec;

  // Step 0: Mark pivots locked by higher-timeframe boxes (`useAsIndepPivot`)
  ipRegistry.applyHtfLocksToLowerTimeframePivots(rawPivots, tf, tfCandles);

  // Step 0b: At the live/replay right edge, immediately recover a Flag leg whose floor/ceiling has
  // ALREADY broken without waiting for `swingBars` future HTF bars or the next leg to finish!
  const pivots =
    segmentIdx === undefined
      ? buildPivotsWithFrontierBreakoutRecovery({
          pivots: rawPivots,
          tf,
          tfCandles,
          chartCandles,
          canMapToChart,
          ipRegistry,
          pointSize,
          swingBars: settings.zigzag.swingBars,
        })
      : rawPivots;

  const count = pivots.length;
  if (count < 2) return [];

  // Step 1: Identify candidate Flag legs & mark which pivots belong to boxes
  const isLegBox = new Array<boolean>(count).fill(false);
  const pivotInBox = new Array<boolean>(count).fill(false);

  for (let i = 0; i < count - 1; i++) {
    if (isValidFlagLeg(i, pivots)) {
      isLegBox[i] = true;
      pivotInBox[i] = true;
      pivotInBox[i + 1] = true;
    }
  }

  const resolvePivotExact = (p: ZigZagPivot) => {
    if (
      canMapToChart &&
      p.timestampMs >= chartCandles[0].timestamp - tfSec * 1000
    ) {
      return resolveExactPivotOnCandles(
        p.timestampMs,
        tf,
        p.price,
        p.isHigh,
        chartCandles,
        pointSize
      );
    }
    return resolveExactPivotOnCandles(
      p.timestampMs,
      tf,
      p.price,
      p.isHigh,
      tfCandles,
      pointSize
    );
  };

  // Step 2: Identify Pre-IP (`LS`) boxes leading into Independent Pivots on this timeframe
  const isPreIPBox = new Array<boolean>(count).fill(false);
  const targetIPIsHighArr = new Array<boolean>(count).fill(false);
  const targetIPTimeArr = new Array<number>(count).fill(0);
  const targetIPPriceArr = new Array<number>(count).fill(0);

  for (let p = 0; p < count; p++) {
    if (!pivots[p].confirmed) continue;
    // Any pivot NOT absorbed into a corrective box on this TF (including HTF-locked pivots!) is an IP boundary
    if (pivotInBox[p]) continue;

    let prevBoxLegIdx = -1;
    const wantBullLS = pivots[p].isHigh;
    for (let k = p - 1; k >= 0; k--) {
      if (isLegBox[k] && pivots[k].isHigh === wantBullLS) {
        prevBoxLegIdx = k;
        break;
      }
    }

    const exactIP = resolvePivotExact(pivots[p]);

    if (prevBoxLegIdx >= 0 && !isPreIPBox[prevBoxLegIdx]) {
      isPreIPBox[prevBoxLegIdx] = true;
      targetIPIsHighArr[prevBoxLegIdx] = pivots[p].isHigh;
      targetIPTimeArr[prevBoxLegIdx] = exactIP.timestampMs;
      targetIPPriceArr[prevBoxLegIdx] = exactIP.exactPrice;
    }

    // Register structural pivot in IP registry (filtered visually if `onlyBoxLockedIndepPivots` is true)
    const htfLocks = pivots[p].lockedByHTF;
    const isLocked = Array.isArray(htfLocks) && htfLocks.length > 0;
    ipRegistry.upsertPivot({
      timestampMs: exactIP.timestampMs,
      price: exactIP.exactPrice,
      isHigh: pivots[p].isHigh,
      tf,
      hasIP: true,
      fromBoxEdgeLock: isLocked,
    });
  }

  // Step 3: Validate breakout confirmation, extend backward, and build confirmed FlagBoxItems
  const tfTag = FLAGPRO_TF_LABELS[tf];
  const createdBoxes: FlagBoxItem[] = [];

  for (let i = 0; i < count - 1; i++) {
    if (!isLegBox[i]) continue;
    const p1 = pivots[i];
    const p2 = pivots[i + 1];

    // Note: Do NOT discard boxes older than `limitStartTimeMs` here when Smart Proximity Radar is enabled,
    // because unmitigated boxes from prior historical legs must remain discoverable when price returns to them!
    if (
      !settings.enableProximityRadar &&
      !settings.smartDisplayMode &&
      limitStartTimeMs > 0 &&
      p1.timestampMs < limitStartTimeMs
    ) {
      continue;
    }

    // Choose reference candle array covering `[p1..live]` with finest available resolution
    const useChartSeries =
      canMapToChart &&
      p1.timestampMs >= chartCandles[0].timestamp - tfSec * 1000;
    const refCandles = useChartSeries ? chartCandles : tfCandles;

    const exact1 = resolveExactPivotOnCandles(
      p1.timestampMs,
      tf,
      p1.price,
      p1.isHigh,
      refCandles,
      pointSize
    );
    const exact2 = resolveExactPivotOnCandles(
      p2.timestampMs,
      tf,
      p2.price,
      p2.isHigh,
      refCandles,
      pointSize
    );

    const idx1 = exact1.barIndex >= 0 ? exact1.barIndex : findBarIndexMs(refCandles, exact1.timestampMs);
    const idx2 = exact2.barIndex >= 0 ? exact2.barIndex : findBarIndexMs(refCandles, exact2.timestampMs);
    if (idx1 < 0 || idx2 < 0) continue;

    const exactP1 = exact1.exactPrice;
    const exactP2 = exact2.exactPrice;
    const boxTop = Math.max(exactP1, exactP2);
    const boxBottom = Math.min(exactP1, exactP2);
    if (boxTop <= boxBottom) continue;

    const topPivotTimeMs = p1.isHigh ? exact1.timestampMs : exact2.timestampMs;
    const bottomPivotTimeMs = p1.isHigh ? exact2.timestampMs : exact1.timestampMs;

    const idxStart = Math.min(idx1, idx2);
    const idxEnd = Math.max(idx1, idx2);

    // Backward Extension
    const leftIdx = settings.backwardExtension
      ? extendBoxBackward(refCandles, idxStart, boxTop, boxBottom)
      : idxStart;

    // Forward Breakout Confirmation
    const breakout = findBreakoutConfirmation(refCandles, idxEnd, boxTop, boxBottom);

    // Pending node (spec 6.1 rule 2): both ends registered, neither edge broken yet. On an
    // independent-pivot source TF its edges are independent pivots from now on; no box yet.
    // A leg broken on the wrong side registers nothing (the pipeline recomputes every run).
    // A deep historical segment ends before "now", so its unbroken legs are not pending.
    if (!breakout.brokeUp && !breakout.brokeDown) {
      if ((tfCfg.useAsIndepPivot || forceRegisterBoxEdgesAsIp) && segmentIdx === undefined) {
        ipRegistry.registerBoxEdgesAsIndependentPivots({
          tf,
          topPivotTimeMs,
          topPrice: boxTop,
          bottomPivotTimeMs,
          bottomPrice: boxBottom,
          pending: true,
        });
      }
      continue;
    }

    // Fundamental RTM / FlagPro Confirmation Rule:
    // Drop (High -> Low) MUST break above `boxTop` to confirm Bullish Flag.
    // Rally (Low -> High) MUST break below `boxBottom` to confirm Bearish Flag.
    if (p1.isHigh && !p2.isHigh) {
      if (!breakout.brokeUp) continue;
    } else if (!p1.isHigh && p2.isHigh) {
      if (!breakout.brokeDown) continue;
    } else if (!breakout.brokeUp && !breakout.brokeDown) {
      continue;
    }

    let rightIdx = breakout.confirmIdx >= 0 ? breakout.confirmIdx : idxEnd;
    if (rightIdx <= leftIdx && leftIdx < refCandles.length - 1) {
      rightIdx = leftIdx + 1;
    }
    if (rightIdx < refCandles.length - 1) {
      rightIdx += 1;
    }

    const t1Ms = refCandles[leftIdx].timestamp;
    const t2Ms = refCandles[rightIdx].timestamp;
    const formationTimeMs = refCandles[idxEnd].timestamp;
    const confirmationTimeMs =
      breakout.confirmIdx >= 0
        ? refCandles[breakout.confirmIdx].timestamp
        : formationTimeMs;

    const isBullish = breakout.brokeUp ? true : breakout.brokeDown ? false : !p1.isHigh && p2.isHigh;
    const boxKey = `${Math.floor(p1.timestampMs / 1000)}_${Math.floor(p2.timestampMs / 1000)}`;
    const boxType = p1.isHigh ? 'B' : 'R';
    const preTag = isPreIPBox[i] && settings.enableLS ? '_PREIP_' : '_';
    const boxName = `FLAGPRO_BOX_${tfTag}${preTag}${boxType}_${boxKey}`;

    const rsTags: string[] = [];
    if (isPreIPBox[i] && settings.enableLS) {
      rsTags.push('LS');
    }

    const segPrefix = segmentIdx !== undefined ? `seg${segmentIdx}_` : '';
    const boxItem: FlagBoxItem = {
      id: `${tf}_${segPrefix}${boxKey}_${i}`,
      boxName,
      tf,
      tfTag,
      swingIdx: i,
      segmentIdx,
      t1Ms,
      shapeStartMs: t1Ms,
      t2Ms,
      formationTimeMs,
      confirmationTimeMs,
      topPivotTimeMs,
      bottomPivotTimeMs,
      top: boxTop,
      bottom: boxBottom,
      isMitigated: false,
      baseColor: tfCfg.color,
      baseWidth: tfCfg.lineWidth,
      baseStyle: tfCfg.lineStyle,
      isBullish,
      isPreIP: isPreIPBox[i],
      isLSBull: targetIPIsHighArr[i],
      lsSourceTfTag: isPreIPBox[i] ? tfTag : '',
      lsAnchorIpPrice: isPreIPBox[i] ? targetIPPriceArr[i] : undefined,
      targetIPTimeMs: targetIPTimeArr[i],
      targetIPIsHigh: targetIPIsHighArr[i],
      isBOFlag: false,
      isRSBull: false,
      isOInner: false,
      isOInnerBull: false,
      originSourceTfTag: '',
      isSwap: false,
      isSwapBull: false,
      swapSourceRole: '',
      rsTags,
      conciseRoleTag: '',
      fullChainRoleTag: '',
      displayLabel: `${tfTag} ${isBullish ? '▲' : '▼'} Flag`,
      drawColor: tfCfg.color,
      drawWidth: tfCfg.lineWidth,
      drawStyle: tfCfg.lineStyle,
      isMacro: tf === '1W' || tf === '1D' || tf === '4h',
      hasTradeEntered: false,
      passesRoleFilter: true,
    };

    createdBoxes.push(boxItem);
  }

  // Step 4: Overlapping Box Deduplication (>80% vertical overlap within overlapping time span)
  let survivingBoxes = createdBoxes;
  if (settings.removeOverlapping && survivingBoxes.length > 1) {
    const removed = new Set<number>();
    const thresh = Math.max(0.5, Math.min(0.99, settings.overlapThreshold || 0.8));

    // A node whose far edge (top of a bearish node, bottom of a bullish one) was broken before the
    // newer node started is dead: the two are separate zones, neither absorbs the other.
    const wasBrokenBefore = (b: FlagBoxItem, untilTs: number): boolean => {
      const series =
        canMapToChart && b.confirmationTimeMs >= chartCandles[0].timestamp ? chartCandles : tfCandles;
      for (let k = Math.max(0, findBarIndexMs(series, b.confirmationTimeMs)); k < series.length; k++) {
        const c = series[k];
        if (c.timestamp <= b.confirmationTimeMs) continue;
        if (c.timestamp >= untilTs) break;
        if (b.isBullish ? c.low < b.bottom : c.high > b.top) return true;
      }
      return false;
    };

    for (let i = 0; i < survivingBoxes.length; i++) {
      if (removed.has(i)) continue;
      const b1 = survivingBoxes[i];
      const h1 = b1.top - b1.bottom;
      if (h1 <= 0) continue;

      for (let j = i + 1; j < survivingBoxes.length; j++) {
        if (removed.has(j)) continue;
        const b2 = survivingBoxes[j];
        // Opposite-polarity nodes (bullish Demand vs bearish Supply) must never absorb
        // or copy directional LS polarity from each other during overlap deduplication.
        if (b1.isBullish !== b2.isBullish) continue;
        const h2 = b2.top - b2.bottom;
        if (h2 <= 0) continue;

        const timeOverlap = !(b1.t2Ms < b2.t1Ms || b2.t2Ms < b1.t1Ms);
        const adjacentSameDirWave =
          b1.isBullish === b2.isBullish && b2.swingIdx - b1.swingIdx <= 4;
        if (!timeOverlap && !adjacentSameDirWave) continue;

        const interTop = Math.min(b1.top, b2.top);
        const interBot = Math.max(b1.bottom, b2.bottom);
        if (interTop <= interBot) continue;

        const interH = interTop - interBot;
        const r1 = interH / h1; // Fraction of earlier `b1` covered by newer `b2`
        const r2 = interH / h2; // Fraction of newer `b2` covered by earlier `b1`

        if (
          (r1 > thresh || r2 > thresh) &&
          wasBrokenBefore(b1, Math.min(b2.topPivotTimeMs, b2.bottomPivotTimeMs))
        ) {
          continue;
        }

        if (r1 > thresh || r2 > thresh) {
          // RTM Engulfing Rule: If newer box `b2` (`Ú¯Ø±Ù‡ Ø¨Ø¹Ø¯ÛŒ`) encompasses/covers `>= thresh` of `b1`
          // (and is at least ~92% as tall or taller), `b2` absorbed `b1` => `b2` MUST replace `b1`!
          const b2EncompassesB1 = r1 > thresh && h2 >= h1 * 0.92;

          if (b2EncompassesB1) {
            if (b1.isPreIP && !b2.isPreIP && b1.isLSBull === b2.isBullish && b1.targetIPTimeMs > b2.t1Ms) {
              b2.isPreIP = true;
              b2.isLSBull = b1.isLSBull;
              b2.lsSourceTfTag = b1.lsSourceTfTag;
              b2.lsAnchorIpPrice = b1.lsAnchorIpPrice;
              b2.targetIPTimeMs = b1.targetIPTimeMs;
              b2.targetIPIsHigh = b1.targetIPIsHigh;
              if (!b2.rsTags.includes('LS') && settings.enableLS) {
                b2.rsTags.push('LS');
              }
            }
            if (settings.backwardExtension && b1.t1Ms < b2.t1Ms) {
              b2.t1Ms = b1.t1Ms;
            }
            removed.add(i);
            break;
          } else if (b1.isPreIP && !b2.isPreIP) {
            removed.add(j);
          } else if (!b1.isPreIP && b2.isPreIP) {
            removed.add(i);
            break;
          } else {
            // `b1` is the larger outer encompassing box (`r2 > thresh && r1 <= thresh`) => keep `b1`
            removed.add(j);
          }
        }
      }
    }
    survivingBoxes = survivingBoxes.filter((_, idx) => !removed.has(idx));
  }

  // Step 5: NEW RULE â€” If `useAsIndepPivot` checkbox is checked on this timeframe (e.g. `4h` or `1h`),
  // OR another timeframe explicitly requested this TF as its `originIpSource`,
  // register the Top & Bottom pivots of every surviving confirmed box as Locked Independent Pivots!
  if (tfCfg.useAsIndepPivot || forceRegisterBoxEdgesAsIp) {
    for (const box of survivingBoxes) {
      ipRegistry.registerBoxEdgesAsIndependentPivots({
        tf,
        topPivotTimeMs: box.topPivotTimeMs,
        topPrice: box.top,
        bottomPivotTimeMs: box.bottomPivotTimeMs,
        bottomPrice: box.bottom,
      });
    }
  }

  return survivingBoxes;
}
