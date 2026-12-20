import { describe, expect, it } from 'vitest';
import { evaluateFrozenRules, type FrozenRuleEntry } from '../dashboard/patternLab/execute';
import type { CompactOutcomeTrade } from '../dashboard/patternLab/outcomes';

function makeOutcome(
  oppKey: string,
  entryTimeMs: number,
  exitTimeMs: number,
  netMoney: number,
  slMode: any,
  exitModel: any
): CompactOutcomeTrade {
  return {
    setupId: oppKey,
    opportunityKey: oppKey,
    entryTimeMs,
    exitTimeMs,
    isClosed: true,
    appliedLot: 0.1,
    riskMoney: 10,
    netMoney,
    netR: netMoney / 10,
    invalidRisk: false,
    slMode,
    exitModel,
  };
}

describe('patternLab timed frozen-rule execution (PL-23)', () => {
  it('enforces first-match-wins, order swap, no second chance on execution failure, unknown fallthrough, and cutoff masking', () => {
    const rA: FrozenRuleEntry = {
      executionKey: 'rA|atr_buffer|scale_25_tp1_75_tp2',
      rule: { version: 1, nodeRoles: ['DP'] },
      slMode: 'atr_buffer',
      exitModel: 'scale_25_tp1_75_tp2',
    };
    const rB: FrozenRuleEntry = {
      executionKey: 'rB|pure_atr|scale_50_tp1_50_tp2',
      rule: { version: 1, nodeRoles: ['DP'] },
      slMode: 'pure_atr',
      exitModel: 'scale_50_tp1_50_tp2',
    };

    const evalMatch = (ruleKey: string, oppKey: string): 'match' | 'miss' | 'unknown' => {
      if (oppKey === 'o_unk' && ruleKey === rA.executionKey) return 'unknown';
      return 'match';
    };

    const outcomes = new Map<string, Map<string, CompactOutcomeTrade>>([
      [
        rA.executionKey,
        new Map([
          ['o_both', makeOutcome('o_both', 1000, 2000, 15, 'atr_buffer', 'scale_25_tp1_75_tp2')],
          ['o_open', makeOutcome('o_open', 1500, 9000, 99, 'atr_buffer', 'scale_25_tp1_75_tp2')],
        ]),
      ],
      [
        rB.executionKey,
        new Map([
          ['o_both', makeOutcome('o_both', 1000, 2000, 25, 'pure_atr', 'scale_50_tp1_50_tp2')],
          ['o_fail', makeOutcome('o_fail', 1200, 2200, 30, 'pure_atr', 'scale_50_tp1_50_tp2')],
          ['o_unk', makeOutcome('o_unk', 1300, 2300, 12, 'pure_atr', 'scale_50_tp1_50_tp2')],
        ]),
      ],
    ]);

    const resAB = evaluateFrozenRules({
      rules: [rA, rB],
      opportunityKeys: ['o_both', 'o_fail', 'o_unk', 'o_open'],
      matchFn: (rule, opp) => evalMatch(rule.executionKey, opp),
      isExecutableFn: (rule, opp) => !(rule.executionKey === rA.executionKey && opp === 'o_fail'),
      outcomesByExecKey: outcomes,
      cutoffExclusiveMs: 5000,
    });

    // o_both owned by rA (+15), o_fail matched rA then failed executability -> rB BLOCKED!
    // o_unk returned unknown on rA -> rB allowed (+12)!
    // o_open exits at 9000 >= 5000 -> kept open with netMoney 0!
    expect(resAB.closedTrades.map((t) => [t.opportunityKey, t.ownerExecutionKey, t.netMoney])).toEqual([
      ['o_both', rA.executionKey, 15],
      ['o_unk', rB.executionKey, 12],
    ]);
    expect(resAB.openTrades.map((t) => t.opportunityKey)).toEqual(['o_open']);
    expect(resAB.skippedFirstMatchFailureCount).toBe(1);

    // Swap order -> rB owns o_both (+25)
    const resBA = evaluateFrozenRules({
      rules: [rB, rA],
      opportunityKeys: ['o_both'],
      matchFn: () => 'match',
      isExecutableFn: () => true,
      outcomesByExecKey: outcomes,
      cutoffExclusiveMs: 5000,
    });
    expect(resBA.closedTrades[0].ownerExecutionKey).toBe(rB.executionKey);
    expect(resBA.closedTrades[0].netMoney).toBe(25);

    // Empty rules -> empty ledger
    const empty = evaluateFrozenRules({
      rules: [],
      opportunityKeys: ['o_both'],
      matchFn: () => 'match',
      isExecutableFn: () => true,
      outcomesByExecKey: outcomes,
      cutoffExclusiveMs: 5000,
    });
    expect(empty.closedTrades).toEqual([]);
    expect(empty.openTrades).toEqual([]);

    // Invalid rule version throws
    expect(() =>
      evaluateFrozenRules({
        rules: [{ ...rA, rule: { ...rA.rule, version: 99 as any } }],
        opportunityKeys: ['o_both'],
        matchFn: () => 'match',
        isExecutableFn: () => true,
        outcomesByExecKey: outcomes,
        cutoffExclusiveMs: 5000,
      })
    ).toThrow(/version/i);
  });
});
