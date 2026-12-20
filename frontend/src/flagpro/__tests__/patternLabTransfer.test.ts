import { describe, expect, it } from 'vitest';
import {
  evaluateFamilyTransfer,
  type TransferFamilyRunInput,
} from '../dashboard/patternLab/transfer';

const MON = Date.UTC(2025, 0, 6, 0, 0, 0);
const WEEK = 7 * 86_400_000;

function makeTrades(count: number, rVal: number, prefix: string, families: string[]) {
  return Array.from({ length: count }, (_, i) => ({
    opportunityKey: `${prefix}_${i}`,
    ownerExecutionKey: 'shared|atr_buffer|scale_25_tp1_75_tp2',
    entryTimeMs: MON + i * WEEK,
    exitTimeMs: MON + i * WEEK + 3600_000,
    isClosed: true,
    riskMoney: 10,
    netMoney: rVal * 10,
    netR: rVal,
    families,
  }));
}

describe('patternLab family transfer (PL-28)', () => {
  it('deduplicates multi-role entries once under §4 priority, detects conflict even with negative sum, and flags 10 vs 9 insufficient', () => {
    const runs: TransferFamilyRunInput[] = [
      {
        excludedFamily: 'LS',
        hasCandidate: true,
        trades: [
          ...makeTrades(10, 0.5, 'ls_pos', ['LS', 'RS']), // Assigned to LS under §4 priority!
        ],
      },
      {
        excludedFamily: 'RS',
        hasCandidate: true,
        trades: [
          ...makeTrades(10, -1.2, 'rs_neg', ['RS']), // Positive LS + negative RS -> sum negative AND mixedConflict true!
        ],
      },
    ];
    const conflict = evaluateFamilyTransfer({ runs, seed: 7 });
    expect(conflict.sufficientFamiliesCount).toBe(2);
    expect(conflict.mixedConflict).toBe(true);
    expect(conflict.uniqueNetMoney).toBeLessThan(0);

    // 10 and 9 -> shortage NOT hidden by multi-role overlap
    const shortage = evaluateFamilyTransfer({
      runs: [
        { excludedFamily: 'LS', hasCandidate: true, trades: makeTrades(10, 0.5, 'u1', ['LS', 'RS']) },
        { excludedFamily: 'RS', hasCandidate: true, trades: makeTrades(9, 0.5, 'u2', ['RS']) },
      ],
      seed: 7,
    });
    expect(shortage.sufficientFamiliesCount).toBe(1);
    expect(shortage.passedMinimumFamilies).toBe(false);

    // Missing candidate is NOT counted as financial loss
    const noCand = evaluateFamilyTransfer({
      runs: [
        { excludedFamily: 'Swap', hasCandidate: false, trades: [] },
      ],
      seed: 7,
    });
    expect(noCand.familyRows[0].status).toBe('not_testable');
    expect(noCand.uniqueNetMoney).toBe(0);
  });
});
