import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  FLAGPRO_TF_LABELS,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  IndependentPivotItem,
  IpReactionLink,
  MtfCandleMap,
  TF_TOP_DOWN_ORDER,
  ZigZagPivot,
} from '../types';
import { detectTimeframeFlagBoxes } from './boxDetector';
import {
  applyForwardExtensionAndSwaps,
  getEffectiveBoxBullish,
} from './boxExtension';
import { finalizeBoxLabelsAndStyles } from './flagNamingEngine';
import { IndependentPivotRegistry } from './independentPivots';
import { findBarIndexMs } from './pivotTimeMapper';
import { computeLiveProximityMetrics } from './smartProximityEngine';
import { buildAlternatingPivots } from './zigzagEngine';

function getReactionRoleWeight(b: FlagBoxItem): number {
  let w = 0;
  if (b.isOInner) w += 40;
  if (b.isSwap) w += 35;
  if (b.isBOFlag) w += 30;
  if (b.isPreIP) w += 25;
  return w;
}

const FINER_TF_BONUS: Record<FlagProTimeframe, number> = {
  '1m': 75,
  '5m': 55,
  '15m': 38,
  '1h': 22,
  '4h': 10,
  '1D': 4,
  '1W': 0,
};

function findFinestCandleAtTs(
  tsMs: number,
  chartCandles: Candle[],
  mtfCandles: MtfCandleMap
): { candle: Candle | undefined; series: Candle[]; idx: number } {
  const candidates: Array<Candle[] | undefined> = [
    mtfCandles['1m'],
    mtfCandles['5m'],
    chartCandles,
    mtfCandles['15m'],
    mtfCandles['1h'],
    mtfCandles['4h'],
  ];
  for (const s of candidates) {
    if (!s || s.length === 0) continue;
    if (tsMs >= s[0].timestamp && tsMs <= s[s.length - 1].timestamp + 3600_000) {
      const idx = findBarIndexMs(s, tsMs);
      if (idx >= 0) return { candle: s[idx], series: s, idx };
    }
  }
  const fallbackIdx =
    chartCandles.length > 0 ? findBarIndexMs(chartCandles, tsMs) : -1;
  return {
    candle: fallbackIdx >= 0 ? chartCandles[fallbackIdx] : undefined,
    series: chartCandles,
    idx: fallbackIdx,
  };
}

function getOrderedMicroSourcesForTimestamp(
  tsMs: number,
  chartCandles: Candle[],
  chartTf: string,
  mtfCandles: MtfCandleMap
): Array<{ tf: FlagProTimeframe; candles: Candle[] }> {
  const CASCADE_ORDER: FlagProTimeframe[] = ['1m', '5m', '15m', '1h', '4h'];
  const result: Array<{ tf: FlagProTimeframe; candles: Candle[] }> = [];

  for (const tf of CASCADE_ORDER) {
    const mtfArr = mtfCandles[tf];
    const chartArr = tf === chartTf ? chartCandles : undefined;
    const c =
      chartArr && (!mtfArr || chartArr.length > mtfArr.length)
        ? chartArr
        : mtfArr;
    if (!c || c.length < 15) continue;

    const tfMs = FLAGPRO_TF_SECONDS[tf] * 1000;
    const minHistoryBars = Math.min(10, Math.floor(c.length / 2));
    if (
      tsMs >= c[0].timestamp + tfMs * minHistoryBars &&
      tsMs <= c[c.length - 1].timestamp + tfMs
    ) {
      result.push({ tf, candles: c });
    }
  }
  return result;
}

interface DirectReactionMatch {
  ok: boolean;
  score: number;
  isSurgical: boolean;
}

/**
 * Unified evaluator testing whether node `b` cleanly stopped & reversed `(p.price, p.timestampMs)`
 * with post-pivot displacement `reversalMove`.
 */
