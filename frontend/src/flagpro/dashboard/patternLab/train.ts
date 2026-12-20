import { computePortfolioSimulation } from '../analyticsEngine';
import type { NodeFamily } from '../../engine/patternEligibility';
import type { PatternFacts } from '../../engine/patternFeatures';
import { getAllowedSessionHoursUtc } from './combinations';
import { matchesPattern, computeRuleComplexity, type PatternRuleScope, type PatternRuleV1 } from '../../engine/patternRule';
import { buildBalancedBasket, pruneLosersAndReplay, type BasketCandidateInput, type BuildBasketResult, type PruneReplayResult } from './basket';
import { confirmShortlist, type ConfirmationResult } from './confirmation';
import { splitByExcludedFamily } from './familySplit';
import type { ModelOutcomeCell } from './outcomes';
import type { ResearchProfile } from './profile';
import type { RiskCapSpec } from './risk';
import { buildShortlist, type SetupModelCandidateInput, type ShortlistResult } from './shortlist';
import { buildTrialRegistry, type SearchStageCounts, type TrialRegistryRecord } from './trialRegistry';

export interface TrainWindowCandidateSeed {
  /** Discovery-only membership, computed after family exclusion and eligibility. */
  readonly discoveryMembers?: ReadonlyMap<ModelOutcomeCell['slMode'], ReadonlySet<string>>;
  readonly canonicalKey: string;
  readonly scope: PatternRuleScope;
  readonly rule: PatternRuleV1;
}

export interface TrainWindowResult {
  readonly runId: string;
  readonly windowId: string;
  readonly familyScope: string;
  readonly discoveryStartMs: number;
  readonly discoveryEffectiveEndMs: number;
  readonly confirmStartMs: number;
  readonly validationEffectiveEndMs: number;
  readonly allowedNodeTypeKeys: ReadonlySet<string>;
  readonly shortlistResult: ShortlistResult;
  readonly registry: TrialRegistryRecord;
  readonly proposedBasket: BuildBasketResult;
  readonly alternativeOrders: Partial<Record<'conservative' | 'max_coverage', readonly string[]>>;
  readonly confirmation: ConfirmationResult;
  readonly prunedBasket: PruneReplayResult;
  readonly finalExecutionKeys: readonly string[];
  readonly previewOnly: boolean;
  readonly stopReason:
  | null
  | 'empty_shortlist'
  | 'empty_proposed_basket'
  | 'confirmation_rejected'
  | 'pruned_basket_stopped';
}

export function toRiskCapSpec(
  cap: { unit: 'usd' | 'pct'; value: number } | null
): RiskCapSpec | null {
  if (!cap) return null;
  return { unit: cap.unit === 'usd' ? 'USD' : 'PCT', value: cap.value };
}

/**
 * Execute one full discovery -> model selection -> registry freeze -> inner validation -> prune-replay cycle (PL-26).
 * Strictly calls `onRegistryFrozen` BEFORE invoking `readValidationOutcomes`, so validation data
 * can NEVER leak back into candidate selection, model choice, or proposed basket ordering.
 */
