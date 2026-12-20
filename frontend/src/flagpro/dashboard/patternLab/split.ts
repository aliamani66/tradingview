import { resolveEffectiveRForExitModel, type ExitStrategyModel } from '../analyticsEngine';
// Keep research independent of React dashboard imports in the worker.
const LOCKBOX_TAIL_RATIO = 0.2;
import {
  STOP_LOSS_MODES_ORDER,
  type SimulatedTradeSetup,
  type SingleSlModeOutcome,
  type StopLossMode,
} from '../../types';

export interface PatternLabDevDataset {
  readonly cutoffMs: number;
  readonly exclusiveEndMs: number;
  readonly rows: SimulatedTradeSetup[];
}

export interface SplitPatternLabResult {
  cutoffMs: number;
  exclusiveEndMs: number;
  devDataset: PatternLabDevDataset;
  vaultRows: SimulatedTradeSetup[];
  maskedCrossingCount: number;
}

export interface SliceExcludedCounts {
  outsideWindow: number;
  purgedBoundaryOpen: number;
  noEligibleModels: number;
  openInSlice: number;
}

export interface SliceDatasetParams {
  rows: SimulatedTradeSetup[];
  startMs: number;
  endMs: number;
  purgeMs: number;
  mode: 'discovery' | 'single_model';
  /** Optional hook defined for PL-09/PL-26: eligible SL modes valid at entry time per setup ID. */
  eligibleSlMaskById?: Readonly<Record<string, readonly StopLossMode[]>>;
  allowedSlModes?: readonly StopLossMode[];
  allowedExitModels?: readonly ExitStrategyModel[];
  fixedSlMode?: StopLossMode;
  fixedExitModel?: ExitStrategyModel;
}

export interface SliceDatasetResult {
  startMs: number;
  endMs: number;
  effectiveEndMs: number;
  purgeMs: number;
  rows: SimulatedTradeSetup[];
  excluded: SliceExcludedCounts;
}

const DEFAULT_DISCOVERY_EXITS: readonly ExitStrategyModel[] = [
  'scale_out_be',
  'scale_25_tp1_75_tp2',
  'scale_50_tp1_50_tp2',
  'scale_25_tp1_75_tp3',
  'scale_50_tp1_50_tp3',
  'scale_25_tp1_75_tp5',
  'scale_50_tp1_50_tp5',
  'scale_25_tp1_75_tp6',
  'scale_50_tp1_50_tp6',
];

function isStrictlyBefore(exitTimeMs: unknown, isClosed: unknown, cutoffExclusiveMs: number): boolean {
  return (
    isClosed === true &&
    typeof exitTimeMs === 'number' &&
    Number.isFinite(exitTimeMs) &&
    exitTimeMs > 0 &&
    exitTimeMs < cutoffExclusiveMs
  );
}

function allTracksClosedStrictlyBefore(
  track: SingleSlModeOutcome | undefined,
  cutoffExclusiveMs: number
): boolean {
  if (!track) return false;
  const fixedOk = isStrictlyBefore(track.exitTimeMs, track.isClosed, cutoffExclusiveMs);
  const scaleOk =
    track.scaleOutClosed === undefined
      ? fixedOk
      : isStrictlyBefore(track.scaleOutExitTimeMs, track.scaleOutClosed, cutoffExclusiveMs);
  const beOk =
    track.beOnlyClosed === undefined
      ? fixedOk
      : isStrictlyBefore(track.beOnlyExitTimeMs, track.beOnlyClosed, cutoffExclusiveMs);
  return fixedOk && scaleOk && beOk;
}

