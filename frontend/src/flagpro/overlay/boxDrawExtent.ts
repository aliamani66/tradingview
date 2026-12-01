import { BoxExtensionMode, FlagBoxItem } from '../types';

export interface BoxDrawExtent {
  /** Right edge of the box in market time */
  effectiveT2Ms: number;
  /** Box runs to the right edge of the viewport (`live_infinite`) */
  extendInfinite: boolean;
  /** Box reaches the chart's last candle, so it gets the forward lip */
  reachesLiveCandle: boolean;
}

/**
 * Resolves how far right a box is drawn on the chart.
 */
export function resolveBoxDrawExtent(params: {
  box: FlagBoxItem;
  extensionMode: BoxExtensionMode;
  /** Timestamp of the last candle currently on the chart */
  liveCandleTs: number;
  /** `snapshot.maxTimeMs`: the last candle the engine checked this box against */
  snapshotMaxTimeMs: number;
}): BoxDrawExtent {
  const { box, extensionMode, snapshotMaxTimeMs } = params;

  // The snapshot is computed asynchronously, so the chart can already show candles the engine has not
  // checked yet (replay steps, a new live bar). "Unmitigated" is only known up to `snapshotMaxTimeMs`:
  // never draw the box over later candles, one of them may be the candle that breaks it.
  const snapshotBehindChart =
    snapshotMaxTimeMs > 0 && snapshotMaxTimeMs < params.liveCandleTs;
  const liveCandleTs = snapshotBehindChart ? snapshotMaxTimeMs : params.liveCandleTs;

  const isIpSourceBox = Boolean(box.reactedByIps && box.reactedByIps.length > 0);
  const isRadarBox =
    box.selectionReason === 'proximity_radar' ||
    box.selectionReason === 'both';
  const isReactedBox = Boolean(box.hasReaction && box.lastReactionTimeMs);
  const extendInfinite =
    extensionMode === 'live_infinite' && !box.isMitigated && !snapshotBehindChart;

  const isNearOrInsideLive =
    box.pricePositionVsBox === 'inside' ||
    (box.distanceToLivePips !== undefined && box.distanceToLivePips <= 25);

  // Ensure unmitigated proximity/live boxes reach live candle, and unmitigated/confirm-only reaction boxes
  // reach their reacting pivot — NEVER extend a broken (`isMitigated`) box past its break point!
  const maxMitigatedEndTs =
    box.isMitigated
      ? box.mitigationTimeMs && box.mitigationTimeMs > 0
        ? box.mitigationTimeMs
        : box.t2Ms
      : Number.POSITIVE_INFINITY;

  let effectiveT2Ms = Math.min(box.t2Ms, maxMitigatedEndTs);
  if (
    !box.isMitigated &&
    (extensionMode !== 'confirm_only' ||
      isRadarBox ||
      isNearOrInsideLive) &&
    liveCandleTs > effectiveT2Ms
  ) {
    effectiveT2Ms = liveCandleTs;
  }
  if (isReactedBox && box.lastReactionTimeMs! > effectiveT2Ms) {
    effectiveT2Ms = Math.min(maxMitigatedEndTs, box.lastReactionTimeMs!);
  }
  if (isIpSourceBox) {
    for (const rIp of box.reactedByIps!) {
      if (rIp.timestampMs > effectiveT2Ms) {
        effectiveT2Ms = Math.min(maxMitigatedEndTs, rIp.timestampMs);
      }
    }
  }

  return {
    effectiveT2Ms,
    extendInfinite,
    reachesLiveCandle:
      !box.isMitigated &&
      !extendInfinite &&
      !snapshotBehindChart &&
      effectiveT2Ms >= liveCandleTs,
  };
}
