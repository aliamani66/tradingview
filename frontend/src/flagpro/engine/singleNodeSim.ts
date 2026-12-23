import { Candle } from '../../types/chart';
import {
  computeScaleOutAvgR,
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  TP_COUNT,
  TP_R_MULTIPLIERS,
  tpLevelToR,
} from '../types';
import { buildNodeIdentity } from './nodeIdentity';
import { findBarIndexMs } from './pivotTimeMapper';
import {
  calculateSmartSetupScore,
  evaluateSetupFilterRejection,
  isQualifiedGoldenKing,
  TRADE_FILTERS_ACTIVE,
} from './tradeFilters';
import {
  calculateSetupStopLoss,
  getDistinctTradeColor,
} from './tradeStopLoss';

export function resolveSimulationRoleTag(box: FlagBoxItem): string {
  if (box.isSwap && box.swapSourceRole) {
    return `S-${box.swapSourceRole}`;
  }
  return box.fullChainRoleTag || (box.isBullish ? 'Flag-BU' : 'Flag-BE');
}

/**
 * Simulates a single SL mode for BOTH:
 * 1. Standard Fixed-SL outcome (`hitTP`, `standardR`) up to TP6 (`10R`)
 * 2. 6-Tranche Scale-Out (25/25/15/15/10/10 at TP1..TP6) WITH Break-Even trailing
 *    (`TP1 -> SL=Entry`, `TP2 -> SL=TP1`, `TP3 -> SL=TP2`, `TP4 -> SL=TP3`, `TP5 -> SL=TP4`)
 */
export type TrackTrailPolicy = 'fixed' | 'scale_out' | 'be_only';

// In-memory only. Preserve unrounded extremes (and their timestamps) when
// continuing an exit across data blocks. Persisted outcomes stay unchanged.
interface TrackState {
  hitTP: number;
  trailingSl: number;
  closed: boolean;
  stoppedOut: boolean;
  exitTimeMs: number;
  exitPrice: number;
  maeR: number;
  maeTimeMs: number;
  mfeR: number;
  mfeTimeMs: number;
  tpTimes: number[];
  maeBeforeTp: number[];
}
type ModeState = Partial<Record<TrackTrailPolicy, TrackState>>;
export type ExitState = Partial<Record<StopLossMode, ModeState>>;