function evaluateDirectNodeReaction(params: {
  box: FlagBoxItem;
  pivotPrice: number;
  pivotTimeMs: number;
  pivotIsHigh: boolean;
  pivotCandle: Candle | undefined;
  reversalMove: number;
  chartAtr14: number;
  pointSize: number;
  safePip: number;
  isIpMode?: boolean;
}): DirectReactionMatch {
  const {
    box: b,
    pivotPrice,
    pivotTimeMs,
    pivotIsHigh,
    pivotCandle,
    reversalMove,
    chartAtr14,
    pointSize,
    safePip,
    isIpMode = false,
  } = params;

  const isBull = getEffectiveBoxBullish(b);
  if (pivotIsHigh ? isBull : !isBull) {
    return { ok: false, score: 0, isSurgical: false };
  }

  const tfMs = FLAGPRO_TF_SECONDS[b.tf] * 1000;
  const lastFormTs = Math.max(
    b.confirmationTimeMs,
    b.topPivotTimeMs,
    b.bottomPivotTimeMs
  );
  if (pivotTimeMs <= lastFormTs) {
    return { ok: false, score: 0, isSurgical: false };
  }

  // Strictly prevent an Independent Pivot from matching a box formed on/anchored at the IP itself!
  if (isIpMode) {
    const ownEdgeTs = pivotIsHigh ? b.topPivotTimeMs : b.bottomPivotTimeMs;
    if (Math.abs(ownEdgeTs - pivotTimeMs) <= Math.max(tfMs, 120_000)) {
      return { ok: false, score: 0, isSurgical: false };
    }
    if (pivotTimeMs < b.confirmationTimeMs + Math.min(tfMs, 300_000)) {
      return { ok: false, score: 0, isSurgical: false };
    }
  }

  const trueMitTs =
    b.mitigationTimeMs && b.mitigationTimeMs > 0 ? b.mitigationTimeMs : b.t2Ms;
  if (b.isMitigated && trueMitTs < pivotTimeMs - tfMs * 2) {
    return { ok: false, score: 0, isSurgical: false };
  }

  const boxH = Math.max(pointSize * 2, b.top - b.bottom);
  if (reversalMove < Math.min(boxH * 0.55, chartAtr14 * 1.2)) {
    return { ok: false, score: 0, isSurgical: false };
  }

  const entryTol = Math.max(safePip * 0.6, boxH * 0.08);
  const maxHuntPierce = Math.min(boxH * 0.45, chartAtr14 * 0.65);

  let cleanInside = false;
  if (pivotIsHigh) {
    if (
      pivotPrice < b.bottom - entryTol ||
      pivotPrice > b.top + maxHuntPierce
    ) {
      return { ok: false, score: 0, isSurgical: false };
    }
    if (pivotPrice > b.top) {
      if (
        pivotCandle &&
        Math.max(pivotCandle.open, pivotCandle.close) > b.top + pointSize * 4
      ) {
        return { ok: false, score: 0, isSurgical: false };
      }
    } else {
      cleanInside = pivotPrice >= b.bottom;
    }
  } else {
    if (
      pivotPrice > b.top + entryTol ||
      pivotPrice < b.bottom - maxHuntPierce
    ) {
      return { ok: false, score: 0, isSurgical: false };
    }
    if (pivotPrice < b.bottom) {
      if (
        pivotCandle &&
        Math.min(pivotCandle.open, pivotCandle.close) <
          b.bottom - pointSize * 4
      ) {
        return { ok: false, score: 0, isSurgical: false };
      }
    } else {
      cleanInside = pivotPrice <= b.top;
    }
  }

  const isSurgical = boxH <= chartAtr14 * 3.8;
  const compactnessBonus = Math.max(
    0,
    70 - (boxH / Math.max(pointSize, chartAtr14)) * 10
  );
  const tfBonus = isIpMode ? FINER_TF_BONUS[b.tf] || 0 : 0;
  const score =
    (cleanInside ? 105 : 55) +
    getReactionRoleWeight(b) +
    compactnessBonus +
    tfBonus;

  return { ok: true, score, isSurgical };
}

/**
 * Shared Lazy Tier-2 builder for fine `swingBars = 2` micro-flags on `1m` / `5m` slices.
 */
function buildLazyMicroPoolSlice(params: {
  srcCandles: Candle[];
  srcTf: FlagProTimeframe;
  targetTimestamps: number[];
  chartCandles: Candle[];
  chartTf: string;
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
  pointSize: number;
  safePip: number;
  idPrefix: string;
}): FlagBoxItem[] {
  const {
    srcCandles,
    srcTf,
    targetTimestamps,
    chartCandles,
    chartTf,
    mtfCandles,
    settings,
    pointSize,
    safePip,
    idPrefix,
  } = params;

  if (srcCandles.length < 15 || targetTimestamps.length === 0) return [];

  const maxBarsSlice = 4500;
  const minTs = Math.min(...targetTimestamps);
  const lookbackPadMs = FLAGPRO_TF_SECONDS[srcTf] * 1000 * 500;
  let sliceStartIdx = findBarIndexMs(srcCandles, minTs - lookbackPadMs);
  if (sliceStartIdx < 0) sliceStartIdx = 0;
  if (srcCandles.length - sliceStartIdx > maxBarsSlice) {
    sliceStartIdx = srcCandles.length - maxBarsSlice;
  }
  const slicedMicro =
    sliceStartIdx > 0 ? srcCandles.slice(sliceStartIdx) : srcCandles;

  if (slicedMicro.length < 15) return [];

  const finePivots = buildAlternatingPivots(
    slicedMicro,
    {
      mode: 'flagpro_swing',
      swingBars: 2,
      depth: 4,
      deviationPct: 0,
      deviationPoints: 0,
      backstep: 1,
      includeDevelopingLeg: false,
    },
    pointSize
  );
  const tempIpReg = new IndependentPivotRegistry(settings, pointSize);
  const rawFineBoxes = detectTimeframeFlagBoxes({
    tf: srcTf,
    pivots: finePivots,
    tfCandles: slicedMicro,
    chartCandles,
    chartTf,
    settings: {
      ...settings,
      removeOverlapping: true,
    },
    ipRegistry: tempIpReg,
    pointSize,
    limitStartTimeMs: 0,
  });
  if (rawFineBoxes.length > 0) {
    applyForwardExtensionAndSwaps({
      boxes: rawFineBoxes,
      chartCandles,
      chartTf,
      mtfCandles,
      settings,
      pipSize: safePip,
      skipSwaps: true,
    });
    finalizeBoxLabelsAndStyles(rawFineBoxes, settings);
    for (const fb of rawFineBoxes) {
      fb.id = `${idPrefix}_${fb.id}`;
    }
  }
  return rawFineBoxes;
}

/**
 * Tier 3A helper: finds a clean 1st-retest Swap / Flip reaction of an earlier broken opposite-polarity box.
 */
