import {
  STOP_LOSS_MODES_ORDER,
  type SimulatedTradeSetup,
  type StopLossMode,
} from '../types';

export type NodeFamily = 'LS' | 'RS' | 'DP' | 'Mouth' | 'Origin' | 'Swap' | 'Flag';

/** Fixed priority order from spec §4 (never altered during runtime). */
export const PATTERN_FAMILY_ORDER: readonly NodeFamily[] = [
  'LS',
  'RS',
  'DP',
  'Mouth',
  'Origin',
  'Swap',
  'Flag',
];

const KNOWN_ROLES = new Set<string>(PATTERN_FAMILY_ORDER);

/**
 * Strip bracketed source annotations such as `[Origin(H4)]` so `Swap1[Origin(H4)]`
 * is NEVER misclassified as having the `Origin` role on the entry node itself.
 */
function stripBracketContents(raw: string): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

/**
 * Extract canonical sorted role tags belonging to the entry node itself.
 * Returns `[]` when role cannot be established (unknown is NEVER defaulted to `Flag`).
 */
export function extractNodeRoles(setup: Pick<SimulatedTradeSetup, 'passport' | 'identity' | 'conciseRole' | 'nodeTypeKey'>): string[] {
  const lineageRoles = setup.passport?.lineage?.self?.roles;
  if (Array.isArray(lineageRoles) && lineageRoles.length > 0) {
    return Array.from(new Set(lineageRoles.filter((r) => KNOWN_ROLES.has(r)))).sort();
  }

  const roles = new Set<string>();
  const id = setup.identity;
  if (id) {
    if (Array.isArray(id.roles)) {
      for (const r of id.roles) {
        if (KNOWN_ROLES.has(r)) roles.add(r);
      }
    }
    if ((id.swapGeneration ?? 0) > 0) roles.add('Swap');
    if (roles.size === 0 && id.tfTag) roles.add('Flag');
    return Array.from(roles).sort();
  }

  const rawRole = setup.conciseRole || setup.nodeTypeKey || '';
  if (!rawRole) return [];
  const cleaned = stripBracketContents(rawRole);
  const parts = cleaned.split(/[/>\s]+/).filter(Boolean);
  for (const part of parts) {
    const base = part.replace(/\(.*$/, '').replace(/\d+$/, '');
    if (base === 'Swap' || /^Swap\d*$/i.test(part.replace(/\(.*$/, ''))) {
      roles.add('Swap');
    } else if (KNOWN_ROLES.has(base)) {
      roles.add(base);
    }
  }
  return Array.from(roles).sort();
}

/**
 * Extract reference timeframes (e.g. `H4`, `H1`) from a node's own entry tags.
 */
export function extractNodeRefTfs(setup: Pick<SimulatedTradeSetup, 'passport' | 'identity' | 'originSourceTfTag' | 'nodeTypeKey'>): string[] {
  const lineageRefs = setup.passport?.lineage?.self?.refTfs;
  if (Array.isArray(lineageRefs)) {
    return Array.from(new Set(lineageRefs.filter(Boolean))).sort();
  }
  const refs = new Set<string>();
  const push = (raw?: string | null) => {
    if (!raw) return;
    for (const part of String(raw).split(/[+/,\s]+/)) {
      if (part) refs.add(part);
    }
  };
  push(setup.originSourceTfTag);
  push(setup.identity?.originRefTfTag);
  push(setup.identity?.dpRefTfTag);
  push(setup.identity?.mouthParentTfTag);
  return Array.from(refs).sort();
}

/** Return all known families present in the given role list; empty if unknown. */
export function classifyNodeFamilies(roles: readonly string[]): NodeFamily[] {
  const set = new Set(roles);
  return PATTERN_FAMILY_ORDER.filter((fam) => set.has(fam));
}

/**
 * Assign an event to exactly one family according to the fixed priority order `LS > RS > DP > Mouth > Origin > Swap > Flag`.
 * Returns `null` when roles are empty/unknown.
 */
export function assignEventFamily(roles: readonly string[]): NodeFamily | null {
  const fams = classifyNodeFamilies(roles);
  return fams.length > 0 ? fams[0] : null;
}

/** Stable opportunity key per spec §2.1 (never depends on exit time or model). */
export function buildOpportunityKey(params: {
  symbol: string;
  boxId: string;
  tfTag: string;
  isBuy: boolean;
  entryTimeMs: number;
}): string {
  return `${params.symbol}|${params.boxId}|${params.tfTag}|${params.isBuy ? 'B' : 'S'}|${Math.trunc(params.entryTimeMs)}`;
}

/** Approximate independent-event key per spec §2.1: symbol + UTC date + provable root node (or 'unknown'). */
export function buildEventKey(params: {
  symbol: string;
  entryTimeMs: number;
  rootNodeId?: string | null;
}): string {
  const dayUtc = new Date(params.entryTimeMs).toISOString().slice(0, 10);
  const root =
    typeof params.rootNodeId === 'string' && params.rootNodeId.trim().length > 0
      ? params.rootNodeId.trim()
      : 'unknown';
  return `${params.symbol}|${dayUtc}|${root}`;
}

export type SlIneligibleReason =
  | 'missing_track'
  | 'invalid_risk'
  | 'atr_insufficient'
  | 'below_min_stop';

export interface SlEligibilityResult {
  eligibleSlModes: StopLossMode[];
  ineligibleReasons: Partial<Record<StopLossMode, SlIneligibleReason>>;
}

/**
 * Compute entry-time eligible stop-loss modes strictly from data valid at entry (no outcomes read).
 */
export function resolveEligibleSlModesAtEntry(
  setup: SimulatedTradeSetup,
  minStopPips = 0
): SlEligibilityResult {
  const eligibleSlModes: StopLossMode[] = [];
  const ineligibleReasons: Partial<Record<StopLossMode, SlIneligibleReason>> = {};
  const topAtrInsufficient = Boolean(
    (setup as { atrInsufficient?: boolean }).atrInsufficient
  );

  for (const mode of STOP_LOSS_MODES_ORDER) {
    const track = setup.slModes?.[mode];
    if (!track) {
      ineligibleReasons[mode] = 'missing_track';
      continue;
    }
    const trackAtrIns = Boolean(
      (track as { atrInsufficient?: boolean }).atrInsufficient
    );
    if ((mode === 'atr_buffer' || mode === 'pure_atr') && (trackAtrIns || (topAtrInsufficient && track.riskPips <= 0))) {
      ineligibleReasons[mode] = 'atr_insufficient';
      continue;
    }
    if (!(typeof track.riskPrice === 'number' && Number.isFinite(track.riskPrice) && track.riskPrice > 0)) {
      ineligibleReasons[mode] = 'invalid_risk';
      continue;
    }
    if (
      typeof minStopPips === 'number' &&
      minStopPips > 0 &&
      !(typeof track.riskPips === 'number' && track.riskPips >= minStopPips)
    ) {
      ineligibleReasons[mode] = 'below_min_stop';
      continue;
    }
    eligibleSlModes.push(mode);
  }

  return { eligibleSlModes, ineligibleReasons };
}

/**
 * Detect whether two rows sharing the same opportunityKey carry conflicting identity or entry geometry.
 */
export function isDuplicateOpportunityConflict(
  a: Pick<SimulatedTradeSetup, 'nodeTypeKey' | 'entryPrice'> & {
    boxGeometry?: { top: number; bottom: number };
  },
  b: Pick<SimulatedTradeSetup, 'nodeTypeKey' | 'entryPrice'> & {
    boxGeometry?: { top: number; bottom: number };
  }
): boolean {
  if ((a.nodeTypeKey || '') !== (b.nodeTypeKey || '')) return true;
  if (Math.abs((a.entryPrice ?? 0) - (b.entryPrice ?? 0)) > 1e-8) return true;
  if (a.boxGeometry && b.boxGeometry) {
    if (Math.abs(a.boxGeometry.top - b.boxGeometry.top) > 1e-8) return true;
    if (Math.abs(a.boxGeometry.bottom - b.boxGeometry.bottom) > 1e-8) return true;
  }
  return false;
}
