import {
  computePortfolioSimulation,
  type ExitStrategyModel,
} from '../analyticsEngine';
import { compareRuleSimplicity, type PatternRuleScope, type PatternRuleV1 } from '../../engine/patternRule';
import type { SimulatedTradeSetup, StopLossMode } from '../../types';
import { measureConcentration, type ConcentrationReport } from './concentration';
import { bootstrapWeeklyMeanR, type WeeklyBootstrapResult } from './confidence';
import { evaluateCostStress, type CostStressReport } from './costStress';
import { buildModelGrid, type ModelGrid, type ModelGridCell } from './modelGrid';
import { summarizeNet, type NetQualitySummary } from './netQuality';
import type { CompactOutcomeTrade, ModelOutcomeCell } from './outcomes';
import { createPlateauEvaluator, type CellPlateauResult } from './plateau';
import type { ResearchProfile } from './profile';
import { evaluateSupport, type SupportResult } from './support';

export type ModelSelectionDecider =
  | 'only_survivor'
  | 'ci95_low'
  | 'weak_half_mean_r'
  | 'worst_stress_mean_r'
  | 'exact_max_dd_pct'
  | 'active_weeks'
  | 'execution_key';

export interface EvaluatedCellSummary {
  readonly canonicalKey: string;
  readonly executionKey: string;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
  readonly scope: PatternRuleScope;
  readonly rule: PatternRuleV1;
  readonly eligible: boolean;
  readonly rejectionReasons: readonly string[];
  readonly support: SupportResult;
  readonly net: NetQualitySummary;
  readonly bootstrap: WeeklyBootstrapResult | null;
  readonly registryPlateauPassed?: boolean;
  readonly plateau: CellPlateauResult;
  readonly concentration: ConcentrationReport | null;
  readonly costStress: CostStressReport | null;
  readonly ci95Low: number | null;
  readonly weakHalfMeanNetR: number | null;
  readonly worstStressMeanNetR: number | null;
  readonly exactMaxEquityDdPct: number;
  readonly activeWeeks: number;
  readonly memberOpportunityKeys: readonly string[];
}