function maskSlTrackAsOf(
  track: SingleSlModeOutcome,
  cutoffExclusiveMs: number
): { masked: SingleSlModeOutcome; wasMasked: boolean } {
  const fixedOk = isStrictlyBefore(track.exitTimeMs, track.isClosed, cutoffExclusiveMs);
  const scaleOk =
    track.scaleOutClosed === undefined
      ? fixedOk
      : isStrictlyBefore(track.scaleOutExitTimeMs, track.scaleOutClosed, cutoffExclusiveMs);
  const beOk =
    track.beOnlyClosed === undefined
      ? fixedOk
      : isStrictlyBefore(track.beOnlyExitTimeMs, track.beOnlyClosed, cutoffExclusiveMs);

  const tpTimesLeak = Array.isArray(track.tpTimes)
    ? track.tpTimes.some((t) => typeof t === 'number' && t >= cutoffExclusiveMs)
    : false;

  if (fixedOk && scaleOk && beOk && !tpTimesLeak) {
    return { masked: { ...track }, wasMasked: false };
  }

  const next: SingleSlModeOutcome = { ...track };
  if (!fixedOk) {
    next.isClosed = false;
    next.hitTP = 0;
    next.standardR = 0;
    next.exitTimeMs = 0;
    next.exitPrice = 0;
    next.outcomeLabel = 'Open_Trade';
  }
  if (!scaleOk) {
    next.scaleOutClosed = false;
    next.scaleOutAvgR = 0;
    next.scaleOutExitTimeMs = undefined;
    next.scaleOutHitTP = 0;
    next.scaleOutMaeR = 0;
  }
  if (!beOk) {
    next.beOnlyClosed = false;
    next.beOnlyExitTimeMs = undefined;
    next.beOnlyHitTP = 0;
    next.beOnlyMaeR = 0;
  }
  // Strip excursion & future TP touch arrays whenever any track crosses or remains open at cutoff
  next.maeR = 0;
  next.maeTimeMs = undefined;
  next.mfeR = 0;
  next.mfeTimeMs = undefined;
  next.tpTimes = undefined;
  next.maeBeforeTp = undefined;
  return { masked: next, wasMasked: true };
}

/**
 * Clone a trade setup and strip all outcome information not strictly resolved before cutoffExclusiveMs.
 */
export function maskSetupAsOf(
  setup: SimulatedTradeSetup,
  cutoffExclusiveMs: number
): { setup: SimulatedTradeSetup; wasMasked: boolean } {
  const clone: SimulatedTradeSetup = { ...setup };
  let wasMasked = false;

  if (setup.slModes) {
    const nextSlModes: Record<StopLossMode, SingleSlModeOutcome> = {} as Record<
      StopLossMode,
      SingleSlModeOutcome
    >;
    for (const mode of STOP_LOSS_MODES_ORDER) {
      const tr = setup.slModes[mode];
      if (!tr) continue;
      const { masked, wasMasked: trackMasked } = maskSlTrackAsOf(tr, cutoffExclusiveMs);
      nextSlModes[mode] = masked;
      if (trackMasked) wasMasked = true;
    }
    clone.slModes = nextSlModes;
  }

  const rec = clone as unknown as Record<string, unknown>;
  const topExit = rec.exitTimeMs;
  const topClosed = rec.isClosed;
  if (
    wasMasked ||
    (topExit !== undefined && !isStrictlyBefore(topExit, topClosed ?? true, cutoffExclusiveMs))
  ) {
    if ('exitTimeMs' in rec) rec.exitTimeMs = 0;
    if ('isClosed' in rec) rec.isClosed = false;
    if ('outcomeLabel' in rec) rec.outcomeLabel = 'Open_Trade';
    if ('hitTP' in rec) rec.hitTP = 0;
    if ('standardR' in rec) rec.standardR = 0;
    if ('scaleOutAvgR' in rec) rec.scaleOutAvgR = 0;
    if ('scaleOutHitTP' in rec) rec.scaleOutHitTP = 0;
    if ('maeR' in rec) rec.maeR = 0;
    if ('mfeR' in rec) rec.mfeR = 0;
    wasMasked = true;
  }

  return { setup: clone, wasMasked };
}

/**
 * Always split raw evaluated trades into 80% DevDataset and 20% vault using the reference lockbox cutoff.
 * Post-cutoff outcomes on crossing dev entries are completely stripped so discovery never sees tail data.
 * Input array and objects are never mutated.
 */
