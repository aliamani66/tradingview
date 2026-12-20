import type {
  ApproachSpeedKind,
  EntryTrendAlignment,
  LineageNodeRefV1,
  SimulatedTradeSetup,
  StopLossMode,
} from '../types';
import {
  buildEventKey,
  buildOpportunityKey,
  extractNodeRefTfs,
  extractNodeRoles,
  type NodeFamily,
  classifyNodeFamilies,
} from './patternEligibility';

export type WallPresenceState = 'present' | 'absent_verified' | 'unknown';
export type TrendAlignmentFact = EntryTrendAlignment | 'unknown';

export interface PatternNestedParentFact {
  readonly boxId: string;
  readonly tfTag: string;
  readonly role: string;
  readonly roles: readonly string[];
  readonly aligned: boolean;
}

export interface PatternFacts {
  readonly opportunityKey: string;
  readonly eventKey: string;
  readonly rootNodeId: string | null;
  readonly symbol: string;
  readonly boxId: string;
  readonly tfTag: string;
  readonly isBuy: boolean;
  readonly nodeTypeKey: string | null;
  readonly roles: readonly string[];
  readonly families: readonly NodeFamily[];
  readonly refTfs: readonly string[];
  readonly swapGeneration: number;
  readonly entryTimeMs: number;
  readonly decisionTimeMs: number;
  readonly entryHourUtc: number;
  readonly entryDayUtc: string;
  readonly ancestors: readonly LineageNodeRefV1[];
  readonly nestedParents: readonly PatternNestedParentFact[];
  readonly lineageComplete: boolean;
  readonly hasEntryContext: boolean;
  readonly trendAlignment: TrendAlignmentFact;
  readonly approachSpeed: ApproachSpeedKind | 'unknown';
  readonly launchedFromHtfTf: string | null;
  readonly wallState: WallPresenceState;
  readonly wallDistPrice: number | null;
  readonly slRiskPrices: Readonly<Partial<Record<StopLossMode, number>>>;
}

/** Separate outcome carrier keyed by opportunityKey (never merged back into PatternFacts). */
export interface PatternOutcomeRef {
  readonly opportunityKey: string;
  readonly slMode: StopLossMode;
  readonly isClosed: boolean;
  readonly exitTimeMs: number;
  readonly netMoney: number;
  readonly riskMoney: number;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  const rec = value as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    deepFreeze(rec[k]);
  }
  return Object.freeze(value);
}

function parseRolesFromText(roleStr: string): string[] {
  const known = ['LS', 'RS', 'DP', 'Mouth', 'Origin', 'Swap', 'Flag'];
  const cleaned = roleStr.replace(/\[[^\]]*\]/g, '');
  const found: string[] = [];
  for (const r of known) {
    if (new RegExp(`\\b${r}\\d*\\b`).test(cleaned)) found.push(r);
  }
  return found.sort();
}

/**
 * Project a trade setup strictly into read-only, outcome-free decision-time `PatternFacts`.
 * Strips any ancestor/link confirmed after `decisionTimeMs`, never reads R/hitTP/MAE/MFE/exitTimeMs,
 * and distinguishes verified absent opposing wall from missing context (`unknown`).
 */
export function toPatternFacts(
  setup: SimulatedTradeSetup,
  params: { decisionTimeMs: number; symbol: string }
): PatternFacts {
  const { decisionTimeMs, symbol } = params;
  const roles = extractNodeRoles(setup);
  const families = classifyNodeFamilies(roles);
  const refTfs = extractNodeRefTfs(setup);

  const rawAncestors = setup.passport?.lineage?.ancestors ?? [];
  const ancestors: LineageNodeRefV1[] = [];
  for (const anc of rawAncestors) {
    if (
      (anc.knownAtMs !== null && anc.knownAtMs > decisionTimeMs) ||
      (anc.edgeKnownAtMs !== undefined && anc.edgeKnownAtMs !== null && anc.edgeKnownAtMs > decisionTimeMs)
    ) {
      break;
    }
    ancestors.push({ ...anc, roles: [...anc.roles], refTfs: [...anc.refTfs] });
  }

  const rootNodeId =
    ancestors.length > 0
      ? ancestors[ancestors.length - 1].nodeId
      : setup.passport?.parentBoxId || setup.boxId || null;

  const entryDate = new Date(setup.entryTimeMs);
  const entryHourUtc = entryDate.getUTCHours();
  const entryDayUtc = entryDate.toISOString().slice(0, 10);

  const nestedParents: PatternNestedParentFact[] = (setup.passport?.fractalParents ?? []).map(
    (p) => ({
      boxId: p.boxId,
      tfTag: p.tfTag,
      role: p.role,
      roles: parseRolesFromText(p.role),
      aligned: Boolean(p.aligned),
    })
  );

  const ctx = setup.entryContext;
  const hasEntryContext = Boolean(ctx);
  let wallState: WallPresenceState = 'unknown';
  let wallDistPrice: number | null = null;
  if (ctx) {
    if (typeof ctx.wallDistPrice === 'number' && Number.isFinite(ctx.wallDistPrice)) {
      wallState = 'present';
      wallDistPrice = ctx.wallDistPrice;
    } else if (ctx.wallDistPrice === null && ctx.opposingWallTf === null) {
      wallState = 'absent_verified';
    } else {
      wallState = 'unknown';
    }
  }

  const slRiskPrices: Partial<Record<StopLossMode, number>> = {};
  if (setup.slModes) {
    for (const mode of ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'] as const) {
      const rp = setup.slModes[mode]?.riskPrice;
      if (typeof rp === 'number' && Number.isFinite(rp) && rp > 0) {
        slRiskPrices[mode] = rp;
      }
    }
  }

  const opportunityKey = buildOpportunityKey({
    symbol,
    boxId: setup.boxId || '',
    tfTag: setup.tfTag || '',
    isBuy: Boolean(setup.isBuy),
    entryTimeMs: setup.entryTimeMs,
  });

  const eventKey = buildEventKey({
    symbol,
    entryTimeMs: setup.entryTimeMs,
    rootNodeId,
  });

  return deepFreeze({
    opportunityKey,
    eventKey,
    rootNodeId,
    symbol,
    boxId: setup.boxId || '',
    tfTag: setup.tfTag || '',
    isBuy: Boolean(setup.isBuy),
    nodeTypeKey: setup.nodeTypeKey || null,
    roles,
    families,
    refTfs,
    swapGeneration:
      setup.passport?.lineage?.self?.swapGeneration ??
      setup.passport?.swapGeneration ??
      setup.identity?.swapGeneration ??
      0,
    entryTimeMs: setup.entryTimeMs,
    decisionTimeMs,
    entryHourUtc,
    entryDayUtc,
    ancestors,
    nestedParents,
    lineageComplete: Boolean(
      setup.passport?.lineage?.complete && ancestors.length === rawAncestors.length
    ),
    hasEntryContext,
    trendAlignment: ctx ? ctx.trendAlignment : 'unknown',
    approachSpeed: ctx ? ctx.approachSpeed : 'unknown',
    launchedFromHtfTf: ctx?.launchedFromHtfTf ?? null,
    wallState,
    wallDistPrice,
    slRiskPrices,
  });
}
