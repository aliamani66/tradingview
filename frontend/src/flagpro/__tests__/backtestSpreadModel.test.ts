import { describe, expect, it } from 'vitest';
import { mapRunSummary } from '../backtest/backtestApi';
import {
  BACKTEST_WIDE_SPREAD_MULTIPLIER,
  backtestSpreadMultiplierFactory,
  weekOpenTimestamps,
} from '../backtest/spreadModel';

const U = (iso: string) => Date.parse(iso);

describe('E-03 backtest spread model (rollover / week-open widening)', () => {
  it('normal candle keeps the base spread (multiplier 1)', () => {
    const mult = backtestSpreadMultiplierFactory([]);
    expect(mult(U('2026-11-24T12:05:00Z'))).toBe(1); // Tuesday midday
    expect(mult(U('2026-11-24T23:50:00Z'))).toBe(1); // just before the rollover window
    expect(mult(U('2026-11-25T00:15:00Z'))).toBe(1); // just after the rollover window
  });

  it('candle inside the nightly rollover window gets the multiplied spread', () => {
    const mult = backtestSpreadMultiplierFactory([]);
    expect(mult(U('2026-11-24T23:55:00Z'))).toBe(BACKTEST_WIDE_SPREAD_MULTIPLIER);
    expect(mult(U('2026-11-24T23:59:00Z'))).toBe(BACKTEST_WIDE_SPREAD_MULTIPLIER);
    expect(mult(U('2026-11-25T00:00:00Z'))).toBe(BACKTEST_WIDE_SPREAD_MULTIPLIER);
    expect(mult(U('2026-11-25T00:10:00Z'))).toBe(BACKTEST_WIDE_SPREAD_MULTIPLIER);
  });

  it('candle inside the week-open window gets the multiplied spread', () => {
    // 1m bars with a weekend gap: Friday 21:00 -> Sunday 22:00.
    const m1 = [U('2026-11-20T20:59:00Z'), U('2026-11-20T21:00:00Z')].map((timestamp) => ({
      timestamp,
    }));
    for (let i = 0; i < 30; i++) {
      m1.push({ timestamp: U('2026-11-22T22:00:00Z') + i * 60_000 });
    }
    const opens = weekOpenTimestamps(m1 as never);
    expect(opens).toEqual([U('2026-11-22T22:00:00Z')]);

    const mult = backtestSpreadMultiplierFactory(opens);
    expect(mult(U('2026-11-22T22:00:00Z'))).toBe(BACKTEST_WIDE_SPREAD_MULTIPLIER);
    expect(mult(U('2026-11-22T22:05:00Z'))).toBe(BACKTEST_WIDE_SPREAD_MULTIPLIER);
    expect(mult(U('2026-11-22T22:14:00Z'))).toBe(BACKTEST_WIDE_SPREAD_MULTIPLIER);
    expect(mult(U('2026-11-22T22:20:00Z'))).toBe(1);
  });

  it('a run without spread_pips fails loudly instead of silently trading with 0 spread', () => {
    expect(() => mapRunSummary({ id: 'r1' })).toThrow(/spread_pips/);
    // explicit 0 is a deliberate choice and stays allowed
    expect(mapRunSummary({ id: 'r2', spread_pips: 0 }).spreadPips).toBe(0);
  });
});
