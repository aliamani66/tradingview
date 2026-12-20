import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_STATUS_LABELS_FA,
  formatReasonPersian,
  sortReasonEntries,
} from '../dashboard/patternLab/reasons';

describe('patternLab Persian reason vocabulary (PL-31A)', () => {
  it('maps all 5 evidence states cleanly and formats edge cases (small loss <$1, PF near limit, no signal vs unmeasurable)', () => {
    expect(Object.keys(EVIDENCE_STATUS_LABELS_FA).sort()).toEqual([
      'fragile',
      'insufficient_data',
      'promising',
      'rejected',
      'verified_in_test',
    ]);

    const smallLoss = formatReasonPersian({
      code: 'non_positive_net',
      actual: -0.4,
      threshold: 0,
      unit: 'USD',
    });
    expect(smallLoss).toContain('زیان کمتر از یک دلار');

    const nearPf = formatReasonPersian({
      code: 'pf_below_min',
      actual: 1.096,
      threshold: 1.1,
      unit: 'PF',
    });
    expect(nearPf).toContain('کمتر از حد');

    const noSig = formatReasonPersian({ code: 'no_opportunities', actual: 0, threshold: 12, unit: 'count' });
    const unmeas = formatReasonPersian({ code: 'unmeasurable', actual: null, threshold: null, unit: 'none' });
    expect(noSig).toContain('بدون سیگنال');
    expect(unmeas).toContain('قابل سنجش نبود');

    // Deterministic tie-break by code ASC
    const sorted = sortReasonEntries([
      { code: 'z_code', priority: 2, metric: 'm', actual: 1, threshold: 2, unit: 'count', textFa: 'ز' },
      { code: 'a_code', priority: 2, metric: 'm', actual: 1, threshold: 2, unit: 'count', textFa: 'آ' },
      { code: 'p_high', priority: 1, metric: 'm', actual: 1, threshold: 2, unit: 'count', textFa: 'پ' },
    ]);
    expect(sorted.map((x) => x.code)).toEqual(['p_high', 'a_code', 'z_code']);
  });
});
