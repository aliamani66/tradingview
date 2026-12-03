import { BoxExtensionMode, FLAGPRO_TF_SECONDS, FlagBoxItem } from '../types';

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

export interface StaggeredRightEdgeInput {
  box: FlagBoxItem;
  reachesLiveCandle: boolean;
  extendInfinite: boolean;
}

/**
 * Returns a Map<boxId, rightPixelX> for boxes whose right edge reaches the live chart end
 * (`reachesLiveCandle || extendInfinite`). Mitigated or historical-stopped boxes are omitted from the map.
 * Ordering: largest price height `(top - bottom)` gets the leftmost end; smallest height gets the rightmost end.
 * Tie-breakers: coarser `FLAGPRO_TF_SECONDS[box.tf]` first, then earlier `t1Ms`, then `box.id`.
 */
export function computeStaggeredLiveRightEdges(params: {
  items: StaggeredRightEdgeInput[];
  liveCandleX: number;
  viewRight: number;
  barSpace: number;
}): Map<string, number> {
  const { items, liveCandleX, viewRight, barSpace } = params;
  const result = new Map<string, number>();

  const eligible = items.filter(
    (it) => !it.box.isMitigated && (it.reachesLiveCandle || it.extendInfinite)
  );
  if (eligible.length === 0) return result;

  eligible.sort((a, b) => {
    const hA = Math.max(0, a.box.top - a.box.bottom);
    const hB = Math.max(0, b.box.top - b.box.bottom);
    if (hB !== hA) return hB - hA;

    const tfA = FLAGPRO_TF_SECONDS[a.box.tf] ?? 0;
    const tfB = FLAGPRO_TF_SECONDS[b.box.tf] ?? 0;
    if (tfB !== tfA) return tfB - tfA;

    if (a.box.t1Ms !== b.box.t1Ms) return a.box.t1Ms - b.box.t1Ms;
    return a.box.id.localeCompare(b.box.id);
  });

  const maxRight = viewRight - 4;
  const minStart = Math.min(maxRight - 4, liveCandleX + Math.max(8, barSpace * 2));
  const idealStep = Math.max(12, Math.min(20, barSpace * 1.75));
  const anyExtendInfinite = eligible.some((it) => it.extendInfinite);
  const n = eligible.length;

  if (n === 1) {
    const singleX = anyExtendInfinite
      ? maxRight
      : Math.min(maxRight, liveCandleX + barSpace * 3.5);
    result.set(eligible[0].box.id, singleX);
    return result;
  }

  const avail = Math.max(0, maxRight - minStart);
  const step = (n - 1) * idealStep <= avail ? idealStep : avail / (n - 1);

  for (let i = 0; i < n; i++) {
    const x = anyExtendInfinite
      ? maxRight - (n - 1 - i) * step
      : Math.min(maxRight, minStart + i * step);
    result.set(eligible[i].box.id, x);
  }

  return result;
}
