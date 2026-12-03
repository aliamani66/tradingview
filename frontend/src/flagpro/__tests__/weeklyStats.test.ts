import { describe, expect, it } from 'vitest';
import {
  computeWeeklyStats,
  EvaluatedMoneyTrade,
  weekStartMsUtc,
} from '../dashboard/analyticsEngine';

const WEEK_MS = 604_800_000;
const WEEK1 = Date.UTC(2026, 0, 5); // Monday

function trade(entryTimeMs: number, netMoney: number, isClosed?: boolean): EvaluatedMoneyTrade {
  return {
    setup: { entryTimeMs },
    netMoney,
    isClosed,
  } as unknown as EvaluatedMoneyTrade;
}

describe('weekStartMsUtc', () => {
  it('returns the same instant for a Monday 00:00 UTC', () => {
    expect(weekStartMsUtc(WEEK1)).toBe(WEEK1);
  });

  it('maps Sunday 23:59 UTC to the Monday of the same week', () => {
    expect(weekStartMsUtc(Date.UTC(2026, 0, 11, 23, 59))).toBe(Date.UTC(2026, 0, 5));
  });

  it('maps the following Monday 00:00 UTC to the next week', () => {
    expect(weekStartMsUtc(Date.UTC(2026, 0, 12, 0, 0))).toBe(Date.UTC(2026, 0, 12));
  });
});

describe('computeWeeklyStats', () => {
  const range4 = [WEEK1, WEEK1 + 3 * WEEK_MS] as const;

  it('does not count a week without trades', () => {
    const trades = [
      trade(WEEK1 + 1000, 5),
      trade(WEEK1 + 3000, 3),
      trade(WEEK1 + WEEK_MS + 1000, -4),
      trade(WEEK1 + 3 * WEEK_MS + 1000, 2),
    ];
    expect(computeWeeklyStats(trades, ...range4)).toEqual({
      activeWeeks: 3,
      profitableWeeks: 2,
      totalWeeks: 4,
      worstWeekMoney: -4,
      profitableWeeksPct: 66.7,
    });
  });

  it('does not count open trades', () => {
    const trades = [
      trade(WEEK1 + 1000, 5),
      trade(WEEK1 + 3000, 3),
      trade(WEEK1 + WEEK_MS + 1000, -4),
      trade(WEEK1 + 3 * WEEK_MS + 1000, 2),
      trade(WEEK1 + 2 * WEEK_MS + 1000, -100, false),
    ];
    expect(computeWeeklyStats(trades, ...range4)).toEqual({
      activeWeeks: 3,
      profitableWeeks: 2,
      totalWeeks: 4,
      worstWeekMoney: -4,
      profitableWeeksPct: 66.7,
    });
  });

  it('allows the worst week to be positive', () => {
    const trades = [trade(WEEK1 + 1000, 8), trade(WEEK1 + WEEK_MS + 1000, 2)];
    const stats = computeWeeklyStats(trades, WEEK1, WEEK1 + WEEK_MS);
    expect(stats.worstWeekMoney).toBe(2);
    expect(stats.profitableWeeksPct).toBe(100);
  });

  it('treats a week sum of exactly 0 as active but not profitable', () => {
    const trades = [trade(WEEK1 + 1000, 4), trade(WEEK1 + 2000, -4)];
    const stats = computeWeeklyStats(trades, WEEK1, WEEK1);
    expect(stats.activeWeeks).toBe(1);
    expect(stats.profitableWeeks).toBe(0);
  });

  it('does not mark a net-zero week as profitable because of float residue', () => {
    const trades = [trade(WEEK1 + 1000, 0.1), trade(WEEK1 + 2000, 0.2), trade(WEEK1 + 3000, -0.3)];
    const stats = computeWeeklyStats(trades, WEEK1, WEEK1);
    expect(stats.activeWeeks).toBe(1);
    expect(stats.profitableWeeks).toBe(0);
    expect(stats.worstWeekMoney).toBe(0);
  });

  it('returns empty stats when there are no trades', () => {
    expect(computeWeeklyStats([], WEEK1, WEEK1 + 2 * WEEK_MS)).toEqual({
      activeWeeks: 0,
      profitableWeeks: 0,
      totalWeeks: 3,
      worstWeekMoney: 0,
      profitableWeeksPct: null,
    });
  });

  it('counts one week when the range sits inside a single week', () => {
    expect(computeWeeklyStats([], WEEK1 + 5000, WEEK1 + 5000).totalWeeks).toBe(1);
  });

  it('returns zero weeks for an invalid range', () => {
    expect(computeWeeklyStats([], WEEK1 + WEEK_MS, WEEK1).totalWeeks).toBe(0);
  });
});