function simulateSlTrack(p: {
  state?: ModeState;
  policy: TrackTrailPolicy;
  isBuy: boolean;
  entryPrice: number;
  slPrice: number;
  safeRisk: number;
  tps: number[];
  exitSeries: Candle[];
  exitStartIdx: number;
  pointSize: number;
  fallbackSpread: number;
  hasSpreadOverride: boolean;
  fixedOverrideSpread: number;
  spreadMultiplier?: (barTimestampMs: number) => number;
  initialAdverseR?: number;
  initialAdverseTimeMs?: number;
}): TrackState {
  const {
    policy,
    isBuy,
    entryPrice,
    slPrice,
    safeRisk,
    tps,
    exitSeries,
    exitStartIdx,
    pointSize,
    fallbackSpread,
    hasSpreadOverride,
    fixedOverrideSpread,
    spreadMultiplier,
    initialAdverseR = 0,
    initialAdverseTimeMs = 0,
  } = p;

  const prior = p.state?.[policy];
  if (prior?.closed) return prior;
  let hitTP = prior?.hitTP ?? 0;
  let trailingSl = prior?.trailingSl ?? slPrice;
  let closed = false;
  let stoppedOut = false;
  let exitTimeMs = 0;
  let exitPrice = exitSeries[exitSeries.length - 1]?.close ?? entryPrice;
  let maxAdverseR = prior?.maeR ?? initialAdverseR;
  let maeTimeMs = prior?.maeTimeMs ?? (initialAdverseR > 0 ? initialAdverseTimeMs : 0);
  let maxFavorableR = prior?.mfeR ?? 0;
  let mfeTimeMs = prior?.mfeTimeMs ?? 0;
  const tpTimes: number[] = prior?.tpTimes.slice() ?? new Array(TP_COUNT).fill(0);
  const maeBeforeTp: number[] = prior?.maeBeforeTp.slice() ?? new Array(TP_COUNT).fill(0);

  for (let m = exitStartIdx; m < exitSeries.length; m++) {
    const bar = exitSeries[m];
    const sp = isBuy
      ? 0
      : hasSpreadOverride
      ? fixedOverrideSpread * (spreadMultiplier?.(bar.timestamp) ?? 1)
      : bar.spread && bar.spread > 0
      ? bar.spread * pointSize
      : fallbackSpread;

    const hitStop = isBuy
      ? bar.low <= trailingSl
      : bar.high + sp >= trailingSl;

    if (hitStop) {
      closed = true;
      stoppedOut = true;
      exitTimeMs = bar.timestamp;
      // Broker parity: a candle gapping through the stop fills at its open (+ spread for SELL).
      exitPrice = isBuy
        ? Math.min(trailingSl, bar.open)
        : Math.max(trailingSl, bar.open + sp);
      const exitAdverseR = Math.max(
        0,
        (isBuy ? entryPrice - exitPrice : exitPrice - entryPrice) / safeRisk
      );
      // A non-gapped stop is exactly 1R adverse; a gap fill can be worse and must show through.
      const stopMaeR =
        hitTP === 0 || policy === 'fixed' ? Math.max(1, exitAdverseR) : exitAdverseR;
      if (stopMaeR > maxAdverseR) {
        maxAdverseR = stopMaeR;
        maeTimeMs = bar.timestamp;
      }
      break;
    }

    if (hitTP === 0 || policy === 'fixed') {
      const adv = isBuy
        ? Math.max(0, Math.min(1, (entryPrice - bar.low) / safeRisk))
        : Math.max(0, Math.min(1, (bar.high + sp - entryPrice) / safeRisk));
      if (adv > maxAdverseR) {
        maxAdverseR = adv;
        maeTimeMs = bar.timestamp;
      }
    }

    const slBeforeTps = trailingSl;
    const fav = isBuy
      ? Math.max(0, (bar.high - entryPrice) / safeRisk)
      : Math.max(0, (entryPrice - (bar.low + sp)) / safeRisk);
    if (fav > maxFavorableR) {
      maxFavorableR = fav;
      mfeTimeMs = bar.timestamp;
    }

    for (let t = hitTP; t < TP_COUNT; t++) {
      const reached = isBuy ? bar.high >= tps[t] : bar.low + sp <= tps[t];
      if (!reached) continue;
      hitTP = t + 1;
      tpTimes[t] = bar.timestamp;
      maeBeforeTp[t] = Number(maxAdverseR.toFixed(3));
      if (policy === 'be_only') {
        if (hitTP >= 1) trailingSl = entryPrice;
      } else if (policy === 'scale_out') {
        if (hitTP === 1) trailingSl = entryPrice;
        else if (hitTP >= 2 && hitTP <= TP_COUNT - 1) trailingSl = tps[hitTP - 2];
      }
    }

    // A stop moved by a TP on this candle is always checked: when the candle's range
    // reaches the fresh stop we assume SL filled before TP (pessimistic, like a live
    // broker) — no open/close plausibility gate.
    if (hitTP < TP_COUNT && trailingSl !== slBeforeTps) {
      const hitMovedStop = isBuy
        ? bar.low <= trailingSl
        : bar.high + sp >= trailingSl;
      if (hitMovedStop) {
        closed = true;
        stoppedOut = true;
        exitTimeMs = bar.timestamp;
        // Same broker-parity gap fill as the unmoved stop.
        exitPrice = isBuy
          ? Math.min(trailingSl, bar.open)
          : Math.max(trailingSl, bar.open + sp);
        break;
      }
    }

    if (hitTP === TP_COUNT) {
      closed = true;
      exitTimeMs = bar.timestamp;
      exitPrice = tps[TP_COUNT - 1];
      break;
    }
  }

  const result = {
    hitTP,
    trailingSl,
    closed,
    stoppedOut,
    exitTimeMs,
    exitPrice,
    maeR: maxAdverseR,
    maeTimeMs,
    mfeR: maxFavorableR,
    mfeTimeMs,
    tpTimes,
    maeBeforeTp,
  };
  if (p.state) p.state[policy] = result;
  return result;
}

function isFastTradePassEnabled(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.FLAGPRO_FAST_TRADEPASS === '1';
}