export function trainWindow(params: {
  runId: string;
  windowId: string;
  windowStartMs: number;
  confirmStartMs: number;
  windowEndMs: number;
  purgeHours?: number;
  facts: readonly PatternFacts[];
  validationFacts: readonly PatternFacts[];
  excludedFamily?: NodeFamily;
  profile: ResearchProfile;
  buildDiscoveryOutcomes: (
    allowedDiscoveryFacts: readonly PatternFacts[],
    discoveryEffectiveEndMs: number
  ) => readonly ModelOutcomeCell[];
  readValidationOutcomes: (
    allowedValidationFacts: readonly PatternFacts[],
    validationEffectiveEndMs: number
  ) => readonly ModelOutcomeCell[];
  candidatesBuilder: (allowedDiscoveryFacts: readonly PatternFacts[]) => readonly TrainWindowCandidateSeed[];
  onSelectionProgress?: (fraction: number) => void;
  onRegistryFrozen?: (registry: TrialRegistryRecord) => void;
  setupsById?: SetupModelCandidateInput['setupsById'];
  includeAlternatives?: boolean;
  stageCountsOverride?: Partial<SearchStageCounts>;
}): TrainWindowResult {
  const {
    runId,
    windowId,
    windowStartMs,
    confirmStartMs,
    windowEndMs,
    facts,
    validationFacts,
    excludedFamily,
    profile,
    buildDiscoveryOutcomes,
    readValidationOutcomes,
    candidatesBuilder,
    onRegistryFrozen,
    stageCountsOverride,
  } = params;

  const purgeMs = (params.purgeHours ?? profile.purgeHours) * 3600_000;
  const discoveryEffectiveEndMs = confirmStartMs - purgeMs;
  const validationEffectiveEndMs = windowEndMs - purgeMs;
  const familyScope = excludedFamily ? `exclude:${excludedFamily}` : 'all';

  // Filter discovery facts strictly to [windowStartMs, discoveryEffectiveEndMs)
  const rawDisc = facts.filter(
    (f) => f.entryTimeMs >= windowStartMs && f.entryTimeMs < discoveryEffectiveEndMs
  );
  const discSplit = excludedFamily
    ? splitByExcludedFamily({ facts: rawDisc, excludedFamily })
    : {
      allowedFacts: rawDisc,
      excludedFacts: [],
      unknownFacts: [],
      allowedNodeTypeKeys: new Set(
        rawDisc.map((f) => f.nodeTypeKey).filter((k): k is string => Boolean(k))
      ),
      excludedNodeTypeKeys: new Set<string>(),
    };

  const discOutcomes = buildDiscoveryOutcomes(discSplit.allowedFacts, discoveryEffectiveEndMs);
  const famByOpp = new Map<string, readonly string[]>();
  const eventByOpp = new Map<string, string>();
  for (const f of discSplit.allowedFacts) {
    famByOpp.set(f.opportunityKey, f.families);
    eventByOpp.set(f.opportunityKey, f.eventKey);
  }

  const sessions = getAllowedSessionHoursUtc();
  function matches(rule: PatternRuleV1, subset: readonly PatternFacts[], slMode: ModelOutcomeCell['slMode']) {
    return new Set(subset.filter(f => matchesPattern(rule, f, {
      slMode, sessionHoursById: sessions,
    }).status === 'match').map(f => f.opportunityKey));
  }
  const seeds = candidatesBuilder(discSplit.allowedFacts);
  const candidateInputs: SetupModelCandidateInput[] = seeds.map((seed) => ({
    canonicalKey: seed.canonicalKey,
    scope: seed.scope,
    rule: seed.rule,
    setupsById: params.setupsById,
    allowedOpportunityKeysBySl: seed.discoveryMembers ?? new Map([...new Set(discOutcomes.map(c => c.slMode))]
      .map(sl => [sl, matches(seed.rule, discSplit.allowedFacts, sl)])),
    outcomes: discOutcomes,
    windowStartMs,
    effectiveEndMs: discoveryEffectiveEndMs,
    familiesByOpportunityKey: famByOpp,
    eventKeyByOpportunityKey: eventByOpp,
  }));

  const shortlistResult = buildShortlist({ candidates: candidateInputs, profile, onProgress: params.onSelectionProgress });

  params.onSelectionProgress?.(1);
  // Build outcomes lookup by executionKey for proposed basket construction on discovery
  const discOutcomeMap = new Map<string, Map<string, ModelOutcomeCell['trades'][number]>>();
  const outcomeByModelKey = new Map<string, ModelOutcomeCell>();
  for (const o of discOutcomes) outcomeByModelKey.set(`${o.slMode}::${o.exitModel}`, o);

  const basketCandidates: BasketCandidateInput[] = shortlistResult.shortlist.map((w) => {
    const oCell = outcomeByModelKey.get(`${w.slMode}::${w.exitModel}`);
    const tMap = new Map<string, ModelOutcomeCell['trades'][number]>();
    if (oCell) {
      for (const t of oCell.trades) tMap.set(t.opportunityKey, t);
    }
    discOutcomeMap.set(w.executionKey, tMap);
    return {
      executionKey: w.executionKey,
      rule: w.rule,
      slMode: w.slMode,
      exitModel: w.exitModel,
      memberOpportunityKeys: w.memberOpportunityKeys,
    };
  });

  const maxOpenRisk = toRiskCapSpec(profile.risk.maxOpenRisk);
  const maxEquityDd = toRiskCapSpec(profile.risk.maxEquityDrawdown);

  const measureEquity: import('./basket').MeasureEquity | undefined = params.setupsById ? accepted => {
    const specs = new Map<string, Pick<ModelOutcomeCell, 'slMode' | 'exitModel'>>();
    const rows = accepted.map(t => {
      const trade = discOutcomeMap.get(t.ownerExecutionKey)?.get(t.opportunityKey);
      const setup = trade && params.setupsById!.get(trade.setupId);
      if (!setup) throw new Error('Missing setup for basket equity replay');
      specs.set(setup.id, { slMode: t.slMode, exitModel: t.exitModel });
      return setup;
    });
    const sim = computePortfolioSimulation(rows, {
      ...profile.money, exitModel: 'scale_out_be',
      zoneFilter: null, usePerRuleModels: false
    }, { perTradeSpecs: specs, includeRawDrawdown: true, kpisOnly: true });
    return { money: sim.rawMaxEquityDdMoney!, pct: sim.rawMaxEquityDdPct! };
  } : undefined;
  const basketInput = {
    measureEquity,
    candidates: basketCandidates,
    outcomesByExecKey: discOutcomeMap,
    startingBalance: profile.money.startingBalance,
    commissionPerLot: profile.money.commissionPerLot,
    pipValuePerStdLot: profile.money.pipValuePerStdLot,
    maxOpenRisk,
    maxEquityDd,
    cutoffExclusiveMs: discoveryEffectiveEndMs,
  };
  const proposedBasket = buildBalancedBasket({ ...basketInput, policy: 'balanced' });
  const alternativeOrders: TrainWindowResult['alternativeOrders'] = {};
  if (params.includeAlternatives) {
    for (const policy of ['conservative', 'max_coverage'] as const) {
      alternativeOrders[policy] = buildBalancedBasket({ ...basketInput, policy }).selectedExecutionKeys;
    }
  }

  const cells = shortlistResult.selections.flatMap(s => s.evaluatedCells);
  const stageCounts: SearchStageCounts = {
    extracted: stageCountsOverride?.extracted ?? seeds.length,
    insufficientSupport: stageCountsOverride?.insufficientSupport ?? 0,
    equivalent: stageCountsOverride?.equivalent ?? 0,
    outsideQuota: stageCountsOverride?.outsideQuota ?? 0,
    scorable: stageCountsOverride?.scorable ?? seeds.length,
    pairsTested: stageCountsOverride?.pairsTested ?? cells.length,
    insufficientPairs: stageCountsOverride?.insufficientPairs ?? cells.filter(c => !c.support.passed).length,
    plateauPassed:
      stageCountsOverride?.plateauPassed ??
      cells.filter(c => c.registryPlateauPassed ?? c.plateau.status === 'positive').length,
    setupWinners:
      stageCountsOverride?.setupWinners ??
      shortlistResult.selections.filter((s) => s.winner !== null).length,
    finalHypotheses: shortlistResult.shortlist.length,
  };

  // Freeze registry strictly BEFORE touching inner validation!
  const registry = buildTrialRegistry({
    runId,
    windowId,
    familyScope,
    profile,
    stageCounts,
    candidates: shortlistResult.shortlist.map((w) => {
      const vec = computeRuleComplexity(w.rule);
      return {
        canonicalKey: w.canonicalKey,
        executionKey: w.executionKey,
        slMode: w.slMode,
        exitModel: w.exitModel,
        ci95Low: w.ci95Low!,
        weakHalfMeanNetR: w.weakHalfMeanNetR!,
        complexity: vec.contextCount * 100 + vec.nodeCount * 10 + vec.predicateCount,
      };
    }),
    proposedBasketOrder: proposedBasket.selectedExecutionKeys,
  });

  if (onRegistryFrozen) onRegistryFrozen(registry);

  // NOW read the inner validation slice [confirmStartMs, validationEffectiveEndMs)
  const rawVal = validationFacts.filter(
    (f) => f.entryTimeMs >= confirmStartMs && f.entryTimeMs < validationEffectiveEndMs
  );
  const allowedValFacts = excludedFamily
    ? splitByExcludedFamily({ facts: rawVal, excludedFamily }).allowedFacts
    : rawVal;

  const valOutcomes = readValidationOutcomes(allowedValFacts, validationEffectiveEndMs);
  const valByModelKey = new Map<string, ModelOutcomeCell>();
  for (const o of valOutcomes) valByModelKey.set(`${o.slMode}::${o.exitModel}`, o);

  const confirmation = confirmShortlist({
    candidates: shortlistResult.shortlist.map((w) => {
      const oCell = valByModelKey.get(`${w.slMode}::${w.exitModel}`);
      const members = matches(w.rule, allowedValFacts, w.slMode);
      return {
        executionKey: w.executionKey,
        trades: oCell ? oCell.trades.filter(t => members.has(t.opportunityKey)) : [],
      };
    }),
    seed: profile.bootstrapSeed,
    minTrades: profile.thresholds.minEvalTrades,
    minWeeks: profile.thresholds.minEvalWeeks,
    minPfRatio: profile.minPfRatio,
  });

  const prunedBasket = pruneLosersAndReplay({
    measureEquity,
    proposedOrder: registry.proposedBasketOrder,
    acceptedExecutionKeys: confirmation.acceptedExecutionKeys,
    allCandidates: basketCandidates,
    outcomesByExecKey: discOutcomeMap,
    startingBalance: profile.money.startingBalance,
    commissionPerLot: profile.money.commissionPerLot,
    pipValuePerStdLot: profile.money.pipValuePerStdLot,
    maxOpenRisk,
    maxEquityDd,
    cutoffExclusiveMs: discoveryEffectiveEndMs,
  });

  let stopReason: TrainWindowResult['stopReason'] = null;
  if (shortlistResult.shortlist.length === 0) stopReason = 'empty_shortlist';
  else if (proposedBasket.selectedExecutionKeys.length === 0) stopReason = 'empty_proposed_basket';
  else if (confirmation.acceptedExecutionKeys.length === 0) stopReason = 'confirmation_rejected';
  else if (prunedBasket.stopped) stopReason = 'pruned_basket_stopped';

  return {
    runId,
    windowId,
    familyScope,
    discoveryStartMs: windowStartMs,
    discoveryEffectiveEndMs,
    confirmStartMs,
    validationEffectiveEndMs,
    allowedNodeTypeKeys: discSplit.allowedNodeTypeKeys,
    shortlistResult,
    registry,
    proposedBasket,
    alternativeOrders,
    confirmation,
    prunedBasket,
    finalExecutionKeys: prunedBasket.stopped ? [] : prunedBasket.finalExecutionKeys,
    previewOnly: proposedBasket.previewOnly,
    stopReason,
  };
}
