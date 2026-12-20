import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  EdgeBreakLink,
  FLAGPRO_TF_LABELS,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  MtfCandleMap,
  TF_TOP_DOWN_ORDER,
} from '../types';
import { packTfMinutePairKey } from './boxDetector';
import { resolveAnchorTimeframes } from './flagNamingEngine';
import { findBarIndexMs } from './pivotTimeMapper';
import {
  CandleRangeIndex,
  CandleRangeIndexCache,
  getOrBuildRangeIndex,
} from './candleRangeIndex';

/**
 * First break of one edge of a confirmed independent-pivot node (spec 6.3), shared by DP and mouth.
 * `legStart*` is the furthest price against the break between that edge's pivot and the break.
 */
export interface EdgeBreakEvent extends EdgeBreakLink {
  legStartTimeMs: number;
  legStartPrice: number;
}

const SEARCH_TFS: FlagProTimeframe[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W'];

interface CandleSeries {
  sec: number;
  candles: Candle[];
}

/** Every available series (MTF map + chart candles), finest first. */
function collectSeries(chartCandles: Candle[], chartTf: string, mtfCandles: MtfCandleMap): CandleSeries[] {
  const out: CandleSeries[] = [];
  for (const tf of SEARCH_TFS) {
    const c = mtfCandles[tf];
    if (c && c.length > 0) out.push({ sec: FLAGPRO_TF_SECONDS[tf], candles: c });
  }
  if (chartCandles.length > 0) out.push({ sec: getTimeframeSeconds(chartTf), candles: chartCandles });
  // Finest first; at equal resolution the longer series wins
  return out.sort((a, b) => a.sec - b.sec || b.candles.length - a.candles.length);
}

/** Finest series not coarser than `maxSec` whose first candle is at or before `fromMs`. */
function pickSeriesEntry(series: CandleSeries[], maxSec: number, fromMs: number): CandleSeries | null {
  for (const s of series) {
    if (s.sec > maxSec) break;
    if (s.candles[0].timestamp <= fromMs) return s;
  }
  return null;
}

function pickSeries(series: CandleSeries[], maxSec: number, fromMs: number): Candle[] | null {
  return pickSeriesEntry(series, maxSec, fromMs)?.candles ?? null;
}

/** Timeframes whose confirmed nodes are event parents: `useAsIndepPivot`, or named as an `originIpSource`. */
function resolveParentTimeframes(settings: FlagProSettings): Set<FlagProTimeframe> {
  const parents = new Set<FlagProTimeframe>();
  for (const tf of TF_TOP_DOWN_ORDER) {
    const cfg = settings.timeframes[tf];
    if (!cfg) continue;
    if (cfg.useAsIndepPivot) parents.add(tf);
    if (cfg.originIpSource !== 'auto_htf' && cfg.originIpSource !== 'self') {
      parents.add(cfg.originIpSource);
    }
  }
  return parents;
}

/**
 * Builds the edge-break events: for each confirmed parent box, the first candle after its formation
 * candle that breaks its confirmation/mouth edge:
 * - Bullish parent (`box.isBullish === true`): upper edge (`top`, `up`)
 * - Bearish parent (`box.isBullish === false`): lower edge (`bottom`, `down`)
 * One forward scan finds the mouth break; the leg start is one bounded scan per event.
 */
export interface EdgeBreakCacheEntry {
  formationTimeMs: number;
  confirmationTimeMs: number;
  isTop: boolean;
  edgePrice: number;
  pivotTimeMs: number;
  pickedSec: number;
  legSec: number;
  afterMs: number;
  breakTimeMs: number;
  legStartTimeMs: number;
  legStartPrice: number;
}

export function computeEdgeBreakEvents(params: {
  boxes: FlagBoxItem[];
  chartCandles: Candle[];
  chartTf: string;
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
  rangeCache?: CandleRangeIndexCache;
  edgeBreakCache?: Map<number, EdgeBreakCacheEntry>;
}): EdgeBreakEvent[] {
  const { boxes, chartCandles, chartTf, mtfCandles, settings, rangeCache, edgeBreakCache } = params;
  const parentTfs = resolveParentTimeframes(settings);
  if (parentTfs.size === 0) return [];

  const series = collectSeries(chartCandles, chartTf, mtfCandles);
  if (series.length === 0) return [];

  const localCache: CandleRangeIndexCache =
    rangeCache ?? new Map<Candle[], CandleRangeIndex>();

  const chartSec = getTimeframeSeconds(chartTf);
  const chartStartMs =
    chartCandles.length > 0 ? chartCandles[0].timestamp : Number.POSITIVE_INFINITY;

  const events: EdgeBreakEvent[] = [];
  for (const box of boxes) {
    if (!parentTfs.has(box.tf)) continue;
    const parentSec = FLAGPRO_TF_SECONDS[box.tf];

    const picked = pickSeriesEntry(series, parentSec, box.formationTimeMs);
    if (!picked) continue;
    const searchCandles = picked.candles;

    // 1. First break of the parent node's mouth edge strictly after the formation/confirmation candle:
    //    bullish node -> upper edge (`top`), bearish node -> lower edge (`bottom`).
    const isTop = box.isBullish;
    const edge: 'top' | 'bottom' = isTop ? 'top' : 'bottom';
    const sourceSec =
      box.formationTimeMs < chartStartMs || chartSec > parentSec ? parentSec : chartSec;
    const formCloseOffsetMs =
      box.confirmationTimeMs > 0 && picked.sec < sourceSec ? sourceSec * 1000 : 0;
    const afterMs = box.formationTimeMs + formCloseOffsetMs;
    const edgePrice = isTop ? box.top : box.bottom;
    const pivotTimeMs = isTop ? box.topPivotTimeMs : box.bottomPivotTimeMs;
    const legPicked = pickSeriesEntry(series, parentSec, pivotTimeMs) ?? picked;

    const edgeCacheKey = edgeBreakCache
      ? (box._numKey ?? (box._numKey = packTfMinutePairKey(box.tf, box.topPivotTimeMs, box.bottomPivotTimeMs)))
      : 0;
    if (edgeBreakCache) {
      const hit = edgeBreakCache.get(edgeCacheKey);
      if (
        hit &&
        hit.formationTimeMs === box.formationTimeMs &&
        hit.confirmationTimeMs === box.confirmationTimeMs &&
        hit.isTop === isTop &&
        hit.edgePrice === edgePrice &&
        hit.pivotTimeMs === pivotTimeMs &&
        hit.pickedSec === picked.sec &&
        hit.legSec === legPicked.sec &&
        hit.afterMs === afterMs &&
        legPicked.candles[0].timestamp <= pivotTimeMs
      ) {
        events.push({
          parentBoxId: box.id,
          parentTf: box.tf,
          parentTfTag: FLAGPRO_TF_LABELS[box.tf],
          edge,
          edgePrice,
          breakDir: isTop ? 'up' : 'down',
          breakTimeMs: hit.breakTimeMs,
          legStartTimeMs: hit.legStartTimeMs,
          legStartPrice: hit.legStartPrice,
        });
        continue;
      }
    }

    const startIdx = findBarIndexMs(searchCandles, afterMs) + 1;
    const rIdx = getOrBuildRangeIndex(searchCandles, localCache);
    const breakIdx = isTop
      ? rIdx.findFirstAboveHigh(startIdx, searchCandles.length, box.top)
      : rIdx.findFirstBelowLow(startIdx, searchCandles.length, box.bottom);
    if (breakIdx < 0) continue;

    const breakTimeMs = searchCandles[breakIdx].timestamp;

    // 2. Leg start: furthest price against the break in [edge pivot, break candle)
    const legCandles = legPicked.candles;
    const legFrom = Math.max(0, findBarIndexMs(legCandles, pivotTimeMs));
    const legTo = Math.max(legFrom, findBarIndexMs(legCandles, breakTimeMs - 1));
    const legRangeIdx =
      legCandles === searchCandles ? rIdx : getOrBuildRangeIndex(legCandles, localCache);
    const legStartIdx = isTop
      ? legRangeIdx.findMinLowLastIdx(legFrom, legTo)
      : legRangeIdx.findMaxHighLastIdx(legFrom, legTo);
    const legStartTimeMs = legCandles[legStartIdx].timestamp;
    const legStartPrice = isTop ? legCandles[legStartIdx].low : legCandles[legStartIdx].high;

    const isBreakClosed =
      picked.sec === 60 ? breakIdx < searchCandles.length : breakIdx < searchCandles.length - 1;
    const isLegClosed =
      legPicked.sec === 60 ? legTo < legCandles.length : legTo < legCandles.length - 1;
    if (
      edgeBreakCache &&
      isBreakClosed &&
      isLegClosed &&
      legCandles[0].timestamp <= pivotTimeMs
    ) {
      edgeBreakCache.set(edgeCacheKey, {
        formationTimeMs: box.formationTimeMs,
        confirmationTimeMs: box.confirmationTimeMs,
        isTop,
        edgePrice,
        pivotTimeMs,
        pickedSec: picked.sec,
        legSec: legPicked.sec,
        afterMs,
        breakTimeMs,
        legStartTimeMs,
        legStartPrice,
      });
    }

    events.push({
      parentBoxId: box.id,
      parentTf: box.tf,
      parentTfTag: FLAGPRO_TF_LABELS[box.tf],
      edge,
      edgePrice,
      breakDir: isTop ? 'up' : 'down',
      breakTimeMs,
      legStartTimeMs,
      legStartPrice,
    });
  }
  return events;
}

/**
 * DP (spec 6.3): for each event and each lower timeframe anchored to the parent timeframe, the
 * same-direction node with both pivots after the leg start, confirmed at or before the break,
 * and the latest formation.
 */
interface DpCandidate {
  box: FlagBoxItem;
  minPivotMs: number;
  confirmMs: number;
  formMs: number;
  origIdx: number;
}

export function assignDpLinks(params: {
  events: EdgeBreakEvent[];
  boxes: FlagBoxItem[];
  settings: FlagProSettings;
}): void {
  const { events, boxes, settings } = params;
  if (!settings.enableDP) return;

  const boxesByTf = new Map<FlagProTimeframe, FlagBoxItem[]>();
  for (const b of boxes) {
    b.dpLinks = undefined;
    const list = boxesByTf.get(b.tf);
    if (list) list.push(b);
    else boxesByTf.set(b.tf, [b]);
  }
  if (events.length === 0) return;

  for (const tf of TF_TOP_DOWN_ORDER) {
    const tfBoxes = boxesByTf.get(tf);
    if (!tfBoxes) continue;
    const anchorTfs = resolveAnchorTimeframes(tf, settings);
    if (anchorTfs.length === 0) continue;
    const anchorSet = new Set(anchorTfs);
    const tfSec = FLAGPRO_TF_SECONDS[tf];

    const bullCands: DpCandidate[] = [];
    const bearCands: DpCandidate[] = [];
    for (let i = 0; i < tfBoxes.length; i++) {
      const b = tfBoxes[i];
      if (b.isOInner && settings.enableOInner && b.isOInnerBull !== b.isBullish) {
        continue;
      }
      const cand: DpCandidate = {
        box: b,
        minPivotMs: Math.min(b.topPivotTimeMs, b.bottomPivotTimeMs),
        confirmMs: b.confirmationTimeMs,
        formMs: b.formationTimeMs,
        origIdx: i,
      };
      if (b.isBullish) bullCands.push(cand);
      else bearCands.push(cand);
    }
    const cmpDesc = (a: DpCandidate, b: DpCandidate) =>
      b.formMs - a.formMs || a.origIdx - b.origIdx;
    bullCands.sort(cmpDesc);
    bearCands.sort(cmpDesc);

    const DP_BLK_SHIFT = 4;
    const DP_BLK_SIZE = 1 << DP_BLK_SHIFT;
    const buildDpBlocks = (cands: DpCandidate[]) => {
      const nb = (cands.length + DP_BLK_SIZE - 1) >>> DP_BLK_SHIFT;
      const blkMaxMinPivot = new Float64Array(nb);
      const blkMinConfirm = new Float64Array(nb);
      for (let b = 0; b < nb; b++) {
        const s = b << DP_BLK_SHIFT;
        const e = Math.min(cands.length, s + DP_BLK_SIZE);
        let maxMinP = Number.NEGATIVE_INFINITY;
        let minConf = Number.POSITIVE_INFINITY;
        for (let k = s; k < e; k++) {
          const c = cands[k];
          if (c.minPivotMs > maxMinP) maxMinP = c.minPivotMs;
          if (c.confirmMs < minConf) minConf = c.confirmMs;
        }
        blkMaxMinPivot[b] = maxMinP;
        blkMinConfirm[b] = minConf;
      }
      return { cands, nb, blkMaxMinPivot, blkMinConfirm };
    };

    const bullIdx = buildDpBlocks(bullCands);
    const bearIdx = buildDpBlocks(bearCands);

    for (const ev of events) {
      if (!anchorSet.has(ev.parentTf)) continue;
      if (FLAGPRO_TF_SECONDS[ev.parentTf] <= tfSec) continue;
      const wantBull = ev.breakDir === 'up';
      const pool = wantBull ? bullIdx : bearIdx;
      const { cands, nb, blkMaxMinPivot, blkMinConfirm } = pool;

      let best: FlagBoxItem | null = null;
      const legStart = ev.legStartTimeMs;
      const brkTs = ev.breakTimeMs;
      for (let b = 0; b < nb && !best; b++) {
        if (blkMaxMinPivot[b] <= legStart || blkMinConfirm[b] > brkTs) continue;
        const s = b << DP_BLK_SHIFT;
        const e = Math.min(cands.length, s + DP_BLK_SIZE);
        for (let k = s; k < e; k++) {
          const c = cands[k];
          if (c.minPivotMs > legStart && c.confirmMs <= brkTs) {
            best = c.box;
            break;
          }
        }
      }
      if (!best) continue;

      const link: EdgeBreakLink = {
        parentBoxId: ev.parentBoxId,
        parentTf: ev.parentTf,
        parentTfTag: ev.parentTfTag,
        edge: ev.edge,
        edgePrice: ev.edgePrice,
        breakDir: ev.breakDir,
        breakTimeMs: ev.breakTimeMs,
      };
      const links = best.dpLinks ?? [];
      links.push(link);
      // Highest parent timeframe first (the name and the traded direction read `dpLinks[0]`)
      links.sort((a, b) => FLAGPRO_TF_SECONDS[b.parentTf] - FLAGPRO_TF_SECONDS[a.parentTf]);
      best.dpLinks = links;
    }
  }
}