function stepSingleTrackOnBar(
  st: TrackState,
  policy: TrackTrailPolicy,
  bar: Candle,
  sp: number,
  isBuy: boolean,
  entryPrice: number,
  safeRisk: number,
  tps: number[],
): void {
  const hitStop = isBuy
    ? bar.low <= st.trailingSl
    : bar.high + sp >= st.trailingSl;

  if (hitStop) {
    st.closed = true;
    st.stoppedOut = true;
    st.exitTimeMs = bar.timestamp;
    st.exitPrice = isBuy
      ? Math.min(st.trailingSl, bar.open)
      : Math.max(st.trailingSl, bar.open + sp);
    const exitAdverseR = Math.max(
      0,
      (isBuy ? entryPrice - st.exitPrice : st.exitPrice - entryPrice) / safeRisk
    );
    const stopMaeR =
      st.hitTP === 0 || policy === 'fixed' ? Math.max(1, exitAdverseR) : exitAdverseR;
    if (stopMaeR > st.maeR) {
      st.maeR = stopMaeR;
      st.maeTimeMs = bar.timestamp;
    }
    return;
  }

  if (st.hitTP === 0 || policy === 'fixed') {
    const adv = isBuy
      ? Math.max(0, Math.min(1, (entryPrice - bar.low) / safeRisk))
      : Math.max(0, Math.min(1, (bar.high + sp - entryPrice) / safeRisk));
    if (adv > st.maeR) {
      st.maeR = adv;
      st.maeTimeMs = bar.timestamp;
    }
  }

  const slBeforeTps = st.trailingSl;
  const fav = isBuy
    ? Math.max(0, (bar.high - entryPrice) / safeRisk)
    : Math.max(0, (entryPrice - (bar.low + sp)) / safeRisk);
  if (fav > st.mfeR) {
    st.mfeR = fav;
    st.mfeTimeMs = bar.timestamp;
  }

  for (let t = st.hitTP; t < TP_COUNT; t++) {
    const reached = isBuy ? bar.high >= tps[t] : bar.low + sp <= tps[t];
    if (!reached) continue;
    st.hitTP = t + 1;
    st.tpTimes[t] = bar.timestamp;
    st.maeBeforeTp[t] = Number(st.maeR.toFixed(3));
    if (policy === 'be_only') {
      if (st.hitTP >= 1) st.trailingSl = entryPrice;
    } else if (policy === 'scale_out') {
      if (st.hitTP === 1) st.trailingSl = entryPrice;
      else if (st.hitTP >= 2 && st.hitTP <= TP_COUNT - 1) st.trailingSl = tps[st.hitTP - 2];
    }
  }

  if (st.hitTP < TP_COUNT && st.trailingSl !== slBeforeTps) {
    const hitMovedStop = isBuy
      ? bar.low <= st.trailingSl
      : bar.high + sp >= st.trailingSl;
    if (hitMovedStop) {
      st.closed = true;
      st.stoppedOut = true;
      st.exitTimeMs = bar.timestamp;
      st.exitPrice = isBuy
        ? Math.min(st.trailingSl, bar.open)
        : Math.max(st.trailingSl, bar.open + sp);
      return;
    }
  }

  if (st.hitTP === TP_COUNT) {
    st.closed = true;
    st.exitTimeMs = bar.timestamp;
    st.exitPrice = tps[TP_COUNT - 1];
  }
}

/** Single-pass evaluation of all 3 trail policies (`fixed`, `scale_out`, `be_only`), computing `sp` once per bar. */
function simulateThreeTracksSinglePass(p: {
  isBuy: boolean;
  entryPrice: number;
  slPrice: number;
  safeRisk: number;
  tps: number[];
  exitSeries: Candle[];
  exitStartIdx: number;
  pointSize: number;
  fallbackSpread: number;
  hasSpreadOverride: boolean;
  fixedOverrideSpread: number;
  spreadMultiplier?: (barTimestampMs: number) => number;
  initialAdverseR: number;
  initialAdverseTimeMs: number;
}): { fixed: TrackState; scale: TrackState; beOnly: TrackState } {
  const {
    isBuy,
    entryPrice,
    slPrice,
    safeRisk,
    tps,
    exitSeries,
    exitStartIdx,
    pointSize,
    fallbackSpread,
    hasSpreadOverride,
    fixedOverrideSpread,
    spreadMultiplier,
    initialAdverseR,
    initialAdverseTimeMs,
  } = p;
  const defaultExitPrice = exitSeries[exitSeries.length - 1]?.close ?? entryPrice;
  const initMaeTime = initialAdverseR > 0 ? initialAdverseTimeMs : 0;
  const mkState = (): TrackState => ({
    hitTP: 0,
    trailingSl: slPrice,
    closed: false,
    stoppedOut: false,
    exitTimeMs: 0,
    exitPrice: defaultExitPrice,
    maeR: initialAdverseR,
    maeTimeMs: initMaeTime,
    mfeR: 0,
    mfeTimeMs: 0,
    tpTimes: new Array(TP_COUNT).fill(0),
    maeBeforeTp: new Array(TP_COUNT).fill(0),
  });
  const fixed = mkState();
  const scale = mkState();
  const beOnly = mkState();

  for (let m = exitStartIdx; m < exitSeries.length; m++) {
    const bar = exitSeries[m];
    const sp = isBuy
      ? 0
      : hasSpreadOverride
      ? fixedOverrideSpread * (spreadMultiplier?.(bar.timestamp) ?? 1)
      : bar.spread && bar.spread > 0
      ? bar.spread * pointSize
      : fallbackSpread;

    if (!fixed.closed) stepSingleTrackOnBar(fixed, 'fixed', bar, sp, isBuy, entryPrice, safeRisk, tps);
    if (!scale.closed) stepSingleTrackOnBar(scale, 'scale_out', bar, sp, isBuy, entryPrice, safeRisk, tps);
    if (!beOnly.closed) stepSingleTrackOnBar(beOnly, 'be_only', bar, sp, isBuy, entryPrice, safeRisk, tps);
    if (fixed.closed && scale.closed && beOnly.closed) break;
  }
  return { fixed, scale, beOnly };
}

