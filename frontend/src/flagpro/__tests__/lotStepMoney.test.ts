import { describe, expect, it } from 'vitest';
import {
  buildScaleOutComparison,
  computePortfolioSimulation,
  DashboardMoneyConfig,
} from '../dashboard/analyticsEngine';
import {
  floorToVolumeStep,
  PARTIAL_EXIT_CONFIGS,
  resolveSteppedVolumes,
} from '../engine/exitModelEvaluator';
import { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';

function makeSlOutcome(
  mode: StopLossMode,
  isClosed: boolean,
  exitTimeMs: number,
  hitTP: number
): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 5,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: isClosed ? (hitTP > 0 ? 2005 : 1995) : 0,
    standardR: isClosed ? (hitTP > 0 ? hitTP : -1) : 0,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: 0,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : isClosed ? 'Loss_SL' : 'Open_Trade',
  };
}

/** Hand-made runner trade: hits TP2 under a partial scale-out model. */
function makeRunnerSetup(idx: number, hitTP: number): SimulatedTradeSetup {
  const exitTimeMs = 1_700_000_600_000;
  return {
    id: `tr_${idx}`,
    boxId: `box_${idx}`,
    boxName: `Box ${idx}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H1',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: 1_700_000_000_000,
    confirmTimeMs: 1_700_000_100_000,
    entryTimeMs: 1_700_000_200_000,
    waitBarsToEntry: 2,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 5,
    spreadPips: 1.5,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: hitTP >= 1 ? exitTimeMs : 0,
    tp2TimeMs: hitTP >= 2 ? exitTimeMs : 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP,
    isClosed: hitTP > 0,
    exitTimeMs,
    realizedR: hitTP > 0 ? hitTP : -1,
    scaleOutAvgR: 0,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    slModes: {
      fixed_pips: makeSlOutcome('fixed_pips', hitTP > 0, exitTimeMs, hitTP),
      atr_buffer: makeSlOutcome('atr_buffer', hitTP > 0, exitTimeMs, hitTP),
      pure_atr: makeSlOutcome('pure_atr', hitTP > 0, exitTimeMs, hitTP),
      box_percent: makeSlOutcome('box_percent', hitTP > 0, exitTimeMs, hitTP),
    },
    color: '#38bdf8',
  };
}

const CFG = (lot: number): DashboardMoneyConfig => ({
  startingBalance: 100,
  lotSize: lot,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_25_tp1_75_tp2',
  slModeOverride: 'atr_buffer',
});

describe('volume-step (lot step) rounding for scale-out money', () => {
  it('floors volumes to the 0.01 step (cents-safe)', () => {
    expect(floorToVolumeStep(0.0025)).toBe(0);
    expect(floorToVolumeStep(0.0075)).toBe(0);
    expect(floorToVolumeStep(0.0065)).toBe(0);
    expect(floorToVolumeStep(0.031)).toBe(0.03);
    expect(floorToVolumeStep(0.05)).toBe(0.05);
  });

  it('splits volumes per fraction and flags infeasible models', () => {
    const model = PARTIAL_EXIT_CONFIGS['scale_25_tp1_75_tp2']!;
    expect(resolveSteppedVolumes(model, 0.01)).toEqual({
      tp1Vol: 0,
      runnerVol: 0,
      remainderVol: 0.01,
      flagged: true,
    });
    expect(resolveSteppedVolumes(model, 0.2)).toEqual({
      tp1Vol: 0.05,
      runnerVol: 0.15,
      remainderVol: 0,
      flagged: false,
    });
  });

  it('lot 0.01 runner trade: TP1 money is 0, remainder closes at TP2 => 2R, and model is flagged', () => {
    const sim = computePortfolioSimulation([makeRunnerSetup(1, 2)], CFG(0.01));
    const t = sim.evaluatedTrades[0];
    // Old code: effectiveR 1.75, grossMoney 0.875 (money for 0.0025 lot MT5 cannot close)
    expect(t.effectiveR).toBe(2);
    expect(t.grossMoney).toBeCloseTo(1, 6);
    expect(sim.kpis.totalNetR).toBeCloseTo(2, 6);

    const rows = buildScaleOutComparison([makeRunnerSetup(1, 2)], CFG(0.01));
    const flagged = rows.find((r) => r.model === 'scale_25_tp1_75_tp2');
    expect(flagged?.infeasible).toBe(true);
    const fine = rows.find((r) => r.model === 'scale_50_tp1_50_tp2');
    // 50/50 at 0.01 lot: TP1 0.005 also rounds to 0 => flagged too
    expect(fine?.infeasible).toBe(true);
  });

  it('lot 0.20 keeps the exact 1.75R split (divisible by the step)', () => {
    const sim = computePortfolioSimulation([makeRunnerSetup(1, 2)], CFG(0.2));
    expect(sim.evaluatedTrades[0].effectiveR).toBeCloseTo(1.75, 6);
    const rows = buildScaleOutComparison([makeRunnerSetup(1, 2)], CFG(0.2));
    expect(rows.find((r) => r.model === 'scale_25_tp1_75_tp2')?.infeasible).toBe(false);
  });
});
