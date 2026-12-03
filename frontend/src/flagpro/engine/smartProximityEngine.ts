import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  FlagBoxItem,
  FlagProSettings,
  TF_TOP_DOWN_ORDER,
} from '../types';
import { boxAllowedByZoneLock } from './zoneLock';

export interface LiveProximityMetrics {
  livePrice: number;
  latestChartTs: number;
  chartAtr14: number;
  recentWindowSpan: number;
  baseProximityRadius: number;
}

/**
 * Computes volatility-normalized live price proximity radius from the active chart candles.
 * Combines 14-bar ATR with 48-bar recent swing span so sudden impulse expansions toward
 * historical legs immediately widen the radar look-ahead ahead of price!
 */
export function computeLiveProximityMetrics(
  chartCandles: Candle[],
  settings: FlagProSettings,
  pointSize: number
): LiveProximityMetrics {
  const n = chartCandles.length;
  if (n === 0) {
    return {
      livePrice: 0,
      latestChartTs: 0,
      chartAtr14: pointSize * 20,
      recentWindowSpan: pointSize * 50,
      baseProximityRadius: pointSize * 100,
    };
  }

  const lastBar = chartCandles[n - 1];
  const livePrice = lastBar.close;
  const latestChartTs = lastBar.timestamp;

  // 1. ATR(14) on latest chart bars
  const atrPeriod = Math.min(14, n);
  let trSum = 0;
  for (let i = n - atrPeriod; i < n; i++) {
    const c = chartCandles[i];
    const prevClose = i > 0 ? chartCandles[i - 1].close : c.open;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    trSum += tr;
  }
  const chartAtr14 = Math.max(pointSize * 5, trSum / Math.max(1, atrPeriod));

  // 2. Recent 48-bar swing span (reflects visible vertical action on screen)
  const lookback = Math.min(48, n);
  let winHigh = -Infinity;
  let winLow = Infinity;
  for (let i = n - lookback; i < n; i++) {
    if (chartCandles[i].high > winHigh) winHigh = chartCandles[i].high;
    if (chartCandles[i].low < winLow) winLow = chartCandles[i].low;
  }
  const recentWindowSpan = Math.max(chartAtr14, winHigh - winLow);

  const mult = Math.max(1.0, settings.proximityAtrMultiplier || 4.5);
  const baseProximityRadius = Math.max(
    chartAtr14 * mult,
    recentWindowSpan * 0.45 * (mult / 4.5),
    pointSize * 30
  );

  return {
    livePrice,
    latestChartTs,
    chartAtr14,
    recentWindowSpan,
    baseProximityRadius,
  };
}

/**
 * Reverse Unmitigated Frontier Scout (`O(N)` single backward pass):
 * Scans a continuous medium/higher-timeframe series (e.g. `15m` or `1h` covering months)
 * for timestamps OLDER than `olderThanTsMs` (e.g. before the 7-day `1m` tail) where:
 *   1. Price traded inside `[livePrice - corridorRadius, livePrice + corridorRadius]`, AND
 *   2. That price extreme was NEVER mitigated between that timestamp and `now`!
 * Returns up to `maxWindows` cluster timestamps (`centerTs`) so `mtfDataManager` can fetch
 * surgical `1m` / `5m` windows around those exact prior swing legs!
 */
