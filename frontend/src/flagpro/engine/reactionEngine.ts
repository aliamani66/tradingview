import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  BoxReactionEvent,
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
import { getEffectiveBoxBullish } from './boxExtension';
import { findBarIndexMs } from './pivotTimeMapper';
import { computeLiveProximityMetrics } from './smartProximityEngine';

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

// Direction and lifetime are invariant during this scan. Preserve input order for equal scores.
export function indexReactionBoxes(boxes: FlagBoxItem[], settings: FlagProSettings) {
  type Entry = { box: FlagBoxItem; formed: number; end: number };
  const highs: Entry[] = [];
  const lows: Entry[] = [];
  for (const box of boxes) {
    const side = getEffectiveBoxBullish(box, settings) ? lows : highs;
    const broken = box.mitigationTimeMs && box.mitigationTimeMs > 0 ? box.mitigationTimeMs : box.t2Ms;
    side.push({
      box,
      formed: Math.max(box.confirmationTimeMs, box.topPivotTimeMs, box.bottomPivotTimeMs),
      end: box.isMitigated ? broken : Infinity,
    });
  }
  return (high: boolean, time: number) => {
    const matches: FlagBoxItem[] = [];
    for (const e of high ? highs : lows) {
      if (time <= e.formed || e.end < time) continue;
      matches.push(e.box);
    }
    return matches;
  };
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
  settings?: FlagProSettings;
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
    settings,
  } = params;

  const isBull = getEffectiveBoxBullish(b, settings);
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
  if (b.isMitigated && trueMitTs < pivotTimeMs) {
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

export function resetBoxReactionTelemetry(boxes: FlagBoxItem[]): void {
  for (const b of boxes) {
    b.hasReaction = false;
    b.reactionCount = 0;
    b.reactions = undefined;
    b.lastReactionTimeMs = undefined;
    b.lastReactionPrice = undefined;
    b.lastReactionPivotLabel = undefined;
    b.lastReactionMovePips = undefined;
    b.isFlipReaction = undefined;
    b.reactedByIps = undefined;
  }
}

/**
 * Returns true if price pushed clearly outside the box's entry edge strictly between
 * two timestamps (`t1Ms` and `t2Ms`), proving two separate market visits rather than
 * in-box sideways chopping on the same visit.
 */
export function hasPriceDepartedBoxBetween(params: {
  box: FlagBoxItem;
  isBullish: boolean;
  t1Ms: number;
  t2Ms: number;
  candles: Candle[];
  pointSize: number;
  safePip: number;
}): boolean {
  const { box, isBullish, t1Ms, t2Ms, candles, pointSize, safePip } = params;
  const loTs = Math.min(t1Ms, t2Ms);
  const hiTs = Math.max(t1Ms, t2Ms);
  if (!(hiTs > loTs) || candles.length === 0) return false;

  const boxH = Math.max(pointSize * 2, box.top - box.bottom);
  const clearDist = Math.max(safePip * 1.5, boxH * 0.35);
  const threshold = isBullish ? box.top + clearDist : box.bottom - clearDist;

  const startIdx = Math.max(0, findBarIndexMs(candles, loTs));
  for (let i = startIdx; i < candles.length; i++) {
    const c = candles[i];
    if (c.timestamp <= loTs) continue;
    if (c.timestamp >= hiTs) break;
    if (isBullish ? c.high >= threshold : c.low <= threshold) {
      return true;
    }
  }
  return false;
}

function isNewPivotBetterForVisit(params: {
  newPrice: number;
  newMovePips: number;
  existingPrice: number;
  existingMovePips: number;
  isBullish: boolean;
}): boolean {
  const { newPrice, newMovePips, existingPrice, existingMovePips, isBullish } = params;
  if (isBullish) {
    if (newPrice < existingPrice) return true;
    if (newPrice > existingPrice) return false;
  } else {
    if (newPrice > existingPrice) return true;
    if (newPrice < existingPrice) return false;
  }
  return newMovePips > existingMovePips;
}

function attachReactionToBox(params: {
  box: FlagBoxItem;
  timestampMs: number;
  price: number;
  pivotLabel: string;
  movePips: number;
  isIp?: boolean;
  isFlip?: boolean;
  refCandles?: Candle[];
  isBullish?: boolean;
  pointSize?: number;
  safePip?: number;
}) {
  const {
    box,
    timestampMs,
    price,
    pivotLabel,
    movePips,
    isIp = false,
    isFlip = false,
    refCandles,
    isBullish,
    pointSize = 0.01,
    safePip = 0.1,
  } = params;

  if (!box.reactions) {
    box.reactions = [];
  }

  const resolvedBullish = isBullish ?? box.isBullish;
  const dedupWindowMs = Math.max(60_000, FLAGPRO_TF_SECONDS[box.tf] * 1000);
  let existing: BoxReactionEvent | undefined;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const r of box.reactions) {
    const diff = Math.abs(r.timestampMs - timestampMs);
    const sameVisit =
      diff <= dedupWindowMs ||
      (refCandles !== undefined &&
        refCandles.length > 0 &&
        !hasPriceDepartedBoxBetween({
          box,
          isBullish: resolvedBullish,
          t1Ms: r.timestampMs,
          t2Ms: timestampMs,
          candles: refCandles,
          pointSize,
          safePip,
        }));
    if (sameVisit && diff < bestDiff) {
      bestDiff = diff;
      existing = r;
    }
  }

  if (existing) {
    if (isIp && !existing.isIp) {
      existing.isIp = true;
      existing.pivotLabel = pivotLabel;
      existing.timestampMs = timestampMs;
      existing.price = price;
    } else if (
      (!existing.isIp || isIp) &&
      isNewPivotBetterForVisit({
        newPrice: price,
        newMovePips: movePips,
        existingPrice: existing.price,
        existingMovePips: existing.movePips,
        isBullish: resolvedBullish,
      })
    ) {
      existing.pivotLabel = pivotLabel;
      existing.timestampMs = timestampMs;
      existing.price = price;
    }
    existing.movePips = Math.max(existing.movePips, movePips);
    if (isFlip) {
      existing.isFlip = true;
    }
  } else {
    const event: BoxReactionEvent = {
      timestampMs,
      price,
      pivotLabel,
      movePips,
      isIp,
      ...(isFlip ? { isFlip: true } : {}),
    };
    box.reactions.push(event);
  }

  box.reactions.sort((a, b) => a.timestampMs - b.timestampMs);
  box.hasReaction = box.reactions.length > 0;
  box.reactionCount = box.reactions.length;

  const latest = box.reactions[box.reactions.length - 1];
  box.lastReactionTimeMs = latest.timestampMs;
  box.lastReactionPrice = latest.price;
  box.lastReactionPivotLabel = latest.pivotLabel;
  box.lastReactionMovePips = latest.movePips;
  if (box.reactions.some((r) => r.isFlip)) {
    box.isFlipReaction = true;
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

  resetBoxReactionTelemetry(activeBoxes);
  resetBoxReactionTelemetry(backgroundBoxes);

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
  // Never promote macro timeframes (`4h`, `1D`, `1W`) from `backgroundBoxes` when their `showBoxes` is off;
  // IP source-node discovery only auto-reveals intraday lower-TF source nodes (`1m`, `5m`, `15m`, `1h`).
  const eligibleBackgroundPool = backgroundBoxes.filter(
    (b) => FLAGPRO_TF_SECONDS[b.tf] <= FLAGPRO_TF_SECONDS['1h']
  );
  const combinedStandardPool = [...activeBoxes, ...eligibleBackgroundPool];
  const ipCandidates = indexReactionBoxes(combinedStandardPool, settings);
  const promotedMap = new Map<string, FlagBoxItem>();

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
    const ipLabelStr = `IP-${ip.isHigh ? 'H' : 'L'}(${ipTfTags.join(',')})`;

    const { candle: pivotCandle } = findFinestCandleAtTs(
      ip.timestampMs,
      chartCandles,
      mtfCandles
    );
    const reversalMove = computePostIpMove(ip);
    const moveAfterPips = Number((reversalMove / safePip).toFixed(1));

    // Search ONLY real boxes computed by the main MTF pipeline (`1m -> 5m -> 15m -> 1h -> 4h -> 1D -> 1W`),
    // strictly prioritizing surgical finer-timeframe matches (`1m > 5m > 15m > 1h > ...`).
    let bestDirect: {
      box: FlagBoxItem;
      score: number;
      isSurgical: boolean;
      matchType: IpReactionLink['matchType'];
    } | null = null;

    const checkedSourceTfs = ip.sourceTfs.filter((t) => checkedIpTfs.has(t));
    const maxIpSec = checkedSourceTfs.reduce(
      (mx, t) => Math.max(mx, FLAGPRO_TF_SECONDS[t] ?? 0),
      0
    );

    for (const b of ipCandidates(ip.isHigh, ip.timestampMs)) {
      // A hidden (`showBoxes=false`) intraday box can only be promoted as the source of a strictly higher-TF IP.
      if (!activeIds.has(b.id) && maxIpSec > 0 && FLAGPRO_TF_SECONDS[b.tf] >= maxIpSec) {
        continue;
      }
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
        settings,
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

    const winner = bestDirect
      ? { box: bestDirect.box, matchType: bestDirect.matchType }
      : null;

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
        isIp: true,
        isFlip: winner.matchType === 'flip_swap',
        refCandles: chartCandles,
        isBullish: getEffectiveBoxBullish(wBox, settings),
        pointSize,
        safePip,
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
  extraTrackedBoxes?: FlagBoxItem[];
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
    extraTrackedBoxes = [],
    backgroundMicroBoxes,
    chartZigZag,
    chartCandles,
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

  const trackedBoxes: FlagBoxItem[] = [];
  const trackedIds = new Set<string>();
  for (const b of activeBoxes) {
    if (!trackedIds.has(b.id)) {
      trackedIds.add(b.id);
      trackedBoxes.push(b);
    }
  }
  for (const b of extraTrackedBoxes) {
    if (!trackedIds.has(b.id)) {
      trackedIds.add(b.id);
      trackedBoxes.push(b);
    }
  }

  const promotedBgIds = new Set<string>();
  const promotedBgList: FlagBoxItem[] = [];

  const maxRecentPivotsToScan = 60;
  const trackedAt = indexReactionBoxes(trackedBoxes, settings);
  const backgroundAt = indexReactionBoxes(backgroundMicroBoxes, settings);
  let significantEvaluated = 0;

  for (let i = chartZigZag.length - 1; i >= 0; i--) {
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

    for (const b of trackedAt(p.isHigh, p.timestampMs)) {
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
        settings,
      });
      if (res.ok) {
        attachReactionToBox({
          box: b,
          timestampMs: p.timestampMs,
          price: p.price,
          pivotLabel: p.label,
          movePips,
          refCandles: chartCandles,
          isBullish: getEffectiveBoxBullish(b, settings),
          pointSize,
          safePip,
        });
        if (b.tf === '1m') hasFineM1Match = true;
      }
    }

    if (
      significantEvaluated <= maxRecentPivotsToScan &&
      !hasFineM1Match &&
      backgroundMicroBoxes.length > 0
    ) {
      let bestBgMatch: { box: FlagBoxItem; score: number } | null = null;
      for (const bg of backgroundAt(p.isHigh, p.timestampMs)) {
        if (trackedIds.has(bg.id)) continue;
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
          settings,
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
          refCandles: chartCandles,
          isBullish: getEffectiveBoxBullish(bestBgMatch.box, settings),
          pointSize,
          safePip,
        });
        if (!promotedBgIds.has(bestBgMatch.box.id)) {
          promotedBgIds.add(bestBgMatch.box.id);
          promotedBgList.push(bestBgMatch.box);
        }
      }
    }
  }

  return promotedBgList;
}
