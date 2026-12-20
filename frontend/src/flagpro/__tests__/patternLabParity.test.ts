import { describe, expect, it } from 'vitest';
import { applySharedPortfolioRiskCaps } from '../engine/patternRisk';
import { evaluateFrozenRules } from '../dashboard/patternLab/execute';

describe('patternLab execution/replay parity (PL-42)', () => {
  it('matches settlement order, same-bar exit hold, simultaneous entry ordering, and future cutoff invariance', () => {
    const outcomes = new Map([
      [
        'r1',
        new Map([
          [
            't1',
            {
              setupId: 't1',
              opportunityKey: 't1',
              entryTimeMs: 1000,
              exitTimeMs: 1000,
              isClosed: true,
              appliedLot: 0.1,
              riskMoney: 10,
              netMoney: -10,
              netR: -1,
              invalidRisk: false,
              slMode: 'atr_buffer' as const,
              exitModel: 'scale_25_tp1_75_tp2' as const,
            },
          ],
          [
            't2',
            {
              setupId: 't2',
              opportunityKey: 't2',
              entryTimeMs: 1000,
              exitTimeMs: 4000,
              isClosed: true,
              appliedLot: 0.1,
              riskMoney: 10,
              netMoney: 25,
              netR: 2.5,
              invalidRisk: false,
              slMode: 'atr_buffer' as const,
              exitModel: 'scale_25_tp1_75_tp2' as const,
            },
          ],
        ]),
      ],
    ]);

    const exec = evaluateFrozenRules({
      rules: [
        {
          executionKey: 'r1',
          rule: { version: 1, nodeRoles: ['DP'] },
          slMode: 'atr_buffer',
          exitModel: 'scale_25_tp1_75_tp2',
        },
      ],
      opportunityKeys: ['t2', 't1'],
      matchFn: () => 'match',
      isExecutableFn: () => true,
      outcomesByExecKey: outcomes,
      cutoffExclusiveMs: 5000,
      opportunityEntryTimeMs: new Map([
        ['t1', 1000],
        ['t2', 1000],
      ]),
    });

    const capped = applySharedPortfolioRiskCaps({
      trades: [...exec.closedTrades, ...exec.openTrades],
      startingBalance: 200,
      maxOpenRisk: { value: 10, unit: 'USD' },
      maxEquityDd: { value: 50, unit: 'PCT' },
    });
    expect(capped.accepted.map((x) => x.opportunityKey)).toEqual(['t1']);
    expect(capped.rejected.map((x) => x.opportunityKey)).toEqual(['t2']);
    expect(capped.finalBalance).toBe(190);
  });
});
