import { describe, expect, it } from 'vitest';
import {
  findMatchingZoneLockRule,
  normalizeZoneLock,
} from '../engine/zoneLock';
import type { ZoneFilterRule } from '../types';
import { buildSmallPatternLabFixture } from './fixtures/patternLab';

describe('patternLab ZoneLock structural patternRule execution (PL-40)', () => {
  const fixture = buildSmallPatternLabFixture();

  it('rejects unknown/corrupted patternRule in normalizeZoneLock instead of degrading to match-all, and runs both <6 and >=6 rule paths', () => {
    const validRule: ZoneFilterRule = {
      id: 'pr1',
      allowedTfs: ['15m', '5m', '1h', '4h', '1D', '1W', '1m'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
      slMode: 'atr_buffer',
      exitModel: 'scale_25_tp1_75_tp2',
      patternRule: {
        version: 1,
        nodeRoles: ['DP'],
      },
    };

    const good = normalizeZoneLock({
      allowedTfs: validRule.allowedTfs,
      allowedHours: validRule.allowedHours,
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
      exitModel: 'scale_25_tp1_75_tp2',
      appliedAtMs: 1000,
      rules: [validRule],
    });
    expect(good).not.toBeNull();
    expect(good!.rules![0].patternRule).toEqual({ version: 1, nodeRoles: ['DP'] });

    // Corrupted single-rule basket with invalid patternRule version MUST return null (never match-all!)
    const badSingle = normalizeZoneLock({
      allowedTfs: validRule.allowedTfs,
      allowedHours: validRule.allowedHours,
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
      exitModel: 'scale_25_tp1_75_tp2',
      appliedAtMs: 1000,
      rules: [{ ...validRule, patternRule: { version: 99 } }],
    });
    expect(badSingle).toBeNull();

    // Mixed basket containing one corrupt rule MUST also return null (never drop silently!)
    const badMixed = normalizeZoneLock({
      allowedTfs: validRule.allowedTfs,
      allowedHours: validRule.allowedHours,
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
      exitModel: 'scale_25_tp1_75_tp2',
      appliedAtMs: 1000,
      rules: [
        { ...validRule, id: 'ok' },
        { ...validRule, id: 'corrupt', patternRule: { version: 2 } },
      ],
    });
    expect(badMixed).toBeNull();

    // Direct (<6) and compiled (>=6) paths agree on matching a sample setup
    const setup = fixture.setups[0];
    const directRes = findMatchingZoneLockRule(setup, good!);
    const sixRules = Array.from({ length: 6 }, (_, i) => ({
      ...validRule,
      id: `r_${i}`,
    }));
    const compiledRes = findMatchingZoneLockRule(setup, {
      ...good!,
      rules: sixRules,
    });
    expect(Boolean(directRes)).toBe(Boolean(compiledRes));
  });
});
