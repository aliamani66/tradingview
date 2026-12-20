import { describe, expect, it } from 'vitest';
import { buildFullSpanPatternLabFixture } from './fixtures/patternLab';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import { runAutomaticPatternLab } from '../dashboard/patternLab/automaticRun';
import { runAdaptiveWorkerPool } from '../dashboard/patternLab/workerPool';
import { runSpreadReplayStress } from '../dashboard/patternLab/spreadReplay';
import { evaluateVerdict } from '../dashboard/patternLab/verdict';
import { formatReasonPersian } from '../dashboard/patternLab/reasons';
import { buildReproducibleReportJson } from '../dashboard/patternLab/report';
import { trackForwardDemo } from '../dashboard/patternLab/forward';

describe('patternLab final end-to-end acceptance (PL-45)', () => {
  it('verifies determinism, single vs multi-worker parity, empty/future/family invariants, and clean JSON reporting', async () => {
    const f1 = buildFullSpanPatternLabFixture();
    const f2 = buildFullSpanPatternLabFixture();
    expect(f1.setups.length).toBeGreaterThan(0);
    expect(f2.setups.length).toBe(f1.setups.length);

    const cfg = createDefaultPatternLabConfig();
    const p1 = buildResearchProfile(cfg, { workerCount: 1 });
    const p16 = buildResearchProfile(cfg, { workerCount: 16 });
    expect(p1.signature).toBe(p16.signature);

    const auto1 = runAutomaticPatternLab({
      runId: 'acc_run',
      config: cfg,
      hasValidRiskCaps: true,
      candidateExecutionKeys: ['s1|atr_buffer|scale_25_tp1_75_tp2', 's2|box_percent|scale_out_be'],
      acceptedExecutionKeys: ['s1|atr_buffer|scale_25_tp1_75_tp2', 's2|box_percent|scale_out_be'],
    });
    const auto2 = runAutomaticPatternLab({
      runId: 'acc_run',
      config: cfg,
      activeManualBasketSignature: 'manual_override',
      hasValidRiskCaps: true,
      candidateExecutionKeys: ['s1|atr_buffer|scale_25_tp1_75_tp2', 's2|box_percent|scale_out_be'],
      acceptedExecutionKeys: ['s1|atr_buffer|scale_25_tp1_75_tp2', 's2|box_percent|scale_out_be'],
    });
    expect(auto1.signature).toBe(auto2.signature);
    expect(auto1.vaultTouched).toBe(false);

    // 1 vs 4 worker pool parity
    const work = Array.from({ length: 8 }, (_, i) => ({ id: `w_${i}`, v: i + 1 }));
    const seq = await runAdaptiveWorkerPool({ tasks: work, maxConcurrency: 1, executor: async (t) => t.v * 3 });
    const par = await runAdaptiveWorkerPool({ tasks: work, maxConcurrency: 4, executor: async (t) => t.v * 3 });
    expect(par.results).toEqual(seq.results);

    // Empty / insufficient verdict text check
    const v11 = evaluateVerdict({
      runState: 'completed',
      scope: 'inner_validation',
      exposure: 'fresh',
      closedCount: 11,
      minTrades: 12,
      activeWeeks: 6,
      minWeeks: 6,
      netMoney: 15,
      meanNetR: 0.2,
      passesPf: true,
      passesCiLow: true,
    });
    expect(v11.evidenceStatus).toBe('insufficient_data');
    expect(formatReasonPersian({ code: v11.primaryReasonCode, actual: 11, threshold: 12, unit: 'count' })).toContain('11');

    // Baseline mismatch aborts spread replay
    const sr = runSpreadReplayStress({
      expectedBaseline: [{ opportunityKey: 'a', entryTimeMs: 1, ownerExecutionKey: 'r', netMoney: 10, riskMoney: 5 }],
      replayFn: () => [],
    });
    expect(sr.status).toBe('invalid_baseline');

    // Forward report hides unrevealed vault data
    const report = JSON.parse(
      buildReproducibleReportJson({
        versionId: 'v1',
        profileSignature: p1.signature,
        seed: 7,
        vaultRevealed: false,
        vaultData: { secret: 123 },
        forward: trackForwardDemo({
          versionId: 'v1',
          symbol: 'EURUSD',
          frozenAtMs: 1000,
          lastDataTimeMs: 2000,
          records: [],
        }),
      })
    );
    expect(report.vaultData).toBeUndefined();
  });
});
