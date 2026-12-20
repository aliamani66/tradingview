import type { ExitStrategyModel } from '../analyticsEngine';
import { assertValidPatternRule, type PatternMatchStatus, type PatternRuleV1 } from '../../engine/patternRule';
import type { StopLossMode } from '../../types';
import type { CompactOutcomeTrade } from './outcomes';

export interface FrozenRuleEntry {
  readonly executionKey: string;
  readonly rule: PatternRuleV1;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
}

export interface ExecutedTradeRecord {
  readonly opportunityKey: string;
  readonly setupId: string;
  readonly ownerExecutionKey: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly appliedLot: number;
  readonly riskMoney: number;
  readonly netMoney: number;
  readonly netR: number | null;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
}

export interface ExecuteFrozenRulesResult {
  readonly closedTrades: readonly ExecutedTradeRecord[];
  readonly openTrades: readonly ExecutedTradeRecord[];
  readonly skippedFirstMatchFailureCount: number;
  readonly skippedOpportunityKeys: readonly string[];
  readonly ownedCountByRule: Readonly<Record<string, number>>;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deterministic timed first-match-wins execution for an immutable ordered list of rules (PL-23).
 * - Empty rule list returns an empty ledger (never acts as a pass-all filter).
 * - Invalid rule version throws immediately.
 * - First `'match'` claims the opportunity: if that rule fails executability/data/minStopPips,
 *   later rules are NOT tried on that opportunity.
 * - `'unknown'` or `'miss'` allows evaluating subsequent rules.
 * - Outcomes are masked strictly at `cutoffExclusiveMs` (`exitTimeMs < cutoffExclusiveMs` = closed).
 */
export function evaluateFrozenRules(params: {
  rules: readonly FrozenRuleEntry[];
  opportunityKeys: readonly string[];
  matchFn: (rule: FrozenRuleEntry, opportunityKey: string) => PatternMatchStatus;
  isExecutableFn: (rule: FrozenRuleEntry, opportunityKey: string) => boolean;
  outcomesByExecKey: ReadonlyMap<string, ReadonlyMap<string, CompactOutcomeTrade>>;
  cutoffExclusiveMs: number;
  opportunityEntryTimeMs?: ReadonlyMap<string, number>;
}): ExecuteFrozenRulesResult {
  const {
    rules,
    opportunityKeys,
    matchFn,
    isExecutableFn,
    outcomesByExecKey,
    cutoffExclusiveMs,
    opportunityEntryTimeMs,
  } = params;

  for (const r of rules) {
    assertValidPatternRule(r.rule);
  }

  if (rules.length === 0 || opportunityKeys.length === 0) {
    return {
      closedTrades: [],
      openTrades: [],
      skippedFirstMatchFailureCount: 0,
      skippedOpportunityKeys: [],
      ownedCountByRule: {},
    };
  }

  const uniqueOpps = Array.from(new Set(opportunityKeys)).sort((a, b) => {
    const tA = opportunityEntryTimeMs?.get(a) ?? 0;
    const tB = opportunityEntryTimeMs?.get(b) ?? 0;
    return tA - tB || codePointCompare(a, b);
  });

  const closedTrades: ExecutedTradeRecord[] = [];
  const openTrades: ExecutedTradeRecord[] = [];
  const skippedOpportunityKeys: string[] = [];
  const ownedCountByRule: Record<string, number> = {};

  for (const oppKey of uniqueOpps) {
    let matchedRule: FrozenRuleEntry | null = null;
    for (const rule of rules) {
      const status = matchFn(rule, oppKey);
      if (status === 'match') {
        matchedRule = rule;
        break;
      }
      // Both 'miss' and 'unknown' allow subsequent rules to be evaluated
    }
    if (!matchedRule) continue;

    if (!isExecutableFn(matchedRule, oppKey)) {
      skippedOpportunityKeys.push(oppKey);
      continue;
    }

    const outcome = outcomesByExecKey.get(matchedRule.executionKey)?.get(oppKey);
    if (!outcome || outcome.invalidRisk || outcome.riskMoney <= 0) {
      skippedOpportunityKeys.push(oppKey);
      continue;
    }

    const isClosedByCutoff =
      outcome.isClosed &&
      outcome.exitTimeMs > 0 &&
      outcome.exitTimeMs < cutoffExclusiveMs;
    const netMoney = isClosedByCutoff ? outcome.netMoney : 0;
    const netR = isClosedByCutoff ? netMoney / outcome.riskMoney : null;

    const record: ExecutedTradeRecord = {
      opportunityKey: oppKey,
      setupId: outcome.setupId,
      ownerExecutionKey: matchedRule.executionKey,
      entryTimeMs: outcome.entryTimeMs,
      exitTimeMs: isClosedByCutoff ? outcome.exitTimeMs : outcome.exitTimeMs,
      isClosed: isClosedByCutoff,
      appliedLot: outcome.appliedLot,
      riskMoney: outcome.riskMoney,
      netMoney,
      netR,
      slMode: matchedRule.slMode,
      exitModel: matchedRule.exitModel,
    };

    ownedCountByRule[matchedRule.executionKey] =
      (ownedCountByRule[matchedRule.executionKey] ?? 0) + 1;

    if (isClosedByCutoff) closedTrades.push(record);
    else openTrades.push(record);
  }

  return {
    closedTrades,
    openTrades,
    skippedFirstMatchFailureCount: skippedOpportunityKeys.length,
    skippedOpportunityKeys,
    ownedCountByRule,
  };
}
