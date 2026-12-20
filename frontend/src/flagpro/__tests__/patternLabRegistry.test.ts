import { describe, expect, it } from 'vitest';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import {
  buildTrialRegistry,
  type RegistryHypothesisInput,
} from '../dashboard/patternLab/trialRegistry';

describe('patternLab trial registry (PL-20A)', () => {
  const profile = buildResearchProfile(createDefaultPatternLabConfig());

  function makeHyps(n: number): RegistryHypothesisInput[] {
    return Array.from({ length: n }, (_, i) => ({
      canonicalKey: `canon_${String(i).padStart(2, '0')}`,
      executionKey: `canon_${String(i).padStart(2, '0')}|atr_buffer|scale_25_tp1_75_tp2`,
      slMode: 'atr_buffer',
      exitModel: 'scale_25_tp1_75_tp2',
      ci95Low: 0.25,
      weakHalfMeanNetR: 0.5,
      complexity: 1,
    }));
  }

  it('freezes exactly 20 stable hypotheses from 21 equal-score candidates and isolates signature from wall-clock/workerId', () => {
    const counts = {
      extracted: 100,
      insufficientSupport: 20,
      equivalent: 10,
      outsideQuota: 15,
      scorable: 55,
      pairsTested: 1980,
      insufficientPairs: 100,
      plateauPassed: 25,
      setupWinners: 21,
      finalHypotheses: 20,
    };
    const r1 = buildTrialRegistry({
      runId: 'run1',
      windowId: 'w1',
      familyScope: 'all',
      profile,
      stageCounts: counts,
      candidates: makeHyps(21),
      auditMeta: { recordedAtMs: 1000, workerId: 'w-a' },
    });
    const r2 = buildTrialRegistry({
      runId: 'run1',
      windowId: 'w1',
      familyScope: 'all',
      profile,
      stageCounts: counts,
      candidates: makeHyps(21).reverse(),
      auditMeta: { recordedAtMs: 999999, workerId: 'w-b' },
    });

    expect(r1.frozenExecutionKeys).toHaveLength(20);
    expect(r1.frozenExecutionKeys).toEqual(r2.frozenExecutionKeys);
    expect(r1.signature).toBe(r2.signature);
  });

  it('changes signature when proposedBasketOrder changes, rejects outsider keys, and handles empty list', () => {
    const hyps = makeHyps(3);
    const k0 = hyps[0].executionKey;
    const k1 = hyps[1].executionKey;
    const baseCounts = {
      extracted: 3,
      insufficientSupport: 0,
      equivalent: 0,
      outsideQuota: 0,
      scorable: 3,
      pairsTested: 108,
      insufficientPairs: 0,
      plateauPassed: 3,
      setupWinners: 3,
      finalHypotheses: 3,
    };
    const a = buildTrialRegistry({
      runId: 'run1',
      windowId: 'w1',
      familyScope: 'all',
      profile,
      stageCounts: baseCounts,
      candidates: hyps,
      proposedBasketOrder: [k0, k1],
    });
    const b = buildTrialRegistry({
      runId: 'run1',
      windowId: 'w1',
      familyScope: 'all',
      profile,
      stageCounts: baseCounts,
      candidates: hyps,
      proposedBasketOrder: [k1, k0],
    });
    expect(a.signature).not.toBe(b.signature);

    expect(() =>
      buildTrialRegistry({
        runId: 'run1',
        windowId: 'w1',
        familyScope: 'all',
        profile,
        stageCounts: baseCounts,
        candidates: hyps,
        proposedBasketOrder: ['outsider|atr_buffer|scale_out_be'],
      })
    ).toThrow(/outside|not in/i);

    const empty = buildTrialRegistry({
      runId: 'run1',
      windowId: 'w1',
      familyScope: 'all',
      profile,
      stageCounts: { ...baseCounts, finalHypotheses: 0 },
      candidates: [],
    });
    expect(empty.frozenExecutionKeys).toEqual([]);
    expect(empty.signature).toMatch(/^plr_/);
  });
});
