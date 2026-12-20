import type { ExitStrategyModel } from '../analyticsEngine';
import { compareRuleSimplicity, type PatternRuleV1 } from '../../engine/patternRule';
import type { StopLossMode } from '../../types';
import { measureConcentration, type ConcentrationReport } from './concentration';
import { evaluateCostStress, type CostStressReport } from './costStress';
import { evaluateFrozenRules, type ExecuteFrozenRulesResult, type FrozenRuleEntry } from './execute';
import type { CompactOutcomeTrade } from './outcomes';
import { applyPortfolioRiskCaps, type RiskCapReplayResult, type RiskCapSpec } from './risk';

export type BasketPolicy = 'balanced' | 'conservative' | 'max_coverage';

export interface BasketCandidateInput {
  readonly executionKey: string;
  readonly rule: PatternRuleV1;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
  readonly memberOpportunityKeys: readonly string[];
}

export interface RejectedBasketCandidate {
  readonly executionKey: string;
  readonly reason:
    | 'no_new_opportunities'
    | 'non_positive_net_delta'
    | 'dd_cap_breached'
    | 'concentration_failed'
    | 'cost_stress_failed'
    | 'invalid_score_denominator';
}

export interface BasketReplayBundle {
  readonly executionKeys: readonly string[];
  readonly executeResult: ExecuteFrozenRulesResult;
  readonly riskResult: RiskCapReplayResult;
  readonly concentration: ConcentrationReport;
  readonly costStress: CostStressReport;
  readonly netMoney: number;
  readonly maxDdMoney: number;
  readonly maxSingleTradeRiskMoney: number;
  readonly balancedScore: number | null;
}

export interface BuildBasketResult {
  readonly policy: BasketPolicy;
  readonly selectedExecutionKeys: readonly string[];
  readonly orderedRules: readonly FrozenRuleEntry[];
  readonly rejectedCandidates: readonly RejectedBasketCandidate[];
  readonly replay: BasketReplayBundle;
  readonly previewOnly: boolean;
}