export function findUnmitigatedHistoricalFrontierCenters(params: {
  scoutCandles: Candle[];
  olderThanTsMs: number;
  livePrice: number;
  corridorRadius: number;
  minClusterSeparationMs: number;
  maxWindows?: number;
}): number[] {
  const {
    scoutCandles,
    olderThanTsMs,
    livePrice,
    corridorRadius,
    minClusterSeparationMs,
    maxWindows = 3,
  } = params;

  const n = scoutCandles.length;
  if (n < 5 || livePrice <= 0 || corridorRadius <= 0) return [];

  const bandLow = livePrice - corridorRadius;
  const bandHigh = livePrice + corridorRadius;

  let minLowAfter = Number.POSITIVE_INFINITY;
  let maxHighAfter = Number.NEGATIVE_INFINITY;

  const hits: Array<{ ts: number; distToLive: number }> = [];

  for (let i = n - 1; i >= 0; i--) {
    const c = scoutCandles[i];

    if (c.timestamp < olderThanTsMs) {
      const isUnmitigatedDemandFrontier = c.low < minLowAfter;
      const isUnmitigatedSupplyFrontier = c.high > maxHighAfter;

      if (isUnmitigatedDemandFrontier || isUnmitigatedSupplyFrontier) {
        const overlapsCorridor = c.high >= bandLow && c.low <= bandHigh;
        if (overlapsCorridor) {
          const dist =
            livePrice < c.low
              ? c.low - livePrice
              : livePrice > c.high
              ? livePrice - c.high
              : 0;
          hits.push({ ts: c.timestamp, distToLive: dist });
        }
      }
    }

    if (c.low < minLowAfter) minLowAfter = c.low;
    if (c.high > maxHighAfter) maxHighAfter = c.high;
  }

  if (hits.length === 0) return [];

  // Cluster nearby hits in time and pick the closest-to-live-price center per historical leg
  const clusters: Array<{ centerTs: number; bestDist: number }> = [];
  for (const h of hits) {
    const existing = clusters.find(
      (cl) => Math.abs(cl.centerTs - h.ts) <= minClusterSeparationMs
    );
    if (!existing) {
      clusters.push({ centerTs: h.ts, bestDist: h.distToLive });
    } else if (h.distToLive < existing.bestDist) {
      existing.centerTs = h.ts;
      existing.bestDist = h.distToLive;
    }
  }

  clusters.sort((a, b) => a.bestDist - b.bestDist);
  return clusters
    .slice(0, maxWindows)
    .map((c) => c.centerTs)
    .sort((a, b) => a - b);
}

function getRolePriorityScore(box: FlagBoxItem): number {
  let score = 0;
  if (box.isOInner) score += 40;
  if (box.isSwap) score += 35;
  if (box.isBOFlag) score += 30;
  if (box.isPreIP) score += 25;
  if (box.hasTradeEntered) score += 15;
  return score;
}

/**
 * Selects the uncluttered, high-signal set of `visibleBoxes` to render on the chart:
 * - Annotates ALL boxes with live pip distance, relative position (`inside` / `above_box` / `below_box`), and age.
 * - Combines:
 *   1) Last `recentBoxesPerTf` allowed boxes per active timeframe (preserves immediate leg structure), AND
 *   2) Active `Historical Price-Proximity Radar` boxes from ANY prior swing leg in history (`1W` down to `1m`)
 *      that live price is currently inside or approaching!
 */
