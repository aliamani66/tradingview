import { Candle, getTimeframeSeconds } from '../../types/chart';
import { explanationBoxesForSnapshot } from './nodeExplanation';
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
import {
  BoxGeometryWorkspace,
  DetectCacheMeta,
  detectTimeframeFlagBoxes,
  ExactPivotCacheEntry,
  LegGeometryCacheEntry,
} from './boxDetector';
import {
  applyForwardExtensionAndSwaps,
  MitigationBreakCacheEntry,
} from './boxExtension';
import {
  CandleRangeIndex,
  CandleRangeIndexCache,
  getOrRefreshPersistentRangeIndex,
} from './candleRangeIndex';
import {
  buildBoxPassportsAndChains,
  refreshBoxIdentitiesWithSwapGen,
} from './chainEngine';
import {
  assignDpLinks,
  computeEdgeBreakEvents,
  EdgeBreakCacheEntry,
} from './edgeBreakEngine';
import { detectEngulfEventsAndTagBoxes } from './engulfEngine';
import {
  finalizeBoxLabelsAndStyles,
  processOriginAndLSBoxes,
  processRSLinesAndTags,
  RoleWorkspace,
  RsBreakCacheEntry,
} from './flagNamingEngine';
import {
  type HtfLockHints,
  IndependentPivotRegistry,
  IpRegistrySnapshot,
} from './independentPivots';
import {
  assignMouthLinks,
  assignMouthReactionBoxes,
  getMouthCandidateTimeframes,
} from './mouthEngine';
import {
  buildNodeIdentity,
  formatNodeName,
  resolveCachedNodeIdentity,
} from './nodeIdentity';
import {
  detectBoxStructuralReactions,
  resetBoxReactionTelemetry,
  resolveIndepPivotSourceNodes,
} from './reactionEngine';
import { detectRtpLinksAndTagBoxes } from './rtpEngine';
import { attachScaleHierarchiesAndInnerReactions } from './scaleHierarchyEngine';
import { selectSmartVisibleBoxes } from './smartProximityEngine';
import { createChartExitCache, simulateFlagProTrades } from './tradeSimulator';
import { summarizeTradeStats } from './tradeStatsSummary';
import { collectZoneLockRequiredTfs } from './zoneLock';
import { stableBoxKey } from './nodeKey';
import {
  buildAlternatingPivots,
  createZigZagFractalCache,
  ZigZagFractalCache,
} from './zigzagEngine';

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
    rtpLines: [],
    engulfEvents: [],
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

export interface CachedZigZagEntry {
  cfgSig: string;
  len: number;
  firstTs: number;
  prevTs: number;
  prevHigh: number;
  prevLow: number;
  prevClose: number;
  lastTs: number;
  lastBarClosed: boolean;
  tailDep: boolean;
  lastHigh: number;
  lastLow: number;
  lastOpen: number;
  lastClose: number;
  pivots: ZigZagPivot[];
}

export interface CachedTfDetectEntry {
  tfLen: number;
  tfFirstTs: number;
  tfLastTs: number;
  tfLastBarClosed: boolean;
  tfLastHigh: number;
  tfLastLow: number;
  touchesFormingTfTail: boolean;
  maxSafeTfHigh: number;
  minSafeTfLow: number;
  chartFirstTs: number;
  chartLastTs: number;
  chartLastHigh: number;
  chartLastLow: number;
  validUntilChartFirstTs: number;
  maxSafeChartHigh: number;
  minSafeChartLow: number;
  boxes: FlagBoxItem[];
  incomingIpSnapshot: IpRegistrySnapshot;
  ipSnapshot: IpRegistrySnapshot;
}

/**
 * Per-segment incremental cache for sequential backtest walks (`mode: 'labels_only'`).
 * Reuses closed-prefix ZigZag pivots, HTF cascade detection, per-leg geometry, closed edge-break events,
 * closed mitigation timestamps, and refreshes `CandleRangeIndex` tail blocks in O(1)
 * while guaranteeing 100% bit-for-bit identical output vs uncached calls.
 */
export interface PipelineWalkCache {
  settingsRef: FlagProSettings | null;
  slidingCap?: boolean;
  cascadeTight?: boolean;
  fastSaturated?: boolean;
  zigzagByTf: Map<string, CachedZigZagEntry>;
  fractalByTf: Map<string, ZigZagFractalCache>;
  htfLockHints?: HtfLockHints;
  geometry?: BoxGeometryWorkspace;
  roles?: RoleWorkspace;
  rangeByTf: Map<string, CandleRangeIndex>;
  tfDetectByTf: Map<FlagProTimeframe, CachedTfDetectEntry>;
  legByKey: Map<number, LegGeometryCacheEntry>;
  exactPivotByKey: Map<number, ExactPivotCacheEntry>;
  edgeBreakByBox: Map<number, EdgeBreakCacheEntry>;
  rsBreakByBox: Map<number, RsBreakCacheEntry>;
  mitigationBgByBox: Map<number, MitigationBreakCacheEntry>;
  mitigationActByBox: Map<number, MitigationBreakCacheEntry>;
}

