import { Candle } from '../../types/chart';
import { bucketStartMs, buildHtfFromM1, HtfAlignment } from '../backtest/htfBuilder';
import type { CandleRangeIndex } from './candleRangeIndex';
import {
  ApproachSpeedKind,
  EntryMarketContext,
  EntryTrendAlignment,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  FlagProTimeframe,
  RoomToWallBucket,
  SimulatedTradeSetup,
  StopLossMode,
  SwingTrendDir,
} from '../types';
import { resolveTradeDirection } from './nodeIdentity';

const M1_MS = 60_000;
const HOUR_MS = 3_600_000;
const HTF_PRIORITY: FlagProTimeframe[] = ['4h', '1h', '15m', '1D', '1W'];

export interface ComputeEntryContextParams {
  targetBox: FlagBoxItem;
  isBuy: boolean;
  entryTimeMs: number;
  entryPrice: number;
  defaultRiskPrice: number;
  pipSize: number;
  aliveBoxesAtEntry: FlagBoxItem[];
  m1Candles: Candle[];
  fallbackCandles?: Candle[];
  fallbackTf?: FlagProTimeframe;
  htfAlignment?: HtfAlignment;
  settings: FlagProSettings;
  prebuiltHtf?: Partial<Record<FlagProTimeframe, Candle[]>>;
  m1RangeIdx?: CandleRangeIndex;
}

function inferFallbackBarMs(candles: Candle[], defaultMs: number): number {
  let minStep = Number.POSITIVE_INFINITY;
  const limit = Math.min(candles.length, 25);
  for (let i = 1; i < limit; i++) {
    const diff = candles[i].timestamp - candles[i - 1].timestamp;
    if (diff >= M1_MS && diff < minStep) minStep = diff;
  }
  if (!Number.isFinite(minStep)) return defaultMs;
  return minStep;
}

/**
 * Binary-searches the upper bound index (exclusive) of candles fully closed at or before `entryTimeMs`.
 */
function findClosedUpperBound(candles: Candle[], barMs: number, entryTimeMs: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid].timestamp + barMs <= entryTimeMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Binary-searches the first index with `timestamp >= minTimestampMs`.
 */
function findLowerBound(candles: Candle[], minTimestampMs: number, endIdx: number): number {
  let lo = 0;
  let hi = endIdx;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid].timestamp < minTimestampMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function classifyRoomBucket(roomR: number | null): RoomToWallBucket {
  if (roomR === null || !Number.isFinite(roomR)) return 'open_3r_plus';
  if (roomR < 1) return 'blocked_lt_1r';
  if (roomR < 2) return 'tight_1_to_2r';
  if (roomR < 3) return 'good_2_to_3r';
  return 'open_3r_plus';
}

function classifySeriesSwingTrend(bars: Candle[]): SwingTrendDir {
  const slice = bars.length > 12 ? bars.slice(bars.length - 12) : bars;
  const len = slice.length;
  if (len < 4) return 'range';
  let sumRange = 0;
  for (let i = 0; i < len; i++) {
    sumRange += Math.max(0, slice[i].high - slice[i].low);
  }
  const meanBarRange = sumRange / len;
  if (!(meanBarRange > 0)) return 'range';
  const delta = slice[len - 1].close - slice[0].open;
  const threshold = 0.8 * meanBarRange * Math.sqrt(len / 4);
  if (delta > threshold) return 'up';
  if (delta < -threshold) return 'down';
  return 'range';
}

function computeApproachSpeed(bars: Candle[]): ApproachSpeedKind {
  const len = bars.length;
  if (len < 9) return 'normal';
  const recentStart = len - 3;
  const priorStart = Math.max(0, recentStart - 20);
  const priorCount = recentStart - priorStart;
  if (priorCount < 6) return 'normal';

  let recentSum = 0;
  for (let i = recentStart; i < len; i++) {
    recentSum += Math.max(0, bars[i].high - bars[i].low);
  }
  let priorSum = 0;
  for (let i = priorStart; i < recentStart; i++) {
    priorSum += Math.max(0, bars[i].high - bars[i].low);
  }
  const priorAvg = priorSum / priorCount;
  if (!(priorAvg > 0)) return 'normal';
  const ratio = recentSum / 3 / priorAvg;
  if (ratio > 2.2) return 'sharp_spike';
  if (ratio < 1.1) return 'gentle_pullback';
  return 'normal';
}

