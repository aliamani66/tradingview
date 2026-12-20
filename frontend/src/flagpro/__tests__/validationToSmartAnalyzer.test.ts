import { describe, it, expect } from 'vitest';
import type { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';
import type { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { filterRawSetupsByLockedScope } from '../dashboard/BacktestAnalyzerView';
import { extractStrategyCategories } from '../dashboard/backtestAnalyzer';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';

const ZONE_A = 'M5 ▲ Origin(H4)';
const ZONE_B = 'M5 ▲ LS(H4)';

function makeSetup(id: string, nodeTypeKey: string, hitTP = 2): SimulatedTradeSetup {
  const entryTimeMs = Date.UTC(2024, 0, 1, 10, 0, 0);
  const modes: StopLossMode[] = ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'];
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of modes) {
    const o: SingleSlModeOutcome = {
      mode: m,
      slPrice: 1995,
      riskPrice: 5,
      riskPips: 50,
      hitTP,
      isClosed: true,
      exitTimeMs: entryTimeMs + 600_000,
      exitPrice: 2000,
      standardR: hitTP > 0 ? hitTP : -1,
      scaleOutHitTP: hitTP,
      scaleOutAvgR: hitTP > 0 ? 1 : -1,
      scaleOutClosed: true,
      scaleOutExitTimeMs: entryTimeMs + 600_000,
      beOnlyHitTP: hitTP,
      beOnlyClosed: true,
      beOnlyExitTimeMs: entryTimeMs + 600_000,
      outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
      tpTimes: [entryTimeMs + 600_000, entryTimeMs + 600_000, 0, 0, 0, 0],
    };
    slModes[m] = o;
  }
  return {
    id,
    boxId: `box_${id}`,
    boxName: `Box ${id}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.8,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    hitTP,
    isClosed: true,
    exitTimeMs: entryTimeMs + 600_000,
    realizedR: hitTP > 0 ? 2 : -1,
    scaleOutAvgR: 1.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey,
    slModes,
    color: '#00e676',
  } as SimulatedTradeSetup;
}

const MONEY: DashboardMoneyConfig = {
  startingBalance: 200,
  lotSize: 0.01,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'fixed_2r',
};

describe('filterRawSetupsByLockedScope', () => {
  it('returns all setups untouched when scope is null or empty', () => {
    const pool = [makeSetup('a', ZONE_A), makeSetup('b', ZONE_B)];
    expect(filterRawSetupsByLockedScope(pool, null)).toBe(pool);
    expect(filterRawSetupsByLockedScope(pool, { zoneKeys: [], grouping: 'exact', sourceLabel: 'x' })).toBe(pool);
  });

  it('filters by exact zone key so the optimizer never selects zones outside the lock', () => {
    const pool = [
      ...[1, 2, 3, 4, 5].map((i) => makeSetup(`a${i}`, ZONE_A, 2)),
      ...[1, 2, 3, 4, 5].map((i) => makeSetup(`b${i}`, ZONE_B, 0)),
    ];
    const filtered = filterRawSetupsByLockedScope(pool, {
      zoneKeys: [ZONE_A],
      grouping: 'exact',
      sourceLabel: 'نواحی منتخب اعتبارسنجی',
    });
    expect(filtered.every((s) => s.nodeTypeKey === ZONE_A)).toBe(true);
    const cats = extractStrategyCategories({
      rawSetups: filtered,
      moneyCfg: MONEY,
      excludeH4AndAbove: false,
      minSample: 2,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    for (const cat of [cats.low, cats.medium, cats.high, cats.topProfit]) {
      for (const p of cat) {
        for (const zk of p.selectedZoneKeys) {
          expect(zk).toBe(ZONE_A);
        }
      }
    }
  });
});
