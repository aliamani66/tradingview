import { describe, expect, it } from 'vitest';
import { extractTopStrategies } from '../dashboard/backtestAnalyzer';
import {
  buildScaleOutComparison,
  computePortfolioSimulation,
  DashboardMoneyConfig,
} from '../dashboard/analyticsEngine';
import {
  floorToVolumeStep,
  PARTIAL_EXIT_CONFIGS,
  resolveSixStageSteppedVolumes,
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

  it('resolveSixStageSteppedVolumes splits 0.06 lot into six 0.01 tranches and flags lot < 0.06', () => {
    expect(resolveSixStageSteppedVolumes(0.06)).toEqual({
      tranches: [0.01, 0.01, 0.01, 0.01, 0.01, 0.01],
      remainderVol: 0,
      flagged: false,
    });
    expect(resolveSixStageSteppedVolumes(0.12)).toEqual({
      tranches: [0.02, 0.02, 0.02, 0.02, 0.02, 0.02],
      remainderVol: 0,
      flagged: false,
    });
    expect(resolveSixStageSteppedVolumes(0.04).flagged).toBe(true);
    expect(resolveSixStageSteppedVolumes(0.01).flagged).toBe(true);

    expect(
      buildScaleOutComparison([makeRunnerSetup(1, 2)], CFG(0.04)).find(
        (r) => r.model === 'scale_out_be'
      )?.infeasible
    ).toBe(true);
    expect(
      buildScaleOutComparison([makeRunnerSetup(1, 2)], CFG(0.06)).find(
        (r) => r.model === 'scale_out_be'
      )?.infeasible
    ).toBe(false);
  });

  it('Stage 1 extractTopStrategies aligns partial-exit stepped volumes with Stage 2', () => {
    const mkTrade = (idx: number, isWin: boolean): SimulatedTradeSetup => {
      const s = makeRunnerSetup(idx, isWin ? 2 : 0);
      const entryTs = 1_700_000_200_000 + idx * 86_400_000;
      const exitTs = entryTs + 600_000;
      s.entryTimeMs = entryTs;
      s.exitTimeMs = exitTs;
      s.tp1TimeMs = isWin ? entryTs + 300_000 : 0;
      s.tp2TimeMs = isWin ? exitTs : 0;
      s.isClosed = true;
      s.realizedR = isWin ? 2 : -1;
      s.slModes.atr_buffer = {
        ...makeSlOutcome('atr_buffer', true, exitTs, isWin ? 2 : 0),
        outcomeLabel: isWin ? 'Win_1:2' : 'Loss_SL',
        beOnlyHitTP: isWin ? 2 : 0,
        beOnlyClosed: true,
        beOnlyExitTimeMs: exitTs,
      };
      return s;
    };
    // Repeat [6 wins, 11 losses] across train + OOS at 0.01 lot under scale_25_tp1_75_tp2:
    // naive 1.75R gives 6*1.75 - 11 = -0.5R (rejected in Stage 1); stepped 2.0R (tp1Vol=0) gives +1.0R (accepted).
    const seventeen = [
      true, false, false,
      true, false, false,
      true, false, false,
      true, false, false,
      true, false, false,
      true, false,
    ];
    const mixedSetups: SimulatedTradeSetup[] = [...seventeen, ...seventeen].map((isWin, i) =>
      mkTrade(i, isWin)
    );

    const res = extractTopStrategies({
      rawSetups: mixedSetups,
      moneyCfg: CFG(0.01),
      excludeH4AndAbove: true,
      minSample: 3,
      lockedSlMode: 'atr_buffer',
      lockedExitModel: 'scale_25_tp1_75_tp2',
    });
    expect(res.length).toBeGreaterThan(0);
    expect(res[0].netProfit).toBeGreaterThan(0);
  });
});
