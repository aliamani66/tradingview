import { Candle, getTimeframeSeconds } from '../../types/chart';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProComputedSnapshot,
  FlagProSettings,
  FlagProTimeframe,
  MtfCandleMap,
  MtfHistoricalSegmentsMap,
  TF_TOP_DOWN_ORDER,
  ZigZagPivot,
} from '../types';
import { detectTimeframeFlagBoxes } from './boxDetector';
import { applyForwardExtensionAndSwaps } from './boxExtension';
import {
  buildBoxPassportsAndChains,
  refreshBoxIdentitiesWithSwapGen,
} from './chainEngine';
import { assignDpLinks, computeEdgeBreakEvents } from './edgeBreakEngine';
import {
  finalizeBoxLabelsAndStyles,
  processOriginAndLSBoxes,
  processRSLinesAndTags,
} from './flagNamingEngine';
import { IndependentPivotRegistry } from './independentPivots';
import { assignMouthLinks, getMouthCandidateTimeframes } from './mouthEngine';
import {
  detectBoxStructuralReactions,
  resetBoxReactionTelemetry,
  resolveIndepPivotSourceNodes,
} from './reactionEngine';
import { selectSmartVisibleBoxes } from './smartProximityEngine';
import { simulateFlagProTrades } from './tradeSimulator';
import { summarizeTradeStats } from './tradeStatsSummary';
import { collectZoneLockRequiredTfs } from './zoneLock';
import { buildAlternatingPivots } from './zigzagEngine';

export function emptyFlagProSnapshot(
  symbol: string,
  chartTf: string,
  settings: FlagProSettings = DEFAULT_FLAGPRO_SETTINGS
): FlagProComputedSnapshot {
  return {
    symbol,
    chartTf,
    digits: 2,
    pointSize: 0.01,
    pipSize: 0.1,
    computedAtMs: Date.now(),
    minTimeMs: 0,
    maxTimeMs: 0,
    chartZigZag: [],
    boxes: [],
    visibleBoxes: [],
    independentPivots: [],
    rsLines: [],
    trades: [],
    allEvaluatedTrades: [],
    activeSettings: settings,
    stats: {
      totalBoxes: 0,
      visibleBoxes: 0,
      proximityRadarBoxes: 0,
      reactedRadarBoxes: 0,
      ipSourceBoxes: 0,
      lockedIndepPivots: 0,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      openTrades: 0,
      winRate: 0,
      netR: 0,
    },
  };
}

