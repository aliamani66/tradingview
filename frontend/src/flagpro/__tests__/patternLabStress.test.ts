import { describe, expect, it } from 'vitest';
import { buildStressReport } from '../dashboard/patternLab/stress';

const MON = Date.UTC(2025, 0, 6, 0, 0, 0);
const WEEK = 7 * 86_400_000;

describe('patternLab stress report (PL-29)', () => {
  it('runs independent concentration and cost stress scenarios without stacking, never lets higher commission increase profit, and tags realized DD explicitly', () => {
    const trades = [
      { opportunityKey: 't1', entryTimeMs: MON, exitTimeMs: MON + 3600_000, isClosed: true, appliedLot: 0.1, netMoney: 100, riskMoney: 10 },
      { opportunityKey: 't2', entryTimeMs: MON + 5 * WEEK, exitTimeMs: MON + 5 * WEEK + 3600_000, isClosed: true, appliedLot: 0.1, netMoney: 15, riskMoney: 10 },
      { opportunityKey: 't3', entryTimeMs: MON + 9 * WEEK, exitTimeMs: MON + 9 * WEEK + 3600_000, isClosed: true, appliedLot: 0.1, netMoney: -10, riskMoney: 10 },
    ];
    const snapshot = JSON.stringify(trades);
    const rep = buildStressReport({
      trades,
      commissionPerLot: 6,
      pipValuePerStdLot: 10,
      regimeLabels: [],
    });

    expect(JSON.stringify(trades)).toBe(snapshot);
    expect(rep.baseNetMoney).toBe(105);
    expect(rep.drawdownKind).toBe('realized_settlement_only');
    expect(rep.costStress.commPlus1.netMoney!).toBeLessThanOrEqual(rep.baseNetMoney);
    expect(rep.costStress.commPlus25Pct.netMoney!).toBeLessThanOrEqual(rep.baseNetMoney);
    expect(rep.costStress.commPlus50Pct.netMoney!).toBeLessThanOrEqual(rep.costStress.commPlus25Pct.netMoney!);
    // Drop top 1 is independent of commission stress (105 - 100 = 5)
    expect(rep.concentration.dropTop1.remainingNetMoney).toBe(5);
    expect(rep.regimeStatus).toBe('insufficient');
  });
});