export function simulateSingleModeLifecycle(params: {
  state?: ModeState;
  mode: StopLossMode;
  isBuy: boolean;
  entryPrice: number;
  slPrice: number;
  risk: number;
  riskPips: number;
  exitSeries: Candle[];
  exitStartIdx: number;
  pointSize: number;
  fallbackSpread: number;
  spreadPriceOverride?: number;
  spreadMultiplier?: (barTimestampMs: number) => number;
  entryBar?: Candle; // candle where the limit order filled; its adverse move counts toward MAE
  entryBarSpread?: number;
  entryTimeMs?: number;
}): {
  outcome: SingleSlModeOutcome;
  tpTimes: number[];
} {
  const {
    mode,
    isBuy,
    entryPrice,
    slPrice,
    risk,
    riskPips,
    exitSeries,
    exitStartIdx,
    pointSize,
    fallbackSpread,
    spreadPriceOverride,
    spreadMultiplier,
    entryBar,
    entryBarSpread = 0,
    entryTimeMs = 0,
  } = params;

  const hasSpreadOverride = spreadPriceOverride !== undefined;
  const fixedOverrideSpread = hasSpreadOverride ? Math.max(0, spreadPriceOverride) : 0;

  const tps = TP_R_MULTIPLIERS.map((mult) =>
    isBuy ? entryPrice + risk * mult : entryPrice - risk * mult
  );
  const safeRisk = Math.max(pointSize, risk);

  // Entry candle: the order inside it is unknown, so its full adverse extreme counts (capped at 1R).
  const initialAdverseR = entryBar
    ? Math.max(
        0,
        Math.min(
          1,
          isBuy
            ? (entryPrice - entryBar.low) / safeRisk
            : (entryBar.high + entryBarSpread - entryPrice) / safeRisk
        )
      )
    : 0;

  const trackOpts = {
    state: params.state,
    initialAdverseR,
    initialAdverseTimeMs: entryTimeMs,
    isBuy,
    entryPrice,
    slPrice,
    safeRisk,
    tps,
    exitSeries,
    exitStartIdx,
    pointSize,
    fallbackSpread,
    hasSpreadOverride,
    fixedOverrideSpread,
    spreadMultiplier,
  };

  let fixed: TrackState;
  let scale: TrackState;
  let beOnly: TrackState;
  if (!params.state && isFastTradePassEnabled()) {
    const fused = simulateThreeTracksSinglePass(trackOpts);
    fixed = fused.fixed;
    scale = fused.scale;
    beOnly = fused.beOnly;
  } else {
    fixed = simulateSlTrack({ ...trackOpts, policy: 'fixed' });
    scale = simulateSlTrack({ ...trackOpts, policy: 'scale_out' });
    beOnly = simulateSlTrack({ ...trackOpts, policy: 'be_only' });
  }

  const scaleOutAvgR = computeScaleOutAvgR(scale.hitTP, scale.closed);
  // A gap through the stop fills at the bar open, so a stopped trade can realize worse than -1R.
  const standardR = fixed.stoppedOut
    ? Number(
        (
          (isBuy ? fixed.exitPrice - entryPrice : entryPrice - fixed.exitPrice) / safeRisk
        ).toFixed(4)
      )
    : fixed.hitTP === TP_COUNT
    ? tpLevelToR(TP_COUNT)
    : 0;

  let outcomeLabel = 'Open_Trade';
  if (scale.hitTP > 0) outcomeLabel = `Win_1:${tpLevelToR(scale.hitTP)}`;
  else if (scale.closed || fixed.closed) outcomeLabel = 'Loss_SL';

  return {
    outcome: {
      mode,
      slPrice,
      riskPrice: risk,
      riskPips: Number(riskPips.toFixed(1)),
      hitTP: fixed.hitTP,
      isClosed: fixed.closed,
      exitTimeMs: fixed.exitTimeMs,
      exitPrice: fixed.exitPrice,
      standardR,
      scaleOutHitTP: scale.hitTP,
      scaleOutAvgR,
      outcomeLabel,
      maeR: Number(fixed.maeR.toFixed(3)),
      maeTimeMs: fixed.maeTimeMs,
      mfeR: Number(fixed.mfeR.toFixed(2)),
      mfeTimeMs: fixed.mfeTimeMs,
      scaleOutClosed: scale.closed,
      scaleOutExitTimeMs: scale.exitTimeMs,
      scaleOutMaeR: Number(scale.maeR.toFixed(3)),
      beOnlyHitTP: beOnly.hitTP,
      beOnlyClosed: beOnly.closed,
      beOnlyExitTimeMs: beOnly.exitTimeMs,
      beOnlyMaeR: Number(beOnly.maeR.toFixed(3)),
      tpTimes: fixed.tpTimes,
      maeBeforeTp: fixed.maeBeforeTp,
      stoppedOut: fixed.stoppedOut,
    },
    tpTimes: fixed.tpTimes,
  };
}

