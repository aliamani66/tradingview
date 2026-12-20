import { describe, expect, it } from 'vitest';
import {
  applyHolmStepDown,
  confirmShortlist,
  type ConfirmationCandidate,
} from '../dashboard/patternLab/confirmation';

const MON_W1 = Date.UTC(2025, 6, 7, 0, 0, 0);
const WEEK = 7 * 86_400_000;

function makeEvalTrades(count: number, rFn: (i: number) => number, prefix: string) {
  return Array.from({ length: count }, (_, i) => {
    const r = rFn(i);
    return {
      opportunityKey: `${prefix}_${i}`,
      entryTimeMs: MON_W1 + i * WEEK,
      isClosed: true,
      netMoney: r * 10,
      riskMoney: 10,
      netR: r,
    };
  });
}

describe('patternLab confirmation & Holm step-down (PL-21)', () => {
  it('computes exact Holm adjusted p-values: 0.001, 0.03, 0.04 -> 0.003, 0.06, 0.06', () => {
    const rows = applyHolmStepDown(
      [
        { executionKey: 'h3', pRaw: 0.04 },
        { executionKey: 'h1', pRaw: 0.001 },
        { executionKey: 'h2', pRaw: 0.03 },
      ],
      0.05
    );
    const byKey = new Map(rows.map((r) => [r.executionKey, r]));
    expect(byKey.get('h1')!.pAdjusted).toBeCloseTo(0.003, 12);
    expect(byKey.get('h1')!.holmPassed).toBe(true);
    expect(byKey.get('h2')!.pAdjusted).toBeCloseTo(0.06, 12);
    expect(byKey.get('h2')!.holmPassed).toBe(false);
    expect(byKey.get('h3')!.pAdjusted).toBeCloseTo(0.06, 12);
    expect(byKey.get('h3')!.holmPassed).toBe(false);
  });

  it('keeps 11-trade insufficient candidates in denominator m with p=1, evaluates overlapping hypotheses independently, and never alters stats when basket order changes', () => {
    const candidates: ConfirmationCandidate[] = [
      {
        executionKey: 'good|a|b',
        trades: makeEvalTrades(12, (i) => 1.0 + (i % 3) * 0.25, 'g'),
      },
      {
        // Completely overlapping trade history — must still receive independent stats
        executionKey: 'overlap|a|b',
        trades: makeEvalTrades(12, (i) => 1.0 + (i % 3) * 0.25, 'g'),
      },
      {
        // Only 11 trades -> p=1, insufficient, STILL kept in m=3!
        executionKey: 'short|a|b',
        trades: makeEvalTrades(11, () => 2.0, 's'),
      },
    ];

    const r1 = confirmShortlist({ candidates, seed: 7, alpha: 0.05 });
    const r2 = confirmShortlist({ candidates: [...candidates].reverse(), seed: 7, alpha: 0.05 });

    expect(r1.m).toBe(3);
    const shortRow = r1.rows.find((r) => r.executionKey === 'short|a|b')!;
    expect(shortRow.pRaw).toBe(1);
    expect(shortRow.pAdjusted).toBe(1);
    expect(shortRow.passed).toBe(false);
    expect(shortRow.reasonCode).toBe('insufficient_trades');

    const g1 = r1.rows.find((r) => r.executionKey === 'good|a|b')!;
    const g2 = r2.rows.find((r) => r.executionKey === 'good|a|b')!;
    expect(g1.pRaw).toBe(g2.pRaw);
    expect(g1.pAdjusted).toBe(g2.pAdjusted);

    const ov = r1.rows.find((r) => r.executionKey === 'overlap|a|b')!;
    expect(ov.pRaw).toBe(g1.pRaw);
  });
});
