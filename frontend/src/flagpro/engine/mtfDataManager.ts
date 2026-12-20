import { api } from '../../services/api';
import { sliceCandlesAtReplayTime } from '../../services/replayEngine';
import {
  Candle,
  getTimeframeSeconds,
  LiveTick,
  ReplayState,
  Timeframe,
} from '../../types/chart';
import {
  FLAGPRO_TF_SECONDS,
  FlagProSettings,
  FlagProTimeframe,
  MtfCandleMap,
  MtfHistoricalSegmentsMap,
  TF_TOP_DOWN_ORDER,
} from '../types';
import { bucketStartMs } from '../backtest/htfBuilder';
import { getMouthCandidateTimeframes } from './mouthEngine';
import {
  computeLiveProximityMetrics,
  findUnmitigatedHistoricalFrontierCenters,
} from './smartProximityEngine';
import { collectZoneLockRequiredTfs } from './zoneLock';

interface CacheEntry {
  candles: Candle[];
  fetchedAtMs: number;
  limit: number;
}

const mtfCache = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, Promise<Candle[]>>();

// Long-lived cache for historical swing windows (historical past bars don't mutate!)
const histWindowCache = new Map<string, { candles: Candle[]; fetchedAtMs: number }>();
const inflightWindowRequests = new Map<string, Promise<Candle[]>>();

const CACHE_TTL_MS = 20_000;
const HIST_WINDOW_TTL_MS = 300_000; // 5 minutes
const REPLAY_CACHE_TTL_MS = 3_600_000; // 1 hour (past replay data never mutates)

function getCacheKey(symbol: string, tf: string): string {
  return `${symbol.toUpperCase()}__${tf}`;
}

function getDefaultBarLimit(
  tf: FlagProTimeframe,
  daysBack: number,
  proximityRadarEnabled: boolean,
  ipSourceResolutionEnabled = false
): number {
  const sec = FLAGPRO_TF_SECONDS[tf] || 900;

  // Lean, high-speed bar limits keeping main-thread execution fast while covering multi-day M1..HTF structure
  let baseLimit = 1500;
  switch (tf) {
    case '1W':
      baseLimit = 300;
      break;
    case '1D':
      baseLimit = 600;
      break;
    case '4h':
      baseLimit = 1200;
      break;
    case '1h':
      baseLimit = 1800;
      break;
    case '15m':
      baseLimit = 2500;
      break;
    case '5m':
      baseLimit = 3500;
      break;
    case '1m':
      baseLimit = ipSourceResolutionEnabled ? 4500 : 3500;
      break;
  }

  if (daysBack > 0 && !proximityRadarEnabled) {
    const needed = Math.ceil((daysBack * 86400) / sec) + 300;
    return Math.max(600, Math.min(5000, needed));
  }

  if (daysBack > 0) {
    const needed = Math.ceil((daysBack * 86400) / sec) + 300;
    return Math.min(5000, Math.max(baseLimit, needed));
  }

  return baseLimit;
}

// NY-close bucket boundaries for 4h+ timeframes (parity with backend resample);
// smaller timeframes stay on epoch buckets.
function tfBucketStartMs(tsMs: number, tf: string): number {
  const tfMs = getTimeframeSeconds(tf) * 1000;
  if (!tfMs || tfMs < 4 * 3_600_000) return Math.floor(tsMs / tfMs) * tfMs;
  return bucketStartMs(tsMs, tf as FlagProTimeframe, 'ny_close');
}

/**
 * Resamples lower-timeframe candles into higher-timeframe candles when API data isn't needed
 * or to synthesize live/replay forming bars without look-ahead bias.
 */