export interface SingleNodeSimParams {
  /** Chart only. The caller has verified the entire execution prefix through all exits. */
  closed?: { entryTimeMs: number; entryPrice: number; isBuy: boolean; modes: SimulatedTradeSetup['slModes'] };
  box: FlagBoxItem;
  isBuy: boolean;
  originAnchorPrice: number; // 0 when none
  entrySeries: Candle[]; // candles used for the pattern high/low and the entry scan
  exitSeries: Candle[]; // candles used for exits (1m when available)
  atrSeries: Candle[] | (() => Candle[]); // box timeframe candles for ATR-based stops
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
  digits: number;
  searchStartTimeMs?: number; // entry scan starts at max(confirmation time, this); all waiting limits count from there
  firstSightingMs?: number; // E-04: backtest only — deadlines also count from the physical node's first sighting, so a rename cannot revive an expired order
  priorSameDirFromMs?: number; // earliest start of contiguous same-direction timeline intervals for departure carry-over
  searchEndTimeMs?: number; // an entry at or after this time is not taken
  spreadPriceOverride?: number; // when set, used for every bar instead of candle spread / estimatedSpreadPips
  spreadMultiplier?: (barTimestampMs: number) => number; // E-03: multiplies the override spread on rollover / week-open bars
  colorIndex?: number; // optional index for uniqueTradeColors on live chart
}

function findFirstBarAtOrAfter(candles: Candle[], targetTsMs: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].timestamp < targetTsMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Shared single-node trade simulation logic used by both the live chart simulator
 * (`simulateFlagProTrades`) and the walk-forward backtest (`simulateTimelineTrades`).
 */
