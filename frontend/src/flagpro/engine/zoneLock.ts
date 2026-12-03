import {
  SimulatedTradeSetup,
  ZoneFilterFields,
  ZoneLockApplyMode,
  ZoneLockSettings,
} from '../types';
import {
  NodeGroupingMode,
  nodeGroupKeyOf,
  nodeTypeKeyOf,
} from '../dashboard/nodeTypeTable';
import type { ExitStrategyModel } from '../dashboard/analyticsEngine';

const SIDES = ['ALL', 'BUY', 'SELL'];
const GROUPINGS: NodeGroupingMode[] = ['exact', 'role_family', 'tf_role_family'];

// One rule for the dashboard filter and the chart lock, so they cannot drift.
export function tradeMatchesZoneFilter(
  setup: SimulatedTradeSetup,
  filter: ZoneFilterFields
): boolean {
  if (!filter.allowedTfs.includes(setup.tfTag || 'M5')) return false;
  if (filter.side === 'BUY' && !setup.isBuy) return false;
  if (filter.side === 'SELL' && setup.isBuy) return false;
  const hr = new Date(setup.entryTimeMs).getUTCHours();
  if (!filter.allowedHours.includes(hr)) return false;
  if (filter.selectedZoneKeys.length > 0) {
    const exactKey = nodeTypeKeyOf(setup);
    const grpKey = nodeGroupKeyOf(setup, filter.grouping);
    if (!filter.selectedZoneKeys.includes(exactKey) && !filter.selectedZoneKeys.includes(grpKey)) {
      return false;
    }
  }
  return true;
}

export function tradeAllowedByZoneLock(
  setup: SimulatedTradeSetup,
  lock: ZoneLockSettings | null | undefined
): boolean {
  if (!lock) return true;
  return tradeMatchesZoneFilter(setup, lock);
}

// Trades shown when a box is clicked or hovered: its active trades, else the evaluated ones the lock allows.
export function tradesToInspectForBox(
  activeTrades: SimulatedTradeSetup[],
  allEvaluatedTrades: SimulatedTradeSetup[],
  boxId: string,
  lock: ZoneLockSettings | null | undefined
): SimulatedTradeSetup[] {
  const active = activeTrades.filter((t) => t.boxId === boxId);
  if (active.length > 0) return active;
  return allEvaluatedTrades.filter(
    (t) => t.boxId === boxId && tradeAllowedByZoneLock(t, lock)
  );
}

// Settings come from localStorage or a patch, so anything malformed drops the lock.
export function normalizeZoneLock(raw: unknown): ZoneLockSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    !Array.isArray(r.allowedTfs) ||
    !Array.isArray(r.allowedHours) ||
    !Array.isArray(r.selectedZoneKeys) ||
    typeof r.side !== 'string' ||
    !SIDES.includes(r.side) ||
    typeof r.grouping !== 'string' ||
    !GROUPINGS.includes(r.grouping as NodeGroupingMode) ||
    typeof r.exitModel !== 'string' ||
    typeof r.appliedAtMs !== 'number'
  ) {
    return null;
  }
  const isStr = (x: unknown) => typeof x === 'string';
  if (
    r.allowedTfs.length === 0 ||
    r.allowedHours.length === 0 ||
    !r.allowedTfs.every(isStr) ||
    !r.selectedZoneKeys.every(isStr) ||
    !r.allowedHours.every((h) => Number.isInteger(h) && h >= 0 && h <= 23)
  ) {
    return null;
  }
  return {
    allowedTfs: [...r.allowedTfs],
    allowedHours: [...r.allowedHours],
    side: r.side as ZoneLockSettings['side'],
    selectedZoneKeys: [...r.selectedZoneKeys],
    grouping: r.grouping as NodeGroupingMode,
    exitModel: r.exitModel as ZoneLockSettings['exitModel'],
    appliedAtMs: r.appliedAtMs,
    ...(typeof r.sourceLabel === 'string' ? { sourceLabel: r.sourceLabel } : {}),
  };
}

// Stored settings from before M-06 have no mode; anything but 'keep' means today's behaviour.
export function normalizeZoneLockApplyMode(raw: unknown): ZoneLockApplyMode {
  return raw === 'keep' ? 'keep' : 'reset';
}

// Null when the selection would block every trade (no timeframe or no hour ticked).
export function buildZoneLockFromSelection(p: {
  filter: ZoneFilterFields;
  exitModel: ExitStrategyModel;
  nowMs: number;
  sourceLabel?: string;
}): ZoneLockSettings | null {
  const { filter } = p;
  if (filter.allowedTfs.length === 0 || filter.allowedHours.length === 0) return null;
  return {
    allowedTfs: [...filter.allowedTfs],
    allowedHours: [...filter.allowedHours].sort((a, b) => a - b),
    side: filter.side,
    selectedZoneKeys: [...filter.selectedZoneKeys],
    grouping: filter.grouping,
    exitModel: p.exitModel,
    appliedAtMs: p.nowMs,
    ...(p.sourceLabel ? { sourceLabel: p.sourceLabel } : {}),
  };
}