export function resampleCandles(src: Candle[], targetTf: string): Candle[] {
  if (src.length === 0) return [];
  const tfMs = getTimeframeSeconds(targetTf) * 1000;
  if (tfMs <= 0) return src;

  const out: Candle[] = [];
  let curBucketStart = -1;
  let cur: Candle | null = null;

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const bucket = tfBucketStartMs(c.timestamp, targetTf);
    if (bucket !== curBucketStart || !cur) {
      if (cur) out.push(cur);
      curBucketStart = bucket;
      cur = {
        timestamp: bucket,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume || 0,
        spread: c.spread,
      };
    } else {
      if (c.high > cur.high) cur.high = c.high;
      if (c.low < cur.low) cur.low = c.low;
      cur.close = c.close;
      cur.volume += c.volume || 0;
      if (c.spread !== undefined) cur.spread = c.spread;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Merges a live websocket tick onto the tail of a timeframe's candle array.
 */
export function mergeLiveTickIntoTfCandles(
  candles: Candle[],
  tf: string,
  liveTick: LiveTick | null,
  symbol: string
): Candle[] {
  if (!liveTick || liveTick.symbol !== symbol || candles.length === 0) {
    return candles;
  }
  const price = liveTick.bid;
  if (!Number.isFinite(price) || price <= 0) return candles;

  const tfMs = getTimeframeSeconds(tf) * 1000;
  const tickMs = liveTick.server_time_ms || Date.now();
  const bucketMs = tfBucketStartMs(tickMs, tf);
  const last = candles[candles.length - 1];

  if (bucketMs === last.timestamp) {
    if (
      price === last.close &&
      price <= last.high &&
      price >= last.low
    ) {
      return candles;
    }
    const updatedLast: Candle = {
      ...last,
      high: Math.max(last.high, price),
      low: Math.min(last.low, price),
      close: price,
      spread: liveTick.spread_points ?? last.spread,
    };
    const copy = candles.slice(0, -1);
    copy.push(updatedLast);
    return copy;
  } else if (bucketMs > last.timestamp) {
    const copy = candles.slice();
    copy.push({
      timestamp: bucketMs,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 1,
      spread: liveTick.spread_points ?? last.spread,
    });
    return copy;
  }
  return candles;
}

/**
 * Prepends deep historical cached candles (`deepHistory`) before `liveChartSeries`
 * so even when `chartCandles` only loaded 1,500 bars on `1m` or `5m`, FlagPro sees 10,000 bars!
 */
function mergeDeepPrefixWithChartCandles(
  deepHistory: Candle[],
  liveChartSeries: Candle[]
): Candle[] {
  if (deepHistory.length === 0) return liveChartSeries;
  if (liveChartSeries.length === 0) return deepHistory;

  const firstChartTs = liveChartSeries[0].timestamp;
  if (deepHistory[0].timestamp >= firstChartTs) {
    return liveChartSeries;
  }

  const prefix: Candle[] = [];
  for (let i = 0; i < deepHistory.length; i++) {
    if (deepHistory[i].timestamp < firstChartTs) {
      prefix.push(deepHistory[i]);
    } else {
      break;
    }
  }
  return prefix.length > 0 ? [...prefix, ...liveChartSeries] : liveChartSeries;
}

/**
 * Fetches & caches raw candles for a single `(symbol, tf)` pair.
 */
export async function fetchTfCandlesCached(
  symbol: string,
  tf: FlagProTimeframe,
  daysBack: number,
  proximityRadarEnabled = true,
  forceRefresh = false,
  ipSourceResolutionEnabled = true,
  ttlMs = CACHE_TTL_MS
): Promise<Candle[]> {
  const key = getCacheKey(symbol, tf);
  const limit = getDefaultBarLimit(
    tf,
    daysBack,
    proximityRadarEnabled,
    ipSourceResolutionEnabled
  );
  const now = Date.now();
  const hit = mtfCache.get(key);

  if (
    !forceRefresh &&
    hit &&
    now - hit.fetchedAtMs < ttlMs &&
    hit.limit >= limit &&
    hit.candles.length > 0
  ) {
    return hit.candles;
  }

  const inflightKey = `${key}__${limit}`;
  const existingReq = inflightRequests.get(inflightKey);
  if (existingReq) return existingReq;

  const req = api
    .getCandles(symbol, tf as Timeframe, limit)
    .then((res) => {
      const list = Array.isArray(res?.candles) ? res.candles : [];
      mtfCache.set(key, {
        candles: list,
        fetchedAtMs: Date.now(),
        limit,
      });
      inflightRequests.delete(inflightKey);
      return list;
    })
    .catch(() => {
      inflightRequests.delete(inflightKey);
      return hit?.candles ?? [];
    });

  inflightRequests.set(inflightKey, req);
  return req;
}

/**
 * Fetches & caches a surgical historical window around `centerTs` (e.g. an unmitigated `1m` or `5m`
 * swing leg from weeks ago that live price is currently approaching!).
 */
async function fetchHistoricalWindowCached(
  symbol: string,
  tf: FlagProTimeframe,
  centerTs: number,
  beforeBars = 850,
  afterBars = 850,
  ttlMs = HIST_WINDOW_TTL_MS
): Promise<Candle[]> {
  // Quantize centerTs to 1-hour grid so live tick jitter hits memory cache in 0ms
  const quantizedTs = Math.round(centerTs / 3_600_000) * 3_600_000;
  const key = `${symbol.toUpperCase()}__${tf}__WIN__${quantizedTs}`;
  const now = Date.now();
  const cached = histWindowCache.get(key);

  if (cached && now - cached.fetchedAtMs < ttlMs && cached.candles.length > 0) {
    return cached.candles;
  }

  const existing = inflightWindowRequests.get(key);
  if (existing) return existing;

  const req = api
    .getCandlesWindow(symbol, tf as Timeframe, quantizedTs, beforeBars, afterBars)
    .then((res) => {
      const list = Array.isArray(res?.candles) ? res.candles : [];
      histWindowCache.set(key, {
        candles: list,
        fetchedAtMs: Date.now(),
      });
      inflightWindowRequests.delete(key);
      return list;
    })
    .catch(() => {
      inflightWindowRequests.delete(key);
      return cached?.candles ?? [];
    });

  inflightWindowRequests.set(key, req);
  return req;
}

/**
 * Determines which timeframes must be loaded based on:
 * 1. `showBoxes === true`
 * 2. `useAsIndepPivot === true`
 * 3. Explicit `originIpSource`
 * 4. Lightweight `15m` Price-Corridor Scout when `1m` or `5m` Proximity Radar is active!
 */
export function getRequiredTimeframes(
  settings: FlagProSettings,
  chartTf: string
): FlagProTimeframe[] {
  const needed = new Set<FlagProTimeframe>();
  const requiredLockTfs = new Set(collectZoneLockRequiredTfs(settings.zoneLock));

  for (const tf of TF_TOP_DOWN_ORDER) {
    const cfg = settings.timeframes[tf];
    if (!cfg) continue;
    if (cfg.showBoxes || cfg.useAsIndepPivot || requiredLockTfs.has(tf)) {
      needed.add(tf);
    }
    if (
      (cfg.showBoxes || requiredLockTfs.has(tf)) &&
      cfg.originIpSource !== 'auto_htf' &&
      cfg.originIpSource !== 'self'
    ) {
      needed.add(cfg.originIpSource);
    }
  }

  if ((TF_TOP_DOWN_ORDER as string[]).includes(chartTf)) {
    const cTf = chartTf as FlagProTimeframe;
    if (settings.showChartZigZag) {
      needed.add(cTf);
    }
  }

  // Mouth: a timeframe with `پیوت مستقل` + `دهانه` needs every lower timeframe down to `1m` to find its mouth
  for (const tf of getMouthCandidateTimeframes(settings)) needed.add(tf);

  const chartSec = getTimeframeSeconds(chartTf);
  const anyCheckedIndepPivot = TF_TOP_DOWN_ORDER.some(
    (tf) => settings.timeframes[tf]?.useAsIndepPivot
  );

  const isFiveMinEntry = settings.entryTimeframe === '5m';
  // When any timeframe has `پیوت مستقل` checked + `showIndepPivotSourceNodes` is ON,
  // auto-load lower timeframes all the way down to `1m` (or `5m` in 5m+ mode) so we can reveal which node each IP reacted to!
  if (
    anyCheckedIndepPivot &&
    settings.showIndepPivotSourceNodes &&
    chartSec <= 14400
  ) {
    if (chartSec <= 3600) {
      if (!isFiveMinEntry) needed.add('1m');
      needed.add('5m');
      needed.add('15m');
      if (settings.timeframes['4h']?.useAsIndepPivot || settings.timeframes['1D']?.useAsIndepPivot) {
        needed.add('1h');
      }
    } else {
      // On 4h chart: resolve down through 1h/15m/5m (and 1m when 1m entry is active)
      needed.add('1h');
      needed.add('15m');
      needed.add('5m');
      if (!isFiveMinEntry) needed.add('1m');
    }
  }

  // Auto-load `1m` (and `5m`) on intraday charts when Reaction Radar auto-reveal is active!
  if (settings.enableReactionRadar && settings.autoRevealM1Reactions) {
    if (chartTf === '1m' || chartTf === '5m') {
      if (!isFiveMinEntry) needed.add('1m');
    } else if (chartTf === '15m') {
      needed.add('5m');
      if (!isFiveMinEntry) needed.add('1m');
    }
  }

  // Ensure a continuous multi-month scout/bridge series (`15m` or `1h`) is present
  // whenever `1m` or `5m` boxes are active with Proximity Radar!
  if (
    settings.smartDisplayMode &&
    settings.enableProximityRadar &&
    (needed.has('1m') || needed.has('5m')) &&
    !needed.has('15m') &&
    !needed.has('1h')
  ) {
    needed.add('15m');
  }

  if (isFiveMinEntry) {
    needed.delete('1m');
    if (settings.enableTradeSimulation) {
      needed.add('5m');
    }
  }

  return TF_TOP_DOWN_ORDER.filter((tf) => needed.has(tf));
}

export interface LoadedMtfBundleResult {
  mtfCandles: MtfCandleMap;
  historicalSegments: MtfHistoricalSegmentsMap;
}

/**
 * Builds a complete, replay-safe `MtfCandleMap` + `historicalSegments` for all required timeframes.
 * Includes Coarse-to-Fine Historical Price-Corridor Window Discovery so even `1m` and `5m` boxes
 * from weeks ago on prior unmitigated swing legs are discovered when live price approaches them!
 */
export async function loadMtfCandleBundle(params: {
  symbol: string;
  chartTf: string;
  chartCandles: Candle[];
  settings: FlagProSettings;
  liveTick: LiveTick | null;
  replay?: ReplayState | null;
  pointSize?: number;
}): Promise<LoadedMtfBundleResult> {
  const {
    symbol,
    chartTf,
    chartCandles,
    settings,
    liveTick,
    replay,
    pointSize = 0.01,
  } = params;
  const requiredTfs = getRequiredTimeframes(settings, chartTf);
  const chartSec = getTimeframeSeconds(chartTf);
  const isReplay = Boolean(replay?.isActive && replay.replayTimeMs > 0);
  const replayTimeMs = isReplay && replay ? replay.replayTimeMs : 0;
  const mtfTtlMs = isReplay ? REPLAY_CACHE_TTL_MS : CACHE_TTL_MS;
  const histTtlMs = isReplay ? REPLAY_CACHE_TTL_MS : HIST_WINDOW_TTL_MS;
  const radarOn = Boolean(settings.smartDisplayMode && settings.enableProximityRadar);
  const ipSrcOn = Boolean(settings.showIndepPivotSourceNodes);

  const entries = await Promise.all(
    requiredTfs.map(async (tf): Promise<[FlagProTimeframe, Candle[]]> => {
      const tfSec = FLAGPRO_TF_SECONDS[tf];
      const targetDepth = getDefaultBarLimit(
        tf,
        settings.historyDaysBack,
        radarOn,
        ipSrcOn
      );

      // 1. Exact match with current chart timeframe: also prepend deep cached history if chartCandles is short!
      if (tf === chartTf && chartCandles.length > 0) {
        const liveSeries = isReplay
          ? chartCandles
          : mergeLiveTickIntoTfCandles(chartCandles, tf, liveTick, symbol);

        if (liveSeries.length >= targetDepth) {
          return [tf, liveSeries];
        }

        const deepRaw = await fetchTfCandlesCached(
          symbol,
          tf,
          settings.historyDaysBack,
          radarOn,
          false,
          ipSrcOn,
          mtfTtlMs
        );
        if (deepRaw.length === 0) return [tf, liveSeries];

        const merged = mergeDeepPrefixWithChartCandles(deepRaw, liveSeries);
        return [tf, merged];
      }

      // 2. Fetch cached MTF candles from backend
      let raw = await fetchTfCandlesCached(
        symbol,
        tf,
        settings.historyDaysBack,
        radarOn,
        false,
        ipSrcOn,
        mtfTtlMs
      );

      // 2b. In Replay (or when viewing deep chart history), `raw` only covers recent bars near today.
      // Fetch a cached historical window around `anchorEndTs` whenever `raw` lacks >= 80 bars before it!
      const anchorEndTs = isReplay
        ? replayTimeMs
        : chartCandles.length > 0
        ? chartCandles[chartCandles.length - 1].timestamp
        : 0;
      const minNeededBeforeTs = anchorEndTs > 0 ? anchorEndTs - tfSec * 1000 * 80 : 0;
      if (
        anchorEndTs > 0 &&
        (raw.length === 0 || raw[0].timestamp > minNeededBeforeTs)
      ) {
        const winBefore = tf === '1m' ? 2500 : tf === '5m' ? 2000 : 1200;
        const winAfter = isReplay ? 120 : 600;
        const histWin = await fetchHistoricalWindowCached(
          symbol,
          tf,
          anchorEndTs,
          winBefore,
          winAfter,
          histTtlMs
        );
        if (histWin.length > 0) {
          if (raw.length === 0 || histWin[histWin.length - 1].timestamp < raw[0].timestamp) {
            raw = histWin;
          } else {
            const byTs = new Map<number, Candle>();
            for (const c of histWin) byTs.set(c.timestamp, c);
            for (const c of raw) byTs.set(c.timestamp, c);
            raw = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
          }
        }
      }

      // Fallback: if backend returned empty and tf > chartTf, resample from chartCandles
      if (raw.length === 0 && tfSec > chartSec && chartCandles.length > 0) {
        raw = resampleCandles(chartCandles, tf);
      }

      if (raw.length === 0) return [tf, []];

      // 3. Replay-safe slicing (Zero Look-Ahead!)
      if (isReplay) {
        const subSource =
          tfSec > chartSec
            ? chartCandles
            : replay?.subCandles && replay.subCandles.length > 0
            ? replay.subCandles
            : [];
        const subTf =
          tfSec > chartSec
            ? chartTf
            : replay?.subCandles && replay.subCandles.length > 0
            ? replay.stepTimeframe
            : undefined;
        const sliced = sliceCandlesAtReplayTime(
          raw,
          tf,
          replayTimeMs,
          subSource,
          subTf
        );
        return [tf, sliced.visible];
      }

      // 4. Live mode: merge latest tick onto tail
      return [tf, mergeLiveTickIntoTfCandles(raw, tf, liveTick, symbol)];
    })
  );

  const map: MtfCandleMap = {};
  for (const [tf, list] of entries) {
    if (list.length > 0) {
      map[tf] = list;
    }
  }

  // 5. Coarse-to-Fine Deep Historical Price-Corridor Window Discovery for `1m` & `5m`
  const historicalSegments: MtfHistoricalSegmentsMap = {};

  if (radarOn && chartCandles.length > 0) {
    const scoutSeries =
      map['15m'] && map['15m']!.length > 20
        ? map['15m']!
        : map['1h'] && map['1h']!.length > 20
        ? map['1h']!
        : null;

    if (scoutSeries) {
      const proxMetrics = computeLiveProximityMetrics(
        chartCandles,
        settings,
        pointSize
      );
      const fineTfs: FlagProTimeframe[] =
        settings.entryTimeframe === '5m' ? ['5m'] : ['5m', '1m'];
      const requiredLockTfs = new Set(collectZoneLockRequiredTfs(settings.zoneLock));

      await Promise.all(
        fineTfs.map(async (fineTf) => {
          const tfCfg = settings.timeframes[fineTf];
          if (
            !tfCfg ||
            (!tfCfg.showBoxes && !tfCfg.useAsIndepPivot && !requiredLockTfs.has(fineTf))
          ) {
            return;
          }

          const tail = map[fineTf];
          if (!tail || tail.length === 0) return;

          const tailOldestTs = tail[0].timestamp;
          if (scoutSeries[0].timestamp >= tailOldestTs) return;

          const minSepMs =
            fineTf === '1m' ? 18 * 3_600_000 : 72 * 3_600_000;
          const centers = findUnmitigatedHistoricalFrontierCenters({
            scoutCandles: scoutSeries,
            olderThanTsMs: tailOldestTs,
            livePrice: proxMetrics.livePrice,
            corridorRadius: proxMetrics.baseProximityRadius * 1.25,
            minClusterSeparationMs: minSepMs,
            maxWindows: 1,
          });

          if (centers.length === 0) return;

          const rawWindows = await Promise.all(
            centers.map((cTs) =>
              fetchHistoricalWindowCached(symbol, fineTf, cTs, 500, 500, histTtlMs)
            )
          );

          const validSegments: Candle[][] = [];
          for (const win of rawWindows) {
            if (win.length < 15) continue;
            // Strictly trim any bar overlapping `tail` or `replayTimeMs`
            const maxAllowedTs = isReplay
              ? Math.min(tailOldestTs, replayTimeMs)
              : tailOldestTs;
            const trimmed = win.filter((c) => c.timestamp < maxAllowedTs);
            if (trimmed.length >= 15) {
              validSegments.push(trimmed);
            }
          }

          if (validSegments.length > 0) {
            validSegments.sort((a, b) => a[0].timestamp - b[0].timestamp);
            historicalSegments[fineTf] = validSegments;
          }
        })
      );
    }
  }

  return { mtfCandles: map, historicalSegments };
}

export function clearFlagProMtfCache(): void {
  mtfCache.clear();
  histWindowCache.clear();
}
