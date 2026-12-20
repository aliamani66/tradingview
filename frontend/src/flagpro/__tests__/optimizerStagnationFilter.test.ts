import { describe, expect, it } from 'vitest';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import {
  extractStrategyCategories,
  OptimizerProfile,
  sortCategoryProfiles,
} from '../dashboard/backtestAnalyzer';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
} from '../types';

function makeSlMode(
  mode: StopLossMode,
  hitTP: number,
  riskPips: number,
  exitTimeMs: number,
  overrides: Partial<SingleSlModeOutcome> = {}
): SingleSlModeOutcome {
  const isClosed = true;
  const scaleOutAvgR =
    hitTP >= 4 ? 2.5 : hitTP === 3 ? 2.0 : hitTP === 2 ? 1.25 : hitTP === 1 ? 0.25 : isClosed ? -1 : 0;
  return {
    mode,
    slPrice: 1990,
    riskPrice: riskPips * 0.1,
    riskPips,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: hitTP > 0 ? 2010 : 1990,
    standardR: hitTP > 0 ? (hitTP === 4 ? 4 : 1.25) : -1,
    scaleOutHitTP: hitTP,
    scaleOutAvgR,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
    maeR: hitTP > 0 ? 0.2 : 1,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: exitTimeMs,
    scaleOutMaeR: hitTP > 0 ? 0.2 : 1,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: exitTimeMs,
    beOnlyMaeR: hitTP > 0 ? 0.2 : 1,
    tpTimes: [
      hitTP >= 1 ? exitTimeMs : 0,
      hitTP >= 2 ? exitTimeMs : 0,
      hitTP >= 3 ? exitTimeMs : 0,
      hitTP >= 4 ? exitTimeMs : 0,
    ],
    maeBeforeTp: [0, 0, 0, 0],
    stoppedOut: hitTP < 4,
    ...overrides,
  };
}

