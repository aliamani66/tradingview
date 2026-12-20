import { describe, expect, it } from 'vitest';
import { applyPortfolioRiskCaps, type RiskCapTrade } from '../dashboard/patternLab/risk';

function t(
  opportunityKey: string,
  entryTimeMs: number,
  exitTimeMs: number,
  riskMoney: number,
  netMoney: number,
  isClosed = true
): RiskCapTrade {
  return {
    opportunityKey,
    ownerExecutionKey: 'r1',
    entryTimeMs,
    exitTimeMs,
    isClosed,
    riskMoney,
    netMoney,
    appliedLot: 0.1,
    slMode: 'atr_buffer',
    exitModel: 'scale_25_tp1_75_tp2',
  };
}

describe('patternLab portfolio risk caps (PL-24)', () => {
  it('enforces open risk cap (2x$10 under $15 accepts 1), equality allowed, same-bar exit held until group ends, and 5% of $200 = $10', () => {
    const r1 = applyPortfolioRiskCaps({
      trades: [t('b', 1000, 5000, 10, 20), t('a', 1000, 5000, 10, 20)],
      startingBalance: 200,
      maxOpenRisk: { value: 15, unit: 'USD' },
      maxEquityDd: { value: 50, unit: 'PCT' },
    });
    expect(r1.previewOnly).toBe(false);
    // Ordered deterministically by opportunityKey ASC: 'a' accepted, 'b' rejected
    expect(r1.accepted.map((x) => x.opportunityKey)).toEqual(['a']);
    expect(r1.rejected.map((x) => [x.opportunityKey, x.reason])).toEqual([['b', 'max_open_risk']]);

    // Prior exit frees capacity; equality with cap (5% of $200 = $10) is allowed
    const rEq = applyPortfolioRiskCaps({
      trades: [t('x1', 1000, 2000, 10, 0), t('x2', 2001, 3000, 10, 5)],
      startingBalance: 200,
      maxOpenRisk: { value: 5, unit: 'PCT' },
      maxEquityDd: { value: 50, unit: 'PCT' },
    });
    expect(rEq.accepted).toHaveLength(2);

    // Same-bar exit (exitTimeMs === entryTimeMs) does NOT free capacity for simultaneous entry!
    const rSameBar = applyPortfolioRiskCaps({
      trades: [t('s1', 1000, 1000, 10, -10), t('s2', 1000, 3000, 10, 15)],
      startingBalance: 200,
      maxOpenRisk: { value: 10, unit: 'USD' },
      maxEquityDd: { value: 50, unit: 'PCT' },
    });
    expect(rSameBar.accepted.map((x) => x.opportunityKey)).toEqual(['s1']);
    expect(rSameBar.rejected.map((x) => [x.opportunityKey, x.reason])).toEqual([['s2', 'max_open_risk']]);

    // Depleted balance stops further entries
    const rBust = applyPortfolioRiskCaps({
      trades: [t('d1', 1000, 2000, 10, -200), t('d2', 3000, 4000, 10, 50)],
      startingBalance: 200,
      maxOpenRisk: { value: 100, unit: 'USD' },
      maxEquityDd: { value: 100, unit: 'PCT' },
    });
    expect(rBust.accepted.map((x) => x.opportunityKey)).toEqual(['d1']);
    expect(rBust.rejected[0].reason).toBe('insufficient_balance');

    // Missing cap sets previewOnly: true
    const rPrev = applyPortfolioRiskCaps({
      trades: [t('p1', 1000, 2000, 10, 5)],
      startingBalance: 200,
      maxOpenRisk: null,
      maxEquityDd: null,
    });
    expect(rPrev.previewOnly).toBe(true);
    expect(rPrev.missingCaps).toEqual(['maxOpenRisk', 'maxEquityDd']);
  });
});