function findBestFlipReaction(params: {
  pool: FlagBoxItem[];
  activeIds: Set<string>;
  pivotPrice: number;
  pivotTimeMs: number;
  pivotIsHigh: boolean;
  refSeries: Candle[];
  chartAtr14: number;
  pointSize: number;
}): { box: FlagBoxItem; isActive: boolean } | null {
  const {
    pool,
    activeIds,
    pivotPrice,
    pivotTimeMs,
    pivotIsHigh,
    refSeries,
    chartAtr14,
    pointSize,
  } = params;

  if (refSeries.length < 5) return null;
  const pivotBarIdx = findBarIndexMs(refSeries, pivotTimeMs);
  if (pivotBarIdx <= 0) return null;

  let bestFlip: { box: FlagBoxItem; isActive: boolean; score: number } | null =
    null;

  for (const b of pool) {
    const boxH = Math.max(pointSize * 2, b.top - b.bottom);
    if (boxH > chartAtr14 * 4.2) continue;

    const isBull = getEffectiveBoxBullish(b);
    if (isBull !== pivotIsHigh) continue;

    const flipBreakTs =
      b.mitigationTimeMs && b.mitigationTimeMs > 0 ? b.mitigationTimeMs : b.t2Ms;
    if (!b.isMitigated || flipBreakTs <= 0) continue;

    const tfMs = FLAGPRO_TF_SECONDS[b.tf] * 1000;
    if (pivotTimeMs <= flipBreakTs + tfMs) continue;

    const insideBrokenZone = pivotIsHigh
      ? pivotPrice >= b.bottom && pivotPrice <= b.top
      : pivotPrice <= b.top && pivotPrice >= b.bottom;
    if (!insideBrokenZone) continue;

    const checkStartIdx = Math.max(
      0,
      findBarIndexMs(refSeries, flipBreakTs + tfMs * 2)
    );
    const checkEndIdx = findBarIndexMs(refSeries, pivotTimeMs - tfMs * 2);
    if (checkStartIdx <= 0 && flipBreakTs < refSeries[0].timestamp) continue;

    let touchedEarlier = false;
    for (let k = checkStartIdx; k <= checkEndIdx && k < pivotBarIdx; k++) {
      const c = refSeries[k];
      if (c.timestamp <= flipBreakTs + tfMs * 2) continue;
      if (c.timestamp >= pivotTimeMs - tfMs * 2) break;
      if (pivotIsHigh && c.high >= b.bottom) {
        touchedEarlier = true;
        break;
      }
      if (!pivotIsHigh && c.low <= b.top) {
        touchedEarlier = true;
        break;
      }
    }
    if (touchedEarlier) continue;

    const score =
      70 +
      getReactionRoleWeight(b) +
      (FINER_TF_BONUS[b.tf] || 0) * 0.5;
    const isActive = activeIds.has(b.id);
    if (!bestFlip || score > bestFlip.score) {
      bestFlip = { box: b, isActive, score };
    }
  }

  return bestFlip ? { box: bestFlip.box, isActive: bestFlip.isActive } : null;
}

/**
 * Tier 3B: Scans backward from `(pivotPrice, pivotTimeMs)` on `srcCandles` (`1m` or `5m`/`chartCandles`)
 * to find an unmitigated 1-2 candle FTR / RBD / DBD Pause Base inside a prior impulse leg.
 */