function trendLabelFa(dir: SwingTrendDir): string {
  return dir === 'up' ? 'صعودی' : dir === 'down' ? 'نزولی' : 'رنج';
}

/**
 * Strictly causal (Zero Look-Ahead) computation of entry-time market context:
 * - Opposing live wall distance (Room-to-Wall)
 * - Live closed-bar H1 & M15 swing trend and alignment
 * - Last-3-candle approach speed
 * - 48h prior HTF launch origin box
 */
export function computeEntryMarketContext(params: ComputeEntryContextParams): EntryMarketContext {
  const {
    targetBox,
    isBuy,
    entryTimeMs,
    entryPrice,
    defaultRiskPrice,
    pipSize,
    aliveBoxesAtEntry,
    m1Candles,
    fallbackCandles,
    fallbackTf,
    htfAlignment = 'ny_close',
    settings,
    prebuiltHtf,
    m1RangeIdx,
  } = params;

  const safePip = pipSize > 0 ? pipSize : 0.1;
  const targetTfSec = FLAGPRO_TF_SECONDS[targetBox.tf] ?? 300;

  // 1. Causal box pool confirmed on/before entryTimeMs and not yet broken at entryTimeMs
  const causalBoxes: FlagBoxItem[] = [];
  for (let i = 0; i < aliveBoxesAtEntry.length; i++) {
    const b = aliveBoxesAtEntry[i];
    if (!b || b.id === targetBox.id) continue;
    const confirmMs = b.confirmationTimeMs || b.formationTimeMs || b.t1Ms;
    if (confirmMs > entryTimeMs) continue;
    if (b.isMitigated && (b.mitigationTimeMs ?? Number.POSITIVE_INFINITY) <= entryTimeMs) continue;
    causalBoxes.push(b);
  }

  // 2. Nearest opposing live wall (M5+ and >= targetBox timeframe)
  const minWallTfSec = Math.max(300, targetTfSec);
  let bestWall: FlagBoxItem | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestWallTfSec = -1;

  for (let i = 0; i < causalBoxes.length; i++) {
    const b = causalBoxes[i];
    const bSec = FLAGPRO_TF_SECONDS[b.tf] ?? 0;
    if (bSec < minWallTfSec) continue;
    if (resolveTradeDirection(b, settings) === isBuy) continue;

    let dist = -1;
    if (isBuy) {
      if (b.top > entryPrice) {
        dist = Math.max(0, b.bottom - entryPrice);
      }
    } else {
      if (b.bottom < entryPrice) {
        dist = Math.max(0, entryPrice - b.top);
      }
    }
    if (dist < 0) continue;

    if (
      dist < bestDist - 1e-9 ||
      (Math.abs(dist - bestDist) <= 1e-9 && bSec > bestWallTfSec)
    ) {
      bestDist = dist;
      bestWall = b;
      bestWallTfSec = bSec;
    }
  }

  let opposingWallTf: string | null = null;
  let opposingWallRole: string | null = null;
  let wallDistPrice: number | null = null;
  let roomPips: number | null = null;
  let roomR: number | null = null;

  if (bestWall) {
    opposingWallTf = bestWall.tfTag;
    opposingWallRole = bestWall.nodeTypeKey || bestWall.displayLabel || bestWall.conciseRoleTag;
    wallDistPrice = Number(bestDist.toFixed(6));
    roomPips = Number((bestDist / safePip).toFixed(1));
    roomR = defaultRiskPrice > 0 ? Number((bestDist / defaultRiskPrice).toFixed(2)) : 0;
  }
  const roomBucket = classifyRoomBucket(roomR);

  // 3. Strictly closed candles up to entryTimeMs (1m primary, fallback series e.g. 5m when 1m unavailable)
  const m1ClosedEnd = findClosedUpperBound(m1Candles, M1_MS, entryTimeMs);
  let closedM1WindowCache: Candle[] | null = null;
  let winStart16hIdx = -1;
  const hasClosedM1 = m1ClosedEnd > 0 && (() => {
    winStart16hIdx = findLowerBound(m1Candles, entryTimeMs - 16 * HOUR_MS, m1ClosedEnd);
    return winStart16hIdx < m1ClosedEnd;
  })();
  const getClosedM1Window = (): Candle[] => {
    if (closedM1WindowCache === null) {
      closedM1WindowCache = hasClosedM1 ? m1Candles.slice(winStart16hIdx, m1ClosedEnd) : [];
    }
    return closedM1WindowCache;
  };
  let closedFbWindow: Candle[] = [];
  let fbClosedEnd = 0;
  let fbBarMs = targetTfSec * 1000;
  let approachBars: Candle[] = [];

  if (m1ClosedEnd > 0) {
    if (targetBox.tf === '1m') {
      approachBars = getClosedM1Window();
    } else {
      const targetWinStartMs = entryTimeMs - Math.max(16 * HOUR_MS, 30 * targetTfSec * 1000);
      const preTarget = prebuiltHtf?.[targetBox.tf];
      let fastApproach: Candle[] | null = null;
      if (preTarget && preTarget.length > 0) {
        const closedEndMs = bucketStartMs(entryTimeMs, targetBox.tf, htfAlignment);
        const sIdx = findLowerBound(preTarget, targetWinStartMs, preTarget.length);
        const eIdx = findLowerBound(preTarget, closedEndMs, preTarget.length);
        const sliced = eIdx > sIdx ? preTarget.slice(sIdx, eIdx) : [];
        // Keep exact parity with partial leading bucket inside `targetWinStart`: only trust fast slice when tail is deep enough.
        if (sliced.length >= 24) {
          fastApproach = sliced;
        }
      }
      if (fastApproach) {
        approachBars = fastApproach;
      } else {
        const targetWinStart = findLowerBound(m1Candles, targetWinStartMs, m1ClosedEnd);
        const tfBars = buildHtfFromM1(
          m1Candles.slice(targetWinStart, m1ClosedEnd),
          targetBox.tf,
          htfAlignment
        );
        const closedEndMs = bucketStartMs(entryTimeMs, targetBox.tf, htfAlignment);
        approachBars = tfBars.filter((c) => c.timestamp < closedEndMs);
        if (approachBars.length < 9) approachBars = getClosedM1Window();
      }
    }
  } else if (fallbackCandles && fallbackCandles.length > 0) {
    fbBarMs = fallbackTf
      ? FLAGPRO_TF_SECONDS[fallbackTf] * 1000
      : inferFallbackBarMs(fallbackCandles, targetTfSec * 1000);
    fbClosedEnd = findClosedUpperBound(fallbackCandles, fbBarMs, entryTimeMs);
    if (fbClosedEnd > 0) {
      const fbWinStart = findLowerBound(
        fallbackCandles,
        entryTimeMs - Math.max(48 * HOUR_MS, 30 * targetTfSec * 1000),
        fbClosedEnd
      );
      closedFbWindow = fallbackCandles.slice(fbWinStart, fbClosedEnd);
      if (fbBarMs < targetTfSec * 1000) {
        const tfBars = buildHtfFromM1(closedFbWindow, targetBox.tf, htfAlignment);
        approachBars = tfBars.filter((c) => c.timestamp + targetTfSec * 1000 <= entryTimeMs);
        if (approachBars.length < 9) approachBars = closedFbWindow;
      } else {
        approachBars = closedFbWindow;
      }
    }
  }

  const slicePrebuiltEpochClosed = (
    tf: FlagProTimeframe,
    winStartMs: number,
  ): Candle[] | null => {
    const pre = prebuiltHtf?.[tf];
    if (!pre || pre.length === 0) return null;
    const closedEndMs = bucketStartMs(entryTimeMs, tf, htfAlignment);
    const sIdx = findLowerBound(pre, winStartMs, pre.length);
    const eIdx = findLowerBound(pre, closedEndMs, pre.length);
    const sliced = eIdx > sIdx ? pre.slice(sIdx, eIdx) : [];
    return sliced.length >= 13 ? sliced : null;
  };
  const winStart16hMs = entryTimeMs - 16 * HOUR_MS;
  const h1Bars =
    hasClosedM1
      ? slicePrebuiltEpochClosed('1h', winStart16hMs) ??
        buildHtfFromM1(getClosedM1Window(), '1h', htfAlignment).filter(
          (c) => c.timestamp < bucketStartMs(entryTimeMs, '1h', htfAlignment)
        )
      : closedFbWindow.length > 0 && fbBarMs <= 3600_000
      ? fbBarMs === 3600_000
        ? closedFbWindow
        : buildHtfFromM1(closedFbWindow, '1h', htfAlignment).filter(
            (c) => c.timestamp < bucketStartMs(entryTimeMs, '1h', htfAlignment)
          )
      : [];
  const m15Bars =
    hasClosedM1
      ? slicePrebuiltEpochClosed('15m', winStart16hMs) ??
        buildHtfFromM1(getClosedM1Window(), '15m', htfAlignment).filter(
          (c) => c.timestamp < bucketStartMs(entryTimeMs, '15m', htfAlignment)
        )
      : closedFbWindow.length > 0 && fbBarMs <= 900_000
      ? fbBarMs === 900_000
        ? closedFbWindow
        : buildHtfFromM1(closedFbWindow, '15m', htfAlignment).filter(
            (c) => c.timestamp < bucketStartMs(entryTimeMs, '15m', htfAlignment)
          )
      : [];

  const h1Trend = classifySeriesSwingTrend(h1Bars);
  const m15Trend = classifySeriesSwingTrend(m15Bars);

  const refDir: SwingTrendDir = h1Trend !== 'range' ? h1Trend : m15Trend;
  let trendAlignment: EntryTrendAlignment = 'neutral';
  if (refDir !== 'range') {
    trendAlignment =
      (isBuy && refDir === 'up') || (!isBuy && refDir === 'down') ? 'aligned' : 'counter';
  }

  const approachSpeed = computeApproachSpeed(approachBars);

  // 4. Launched-from-HTF origin check over [max(entry - 48h, target.t1 - 12h), entryTimeMs]
  const launchScanFrom = Math.max(entryTimeMs - 48 * HOUR_MS, targetBox.t1Ms - 12 * HOUR_MS);
  let scanMinLow = Number.POSITIVE_INFINITY;
  let scanMaxHigh = Number.NEGATIVE_INFINITY;

  if (m1ClosedEnd > 0) {
    const scanStart = findLowerBound(m1Candles, launchScanFrom, m1ClosedEnd);
    if (m1RangeIdx && m1RangeIdx.candles === m1Candles) {
      const mm = m1RangeIdx.getMinLowMaxHigh(scanStart, m1ClosedEnd);
      scanMinLow = mm.minLow;
      scanMaxHigh = mm.maxHigh;
    } else {
      for (let i = scanStart; i < m1ClosedEnd; i++) {
        if (m1Candles[i].low < scanMinLow) scanMinLow = m1Candles[i].low;
        if (m1Candles[i].high > scanMaxHigh) scanMaxHigh = m1Candles[i].high;
      }
    }
  } else if (fallbackCandles && fbClosedEnd > 0) {
    const scanStart = findLowerBound(fallbackCandles, launchScanFrom, fbClosedEnd);
    for (let i = scanStart; i < fbClosedEnd; i++) {
      if (fallbackCandles[i].low < scanMinLow) scanMinLow = fallbackCandles[i].low;
      if (fallbackCandles[i].high > scanMaxHigh) scanMaxHigh = fallbackCandles[i].high;
    }
  }

  let launchedFromHtfTf: string | null = null;
  let launchedFromHtfRole: string | null = null;

  for (let p = 0; p < HTF_PRIORITY.length; p++) {
    const prioTf = HTF_PRIORITY[p];
    if (FLAGPRO_TF_SECONDS[prioTf] <= targetTfSec) continue;

    let hitBox: FlagBoxItem | null = null;
    for (let i = 0; i < causalBoxes.length; i++) {
      const b = causalBoxes[i];
      if (b.tf !== prioTf) continue;
      if (resolveTradeDirection(b, settings) !== isBuy) continue;
      if (b.t1Ms > entryTimeMs) continue;

      const targetOverlaps = targetBox.bottom <= b.top && targetBox.top >= b.bottom;
      const priceTouched =
        Number.isFinite(scanMinLow) && scanMinLow <= b.top && scanMaxHigh >= b.bottom;
      if (targetOverlaps || priceTouched) {
        hitBox = b;
        break;
      }
    }
    if (hitBox) {
      launchedFromHtfTf = hitBox.tfTag;
      launchedFromHtfRole =
        hitBox.nodeTypeKey || hitBox.displayLabel || hitBox.conciseRoleTag;
      break;
    }
  }

  // 5. Concise Persian summary
  const summaryFa = buildEntryContextSummaryFa({
    h1Trend,
    trendAlignment,
    launchedFromHtfTf,
    launchedFromHtfRole,
    opposingWallTf,
    opposingWallRole,
    roomR,
    roomBucket,
  });

  return {
    h1Trend,
    m15Trend,
    trendAlignment,
    approachSpeed,
    launchedFromHtfTf,
    launchedFromHtfRole,
    opposingWallTf,
    opposingWallRole,
    wallDistPrice,
    roomPips,
    roomR,
    roomBucket,
    summaryFa,
  };
}

