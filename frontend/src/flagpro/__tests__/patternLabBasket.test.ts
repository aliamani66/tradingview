import { describe, expect, it } from 'vitest';
import {
  buildBalancedBasket,
  computeBalancedBasketScore,
  pruneLosersAndReplay,
  type BasketCandidateInput,
} from '../dashboard/patternLab/basket';
import type { CompactOutcomeTrade } from '../dashboard/patternLab/outcomes';

const MON = Date.UTC(2025, 0, 6, 0, 0, 0);
const WEEK = 7 * 86_400_000;

function makeTrades(
  keys: string[],
  slMode: any,
  exitModel: any,
  netMoneyFn: (idx: number) => number,
  riskMoney = 10
): Map<string, CompactOutcomeTrade> {
  const m = new Map<string, CompactOutcomeTrade>();
  keys.forEach((k, idx) => {
    const entry = MON + idx * WEEK;
    const net = netMoneyFn(idx);
    m.set(k, {
      setupId: k,
      opportunityKey: k,
      entryTimeMs: entry,
      exitTimeMs: entry + 3600_000,
      isClosed: true,
      appliedLot: 0.1,
      riskMoney,
      netMoney: net,
      netR: net / riskMoney,
      invalidRisk: false,
      slMode,
      exitModel,
    });
  });
  return m;
}

describe('patternLab balanced basket builder (PL-25)', () => {
  it('scores net 120 / max(DD 12, risk 20) = 6, rejects 100% overlapping rule, and prunes without replacement', () => {
    expect(computeBalancedBasketScore(120, 12, 20)).toBe(6);

    const sharedKeys = Array.from({ length: 10 }, (_, i) => `sh_${i}`);
    const compKeys = Array.from({ length: 10 }, (_, i) => `cp_${i}`);

    const cA: BasketCandidateInput = {
      executionKey: 'A|atr_buffer|scale_25_tp1_75_tp2',
      rule: { version: 1, nodeRoles: ['DP'] },
      slMode: 'atr_buffer',
      exitModel: 'scale_25_tp1_75_tp2',
      memberOpportunityKeys: sharedKeys,
    };
    const cOverlap: BasketCandidateInput = {
      executionKey: 'B_ov|pure_atr|scale_25_tp1_75_tp2',
      rule: { version: 1, nodeRoles: ['DP'], context: { side: 'BUY' } },
      slMode: 'pure_atr',
      exitModel: 'scale_25_tp1_75_tp2',
      memberOpportunityKeys: sharedKeys, // 100% overlap with A -> must be rejected!
    };
    const cComp: BasketCandidateInput = {
      executionKey: 'C_comp|box_percent|scale_out_be',
      rule: { version: 1, nodeRoles: ['RS'] },
      slMode: 'box_percent',
      exitModel: 'scale_out_be',
      memberOpportunityKeys: compKeys,
    };

    const outcomes = new Map<string, Map<string, CompactOutcomeTrade>>([
      [cA.executionKey, makeTrades(sharedKeys, 'atr_buffer', 'scale_25_tp1_75_tp2', () => 12)],
      [cOverlap.executionKey, makeTrades(sharedKeys, 'pure_atr', 'scale_25_tp1_75_tp2', () => 15)],
      [cComp.executionKey, makeTrades(compKeys, 'box_percent', 'scale_out_be', () => 10)],
    ]);

    const built = buildBalancedBasket({
      candidates: [cA, cOverlap, cComp],
      outcomesByExecKey: outcomes,
      startingBalance: 1000,
      commissionPerLot: 0,
      pipValuePerStdLot: 10,
      maxOpenRisk: { value: 50, unit: 'USD' },
      maxEquityDd: { value: 50, unit: 'PCT' },
      cutoffExclusiveMs: MON + 30 * WEEK,
      policy: 'balanced',
    });

    // B_ov is more specific so it enters first; A has 100% overlap with B_ov so A is rejected; C_comp adds 10 new IDs!
    expect(built.selectedExecutionKeys).toEqual([cOverlap.executionKey, cComp.executionKey]);
    expect(built.rejectedCandidates.some((r) => r.executionKey === cA.executionKey)).toBe(true);
    expect(built.previewOnly).toBe(false);

    // Prune loser (drop B_ov): remaining basket replays from scratch with only C_comp (no replacement with A!)
    const pruned = pruneLosersAndReplay({
      proposedOrder: built.selectedExecutionKeys,
      acceptedExecutionKeys: [cComp.executionKey],
      allCandidates: [cA, cOverlap, cComp],
      outcomesByExecKey: outcomes,
      startingBalance: 1000,
      commissionPerLot: 0,
      pipValuePerStdLot: 10,
      maxOpenRisk: { value: 50, unit: 'USD' },
      maxEquityDd: { value: 50, unit: 'PCT' },
      cutoffExclusiveMs: MON + 30 * WEEK,
    });
    expect(pruned.finalExecutionKeys).toEqual([cComp.executionKey]);
    expect(pruned.stopped).toBe(false);
    expect(pruned.replay.closedTrades).toHaveLength(10);
  });
});