function findSurgicalFtrBaseBoxForPivot(params: {
  pivotPrice: number;
  pivotTimeMs: number;
  pivotIsHigh: boolean;
  srcCandles: Candle[];
  srcTf: FlagProTimeframe;
  chartAtr14: number;
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
}): FlagBoxItem | null {
  const {
    pivotPrice,
    pivotTimeMs,
    pivotIsHigh,
    srcCandles,
    srcTf,
    chartAtr14,
    settings,
    pointSize,
    pipSize,
  } = params;

  if (srcCandles.length < 10) return null;
  const pIdx = findBarIndexMs(srcCandles, pivotTimeMs);
  if (pIdx < 5) return null;

  const tfCfg = settings.timeframes[srcTf] || settings.timeframes['1m'];
  const tfTag = FLAGPRO_TF_LABELS[srcTf];
  const entryTol = Math.max(pipSize * 0.5, pointSize * 5);
  const maxBaseHeight = Math.max(chartAtr14 * 2.2, pipSize * 8);
  const minLookbackIdx = Math.max(2, pIdx - 1400);

  let maxHighBetween = Number.NEGATIVE_INFINITY;
  let minLowBetween = Number.POSITIVE_INFINITY;

  for (let m = Math.max(0, pIdx - 2); m < pIdx; m++) {
    if (srcCandles[m].high > maxHighBetween) maxHighBetween = srcCandles[m].high;
    if (srcCandles[m].low < minLowBetween) minLowBetween = srcCandles[m].low;
  }

  for (let k = pIdx - 3; k >= minLookbackIdx; k--) {
    const c = srcCandles[k];
    const next1 = srcCandles[k + 1];
    const next2 = srcCandles[k + 2];

    const cRange = c.high - c.low;
    const cBody = Math.abs(c.close - c.open);
    const isDojiPause = cRange > 0 && cBody <= cRange * 0.42;

    if (pivotIsHigh) {
      const isPauseCandle = c.close >= c.open || isDojiPause;
      if (isPauseCandle) {
        let baseTop = c.high;
        let baseBottom = c.low;
        let leftIdx = k;

        if (k > 0) {
          const prev = srcCandles[k - 1];
          const prevDoji =
            prev.high > prev.low &&
            Math.abs(prev.close - prev.open) <= (prev.high - prev.low) * 0.42;
          if (
            (prev.close >= prev.open || prevDoji) &&
            Math.max(baseTop, prev.high) - Math.min(baseBottom, prev.low) <=
              maxBaseHeight
          ) {
            baseTop = Math.max(baseTop, prev.high);
            baseBottom = Math.min(baseBottom, prev.low);
            leftIdx = k - 1;
          }
        }

        const baseH = baseTop - baseBottom;
        const brokeDownCleanly =
          next1.close < baseBottom || next2.close < baseBottom;
        const stayedUnbrokenUntilP =
          maxHighBetween <= baseTop &&
          minLowBetween < baseBottom - Math.max(baseH * 0.8, pipSize * 1.5);
        const caughtPivotInside =
          pivotPrice >= baseBottom - entryTol &&
          pivotPrice <= baseTop + Math.min(baseH * 0.35, chartAtr14 * 0.4);

        if (
          baseH >= pointSize * 3 &&
          baseH <= maxBaseHeight &&
          brokeDownCleanly &&
          stayedUnbrokenUntilP &&
          caughtPivotInside
        ) {
          const confirmTs =
            next1.close < baseBottom ? next1.timestamp : next2.timestamp;
          let brokenAfterP = pivotPrice > baseTop;
          let mitTs = brokenAfterP ? pivotTimeMs : 0;
          if (!brokenAfterP) {
            for (let f = pIdx + 1; f < srcCandles.length; f++) {
              if (srcCandles[f].high > baseTop) {
                brokenAfterP = true;
                mitTs = srcCandles[f].timestamp;
                break;
              }
            }
          }
          const liveEndTs =
            srcCandles[srcCandles.length - 1]?.timestamp ?? pivotTimeMs;
          const drawClr = settings.rsBearColor || tfCfg.color || '#ffeb3b';
          return {
            id: `${srcTf}_ftr_be_${c.timestamp}_${pivotTimeMs}`,
            boxName: `FLAGPRO_FTR_${tfTag}_BE_${c.timestamp}`,
            tf: srcTf,
            tfTag,
            swingIdx: leftIdx,
            t1Ms: srcCandles[leftIdx].timestamp,
            t2Ms: brokenAfterP ? Math.max(pivotTimeMs, mitTs) : liveEndTs,
            formationTimeMs: c.timestamp,
            confirmationTimeMs: confirmTs,
            topPivotTimeMs: c.timestamp,
            bottomPivotTimeMs: srcCandles[leftIdx].timestamp,
            top: baseTop,
            bottom: baseBottom,
            isMitigated: brokenAfterP,
            mitigationTimeMs: mitTs,
            baseColor: tfCfg.color,
            baseWidth: Math.max(1.5, tfCfg.lineWidth),
            baseStyle: tfCfg.lineStyle,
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
            rsTags: ['FTR'],
            conciseRoleTag: 'FTR-BE',
            fullChainRoleTag: 'FTR-BE',
            displayLabel: `${tfTag} [FTR-BE]`,
            drawColor: tfCfg.color || drawClr,
            drawWidth: Math.max(1.6, tfCfg.lineWidth),
            drawStyle: 'dashed',
            isMacro: false,
            hasTradeEntered: false,
            passesRoleFilter: true,
          };
        }
      }
    } else {
      const isPauseCandle = c.close <= c.open || isDojiPause;
      if (isPauseCandle) {
        let baseTop = c.high;
        let baseBottom = c.low;
        let leftIdx = k;

        if (k > 0) {
          const prev = srcCandles[k - 1];
          const prevDoji =
            prev.high > prev.low &&
            Math.abs(prev.close - prev.open) <= (prev.high - prev.low) * 0.42;
          if (
            (prev.close <= prev.open || prevDoji) &&
            Math.max(baseTop, prev.high) - Math.min(baseBottom, prev.low) <=
              maxBaseHeight
          ) {
            baseTop = Math.max(baseTop, prev.high);
            baseBottom = Math.min(baseBottom, prev.low);
            leftIdx = k - 1;
          }
        }

        const baseH = baseTop - baseBottom;
        const brokeUpCleanly =
          next1.close > baseTop || next2.close > baseTop;
        const stayedUnbrokenUntilP =
          minLowBetween >= baseBottom &&
          maxHighBetween > baseTop + Math.max(baseH * 0.8, pipSize * 1.5);
        const caughtPivotInside =
          pivotPrice <= baseTop + entryTol &&
          pivotPrice >= baseBottom - Math.min(baseH * 0.35, chartAtr14 * 0.4);

        if (
          baseH >= pointSize * 3 &&
          baseH <= maxBaseHeight &&
          brokeUpCleanly &&
          stayedUnbrokenUntilP &&
          caughtPivotInside
        ) {
          const confirmTs =
            next1.close > baseTop ? next1.timestamp : next2.timestamp;
          let brokenAfterP = pivotPrice < baseBottom;
          let mitTs = brokenAfterP ? pivotTimeMs : 0;
          if (!brokenAfterP) {
            for (let f = pIdx + 1; f < srcCandles.length; f++) {
              if (srcCandles[f].low < baseBottom) {
                brokenAfterP = true;
                mitTs = srcCandles[f].timestamp;
                break;
              }
            }
          }
          const liveEndTs =
            srcCandles[srcCandles.length - 1]?.timestamp ?? pivotTimeMs;
          const drawClr = settings.rsBullColor || tfCfg.color || '#ffeb3b';
          return {
            id: `${srcTf}_ftr_bu_${c.timestamp}_${pivotTimeMs}`,
            boxName: `FLAGPRO_FTR_${tfTag}_BU_${c.timestamp}`,
            tf: srcTf,
            tfTag,
            swingIdx: leftIdx,
            t1Ms: srcCandles[leftIdx].timestamp,
            t2Ms: brokenAfterP ? Math.max(pivotTimeMs, mitTs) : liveEndTs,
            formationTimeMs: c.timestamp,
            confirmationTimeMs: confirmTs,
            topPivotTimeMs: srcCandles[leftIdx].timestamp,
            bottomPivotTimeMs: c.timestamp,
            top: baseTop,
            bottom: baseBottom,
            isMitigated: brokenAfterP,
            mitigationTimeMs: mitTs,
            baseColor: tfCfg.color,
            baseWidth: Math.max(1.5, tfCfg.lineWidth),
            baseStyle: tfCfg.lineStyle,
            isBullish: true,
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
            rsTags: ['FTR'],
            conciseRoleTag: 'FTR-BU',
            fullChainRoleTag: 'FTR-BU',
            displayLabel: `${tfTag} [FTR-BU]`,
            drawColor: tfCfg.color || drawClr,
            drawWidth: Math.max(1.6, tfCfg.lineWidth),
            drawStyle: 'dashed',
            isMacro: false,
            hasTradeEntered: false,
            passesRoleFilter: true,
          };
        }
      }
    }

    if (c.high > maxHighBetween) maxHighBetween = c.high;
    if (c.low < minLowBetween) minLowBetween = c.low;
  }

  return null;
}

