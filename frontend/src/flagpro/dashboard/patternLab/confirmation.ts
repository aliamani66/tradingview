import { weekStartMsUtc } from '../analyticsEngine';
import {
  bootstrapCenteredOneSidedP,
  bootstrapWeeklyMeanR,
  type WeeklyBootstrapResult,
} from './confidence';
import { summarizeNet, type NetQualitySummary } from './netQuality';

export interface ConfirmationTradeInput {
  readonly opportunityKey: string;
  readonly entryTimeMs: number;
  readonly isClosed: boolean;
  readonly netMoney: number;
  readonly riskMoney: number;
  readonly netR: number | null;
}

export interface ConfirmationCandidate {
  readonly executionKey: string;
  readonly trades: readonly ConfirmationTradeInput[];
}

export interface HolmRow {
  readonly executionKey: string;
  readonly rank: number;
  readonly pRaw: number;
  readonly pAdjusted: number;
  readonly holmPassed: boolean;
}

export interface ConfirmationRow {
  readonly executionKey: string;
  readonly closedCount: number;
  readonly activeWeeks: number;
  readonly netMoney: number;
  readonly meanNetR: number | null;
  readonly net: NetQualitySummary;
  readonly bootstrap: WeeklyBootstrapResult | null;
  readonly pRaw: number;
  readonly pAdjusted: number;
  readonly holmPassed: boolean;
  readonly passed: boolean;
  readonly reasonCode:
    | 'ok'
    | 'insufficient_trades'
    | 'insufficient_weeks'
    | 'zero_variance'
    | 'non_finite'
    | 'non_positive_net'
    | 'non_positive_mean_r'
    | 'pf_below_min'
    | 'ci95_low_not_positive'
    | 'holm_rejected';
}

