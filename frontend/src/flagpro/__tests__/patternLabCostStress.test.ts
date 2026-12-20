import { describe, expect, it } from 'vitest';
import { evaluateCostStress } from '../dashboard/patternLab/costStress';
import { measureConcentration } from '../dashboard/patternLab/concentration';

describe('patternLab cost stress (PL-19C)', () => {
  it('applies independent +$1/lot commission and +0.5 pip slippage with exact base riskMoney', () => {
    const trades = [
      {
        opportunityKey: 't1',
        entryTimeMs: Date.UTC(2025, 0, 6),
        exitTimeMs: Date.UTC(2025, 0, 7),
        isClosed: true,
        appliedLot: 0.2,
        netMoney: 0.15,
        riskMoney: 5,
      },
    ];
    const res = evaluateCostStress({
      trades,
      commissionPerLot: 6,
      pipValuePerStdLot: 10,
      concentration: measureConcentration(trades),
    });

    expect(res.commPlus1.status).toBe('fragile');
    expect(res.commPlus1.netMoney).toBeCloseTo(-0.05, 10);
    expect(res.commPlus1.meanNetR).toBeCloseTo(-0.01, 10);

    // +25% of $6/lot = $1.50/lot * 0.2 = $0.30 -> 0.15 - 0.30 = -0.15
    expect(res.commPlus25Pct.netMoney).toBeCloseTo(-0.15, 10);
    // +50% of $6/lot = $3.00/lot * 0.2 = $0.60 -> 0.15 - 0.60 = -0.45
    expect(res.commPlus50Pct.netMoney).toBeCloseTo(-0.45, 10);

    // +0.5 pip * $10/pip * 0.2 lot = $1.00 -> 0.15 - 1.00 = -0.85 (-0.17R) — NOT stacked with commission!
    expect(res.slippageHalfPip.status).toBe('fragile');
    expect(res.slippageHalfPip.netMoney).toBeCloseTo(-0.85, 10);
    expect(res.slippageHalfPip.meanNetR).toBeCloseTo(-0.17, 10);

    // Worst stress across applicable scenarios includes -0.17R
    expect(res.worstStressMeanNetR).toBeCloseTo(-0.17, 10);
  });

  it('marks zero or invalid appliedLot as unknown without falling back', () => {
    const badLot = [
      {
        opportunityKey: 'bad',
        entryTimeMs: Date.UTC(2025, 0, 6),
        exitTimeMs: Date.UTC(2025, 0, 7),
        isClosed: true,
        appliedLot: 0,
        netMoney: 10,
        riskMoney: 5,
      },
    ];
    const res = evaluateCostStress({
      trades: badLot,
      commissionPerLot: 0,
      pipValuePerStdLot: 10,
    });
    expect(res.commPlus1.status).toBe('unknown');
    expect(res.commPlus25Pct.status).toBe('unknown');
    expect(res.slippageHalfPip.status).toBe('unknown');
  });
});