function attachReactionToBox(params: {
  box: FlagBoxItem;
  timestampMs: number;
  price: number;
  pivotLabel: string;
  movePips: number;
  isFlip?: boolean;
}) {
  const { box, timestampMs, price, pivotLabel, movePips, isFlip = false } =
    params;
  box.hasReaction = true;
  box.reactionCount = (box.reactionCount || 0) + 1;
  if (!box.lastReactionTimeMs || timestampMs >= box.lastReactionTimeMs) {
    box.lastReactionTimeMs = timestampMs;
    box.lastReactionPrice = price;
    box.lastReactionPivotLabel = pivotLabel;
    box.lastReactionMovePips = movePips;
    if (isFlip) {
      box.isFlipReaction = true;
    }
  }
}

/**
 * Independent Pivot Source-Node Resolver (`پیوت مستقل ➔ گره منشأ واکنش تا ۱ دقیقه`):
 * Whenever the user ticks `پیوت مستقل` (`useAsIndepPivot`) on any timeframe(s) (`4h`, `1h`, `15m`, `5m`, ...),
 * this traces every corresponding Independent Pivot across all timeframes (`4h -> 1h -> 15m -> 5m -> 1m`)
 * to identify the EXACT Flag / Origin / LS / RS / Swap (or Micro-Flag / Flip / FTR) node that caused it!
 */