export function runFlagProPipeline(params: {
  symbol: string;
  chartTf: string;
  chartCandles: Candle[];
  mtfCandles: MtfCandleMap;
  historicalSegments?: MtfHistoricalSegmentsMap;
  settings: FlagProSettings;
  pointSize: number;
  digits: number;
  focusedBoxId?: string | null;
  lastBarClosed?: boolean;
  replayTimeMs?: number;
  /**
   * `labels_only` (backtest walk) keeps everything that decides a node name and skips trade simulation,
   * smart selection, IP source resolution, reaction detection and the retention trim.
   */
  mode?: 'full' | 'labels_only';
}): FlagProComputedSnapshot {
  const {
    symbol,
    chartTf,
    chartCandles,
    mtfCandles,
    historicalSegments,
    settings,
    pointSize,
    digits,
    focusedBoxId = null,
    lastBarClosed = false,
    replayTimeMs,
    mode = 'full',
  } = params;
  const labelsOnly = mode === 'labels_only';

  if (!settings.enabled || chartCandles.length < 5) {
    return emptyFlagProSnapshot(symbol, chartTf, settings);
  }

  const safePoint = pointSize > 0 ? pointSize : 0.0001;
  const pipSize =
    digits === 2 || digits === 3 || digits === 5 ? safePoint * 10 : safePoint;

  const firstChartTs = chartCandles[0].timestamp;
  const latestChartTs = chartCandles[chartCandles.length - 1].timestamp;
  const limitStartTimeMs =
    settings.historyDaysBack > 0
      ? latestChartTs - settings.historyDaysBack * 86_400_000
      : 0;

  const requiredLockTfs = new Set(collectZoneLockRequiredTfs(settings.zoneLock));

  // Check which timeframes are explicitly referenced as `originIpSource` by any `showBoxes` or locked timeframe
  const referencedIpTfs = new Set<FlagProTimeframe>();
  for (const tf of TF_TOP_DOWN_ORDER) {
    const cfg = settings.timeframes[tf];
    if (
      (cfg?.showBoxes || requiredLockTfs.has(tf)) &&
      cfg &&
      cfg.originIpSource !== 'auto_htf' &&
      cfg.originIpSource !== 'self'
    ) {
      referencedIpTfs.add(cfg.originIpSource);
    }
  }

  const ipRegistry = new IndependentPivotRegistry(settings, safePoint);
  const activeBoxes: FlagBoxItem[] = [];
  const backgroundBoxes: FlagBoxItem[] = [];
  const pivotsByTf: Partial<Record<FlagProTimeframe, ZigZagPivot[]>> = {};

  const chartSec = getTimeframeSeconds(chartTf);
  const anyCheckedIndepPivot = TF_TOP_DOWN_ORDER.some(
    (t) => settings.timeframes[t]?.useAsIndepPivot
  );
  const ipSourceLookupActive =
    Boolean(settings.showIndepPivotSourceNodes) &&
    anyCheckedIndepPivot &&
    chartSec <= 14400;

  const isIntradayChartForMicroReactions =
    Boolean(settings.enableReactionRadar && settings.autoRevealM1Reactions) &&
    chartSec <= 3600;

  // Mouth: with a mouth parent every lower timeframe down to 1m is computed in the background
  const mouthCandidateTfs = new Set<FlagProTimeframe>(getMouthCandidateTimeframes(settings, chartTf));

  // 1. Strict Top-Down MTF Cascade: 1W -> 1D -> 4h -> 1h -> 15m -> 5m -> 1m
  for (const tf of TF_TOP_DOWN_ORDER) {
    const tfCfg = settings.timeframes[tf];
    if (!tfCfg) continue;

    const isChartTf = tf === chartTf;
    const isLockRequired = requiredLockTfs.has(tf);
    const isReferencedAsIp = referencedIpTfs.has(tf);
    const isMicroReactionCandidate =
      (isIntradayChartForMicroReactions &&
        (tf === '1m' || (chartSec >= 900 && tf === '5m'))) ||
      (ipSourceLookupActive &&
        (tf === '1m' || tf === '5m' || tf === '15m' || tf === '1h')) ||
      mouthCandidateTfs.has(tf);
    const needsCompute =
      tfCfg.showBoxes ||
      isLockRequired ||
      tfCfg.useAsIndepPivot ||
      isReferencedAsIp ||
      isMicroReactionCandidate ||
      (isChartTf && settings.showChartZigZag);

    if (!needsCompute) continue;

    const tfSeries =
      isChartTf && chartCandles.length > 0 && (!mtfCandles[tf] || mtfCandles[tf]!.length < chartCandles.length)
        ? chartCandles
        : mtfCandles[tf] && mtfCandles[tf]!.length > 0
        ? mtfCandles[tf]!
        : isChartTf
        ? chartCandles
        : [];

    if (tfSeries.length < 5) continue;

    const tfLastBarClosed =
      lastBarClosed ||
      (replayTimeMs !== undefined &&
        replayTimeMs > 0 &&
        tfSeries[tfSeries.length - 1].timestamp + FLAGPRO_TF_SECONDS[tf] * 1000 <=
          replayTimeMs);

    const pivots = buildAlternatingPivots(tfSeries, settings.zigzag, safePoint, {
      lastBarClosed: tfLastBarClosed,
    });
    pivotsByTf[tf] = pivots;

    if (
      !tfCfg.showBoxes &&
      !isLockRequired &&
      !tfCfg.useAsIndepPivot &&
      !isReferencedAsIp &&
      !isMicroReactionCandidate
    ) {
      ipRegistry.applyHtfLocksToLowerTimeframePivots(pivots, tf, tfSeries);
      continue;
    }

    const tfBoxesCombined: FlagBoxItem[] = [];
    const seenEdgeKeys = new Set<string>();

    // Scan deep historical proximity segments first (e.g. `1m` / `5m` windows on prior swing legs)
    const histSegs = historicalSegments?.[tf];
    if (histSegs && histSegs.length > 0) {
      for (let sIdx = 0; sIdx < histSegs.length; sIdx++) {
        const segSeries = histSegs[sIdx];
        if (segSeries.length < 5) continue;
        const segPivots = buildAlternatingPivots(
          segSeries,
          settings.zigzag,
          safePoint,
          // A historical segment's last bar lies in the past and is closed, unlike the live chart's last bar
          { lastBarClosed: true }
        );
        const segBoxes = detectTimeframeFlagBoxes({
          tf,
          pivots: segPivots,
          tfCandles: segSeries,
          chartCandles,
          chartTf,
          settings,
          ipRegistry,
          pointSize: safePoint,
          limitStartTimeMs,
          forceRegisterBoxEdgesAsIp: isReferencedAsIp,
          segmentIdx: sIdx,
        });
        for (const sb of segBoxes) {
          const edgeKey = `${sb.topPivotTimeMs}_${sb.bottomPivotTimeMs}`;
          if (!seenEdgeKeys.has(edgeKey)) {
            seenEdgeKeys.add(edgeKey);
            tfBoxesCombined.push(sb);
          }
        }
      }
    }

    const tfBoxes = detectTimeframeFlagBoxes({
      tf,
      pivots,
      tfCandles: tfSeries,
      chartCandles,
      chartTf,
      settings,
      ipRegistry,
      pointSize: safePoint,
      limitStartTimeMs,
      forceRegisterBoxEdgesAsIp: isReferencedAsIp,
    });

    for (const tb of tfBoxes) {
      const edgeKey = `${tb.topPivotTimeMs}_${tb.bottomPivotTimeMs}`;
      if (!seenEdgeKeys.has(edgeKey)) {
        seenEdgeKeys.add(edgeKey);
        tfBoxesCombined.push(tb);
      }
    }

    if (tfCfg.showBoxes || isLockRequired) {
      activeBoxes.push(...tfBoxesCombined);
    } else {
      backgroundBoxes.push(...tfBoxesCombined);
    }
  }

  let chartZigZag: ZigZagPivot[] = [];
  if (settings.showChartZigZag) {
    if ((TF_TOP_DOWN_ORDER as string[]).includes(chartTf)) {
      chartZigZag = pivotsByTf[chartTf as FlagProTimeframe] ?? [];
    } else {
      chartZigZag = buildAlternatingPivots(
        chartCandles,
        settings.zigzag,
        safePoint,
        { lastBarClosed }
      );
    }
  }

  // 2. Cross-TF & Same-TF `Origin` (Post-IP) & `LS` (Pre-IP) Pairing
  const allIndepPivots = ipRegistry.getAll();
  processOriginAndLSBoxes({
    boxes: activeBoxes,
    indepPivots: allIndepPivots,
    settings,
  });

  if (backgroundBoxes.length > 0) {
    processOriginAndLSBoxes({
      boxes: backgroundBoxes,
      indepPivots: allIndepPivots,
      settings,
    });
  }

  // 2.5. Edge-break events (spec 6.3) over every computed box (the parent is usually a background H4),
  // then DP — before either finalize call, so the role filter, colours and names include it.
  // `edgeBreakEvents` also feeds the mouth node.
  const edgeBreakBoxes = [...activeBoxes, ...backgroundBoxes];
  const edgeBreakEvents = computeEdgeBreakEvents({
    boxes: edgeBreakBoxes,
    chartCandles,
    chartTf,
    mtfCandles,
    settings,
  });
  assignDpLinks({ events: edgeBreakEvents, boxes: edgeBreakBoxes, settings });

  // Also resolve mitigation & naming on background HTF boxes (e.g. H4 when `showBoxes` is off)
  // so Fractal Multi-Timeframe Nesting Chains (`H4 ⊃ H1 ⊃ M5`) remain 100% aware of live parent HTF zones!
  if (backgroundBoxes.length > 0) {
    applyForwardExtensionAndSwaps({
      boxes: backgroundBoxes,
      chartCandles,
      chartTf,
      mtfCandles,
      historicalSegments,
      settings,
      pipSize,
      skipSwaps: true,
    });
    finalizeBoxLabelsAndStyles(backgroundBoxes, settings);
  }

  // 3. RS Origin Lines & RS Breakout Tags
  const rsLines = processRSLinesAndTags({
    boxes: activeBoxes,
    chartCandles,
    mtfCandles,
    settings,
  });

  // 4. Forward Mitigation Extension & Universal Swap Engine
  applyForwardExtensionAndSwaps({
    boxes: activeBoxes,
    chartCandles,
    chartTf,
    mtfCandles,
    historicalSegments,
    settings,
    pipSize,
  });

  // 5. Final Role Naming (`Origin`, `LS`, `RS`, `Swap`, `Flag`) + Per-TF `visibleRoles` Check
  finalizeBoxLabelsAndStyles(activeBoxes, settings);

  // 5.4. Mouth (spec 6.4): the node straddling each broken edge at the break; names are rebuilt here,
  // before the passports. Mouth boxes that only exist in the background are promoted so they get passports.
  const mouthBoxes = assignMouthLinks({
    events: edgeBreakEvents,
    boxes: edgeBreakBoxes,
    settings,
    chartTf,
  });

  // 5.5. Structural Independent-Pivot Source Node Resolution (`پیوت مستقل ➔ گره واکنش تا 1m`)
  // Resolved BEFORE Passports so every box's Node Passport & Chains include IP reactions!
  if (!labelsOnly) {
    resetBoxReactionTelemetry(activeBoxes);
    resetBoxReactionTelemetry(backgroundBoxes);
  }
  const promotedIpSourceBoxes = labelsOnly
    ? []
    : resolveIndepPivotSourceNodes({
        activeBoxes,
        backgroundBoxes,
        allIndepPivots,
        chartCandles,
        chartTf,
        mtfCandles,
        settings,
        pointSize: safePoint,
        pipSize,
      });

  // 5.6. General ZigZag Pivot Reaction Radar (`HH / LH / HL / LL`)
  const reactionZigZag = labelsOnly
    ? []
    : chartZigZag.length >= 2
      ? chartZigZag
      : (TF_TOP_DOWN_ORDER as string[]).includes(chartTf) &&
        (pivotsByTf[chartTf as FlagProTimeframe]?.length ?? 0) >= 2
      ? pivotsByTf[chartTf as FlagProTimeframe]!
      : buildAlternatingPivots(chartCandles, settings.zigzag, safePoint, { lastBarClosed });

  const microReactionPool = isIntradayChartForMicroReactions
    ? backgroundBoxes.filter((b) => b.tf === '1m' || b.tf === '5m')
    : [];

  const promotedReactionBoxes = labelsOnly
    ? []
    : detectBoxStructuralReactions({
        activeBoxes,
        extraTrackedBoxes: [...mouthBoxes, ...promotedIpSourceBoxes],
        backgroundMicroBoxes: microReactionPool,
        chartZigZag: reactionZigZag,
        chartCandles,
        chartTf,
        mtfCandles,
        settings,
        pointSize: safePoint,
        pipSize,
      });

  // Merge promoted IP-source & ZigZag reaction boxes (deduped)
  const promotedMap = new Map<string, FlagBoxItem>();
  for (const b of promotedIpSourceBoxes) promotedMap.set(b.id, b);
  for (const b of promotedReactionBoxes) {
    if (!promotedMap.has(b.id)) promotedMap.set(b.id, b);
  }
  for (const b of mouthBoxes) {
    if (!promotedMap.has(b.id) && !activeBoxes.includes(b)) promotedMap.set(b.id, b);
  }
  const allPromotedBoxes = Array.from(promotedMap.values());

  // 5.8. Build Complete Two-Layer Node Passports (`shortChartTitle` + `descriptionFa`) & 3 Structural Chains!
  const allComputedBoxes = [...backgroundBoxes, ...activeBoxes, ...allPromotedBoxes];
  if (labelsOnly) {
    refreshBoxIdentitiesWithSwapGen({
      activeBoxes: [...activeBoxes, ...allPromotedBoxes],
      allComputedBoxes,
      settings,
    });
  } else {
    buildBoxPassportsAndChains({
      activeBoxes: [...activeBoxes, ...allPromotedBoxes],
      allComputedBoxes,
      settings,
      digits,
    });
  }

  if (labelsOnly) {
    // Boxes of `showBoxes` timeframes plus the promoted mouth boxes (the only promotion left in this mode).
    const labelBoxes: FlagBoxItem[] = [...activeBoxes];
    const seenLabelIds = new Set(labelBoxes.map((b) => b.id));
    for (const b of allPromotedBoxes) {
      if (!seenLabelIds.has(b.id)) {
        seenLabelIds.add(b.id);
        labelBoxes.push(b);
      }
    }
    return {
      symbol,
      chartTf,
      digits,
      pointSize: safePoint,
      pipSize,
      computedAtMs: Date.now(),
      minTimeMs: Math.max(firstChartTs, limitStartTimeMs || firstChartTs),
      maxTimeMs: latestChartTs,
      chartZigZag,
      boxes: labelBoxes,
      visibleBoxes: [],
      independentPivots: [],
      allIndepPivots,
      rsLines,
      trades: [],
      allEvaluatedTrades: [],
      activeSettings: settings,
      stats: {
        totalBoxes: labelBoxes.length,
        visibleBoxes: 0,
        lockedIndepPivots: allIndepPivots.filter((p) => p.fromBoxEdgeLock).length,
        totalTrades: 0,
        wins: 0,
        losses: 0,
        openTrades: 0,
        winRate: 0,
        netR: 0,
      },
    };
  }

  // 6. Trade Simulation (Active Chart Trades + Full 4-SL Unfiltered Dashboard Dataset)
  const bgMicroProximityPool =
    Boolean(settings.enableProximityRadar) &&
    (chartTf === '1m' || chartTf === '5m')
      ? backgroundBoxes.filter((b) => b.tf === '1m')
      : [];

  const promotedSimMap = new Map<string, FlagBoxItem>();
  for (const b of allPromotedBoxes) promotedSimMap.set(b.id, b);
  for (const b of bgMicroProximityPool) {
    if (!promotedSimMap.has(b.id)) promotedSimMap.set(b.id, b);
  }
  const promotedBoxesForSim = Array.from(promotedSimMap.values());

  const { activeTrades, allEvaluatedTrades } = simulateFlagProTrades({
    boxes: activeBoxes,
    promotedBoxes: promotedBoxesForSim,
    indepPivots: allIndepPivots,
    chartCandles,
    mtfCandles,
    historicalSegments,
    settings,
    pointSize: safePoint,
    pipSize,
    digits,
    limitStartTimeMs,
  });

  // 7. Smart Ultra-Clean Selection (`Recent Tail` + `Proximity` + `2 Reactions` + `IP Source Nodes`)
  const { visibleBoxes, proximityRadarCount, reactedRadarCount, ipSourceCount } =
    selectSmartVisibleBoxes({
      activeBoxes,
      promotedReactionBoxes: allPromotedBoxes,
      mouthBoxes,
      backgroundProximityPool: bgMicroProximityPool,
      chartCandles,
      chartTf,
      settings,
      pointSize: safePoint,
      pipSize,
      limitStartTimeMs,
      focusedBoxId,
    });

  // Ensure any newly promoted background proximity boxes get full reaction telemetry and Node Passports!
  const missingPassportBoxes = visibleBoxes.filter((b) => !b.passport);
  if (missingPassportBoxes.length > 0) {
    detectBoxStructuralReactions({
      activeBoxes: missingPassportBoxes,
      backgroundMicroBoxes: [],
      chartZigZag: reactionZigZag,
      chartCandles,
      chartTf,
      mtfCandles,
      settings,
      pointSize: safePoint,
      pipSize,
    });
    buildBoxPassportsAndChains({
      activeBoxes: missingPassportBoxes,
      allComputedBoxes,
      settings,
      digits,
    });
  }

  // Keep snapshot payload lean: retain boxes inside `limitStartTimeMs`, unmitigated boxes, and all `visibleBoxes`
  const visibleIdSet = new Set(visibleBoxes.map((b) => b.id));
  const seenRetainIds = new Set<string>();
  const combinedForRetention: FlagBoxItem[] = [];
  for (const b of [
    ...activeBoxes,
    ...allPromotedBoxes,
    ...visibleBoxes,
    ...promotedBoxesForSim.filter((x) => x.hasTradeEntered),
  ]) {
    if (!seenRetainIds.has(b.id)) {
      seenRetainIds.add(b.id);
      combinedForRetention.push(b);
    }
  }
  const retainedBoxes =
    limitStartTimeMs > 0
      ? combinedForRetention.filter(
          (b) =>
            b.t1Ms >= limitStartTimeMs ||
            !b.isMitigated ||
            visibleIdSet.has(b.id)
        )
      : combinedForRetention;

  const displayedIndepPivots = ipRegistry.getFilteredForDisplay();

  const tradeStats = summarizeTradeStats(activeTrades);

  return {
    symbol,
    chartTf,
    digits,
    pointSize: safePoint,
    pipSize,
    computedAtMs: Date.now(),
    minTimeMs: Math.max(firstChartTs, limitStartTimeMs || firstChartTs),
    maxTimeMs: latestChartTs,
    chartZigZag,
    boxes: retainedBoxes,
    visibleBoxes,
    independentPivots: displayedIndepPivots,
    rsLines,
    trades: activeTrades,
    allEvaluatedTrades,
    activeSettings: settings,
    stats: {
      totalBoxes: retainedBoxes.length,
      visibleBoxes: visibleBoxes.length,
      proximityRadarBoxes: proximityRadarCount,
      reactedRadarBoxes: reactedRadarCount,
      ipSourceBoxes: ipSourceCount,
      lockedIndepPivots: allIndepPivots.filter((p) => p.fromBoxEdgeLock).length,
      ...tradeStats,
    },
  };
}
