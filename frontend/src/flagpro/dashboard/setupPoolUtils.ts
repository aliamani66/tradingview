import type { FlagProComputedSnapshot, SimulatedTradeSetup, ZoneFilterFields } from '../types';
import type { DatasetScopeMode } from './dashboardTypes';
import type { StagnationMonthlyStats } from './analyticsEngine';

export const H4_PLUS_TF_TAGS = new Set(['H4', 'D1', 'W1']);

export const EMPTY_STAGNATION_STATS: StagnationMonthlyStats = {
  maxStagnationDays: 0,
  activeMonths: 0,
  profitableMonths: 0,
  totalMonths: 0,
  profitableMonthsPct: null,
  monthlyCells: [],
};

/** True when the active manual basket filter explicitly includes any H4/D1/W1 timeframe. */
export function filterExplicitlyAllowsH4Plus(filter: ZoneFilterFields | null): boolean {
  if (!filter) return false;
  if (filter.allowedTfs?.some((tf) => H4_PLUS_TF_TAGS.has(tf))) return true;
  return Boolean(filter.rules?.some((r) => r.allowedTfs?.some((tf) => H4_PLUS_TF_TAGS.has(tf))));
}

/**
 * Excludes macro H4/D1/W1 setups from dashboard header `activeSetups` when `excludeH4Plus` is on
 * and the user has not explicitly picked H4+ inside a basket filter.
 */
export function resolveHeaderActiveSetups(params: {
  pool: SimulatedTradeSetup[];
  analyzerFilter: ZoneFilterFields | null;
  excludeH4Plus: boolean;
}): SimulatedTradeSetup[] {
  const { pool, analyzerFilter, excludeH4Plus } = params;
  if (!excludeH4Plus || filterExplicitlyAllowsH4Plus(analyzerFilter)) return pool;
  return pool.filter((t) => !H4_PLUS_TF_TAGS.has(t.tfTag ?? ''));
}

export function resolveActiveSetupPool(params: {
  snapshot: FlagProComputedSnapshot | null;
  isRunSource: boolean;
  scopeMode: DatasetScopeMode;
  rawPool: SimulatedTradeSetup[];
  analyzerFilter: ZoneFilterFields | null;
}): SimulatedTradeSetup[] {
  const { snapshot, isRunSource, scopeMode, rawPool, analyzerFilter } = params;
  if (!snapshot) return [];
  if (isRunSource || scopeMode === 'raw_unfiltered') {
    return rawPool;
  }
  if (analyzerFilter !== null) {
    return rawPool;
  }
  return snapshot.trades || [];
}
