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
import { resolveAnchorTimeframes } from './flagNamingEngine';
import { findBarIndexMs } from './pivotTimeMapper';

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
export function computeEdgeBreakEvents(params: {
  boxes: FlagBoxItem[];
  chartCandles: Candle[];
  chartTf: string;
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
}): EdgeBreakEvent[] {
  const { boxes, chartCandles, chartTf, mtfCandles, settings } = params;
  const parentTfs = resolveParentTimeframes(settings);
  if (parentTfs.size === 0) return [];

  const series = collectSeries(chartCandles, chartTf, mtfCandles);
  if (series.length === 0) return [];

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
    let breakIdx = -1;
    const startIdx = findBarIndexMs(searchCandles, afterMs) + 1;
    for (let k = startIdx; k < searchCandles.length; k++) {
      const c = searchCandles[k];
      if (isTop ? c.high > box.top : c.low < box.bottom) {
        breakIdx = k;
        break;
      }
    }
    if (breakIdx < 0) continue;

    const breakTimeMs = searchCandles[breakIdx].timestamp;
    const pivotTimeMs = isTop ? box.topPivotTimeMs : box.bottomPivotTimeMs;

    // 2. Leg start: furthest price against the break in [edge pivot, break candle)
    const legCandles = pickSeries(series, parentSec, pivotTimeMs) ?? searchCandles;
    const legFrom = Math.max(0, findBarIndexMs(legCandles, pivotTimeMs));
    const legTo = Math.max(legFrom, findBarIndexMs(legCandles, breakTimeMs - 1));
    let legStartTimeMs = legCandles[legFrom].timestamp;
    let legStartPrice = isTop ? legCandles[legFrom].low : legCandles[legFrom].high;
    for (let k = legFrom + 1; k <= legTo; k++) {
      const c = legCandles[k];
      // `<=` / `>=`: on equal extremes the later one starts the leg
      if (isTop ? c.low <= legStartPrice : c.high >= legStartPrice) {
        legStartPrice = isTop ? c.low : c.high;
        legStartTimeMs = c.timestamp;
      }
    }

    events.push({
      parentBoxId: box.id,
      parentTf: box.tf,
      parentTfTag: FLAGPRO_TF_LABELS[box.tf],
      edge,
      edgePrice: isTop ? box.top : box.bottom,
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

    for (const ev of events) {
      if (!anchorTfs.includes(ev.parentTf)) continue;
      if (FLAGPRO_TF_SECONDS[ev.parentTf] <= FLAGPRO_TF_SECONDS[tf]) continue;
      const wantBull = ev.breakDir === 'up';

      let best: FlagBoxItem | null = null;
      for (const b of tfBoxes) {
        if (b.isBullish !== wantBull) continue;
        if (b.isOInner && settings.enableOInner && b.isOInnerBull !== wantBull) continue;
        if (Math.min(b.topPivotTimeMs, b.bottomPivotTimeMs) <= ev.legStartTimeMs) continue;
        if (b.confirmationTimeMs > ev.breakTimeMs) continue;
        if (!best || b.formationTimeMs > best.formationTimeMs) best = b;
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