export function resolveIndepPivotSourceNodes(params: {
  activeBoxes: FlagBoxItem[];
  backgroundBoxes: FlagBoxItem[];
  allIndepPivots: IndependentPivotItem[];
  chartCandles: Candle[];
  chartTf: string;
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
}): FlagBoxItem[] {
  const {
    activeBoxes,
    backgroundBoxes,
    allIndepPivots,
    chartCandles,
    chartTf,
    mtfCandles,
    settings,
    pointSize,
    pipSize,
  } = params;

  for (const b of activeBoxes) b.reactedByIps = undefined;
  for (const b of backgroundBoxes) b.reactedByIps = undefined;

  if (
    !settings.showIndepPivotSourceNodes ||
    allIndepPivots.length === 0 ||
    chartCandles.length < 5
  ) {
    return [];
  }

  const checkedIpTfs = new Set<FlagProTimeframe>(
    TF_TOP_DOWN_ORDER.filter((tf) => settings.timeframes[tf]?.useAsIndepPivot)
  );
  if (checkedIpTfs.size === 0) return [];

  const targetIps = allIndepPivots
    .filter(
      (ip) =>
        (!settings.onlyBoxLockedIndepPivots || ip.fromBoxEdgeLock) &&
        ip.sourceTfs.some((sTf) => checkedIpTfs.has(sTf))
    )
    .sort((a, b) => b.timestampMs - a.timestampMs)
    .slice(0, Math.max(1, Math.floor(settings.maxIpSourceNodes ?? 15)));

  if (targetIps.length === 0) return [];

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const { chartAtr14 } = computeLiveProximityMetrics(
    chartCandles,
    settings,
    pointSize
  );

  const activeIds = new Set(activeBoxes.map((b) => b.id));
  const combinedStandardPool = [...activeBoxes, ...backgroundBoxes];
  const promotedMap = new Map<string, FlagBoxItem>();
  const microSliceCache = new Map<FlagProTimeframe, FlagBoxItem[]>();

  // Measure post-IP displacement using the finest series covering `ip.timestampMs` onward
  const computePostIpMove = (ip: IndependentPivotItem): number => {
    const { series, idx } = findFinestCandleAtTs(
      ip.timestampMs,
      chartCandles,
      mtfCandles
    );
    if (!series || series.length === 0 || idx < 0) return chartAtr14 * 2;
    let extreme = ip.price;
    const endIdx = Math.min(series.length - 1, idx + 250);
    for (let k = idx + 1; k <= endIdx; k++) {
      if (ip.isHigh) {
        if (series[k].low < extreme) extreme = series[k].low;
      } else {
        if (series[k].high > extreme) extreme = series[k].high;
      }
    }
    return Math.max(chartAtr14 * 1.2, Math.abs(ip.price - extreme));
  };

  for (const ip of targetIps) {
    const checkedTags = ip.sourceTfs
      .filter((t) => checkedIpTfs.has(t))
      .map((t) => FLAGPRO_TF_LABELS[t]);
    const ipTfTags = checkedTags.length > 0 ? checkedTags : ip.tfTags;
    const ipLabelStr = `IP-${ip.isHigh ? 'H' : 'L'}(${ipTfTags.join('/')})`;

    const { candle: pivotCandle, series: refSeries } = findFinestCandleAtTs(
      ip.timestampMs,
      chartCandles,
      mtfCandles
    );
    const reversalMove = computePostIpMove(ip);
    const moveAfterPips = Number((reversalMove / safePip).toFixed(1));

    // Tier 1: Search all existing boxes across `1m -> 5m -> 15m -> 1h -> 4h -> 1D -> 1W`,
    // strictly prioritizing surgical finer-timeframe matches (`1m > 5m > 15m > 1h > ...`).
    let bestDirect: {
      box: FlagBoxItem;
      score: number;
      isSurgical: boolean;
      matchType: IpReactionLink['matchType'];
    } | null = null;

    for (const b of combinedStandardPool) {
      const res = evaluateDirectNodeReaction({
        box: b,
        pivotPrice: ip.price,
        pivotTimeMs: ip.timestampMs,
        pivotIsHigh: ip.isHigh,
        pivotCandle,
        reversalMove,
        chartAtr14,
        pointSize,
        safePip,
        isIpMode: true,
      });
      if (!res.ok) continue;

      if (!bestDirect) {
        bestDirect = {
          box: b,
          score: res.score,
          isSurgical: res.isSurgical,
          matchType: 'direct',
        };
      } else {
        const newSec = FLAGPRO_TF_SECONDS[b.tf];
        const curSec = FLAGPRO_TF_SECONDS[bestDirect.box.tf];
        const betterSurgical = res.isSurgical && !bestDirect.isSurgical;
        const sameSurgical = res.isSurgical === bestDirect.isSurgical;
        const strictlyFinerTf = sameSurgical && newSec < curSec;
        const sameTfBetterScore =
          sameSurgical && newSec === curSec && res.score > bestDirect.score;

        if (betterSurgical || strictlyFinerTf || sameTfBetterScore) {
          bestDirect = {
            box: b,
            score: res.score,
            isSurgical: res.isSurgical,
            matchType: 'direct',
          };
        }
      }
    }

    let winner: {
      box: FlagBoxItem;
      matchType: IpReactionLink['matchType'];
    } | null = bestDirect
      ? { box: bestDirect.box, matchType: bestDirect.matchType }
      : null;

    const hasSurgicalM1Direct =
      bestDirect !== null &&
      bestDirect.box.tf === '1m' &&
      bestDirect.isSurgical;

    // Cascade strictly `1m -> 5m -> 15m -> 1h -> 4h` through Tier 2 (`swingBars=2`),
    // Tier 3A (`Flip`), and Tier 3B (`FTR`) whenever no surgical finer node matched yet.
    if (!hasSurgicalM1Direct) {
      const directTfSec = bestDirect
        ? FLAGPRO_TF_SECONDS[bestDirect.box.tf]
        : Number.POSITIVE_INFINITY;
      const orderedSources = getOrderedMicroSourcesForTimestamp(
        ip.timestampMs,
        chartCandles,
        chartTf,
        mtfCandles
      );
      const allIpTimes = targetIps.map((t) => t.timestampMs);

      let resolvedFiner = false;
      for (const microSrc of orderedSources) {
        const srcSec = FLAGPRO_TF_SECONDS[microSrc.tf];
        const canBeatDirect =
          srcSec < directTfSec ||
          (bestDirect !== null &&
            !bestDirect.isSurgical &&
            srcSec <= directTfSec);
        if (!canBeatDirect) break;

        if (!microSliceCache.has(microSrc.tf)) {
          microSliceCache.set(
            microSrc.tf,
            buildLazyMicroPoolSlice({
              srcCandles: microSrc.candles,
              srcTf: microSrc.tf,
              targetTimestamps: allIpTimes,
              chartCandles,
              chartTf,
              mtfCandles,
              settings,
              pointSize,
              safePip,
              idPrefix: 'ipfine',
            })
          );
        }
        const lazyFinePool = microSliceCache.get(microSrc.tf) ?? [];

        // Tier 2: Surgical `swingBars = 2` Micro-Flag on `microSrc.tf`
        let bestFine: { box: FlagBoxItem; score: number } | null = null;
        for (const fb of lazyFinePool) {
          const res = evaluateDirectNodeReaction({
            box: fb,
            pivotPrice: ip.price,
            pivotTimeMs: ip.timestampMs,
            pivotIsHigh: ip.isHigh,
            pivotCandle,
            reversalMove,
            chartAtr14,
            pointSize,
            safePip,
            isIpMode: true,
          });
          if (
            res.ok &&
            res.isSurgical &&
            (!bestFine || res.score > bestFine.score)
          ) {
            bestFine = { box: fb, score: res.score };
          }
        }

        if (bestFine) {
          winner = {
            box: bestFine.box,
            matchType: microSrc.tf === '1m' ? 'fine_m1' : 'direct',
          };
          resolvedFiner = true;
          break;
        }

        // Tier 3A: 1st-Retest Swap/Flip strictly within `microSrc.tf` before stepping up
        const tfFlipPool = [
          ...combinedStandardPool.filter((b) => b.tf === microSrc.tf),
          ...lazyFinePool,
        ];
        const flipHit = findBestFlipReaction({
          pool: tfFlipPool,
          activeIds,
          pivotPrice: ip.price,
          pivotTimeMs: ip.timestampMs,
          pivotIsHigh: ip.isHigh,
          refSeries: microSrc.candles,
          chartAtr14,
          pointSize,
        });
        if (flipHit) {
          winner = { box: flipHit.box, matchType: 'flip_swap' };
          resolvedFiner = true;
          break;
        }

        // Tier 3B: Surgical 1-2 candle FTR Pause Base on `microSrc.tf`
        const ftrBox = findSurgicalFtrBaseBoxForPivot({
          pivotPrice: ip.price,
          pivotTimeMs: ip.timestampMs,
          pivotIsHigh: ip.isHigh,
          srcCandles: microSrc.candles,
          srcTf: microSrc.tf,
          chartAtr14,
          settings,
          pointSize,
          pipSize: safePip,
        });
        if (ftrBox) {
          winner = { box: ftrBox, matchType: 'ftr_base' };
          resolvedFiner = true;
          break;
        }
      }

      // Fallback Tier 3A: Coarse Swap/Flip only if NO finer TF resolved and Tier-1 lacked a surgical node
      if (!resolvedFiner && (!bestDirect || !bestDirect.isSurgical)) {
        const flipHitCoarse = findBestFlipReaction({
          pool: combinedStandardPool.filter(
            (b) => FLAGPRO_TF_SECONDS[b.tf] <= directTfSec
          ),
          activeIds,
          pivotPrice: ip.price,
          pivotTimeMs: ip.timestampMs,
          pivotIsHigh: ip.isHigh,
          refSeries,
          chartAtr14,
          pointSize,
        });
        if (flipHitCoarse) {
          winner = { box: flipHitCoarse.box, matchType: 'flip_swap' };
        }
      }
    }

    if (winner) {
      const wBox = winner.box;
      if (!wBox.reactedByIps) wBox.reactedByIps = [];
      if (!wBox.reactedByIps.some((l) => l.ipId === ip.id)) {
        wBox.reactedByIps.push({
          ipId: ip.id,
          tfTags: ipTfTags,
          sourceTfs: ip.sourceTfs.filter((t) => checkedIpTfs.has(t)),
          isHigh: ip.isHigh,
          price: ip.price,
          timestampMs: ip.timestampMs,
          matchType: winner.matchType,
          moveAfterPips,
        });
      }

      attachReactionToBox({
        box: wBox,
        timestampMs: ip.timestampMs,
        price: ip.price,
        pivotLabel: ipLabelStr,
        movePips: moveAfterPips,
        isFlip: winner.matchType === 'flip_swap',
      });

      if (!activeIds.has(wBox.id) && !promotedMap.has(wBox.id)) {
        promotedMap.set(wBox.id, wBox);
      }
    }
  }

  return Array.from(promotedMap.values());
}

