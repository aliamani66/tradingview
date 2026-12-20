import { describe, expect, it } from 'vitest';
import { measureConcentration } from '../dashboard/patternLab/concentration';

describe('patternLab concentration stress (PL-19B)', () => {
  it('computes [50, 40, 30, 10, -20] -> base 110, drop1 60, drop3 -10 without mutating input or backfilling', () => {
    const trades = [
      { opportunityKey: 'a', entryTimeMs: Date.UTC(2025, 0, 5), exitTimeMs: Date.UTC(2025, 0, 6), isClosed: true, netMoney: 50, riskMoney: 10 },
      { opportunityKey: 'b', entryTimeMs: Date.UTC(2025, 0, 10), exitTimeMs: Date.UTC(2025, 0, 11), isClosed: true, netMoney: 40, riskMoney: 10 },
      { opportunityKey: 'c', entryTimeMs: Date.UTC(2025, 0, 31, 23), exitTimeMs: Date.UTC(2025, 1, 1, 1), isClosed: true, netMoney: 30, riskMoney: 10 },
      { opportunityKey: 'd', entryTimeMs: Date.UTC(2025, 1, 5), exitTimeMs: Date.UTC(2025, 1, 6), isClosed: true, netMoney: 10, riskMoney: 10 },
      { opportunityKey: 'e', entryTimeMs: Date.UTC(2025, 1, 10), exitTimeMs: Date.UTC(2025, 1, 11), isClosed: true, netMoney: -20, riskMoney: 10 },
    ];
    const snapshot = JSON.stringify(trades);
    const res = measureConcentration(trades);

    expect(JSON.stringify(trades)).toBe(snapshot);
    expect(res.baseNetMoney).toBe(110);
    expect(res.dropTop1.remainingNetMoney).toBe(60);
    expect(res.dropTop1.removedIds).toEqual(['a']);
    expect(res.dropTop1.status).toBe('pass');

    expect(res.dropTop3.remainingNetMoney).toBe(-10);
    expect(res.dropTop3.removedIds).toEqual(['a', 'b', 'c']);
    expect(res.dropTop3.status).toBe('fragile');

    // Trade 'c' entered Jan 31 and exited Feb 1 -> belongs to Feb (2025-02), whose net = 30+10-20 = 20
    // Jan net = 50+40 = 90 -> best UTC exit month is 2025-01, remaining = 20 (pass)
    expect(res.dropBestMonth.status).toBe('pass');
    expect(res.dropBestMonth.bestMonthKey).toBe('2025-01');
    expect(res.dropBestMonth.remainingNetMoney).toBe(20);
    expect(res.dropBestMonth.removedIds).toEqual(['a', 'b']);
  });

  it('breaks ties by entryTimeMs ASC then opportunityKey ASC, marks single-month unknown, and flags empty remainder fragile', () => {
    const tied = [
      { opportunityKey: 'k2', entryTimeMs: Date.UTC(2025, 0, 2), exitTimeMs: Date.UTC(2025, 0, 3), isClosed: true, netMoney: 25, riskMoney: 5 },
      { opportunityKey: 'k1', entryTimeMs: Date.UTC(2025, 0, 2), exitTimeMs: Date.UTC(2025, 0, 3), isClosed: true, netMoney: 25, riskMoney: 5 },
    ];
    const res = measureConcentration(tied);
    expect(res.dropTop1.removedIds).toEqual(['k1']);
    expect(res.dropTop3.status).toBe('fragile');
    expect(res.dropTop3.remainingCount).toBe(0);
    expect(res.dropTop3.remainingMeanNetR).toBeNull();
    expect(res.dropBestMonth.status).toBe('unknown');
  });
});