function makeSetup(opts: {
  id: string;
  entryTimeMs: number;
  winners: boolean;
  riskPips: number;
}): SimulatedTradeSetup {
  const entry = opts.entryTimeMs;
  const sl = (mode: StopLossMode) =>
    makeSlMode(mode, opts.winners ? 2 : 0, opts.riskPips, entry + 300_000);
  return {
    id: opts.id,
    boxId: `box_${opts.id}`,
    boxName: `Box ${opts.id}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: entry - 600_000,
    confirmTimeMs: entry - 300_000,
    entryTimeMs: entry,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1990,
    risk: opts.riskPips * 0.1,
    riskPips: opts.riskPips,
    spreadPips: 1,
    tp1: 2010,
    tp2: 2020,
    tp3: 2030,
    tp4: 2040,
    tp1TimeMs: opts.winners ? entry + 300_000 : 0,
    tp2TimeMs: opts.winners ? entry + 300_000 : 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: opts.winners ? 2 : 0,
    isClosed: true,
    exitTimeMs: entry + 300_000,
    realizedR: opts.winners ? 1.25 : -1,
    scaleOutAvgR: opts.winners ? 1.25 : -1,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: 'M5 Origin(H4) BU',
    slModes: {
      fixed_pips: sl('fixed_pips'),
      atr_buffer: sl('atr_buffer'),
      pure_atr: sl('pure_atr'),
      box_percent: sl('box_percent'),
    },
    color: '#38bdf8',
  } as unknown as SimulatedTradeSetup;
}

const BASE_MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 100,
  lotSize: 0.04,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

/**
 * Fixture (outcome flip by stop mode):
 * - "h5" trades (hour 05, Jan-Mar + Sep-Dec, riskPips 60) WIN under fixed_pips (+$30 each) and LOSE
 *   under the ATR-based modes. Hour 05 is inside the wide sessions only.
 * - "fresh" trades (hours 10/18, all 12 months, riskPips 4) WIN under every mode (+$2 each), so the
 *   narrow london_ny set makes a new high every month (stagnation <= 35 days).
 * - "gap" trades (hour 10, Apr-Aug, riskPips 60) WIN only under the ATR-based modes, LOSE under
 *   fixed_pips -> the wide fixed_pips blend has no realised new high from ~April until deep into the
 *   second half (stagnation >= 100 days), and it survives stage 1 thanks to the big h5 wins.
 */
function buildYearSetups(): SimulatedTradeSetup[] {
  const setups: SimulatedTradeSetup[] = [];
  const goodMonths = [0, 1, 2, 8, 9, 10, 11];
  for (let day = 0; day < 28; day += 7) {
    for (const m of goodMonths) {
      setups.push(
        makeSetup({
          id: `h5_${m}_${day}`,
          entryTimeMs: Date.UTC(2026, m, 1 + day, 5, 0, 0),
          winners: true,
          riskPips: 60,
        })
      );
      for (const hr of [10, 18]) {
        setups.push(
          makeSetup({
            id: `fresh_${m}_${day}_${hr}`,
            entryTimeMs: Date.UTC(2026, m, 1 + day, hr, 0, 0),
            winners: true,
            riskPips: 4,
          })
        );
      }
    }
    for (const m of [3, 4, 5, 6, 7]) {
      setups.push(
        makeSetup({
          id: `gap_${m}_${day}`,
          entryTimeMs: Date.UTC(2026, m, 1 + day, 10, 0, 0),
          winners: true,
          riskPips: 60,
        })
      );
    }
  }
  for (const s of setups) {
    const winFixed = !s.id.startsWith('gap_'); // h5 + fresh win under fixed, gap loses
    const winAtr = s.id.startsWith('gap_'); // only gap wins under the ATR modes
    const fixed = s.slModes.fixed_pips;
    const flip = (win: boolean) => ({
      hitTP: win ? 2 : 0,
      isClosed: true,
      standardR: win ? 1.25 : -1,
      scaleOutAvgR: win ? 1.25 : -1,
      outcomeLabel: win ? 'Win_1:2' : 'Loss_SL',
    });
    s.slModes = {
      fixed_pips: { ...fixed, ...flip(winFixed), exitTimeMs: fixed.exitTimeMs },
      atr_buffer: { ...fixed, ...flip(winAtr), exitTimeMs: fixed.exitTimeMs },
      pure_atr: { ...fixed, ...flip(winAtr), exitTimeMs: fixed.exitTimeMs },
      box_percent: { ...fixed, ...flip(winAtr), exitTimeMs: fixed.exitTimeMs },
    };
    s.hitTP = winFixed ? 2 : 0;
    s.realizedR = winFixed ? 1.25 : -1;
    s.scaleOutAvgR = winFixed ? 1.25 : -1;
  }
  return setups;
}

function flatProfileById(cats: { low: OptimizerProfile[]; medium: OptimizerProfile[]; high: OptimizerProfile[]; topProfit: OptimizerProfile[] }): OptimizerProfile[] {
  return [...cats.low, ...cats.medium, ...cats.high, ...cats.topProfit];
}

describe('optimizer stagnation cap and monthly-consistency fields', () => {
  const setups = buildYearSetups();
  const baseParams = {
    rawSetups: setups,
    moneyCfg: BASE_MONEY_CFG,
    excludeH4AndAbove: true,
    minSample: 3,
    riskThresholds: DEFAULT_RISK_THRESHOLDS,
    topNPerCategory: 20,
  };

  it('without a cap both sessions survive, stagnation fields are filled, and min_stagnation puts london_ny first', () => {
    const cats = extractStrategyCategories({ ...baseParams, maxStagnationDaysCap: undefined });
    const all = flatProfileById(cats);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((p) => typeof p.maxStagnationDays === 'number')).toBe(true);
    expect(all.every((p) => typeof p.profitableMonths === 'number' && typeof p.totalMonths === 'number')).toBe(true);

    const staggy = all.find((p) => p.maxStagnationDays >= 100);
    expect(staggy, 'expected a profile with a long mid-year flat stretch').toBeTruthy();
    const fresh = all.find((p) => p.sessionId === 'london_ny' && p.maxStagnationDays <= 35);
    expect(fresh, 'expected a london_ny profile that makes a new high at least monthly').toBeTruthy();
    expect(fresh!.profitableMonths).toBeGreaterThan(0);

    const sorted = sortCategoryProfiles(all, 'min_stagnation');
    expect(sorted[0].maxStagnationDays).toBeLessThan(staggy!.maxStagnationDays);
    expect(sorted[sorted.length - 1].maxStagnationDays).toBe(staggy!.maxStagnationDays);
  });

  it('monthly_consistency sorts by profitableMonthsPct descending', () => {
    const cats = extractStrategyCategories(baseParams);
    const all = flatProfileById(cats);
    const sorted = sortCategoryProfiles(all, 'monthly_consistency');
    const pct = (p: OptimizerProfile) => p.profitableMonthsPct ?? -1;
    for (let i = 1; i < sorted.length; i++) {
      expect(pct(sorted[i - 1])).toBeGreaterThanOrEqual(pct(sorted[i]));
    }
  });

  it('maxStagnationDaysCap 60 removes the long-flat strategy completely', () => {
    const cats = extractStrategyCategories({ ...baseParams, maxStagnationDaysCap: 60 });
    const all = flatProfileById(cats);
    expect(all.length).toBeGreaterThan(0);
    expect(all.some((p) => p.maxStagnationDays >= 100)).toBe(false);
    expect(all.every((p) => p.maxStagnationDays <= 60)).toBe(true);
    expect(all.some((p) => p.sessionId === 'london_ny')).toBe(true);
  });
});

// keep import used
void STOP_LOSS_MODES_ORDER;