export function simulateSingleNodeTrade(p: SingleNodeSimParams): SimulatedTradeSetup | null {
  const {
    box,
    isBuy,
    originAnchorPrice,
    entrySeries,
    exitSeries,
    atrSeries: atrSource,
    settings,
    pointSize,
    pipSize,
    digits,
    searchStartTimeMs,
    firstSightingMs,
    priorSameDirFromMs,
    searchEndTimeMs,
    spreadPriceOverride,
    spreadMultiplier,
    colorIndex = 0,
  } = p;

  if (entrySeries.length < 5) return null;

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const fallbackSpread = Math.max(0, settings.estimatedSpreadPips * safePip);
  const hasSpreadOverride = spreadPriceOverride !== undefined;
  const fixedOverrideSpread = hasSpreadOverride ? Math.max(0, spreadPriceOverride) : 0;

  const role = resolveSimulationRoleTag(box);
  const isGoldenKing = isQualifiedGoldenKing(
    box.tf,
    role,
    settings,
    box.nodeTypeKey || box.displayLabel
  );

  const bStartIdx = Math.max(0, findBarIndexMs(entrySeries, box.t1Ms));
  const formEndMs = box.formationTimeMs > 0 ? box.formationTimeMs : box.t1Ms;
  const bEndIdx = Math.max(bStartIdx, findBarIndexMs(entrySeries, formEndMs));

  const boxHeight = Math.abs(box.top - box.bottom);
  const entryPrice = isBuy ? box.top : box.bottom;
  const tfMs = FLAGPRO_TF_SECONDS[box.tf] * 1000;
  const baseTimeMs = formEndMs;
  let confirmTimeMs = box.confirmationTimeMs;
  if (confirmTimeMs <= 0 || confirmTimeMs < baseTimeMs) {
    confirmTimeMs = baseTimeMs;
  }

  let confirmIdx = findBarIndexMs(entrySeries, confirmTimeMs);
  if (confirmIdx < 0) confirmIdx = bEndIdx;

  const scanAnchorMs =
    priorSameDirFromMs !== undefined &&
    (searchStartTimeMs === undefined || priorSameDirFromMs <= searchStartTimeMs)
      ? Math.max(confirmTimeMs, priorSameDirFromMs)
      : searchStartTimeMs !== undefined
      ? Math.max(confirmTimeMs, searchStartTimeMs)
      : confirmTimeMs;

  const waitAnchorMs =
    searchStartTimeMs !== undefined ? Math.max(confirmTimeMs, searchStartTimeMs) : confirmTimeMs;

  // E-04: wait/limit deadlines anchor on the node's FIRST sighting (timeline interval 0), so a
  // rename mid-life cannot restart an already-expired order. The entry scan itself stays
  // interval-anchored (waitAnchorMs / scanAnchorMs).
  const deadlineAnchorMs =
    firstSightingMs !== undefined ? Math.max(confirmTimeMs, firstSightingMs) : waitAnchorMs;

  let scanStartIdx = confirmIdx;
  if (scanAnchorMs > confirmTimeMs) {
    scanStartIdx = findFirstBarAtOrAfter(entrySeries, scanAnchorMs);
    if (scanStartIdx >= entrySeries.length) return null;
  }

  const minDeparturePrice = isBuy
    ? entryPrice + boxHeight * 0.15
    : entryPrice - boxHeight * 0.15;

  let isEntered = false;
  let entryBarIdx = -1;
  let departedBar = -1;
  let entryTimeMs = 0;
  let entryBarSpread = hasSpreadOverride ? fixedOverrideSpread : fallbackSpread;
  let entrySpreadPips = hasSpreadOverride
    ? Number((fixedOverrideSpread / safePip).toFixed(2))
    : settings.estimatedSpreadPips;
  const maxBoxTimeMs = deadlineAnchorMs + tfMs * 60;

  const boxBreakTs =
    box.isMitigated && box.mitigationTimeMs && box.mitigationTimeMs > 0
      ? box.mitigationTimeMs
      : 0;

  for (let k = scanStartIdx; k < entrySeries.length; k++) {
    const c = entrySeries[k];
    if (c.timestamp < scanAnchorMs) continue;
    const allowEntryOnBar = searchStartTimeMs === undefined || c.timestamp >= searchStartTimeMs;
    if (searchEndTimeMs !== undefined && c.timestamp >= searchEndTimeMs) break;
    if (boxBreakTs > 0 && c.timestamp > boxBreakTs) break;
    if (departedBar < 0 && allowEntryOnBar && c.timestamp > maxBoxTimeMs) break;

    const barSpread = hasSpreadOverride
      ? fixedOverrideSpread * (spreadMultiplier?.(c.timestamp) ?? 1)
      : c.spread && c.spread > 0
      ? c.spread * pointSize
      : fallbackSpread;

    if (departedBar < 0) {
      if (k > bEndIdx) {
        if (
          c.timestamp > confirmTimeMs &&
          (isBuy ? c.low < box.bottom : c.high > box.top)
        ) {
          break;
        }
      }

      const didDepart = isBuy
        ? c.high >= minDeparturePrice
        : c.low <= minDeparturePrice;

      if (didDepart) {
        departedBar = k;
      } else if (allowEntryOnBar && c.timestamp > deadlineAnchorMs + tfMs * 40) {
        break;
      }
    } else {
      const touchedEntry =
        allowEntryOnBar &&
        (isBuy ? c.low + barSpread <= entryPrice : c.high >= entryPrice);

      if (touchedEntry) {
        isEntered = true;
        entryBarIdx = k;
        entryTimeMs = c.timestamp;
        entryBarSpread = barSpread;
        entrySpreadPips = Number((barSpread / safePip).toFixed(2));
        break;
      }

      if (isBuy && c.low < box.bottom) break;
      if (!isBuy && c.high > box.top) break;

      if (allowEntryOnBar) {
        // E-04: when firstSightingMs is known (backtest), the limit deadline anchors on the
        // first sighting, not on a possibly later re-departure after a rename.
        const departAnchorMs =
          firstSightingMs !== undefined
            ? deadlineAnchorMs
            : searchStartTimeMs !== undefined
            ? Math.max(entrySeries[departedBar].timestamp, waitAnchorMs)
            : entrySeries[departedBar].timestamp;
        const maxLimitMs = departAnchorMs + tfMs * Math.max(5, settings.limitExpirationBars);
        if (c.timestamp > maxLimitMs) break;
      }
    }
  }

  if (!isEntered || entryBarIdx < 0) return null;

  let patternHigh = box.top;
  let patternLow = box.bottom;

  if (box.isOInner && originAnchorPrice > 0) {
    if (originAnchorPrice > patternHigh) patternHigh = originAnchorPrice;
    if (originAnchorPrice < patternLow) patternLow = originAnchorPrice;
  }

  for (let ck = bStartIdx; ck <= bEndIdx && ck < entrySeries.length; ck++) {
    if (entrySeries[ck].high > patternHigh) patternHigh = entrySeries[ck].high;
    if (entrySeries[ck].low < patternLow) patternLow = entrySeries[ck].low;
  }

  const atrSeries = typeof atrSource === 'function' ? atrSource() : atrSource;
  // E-08: no silent 1m substitution for an empty HTF ATR series — the trade is flagged
  // `atrInsufficient` upstream and the ATR modes degrade to the fixed-pips buffer.

  const activeSlPrice = calculateSetupStopLoss({
    isBuy,
    entryPrice,
    patternHigh,
    patternLow,
    boxHeight,
    evalTimeMs: formEndMs,
    atrCandles: atrSeries,
    settings,
    pipSize: safePip,
    pointSize,
    digits,
  });

  const activeRisk = Math.max(pointSize * 2, Math.abs(entryPrice - activeSlPrice));
  const activeRiskPips = activeRisk / safePip;

  const waitBarsToEntry = Math.max(
    1,
    Math.round((entryTimeMs - waitAnchorMs) / Math.max(60_000, tfMs))
  );

  const effectiveExitSeries =
    exitSeries.length > 2 && entryTimeMs >= exitSeries[0].timestamp
      ? exitSeries
      : entrySeries;

  let exitStartIdx = Math.max(0, findBarIndexMs(effectiveExitSeries, entryTimeMs) + 1);
  let fillBar = entrySeries[entryBarIdx];

  // The entry candle may be coarser than the exit series. Find the first fine candle inside it that
  // really touches the entry, so SL/TP/MFE are not evaluated on minutes before the order was filled.
  if (effectiveExitSeries !== entrySeries) {
    const entryBarEndMs =
      entryBarIdx + 1 < entrySeries.length
        ? entrySeries[entryBarIdx + 1].timestamp
        : entryBarIdx > 0
        ? entryTimeMs + (entryTimeMs - entrySeries[entryBarIdx - 1].timestamp)
        : entryTimeMs + tfMs;
    for (
      let j = findFirstBarAtOrAfter(effectiveExitSeries, entryTimeMs);
      j < effectiveExitSeries.length && effectiveExitSeries[j].timestamp < entryBarEndMs;
      j++
    ) {
      const fc = effectiveExitSeries[j];
      const fcSpread = hasSpreadOverride
        ? fixedOverrideSpread * (spreadMultiplier?.(fc.timestamp) ?? 1)
        : fc.spread && fc.spread > 0
        ? fc.spread * pointSize
        : fallbackSpread;
      const touched = isBuy ? fc.low + fcSpread <= entryPrice : fc.high >= entryPrice;
      if (touched) {
        fillBar = fc;
        entryTimeMs = fc.timestamp;
        entryBarSpread = fcSpread;
        entrySpreadPips = Number((fcSpread / safePip).toFixed(2));
        exitStartIdx = j + 1;
        break;
      }
    }
  }

  const slModesMap = {} as Record<StopLossMode, SingleSlModeOutcome>;
  let activeTpTimes: number[] = new Array(TP_COUNT).fill(0);

  for (const mode of STOP_LOSS_MODES_ORDER) {
    const mSl =
      mode === settings.slMode
        ? activeSlPrice
        : calculateSetupStopLoss({
            isBuy,
            entryPrice,
            patternHigh,
            patternLow,
            boxHeight,
            evalTimeMs: formEndMs,
            atrCandles: atrSeries,
            settings,
            pipSize: safePip,
            pointSize,
            digits,
            overrideMode: mode,
          });
    const mRisk = Math.max(pointSize * 2, Math.abs(entryPrice - mSl));
    const mRiskPips = mRisk / safePip;
    // Entry, context and ATR are always evaluated afresh. Reuse only identical resolved stops.
    const saved = p.closed;
    if (saved && saved.entryTimeMs === entryTimeMs && saved.entryPrice === entryPrice &&
        saved.isBuy === isBuy && saved.modes[mode].slPrice === mSl) {
      const prior = saved.modes[mode];
      const times = prior.tpTimes!.slice();
      slModesMap[mode] = {...prior, tpTimes: times, maeBeforeTp: prior.maeBeforeTp!.slice()};
      if (mode === settings.slMode) activeTpTimes = times;
      continue;
    }
    const entryBarHitSl = isBuy
      ? fillBar.low <= mSl
      : fillBar.high + entryBarSpread >= mSl;
    if (entryBarHitSl) {
      // Broker parity: the entry candle gapping through the stop fills at its open (+ spread for SELL).
      const entryGapExit = isBuy
        ? Math.min(mSl, fillBar.open)
        : Math.max(mSl, fillBar.open + entryBarSpread);
      const entryStopR = Number(
        ((isBuy ? entryGapExit - entryPrice : entryPrice - entryGapExit) / mRisk).toFixed(4)
      );
      const entryMaeR = Number(Math.max(1, -entryStopR).toFixed(3));
      slModesMap[mode] = {
        mode,
        slPrice: mSl,
        riskPrice: mRisk,
        riskPips: Number(mRiskPips.toFixed(1)),
        hitTP: 0,
        isClosed: true,
        exitTimeMs: entryTimeMs,
        exitPrice: entryGapExit,
        standardR: entryStopR,
        scaleOutHitTP: 0,
        scaleOutAvgR: entryStopR,
        outcomeLabel: 'Loss_SL',
        maeR: entryMaeR,
        maeTimeMs: entryTimeMs,
        mfeR: 0,
        mfeTimeMs: entryTimeMs,
        scaleOutClosed: true,
        scaleOutExitTimeMs: entryTimeMs,
        scaleOutMaeR: entryMaeR,
        beOnlyHitTP: 0,
        beOnlyClosed: true,
        beOnlyExitTimeMs: entryTimeMs,
        beOnlyMaeR: entryMaeR,
        tpTimes: new Array(TP_COUNT).fill(0),
        maeBeforeTp: new Array(TP_COUNT).fill(0),
        stoppedOut: true,
      };
      if (mode === settings.slMode) {
        activeTpTimes = new Array(TP_COUNT).fill(0);
      }
      continue;
    }
    const sim = simulateSingleModeLifecycle({
      mode,
      isBuy,
      entryPrice,
      slPrice: mSl,
      risk: mRisk,
      riskPips: mRiskPips,
      exitSeries: effectiveExitSeries,
      exitStartIdx,
      pointSize,
      fallbackSpread,
      spreadPriceOverride,
      spreadMultiplier,
      entryBar: fillBar,
      entryBarSpread,
      entryTimeMs,
    });
    slModesMap[mode] = sim.outcome;
    if (mode === settings.slMode) {
      activeTpTimes = sim.tpTimes;
    }
  }

  const activeOutcome = slModesMap[settings.slMode];

  let rejectedReason = evaluateSetupFilterRejection(
    role,
    entryTimeMs,
    activeRiskPips,
    settings
  );
  if (TRADE_FILTERS_ACTIVE && !rejectedReason && settings.onlyTradeKings && !isGoldenKing) {
    rejectedReason = 'خارج از لیست سلاطین برگزیده (Kings Only)';
  }
  if (!rejectedReason && settings.minStopPips > 0 && activeOutcome.riskPips < settings.minStopPips) {
    rejectedReason = `حداقل استاپ مجاز (${settings.minStopPips} پیپ)`;
  }

  const sign = isBuy ? 1 : -1;
  return {
    id: `tr_${box.id}_${entryTimeMs}`,
    boxId: box.id,
    boxName: box.boxName,
    roleTag: role,
    conciseRole: box.conciseRoleTag,
    originSourceTfTag: box.originSourceTfTag,
    tf: box.tf,
    tfTag: box.tfTag,
    isBuy,
    boxStartTimeMs: box.t1Ms,
    confirmTimeMs,
    entryTimeMs,
    waitBarsToEntry,
    entryPrice,
    slPrice: activeSlPrice,
    risk: activeRisk,
    riskPips: Number(activeRiskPips.toFixed(1)),
    spreadPips: entrySpreadPips,
    tp1: entryPrice + sign * activeRisk * TP_R_MULTIPLIERS[0],
    tp2: entryPrice + sign * activeRisk * TP_R_MULTIPLIERS[1],
    tp3: entryPrice + sign * activeRisk * TP_R_MULTIPLIERS[2],
    tp4: entryPrice + sign * activeRisk * TP_R_MULTIPLIERS[3],
    tp5: entryPrice + sign * activeRisk * TP_R_MULTIPLIERS[4],
    tp6: entryPrice + sign * activeRisk * TP_R_MULTIPLIERS[5],
    tp1TimeMs: activeTpTimes[0] ?? 0,
    tp2TimeMs: activeTpTimes[1] ?? 0,
    tp3TimeMs: activeTpTimes[2] ?? 0,
    tp4TimeMs: activeTpTimes[3] ?? 0,
    tp5TimeMs: activeTpTimes[4] ?? 0,
    tp6TimeMs: activeTpTimes[5] ?? 0,
    mfeR: activeOutcome.mfeR ?? 0,
    mfeTimeMs: activeOutcome.mfeTimeMs ?? 0,
    hitTP: activeOutcome.hitTP,
    isClosed: activeOutcome.isClosed,
    exitTimeMs: activeOutcome.exitTimeMs,
    realizedR: activeOutcome.standardR,
    scaleOutAvgR: activeOutcome.scaleOutAvgR,
    smartScore: calculateSmartSetupScore(role, entryTimeMs, activeRiskPips),
    isGoldenKing,
    rejectedByChartFilter: rejectedReason,
    passesRoleFilter: box.passesRoleFilter,
    nodeName: box.displayLabel,
    nodeTypeKey: box.nodeTypeKey ?? box.displayLabel,
    identity: box.identity ?? buildNodeIdentity(box, settings),
    slModes: slModesMap,
    passport: box.passport,
    color: settings.uniqueTradeColors
      ? getDistinctTradeColor(colorIndex)
      : isBuy
      ? '#00e676'
      : '#ff5252',
  };
}
