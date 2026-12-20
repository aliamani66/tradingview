import { describe, expect, it, vi } from 'vitest';
import { runSpreadReplayStress } from '../dashboard/patternLab/spreadReplay';

describe('patternLab exact spread replay (PL-30)', () => {
  const baseTrades = [
    {
      opportunityKey: 'k1',
      entryTimeMs: 1000,
      ownerExecutionKey: 'r1',
      netMoney: 20,
      riskMoney: 10,
    },
  ];

  it('aborts +25% and +50% replays immediately when baseline mismatches stored ledger', () => {
    const replayFn = vi.fn((mult: number) =>
      mult === 1
        ? [{ ...baseTrades[0], netMoney: 19 }] // mismatch!
        : []
    );
    const res = runSpreadReplayStress({
      expectedBaseline: baseTrades,
      replayFn,
    });
    expect(res.status).toBe('invalid_baseline');
    expect(replayFn).toHaveBeenCalledTimes(1);
    expect(res.plus25).toBeNull();
    expect(res.plus50).toBeNull();
  });

  it('runs independent +25% and +50% replays when baseline matches identically without mutating any run storage', () => {
    const replayFn = vi.fn((mult: number) => {
      if (mult === 1) return [...baseTrades];
      if (mult === 1.25) return [{ ...baseTrades[0], netMoney: 14 }];
      return []; // +50% spread drops entry completely
    });
    const res = runSpreadReplayStress({
      expectedBaseline: baseTrades,
      replayFn,
    });
    expect(res.status).toBe('ok');
    expect(replayFn).toHaveBeenCalledTimes(3);
    expect(res.plus25!.netMoney).toBe(14);
    expect(res.plus50!.tradeCount).toBe(0);
  });
});
