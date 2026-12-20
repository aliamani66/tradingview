import { describe, expect, it } from 'vitest';
import { runWalkForward, type WalkForwardStepInput } from '../dashboard/patternLab/walkForward';
import type { ExecutedTradeRecord } from '../dashboard/patternLab/execute';

function execRec(
  oppKey: string,
  entryTimeMs: number,
  exitTimeMs: number,
  netMoney: number,
  riskMoney = 10
): ExecutedTradeRecord {
  return {
    opportunityKey: oppKey,
    setupId: oppKey,
    ownerExecutionKey: 'r1',
    entryTimeMs,
    exitTimeMs,
    isClosed: true,
    appliedLot: 0.1,
    riskMoney,
    netMoney,
    netR: netMoney / riskMoney,
    slMode: 'atr_buffer',
    exitModel: 'scale_25_tp1_75_tp2',
  };
}

describe('patternLab walk-forward OOS (PL-27)', () => {
  it('carries open positions across a basket-less step, settles once on exit, isolates trailing incomplete tail, and ignores future profit injection', () => {
    const steps: WalkForwardStepInput[] = [
      { stepId: 's1', testStartMs: 1000, testEndMs: 2000, isComplete: true },
      { stepId: 's2', testStartMs: 2000, testEndMs: 3000, isComplete: true },
      { stepId: 'tail', testStartMs: 3000, testEndMs: 3500, isComplete: false },
    ];

    const run = (futureBonus: number) =>
      runWalkForward({
        steps,
        startingBalance: 100,
        maxOpenRisk: { value: 15, unit: 'USD' },
        maxEquityDd: { value: 50, unit: 'PCT' },
        selectBasketForStep: (step) => ({
          signature: `sig_${step.stepId}`,
          executionKeys: step.stepId === 's1' ? ['r1'] : [], // s2 has NO basket!
        }),
        executeStepTrades: (step) => {
          if (step.stepId === 's1') {
            return [
              // Exits during s2 (2500 < 3000) -> carries open risk into s2, settles ONCE in s2!
              execRec('carry_1', 1200, 2500, 30 + futureBonus, 10),
            ];
          }
          if (step.stepId === 'tail') {
            // Must NOT pollute complete-steps ledger!
            return [execRec('tail_1', 3100, 3200, 999, 10)];
          }
          return [];
        },
      });

    const a = run(0);
    const b = run(500);

    // Future bonus never alters past selection signatures
    expect(a.stepReports.map((s) => s.basketSignature)).toEqual(
      b.stepReports.map((s) => s.basketSignature)
    );
    // Open trade entered in s1 carries through s2 (even with no basket) and settles once!
    expect(a.completeLedger.closedTrades).toHaveLength(1);
    expect(a.completeLedger.closedTrades[0].opportunityKey).toBe('carry_1');
    expect(a.completeLedger.finalBalance).toBe(130);
    expect(a.completeLedger.settledCountByStep.s1).toBe(0);
    expect(a.completeLedger.settledCountByStep.s2).toBe(1);
    expect(a.incompleteTailTrades).toHaveLength(1);
    expect(a.completeStepsCount).toBe(2);
  });
});
