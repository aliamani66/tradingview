import { describe, expect, it } from 'vitest';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { runAutomaticPatternLab } from '../dashboard/patternLab/automaticRun';

describe('patternLab one-button automatic flow (PL-33A)', () => {
  it('ignores active manual basket filters, produces one immutable balanced result (or preview_only when caps missing), and handles empty path', () => {
    const cfg = createDefaultPatternLabConfig();
    const runWithManualA = runAutomaticPatternLab({
      runId: 'run1',
      config: cfg,
      activeManualBasketSignature: 'manual_A',
      hasValidRiskCaps: false,
      candidateExecutionKeys: ['k1|atr_buffer|scale_25_tp1_75_tp2'],
      acceptedExecutionKeys: ['k1|atr_buffer|scale_25_tp1_75_tp2'],
    });
    const runWithManualB = runAutomaticPatternLab({
      runId: 'run1',
      config: cfg,
      activeManualBasketSignature: 'manual_B',
      hasValidRiskCaps: false,
      candidateExecutionKeys: ['k1|atr_buffer|scale_25_tp1_75_tp2'],
      acceptedExecutionKeys: ['k1|atr_buffer|scale_25_tp1_75_tp2'],
    });

    expect(runWithManualA.policy).toBe('balanced');
    expect(runWithManualA.previewOnly).toBe(true);
    expect(runWithManualA.signature).toBe(runWithManualB.signature);
    expect(runWithManualA.activeManualBasketMutated).toBe(false);
    expect(runWithManualA.vaultTouched).toBe(false);
    expect(Object.isFrozen(runWithManualA)).toBe(true);

    // Empty result returns clear status
    const empty = runAutomaticPatternLab({
      runId: 'run1',
      config: cfg,
      hasValidRiskCaps: true,
      candidateExecutionKeys: [],
      acceptedExecutionKeys: [],
    });
    expect(empty.status).toBe('no_eligible_basket');
    expect(empty.summaryFa).toContain('هیچ سبد واجد شرایطی پیدا نشد');
  });
});