export interface StableModelSelectionResult {
  readonly canonicalKey: string;
  readonly winner: EvaluatedCellSummary | null;
  readonly runnerUp: EvaluatedCellSummary | null;
  readonly decidedBy: ModelSelectionDecider | null;
  readonly grid: ModelGrid;
  readonly evaluatedCells: readonly EvaluatedCellSummary[];
  readonly rejectedCount: number;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareQualifiedCells(
  a: EvaluatedCellSummary,
  b: EvaluatedCellSummary
): { cmp: number; decider: Exclude<ModelSelectionDecider, 'only_survivor'> } {
  if (a.ci95Low! !== b.ci95Low!) {
    return { cmp: b.ci95Low! - a.ci95Low!, decider: 'ci95_low' };
  }
  if (a.weakHalfMeanNetR! !== b.weakHalfMeanNetR!) {
    return { cmp: b.weakHalfMeanNetR! - a.weakHalfMeanNetR!, decider: 'weak_half_mean_r' };
  }
  const wsA = a.worstStressMeanNetR ?? Number.NEGATIVE_INFINITY;
  const wsB = b.worstStressMeanNetR ?? Number.NEGATIVE_INFINITY;
  if (wsA !== wsB) {
    return { cmp: wsB - wsA, decider: 'worst_stress_mean_r' };
  }
  if (a.exactMaxEquityDdPct !== b.exactMaxEquityDdPct) {
    return { cmp: a.exactMaxEquityDdPct - b.exactMaxEquityDdPct, decider: 'exact_max_dd_pct' };
  }
  if (a.activeWeeks !== b.activeWeeks) {
    return { cmp: b.activeWeeks - a.activeWeeks, decider: 'active_weeks' };
  }
  return {
    cmp: codePointCompare(a.executionKey, b.executionKey),
    decider: 'execution_key',
  };
}

function computeSingleRuleExactDdPct(params: {
  cell: ModelGridCell;
  trades: readonly CompactOutcomeTrade[];
  setupsById: ReadonlyMap<string, SimulatedTradeSetup>;
  profile: ResearchProfile;
}): number {
  const { cell, trades, setupsById, profile } = params;
  const matchedSetups: SimulatedTradeSetup[] = [];
  const seen = new Set<string>();
  for (const t of trades) {
    if (seen.has(t.setupId)) continue;
    const s = setupsById.get(t.setupId);
    if (!s) continue;
    seen.add(t.setupId);
    matchedSetups.push(s);
  }
  if (matchedSetups.length === 0) return cell.exactMaxEquityDdPct;
  const sim = computePortfolioSimulation(
    matchedSetups,
    {
      startingBalance: profile.money.startingBalance,
      lotSize: profile.money.lotSize,
      sizingMode: profile.money.sizingMode,
      riskPerTradeUsd: profile.money.riskPerTradeUsd,
      pipValuePerStdLot: profile.money.pipValuePerStdLot,
      commissionPerLot: profile.money.commissionPerLot,
      swapBuyPerLotPerNight: profile.money.swapBuyPerLotPerNight,
      swapSellPerLotPerNight: profile.money.swapSellPerLotPerNight,
      minStopPips: profile.money.minStopPips,
      slModeOverride: cell.slMode,
      exitModel: cell.exitModel,
      zoneFilter: null,
      usePerRuleModels: false,
    },
    { kpisOnly: true, includeRawDrawdown: true }
  );
  return sim.rawMaxEquityDdPct ?? sim.kpis.maxEquityDdPct;
}

/**
 * Evaluate all 36 (SL x Exit) pairs for ONE canonical rule strictly inside its discovery slice (PL-20).
 * Cheaper filters run first (support -> net/PF/halves -> plateau -> CI95 -> concentration -> cost stress).
 * Raw outcomes remain visible to peers during plateau testing even if a peer fails a later gate.
 */
export function selectStableModel(params: {
  canonicalKey: string;
  scope: PatternRuleScope;
  rule: PatternRuleV1;
  outcomes: readonly ModelOutcomeCell[];
  windowStartMs: number;
  effectiveEndMs: number;
  profile: ResearchProfile;
  allowedOpportunityKeysBySl?: ReadonlyMap<StopLossMode, ReadonlySet<string>>;
  familiesByOpportunityKey?: ReadonlyMap<string, readonly string[]>;
  eventKeyByOpportunityKey?: ReadonlyMap<string, string>;
  /** Optional full setups for exact unrounded single-rule equity drawdown tie-break replay. */
  setupsById?: ReadonlyMap<string, SimulatedTradeSetup>;
}): StableModelSelectionResult {
  const {
    canonicalKey,
    scope,
    rule,
    outcomes,
    windowStartMs,
    effectiveEndMs,
    profile,
    allowedOpportunityKeysBySl,
    familiesByOpportunityKey,
    eventKeyByOpportunityKey,
    setupsById,
  } = params;

  const midMs = windowStartMs + Math.floor((effectiveEndMs - windowStartMs) / 2);
  const grid = buildModelGrid({
    canonicalKey,
    outcomes,
    midMs,
    minPfRatio: profile.minPfRatio,
    allowedOpportunityKeysBySl,
  });

  const outcomeMap = new Map<string, ModelOutcomeCell>();
  for (const o of outcomes) outcomeMap.set(`${o.slMode}::${o.exitModel}`, o);

  const evaluateCell = createPlateauEvaluator({
    grid,
    outcomes,
    midMs,
    minCommonTrades: profile.thresholds.minTrainTrades,
    minHalfTrades: profile.thresholds.minTrainHalfTrades,
    minWeeks: profile.thresholds.minTrainWeeks,
  });

  const evaluatedCells: EvaluatedCellSummary[] = [];

  for (const cell of grid.cells) {
    const outCell = outcomeMap.get(`${cell.slMode}::${cell.exitModel}`)!;
    const allowedSet = allowedOpportunityKeysBySl?.get(cell.slMode);
    const trades = allowedSet
      ? outCell.trades.filter((t) => allowedSet.has(t.opportunityKey))
      : outCell.trades;

    const support = evaluateSupport({
      items: trades.map((t) => ({
        opportunityKey: t.opportunityKey,
        eventKey: eventKeyByOpportunityKey?.get(t.opportunityKey) ?? t.opportunityKey,
        entryTimeMs: t.entryTimeMs,
        isClosed: t.isClosed,
        families: familiesByOpportunityKey?.get(t.opportunityKey) ?? [],
      })),
      scope,
      stage: 'discovery',
      windowStartMs,
      effectiveEndMs,
      thresholds: {
        minTrainTrades: profile.thresholds.minTrainTrades,
        minTrainHalfTrades: profile.thresholds.minTrainHalfTrades,
        minTrainWeeks: profile.thresholds.minTrainWeeks,
        minSharedFamilies: profile.thresholds.minSharedFamilies,
        minFamilyEvents: profile.thresholds.minFamilyEvents,
      },
    });

    const net = cell.netSummary ?? summarizeNet(trades, { midMs, minPfRatio: profile.minPfRatio });

    const rejectionReasons: string[] = [];

    if (!support.passed) rejectionReasons.push(`support:${support.reasonCode}`);
    if (!net.passesNetPositive) rejectionReasons.push('non_positive_net');
    if (net.meanNetR === null || net.meanNetR <= 0) rejectionReasons.push('non_positive_mean_r');
    if (!net.passesBothHalves) rejectionReasons.push('negative_half');
    if (!net.passesPf) rejectionReasons.push('pf_below_min');
    if (net.invalidRiskCount > 0) rejectionReasons.push('invalid_risk');
    const plateau: CellPlateauResult = rejectionReasons.length ? {
      executionKey:cell.executionKey,status:'insufficient',reasonCode:'skipped',
      stopAxisStatus:'not_applicable',exitAxisStatus:'not_applicable',
      requiredStopPeers:0,requiredExitPeers:0,stopPeerResults:[],exitPeerResults:[]
    } : evaluateCell(cell);
    if (!rejectionReasons.length && plateau.status !== 'positive') rejectionReasons.push(`plateau:${plateau.status}:${plateau.reasonCode}`);

    let bootstrap: WeeklyBootstrapResult | null = null;
    let concentration: ConcentrationReport | null = null;
    let costStress: CostStressReport | null = null;

    // Run expensive checks only for cells passing cheaper gates
    if (rejectionReasons.length === 0) {
      bootstrap = bootstrapWeeklyMeanR(trades, {
        seed: profile.bootstrapSeed,
        iterations: 2000,
        minWeeks: profile.thresholds.minTrainWeeks,
      });
      if (bootstrap.status !== 'ok') {
        rejectionReasons.push(`bootstrap:${bootstrap.reasonCode}`);
      } else if (!bootstrap.passesCiLow) {
        rejectionReasons.push('ci95_low_not_positive');
      }

      concentration = measureConcentration(trades);
      if (concentration.dropTop1.status !== 'pass') {
        rejectionReasons.push(`conc_top1:${concentration.dropTop1.status}`);
      }
      if (concentration.dropTop3.status !== 'pass') {
        rejectionReasons.push(`conc_top3:${concentration.dropTop3.status}`);
      }
      if (concentration.dropBestMonth.status !== 'pass') {
        rejectionReasons.push(`conc_month:${concentration.dropBestMonth.status}`);
      }

      costStress = evaluateCostStress({
        trades,
        commissionPerLot: profile.money.commissionPerLot,
        pipValuePerStdLot: profile.money.pipValuePerStdLot,
        concentration,
      });
      if (!costStress.allApplicablePass) {
        rejectionReasons.push('cost_stress_failed');
      }
    }

    const weakHalfMeanNetR =
      net.h1MeanNetR !== null && net.h2MeanNetR !== null
        ? Math.min(net.h1MeanNetR, net.h2MeanNetR)
        : null;
    const exactMaxEquityDdPct =
      rejectionReasons.length === 0 && setupsById
        ? computeSingleRuleExactDdPct({ cell, trades, setupsById, profile })
        : cell.exactMaxEquityDdPct;

    evaluatedCells.push({
      canonicalKey,
      executionKey: cell.executionKey,
      slMode: cell.slMode,
      exitModel: cell.exitModel,
      scope,
      rule,
      eligible: rejectionReasons.length === 0,
      rejectionReasons,
      support,
      net,
      bootstrap,
      plateau,
      registryPlateauPassed: plateau.reasonCode==='skipped' ? evaluateCell.positive(cell) : plateau.status==='positive',
      concentration,
      costStress,
      ci95Low: bootstrap?.ci95Low ?? null,
      weakHalfMeanNetR,
      worstStressMeanNetR: costStress?.worstStressMeanNetR ?? null,
      exactMaxEquityDdPct,
      activeWeeks: support.activeWeeks,
      memberOpportunityKeys: cell.memberOpportunityKeys,
    });
  }

  const qualified = evaluatedCells
    .filter((c) => c.eligible)
    .sort((a, b) => compareQualifiedCells(a, b).cmp);

  const winner = qualified[0] ?? null;
  const runnerUp = qualified[1] ?? null;
  const decidedBy: ModelSelectionDecider | null = !winner
    ? null
    : !runnerUp
    ? 'only_survivor'
    : compareQualifiedCells(winner, runnerUp).decider;

  return {
    canonicalKey,
    winner,
    runnerUp,
    decidedBy,
    grid,
    evaluatedCells,
    rejectedCount: evaluatedCells.length - qualified.length,
  };
}

export { compareRuleSimplicity };