export function createPipelineWalkCache(geometryEnabled?: boolean, rolesEnabled?: boolean): PipelineWalkCache {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return {
    settingsRef: null,
    slidingCap: env?.FLAGPRO_SLIDING_CAP === '1',
    cascadeTight: env?.FLAGPRO_CASCADE_TIGHT === '1',
    fastSaturated: env?.FLAGPRO_FAST_SATURATED === '1',
    geometry: (geometryEnabled ?? (env?.FLAGPRO_GEOMETRY === '1')) ? new BoxGeometryWorkspace() : undefined,
    roles: (rolesEnabled ?? (env?.FLAGPRO_ROLES === '1')) ? new RoleWorkspace() : undefined,
    htfLockHints: env?.FLAGPRO_HTF_LOCK_HINTS === '1' ? new Map() : undefined,
    zigzagByTf: new Map<string, CachedZigZagEntry>(),
    fractalByTf: new Map<string, ZigZagFractalCache>(),
    rangeByTf: new Map<string, CandleRangeIndex>(),
    tfDetectByTf: new Map<FlagProTimeframe, CachedTfDetectEntry>(),
    legByKey: new Map<number, LegGeometryCacheEntry>(),
    exactPivotByKey: new Map<number, ExactPivotCacheEntry>(),
    edgeBreakByBox: new Map<number, EdgeBreakCacheEntry>(),
    rsBreakByBox: new Map<number, RsBreakCacheEntry>(),
    mitigationBgByBox: new Map<number, MitigationBreakCacheEntry>(),
    mitigationActByBox: new Map<number, MitigationBreakCacheEntry>(),
  };
}

function cloneDetectedBoxTemplates(src: FlagBoxItem[]): FlagBoxItem[] {
  const n = src.length;
  const out = new Array<FlagBoxItem>(n);
  for (let i = 0; i < n; i++) {
    const b = src[i];
    if (b._keyNy === undefined) stableBoxKey(b, 'ny_close');
    out[i] = {
      ...b,
      rsTags: b.rsTags.length > 0 ? [...b.rsTags] : [],
    };
  }
  return out;
}

function cloneRawZigZagPivots(src: ZigZagPivot[]): ZigZagPivot[] {
  const n = src.length;
  const out = new Array<ZigZagPivot>(n);
  for (let i = 0; i < n; i++) {
    const p = src[i];
    out[i] = {
      barIndex: p.barIndex,
      timestampMs: p.timestampMs,
      price: p.price,
      isHigh: p.isHigh,
      label: p.label,
      confirmed: p.confirmed,
    };
  }
  return out;
}

// A pane owns at most one raw pivot sequence per timeframe. Never store locked pivots.
interface ChartPivots {
  key: string;
  bars: Float64Array;
  pivots: ZigZagPivot[];
}

export function createChartCache() {
  return { pivots: new Map<FlagProTimeframe, ChartPivots>(), pivotHits: 0, exits: createChartExitCache() };
}
export type ChartCache = ReturnType<typeof createChartCache>;

