import { Candle } from '../../types/chart';
import {
  FLAGPRO_TF_LABELS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  MtfCandleMap,
  RtpLinkItem,
  ZigZagPivot,
} from '../types';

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
 * Scans reference candles strictly between `(anchorTs, returnTs)` to verify the anchor pivot
 * was never broken and to find the intermediate leg extreme (`peakPrice`).
 */
function scanLegBetween(
  candles: readonly Candle[],
  anchorTs: number,
  anchorPrice: number,
  returnTs: number,
  isBullish: boolean
): { intact: boolean; peakPrice: number } {
  if (candles.length === 0 || returnTs <= anchorTs) {
    return { intact: false, peakPrice: anchorPrice };
  }
  const start = lowerBoundTs(candles, anchorTs + 1);
  let foundAny = false;
  let peakPrice = isBullish ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;

  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    if (c.timestamp >= returnTs) break;
    foundAny = true;
    if (isBullish) {
      if (c.low <= anchorPrice) return { intact: false, peakPrice };
      if (c.high > peakPrice) peakPrice = c.high;
    } else {
      if (c.high >= anchorPrice) return { intact: false, peakPrice };
      if (c.low < peakPrice) peakPrice = c.low;
    }
  }

  if (!foundAny) return { intact: false, peakPrice: anchorPrice };
  return { intact: true, peakPrice };
}

/**
 * Detects Return to Pivot (`RTP`) links on confirmed M5+ boxes without look-ahead:
 * an 80%..<100% retrace back to the immediately preceding unbroken same-side pivot on the same TF.
 */
export function detectRtpLinksAndTagBoxes(params: {
  boxes: FlagBoxItem[];
  pivotsByTf: Partial<Record<FlagProTimeframe, ZigZagPivot[]>>;
  mtfCandles: MtfCandleMap;
  chartCandles: Candle[];
  settings: FlagProSettings;
  latestTimeMs: number;
}): RtpLinkItem[] {
  const { boxes, pivotsByTf, mtfCandles, chartCandles, settings, latestTimeMs } = params;
  for (let i = 0; i < boxes.length; i++) {
    boxes[i].rtpLink = undefined;
  }
  if (settings.enableRTP === false || boxes.length === 0) return [];

  const minRetracePct = settings.rtpMinRetracePct ?? 80;
  const rtpLines: RtpLinkItem[] = [];

  for (let b = 0; b < boxes.length; b++) {
    const box = boxes[b];
    if (box.tf === '1m') continue;
    if (!(box.confirmationTimeMs > 0 && box.confirmationTimeMs <= latestTimeMs)) continue;

    const isBull = box.isBullish;
    const returnTimeMs = isBull ? box.bottomPivotTimeMs : box.topPivotTimeMs;
    const returnPrice = isBull ? box.bottom : box.top;
    if (!(returnTimeMs > 0)) continue;

    const pivots = pivotsByTf[box.tf];
    if (!pivots || pivots.length === 0) continue;

    const refCandles = mtfCandles[box.tf] ?? chartCandles;
    if (!refCandles || refCandles.length === 0) continue;

    let matchedLink: RtpLinkItem | null = null;

    // Check ONLY the immediately preceding confirmed same-side pivot on the same TF (no skipping)
    for (let p = pivots.length - 1; p >= 0; p--) {
      const piv = pivots[p];
      if (!piv.confirmed) continue;
      if (piv.timestampMs >= returnTimeMs) continue;
      if (isBull ? piv.isHigh : !piv.isHigh) continue;

      if (isBull ? returnPrice > piv.price : returnPrice < piv.price) {
        const { intact, peakPrice } = scanLegBetween(
          refCandles,
          piv.timestampMs,
          piv.price,
          returnTimeMs,
          isBull
        );
        if (intact) {
          const leg = Math.abs(peakPrice - piv.price);
          if (leg > 0) {
            const retracePct = (Math.abs(peakPrice - returnPrice) / leg) * 100;
            if (retracePct >= minRetracePct && retracePct < 100) {
              matchedLink = {
                id: `rtp_${box.id}_${box.tf}_${piv.timestampMs}`,
                boxId: box.id,
                boxTf: box.tf,
                pivotTf: box.tf,
                pivotTfTag: FLAGPRO_TF_LABELS[box.tf],
                isBullish: isBull,
                anchorTimeMs: piv.timestampMs,
                anchorPrice: piv.price,
                peakPrice,
                returnTimeMs,
                returnPrice,
                retracePct: Number(retracePct.toFixed(2)),
              };
            }
          }
        }
      }
      break;
    }

    if (matchedLink) {
      box.rtpLink = matchedLink;
      rtpLines.push(matchedLink);
    }
  }

  return rtpLines;
}

/** Formats the canvas label shown on an RTP dashed line (`RTP` for same-TF, `RTP(H1)` for cross-TF). */
export function formatRtpCanvasLabel(rtp: RtpLinkItem): string {
  return rtp.pivotTf === rtp.boxTf ? 'RTP' : `RTP(${rtp.pivotTfTag})`;
}
