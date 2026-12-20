import { describe, it, expect } from 'vitest';
import type { EvaluatedMoneyTrade } from '../dashboard/analyticsEngine';
import { computeStagnationStats } from '../dashboard/analyticsEngine';

const DAY = 86_400_000;
// 2024-01-15 UTC (month 1), then months 2..7, then 2024-08-15 (month 8)
const MONTH_MS = (year: number, month0: number, day = 15) =>
  Date.UTC(year, month0, day, 12, 0, 0);

function mkTrade(
  id: string,
  entryTimeMs: number,
  netMoney: number,
  exitTimeMs?: number
): EvaluatedMoneyTrade {
  return {
    setup: { id, entryTimeMs } as EvaluatedMoneyTrade['setup'],
    effectiveR: 0,
    riskPips: 0,
    riskMoney: 0,
    grossMoney: netMoney,
    commissionMoney: 0,
    netMoney,
    isWin: netMoney > 0,
    hitTP: 0,
    outcomeLabel: netMoney > 0 ? 'win' : 'loss',
    isClosed: true,
    exitTimeMs,
  };
}

describe('computeStagnationStats', () => {
  it('scenario 1: mid-range stagnation over months 2..7 (~180d), 2 profitable months of 8', () => {
    const trades = [
      mkTrade('a', MONTH_MS(2024, 0, 10), 100, MONTH_MS(2024, 0, 12)),
      ...Array.from({ length: 6 }, (_, i) =>
        mkTrade(
          `s${i}`,
          MONTH_MS(2024, i + 1, 5),
          -5 / 6,
          MONTH_MS(2024, i + 1, 20)
        )
      ),
      mkTrade('b', MONTH_MS(2024, 7, 10), 200, MONTH_MS(2024, 7, 12)),
    ];
    const rangeFromMs = MONTH_MS(2024, 0, 1);
    const rangeToMs = MONTH_MS(2024, 7, 31);
    const s = computeStagnationStats(trades, rangeFromMs, rangeToMs);
    // after the month-1 peak at day ~12, equity never rises until month 8 exit (~213 days later)
    expect(s.maxStagnationDays).toBeGreaterThanOrEqual(180);
    expect(s.maxStagnationDays).toBeLessThanOrEqual(215);
    expect(s.activeMonths).toBe(8);
    expect(s.profitableMonths).toBe(2);
    expect(s.totalMonths).toBe(8);
    expect(s.profitableMonthsPct).toBe(25);
    const lossMonths = s.monthlyCells.filter(
      (c) => c.state === 'loss_or_flat'
    );
    expect(lossMonths.length).toBe(6);
    expect(lossMonths.every((c) => c.monthKey >= '2024-02' && c.monthKey <= '2024-07')).toBe(
      true
    );
    expect(s.monthlyCells[0].state).toBe('profit');
    expect(s.monthlyCells[7].state).toBe('profit');
  });

  it('scenario 2: tail stagnation counts rangeToMs - peakTimeMs (~180d)', () => {
    const trades = [
      mkTrade('a', MONTH_MS(2024, 3, 10), 150, MONTH_MS(2024, 3, 12)),
      mkTrade('b', MONTH_MS(2024, 5, 5), -1, MONTH_MS(2024, 5, 20)),
    ];
    const rangeFromMs = MONTH_MS(2024, 3, 1);
    const rangeToMs = MONTH_MS(2024, 9, 12); // ~185 days after the April 12 peak
    const s = computeStagnationStats(trades, rangeFromMs, rangeToMs);
    expect(s.maxStagnationDays).toBeGreaterThanOrEqual(170);
    expect(s.maxStagnationDays).toBeLessThanOrEqual(200);
    expect(s.profitableMonths).toBe(1);
  });

  it('scenario 3: empty list or only open trades -> 0 days, null pct', () => {
    expect(computeStagnationStats([], MONTH_MS(2024, 0, 1), MONTH_MS(2024, 2, 1))).toEqual({
      maxStagnationDays: 0,
      activeMonths: 0,
      profitableMonths: 0,
      totalMonths: 3,
      profitableMonthsPct: null,
      monthlyCells: [
        expect.objectContaining({ state: 'no_trade' }),
        expect.objectContaining({ state: 'no_trade' }),
        expect.objectContaining({ state: 'no_trade' }),
      ],
    });
    const openOnly = [
      { ...mkTrade('o', MONTH_MS(2024, 1, 5), 10), isClosed: false } as EvaluatedMoneyTrade,
    ];
    const s = computeStagnationStats(openOnly, MONTH_MS(2024, 0, 1), MONTH_MS(2024, 2, 1));
    expect(s.maxStagnationDays).toBe(0);
    expect(s.activeMonths).toBe(0);
    expect(s.profitableMonthsPct).toBeNull();
  });
});
