import { describe, expect, it } from 'vitest';
import { buildManualScenarioExport } from '../dashboard/patternLab/exportBasket';

describe('patternLab explicit manual basket export (PL-43)', () => {
  const validRule = {
    id: 'r1',
    allowedTfs: ['15m'],
    allowedHours: [8, 9, 10],
    side: 'BUY' as const,
    selectedZoneKeys: [],
    grouping: 'exact' as const,
    slMode: 'atr_buffer' as const,
    exitModel: 'scale_25_tp1_75_tp2' as const,
    patternRule: { version: 1 as const, nodeRoles: ['DP'] },
  };

  it('creates a new separate manual scenario preserving order/models, blocks previewOnly, corrupt rule, and global_override mismatch', () => {
    const ok = buildManualScenarioExport({
      sourceVersionId: 'v1',
      label: 'سبد ثابت v1',
      previewOnly: false,
      hasGlobalOverride: false,
      rules: [validRule],
      activeScenarioId: 'active_1',
    });
    expect(ok.status).toBe('ready');
    expect(ok.scenarioId).not.toBe('active_1');
    expect(ok.rules[0].patternRule).toEqual({ version: 1, nodeRoles: ['DP'] });
    expect(ok.activeScenarioMutated).toBe(false);

    expect(
      buildManualScenarioExport({
        sourceVersionId: 'v1',
        label: 'prev',
        previewOnly: true,
        hasGlobalOverride: false,
        rules: [validRule],
        activeScenarioId: 'active_1',
      }).status
    ).toBe('blocked');

    expect(
      buildManualScenarioExport({
        sourceVersionId: 'v1',
        label: 'ovr',
        previewOnly: false,
        hasGlobalOverride: true,
        rules: [validRule],
        activeScenarioId: 'active_1',
      }).status
    ).toBe('blocked');

    expect(
      buildManualScenarioExport({
        sourceVersionId: 'v1',
        label: 'bad',
        previewOnly: false,
        hasGlobalOverride: false,
        rules: [{ ...validRule, patternRule: { version: 99 as any } }],
        activeScenarioId: 'active_1',
      }).status
    ).toBe('blocked');
  });
});
