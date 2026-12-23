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

export interface EdgeBreakSlotCache {
  entries: Array<EdgeBreakCacheEntry | undefined>;
  keys: number[];
}

export function computeEdgeBreakEvents(params: {
  boxes: FlagBoxItem[];
  chartCandles: Candle[];
  chartTf: string;
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
  rangeCache?: CandleRangeIndexCache;
  edgeBreakCache?: Map<number, EdgeBreakCacheEntry>;
  edgeSlotCache?: EdgeBreakSlotCache;
}): EdgeBreakEvent[] {
  const { boxes, chartCandles, chartTf, mtfCandles, settings, rangeCache, edgeBreakCache, edgeSlotCache } = params;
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
  for (let bIdx = 0; bIdx < boxes.length; bIdx++) {
    const box = boxes[bIdx];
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
      let hit = edgeSlotCache && edgeSlotCache.keys[bIdx] === edgeCacheKey
        ? edgeSlotCache.entries[bIdx]
        : undefined;
      if (
        !hit ||
        hit.formationTimeMs !== box.formationTimeMs ||
        hit.confirmationTimeMs !== box.confirmationTimeMs ||
        hit.isTop !== isTop ||
        hit.edgePrice !== edgePrice ||
        hit.pivotTimeMs !== pivotTimeMs ||
        hit.pickedSec !== picked.sec ||
        hit.legSec !== legPicked.sec ||
        hit.afterMs !== afterMs
      ) {
        hit = edgeBreakCache.get(edgeCacheKey);
        if (edgeSlotCache && hit) {
          edgeSlotCache.keys[bIdx] = edgeCacheKey;
          edgeSlotCache.entries[bIdx] = hit;
        }
      }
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
      const entry: EdgeBreakCacheEntry = {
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
      };
      edgeBreakCache.set(edgeCacheKey, entry);
      if (edgeSlotCache) {
        edgeSlotCache.keys[bIdx] = edgeCacheKey;
        edgeSlotCache.entries[bIdx] = entry;
      }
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

const DP_TF_IDX: Record<FlagProTimeframe, number> = {
  '1W': 0, '1D': 1, '4h': 2, '1h': 3, '15m': 4, '5m': 5, '1m': 6,
};
const DP_BLK_SHIFT = 4;
const DP_BLK_SIZE = 1 << DP_BLK_SHIFT;

interface DpFastPool {
  len: number;
  boxes: FlagBoxItem[];
  minPivot: Float64Array;
  confirm: Float64Array;
  form: Float64Array;
  origIdx: Int32Array;
  order: Int32Array;
  blkMaxMinPivot: Float64Array;
  blkMinConfirm: Float64Array;
}

export interface DpWorkspace {
  boxesByTf: FlagBoxItem[][];
  bull: DpFastPool;
  bear: DpFastPool;
}

function mkDpFastPool(): DpFastPool {
  return {
    len: 0, boxes: [],
    minPivot: new Float64Array(0), confirm: new Float64Array(0),
    form: new Float64Array(0), origIdx: new Int32Array(0), order: new Int32Array(0),
    blkMaxMinPivot: new Float64Array(0), blkMinConfirm: new Float64Array(0),
  };
}

export function createDpWorkspace(): DpWorkspace {
  return {
    boxesByTf: [[], [], [], [], [], [], []],
    bull: mkDpFastPool(),
    bear: mkDpFastPool(),
  };
}

function ensureDpPool(pool: DpFastPool, cap: number): void {
  if (pool.minPivot.length >= cap) return;
  const n = Math.max(cap, pool.minPivot.length * 2, 16);
  pool.minPivot = new Float64Array(n);
  pool.confirm = new Float64Array(n);
  pool.form = new Float64Array(n);
  pool.origIdx = new Int32Array(n);
  pool.order = new Int32Array(n);
  const nb = (n + DP_BLK_SIZE - 1) >>> DP_BLK_SHIFT;
  if (pool.blkMaxMinPivot.length < nb) {
    pool.blkMaxMinPivot = new Float64Array(nb);
    pool.blkMinConfirm = new Float64Array(nb);
  }
}

function sortDpDesc(
  order: Int32Array, form: Float64Array, origIdx: Int32Array, lo: number, hi: number
): void {
  if (lo >= hi) return;
  if (hi - lo < 16) {
    for (let i = lo + 1; i <= hi; i++) {
      const x = order[i];
      const xf = form[x];
      const xo = origIdx[x];
      let j = i - 1;
      while (j >= lo && (form[order[j]] < xf || (form[order[j]] === xf && origIdx[order[j]] > xo))) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = x;
    }
    return;
  }
  const piv = order[(lo + hi) >>> 1];
  const pf = form[piv];
  const po = origIdx[piv];
  let i = lo;
  let j = hi;
  while (i <= j) {
    while (form[order[i]] > pf || (form[order[i]] === pf && origIdx[order[i]] < po)) i++;
    while (form[order[j]] < pf || (form[order[j]] === pf && origIdx[order[j]] > po)) j--;
    if (i <= j) {
      const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
      i++; j--;
    }
  }
  if (lo < j) sortDpDesc(order, form, origIdx, lo, j);
  if (i < hi) sortDpDesc(order, form, origIdx, i, hi);
}

function finalizeDpPool(pool: DpFastPool, len: number): void {
  pool.len = len;
  if (len === 0) return;
  sortDpDesc(pool.order, pool.form, pool.origIdx, 0, len - 1);
  const nb = (len + DP_BLK_SIZE - 1) >>> DP_BLK_SHIFT;
  const { order, minPivot, confirm, blkMaxMinPivot, blkMinConfirm } = pool;
  for (let b = 0; b < nb; b++) {
    const s = b << DP_BLK_SHIFT;
    const e = Math.min(len, s + DP_BLK_SIZE);
    let maxMinP = -Infinity;
    let minConf = Infinity;
    for (let k = s; k < e; k++) {
      const idx = order[k];
      if (minPivot[idx] > maxMinP) maxMinP = minPivot[idx];
      if (confirm[idx] < minConf) minConf = confirm[idx];
    }
    blkMaxMinPivot[b] = maxMinP;
    blkMinConfirm[b] = minConf;
  }
}

export function assignDpLinks(params: {
  events: EdgeBreakEvent[];
  boxes: FlagBoxItem[];
  settings: FlagProSettings;
  dpWorkspace?: DpWorkspace;
}): void {
  const { events, boxes, settings, dpWorkspace } = params;
  if (!settings.enableDP) return;

  if (dpWorkspace) {
    const byTf = dpWorkspace.boxesByTf;
    for (let t = 0; t < 7; t++) byTf[t].length = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      b.dpLinks = undefined;
      byTf[DP_TF_IDX[b.tf]].push(b);
    }
    if (events.length === 0) return;

    let eventTfMask = 0;
    for (let i = 0; i < events.length; i++) {
      eventTfMask |= 1 << DP_TF_IDX[events[i].parentTf];
    }

    const { bull, bear } = dpWorkspace;
    for (let ti = 0; ti < 7; ti++) {
      const tfBoxes = byTf[ti];
      if (tfBoxes.length === 0) continue;
      const tf = TF_TOP_DOWN_ORDER[ti];
      const anchorTfs = resolveAnchorTimeframes(tf, settings);
      if (anchorTfs.length === 0) continue;
      const tfSec = FLAGPRO_TF_SECONDS[tf];
      let anchorMask = 0;
      for (let a = 0; a < anchorTfs.length; a++) {
        const aTf = anchorTfs[a];
        if (FLAGPRO_TF_SECONDS[aTf] > tfSec) anchorMask |= 1 << DP_TF_IDX[aTf];
      }
      if ((anchorMask & eventTfMask) === 0) continue;

      const cap = tfBoxes.length;
      ensureDpPool(bull, cap);
      ensureDpPool(bear, cap);
      let bw = 0;
      let ew = 0;
      for (let i = 0; i < cap; i++) {
        const b = tfBoxes[i];
        if (b.isOInner && settings.enableOInner && b.isOInnerBull !== b.isBullish) continue;
        const p = b.isBullish ? bull : bear;
        const w = b.isBullish ? bw++ : ew++;
        p.boxes[w] = b;
        p.minPivot[w] = b.topPivotTimeMs < b.bottomPivotTimeMs ? b.topPivotTimeMs : b.bottomPivotTimeMs;
        p.confirm[w] = b.confirmationTimeMs;
        p.form[w] = b.formationTimeMs;
        p.origIdx[w] = i;
        p.order[w] = w;
      }
      finalizeDpPool(bull, bw);
      finalizeDpPool(bear, ew);

      for (let ei = 0; ei < events.length; ei++) {
        const ev = events[ei];
        if ((anchorMask & (1 << DP_TF_IDX[ev.parentTf])) === 0) continue;
        const pool = ev.breakDir === 'up' ? bull : bear;
        const len = pool.len;
        if (len === 0) continue;
        const nb = (len + DP_BLK_SIZE - 1) >>> DP_BLK_SHIFT;
        const { order, boxes: pBoxes, minPivot, confirm, blkMaxMinPivot, blkMinConfirm } = pool;
        const legStart = ev.legStartTimeMs;
        const brkTs = ev.breakTimeMs;
        let best: FlagBoxItem | null = null;
        for (let b = 0; b < nb && !best; b++) {
          if (blkMaxMinPivot[b] <= legStart || blkMinConfirm[b] > brkTs) continue;
          const s = b << DP_BLK_SHIFT;
          const e = Math.min(len, s + DP_BLK_SIZE);
          for (let k = s; k < e; k++) {
            const idx = order[k];
            if (minPivot[idx] > legStart && confirm[idx] <= brkTs) {
              best = pBoxes[idx];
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
        if (links.length > 1) {
          links.sort((a, b) => FLAGPRO_TF_SECONDS[b.parentTf] - FLAGPRO_TF_SECONDS[a.parentTf]);
        }
        best.dpLinks = links;
      }
    }
    return;
  }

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
