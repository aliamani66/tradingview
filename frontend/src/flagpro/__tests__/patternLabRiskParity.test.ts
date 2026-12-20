import { describe, expect, it } from 'vitest';
import { applySharedPortfolioRiskCaps } from '../engine/patternRisk';
import { applyPortfolioRiskCaps } from '../dashboard/patternLab/risk';

describe('patternLab shared engine risk parity (PL-41)', () => {
  it('shares identical single-source-of-truth risk enforcement between engine and Pattern Lab', () => {
    const trades = [
      {
        opportunityKey: 'a',
        ownerExecutionKey: 'r1',
        entryTimeMs: 1000,
        exitTimeMs: 5000,
        isClosed: true,
        riskMoney: 10,
        netMoney: 20,
        appliedLot: 0.1,
        slMode: 'atr_buffer' as const,
        exitModel: 'scale_25_tp1_75_tp2' as const,
      },
      {
        opportunityKey: 'b',
        ownerExecutionKey: 'r1',
        entryTimeMs: 1000,
        exitTimeMs: 5000,
        isClosed: true,
        riskMoney: 10,
        netMoney: 15,
        appliedLot: 0.1,
        slMode: 'atr_buffer' as const,
        exitModel: 'scale_25_tp1_75_tp2' as const,
      },
    ];

    const fromEngine = applySharedPortfolioRiskCaps({
      trades,
      startingBalance: 200,
      maxOpenRisk: { value: 12, unit: 'USD' },
      maxEquityDd: { value: 50, unit: 'PCT' },
    });
    const fromLab = applyPortfolioRiskCaps({
      trades,
      startingBalance: 200,
      maxOpenRisk: { value: 12, unit: 'USD' },
      maxEquityDd: { value: 50, unit: 'PCT' },
    });
    expect(fromEngine).toEqual(fromLab);
    expect(fromEngine.accepted).toHaveLength(1);
    expect(fromEngine.rejected).toHaveLength(1);
  });
});
