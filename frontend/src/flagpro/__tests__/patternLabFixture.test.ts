import { describe, expect, it } from 'vitest';

const fixtureModules = import.meta.glob('./fixtures/patternLab.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

describe('PL-06: deterministic Pattern Lab reference fixtures', () => {
  it('generates identical output for the same seed and never shares mutable objects across calls', () => {
    const mod = fixtureModules['./fixtures/patternLab.ts'];
    expect(mod?.buildFullSpanPatternLabFixture).toBeTypeOf('function');
    expect(mod?.buildSmallPatternLabFixture).toBeTypeOf('function');

    const a = mod!.buildFullSpanPatternLabFixture({ seed: 7 });
    const b = mod!.buildFullSpanPatternLabFixture({ seed: 7 });
    expect(a).toEqual(b);

    // Mutating returned fixture must not affect next call or witness IDs
    const origId = a.setups[0].id;
    a.setups[0].nodeTypeKey = 'MUTATED';
    a.setups[0].slModes.atr_buffer.standardR = -999;

    const c = mod!.buildFullSpanPatternLabFixture({ seed: 7 });
    expect(c.setups[0].id).toBe(origId);
    expect(c.setups[0].nodeTypeKey).not.toBe('MUTATED');
    expect(c.setups[0].slModes.atr_buffer.standardR).not.toBe(-999);
  });

  it('covers >=18 months, multiple families, 4 SL modes, open/closed trades, and known edge/fragility scenarios', () => {
    const mod = fixtureModules['./fixtures/patternLab.ts'];
    const full = mod!.buildFullSpanPatternLabFixture({ seed: 7 });

    const spanMonths = (full.researchEndMs - full.originMs) / (30.4375 * 24 * 60 * 60 * 1000);
    expect(spanMonths).toBeGreaterThanOrEqual(18);
    expect(full.setups.length).toBeGreaterThanOrEqual(120);
    expect(full.witnessIds.stableEdge.length).toBeGreaterThan(0);
    expect(full.witnessIds.luckyWinner.length).toBeGreaterThan(0);
    expect(full.witnessIds.openTrade.length).toBeGreaterThan(0);
    expect(full.familiesPresent).toEqual(
      expect.arrayContaining(['Origin', 'Swap', 'LS'])
    );
    expect(full.moneyConfig.startingBalance).toBeGreaterThan(0);
    expect(full.riskLimits.maxOpenRisk).not.toBeNull();
    expect(full.riskLimits.maxEquityDrawdown).not.toBeNull();

    // Small fixture provides exact ground-truth scenarios
    const small = mod!.buildSmallPatternLabFixture();
    expect(small.scenarios.nearPfBelow).toEqual({ wins: 1096, lossesAbs: 1000 });
    expect(small.scenarios.nearPfPass).toEqual({ wins: 1100, lossesAbs: 1000 });
    expect(small.scenarios.threeWinConcentration).toEqual([50, 40, 30, 10, -20]);
    expect(small.scenarios.costStressSample).toEqual({
      commissionPerLot: 6,
      appliedLot: 0.2,
      pipValuePerStdLot: 10,
      netMoney: 0.15,
      riskMoney: 5,
    });
    expect(small.setups.some((s: any) => s.slModes.atr_buffer.isClosed === false)).toBe(true);
  });
});
