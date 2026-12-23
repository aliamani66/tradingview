import {
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProTimeframe,
} from '../types';

export const SWAP_TF_STEP_IDX: Record<FlagProTimeframe, number> = {
  '1W': 0,
  '1D': 1,
  '4h': 2,
  '1h': 3,
  '15m': 4,
  '5m': 5,
  '1m': 6,
};

export interface FindSwapCandidateParams {
  boxes: readonly FlagBoxItem[];
  srcIdx: number;
  srcIsBull: boolean;
  startSearchMs: number;
  breakTimeMs: number;
  breakPrice: number;
  pipSize: number;
  /** Optional pre-filtered subset of indices into `boxes` (must be a superset of all valid candidates). */
  candidateIndices?: ArrayLike<number>;
  candidateCount?: number;
  /** Optional price range query on `[fromMs, toMs]` to reject post-break boxes formed on a reversed leg. */
  getPriceRange?: (fromMs: number, toMs: number) => { high: number; low: number } | null;
}

/**
 * Selects the best opposite-direction Swap candidate for a broken box within ±2 TF steps,
 * requiring true break of the prior node's edge (no 50% height inflation), causal ordering
 * so outer boxes cannot swap inner pullback micro-nodes, and strict same-TF priority.
 */
export function findBestSwapCandidateIndex(params: FindSwapCandidateParams): number {
  const {
    boxes,
    srcIdx,
    srcIsBull,
    startSearchMs,
    breakTimeMs,
    breakPrice,
    pipSize,
    candidateIndices,
    candidateCount,
    getPriceRange,
  } = params;

  const srcBox = boxes[srcIdx];
  if (!srcBox) return -1;

  const wantBull = !srcIsBull;
  const srcStep = SWAP_TF_STEP_IDX[srcBox.tf];
  const srcTfMs = FLAGPRO_TF_SECONDS[srcBox.tf] * 1000;
  const srcStart = srcBox.shapeStartMs ?? srcBox.t1Ms;
  const srcPivotStartMs = Math.min(
    srcBox.topPivotTimeMs || srcStart,
    srcBox.bottomPivotTimeMs || srcStart
  );
  const srcTop = srcBox.top;
  const srcBottom = srcBox.bottom;
  const srcHeight = Math.max(0, srcTop - srcBottom);
  const srcId = srcBox.id;
  const edgeTol = pipSize * 2;

  let bestIdx = -1;
  let bestCand: FlagBoxItem | undefined;
  let bestCandPivotStartMs = 0;
  let bestIsEdgeStraddle = false;
  let bestTier = 99;
  let bestDirectRank = 99;
  let bestCaseRank = 99;
  let bestTimeDist = Number.POSITIVE_INFINITY;

  const total = candidateIndices ? (candidateCount ?? candidateIndices.length) : boxes.length;

  for (let i = 0; i < total; i++) {
    const k = candidateIndices ? candidateIndices[i] : i;
    if (k === srcIdx) continue;
    const cand = boxes[k];
    if (cand.isBullish !== wantBull) continue;

    const stepDiff = SWAP_TF_STEP_IDX[cand.tf] - srcStep;
    // Upward TF jump (e.g. M1 -> H1) stays capped at 2 steps; downward (e.g. H1 -> M1) is allowed
    // strictly on the broken edge when no closer TF candidate exists.
    if (stepDiff < -2) continue;

    // Hard Law 1: A Swap MUST actually break the invalidated edge of `srcBox`:
    // - Bullish `srcBox` (`breakPrice = srcBottom`): Bearish Swap must reach/cross `srcBottom` (`cand.bottom <= breakPrice + edgeTol`)
    // - Bearish `srcBox` (`breakPrice = srcTop`): Bullish Swap must reach/cross `srcTop` (`cand.top >= breakPrice - edgeTol`)
    if (wantBull) {
      if (cand.top < breakPrice - edgeTol) continue;
    } else {
      if (cand.bottom > breakPrice + edgeTol) continue;
    }

    const candTfMs = FLAGPRO_TF_SECONDS[cand.tf] * 1000;
    const candStart = cand.shapeStartMs ?? cand.t1Ms;
    const candPivotStartMs = Math.min(
      cand.topPivotTimeMs || candStart,
      cand.bottomPivotTimeMs || candStart
    );
    if (candStart < startSearchMs - candTfMs) continue;
    if (cand.formationTimeMs < srcBox.formationTimeMs) continue;
    // Prevent an outer HTF box from becoming a Swap of a smaller node formed inside its own pullback
    if (stepDiff < 0) {
      if (candPivotStartMs < srcBox.formationTimeMs) continue;
    } else if (candPivotStartMs <= srcPivotStartMs) {
      continue;
    }

    // Candidate mitigated strictly before `breakTimeMs` was already dead before `srcBox` broke
    if (cand.isMitigated && (cand.mitigationTimeMs ?? 0) > 0 && (cand.mitigationTimeMs ?? 0) < breakTimeMs) {
      continue;
    }

    const candActiveEndMs = Math.max(cand.confirmationTimeMs || 0, cand.formationTimeMs, cand.t2Ms);
    if (cand.formationTimeMs < breakTimeMs && candActiveEndMs + candTfMs * 2 < breakTimeMs) {
      continue;
    }

    // Allow immediate post-break impulse + pullback formation (`break -> pullback to broken edge -> continuation`),
    // bounded by the candidate's own timeframe so a smaller-TF node formed on a later swing/leg cannot swap an older HTF break.
    const maxPostBreakLagMs =
      stepDiff > 2
        ? candTfMs * 3
        : stepDiff > 0
        ? Math.min(srcTfMs * 2, candTfMs * 4)
        : candTfMs * 2;
    if (Math.min(candStart, candPivotStartMs) > breakTimeMs + maxPostBreakLagMs) continue;

    const isDirectRs = srcId !== '' && cand.rsParentBoxId === srcId;

    // Direct edge straddle (`breakPrice` sits inside `[cand.bottom - edgeTol, cand.top + edgeTol]`)
    const isEdgeStraddle =
      breakPrice >= cand.bottom - edgeTol && breakPrice <= cand.top + edgeTol;

    // Post-break underside/topside pullback kiss right to `breakPrice` after breaking past it
    let isPostBreakRetest = false;
    if (stepDiff <= 2 && !isEdgeStraddle && candPivotStartMs >= breakTimeMs - candTfMs) {
      const retestTol = Math.max(
        edgeTol,
        Math.min(srcHeight * 0.25, Math.max(0, cand.top - cand.bottom) * 0.5)
      );
      isPostBreakRetest = wantBull
        ? cand.top > breakPrice && cand.bottom <= breakPrice + retestTol
        : cand.bottom < breakPrice && cand.top >= breakPrice - retestTol;
    }
    if (!isEdgeStraddle && !isPostBreakRetest) continue;

    // Hard Law 2 (Same-Leg Law): if `cand` starts strictly AFTER `breakTimeMs`, price must NOT have
    // already spiked past `cand` and reversed into the opposite leg before `cand` started.
    if (getPriceRange && candPivotStartMs > breakTimeMs) {
      const priorRange = getPriceRange(breakTimeMs, candPivotStartMs - 1);
      if (priorRange) {
        if (wantBull && priorRange.high > cand.top + edgeTol) continue;
        if (!wantBull && priorRange.low < cand.bottom - edgeTol) continue;
      }
    }

    const absStep = Math.abs(stepDiff);
    const tier =
      stepDiff === 0
        ? isDirectRs
          ? 0
          : 1
        : absStep + 1;

    const directRank = isDirectRs ? 0 : 1;
    const caseRank = isEdgeStraddle ? 0 : 1;
    const timeDist = Math.min(
      Math.abs(candPivotStartMs - breakTimeMs),
      Math.abs(cand.formationTimeMs - breakTimeMs)
    );

    let isBetter = false;
    if (bestIdx < 0 || !bestCand) {
      isBetter = true;
    } else {
      const candEnclosesBest =
        cand.bottom <= bestCand.bottom &&
        cand.top >= bestCand.top &&
        (cand.top - cand.bottom) > (bestCand.top - bestCand.bottom);
      const bestEnclosesCand =
        bestCand.bottom <= cand.bottom &&
        bestCand.top >= cand.top &&
        (bestCand.top - bestCand.bottom) > (cand.top - cand.bottom);

      // Earlier completed edge-straddle breaker takes precedence over a later separate box
      // that did NOT enclose it (`!(late.bottom <= early.bottom && late.top >= early.top)`).
      const candEarlierNonEnclosed =
        isEdgeStraddle &&
        cand.formationTimeMs <= bestCandPivotStartMs &&
        !(bestCand.bottom <= cand.bottom && bestCand.top >= cand.top);
      const bestEarlierNonEnclosed =
        bestIsEdgeStraddle &&
        bestCand.formationTimeMs <= candPivotStartMs &&
        !(cand.bottom <= bestCand.bottom && cand.top >= bestCand.top);

      if (candEarlierNonEnclosed && !bestEarlierNonEnclosed) {
        isBetter = true;
      } else if (bestEarlierNonEnclosed && !candEarlierNonEnclosed) {
        isBetter = false;
      } else if (tier === bestTier && candEnclosesBest && !bestEnclosesCand) {
        isBetter = true;
      } else if (tier === bestTier && bestEnclosesCand && !candEnclosesBest) {
        isBetter = false;
      } else {
        isBetter =
          tier < bestTier ||
          (tier === bestTier &&
            (directRank < bestDirectRank ||
              (directRank === bestDirectRank &&
                (caseRank < bestCaseRank ||
                  (caseRank === bestCaseRank &&
                    (timeDist < bestTimeDist || (timeDist === bestTimeDist && k < bestIdx)))))));
      }
    }

    if (isBetter) {
      bestCand = cand;
      bestCandPivotStartMs = candPivotStartMs;
      bestIsEdgeStraddle = isEdgeStraddle;
      bestTier = tier;
      bestDirectRank = directRank;
      bestCaseRank = caseRank;
      bestTimeDist = timeDist;
      bestIdx = k;
    }
  }

  return bestIdx;
}