/**
 * 3-Tier Surgical Reaction Node Resolver for recent `chartZigZag` pivots (`HH / LH / HL / LL`):
 * Keeps recent major bounce nodes (`<= 2` global cap) visible in ultra-clean mode.
 */
export function detectBoxStructuralReactions(params: {
  activeBoxes: FlagBoxItem[];
  backgroundMicroBoxes: FlagBoxItem[];
  chartZigZag: ZigZagPivot[];
  chartCandles: Candle[];
  chartTf: string;
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
}): FlagBoxItem[] {
  const {
    activeBoxes,
    backgroundMicroBoxes,
    chartZigZag,
    chartCandles,
    chartTf,
    mtfCandles,
    settings,
    pointSize,
    pipSize,
  } = params;

  // Note: Preserve `hasReaction` if already set by `resolveIndepPivotSourceNodes`!
  if (
    !settings.enableReactionRadar ||
    chartZigZag.length < 2 ||
    chartCandles.length < 5
  ) {
    return [];
  }

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const { chartAtr14 } = computeLiveProximityMetrics(
    chartCandles,
    settings,
    pointSize
  );

  let fineSrcTf: FlagProTimeframe = '1m';
  let fineSrcCandles: Candle[] = [];
  const chartSec = getTimeframeSeconds(chartTf);
  if (settings.autoRevealM1Reactions && chartSec <= 3600) {
    if (mtfCandles['1m'] && mtfCandles['1m']!.length >= 15) {
      fineSrcTf = '1m';
      fineSrcCandles = mtfCandles['1m']!;
    } else if (chartTf === '1m' || chartTf === '5m' || chartTf === '15m') {
      fineSrcTf = chartTf as FlagProTimeframe;
      fineSrcCandles = chartCandles;
    }
  }

  const promotedBgIds = new Set<string>();
  const promotedBgList: FlagBoxItem[] = [];
  const activeIds = new Set(activeBoxes.map((b) => b.id));

  const maxRecentPivotsToScan = 24;
  let significantEvaluated = 0;

  interface CandidatePivot {
    pivot: ZigZagPivot;
    reversalMove: number;
    pivotCandle: Candle | undefined;
  }

  const unmatchedForDeepSearch: CandidatePivot[] = [];

  for (
    let i = chartZigZag.length - 1;
    i >= 0 && significantEvaluated < maxRecentPivotsToScan;
    i--
  ) {
    const p = chartZigZag[i];

    let reversalMove = 0;
    if (i < chartZigZag.length - 1) {
      const nextP = chartZigZag[i + 1];
      reversalMove = p.isHigh ? p.price - nextP.price : nextP.price - p.price;
    } else {
      const startIdx = Math.max(0, findBarIndexMs(chartCandles, p.timestampMs));
      let minAfter = p.price;
      let maxAfter = p.price;
      for (let k = startIdx; k < chartCandles.length; k++) {
        if (chartCandles[k].timestamp <= p.timestampMs) continue;
        if (chartCandles[k].low < minAfter) minAfter = chartCandles[k].low;
        if (chartCandles[k].high > maxAfter) maxAfter = chartCandles[k].high;
      }
      reversalMove = p.isHigh ? p.price - minAfter : maxAfter - p.price;
    }

    if (reversalMove < chartAtr14 * 0.7) continue;
    significantEvaluated++;

    const pivotBarIdx = findBarIndexMs(chartCandles, p.timestampMs);
    const pivotCandle =
      pivotBarIdx >= 0 ? chartCandles[pivotBarIdx] : undefined;
    const movePips = Number((reversalMove / safePip).toFixed(1));

    let hasFineM1Match = false;
    let hasTightIntradayMatch = false;

    for (const b of activeBoxes) {
      const res = evaluateDirectNodeReaction({
        box: b,
        pivotPrice: p.price,
        pivotTimeMs: p.timestampMs,
        pivotIsHigh: p.isHigh,
        pivotCandle,
        reversalMove,
        chartAtr14,
        pointSize,
        safePip,
      });
      if (res.ok) {
        attachReactionToBox({
          box: b,
          timestampMs: p.timestampMs,
          price: p.price,
          pivotLabel: p.label,
          movePips,
        });
        if (b.tf === '1m') hasFineM1Match = true;
        if (
          FLAGPRO_TF_SECONDS[b.tf] <= 300 &&
          b.top - b.bottom <= chartAtr14 * 1.8
        ) {
          hasTightIntradayMatch = true;
        }
      }
    }

    if (!hasFineM1Match && backgroundMicroBoxes.length > 0) {
      let bestBgMatch: { box: FlagBoxItem; score: number } | null = null;
      for (const bg of backgroundMicroBoxes) {
        const res = evaluateDirectNodeReaction({
          box: bg,
          pivotPrice: p.price,
          pivotTimeMs: p.timestampMs,
          pivotIsHigh: p.isHigh,
          pivotCandle,
          reversalMove,
          chartAtr14,
          pointSize,
          safePip,
        });
        if (res.ok && (!bestBgMatch || res.score > bestBgMatch.score)) {
          bestBgMatch = { box: bg, score: res.score };
        }
      }
      if (bestBgMatch) {
        attachReactionToBox({
          box: bestBgMatch.box,
          timestampMs: p.timestampMs,
          price: p.price,
          pivotLabel: p.label,
          movePips,
        });
        if (!promotedBgIds.has(bestBgMatch.box.id)) {
          promotedBgIds.add(bestBgMatch.box.id);
          promotedBgList.push(bestBgMatch.box);
        }
        if (bestBgMatch.box.tf === '1m') hasFineM1Match = true;
        hasTightIntradayMatch = true;
      }
    }

    if (!hasFineM1Match && !hasTightIntradayMatch && unmatchedForDeepSearch.length < 6) {
      unmatchedForDeepSearch.push({
        pivot: p,
        reversalMove,
        pivotCandle,
      });
    }
  }

  if (unmatchedForDeepSearch.length > 0) {
    const lazyMicroPool =
      settings.autoRevealM1Reactions && fineSrcCandles.length >= 15
        ? buildLazyMicroPoolSlice({
            srcCandles: fineSrcCandles,
            srcTf: fineSrcTf,
            targetTimestamps: unmatchedForDeepSearch.map(
              (u) => u.pivot.timestampMs
            ),
            chartCandles,
            chartTf,
            mtfCandles,
            settings,
            pointSize,
            safePip,
            idPrefix: 'fine',
          })
        : [];

    for (const item of unmatchedForDeepSearch) {
      const { pivot: p, reversalMove, pivotCandle } = item;
      const movePips = Number((reversalMove / safePip).toFixed(1));
      let matchedDeep = false;

      if (lazyMicroPool.length > 0) {
        let bestFineMatch: { box: FlagBoxItem; score: number } | null = null;
        for (const fb of lazyMicroPool) {
          const res = evaluateDirectNodeReaction({
            box: fb,
            pivotPrice: p.price,
            pivotTimeMs: p.timestampMs,
            pivotIsHigh: p.isHigh,
            pivotCandle,
            reversalMove,
            chartAtr14,
            pointSize,
            safePip,
          });
          if (
            res.ok &&
            res.isSurgical &&
            (!bestFineMatch || res.score > bestFineMatch.score)
          ) {
            bestFineMatch = { box: fb, score: res.score };
          }
        }
        if (bestFineMatch) {
          attachReactionToBox({
            box: bestFineMatch.box,
            timestampMs: p.timestampMs,
            price: p.price,
            pivotLabel: p.label,
            movePips,
          });
          if (!promotedBgIds.has(bestFineMatch.box.id)) {
            promotedBgIds.add(bestFineMatch.box.id);
            promotedBgList.push(bestFineMatch.box);
          }
          matchedDeep = true;
        }
      }

      if (!matchedDeep && reversalMove >= chartAtr14 * 0.9) {
        const flipHit = findBestFlipReaction({
          pool: [...activeBoxes, ...backgroundMicroBoxes, ...lazyMicroPool],
          activeIds,
          pivotPrice: p.price,
          pivotTimeMs: p.timestampMs,
          pivotIsHigh: p.isHigh,
          refSeries: chartCandles,
          chartAtr14,
          pointSize,
        });
        if (flipHit) {
          attachReactionToBox({
            box: flipHit.box,
            timestampMs: p.timestampMs,
            price: p.price,
            pivotLabel: p.label,
            movePips,
            isFlip: true,
          });
          if (!flipHit.isActive && !promotedBgIds.has(flipHit.box.id)) {
            promotedBgIds.add(flipHit.box.id);
            promotedBgList.push(flipHit.box);
          }
          matchedDeep = true;
        }
      }

      if (
        !matchedDeep &&
        settings.autoRevealM1Reactions &&
        fineSrcCandles.length >= 15
      ) {
        const ftrBox = findSurgicalFtrBaseBoxForPivot({
          pivotPrice: p.price,
          pivotTimeMs: p.timestampMs,
          pivotIsHigh: p.isHigh,
          srcCandles: fineSrcCandles,
          srcTf: fineSrcTf,
          chartAtr14,
          settings,
          pointSize,
          pipSize: safePip,
        });
        if (ftrBox) {
          attachReactionToBox({
            box: ftrBox,
            timestampMs: p.timestampMs,
            price: p.price,
            pivotLabel: p.label,
            movePips,
          });
          if (!promotedBgIds.has(ftrBox.id)) {
            promotedBgIds.add(ftrBox.id);
            promotedBgList.push(ftrBox);
          }
        }
      }
    }
  }

  return promotedBgList;
}