export function selectSmartVisibleBoxes(params: {
  activeBoxes: FlagBoxItem[];
  promotedReactionBoxes?: FlagBoxItem[];
  /** Boxes that became a mouth (may live outside `activeBoxes`): always visible, outside every cap */
  mouthBoxes?: FlagBoxItem[];
  backgroundProximityPool?: FlagBoxItem[];
  chartCandles: Candle[];
  chartTf: string;
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
  limitStartTimeMs: number;
  focusedBoxId?: string | null;
}): {
  visibleBoxes: FlagBoxItem[];
  proximityRadarCount: number;
  reactedRadarCount: number;
  ipSourceCount: number;
} {
  const {
    activeBoxes,
    promotedReactionBoxes = [],
    mouthBoxes = [],
    backgroundProximityPool = [],
    chartCandles,
    chartTf,
    settings,
    pointSize,
    pipSize,
    limitStartTimeMs,
    focusedBoxId = null,
  } = params;

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const metrics = computeLiveProximityMetrics(chartCandles, settings, pointSize);
  const { livePrice, latestChartTs, chartAtr14, baseProximityRadius } = metrics;

  // Step 1: Annotate every box with live distance & age telemetry
  const allToAnnotate = [
    ...activeBoxes,
    ...promotedReactionBoxes,
    ...mouthBoxes,
    ...backgroundProximityPool,
  ];
  for (const b of allToAnnotate) {
    let distPrice = 0;
    let pos: FlagBoxItem['pricePositionVsBox'] = 'inside';
    if (livePrice > b.top) {
      distPrice = livePrice - b.top;
      pos = 'above_box'; // Live price is above this box (Support/Demand below live price)
    } else if (livePrice < b.bottom) {
      distPrice = b.bottom - livePrice;
      pos = 'below_box'; // Live price is below this box (Resistance/Supply above live price)
    } else {
      distPrice = 0;
      pos = 'inside';
    }

    b.distanceToLivePips = Number((distPrice / safePip).toFixed(1));
    b.pricePositionVsBox = pos;
    b.ageHours =
      latestChartTs > b.t1Ms
        ? Number(((latestChartTs - b.t1Ms) / 3_600_000).toFixed(1))
        : 0;
    b.selectionReason = undefined;
  }

  const hasZoneLock = settings.zoneLock !== null;

  if (!settings.boxesVisible || (!hasZoneLock && settings.boxDisplayFilter === 'none')) {
    return {
      visibleBoxes: [],
      proximityRadarCount: 0,
      reactedRadarCount: 0,
      ipSourceCount: 0,
    };
  }

  // Step 2: Pre-filter by active zoneLock, per-TF `passesRoleFilter`, and global `boxDisplayFilter`
  const eligiblePool = activeBoxes.filter((b) => {
    if (!boxAllowedByZoneLock(b, settings.zoneLock)) return false;
    if (hasZoneLock) return true;
    if (focusedBoxId && b.id === focusedBoxId) return true;
    if (!b.passesRoleFilter) return false;
    if (settings.boxDisplayFilter === 'traded_only') {
      return b.hasTradeEntered;
    }
    if (settings.boxDisplayFilter === 'setups_only') {
      return (
        b.rsTags.length > 0 ||
        (settings.enableDP && !!b.dpLinks && b.dpLinks.length > 0) ||
        (!!b.mouthLinks && b.mouthLinks.length > 0)
      );
    }
    return true;
  });

  // Classic mode fallback when `smartDisplayMode` is unchecked
  if (!settings.smartDisplayMode) {
    const classic = eligiblePool.filter((b) => {
      if (focusedBoxId && b.id === focusedBoxId) return true;
      if (limitStartTimeMs > 0 && b.t1Ms < limitStartTimeMs && b.isMitigated && !b.hasReaction) {
        return false;
      }
      return true;
    });
    const classicIds = new Set(classic.map((b) => b.id));
    let ipSrcCnt = 0;
    for (const b of classic) {
      if (settings.showIndepPivotSourceNodes && b.reactedByIps?.length) {
        b.selectionReason = 'ip_reaction_source';
        ipSrcCnt++;
      } else {
        b.selectionReason = b.hasReaction ? 'reacted_node' : 'classic';
      }
    }
    const extraPromoted = [...activeBoxes, ...promotedReactionBoxes].filter((b) => {
      if (!boxAllowedByZoneLock(b, settings.zoneLock)) return false;
      if (classicIds.has(b.id)) return false;
      if (settings.showIndepPivotSourceNodes && b.reactedByIps?.length) return true;
      return settings.enableReactionRadar && Boolean(b.hasReaction);
    });
    for (const rb of extraPromoted) {
      if (settings.showIndepPivotSourceNodes && rb.reactedByIps?.length) {
        rb.selectionReason = 'ip_reaction_source';
        ipSrcCnt++;
      } else {
        rb.selectionReason = 'reacted_node';
      }
    }
    // Mouth nodes are always shown (the role filter and the display filter do not apply, except active zoneLock)
    const shownIds = new Set([...classicIds, ...extraPromoted.map((b) => b.id)]);
    const extraMouth: FlagBoxItem[] = [];
    for (const b of mouthBoxes) {
      if (!boxAllowedByZoneLock(b, settings.zoneLock)) continue;
      if (shownIds.has(b.id)) continue;
      shownIds.add(b.id);
      b.selectionReason = 'mouth';
      extraMouth.push(b);
    }
    return {
      visibleBoxes: [...classic, ...extraPromoted, ...extraMouth],
      proximityRadarCount: 0,
      reactedRadarCount:
        extraPromoted.filter((b) => !b.reactedByIps?.length).length +
        classic.filter((b) => b.hasReaction && !b.reactedByIps?.length).length,
      ipSourceCount: ipSrcCnt,
    };
  }

  // Step 3: Smart Ultra-Clean Selection:
  //   Window A: Last `recentCap` boxes per active TF (default 3)
  //   Window B: GLOBAL Price-Proximity Radar (`<= sideCap` above + `<= sideCap` below TOTAL)
  //   Window C: GLOBAL Latest Chart Reactions (`<= maxReacted` TOTAL)
  //   Window D: GUARANTEED Independent-Pivot Source Nodes (`reactedByIps` from checked `پیوت مستقل` TFs, down to 1m!)
  const chartTfMs = Math.max(60_000, getTimeframeSeconds(chartTf) * 1000);
  const recentTouchGraceCutoffMs = latestChartTs - chartTfMs * 4;
  const recentCap = Math.max(0, Math.floor(settings.recentBoxesPerTf ?? 3));
  const sideCap = Math.max(1, Math.floor(settings.maxProximityBoxesPerSide ?? 2));
  const distBucketSize = Math.max(safePip * 1.5, chartAtr14 * 0.35);

  const selectedIds = new Set<string>();
  const recentIds = new Set<string>();
  const radarIds = new Set<string>();
  const reactedIds = new Set<string>();
  const ipSourceIds = new Set<string>();

  // Window A: Most recent `recentCap` boxes per active timeframe
  for (const tf of TF_TOP_DOWN_ORDER) {
    if (recentCap <= 0) break;
    const tfList = eligiblePool
      .filter((b) => b.tf === tf)
      .sort((a, b) => a.t1Ms - b.t1Ms || a.formationTimeMs - b.formationTimeMs);

    if (tfList.length === 0) continue;

    const recentSlice = tfList.slice(-recentCap);
    for (const b of recentSlice) {
      selectedIds.add(b.id);
      recentIds.add(b.id);
    }
  }

  // Build unified proximity pool: all active role-allowed boxes + eligible `1m`/`5m` background proximity boxes
  const combinedProximityPool: FlagBoxItem[] = [...eligiblePool];
  const proxSeen = new Set(eligiblePool.map((b) => b.id));
  for (const bg of backgroundProximityPool) {
    if (
      boxAllowedByZoneLock(bg, settings.zoneLock) &&
      (hasZoneLock || bg.passesRoleFilter) &&
      !proxSeen.has(bg.id)
    ) {
      proxSeen.add(bg.id);
      combinedProximityPool.push(bg);
    }
  }

  // Window B: GLOBAL Historical Price-Proximity Radar (`<= sideCap` above + `<= sideCap` below TOTAL)
  if (settings.enableProximityRadar && livePrice > 0) {
    const insideList: FlagBoxItem[] = [];
    const belowLiveList: FlagBoxItem[] = []; // b.top < livePrice (Support below price)
    const aboveLiveList: FlagBoxItem[] = []; // b.bottom > livePrice (Resistance above price)

    for (const b of combinedProximityPool) {
      const isAliveForRadar =
        !b.isMitigated || b.t2Ms >= recentTouchGraceCutoffMs;
      if (!isAliveForRadar) continue;

      const isBgMicro = !eligiblePool.some((eb) => eb.id === b.id);
      const boxHeight = Math.max(0, b.top - b.bottom);
      const effectiveRadius = isBgMicro
        ? Math.max(chartAtr14 * 2.5, baseProximityRadius * 0.65)
        : Math.max(baseProximityRadius, boxHeight * 1.25);

      const distPrice =
        livePrice > b.top
          ? livePrice - b.top
          : livePrice < b.bottom
          ? b.bottom - livePrice
          : 0;

      if (distPrice > effectiveRadius) continue;

      if (distPrice === 0) {
        insideList.push(b);
      } else if (livePrice > b.top) {
        belowLiveList.push(b);
      } else {
        aboveLiveList.push(b);
      }
    }

    const rankRadarCandidates = (list: FlagBoxItem[]) =>
      list.sort((a, b) => {
        const dA = (a.distanceToLivePips ?? 0) * safePip;
        const dB = (b.distanceToLivePips ?? 0) * safePip;
        const bucketA = Math.floor(dA / distBucketSize);
        const bucketB = Math.floor(dB / distBucketSize);
        if (bucketA !== bucketB) return bucketA - bucketB;
        const roleDiff = getRolePriorityScore(b) - getRolePriorityScore(a);
        if (roleDiff !== 0) return roleDiff;
        if (dA !== dB) return dA - dB;
        return (a.top - a.bottom) - (b.top - b.bottom);
      });

    // Deduplicate stacked same-price historical unmitigated boxes (>80% vertical overlap),
    // ALWAYS preferring the encompassing/newer engulfing box (`گره دربرگیرنده`)!
    const pickNonStacked = (
      candidates: FlagBoxItem[],
      limit: number
    ): FlagBoxItem[] => {
      const picked: FlagBoxItem[] = [];
      const overlapThresh = Math.max(
        0.55,
        Math.min(0.98, settings.overlapThreshold || 0.8)
      );
      for (const cand of candidates) {
        const hCand = Math.max(pointSize, cand.top - cand.bottom);
        let collidedIdx = -1;
        for (let pIdx = 0; pIdx < picked.length; pIdx++) {
          const ex = picked[pIdx];
          const hEx = Math.max(pointSize, ex.top - ex.bottom);
          const interTop = Math.min(cand.top, ex.top);
          const interBot = Math.max(cand.bottom, ex.bottom);
          if (interTop <= interBot) continue;
          const interH = interTop - interBot;
          if (interH / hCand > overlapThresh || interH / hEx > overlapThresh) {
            collidedIdx = pIdx;
            if (interH / hEx > overlapThresh && hCand > hEx * 1.02) {
              picked[pIdx] = cand;
            }
            break;
          }
        }
        if (collidedIdx < 0 && picked.length < limit) {
          picked.push(cand);
        }
      }
      return picked;
    };

    // Inside live price: keep up to `Math.max(2, sideCap)` non-stacked boxes (preferring tightest/highest role)
    insideList.sort(
      (a, b) =>
        (a.top - a.bottom) - (b.top - b.bottom) ||
        getRolePriorityScore(b) - getRolePriorityScore(a)
    );
    for (const b of pickNonStacked(insideList, Math.max(2, sideCap))) {
      selectedIds.add(b.id);
      radarIds.add(b.id);
    }

    for (const b of pickNonStacked(rankRadarCandidates(belowLiveList), sideCap)) {
      selectedIds.add(b.id);
      radarIds.add(b.id);
    }

    for (const b of pickNonStacked(rankRadarCandidates(aboveLiveList), sideCap)) {
      selectedIds.add(b.id);
      radarIds.add(b.id);
    }
  }

  // Window C: GLOBAL Structural Pivot-Reaction Nodes (at most `maxReacted` = 2 recent reactions TOTAL!)
  // Reacted nodes bypass `passesRoleFilter` & `boxDisplayFilter` so verified reactions ALWAYS appear (subject to active zoneLock)!
  const allReactedSourcePool = [
    ...activeBoxes,
    ...promotedReactionBoxes,
    ...backgroundProximityPool,
  ].filter((b) => boxAllowedByZoneLock(b, settings.zoneLock));
  const combinedCandidatePool = [...eligiblePool];
  const inCombinedIds = new Set(eligiblePool.map((b) => b.id));
  for (const b of allReactedSourcePool) {
    if (
      (b.hasReaction ||
        (settings.showIndepPivotSourceNodes && b.reactedByIps?.length) ||
        radarIds.has(b.id) ||
        (focusedBoxId && b.id === focusedBoxId)) &&
      !inCombinedIds.has(b.id)
    ) {
      inCombinedIds.add(b.id);
      combinedCandidatePool.push(b);
    }
  }

  // Window D: Guaranteed Independent-Pivot Source Nodes (from checked `پیوت مستقل` TFs, down to 1m!)
  if (settings.showIndepPivotSourceNodes) {
    for (const b of allReactedSourcePool) {
      if (b.reactedByIps && b.reactedByIps.length > 0) {
        selectedIds.add(b.id);
        ipSourceIds.add(b.id);
      }
    }
  }

  // Window E: GUARANTEED mouth nodes (outside the recent / radar / reaction caps, filtered by active zoneLock)
  const mouthIds = new Set<string>();
  for (const b of mouthBoxes) {
    if (!boxAllowedByZoneLock(b, settings.zoneLock)) continue;
    selectedIds.add(b.id);
    mouthIds.add(b.id);
    if (!inCombinedIds.has(b.id)) {
      inCombinedIds.add(b.id);
      combinedCandidatePool.push(b);
    }
  }

  if (settings.enableReactionRadar) {
    const maxReacted = Math.max(0, Math.floor(settings.maxReactedBoxes ?? 2));
    if (maxReacted > 0) {
      const bestByReactionPivot = new Map<number, FlagBoxItem>();

      for (const b of allReactedSourcePool) {
        if (!b.hasReaction || !b.lastReactionTimeMs) continue;
        // Do not consume general reaction slots with IP-Source nodes already guaranteed by Window D
        if (ipSourceIds.has(b.id) || mouthIds.has(b.id)) continue;
        const rTs = b.lastReactionTimeMs;
        const existing = bestByReactionPivot.get(rTs);
        if (!existing) {
          bestByReactionPivot.set(rTs, b);
        } else {
          const scoreB =
            (b.tf === '1m' ? 200 : b.tf === '5m' ? 120 : 0) +
            getRolePriorityScore(b) -
            (b.top - b.bottom) / Math.max(pointSize, chartAtr14);
          const scoreEx =
            (existing.tf === '1m' ? 200 : existing.tf === '5m' ? 120 : 0) +
            getRolePriorityScore(existing) -
            (existing.top - existing.bottom) / Math.max(pointSize, chartAtr14);
          if (scoreB > scoreEx) {
            bestByReactionPivot.set(rTs, b);
          }
        }
      }

      const globalReacted = Array.from(bestByReactionPivot.values())
        .sort(
          (a, b) =>
            (b.lastReactionTimeMs ?? b.t2Ms) - (a.lastReactionTimeMs ?? a.t2Ms)
        )
        .slice(0, maxReacted);

      for (const rb of globalReacted) {
        selectedIds.add(rb.id);
        reactedIds.add(rb.id);
      }
    }
  }

  if (focusedBoxId) {
    selectedIds.add(focusedBoxId);
  }

  // Window E: Always retain locked boxes that have an entered trade so traded zones stay visible on the chart
  if (hasZoneLock) {
    for (const b of eligiblePool) {
      if (b.hasTradeEntered) {
        selectedIds.add(b.id);
      }
    }
  }

  let proximityRadarCount = 0;
  let reactedRadarCount = 0;
  let ipSourceCount = 0;
  const visibleBoxes: FlagBoxItem[] = [];
  const addedVisibleIds = new Set<string>();

  for (const b of combinedCandidatePool) {
    if (!selectedIds.has(b.id) || addedVisibleIds.has(b.id)) continue;
    addedVisibleIds.add(b.id);

    const inIpSource = ipSourceIds.has(b.id);
    const inRecent = recentIds.has(b.id);
    const inRadar = radarIds.has(b.id);
    const inReacted = reactedIds.has(b.id);

    if (inIpSource) {
      b.selectionReason = inRecent ? 'both' : 'ip_reaction_source';
      ipSourceCount++;
    } else if (inReacted && !inRecent) {
      b.selectionReason = 'reacted_node';
      reactedRadarCount++;
    } else if (inRecent && (inRadar || inReacted)) {
      b.selectionReason = 'both';
      if (inReacted) reactedRadarCount++;
    } else if (inRadar) {
      b.selectionReason = 'proximity_radar';
      proximityRadarCount++;
    } else if (mouthIds.has(b.id) && !inRecent) {
      b.selectionReason = 'mouth';
    } else {
      b.selectionReason = 'recent';
    }
    visibleBoxes.push(b);
  }

  return {
    visibleBoxes,
    proximityRadarCount,
    reactedRadarCount,
    ipSourceCount,
  };
}
