import { describe, expect, it } from 'vitest';
import {
  buildConditionContrast,
  compareLedgerDeltas,
} from '../dashboard/patternLab/contrast';

const T0 = Date.UTC(2025, 0, 6, 10, 0, 0);

describe('patternLab contrast (PL-18)', () => {
  it('computes weighted stratified mean netR difference (0.3R vs -0.1R = 0.4R) without self-inclusion', () => {
    const base = { tfTag: '15m', isBuy: true, entryTimeMs: T0 };
    const rows = [
      // Treated: cond = true (mean 0.3R)
      { ...base, opportunityKey: 't1', netR: 0.3, netMoney: 3, riskMoney: 10, isClosed: true, axes: { room: 'ge_2r', htf: 'aligned' } },
      { ...base, opportunityKey: 't2', netR: 0.3, netMoney: 3, riskMoney: 10, isClosed: true, axes: { room: 'ge_2r', htf: 'aligned' } },
      // Control: same strata, cond missing/false (mean -0.1R)
      { ...base, opportunityKey: 'c1', netR: -0.1, netMoney: -1, riskMoney: 10, isClosed: true, axes: { room: 'lt_2r', htf: 'aligned' } },
      { ...base, opportunityKey: 'c2', netR: -0.1, netMoney: -1, riskMoney: 10, isClosed: true, axes: { room: 'lt_2r', htf: 'aligned' } },
    ];

    const res = buildConditionContrast({
      rows,
      testedAxis: 'room',
      treatedValue: 'ge_2r',
    });

    expect(res.status).toBe('descriptive');
    expect(res.treatedCount).toBe(2);
    expect(res.controlCount).toBe(2);
    expect(res.meanNetRDiff).toBeCloseTo(0.4, 10);
    expect(res.sharedStrataCount).toBe(1);
    expect(res.unmatchedTreatedShare).toBe(0);
    // Ensure treated rows were never counted inside control
    expect(res.controlOpportunityKeys).not.toContain('t1');
    expect(res.controlOpportunityKeys).not.toContain('t2');
  });

  it('weights shared strata by treated count, handles missing control, omits tested axis from matching, and detects zero-effect condition', () => {
    const feb = Date.UTC(2025, 1, 10, 10, 0, 0);
    const rows = [
      // Stratum A (weight 3 treated, diff = +0.5 - 0.1 = +0.4)
      { tfTag: '15m', isBuy: true, entryTimeMs: T0, opportunityKey: 'a1', netR: 0.5, netMoney: 5, riskMoney: 10, isClosed: true, axes: { room: 'ge_2r' } },
      { tfTag: '15m', isBuy: true, entryTimeMs: T0, opportunityKey: 'a2', netR: 0.5, netMoney: 5, riskMoney: 10, isClosed: true, axes: { room: 'ge_2r' } },
      { tfTag: '15m', isBuy: true, entryTimeMs: T0, opportunityKey: 'a3', netR: 0.5, netMoney: 5, riskMoney: 10, isClosed: true, axes: { room: 'ge_2r' } },
      { tfTag: '15m', isBuy: true, entryTimeMs: T0, opportunityKey: 'ac1', netR: 0.1, netMoney: 1, riskMoney: 10, isClosed: true, axes: { room: 'lt_2r' } },
      // Stratum B (weight 1 treated, diff = 0.0 - 0.4 = -0.4)
      { tfTag: '15m', isBuy: true, entryTimeMs: feb, opportunityKey: 'b1', netR: 0.0, netMoney: 0, riskMoney: 10, isClosed: true, axes: { room: 'ge_2r' } },
      { tfTag: '15m', isBuy: true, entryTimeMs: feb, opportunityKey: 'bc1', netR: 0.4, netMoney: 4, riskMoney: 10, isClosed: true, axes: { room: 'lt_2r' } },
      // Treated-only stratum (no control -> excluded from diff, counted in unmatched share)
      { tfTag: '1h', isBuy: false, entryTimeMs: feb, opportunityKey: 'u1', netR: 1.0, netMoney: 10, riskMoney: 10, isClosed: true, axes: { room: 'ge_2r' } },
    ];

    const weighted = buildConditionContrast({
      rows,
      testedAxis: 'room',
      treatedValue: 'ge_2r',
    });
    // Weighted diff = (3*0.4 + 1*(-0.4)) / 4 = 0.8 / 4 = 0.2
    expect(weighted.meanNetRDiff).toBeCloseTo(0.2, 10);
    expect(weighted.unmatchedTreatedShare).toBeCloseTo(1 / 5, 10);

    // No control at all -> unknown
    const noCtrl = buildConditionContrast({
      rows: rows.filter((r) => r.axes.room === 'ge_2r'),
      testedAxis: 'room',
      treatedValue: 'ge_2r',
    });
    expect(noCtrl.status).toBe('unknown');
    expect(noCtrl.meanNetRDiff).toBeNull();

    // Testing side axis must NOT fix side in stratum matching
    const sideRows = [
      { tfTag: '15m', isBuy: true, entryTimeMs: T0, opportunityKey: 's1', netR: 0.2, netMoney: 2, riskMoney: 10, isClosed: true, axes: { side: 'buy' } },
      { tfTag: '15m', isBuy: false, entryTimeMs: T0, opportunityKey: 's2', netR: 0.2, netMoney: 2, riskMoney: 10, isClosed: true, axes: { side: 'sell' } },
    ];
    const sideContrast = buildConditionContrast({
      rows: sideRows,
      testedAxis: 'side',
      treatedValue: 'buy',
    });
    expect(sideContrast.status).toBe('descriptive');
    expect(sideContrast.meanNetRDiff).toBeCloseTo(0, 10);

    // Independent ledger delta comparison
    const delta = compareLedgerDeltas(
      { netMoney: 120, tradeCount: 20, maxDdMoney: 30 },
      { netMoney: 100, tradeCount: 25, maxDdMoney: 35 }
    );
    expect(delta.netMoneyDiff).toBe(20);
    expect(delta.tradeCountDiff).toBe(-5);
    expect(delta.maxDdMoneyDiff).toBe(-5);
  });
});