function chartPivots(
  cache: ChartCache, tf: FlagProTimeframe, candles: Candle[], key: string,
  cfg: FlagProSettings['zigzag'], point: number, lastBarClosed: boolean,
) {
  const prev = cache.pivots.get(tf);
  const n = candles.length;
  const sameSize = prev && prev.bars.length === n * 4;
  const bars = sameSize ? prev.bars : new Float64Array(n * 4);
  let unchanged = sameSize && prev.key === key;
  // Both engines use time, wicks and the polarity of confirmed outside bars.
  // Compare values even when the feed mutates an array or corrects a middle candle in place.
  for (let i = 0; i < n; i++) {
    const c = candles[i], j = 4 * i;
    const polarity = i < n - 1 && c.close >= c.open ? 1 : 0;
    if (sameSize && bars[j] === c.timestamp && bars[j+1] === c.high &&
        bars[j+2] === c.low && bars[j+3] === polarity) continue;
    unchanged = false;
    bars[j] = c.timestamp;
    bars[j+1] = c.high;
    bars[j+2] = c.low;
    bars[j+3] = polarity;
  }
  if (unchanged && prev) {
    cache.pivotHits++;
    return cloneRawZigZagPivots(prev.pivots);
  }
  cache.pivots.delete(tf);
  const pivots = buildAlternatingPivots(candles, cfg, point, {lastBarClosed});
  cache.pivots.set(tf, {key, bars, pivots: cloneRawZigZagPivots(pivots)});
  return pivots;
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
  walkCache?: PipelineWalkCache;
  chartCache?: ChartCache;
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
    walkCache,
  } = params;
  const labelsOnly = mode === 'labels_only';
  const chartCache = !labelsOnly && !walkCache ? params.chartCache : undefined;
  const isFiveMinEntry = settings.entryTimeframe === '5m';
  const effMtfCandles: MtfCandleMap =
    isFiveMinEntry && mtfCandles['1m'] !== undefined
      ? (Object.fromEntries(
          Object.entries(mtfCandles).filter(([k]) => k !== '1m')
        ) as MtfCandleMap)
      : mtfCandles;
  const effHistSegments: MtfHistoricalSegmentsMap | undefined =
    isFiveMinEntry && historicalSegments && historicalSegments['1m'] !== undefined
      ? (Object.fromEntries(
          Object.entries(historicalSegments).filter(([k]) => k !== '1m')
        ) as MtfHistoricalSegmentsMap)
      : historicalSegments;
  const hasM5Fallback =
    isFiveMinEntry &&
    chartTf === '1m' &&
    Boolean(effMtfCandles['5m'] && effMtfCandles['5m']!.length >= 5);
  const simChartCandles = hasM5Fallback ? effMtfCandles['5m']! : chartCandles;
  const simChartTf = hasM5Fallback ? '5m' : chartTf;

  if (!settings.enabled || chartCandles.length < 5) {
    return emptyFlagProSnapshot(symbol, chartTf, settings);
  }

  const rangeCache: CandleRangeIndexCache = new Map<Candle[], CandleRangeIndex>();
  if (walkCache) {
    if (walkCache.settingsRef !== settings) {
      walkCache.settingsRef = settings;
      walkCache.zigzagByTf.clear();
      walkCache.fractalByTf.clear();
      walkCache.tfDetectByTf.clear();
      walkCache.legByKey.clear();
      walkCache.exactPivotByKey.clear();
      walkCache.edgeBreakByBox.clear();
      walkCache.rsBreakByBox.clear();
      walkCache.mitigationBgByBox.clear();
      walkCache.mitigationActByBox.clear();
      walkCache.geometry?.reset();
      walkCache.roles?.reset();
    }
    const indexBreaks = !!walkCache.geometry;
    const slidingCap = !!walkCache.slidingCap;
    getOrRefreshPersistentRangeIndex(`chart:${simChartTf}`, simChartCandles, walkCache.rangeByTf, rangeCache, indexBreaks, slidingCap);
    for (const tf of TF_TOP_DOWN_ORDER) {
      const arr = effMtfCandles[tf];
      if (arr && arr.length > 0 && !rangeCache.has(arr)) {
        getOrRefreshPersistentRangeIndex(`mtf:${tf}`, arr, walkCache.rangeByTf, rangeCache, indexBreaks, slidingCap);
      }
    }
  }
  const zzCfg = settings.zigzag;
  const zzCfgSig = walkCache || chartCache
    ? `${zzCfg.mode}|${zzCfg.depth}|${zzCfg.swingBars}|${zzCfg.backstep}|${zzCfg.deviationPoints}|${zzCfg.deviationPct}|${zzCfg.includeDevelopingLeg ? 1 : 0}|${pointSize}`
    : '';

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
    if (isFiveMinEntry && tf === '1m') continue;
    const cfg = settings.timeframes[tf];
    if (
      (cfg?.showBoxes || requiredLockTfs.has(tf)) &&
      cfg &&
      cfg.originIpSource !== 'auto_htf' &&
      cfg.originIpSource !== 'self' &&
      (!isFiveMinEntry || cfg.originIpSource !== '1m')
    ) {
      referencedIpTfs.add(cfg.originIpSource);
    }
  }

  const fastSaturated = Boolean(walkCache?.fastSaturated);
  const ipRegistry = new IndependentPivotRegistry(settings, safePoint, labelsOnly, walkCache?.htfLockHints, fastSaturated);
  const activeBoxes: FlagBoxItem[] = [];
  const backgroundBoxes: FlagBoxItem[] = [];
  const pivotsByTf: Partial<Record<FlagProTimeframe, ZigZagPivot[]>> = {};

  const chartSec = getTimeframeSeconds(simChartTf);
  const anyCheckedIndepPivot = TF_TOP_DOWN_ORDER.some(
    (t) => (!isFiveMinEntry || t !== '1m') && settings.timeframes[t]?.useAsIndepPivot
  );
  const ipSourceLookupActive =
    Boolean(settings.showIndepPivotSourceNodes) &&
    anyCheckedIndepPivot &&
    chartSec <= 14400;

  const isIntradayChartForMicroReactions =
    Boolean(settings.enableReactionRadar && settings.autoRevealM1Reactions) &&
    chartSec <= 3600;

  // Mouth: with a mouth parent every lower timeframe down to 1m (or 5m in 5m+ mode) is computed in the background
  const mouthCandidateTfs = new Set<FlagProTimeframe>(getMouthCandidateTimeframes(settings));

  // 1. Strict Top-Down MTF Cascade: 1W -> 1D -> 4h -> 1h -> 15m -> 5m -> 1m
  const canUseCascadeCache = Boolean(
    walkCache && labelsOnly && !effHistSegments && limitStartTimeMs === 0 && simChartCandles.length > 0
  );
  let cascadePrefixValid = canUseCascadeCache;
  let pendingIpSnapshot: IpRegistrySnapshot | null = null;
  const flushPendingIpSnapshot = () => {
    if (pendingIpSnapshot) {
      ipRegistry.restoreSnapshot(pendingIpSnapshot);
      pendingIpSnapshot = null;
    }
  };

  for (const tf of TF_TOP_DOWN_ORDER) {
    if (isFiveMinEntry && tf === '1m') continue;
    const tfCfg = settings.timeframes[tf];
    if (!tfCfg) continue;

    const isChartTf = tf === simChartTf;
    const isLockRequired = requiredLockTfs.has(tf);
    const isReferencedAsIp = referencedIpTfs.has(tf);
    const isMicroReactionCandidate =
      (isIntradayChartForMicroReactions &&
        ((!isFiveMinEntry && tf === '1m') || (chartSec >= 900 && tf === '5m'))) ||
      (ipSourceLookupActive &&
        ((!isFiveMinEntry && tf === '1m') || tf === '5m' || tf === '15m' || tf === '1h')) ||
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
      isChartTf &&
      simChartCandles.length > 0 &&
      (!effMtfCandles[tf] || effMtfCandles[tf]!.length < simChartCandles.length)
        ? simChartCandles
        : effMtfCandles[tf] && effMtfCandles[tf]!.length > 0
        ? effMtfCandles[tf]!
        : isChartTf
        ? simChartCandles
        : [];

    if (tfSeries.length < 5) continue;

    const tfLastBarClosed =
      lastBarClosed ||
      (replayTimeMs !== undefined &&
        replayTimeMs > 0 &&
        tfSeries[tfSeries.length - 1].timestamp + FLAGPRO_TF_SECONDS[tf] * 1000 <=
          replayTimeMs);

    let cachedZigZagPivots: ZigZagPivot[] | null = null;
    let pivots: ZigZagPivot[] | null = null;
    if (walkCache) {
      const n = tfSeries.length;
      const firstBar = tfSeries[0];
      const prevBar = n >= 2 ? tfSeries[n - 2] : firstBar;
      const lastBar = tfSeries[n - 1];
      const tailDep = tfLastBarClosed || Boolean(zzCfg.includeDevelopingLeg);
      const formingTailOnly = !tfLastBarClosed && Boolean(walkCache.cascadeTight);
      const cached = walkCache.zigzagByTf.get(tf);
      if (
        cached &&
        cached.cfgSig === zzCfgSig &&
        cached.len === n &&
        cached.firstTs === firstBar.timestamp &&
        cached.prevTs === prevBar.timestamp &&
        cached.prevHigh === prevBar.high &&
        cached.prevLow === prevBar.low &&
        cached.prevClose === prevBar.close &&
        cached.lastTs === lastBar.timestamp &&
        cached.lastBarClosed === tfLastBarClosed &&
        cached.tailDep === tailDep &&
        (!tailDep ||
          (cached.lastHigh === lastBar.high &&
            cached.lastLow === lastBar.low &&
            (formingTailOnly ||
              (cached.lastOpen === lastBar.open &&
                cached.lastClose === lastBar.close))))
      ) {
        cachedZigZagPivots = cached.pivots;
      } else {
        let fCache = walkCache.fractalByTf.get(tf);
        if (!fCache) {
          fCache = createZigZagFractalCache();
          walkCache.fractalByTf.set(tf, fCache);
        }
        const computed = buildAlternatingPivots(tfSeries, settings.zigzag, safePoint, {
          lastBarClosed: tfLastBarClosed,
          fractalCache: fCache,
        });
        walkCache.zigzagByTf.set(tf, {
          cfgSig: zzCfgSig,
          len: n,
          firstTs: firstBar.timestamp,
          prevTs: prevBar.timestamp,
          prevHigh: prevBar.high,
          prevLow: prevBar.low,
          prevClose: prevBar.close,
          lastTs: lastBar.timestamp,
          lastBarClosed: tfLastBarClosed,
          tailDep,
          lastHigh: lastBar.high,
          lastLow: lastBar.low,
          lastOpen: lastBar.open,
          lastClose: lastBar.close,
          pivots: cloneRawZigZagPivots(computed),
        });
        pivots = computed;
      }
    } else if (chartCache) {
      pivots = chartPivots(chartCache, tf, tfSeries,
        `${symbol}|${chartTf}|${zzCfgSig}|${tfLastBarClosed}`, zzCfg, safePoint, tfLastBarClosed);
    } else {
      pivots = buildAlternatingPivots(tfSeries, settings.zigzag, safePoint, {
        lastBarClosed: tfLastBarClosed,
      });
    }

    if (
      !tfCfg.showBoxes &&
      !isLockRequired &&
      !tfCfg.useAsIndepPivot &&
      !isReferencedAsIp &&
      !isMicroReactionCandidate
    ) {
      flushPendingIpSnapshot();
      cascadePrefixValid = false;
      const effPivots = pivots ?? cloneRawZigZagPivots(cachedZigZagPivots!);
      pivotsByTf[tf] = effPivots;
      ipRegistry.applyHtfLocksToLowerTimeframePivots(effPivots, tf, tfSeries);
      continue;
    }

    // Try O(1) Top-Down HTF cascade reuse when ZigZag & incoming IP state match
    if (canUseCascadeCache && !isChartTf && cachedZigZagPivots && walkCache) {
      const det = walkCache.tfDetectByTf.get(tf);
      if (det) {
        const incomingMatches = cascadePrefixValid
          ? true
          : ipRegistry.matchesSnapshot(det.incomingIpSnapshot);
        if (incomingMatches) {
          const tfLen = tfSeries.length;
          const tfLastBar = tfSeries[tfLen - 1];
          const cLen = simChartCandles.length;
          const c0Ts = simChartCandles[0].timestamp;
          const cLast = simChartCandles[cLen - 1];
          let ok =
            det.tfLen === tfLen &&
            det.tfFirstTs === tfSeries[0].timestamp &&
            det.tfLastTs === tfLastBar.timestamp &&
            det.tfLastBarClosed === tfLastBarClosed &&
            tfLastBar.high <= det.maxSafeTfHigh &&
            tfLastBar.low >= det.minSafeTfLow &&
            (!det.touchesFormingTfTail ||
              (tfLastBar.high === det.tfLastHigh && tfLastBar.low === det.tfLastLow)) &&
            c0Ts >= det.chartFirstTs &&
            c0Ts < det.validUntilChartFirstTs &&
            cLast.timestamp >= det.chartLastTs;

          if (ok) {
            if (cLast.timestamp === det.chartLastTs) {
              ok = cLast.high === det.chartLastHigh && cLast.low === det.chartLastLow;
            } else {
              let walked = 0;
              for (let k = cLen - 1; k >= 0 && simChartCandles[k].timestamp > det.chartLastTs; k--) {
                walked++;
                if (
                  walked > 32 ||
                  simChartCandles[k].high > det.maxSafeChartHigh ||
                  simChartCandles[k].low < det.minSafeChartLow
                ) {
                  ok = false;
                  break;
                }
              }
            }
          }

          if (ok) {
            pivotsByTf[tf] = cachedZigZagPivots;
            pendingIpSnapshot = det.ipSnapshot;
            cascadePrefixValid = true;
            const clonedBoxes = cloneDetectedBoxTemplates(det.boxes);
            if (tfCfg.showBoxes || isLockRequired) {
              for (let i = 0; i < clonedBoxes.length; i++) activeBoxes.push(clonedBoxes[i]);
            } else {
              for (let i = 0; i < clonedBoxes.length; i++) backgroundBoxes.push(clonedBoxes[i]);
            }
            continue;
          }
        }
      }
    }

    flushPendingIpSnapshot();
    cascadePrefixValid = false;
    const effPivots = pivots ?? cloneRawZigZagPivots(cachedZigZagPivots!);
    pivotsByTf[tf] = effPivots;

    const histSegs = effHistSegments?.[tf];
    let tfBoxesCombined: FlagBoxItem[];
    if (histSegs && histSegs.length > 0) {
      tfBoxesCombined = [];
      const seenEdgeKeys = new Set<string>();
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
          chartCandles: simChartCandles,
          chartTf: simChartTf,
          settings,
          ipRegistry,
          pointSize: safePoint,
          limitStartTimeMs,
          forceRegisterBoxEdgesAsIp: isReferencedAsIp,
          segmentIdx: sIdx,
          rangeCache,
        });
        for (const sb of segBoxes) {
          const edgeKey = `${sb.topPivotTimeMs}_${sb.bottomPivotTimeMs}`;
          if (!seenEdgeKeys.has(edgeKey)) {
            seenEdgeKeys.add(edgeKey);
            tfBoxesCombined.push(sb);
          }
        }
      }

      const tfBoxes = detectTimeframeFlagBoxes({
        tf,
        pivots: effPivots,
        tfCandles: tfSeries,
        chartCandles: simChartCandles,
        chartTf: simChartTf,
        settings,
        ipRegistry,
        pointSize: safePoint,
        limitStartTimeMs,
        forceRegisterBoxEdgesAsIp: isReferencedAsIp,
        rangeCache,
      });

      for (const tb of tfBoxes) {
        const edgeKey = `${tb.topPivotTimeMs}_${tb.bottomPivotTimeMs}`;
        if (!seenEdgeKeys.has(edgeKey)) {
          seenEdgeKeys.add(edgeKey);
          tfBoxesCombined.push(tb);
        }
      }
    } else if (canUseCascadeCache && !isChartTf && walkCache) {
      const incomingIpSnapshot = ipRegistry.exportSnapshot();
      const cacheMeta: DetectCacheMeta = {
        cacheable: true,
        validUntilChartFirstTs: Number.POSITIVE_INFINITY,
        maxSafeChartHigh: Number.POSITIVE_INFINITY,
        minSafeChartLow: Number.NEGATIVE_INFINITY,
        maxSafeTfHigh: Number.POSITIVE_INFINITY,
        minSafeTfLow: Number.NEGATIVE_INFINITY,
        touchesFormingTfTail: false,
      };
      tfBoxesCombined = detectTimeframeFlagBoxes({
        tf,
        pivots: effPivots,
        tfCandles: tfSeries,
        chartCandles: simChartCandles,
        chartTf: simChartTf,
        settings,
        ipRegistry,
        pointSize: safePoint,
        limitStartTimeMs,
        forceRegisterBoxEdgesAsIp: isReferencedAsIp,
        rangeCache,
        cacheMeta,
        cascadeTight: walkCache.cascadeTight,
        legCache: walkCache.legByKey,
        geometry: walkCache.geometry,
        exactPivotCache: walkCache.exactPivotByKey,
      });
      if (cacheMeta.cacheable) {
        const tfLen = tfSeries.length;
        const tfLastBar = tfSeries[tfLen - 1];
        const cLast = simChartCandles[simChartCandles.length - 1];
        walkCache.tfDetectByTf.set(tf, {
          tfLen,
          tfFirstTs: tfSeries[0].timestamp,
          tfLastTs: tfLastBar.timestamp,
          tfLastBarClosed,
          tfLastHigh: tfLastBar.high,
          tfLastLow: tfLastBar.low,
          touchesFormingTfTail: cacheMeta.touchesFormingTfTail,
          maxSafeTfHigh: cacheMeta.maxSafeTfHigh,
          minSafeTfLow: cacheMeta.minSafeTfLow,
          chartFirstTs: simChartCandles[0].timestamp,
          chartLastTs: cLast.timestamp,
          chartLastHigh: cLast.high,
          chartLastLow: cLast.low,
          validUntilChartFirstTs: cacheMeta.validUntilChartFirstTs,
          maxSafeChartHigh: cacheMeta.maxSafeChartHigh,
          minSafeChartLow: cacheMeta.minSafeChartLow,
          boxes: cloneDetectedBoxTemplates(tfBoxesCombined),
          incomingIpSnapshot,
          ipSnapshot: ipRegistry.exportSnapshot(),
        });
      } else {
        walkCache.tfDetectByTf.delete(tf);
      }
    } else {
      tfBoxesCombined = detectTimeframeFlagBoxes({
        tf,
        pivots: effPivots,
        tfCandles: tfSeries,
        chartCandles: simChartCandles,
        chartTf: simChartTf,
        settings,
        ipRegistry,
        pointSize: safePoint,
        limitStartTimeMs,
        forceRegisterBoxEdgesAsIp: isReferencedAsIp,
        rangeCache,
        legCache: walkCache && limitStartTimeMs === 0 ? walkCache.legByKey : undefined,
        geometry: walkCache?.geometry,
        exactPivotCache: walkCache && limitStartTimeMs === 0 ? walkCache.exactPivotByKey : undefined,
      });
    }

    if (tfCfg.showBoxes || isLockRequired) {
      for (let i = 0; i < tfBoxesCombined.length; i++) activeBoxes.push(tfBoxesCombined[i]);
    } else {
      for (let i = 0; i < tfBoxesCombined.length; i++) backgroundBoxes.push(tfBoxesCombined[i]);
    }
  }
  flushPendingIpSnapshot();

  let chartZigZag: ZigZagPivot[] = [];
  if (!labelsOnly && settings.showChartZigZag) {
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
    roleWorkspace: walkCache?.roles,
    fastSaturated,
  });

  if (backgroundBoxes.length > 0) {
    processOriginAndLSBoxes({
      boxes: backgroundBoxes,
      indepPivots: allIndepPivots,
      settings,
      roleWorkspace: walkCache?.roles,
      fastSaturated,
    });
  }

  // 2.5. Edge-break events (spec 6.3) over every computed box (the parent is usually a background H4),
  // then DP — before either finalize call, so the role filter, colours and names include it.
  // `edgeBreakEvents` also feeds the mouth node.
  const edgeBreakBoxes =
    backgroundBoxes.length > 0 ? [...activeBoxes, ...backgroundBoxes] : activeBoxes;
  const edgeBreakEvents = computeEdgeBreakEvents({
    boxes: edgeBreakBoxes,
    chartCandles: simChartCandles,
    chartTf: simChartTf,
    mtfCandles: effMtfCandles,
    settings,
    rangeCache,
    edgeBreakCache: walkCache?.edgeBreakByBox,
    edgeSlotCache: walkCache?.geometry?.edgeSlots,
  });
  assignDpLinks({
    events: edgeBreakEvents,
    boxes: edgeBreakBoxes,
    settings,
    dpWorkspace: walkCache?.roles?.dp,
  });

  // Also resolve mitigation & naming on background HTF boxes (e.g. H4 when `showBoxes` is off)
  // so Fractal Multi-Timeframe Nesting Chains (`H4 ⊃ H1 ⊃ M5`) remain 100% aware of live parent HTF zones!
  if (backgroundBoxes.length > 0) {
    applyForwardExtensionAndSwaps({
      boxes: backgroundBoxes,
      chartCandles: simChartCandles,
      chartTf: simChartTf,
      mtfCandles: effMtfCandles,
      historicalSegments: effHistSegments,
      settings,
      pipSize,
      skipSwaps: true,
      rangeCache,
      mitigationCache: walkCache?.mitigationBgByBox,
    });
    if (!labelsOnly) {
      finalizeBoxLabelsAndStyles(backgroundBoxes, settings, walkCache?.roles?.identityCache);
    }
  }

  // 3. RS Origin Lines & RS Breakout Tags
  const rsLines = processRSLinesAndTags({
    boxes: activeBoxes,
    chartCandles: simChartCandles,
    mtfCandles: effMtfCandles,
    settings,
    rangeCache,
    skipOriginLines: labelsOnly,
    rsBreakCache: walkCache?.rsBreakByBox,
    roleWorkspace: walkCache?.roles,
    fastSaturated,
  });

  // 4. Forward Mitigation Extension & Universal Swap Engine
  applyForwardExtensionAndSwaps({
    boxes: activeBoxes,
    chartCandles: simChartCandles,
    chartTf: simChartTf,
    mtfCandles: effMtfCandles,
    historicalSegments: effHistSegments,
    settings,
    pipSize,
    rangeCache,
    mitigationCache: walkCache?.mitigationActByBox,
    swapWorkspace: walkCache?.geometry?.swaps,
    fastSaturated,
  });

  // 5. Final Role Naming (`Origin`, `LS`, `RS`, `Swap`, `Flag`) + Per-TF `visibleRoles` Check
  finalizeBoxLabelsAndStyles(activeBoxes, settings, walkCache?.roles?.identityCache);

  // 5.4. Mouth (spec 6.4): the node straddling each broken edge at the break; names are rebuilt here,
  // before the passports. Mouth boxes that only exist in the background are promoted so they get passports.
  const mouthBoxes = assignMouthLinks({
    events: edgeBreakEvents,
    boxes: edgeBreakBoxes,
    settings,
    mouthWorkspace: walkCache?.roles?.mouth,
    identityCache: walkCache?.roles?.identityCache,
  });

  const mouthRxBoxes = assignMouthReactionBoxes({
    mouthBoxes,
    allBoxes: edgeBreakBoxes,
    settings,
  });
  if (mouthRxBoxes.length > 0) {
    const idCache = walkCache?.roles?.identityCache;
    for (let i = 0; i < mouthRxBoxes.length; i++) {
      const b = mouthRxBoxes[i];
      if (b.rsTags.length > 0 && b.rsTags.includes('FTR')) continue;
      const gen = b.identity?.swapGeneration ?? 0;
      if (idCache) {
        const tpl = resolveCachedNodeIdentity(b, settings, gen, idCache);
        b.identity = tpl.identity;
        b.nodeTypeKey = tpl.nodeTypeKey;
        b.displayLabel = tpl.displayLabel;
      } else {
        const identity = buildNodeIdentity(b, settings, gen);
        b.identity = identity;
        b.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
        b.displayLabel = formatNodeName(identity, {
          showRefTf: settings.showOriginSourceTag,
          separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
        });
      }
    }
  }

  // 5.45. Return to Pivot (`RTP`) detection on confirmed boxes (both chart and backtest)
  const rtpLines = detectRtpLinksAndTagBoxes({
    boxes: edgeBreakBoxes,
    pivotsByTf,
    mtfCandles: effMtfCandles,
    chartCandles: simChartCandles,
    settings,
    latestTimeMs: latestChartTs,
  });
  if (rtpLines.length > 0) {
    const idCache = walkCache?.roles?.identityCache;
    for (let i = 0; i < edgeBreakBoxes.length; i++) {
      const b = edgeBreakBoxes[i];
      if (!b.rtpLink) continue;
      if (b.rsTags.length > 0 && b.rsTags.includes('FTR')) continue;
      const gen = b.identity?.swapGeneration ?? 0;
      if (idCache) {
        const tpl = resolveCachedNodeIdentity(b, settings, gen, idCache);
        b.identity = tpl.identity;
        b.nodeTypeKey = tpl.nodeTypeKey;
        b.displayLabel = tpl.displayLabel;
      } else {
        const identity = buildNodeIdentity(b, settings, gen);
        b.identity = identity;
        b.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
        b.displayLabel = formatNodeName(identity, {
          showRefTf: settings.showOriginSourceTag,
          separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
        });
      }
    }
  }

  // 5.46. Engulf (`ENG` / `Pure ENG`) detection on non-swap mitigated boxes (both chart and backtest)
  const engulfEvents = detectEngulfEventsAndTagBoxes({
    boxes: edgeBreakBoxes,
    mtfCandles: effMtfCandles,
    chartCandles: simChartCandles,
    settings,
    pipSize,
    latestTimeMs: latestChartTs,
  });
  if (engulfEvents.length > 0) {
    const idCache = walkCache?.roles?.identityCache;
    for (let i = 0; i < edgeBreakBoxes.length; i++) {
      const b = edgeBreakBoxes[i];
      if (!b.createdFromEngulf) continue;
      if (b.rsTags.length > 0 && b.rsTags.includes('FTR')) continue;
      const gen = b.identity?.swapGeneration ?? 0;
      if (idCache) {
        const tpl = resolveCachedNodeIdentity(b, settings, gen, idCache);
        b.identity = tpl.identity;
        b.nodeTypeKey = tpl.nodeTypeKey;
        b.displayLabel = tpl.displayLabel;
      } else {
        const identity = buildNodeIdentity(b, settings, gen);
        b.identity = identity;
        b.nodeTypeKey = formatNodeName(identity, { showRefTf: true });
        b.displayLabel = formatNodeName(identity, {
          showRefTf: settings.showOriginSourceTag,
          separator: settings.labelFormat === 'full_chain' ? ' > ' : '/',
        });
      }
    }
  }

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
        chartCandles: simChartCandles,
        chartTf: simChartTf,
        mtfCandles: effMtfCandles,
        settings,
        pointSize: safePoint,
        pipSize,
      });

  // 5.6. General ZigZag Pivot Reaction Radar (`HH / LH / HL / LL`)
  const reactionZigZag = labelsOnly
    ? []
    : chartZigZag.length >= 2
      ? chartZigZag
      : (TF_TOP_DOWN_ORDER as string[]).includes(simChartTf) &&
        (pivotsByTf[simChartTf as FlagProTimeframe]?.length ?? 0) >= 2
      ? pivotsByTf[simChartTf as FlagProTimeframe]!
      : buildAlternatingPivots(simChartCandles, settings.zigzag, safePoint, { lastBarClosed });

  const microReactionPool = isIntradayChartForMicroReactions
    ? backgroundBoxes.filter((b) => (!isFiveMinEntry && b.tf === '1m') || b.tf === '5m')
    : [];

  const promotedReactionBoxes = labelsOnly
    ? []
    : detectBoxStructuralReactions({
        activeBoxes,
        extraTrackedBoxes: [...mouthBoxes, ...promotedIpSourceBoxes],
        backgroundMicroBoxes: microReactionPool,
        chartZigZag: reactionZigZag,
        chartCandles: simChartCandles,
        chartTf: simChartTf,
        mtfCandles: effMtfCandles,
        settings,
        pointSize: safePoint,
        pipSize,
      });

  if (labelsOnly) {
    // Promoted boxes in labelsOnly are strictly mouthBoxes not already in activeBoxes
    const activeSet = mouthBoxes.length > 0 ? new Set<FlagBoxItem>(activeBoxes) : null;
    const labelBoxes: FlagBoxItem[] = [...activeBoxes];
    if (activeSet) {
      for (let i = 0; i < mouthBoxes.length; i++) {
        const b = mouthBoxes[i];
        if (!activeSet.has(b)) {
          activeSet.add(b);
          labelBoxes.push(b);
        }
      }
    }
    const swaps: FlagBoxItem[] = [];
    for (let i = 0; i < labelBoxes.length; i++) {
      const b = labelBoxes[i];
      if (b.isSwap && b.swapParentBoxId) swaps.push(b);
    }
    if (swaps.length > 0) {
      refreshBoxIdentitiesWithSwapGen({
        activeBoxes: swaps,
        allComputedBoxes: edgeBreakBoxes,
        settings,
        primaryPool: labelBoxes,
        identityCache: walkCache?.roles?.identityCache,
      });
    }
    return {
      symbol,
      chartTf,
      digits,
      pointSize: safePoint,
      pipSize,
      computedAtMs: 0,
      minTimeMs: Math.max(firstChartTs, limitStartTimeMs || firstChartTs),
      maxTimeMs: latestChartTs,
      chartZigZag,
      boxes: labelBoxes,
      visibleBoxes: [],
      independentPivots: [],
      allIndepPivots,
      rsLines,
      rtpLines,
      engulfEvents,
      trades: [],
      allEvaluatedTrades: [],
      activeSettings: settings,
      stats: {
        totalBoxes: labelBoxes.length,
        visibleBoxes: 0,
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
  attachScaleHierarchiesAndInnerReactions({
    allBoxes: allComputedBoxes,
    settings,
    asOfTimeMs: latestChartTs,
  });
  buildBoxPassportsAndChains({
    activeBoxes: [...activeBoxes, ...allPromotedBoxes],
    allComputedBoxes,
    settings,
    digits,
  });

  // 6. Trade Simulation (Active Chart Trades + Full 4-SL Unfiltered Dashboard Dataset)
  const bgMicroProximityPool =
    !isFiveMinEntry &&
    Boolean(settings.enableProximityRadar) &&
    (simChartTf === '1m' || simChartTf === '5m')
      ? backgroundBoxes.filter((b) => b.tf === '1m')
      : [];

  const promotedSimMap = new Map<string, FlagBoxItem>();
  for (const b of allPromotedBoxes) promotedSimMap.set(b.id, b);
  for (const b of bgMicroProximityPool) {
    if (!promotedSimMap.has(b.id)) promotedSimMap.set(b.id, b);
  }
  const promotedBoxesForSim = Array.from(promotedSimMap.values());

  const { activeTrades, allEvaluatedTrades } = simulateFlagProTrades({
    exitCache: chartCache?.exits,
    boxes: activeBoxes,
    promotedBoxes: promotedBoxesForSim,
    indepPivots: allIndepPivots,
    chartCandles: simChartCandles,
    mtfCandles: effMtfCandles,
    historicalSegments: effHistSegments,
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

  // Keep snapshot payload lean: retain boxes inside `limitStartTimeMs`, unmitigated boxes, all `visibleBoxes`,
  // and causal-chain ancestors so "نمایش زنجیره" can render mitigated/background lineage nodes cleanly.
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
  const causalAncestorIdSet = new Set<string>();
  for (const b of combinedForRetention) {
    const chainIds = b.passport?.causalChainBoxIds;
    if (chainIds) {
      for (const cid of chainIds) causalAncestorIdSet.add(cid);
    }
    const branches = b.passport?.swapChainBranches;
    if (branches) {
      for (const br of branches) {
        for (const cid of br.boxIds) causalAncestorIdSet.add(cid);
      }
    }
  }
  if (causalAncestorIdSet.size > 0) {
    const missingCausalBoxes: FlagBoxItem[] = [];
    let allComputedById: Map<string, FlagBoxItem> | null = null;
    for (const cid of causalAncestorIdSet) {
      if (seenRetainIds.has(cid)) continue;
      if (!allComputedById) {
        allComputedById = new Map<string, FlagBoxItem>();
        for (const cb of allComputedBoxes) allComputedById.set(cb.id, cb);
      }
      const found = allComputedById.get(cid);
      if (!found) continue;
      seenRetainIds.add(cid);
      combinedForRetention.push(found);
      if (!found.passport) missingCausalBoxes.push(found);
    }
    if (missingCausalBoxes.length > 0) {
      const needStyle = missingCausalBoxes.filter((b) => !b.displayLabel);
      if (needStyle.length > 0) {
        finalizeBoxLabelsAndStyles(needStyle, settings, walkCache?.roles?.identityCache);
      }
      buildBoxPassportsAndChains({
        activeBoxes: missingCausalBoxes,
        allComputedBoxes,
        settings,
        digits,
      });
    }
  }
  const retainedBoxes =
    limitStartTimeMs > 0
      ? combinedForRetention.filter(
          (b) =>
            b.t1Ms >= limitStartTimeMs ||
            !b.isMitigated ||
            visibleIdSet.has(b.id) ||
            causalAncestorIdSet.has(b.id)
        )
      : combinedForRetention;

  const displayedIndepPivots = ipRegistry.getFilteredForDisplay();
  const explanationBoxes = explanationBoxesForSnapshot(retainedBoxes, allComputedBoxes);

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
    ...(explanationBoxes?.length ? { explanationBoxes } : {}),
    visibleBoxes,
    independentPivots: displayedIndepPivots,
    rsLines,
    rtpLines,
    engulfEvents,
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