function buildEntryContextSummaryFa(params: {
  h1Trend: SwingTrendDir;
  trendAlignment: EntryTrendAlignment;
  launchedFromHtfTf: string | null;
  launchedFromHtfRole: string | null;
  opposingWallTf: string | null;
  opposingWallRole: string | null;
  roomR: number | null;
  roomBucket: RoomToWallBucket;
}): string {
  const trendAlignFa =
    params.trendAlignment === 'aligned'
      ? 'هم‌جهت'
      : params.trendAlignment === 'counter'
      ? 'خلاف جهت'
      : 'خنثی';
  const parts: string[] = [`روند H1 ${trendLabelFa(params.h1Trend)} (${trendAlignFa})`];
  if (params.launchedFromHtfTf || params.launchedFromHtfRole) {
    parts.push(`خاستگاه: ${params.launchedFromHtfRole ?? params.launchedFromHtfTf}`);
  }
  if ((params.opposingWallTf || params.opposingWallRole) && params.roomR !== null) {
    const blockedNote = params.roomBucket === 'blocked_lt_1r' ? ' — بسته!' : '';
    parts.push(
      `مانع روبرو: ${params.opposingWallRole ?? params.opposingWallTf} (${params.roomR.toFixed(1)}R${blockedNote})`
    );
  } else {
    parts.push('مسیر باز (بدون مانع روبرو)');
  }
  return parts.join(' · ');
}

