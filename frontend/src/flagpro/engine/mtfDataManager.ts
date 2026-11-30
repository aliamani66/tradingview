import { api } from '../../services/api';
import { sliceCandlesAtReplayTime } from '../../services/replayEngine';
import { Candle, getTimeframeSeconds, LiveTick, ReplayState } from '../../types/chart';
import {
  FLAGPRO_TF_SECONDS,
  FlagProSettings,
  FlagProTimeframe,
  MtfCandleMap,
  TF_TOP_DOWN_ORDER,
} from '../types';

interface CacheEntry {
  candles: Candle[];
  fetchedAtMs: number;
  limit: number;
}

const mtfCache = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, Promise<Candle[]>>();

const CACHE_TTL_MS = 20_000;

function getCacheKey(symbol: string, tf: string): string {
  return `${symbol.toUpperCase()}__${tf}`;
}

function getDefaultBarLimit(tf: FlagProTimeframe, daysBack: number): number {
  const sec = FLAGPRO_TF_SECONDS[tf] || 900;
  if (daysBack > 0) {
    const needed = Math.ceil((daysBack * 86400) / sec) + 400;
    return Math.max(500, Math.min(5000, needed));
  }
  switch (tf) {
    case '1W':
      return 300;
    case '1D':
      return 600;
    case '4h':
      return 1200;
    case '1h':
      return 1800;
    case '15m':
      return 2500;
    case '5m':
      return 3500;
    case '1m':
      return 5000;
    default:
      return 1500;
  }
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
    const bucket = Math.floor(c.timestamp / tfMs) * tfMs;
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
  const bucketMs = Math.floor(tickMs / tfMs) * tfMs;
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
 * Fetches & caches raw candles for a single `(symbol, tf)` pair.
 */
export async function fetchTfCandlesCached(
  symbol: string,
  tf: FlagProTimeframe,
  daysBack: number,
  forceRefresh = false
): Promise<Candle[]> {
  const key = getCacheKey(symbol, tf);
  const limit = getDefaultBarLimit(tf, daysBack);
  const now = Date.now();
  const hit = mtfCache.get(key);

  if (
    !forceRefresh &&
    hit &&
    now - hit.fetchedAtMs < CACHE_TTL_MS &&
    hit.limit >= limit &&
    hit.candles.length > 0
  ) {
    return hit.candles;
  }

  const inflightKey = `${key}__${limit}`;
  const existingReq = inflightRequests.get(inflightKey);
  if (existingReq) return existingReq;

  const req = api
    .getCandles(symbol, tf, limit)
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
 * Determines which timeframes must be loaded based on BOTH:
 * 1. `showBoxes === true`
 * 2. `useAsIndepPivot === true` (background HTF pivot lock even when `showBoxes === false`!)
 * 3. `1m` when Phase 6 M1 trade exit precision is active on intraday charts.
 */
export function getRequiredTimeframes(
  settings: FlagProSettings,
  chartTf: string
): FlagProTimeframe[] {
  const needed = new Set<FlagProTimeframe>();

  for (const tf of TF_TOP_DOWN_ORDER) {
    const cfg = settings.timeframes[tf];
    if (!cfg) continue;
    if (cfg.showBoxes || cfg.useAsIndepPivot) {
      needed.add(tf);
    }
    if (
      cfg.showBoxes &&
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

  return TF_TOP_DOWN_ORDER.filter((tf) => needed.has(tf));
}

/**
 * Builds a complete, replay-safe `MtfCandleMap` for all required timeframes.
 * In Bar Replay mode, strictly slices higher/lower timeframes at `replay.replayTimeMs`
 * so zero future candles ever leak into ZigZag or Independent Pivot calculations.
 */
export async function loadMtfCandleBundle(params: {
  symbol: string;
  chartTf: string;
  chartCandles: Candle[];
  settings: FlagProSettings;
  liveTick: LiveTick | null;
  replay?: ReplayState | null;
}): Promise<MtfCandleMap> {
  const { symbol, chartTf, chartCandles, settings, liveTick, replay } = params;
  const requiredTfs = getRequiredTimeframes(settings, chartTf);
  const chartSec = getTimeframeSeconds(chartTf);
  const isReplay = Boolean(replay?.isActive && replay.replayTimeMs > 0);
  const replayTimeMs = isReplay && replay ? replay.replayTimeMs : 0;

  const entries = await Promise.all(
    requiredTfs.map(async (tf): Promise<[FlagProTimeframe, Candle[]]> => {
      const tfSec = FLAGPRO_TF_SECONDS[tf];

      // 1. Exact match with current chart timeframe: reuse visible chartCandles directly!
      if (tf === chartTf && chartCandles.length > 0) {
        const series = isReplay
          ? chartCandles
          : mergeLiveTickIntoTfCandles(chartCandles, tf, liveTick, symbol);
        return [tf, series];
      }

      // 2. Fetch cached MTF candles from backend
      let raw = await fetchTfCandlesCached(symbol, tf, settings.historyDaysBack);

      // Fallback: if backend returned empty and tf > chartTf, resample from chartCandles
      if (raw.length === 0 && tfSec > chartSec && chartCandles.length > 0) {
        raw = resampleCandles(chartCandles, tf);
      }

      if (raw.length === 0) return [tf, []];

      // 3. Replay-safe slicing (Zero Look-Ahead!)
      if (isReplay) {
        const subSource =
          replay?.subCandles && replay.subCandles.length > 0
            ? replay.subCandles
            : tfSec > chartSec
            ? chartCandles
            : [];
        const subTf =
          replay?.subCandles && replay.subCandles.length > 0
            ? replay.stepTimeframe
            : tfSec > chartSec
            ? chartTf
            : undefined;
        const sliced = sliceCandlesAtReplayTime(raw, tf, replayTimeMs, subSource, subTf);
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
  return map;
}

export function clearFlagProMtfCache(): void {
  mtfCache.clear();
}
