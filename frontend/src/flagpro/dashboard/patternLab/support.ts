import { weekStartMsUtc } from '../analyticsEngine';
import { assignEventFamily, type NodeFamily } from '../../engine/patternEligibility';
import type { PatternRuleScope } from '../../engine/patternRule';

export type SupportStage = 'discovery_raw' | 'discovery' | 'inner_validation' | 'method_oos' | 'transfer';

export interface SupportItem {
  opportunityKey: string;
  eventKey: string;
  entryTimeMs: number;
  isClosed: boolean;
  families: readonly string[];
}

export interface SupportThresholds {
  minTrainTrades?: number;
  minTrainHalfTrades?: number;
  minTrainWeeks?: number;
  minSharedFamilies?: number;
  minFamilyEvents?: number;
  minEvalTrades?: number;
  minEvalWeeks?: number;
  minTransferFamilies?: number;
  minTransferFamilyTrades?: number;
  minTransferWeeks?: number;
}

export interface SupportResult {
  passed: boolean;
  reasonCode:
    | 'ok'
    | 'no_opportunities'
    | 'insufficient_trades'
    | 'insufficient_half_trades'
    | 'insufficient_weeks'
    | 'insufficient_families';
  uniqueOpportunities: number;
  closedCount: number;
  openCount: number;
  h1Closed: number;
  h2Closed: number;
  activeWeeks: number;
  supportingFamilies: number;
  distinctEvents: number;
  familyEventCounts: Partial<Record<NodeFamily, number>>;
}

/**
 * Count unique opportunities, closed vs open trades, active UTC weeks, time-half balance
 * (exact midpoint placed in H2), and single-family event assignments per spec §4 & §5.1.
 */
export function evaluateSupport(params: {
  items: readonly SupportItem[];
  scope: PatternRuleScope;
  stage: SupportStage;
  windowStartMs: number;
  effectiveEndMs: number;
  thresholds?: SupportThresholds;
}): SupportResult {
  const { items, scope, stage, windowStartMs, effectiveEndMs } = params;
  const th = params.thresholds ?? {};
  const minTrainTrades = th.minTrainTrades ?? 24;
  const minTrainHalfTrades = th.minTrainHalfTrades ?? 8;
  const minTrainWeeks = th.minTrainWeeks ?? 8;
  const minSharedFamilies = th.minSharedFamilies ?? 2;
  const minFamilyEvents = th.minFamilyEvents ?? 5;
  const minEvalTrades = th.minEvalTrades ?? 12;
  const minEvalWeeks = th.minEvalWeeks ?? 6;
  const minTransferFamilies = th.minTransferFamilies ?? 2;
  const minTransferWeeks = th.minTransferWeeks ?? 8;

  const midMs = windowStartMs + Math.floor((effectiveEndMs - windowStartMs) / 2);
  const seenOpps = new Set<string>();
  let closedCount = 0;
  let openCount = 0;
  let h1Closed = 0;
  let h2Closed = 0;
  const weeks = new Set<number>();
  const eventRoles = new Map<string, Set<string>>();

  for (const item of items) {
    if (seenOpps.has(item.opportunityKey)) continue;
    seenOpps.add(item.opportunityKey);

    const counted = stage === 'discovery_raw' ? true : item.isClosed;
    if (item.isClosed) closedCount += 1;
    else openCount += 1;

    if (!counted) continue;
    if (item.entryTimeMs < midMs) h1Closed += 1;
    else h2Closed += 1;
    weeks.add(weekStartMsUtc(item.entryTimeMs));

    const existing = eventRoles.get(item.eventKey);
    if (existing) {
      for (const fam of item.families) existing.add(fam);
    } else {
      eventRoles.set(item.eventKey, new Set(item.families));
    }
  }

  const familyEventCounts: Partial<Record<NodeFamily, number>> = {};
  for (const roleSet of eventRoles.values()) {
    const fam = assignEventFamily(Array.from(roleSet));
    if (!fam) continue;
    familyEventCounts[fam] = (familyEventCounts[fam] ?? 0) + 1;
  }
  let supportingFamilies = 0;
  for (const cnt of Object.values(familyEventCounts)) {
    if (typeof cnt === 'number' && cnt >= minFamilyEvents) supportingFamilies += 1;
  }

  const base = {
    uniqueOpportunities: seenOpps.size,
    closedCount,
    openCount,
    h1Closed,
    h2Closed,
    activeWeeks: weeks.size,
    supportingFamilies,
    distinctEvents: eventRoles.size,
    familyEventCounts,
  };

  if (seenOpps.size === 0) {
    return { ...base, passed: false, reasonCode: 'no_opportunities' };
  }

  if (stage === 'discovery' || stage === 'discovery_raw') {
    const n = stage === 'discovery_raw' ? seenOpps.size : closedCount;
    if (n < minTrainTrades) return { ...base, passed: false, reasonCode: 'insufficient_trades' };
    if (h1Closed < minTrainHalfTrades || h2Closed < minTrainHalfTrades) {
      return { ...base, passed: false, reasonCode: 'insufficient_half_trades' };
    }
    if (weeks.size < minTrainWeeks) {
      return { ...base, passed: false, reasonCode: 'insufficient_weeks' };
    }
    if (scope === 'shared' && supportingFamilies < minSharedFamilies) {
      return { ...base, passed: false, reasonCode: 'insufficient_families' };
    }
    return { ...base, passed: true, reasonCode: 'ok' };
  }

  if (stage === 'transfer') {
    if (weeks.size < minTransferWeeks) {
      return { ...base, passed: false, reasonCode: 'insufficient_weeks' };
    }
    if (supportingFamilies < minTransferFamilies) {
      return { ...base, passed: false, reasonCode: 'insufficient_families' };
    }
    return { ...base, passed: true, reasonCode: 'ok' };
  }

  // inner_validation / method_oos
  if (closedCount < minEvalTrades) {
    return { ...base, passed: false, reasonCode: 'insufficient_trades' };
  }
  if (weeks.size < minEvalWeeks) {
    return { ...base, passed: false, reasonCode: 'insufficient_weeks' };
  }
  return { ...base, passed: true, reasonCode: 'ok' };
}
