import { describe, expect, it } from 'vitest';
import {
  bootstrapCenteredOneSidedP,
  bootstrapPairedWeeklyDiff,
  bootstrapWeeklyMeanR,
  linearPercentile,
} from '../dashboard/patternLab/confidence';

// Monday 2025-01-06 00:00 UTC
const MON_W1 = Date.UTC(2025, 0, 6, 0, 0, 0);
const DAY = 86_400_000;
const WEEK = 7 * DAY;

describe('patternLab confidence bootstrap (PL-19)', () => {
  it('is deterministic with fixed seed, order-independent, respects Monday UTC boundaries, and weights by trade count', () => {
    // 10 distinct weeks with unequal trade counts and varying weekly means
    const trades = [
      { opportunityKey: 'a1', entryTimeMs: MON_W1 - 60_000, netR: -0.5, netMoney: -5, isClosed: true }, // Sunday 23:59 -> prev week!
      { opportunityKey: 'a2', entryTimeMs: MON_W1 + 60_000, netR: 1.5, netMoney: 15, isClosed: true }, // Monday 00:01 -> W1
      { opportunityKey: 'a3', entryTimeMs: MON_W1 + 120_000, netR: 1.5, netMoney: 15, isClosed: true }, // Monday 00:02 -> W1
      { opportunityKey: 'a4', entryTimeMs: MON_W1 + 180_000, netR: 1.5, netMoney: 15, isClosed: true }, // W1 has 3 trades
      { opportunityKey: 'b1', entryTimeMs: MON_W1 + 1 * WEEK, netR: 0.2, netMoney: 2, isClosed: true },
      { opportunityKey: 'b2', entryTimeMs: MON_W1 + 2 * WEEK, netR: 0.6, netMoney: 6, isClosed: true },
      { opportunityKey: 'b3', entryTimeMs: MON_W1 + 3 * WEEK, netR: 0.4, netMoney: 4, isClosed: true },
      { opportunityKey: 'b4', entryTimeMs: MON_W1 + 4 * WEEK, netR: 0.9, netMoney: 9, isClosed: true },
      { opportunityKey: 'b5', entryTimeMs: MON_W1 + 5 * WEEK, netR: 0.1, netMoney: 1, isClosed: true },
      { opportunityKey: 'b6', entryTimeMs: MON_W1 + 6 * WEEK, netR: 0.8, netMoney: 8, isClosed: true },
      { opportunityKey: 'b7', entryTimeMs: MON_W1 + 7 * WEEK, netR: 0.7, netMoney: 7, isClosed: true },
    ];

    const r1 = bootstrapWeeklyMeanR(trades, { seed: 7, iterations: 2000, minWeeks: 8 });
    const r2 = bootstrapWeeklyMeanR([...trades].reverse(), { seed: 7, iterations: 2000, minWeeks: 8 });
    const r3 = bootstrapWeeklyMeanR(trades, { seed: 7, iterations: 2000, minWeeks: 8 });

    expect(r1.status).toBe('ok');
    expect(r1.activeWeeks).toBe(9); // Sunday prev week + W1 + 7 more
    expect(r1.ci95Low).toBe(r2.ci95Low);
    expect(r1.ci95High).toBe(r2.ci95High);
    expect(r1.ci95Low).toBe(r3.ci95Low);
    expect(r1.pointEstimate).toBeCloseTo(
      trades.reduce((s, t) => s + t.netR, 0) / trades.length,
      12
    );
    expect(r1.ci95Low!).toBeGreaterThan(0);

    // Linear percentile uses p * (N - 1)
    expect(linearPercentile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(linearPercentile([10, 20, 30, 40], 0.25)).toBe(17.5);
  });

  it('rejects single-week, zero-variance weekly means, and CI low <= 0; supports paired diff and centered p-value', () => {
    const oneWeek = [
      { opportunityKey: 'x1', entryTimeMs: MON_W1, netR: 1, netMoney: 10, isClosed: true },
      { opportunityKey: 'x2', entryTimeMs: MON_W1 + DAY, netR: 2, netMoney: 20, isClosed: true },
    ];
    expect(bootstrapWeeklyMeanR(oneWeek, { seed: 7, iterations: 2000, minWeeks: 8 }).status).toBe('insufficient');

    const zeroVar = Array.from({ length: 8 }, (_, i) => ({
      opportunityKey: `z${i}`,
      entryTimeMs: MON_W1 + i * WEEK,
      netR: 0.5,
      netMoney: 5,
      isClosed: true,
    }));
    expect(bootstrapWeeklyMeanR(zeroVar, { seed: 7, iterations: 2000, minWeeks: 8 }).status).toBe('insufficient');
    expect(bootstrapCenteredOneSidedP(zeroVar, { seed: 7, iterations: 9999, minWeeks: 6 }).pValue).toBe(1);

    const mixed = [
      ...Array.from({ length: 4 }, (_, i) => ({
        opportunityKey: `m${i}`,
        entryTimeMs: MON_W1 + i * WEEK,
        netR: -1.0,
        netMoney: -10,
        isClosed: true,
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        opportunityKey: `p${i}`,
        entryTimeMs: MON_W1 + (i + 4) * WEEK,
        netR: 1.05,
        netMoney: 10.5,
        isClosed: true,
      })),
    ];
    const mixedCi = bootstrapWeeklyMeanR(mixed, { seed: 7, iterations: 2000, minWeeks: 8 });
    expect(mixedCi.status).toBe('ok');
    expect(mixedCi.passesCiLow).toBe(false);

    // Paired weekly diff shares week draws
    const paired = bootstrapPairedWeeklyDiff(
      mixed.map((t) => ({ ...t, netR: t.netR + 0.5 })),
      mixed,
      { seed: 7, iterations: 500, minWeeks: 8 }
    );
    expect(paired.status).toBe('ok');
    expect(paired.pointEstimate).toBeCloseTo(0.5, 10);
    expect(paired.ci95Low!).toBeCloseTo(0.5, 10);

    // Centered p-value on strong positive sample
    const strong = Array.from({ length: 12 }, (_, i) => ({
      opportunityKey: `s${i}`,
      entryTimeMs: MON_W1 + i * WEEK,
      netR: 1.0 + (i % 3) * 0.2,
      netMoney: 10,
      isClosed: true,
    }));
    const pRes = bootstrapCenteredOneSidedP(strong, { seed: 7, iterations: 9999, minWeeks: 6 });
    expect(pRes.status).toBe('ok');
    expect(pRes.pValue).toBeLessThan(0.01);
  });
});
