import { describe, expect, it } from 'vitest';

const supModules = import.meta.glob('../dashboard/patternLab/support.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

describe('PL-17: opportunity, week, half, and single-family support counts', () => {
  it('separates 24 trades in 1 week, 24 shared trades in 1 family, and 24 trades across 2 valid families, puts mid boundary in H2, and exempts local rules', () => {
    const mod = supModules['../dashboard/patternLab/support.ts'];
    expect(mod?.evaluateSupport).toBeTypeOf('function');

    const start = Date.UTC(2025, 0, 6, 0, 0, 0); // Monday
    const end = start + 16 * WEEK;
    const mid = start + Math.floor((end - start) / 2);

    // 1. 24 trades packed into 1 week -> fails minTrainWeeks (8)
    const oneWeek = Array.from({ length: 24 }, (_, i) => ({
      opportunityKey: `op_${i}`,
      eventKey: `ev_${i}`,
      entryTimeMs: start + i * HOUR,
      isClosed: true,
      families: ['Origin', 'Swap'],
    }));
    expect(
      mod!.evaluateSupport({
        items: oneWeek,
        scope: 'shared',
        stage: 'discovery',
        windowStartMs: start,
        effectiveEndMs: end,
      }).passed
    ).toBe(false);

    // 2. 24 trades across 12 weeks, BOTH halves, but ONLY 1 family ['Origin']
    const oneFam = Array.from({ length: 24 }, (_, i) => ({
      opportunityKey: `op_${i}`,
      eventKey: `ev_${i}`,
      entryTimeMs: i < 12 ? start + (i % 6) * WEEK + HOUR : mid + (i % 6) * WEEK,
      isClosed: true,
      families: ['Origin'],
    }));
    const sharedOneFam = mod!.evaluateSupport({
      items: oneFam,
      scope: 'shared',
      stage: 'discovery',
      windowStartMs: start,
      effectiveEndMs: end,
    });
    expect(sharedOneFam.passed).toBe(false);
    expect(sharedOneFam.reasonCode).toBe('insufficient_families');
    // Boundary item at exact `mid` belongs to H2!
    expect(sharedOneFam.h1Closed).toBe(12);
    expect(sharedOneFam.h2Closed).toBe(12);

    // Local rule exempt from 2-family rule!
    const localOneFam = mod!.evaluateSupport({
      items: oneFam,
      scope: 'local',
      stage: 'discovery',
      windowStartMs: start,
      effectiveEndMs: end,
    });
    expect(localOneFam.passed).toBe(true);

    // 3. 24 trades across 12 weeks, 2 families (12 events each), multi-role event counted ONCE by priority order!
    const twoFam = oneFam.map((x, i) => ({
      ...x,
      families: i % 2 === 0 ? ['Origin', 'Swap'] : ['Swap'],
    }));
    const sharedTwoFam = mod!.evaluateSupport({
      items: twoFam,
      scope: 'shared',
      stage: 'discovery',
      windowStartMs: start,
      effectiveEndMs: end,
    });
    expect(sharedTwoFam.passed).toBe(true);
    expect(sharedTwoFam.supportingFamilies).toBe(2);
  });
});
