import { describe, expect, it } from 'vitest';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';

const profileModules = import.meta.glob('../dashboard/patternLab/profile.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

describe('PL-02A: frozen pre-registered ResearchProfile and deterministic signature', () => {
  it('produces identical signatures regardless of object key order and worker count', () => {
    const mod = profileModules['../dashboard/patternLab/profile.ts'];
    expect(mod?.buildResearchProfile).toBeTypeOf('function');
    expect(mod?.canonicalJson).toBeTypeOf('function');

    expect(mod!.canonicalJson({ b: 2, a: { z: 1, y: 2 } })).toBe(
      mod!.canonicalJson({ a: { y: 2, z: 1 }, b: 2 })
    );

    const cfgA = createDefaultPatternLabConfig();
    const cfgB = createDefaultPatternLabConfig();
    // Rebuild money object with reversed key order
    cfgB.money = {
      minStopPips: cfgA.money.minStopPips,
      swapSellPerLotPerNight: cfgA.money.swapSellPerLotPerNight,
      swapBuyPerLotPerNight: cfgA.money.swapBuyPerLotPerNight,
      commissionPerLot: cfgA.money.commissionPerLot,
      pipValuePerStdLot: cfgA.money.pipValuePerStdLot,
      riskPerTradeUsd: cfgA.money.riskPerTradeUsd,
      sizingMode: cfgA.money.sizingMode,
      lotSize: cfgA.money.lotSize,
      startingBalance: cfgA.money.startingBalance,
    };

    const pA = mod!.buildResearchProfile(cfgA, { workerCount: 1 });
    const pB = mod!.buildResearchProfile(cfgB, { workerCount: 16 });
    expect(pA.signature).toBe(pB.signature);
    expect(pA.allowedModelPairs).toHaveLength(36);
    expect(pA.anchorMonths).toBe(12);
    expect(pA.confirmMonths).toBe(3);
    expect(pA.stepMonths).toBe(3);
    expect(pA.contextLimit).toBe(2);
    expect(pA.quotaPerGroup).toBe(16);
    expect(pA.maxExact).toBe(4);
    expect(pA.singles).toBe(4);
    expect(pA.pairs).toBe(3);
    expect(pA.shortlistLimit).toBe(20);
    expect(pA.minPfRatio).toEqual([11, 10]);
  });

  it('changes signature when PF ratio, plateau rules, context limit, cost, family order, or model set changes', () => {
    const mod = profileModules['../dashboard/patternLab/profile.ts'];
    const baseCfg = createDefaultPatternLabConfig();
    const base = mod!.buildResearchProfile(baseCfg);

    const pfCfg = createDefaultPatternLabConfig();
    pfCfg.thresholds.minPfRatio = [12, 10];
    expect(mod!.buildResearchProfile(pfCfg).signature).not.toBe(base.signature);

    const ctxCfg = createDefaultPatternLabConfig();
    ctxCfg.search.contextLimit = 1;
    expect(mod!.buildResearchProfile(ctxCfg).signature).not.toBe(base.signature);

    const costCfg = createDefaultPatternLabConfig();
    costCfg.money.commissionPerLot = 8;
    expect(mod!.buildResearchProfile(costCfg).signature).not.toBe(base.signature);

    const modelCfg = createDefaultPatternLabConfig();
    modelCfg.exitModels = modelCfg.exitModels.slice(0, 8);
    expect(mod!.buildResearchProfile(modelCfg).signature).not.toBe(base.signature);

    expect(
      mod!.buildResearchProfile(baseCfg, { plateauRuleVersion: 'plateau-v2' }).signature
    ).not.toBe(base.signature);

    expect(
      mod!.buildResearchProfile(baseCfg, { familyOrder: ['Flag', 'Swap', 'Origin', 'Mouth', 'DP', 'RS', 'LS'] })
        .signature
    ).not.toBe(base.signature);
  });

  it('deep-freezes the profile so later config mutations cannot affect an in-flight run', () => {
    const mod = profileModules['../dashboard/patternLab/profile.ts'];
    const cfg = createDefaultPatternLabConfig();
    cfg.risk.maxOpenRisk = { unit: 'pct', value: 2 };
    cfg.risk.maxEquityDrawdown = { unit: 'usd', value: 150 };

    const profile = mod!.buildResearchProfile(cfg);
    cfg.money.startingBalance = 99999;
    cfg.risk.maxOpenRisk.value = 99;
    cfg.allowedTimeframes.push('4h');

    expect(profile.money.startingBalance).toBe(200);
    expect(profile.risk.maxOpenRisk?.value).toBe(2);
    expect(profile.allowedTimeframes).not.toContain('4h');
    expect(Object.isFrozen(profile)).toBe(true);
    expect(Object.isFrozen(profile.money)).toBe(true);
    expect(Object.isFrozen(profile.allowedModelPairs)).toBe(true);
  });
});
