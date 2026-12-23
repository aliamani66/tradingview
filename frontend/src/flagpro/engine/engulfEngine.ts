import { Candle } from '../../types/chart';
import {
  EngulfEventItem,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  MtfCandleMap,
} from '../types';
import { resolveTradeDirection } from './nodeIdentity';

function lowerBoundTs(candles: readonly Candle[], ts: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid].timestamp < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Detects `ENG` and `Pure ENG` events on mitigated M5+ boxes that did NOT become a `Swap`,
 * strictly obeying No Look-Ahead (`<= latestTimeMs`):
 *  - Any pre-existing live same-direction box (`1m` through `1W`) containing the wick tip
 *    makes it a standard `ENG` (not `Pure ENG`).
 *  - Exception: ignore an enclosing higher-TF parent box that already overlapped/contained the engulfed box.
 */
export function detectEngulfEventsAndTagBoxes(params: {
  boxes: FlagBoxItem[];
  mtfCandles: MtfCandleMap;
  chartCandles: Candle[];
  settings: FlagProSettings;
  pipSize: number;
  latestTimeMs: number;
}): EngulfEventItem[] {
  const { boxes, mtfCandles, chartCandles, settings, pipSize, latestTimeMs } = params;
  for (let i = 0; i < boxes.length; i++) {
    boxes[i].engulfedByEvent = undefined;
    boxes[i].createdFromEngulf = undefined;
  }
  if (settings.enableEngulf === false || boxes.length === 0) return [];

  // Boxes whose break produced an opposite-direction Swap (primary OR secondary co-broken parent) are Swaps, never ENG
  const swapParentIds = new Set<string>();
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!b.isSwap) continue;
    if (b.swapParentBoxId) {
      swapParentIds.add(b.swapParentBoxId);
    }
    if (b.swapParentBoxIds) {
      for (let p = 0; p < b.swapParentBoxIds.length; p++) {
        const pid = b.swapParentBoxIds[p];
        if (pid) swapParentIds.add(pid);
      }
    }
  }

  const refCandles = mtfCandles['1m'] ?? chartCandles;
  const events: EngulfEventItem[] = [];

  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    // Owner Rule: ignore 1m boxes for ENG / Pure ENG — only consider timeframes strictly above 1m (M5+)
    if (box.tf === '1m') continue;
    if (!box.isMitigated) continue;
    const mitMs = box.mitigationTimeMs ?? 0;
    if (!(mitMs > 0 && mitMs <= latestTimeMs)) continue;
    if (swapParentIds.has(box.id)) continue;

    const isBull = resolveTradeDirection(box, settings);
    const candles = refCandles.length > 0 ? refCandles : (mtfCandles[box.tf] ?? chartCandles);
    if (candles.length === 0) continue;

    const startIdx = lowerBoundTs(candles, mitMs);
    const midPrice = (box.top + box.bottom) * 0.5;
    const maxScanBars = 120;
    const endIdx = Math.min(candles.length, startIdx + maxScanBars);

    let wickPrice = isBull ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
    let wickTimeMs = 0;
    let returnTimeMs = 0;

    for (let k = startIdx; k < endIdx; k++) {
      const c = candles[k];
      if (c.timestamp > latestTimeMs) break;

      if (isBull) {
        if (c.low < box.bottom && c.low < wickPrice) {
          wickPrice = c.low;
          wickTimeMs = c.timestamp;
        }
        if (wickTimeMs > 0 && c.high >= midPrice) {
          returnTimeMs = c.timestamp;
          break;
        }
      } else {
        if (c.high > box.top && c.high > wickPrice) {
          wickPrice = c.high;
          wickTimeMs = c.timestamp;
        }
        if (wickTimeMs > 0 && c.low <= midPrice) {
          returnTimeMs = c.timestamp;
          break;
        }
      }
    }

    if (!(wickTimeMs > 0 && returnTimeMs > 0)) continue;

    // Determine Pure ENG vs landed-in-box ENG (any pre-existing live same-direction box from M1 to W1 counts)
    const boxSec = FLAGPRO_TF_SECONDS[box.tf];
    let landedInBoxId: string | undefined;

    for (let j = 0; j < boxes.length; j++) {
      const cand = boxes[j];
      if (cand.id === box.id) continue;
      if (resolveTradeDirection(cand, settings) !== isBull) continue;
      if (cand.t1Ms >= wickTimeMs) continue;
      if (cand.confirmationTimeMs > 0 && cand.confirmationTimeMs > wickTimeMs) continue;
      if (cand.isMitigated && (cand.mitigationTimeMs ?? 0) < wickTimeMs) continue;
      if (!(wickPrice >= cand.bottom && wickPrice <= cand.top)) continue;

      // Exception: ignore an enclosing higher-TF parent box that already overlapped/contained `box`
      if (
        FLAGPRO_TF_SECONDS[cand.tf] > boxSec &&
        cand.bottom <= box.top &&
        cand.top >= box.bottom
      ) {
        continue;
      }

      landedInBoxId = cand.id;
      break;
    }

    const ev: EngulfEventItem = {
      id: `eng_${box.id}_${wickTimeMs}`,
      engulfedBoxId: box.id,
      engulfedTf: box.tf,
      engulfedTfTag: box.tfTag,
      isBullish: isBull,
      wickTimeMs,
      wickPrice,
      returnTimeMs,
      isPureEngulf: !landedInBoxId,
      landedInBoxId,
    };

    box.engulfedByEvent = ev;

    // Link a newly formed same-direction box created from this returning wick tip
    for (let j = 0; j < boxes.length; j++) {
      const nb = boxes[j];
      if (nb.id === box.id || nb.createdFromEngulf) continue;
      if (!(nb.confirmationTimeMs > 0 && nb.confirmationTimeMs <= latestTimeMs)) continue;
      if (resolveTradeDirection(nb, settings) !== isBull) continue;

      const originTime = isBull ? nb.bottomPivotTimeMs : nb.topPivotTimeMs;
      const originPrice = isBull ? nb.bottom : nb.top;
      const timeTol = Math.max(FLAGPRO_TF_SECONDS[nb.tf] * 1000 * 2, 120_000);
      const priceTol = Math.max(pipSize * 3, (nb.top - nb.bottom) * 0.25);

      if (
        Math.abs(originTime - wickTimeMs) <= timeTol &&
        Math.abs(originPrice - wickPrice) <= priceTol
      ) {
        nb.createdFromEngulf = ev;
        ev.createdBoxId = nb.id;
        break;
      }
    }

    events.push(ev);
  }

  return events;
}

/** Formats the canvas marker label for an Engulf / Pure Engulf wick sweep. */
export function formatEngulfCanvasLabel(ev: EngulfEventItem): string {
  return ev.isPureEngulf ? `Pure ENG(${ev.engulfedTfTag})` : `ENG(${ev.engulfedTfTag})`;
}