export interface ConfirmationResult {
  readonly m: number;
  readonly alpha: number;
  readonly rows: readonly ConfirmationRow[];
  readonly acceptedExecutionKeys: readonly string[];
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Exact Holm step-down correction per spec §5.3:
 * Sort by `(pRaw ASC, executionKey ASC)`, 1-based rank `i = 1..m`,
 * `pAdj[i] = min(1, cumMax((m - i + 1) * pRaw[i]))`, pass iff `pAdj <= alpha`.
 */
export function applyHolmStepDown(
  items: readonly { executionKey: string; pRaw: number }[],
  alpha = 0.05
): HolmRow[] {
  const m = items.length;
  if (m === 0) return [];
  const sorted = [...items].sort(
    (a, b) => a.pRaw - b.pRaw || codePointCompare(a.executionKey, b.executionKey)
  );
  let cumMax = 0;
  return sorted.map((item, idx) => {
    const rank = idx + 1;
    const rawAdj = (m - rank + 1) * item.pRaw;
    cumMax = Math.min(1, Math.max(cumMax, rawAdj));
    return {
      executionKey: item.executionKey,
      rank,
      pRaw: item.pRaw,
      pAdjusted: cumMax,
      holmPassed: cumMax <= alpha,
    };
  });
}

/**
 * Evaluate the frozen shortlist independently on the held-out 3-month inner validation slice (PL-21).
 * Never reads outer/vault data, never re-orders or replaces failed candidates with runner-ups,
 * and keeps insufficient-sample candidates inside denominator `m` with `pRaw = 1`.
 */
export function confirmShortlist(params: {
  candidates: readonly ConfirmationCandidate[];
  seed?: number;
  alpha?: number;
  minTrades?: number;
  minWeeks?: number;
  minPfRatio?: readonly [number, number];
  pIterations?: number;
  ciIterations?: number;
}): ConfirmationResult {
  const { candidates } = params;
  const seed = params.seed ?? 7;
  const alpha = params.alpha ?? 0.05;
  const minTrades = params.minTrades ?? 12;
  const minWeeks = params.minWeeks ?? 6;
  const minPfRatio = params.minPfRatio ?? [11, 10];
  const pIterations = params.pIterations ?? 9999;
  const ciIterations = params.ciIterations ?? 2000;

  if (candidates.length === 0) {
    return { m: 0, alpha, rows: [], acceptedExecutionKeys: [] };
  }

  // Sort deterministically by executionKey so input/basket order never affects any hypothesis
  const sortedCandidates = [...candidates].sort((a, b) =>
    codePointCompare(a.executionKey, b.executionKey)
  );

  interface PartialEval {
    executionKey: string;
    closedCount: number;
    activeWeeks: number;
    net: NetQualitySummary;
    bootstrap: WeeklyBootstrapResult | null;
    pRaw: number;
    preReason: ConfirmationRow['reasonCode'];
  }

  const partials: PartialEval[] = [];
  for (const cand of sortedCandidates) {
    const seen = new Set<string>();
    const uniqueClosed = cand.trades.filter((t) => {
      if (!t.isClosed || seen.has(t.opportunityKey)) return false;
      seen.add(t.opportunityKey);
      return true;
    });
    const weeks = new Set(uniqueClosed.map((t) => weekStartMsUtc(t.entryTimeMs)));
    const net = summarizeNet(uniqueClosed, { midMs: 0, minPfRatio });

    if (uniqueClosed.length < minTrades) {
      partials.push({
        executionKey: cand.executionKey,
        closedCount: uniqueClosed.length,
        activeWeeks: weeks.size,
        net,
        bootstrap: null,
        pRaw: 1,
        preReason: 'insufficient_trades',
      });
      continue;
    }
    if (weeks.size < minWeeks) {
      partials.push({
        executionKey: cand.executionKey,
        closedCount: uniqueClosed.length,
        activeWeeks: weeks.size,
        net,
        bootstrap: null,
        pRaw: 1,
        preReason: 'insufficient_weeks',
      });
      continue;
    }

    const ci = bootstrapWeeklyMeanR(uniqueClosed, {
      seed,
      iterations: ciIterations,
      minWeeks,
    });
    const pRes = bootstrapCenteredOneSidedP(uniqueClosed, {
      seed,
      iterations: pIterations,
      minTrades,
      minWeeks,
    });

    let preReason: ConfirmationRow['reasonCode'] = 'ok';
    if (pRes.status !== 'ok') {
      preReason =
        pRes.reasonCode === 'zero_variance'
          ? 'zero_variance'
          : pRes.reasonCode === 'non_finite'
          ? 'non_finite'
          : pRes.reasonCode === 'insufficient_weeks'
          ? 'insufficient_weeks'
          : 'insufficient_trades';
    } else if (!net.passesNetPositive) {
      preReason = 'non_positive_net';
    } else if (net.meanNetR === null || net.meanNetR <= 0) {
      preReason = 'non_positive_mean_r';
    } else if (!net.passesPf) {
      preReason = 'pf_below_min';
    } else if (ci.status !== 'ok' || !ci.passesCiLow) {
      preReason = 'ci95_low_not_positive';
    }

    partials.push({
      executionKey: cand.executionKey,
      closedCount: uniqueClosed.length,
      activeWeeks: weeks.size,
      net,
      bootstrap: ci,
      pRaw: pRes.status === 'ok' ? pRes.pValue : 1,
      preReason,
    });
  }

  const holm = applyHolmStepDown(
    partials.map((p) => ({ executionKey: p.executionKey, pRaw: p.pRaw })),
    alpha
  );
  const holmByKey = new Map(holm.map((h) => [h.executionKey, h]));

  const rows: ConfirmationRow[] = partials.map((p) => {
    const h = holmByKey.get(p.executionKey)!;
    const reasonCode: ConfirmationRow['reasonCode'] =
      p.preReason !== 'ok' ? p.preReason : h.holmPassed ? 'ok' : 'holm_rejected';
    return {
      executionKey: p.executionKey,
      closedCount: p.closedCount,
      activeWeeks: p.activeWeeks,
      netMoney: p.net.netMoney,
      meanNetR: p.net.meanNetR,
      net: p.net,
      bootstrap: p.bootstrap,
      pRaw: p.pRaw,
      pAdjusted: h.pAdjusted,
      holmPassed: h.holmPassed,
      passed: reasonCode === 'ok',
      reasonCode,
    };
  });

  const acceptedExecutionKeys = rows
    .filter((r) => r.passed)
    .map((r) => r.executionKey);

  return {
    m: sortedCandidates.length,
    alpha,
    rows,
    acceptedExecutionKeys,
  };
}