/**
 * Formats the Persian entry-context summary for a trade setup, optionally rescaled to a specific SL mode.
 */
export function formatEntryContextSummaryFa(
  setup: SimulatedTradeSetup,
  slMode?: StopLossMode
): string | null {
  const ec = setup.entryContext;
  if (!ec) return null;
  if (!slMode && ec.summaryFa) return ec.summaryFa;
  const resolved = slMode
    ? resolveRoomRForSlMode(setup, slMode)
    : { roomR: ec.roomR, roomBucket: ec.roomBucket };
  return buildEntryContextSummaryFa({
    h1Trend: ec.h1Trend,
    trendAlignment: ec.trendAlignment,
    launchedFromHtfTf: ec.launchedFromHtfTf,
    launchedFromHtfRole: ec.launchedFromHtfRole,
    opposingWallTf: ec.opposingWallTf,
    opposingWallRole: ec.opposingWallRole,
    roomR: resolved.roomR,
    roomBucket: resolved.roomBucket,
  });
}

/**
 * Re-scales `wallDistPrice` against a specific SL mode's `riskPrice`.
 */
export function resolveRoomRForSlMode(
  setup: SimulatedTradeSetup,
  slMode: StopLossMode
): { roomR: number | null; roomBucket: RoomToWallBucket } {
  const dist = setup.entryContext?.wallDistPrice;
  if (dist == null || !Number.isFinite(dist)) {
    return { roomR: null, roomBucket: 'open_3r_plus' };
  }
  const riskPrice = setup.slModes?.[slMode]?.riskPrice ?? setup.risk;
  if (!(riskPrice > 0)) {
    return { roomR: 0, roomBucket: 'blocked_lt_1r' };
  }
  const roomR = Number((dist / riskPrice).toFixed(2));
  return { roomR, roomBucket: classifyRoomBucket(roomR) };
}