export function splitPatternLabDataset(params: {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
}): SplitPatternLabResult {
  const { pool, minTimeMs, maxTimeMs } = params;
  const exclusiveEndMs = maxTimeMs + 1;
  if (!(maxTimeMs > minTimeMs) || pool.length === 0) {
    return {
      cutoffMs: maxTimeMs,
      exclusiveEndMs,
      devDataset: { cutoffMs: maxTimeMs, exclusiveEndMs, rows: [] },
      vaultRows: [],
      maskedCrossingCount: 0,
    };
  }

  const cutoffMs =
    minTimeMs + Math.round((maxTimeMs - minTimeMs) * (1 - LOCKBOX_TAIL_RATIO));

  const devRows: SimulatedTradeSetup[] = [];
  const vaultRows: SimulatedTradeSetup[] = [];
  let maskedCrossingCount = 0;

  for (const s of pool) {
    if (s.entryTimeMs >= cutoffMs && s.entryTimeMs < exclusiveEndMs) {
      vaultRows.push(s);
      continue;
    }
    if (s.entryTimeMs >= minTimeMs && s.entryTimeMs < cutoffMs) {
      const { setup, wasMasked } = maskSetupAsOf(s, cutoffMs);
      if (wasMasked) maskedCrossingCount += 1;
      devRows.push(setup);
    }
  }

  return {
    cutoffMs,
    exclusiveEndMs,
    devDataset: {
      cutoffMs,
      exclusiveEndMs,
      rows: devRows,
    },
    vaultRows,
    maskedCrossingCount,
  };
}

/**
 * Slice a dataset strictly within [startMs, endMs - purgeMs) using entry time for membership.
 * - In 'discovery' mode: every eligible model must be definitely closed STRICTLY before effectiveEndMs (exit === effectiveEndMs is open!).
 * - In 'single_model' mode: evaluates only the fixed (slMode, exitModel); other SL modes staying open do not exclude the trade.
 */
export function sliceDatasetAsOf(params: SliceDatasetParams): SliceDatasetResult {
  const effectiveEndMs = params.endMs - Math.max(0, params.purgeMs);
  const allowedSl = params.allowedSlModes ?? STOP_LOSS_MODES_ORDER;
  const allowedExits = params.allowedExitModels ?? DEFAULT_DISCOVERY_EXITS;

  const excluded: SliceExcludedCounts = {
    outsideWindow: 0,
    purgedBoundaryOpen: 0,
    noEligibleModels: 0,
    openInSlice: 0,
  };
  const rows: SimulatedTradeSetup[] = [];

  for (const s of params.rows) {
    if (!(s.entryTimeMs >= params.startMs && s.entryTimeMs < effectiveEndMs)) {
      excluded.outsideWindow += 1;
      continue;
    }

    if (params.mode === 'discovery') {
      const maskedForSetup = params.eligibleSlMaskById?.[s.id];
      const eligibleSl = maskedForSetup
        ? allowedSl.filter((m) => maskedForSetup.includes(m))
        : allowedSl;

      if (eligibleSl.length === 0 || allowedExits.length === 0) {
        excluded.noEligibleModels += 1;
        continue;
      }

      let hasValidTrack = false;
      let anyOpenAtBoundary = false;

      for (const slMode of eligibleSl) {
        const track = s.slModes?.[slMode];
        if (!track) {
          anyOpenAtBoundary = true;
          continue;
        }
        hasValidTrack = true;
        if (!allTracksClosedStrictlyBefore(track, effectiveEndMs)) {
          anyOpenAtBoundary = true;
          break;
        }
        for (const exitModel of allowedExits) {
          const eff = resolveEffectiveRForExitModel(s, exitModel, slMode);
          if (!isStrictlyBefore(eff.effectiveExitTimeMs, eff.effectiveIsClosed, effectiveEndMs)) {
            anyOpenAtBoundary = true;
            break;
          }
        }
        if (anyOpenAtBoundary) break;
      }

      if (!hasValidTrack) {
        excluded.noEligibleModels += 1;
        continue;
      }
      if (anyOpenAtBoundary) {
        excluded.purgedBoundaryOpen += 1;
        continue;
      }
      rows.push(maskSetupAsOf(s, effectiveEndMs).setup);
    } else {
      const slMode = params.fixedSlMode ?? 'atr_buffer';
      const exitModel = params.fixedExitModel ?? 'scale_out_be';
      const eff = resolveEffectiveRForExitModel(s, exitModel, slMode);
      const closedBefore = isStrictlyBefore(
        eff.effectiveExitTimeMs,
        eff.effectiveIsClosed,
        effectiveEndMs
      );
      if (!closedBefore) {
        excluded.openInSlice += 1;
        continue;
      }
      rows.push(maskSetupAsOf(s, effectiveEndMs).setup);
    }
  }

  return {
    startMs: params.startMs,
    endMs: params.endMs,
    effectiveEndMs,
    purgeMs: Math.max(0, params.purgeMs),
    rows,
    excluded,
  };
}