export interface PruneReplayResult {
  readonly finalExecutionKeys: readonly string[];
  readonly stopped: boolean;
  readonly stopReason:
    | null
    | 'empty_after_prune'
    | 'dd_cap_breached'
    | 'concentration_failed'
    | 'cost_stress_failed';
  readonly replay: ExecuteFrozenRulesResult;
  readonly riskResult: RiskCapReplayResult;
  readonly concentration: ConcentrationReport;
  readonly costStress: CostStressReport;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Balanced addition score per spec §5.6: `netMoney / max(maxEquityDdMoney, maxSingleTradeRiskMoney)`.
 */
export function computeBalancedBasketScore(
  netMoney: number,
  maxEquityDdMoney: number,
  maxSingleTradeRiskMoney: number
): number | null {
  const denom = Math.max(maxEquityDdMoney, maxSingleTradeRiskMoney);
  if (!Number.isFinite(denom) || denom <= 0 || !Number.isFinite(netMoney)) return null;
  return netMoney / denom;
}

function sortByFixedRulePriority(
  candidates: readonly BasketCandidateInput[]
): BasketCandidateInput[] {
  // More specific rule first (reverse simplicity order), tie-break executionKey ASC
  return [...candidates].sort((a, b) => {
    const revSimp = compareRuleSimplicity(b.rule, a.rule);
    if (revSimp !== 0) return revSimp;
    return codePointCompare(a.executionKey, b.executionKey);
  });
}

export type MeasureEquity = (accepted:RiskCapReplayResult['accepted'])=>{money:number;pct:number};
function replaySubset(params: {
  orderedCandidates: readonly BasketCandidateInput[];
  outcomesByExecKey: ReadonlyMap<string, ReadonlyMap<string, CompactOutcomeTrade>>;
  startingBalance: number;
  commissionPerLot: number;
  pipValuePerStdLot: number;
  maxOpenRisk?: RiskCapSpec | null;
  maxEquityDd?: RiskCapSpec | null;
  cutoffExclusiveMs: number;
  measureEquity?: MeasureEquity;
}): BasketReplayBundle {
  const {
    orderedCandidates,
    outcomesByExecKey,
    startingBalance,
    commissionPerLot,
    pipValuePerStdLot,
    maxOpenRisk,
    maxEquityDd,
    cutoffExclusiveMs,
  } = params;

  const memberSets = new Map<string, ReadonlySet<string>>();
  const allOpps = new Set<string>();
  const entryTimes = new Map<string, number>();

  for (const c of orderedCandidates) {
    memberSets.set(c.executionKey, new Set(c.memberOpportunityKeys));
    for (const k of c.memberOpportunityKeys) {
      allOpps.add(k);
      const t = outcomesByExecKey.get(c.executionKey)?.get(k);
      if (t && !entryTimes.has(k)) entryTimes.set(k, t.entryTimeMs);
    }
  }

  const frozenRules: FrozenRuleEntry[] = orderedCandidates.map((c) => ({
    executionKey: c.executionKey,
    rule: c.rule,
    slMode: c.slMode,
    exitModel: c.exitModel,
  }));

  const executeResult = evaluateFrozenRules({
    rules: frozenRules,
    opportunityKeys: Array.from(allOpps),
    matchFn: (r, opp) => (memberSets.get(r.executionKey)?.has(opp) ? 'match' : 'miss'),
    isExecutableFn: (r, opp) => outcomesByExecKey.get(r.executionKey)?.has(opp) ?? false,
    outcomesByExecKey,
    cutoffExclusiveMs,
    opportunityEntryTimeMs: entryTimes,
  });

  const admission = applyPortfolioRiskCaps({
    trades: [...executeResult.closedTrades, ...executeResult.openTrades],
    startingBalance,
    maxOpenRisk,
    maxEquityDd,
    cutoffExclusiveMs,
  });

  // Equity is a post-admission measurement only. A future excursion cannot veto an earlier entry.
  const equity=params.measureEquity?.(admission.accepted);
  const breach=equity && maxEquityDd
    ? (maxEquityDd.unit==='USD'?equity.money:equity.pct)>maxEquityDd.value+1e-12
    : admission.equityDdCapBreached;
  const riskResult={...admission,equityDdCapBreached:breach,
    measuredEquityDdMoney:equity?.money,measuredEquityDdPct:equity?.pct};
  const acceptedClosed = riskResult.accepted.filter((t) => t.isClosed);
  const netMoney = acceptedClosed.reduce((s, t) => s + t.netMoney, 0);
  const concentration = measureConcentration(acceptedClosed);
  const costStress = evaluateCostStress({
    trades: acceptedClosed,
    commissionPerLot,
    pipValuePerStdLot,
    concentration,
  });
  const balancedScore = computeBalancedBasketScore(
    netMoney,
    equity?.money ?? riskResult.maxRealizedDdMoney,
    riskResult.maxSingleTradeRiskMoney
  );

  return {
    executionKeys: orderedCandidates.map((c) => c.executionKey),
    executeResult,
    riskResult,
    concentration,
    costStress,
    netMoney,
    maxDdMoney: equity?.money ?? riskResult.maxRealizedDdMoney,
    maxSingleTradeRiskMoney: riskResult.maxSingleTradeRiskMoney,
    balancedScore,
  };
}

/**
 * Build a single automatic balanced basket (or research-draft conservative/max_coverage variant)
 * strictly from discovery-phase winners per spec §5.6 (PL-25).
 */
export function buildBalancedBasket(params: {
  candidates: readonly BasketCandidateInput[];
  outcomesByExecKey: ReadonlyMap<string, ReadonlyMap<string, CompactOutcomeTrade>>;
  startingBalance: number;
  commissionPerLot: number;
  pipValuePerStdLot: number;
  maxOpenRisk?: RiskCapSpec | null;
  maxEquityDd?: RiskCapSpec | null;
  cutoffExclusiveMs: number;
  measureEquity?: MeasureEquity;
  policy?: BasketPolicy;
}): BuildBasketResult {
  const {
    candidates,
    outcomesByExecKey,
    startingBalance,
    commissionPerLot,
    pipValuePerStdLot,
    maxOpenRisk,
    maxEquityDd,
    cutoffExclusiveMs,
  } = params;
  const policy: BasketPolicy = params.policy ?? 'balanced';

  const fixedOrder = sortByFixedRulePriority(candidates);
  const selectedSet = new Set<string>();
  const rejectedMap = new Map<string, RejectedBasketCandidate>();

  let currentReplay = replaySubset({
    measureEquity:params.measureEquity,
    orderedCandidates: [],
    outcomesByExecKey,
    startingBalance,
    commissionPerLot,
    pipValuePerStdLot,
    maxOpenRisk,
    maxEquityDd,
    cutoffExclusiveMs,
  });
  let currentOppIds = new Set<string>();

  while (true) {
    let bestCand: BasketCandidateInput | null = null;
    let bestReplay: BasketReplayBundle | null = null;
    let bestPrimary = Number.NEGATIVE_INFINITY;
    let bestNet = Number.NEGATIVE_INFINITY;
    let bestNewCount = 0;

    for (const cand of fixedOrder) {
      if (selectedSet.has(cand.executionKey)) continue;

      const trialSubset = fixedOrder.filter(
        (c) => selectedSet.has(c.executionKey) || c.executionKey === cand.executionKey
      );
      const trialReplay = replaySubset({
    measureEquity:params.measureEquity,
        orderedCandidates: trialSubset,
        outcomesByExecKey,
        startingBalance,
        commissionPerLot,
        pipValuePerStdLot,
        maxOpenRisk,
        maxEquityDd,
        cutoffExclusiveMs,
      });

      const trialOppIds = new Set(trialReplay.riskResult.accepted.map((t) => t.opportunityKey));
      let newCount = 0;
      for (const id of trialOppIds) {
        if (!currentOppIds.has(id)) newCount += 1;
      }

      if (newCount === 0) {
        rejectedMap.set(cand.executionKey, {
          executionKey: cand.executionKey,
          reason: 'no_new_opportunities',
        });
        continue;
      }
      if (trialReplay.netMoney <= currentReplay.netMoney) {
        rejectedMap.set(cand.executionKey, {
          executionKey: cand.executionKey,
          reason: 'non_positive_net_delta',
        });
        continue;
      }
      if (trialReplay.riskResult.equityDdCapBreached) {
        rejectedMap.set(cand.executionKey, {
          executionKey: cand.executionKey,
          reason: 'dd_cap_breached',
        });
        continue;
      }
      const concOk =
        trialReplay.concentration.dropTop1.status === 'pass' &&
        trialReplay.concentration.dropTop3.status === 'pass' &&
        trialReplay.concentration.dropBestMonth.status === 'pass';
      if (!concOk) {
        rejectedMap.set(cand.executionKey, {
          executionKey: cand.executionKey,
          reason: 'concentration_failed',
        });
        continue;
      }
      if (!trialReplay.costStress.allApplicablePass) {
        rejectedMap.set(cand.executionKey, {
          executionKey: cand.executionKey,
          reason: 'cost_stress_failed',
        });
        continue;
      }
      if (policy === 'balanced' && trialReplay.balancedScore === null) {
        rejectedMap.set(cand.executionKey, {
          executionKey: cand.executionKey,
          reason: 'invalid_score_denominator',
        });
        continue;
      }

      const primary =
        policy === 'balanced'
          ? trialReplay.balancedScore!
          : policy === 'conservative'
          ? -trialReplay.maxDdMoney
          : newCount;

      const better =
        bestCand === null ||
        primary > bestPrimary ||
        (primary === bestPrimary && trialReplay.netMoney > bestNet) ||
        (primary === bestPrimary &&
          trialReplay.netMoney === bestNet &&
          codePointCompare(cand.executionKey, bestCand.executionKey) < 0);

      if (better) {
        bestCand = cand;
        bestReplay = trialReplay;
        bestPrimary = primary;
        bestNet = trialReplay.netMoney;
        bestNewCount = newCount;
      }
    }

    if (!bestCand || !bestReplay || bestNewCount === 0) break;
    selectedSet.add(bestCand.executionKey);
    rejectedMap.delete(bestCand.executionKey);
    currentReplay = bestReplay;
    currentOppIds = new Set(bestReplay.riskResult.accepted.map((t) => t.opportunityKey));
  }

  const finalOrdered = fixedOrder.filter((c) => selectedSet.has(c.executionKey));
  return {
    policy,
    selectedExecutionKeys: finalOrdered.map((c) => c.executionKey),
    orderedRules: finalOrdered.map((c) => ({
      executionKey: c.executionKey,
      rule: c.rule,
      slMode: c.slMode,
      exitModel: c.exitModel,
    })),
    rejectedCandidates: Array.from(rejectedMap.values()).sort((a, b) =>
      codePointCompare(a.executionKey, b.executionKey)
    ),
    replay: currentReplay,
    previewOnly: currentReplay.riskResult.previewOnly,
  };
}

/**
 * Post-confirmation pruning per spec §5.6 step 5:
 * Keeps only confirmed keys in their original fixed order, replays from scratch on discovery,
 * re-checks risk and stress, and stops cleanly on any failure with zero replacement.
 */
export function pruneLosersAndReplay(params: {
  proposedOrder: readonly string[];
  acceptedExecutionKeys: readonly string[];
  allCandidates: readonly BasketCandidateInput[];
  outcomesByExecKey: ReadonlyMap<string, ReadonlyMap<string, CompactOutcomeTrade>>;
  startingBalance: number;
  commissionPerLot: number;
  pipValuePerStdLot: number;
  maxOpenRisk?: RiskCapSpec | null;
  maxEquityDd?: RiskCapSpec | null;
  cutoffExclusiveMs: number;
  measureEquity?: MeasureEquity;
}): PruneReplayResult {
  const acceptedSet = new Set(params.acceptedExecutionKeys);
  const byKey = new Map(params.allCandidates.map((c) => [c.executionKey, c]));
  const kept: BasketCandidateInput[] = [];
  for (const key of params.proposedOrder) {
    if (!acceptedSet.has(key)) continue;
    const cand = byKey.get(key);
    if (cand) kept.push(cand);
  }

  const replay = replaySubset({
    measureEquity:params.measureEquity,
    orderedCandidates: kept,
    outcomesByExecKey: params.outcomesByExecKey,
    startingBalance: params.startingBalance,
    commissionPerLot: params.commissionPerLot,
    pipValuePerStdLot: params.pipValuePerStdLot,
    maxOpenRisk: params.maxOpenRisk,
    maxEquityDd: params.maxEquityDd,
    cutoffExclusiveMs: params.cutoffExclusiveMs,
  });

  if (kept.length === 0) {
    return {
      finalExecutionKeys: [],
      stopped: true,
      stopReason: 'empty_after_prune',
      replay: replay.executeResult,
      riskResult: replay.riskResult,
      concentration: replay.concentration,
      costStress: replay.costStress,
    };
  }
  if (replay.riskResult.equityDdCapBreached) {
    return {
      finalExecutionKeys: kept.map((c) => c.executionKey),
      stopped: true,
      stopReason: 'dd_cap_breached',
      replay: replay.executeResult,
      riskResult: replay.riskResult,
      concentration: replay.concentration,
      costStress: replay.costStress,
    };
  }
  const concOk =
    replay.concentration.dropTop1.status === 'pass' &&
    replay.concentration.dropTop3.status === 'pass' &&
    replay.concentration.dropBestMonth.status === 'pass';
  if (!concOk) {
    return {
      finalExecutionKeys: kept.map((c) => c.executionKey),
      stopped: true,
      stopReason: 'concentration_failed',
      replay: replay.executeResult,
      riskResult: replay.riskResult,
      concentration: replay.concentration,
      costStress: replay.costStress,
    };
  }
  if (!replay.costStress.allApplicablePass) {
    return {
      finalExecutionKeys: kept.map((c) => c.executionKey),
      stopped: true,
      stopReason: 'cost_stress_failed',
      replay: replay.executeResult,
      riskResult: replay.riskResult,
      concentration: replay.concentration,
      costStress: replay.costStress,
    };
  }

  return {
    finalExecutionKeys: kept.map((c) => c.executionKey),
    stopped: false,
    stopReason: null,
    replay: replay.executeResult,
    riskResult: replay.riskResult,
    concentration: replay.concentration,
    costStress: replay.costStress,
  };
}
