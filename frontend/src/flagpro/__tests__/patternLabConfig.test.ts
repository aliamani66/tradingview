import { describe, expect, it } from 'vitest';
import type { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { STOP_LOSS_MODES_ORDER } from '../types';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';

const configModules = import.meta.glob('../dashboard/patternLab/config.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, String(value));
    },
    dump: () => Object.fromEntries(data.entries()),
  };
}

describe('PL-02: independent Pattern Lab config and contracts', () => {
  it('copies only allowed money/cost fields without zoneFilter, usePerRuleModels, exitModel, or slModeOverride, and keeps input isolated', () => {
    const mod = configModules['../dashboard/patternLab/config.ts'];
    expect(mod?.copyMoneyConfigForPatternLab).toBeTypeOf('function');

    const src: DashboardMoneyConfig = {
      startingBalance: 5000,
      lotSize: 0.1,
      sizingMode: 'fixed_risk_usd',
      riskPerTradeUsd: 25,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      swapBuyPerLotPerNight: 0,
      swapSellPerLotPerNight: 1.5,
      exitModel: 'scale_50_tp1_50_tp6',
      slModeOverride: 'pure_atr',
      minStopPips: 0,
      zoneFilter: { allowedTfs: ['M5'], allowedHours: [8], side: 'BUY', selectedZoneKeys: ['M5 ▲ Flag'], grouping: 'exact' },
      usePerRuleModels: true,
    };

    const copied = mod!.copyMoneyConfigForPatternLab(src);
    expect(copied.startingBalance).toBe(5000);
    expect(copied.commissionPerLot).toBe(0);
    expect(copied.minStopPips).toBe(0);
    expect('zoneFilter' in copied).toBe(false);
    expect('usePerRuleModels' in copied).toBe(false);
    expect('exitModel' in copied).toBe(false);
    expect('slModeOverride' in copied).toBe(false);

    // Mutating copy must not mutate source
    copied.startingBalance = 9999;
    copied.commissionPerLot = 7;
    expect(src.startingBalance).toBe(5000);
    expect(src.commissionPerLot).toBe(0);
  });

  it('defines defaults aligned with spec §5 and keeps risk caps missing (preview_only) instead of guessing from riskPerTradeUsd', () => {
    const mod = configModules['../dashboard/patternLab/config.ts'];
    expect(mod?.PATTERN_LAB_STORAGE_KEY).toBe('flagpro_pattern_lab_v1');
    expect(mod?.createDefaultPatternLabConfig).toBeTypeOf('function');
    expect(mod?.resolvePatternLabRiskMode).toBeTypeOf('function');

    const cfg = mod!.createDefaultPatternLabConfig({
      startingBalance: 1000,
      lotSize: 0.05,
      sizingMode: 'fixed_risk_usd',
      riskPerTradeUsd: 10,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      exitModel: 'scale_50_tp1_50_tp2',
    });

    expect(cfg.calendar.anchorMonths).toBe(12);
    expect(cfg.calendar.confirmMonths).toBe(3);
    expect(cfg.calendar.stepMonths).toBe(3);
    expect(cfg.calendar.purgeHours).toBe(24);
    expect(cfg.bootstrapSeed).toBe(7);
    expect(cfg.stopLossModes).toEqual(STOP_LOSS_MODES_ORDER);
    expect(cfg.exitModels).toEqual(EXIT_STRATEGY_MODELS.map((e) => e.model));
    expect(cfg.search.contextLimit).toBe(2);
    expect(cfg.search.quotaPerGroup).toBe(16);
    expect(cfg.search.maxExact).toBe(4);
    expect(cfg.search.singles).toBe(4);
    expect(cfg.search.pairs).toBe(3);
    expect(cfg.search.shortlistLimit).toBe(20);
    expect(cfg.thresholds.minPfRatio).toEqual([11, 10]);

    // Missing caps stay null and yield preview_only
    expect(cfg.risk.maxOpenRisk).toBeNull();
    expect(cfg.risk.maxEquityDrawdown).toBeNull();
    expect(mod!.resolvePatternLabRiskMode(cfg)).toBe('preview_only');

    // Both valid caps enable enforced mode
    cfg.risk.maxOpenRisk = { unit: 'pct', value: 3 };
    cfg.risk.maxEquityDrawdown = { unit: 'usd', value: 200 };
    expect(mod!.resolvePatternLabRiskMode(cfg)).toBe('enforced');
  });

  it('recovers safely from corrupt JSON, NaN, out-of-range caps, zero caps, unknown version, and missing storage without touching legacy keys', () => {
    const mod = configModules['../dashboard/patternLab/config.ts'];
    expect(mod?.loadPatternLabConfig).toBeTypeOf('function');
    expect(mod?.savePatternLabConfig).toBeTypeOf('function');

    // 1. Corrupt JSON
    const sCorrupt = makeMemoryStorage({
      flagpro_pattern_lab_v1: '{bad-json',
      flagpro_validation_v1: 'KEEP_ME',
      flagpro_analyzer_rules_v1: 'KEEP_ME_TOO',
    });
    const rCorrupt = mod!.loadPatternLabConfig(sCorrupt);
    expect(rCorrupt.warnings.length).toBeGreaterThan(0);
    expect(rCorrupt.config.configVersion).toBe(1);
    expect(sCorrupt.dump().flagpro_validation_v1).toBe('KEEP_ME');
    expect(sCorrupt.dump().flagpro_analyzer_rules_v1).toBe('KEEP_ME_TOO');

    // 2. Unknown configVersion
    const sVer = makeMemoryStorage({
      flagpro_pattern_lab_v1: JSON.stringify({ configVersion: 999, bootstrapSeed: 42 }),
    });
    const rVer = mod!.loadPatternLabConfig(sVer);
    expect(rVer.warnings.some((w: string) => w.includes('version') || w.includes('نسخه'))).toBe(true);
    expect(rVer.config.configVersion).toBe(1);
    expect(rVer.config.bootstrapSeed).toBe(7);

    // 3. Invalid numbers, zero cap, out-of-range pct cap
    const sInvalid = makeMemoryStorage({
      flagpro_pattern_lab_v1: JSON.stringify({
        configVersion: 1,
        money: { startingBalance: -10, lotSize: 0, pipValuePerStdLot: 'oops', commissionPerLot: 0, minStopPips: 0 },
        risk: {
          maxOpenRisk: { unit: 'usd', value: 0 },
          maxEquityDrawdown: { unit: 'pct', value: 150 },
        },
        calendar: { anchorMonths: 0, confirmMonths: -2, stepMonths: 1.5, purgeHours: -5 },
      }),
    });
    const rInvalid = mod!.loadPatternLabConfig(sInvalid);
    expect(rInvalid.warnings.length).toBeGreaterThan(0);
    expect(rInvalid.config.money.startingBalance).toBeGreaterThan(0);
    expect(rInvalid.config.money.lotSize).toBeGreaterThan(0);
    expect(rInvalid.config.money.commissionPerLot).toBe(0);
    expect(rInvalid.config.money.minStopPips).toBe(0);
    expect(rInvalid.config.risk.maxOpenRisk).toBeNull();
    expect(rInvalid.config.risk.maxEquityDrawdown).toBeNull();
    expect(rInvalid.config.calendar.anchorMonths).toBe(12);
    expect(rInvalid.config.calendar.confirmMonths).toBe(3);
    expect(rInvalid.config.calendar.stepMonths).toBe(3);
    expect(rInvalid.config.calendar.purgeHours).toBe(24);
    expect(mod!.resolvePatternLabRiskMode(rInvalid.config)).toBe('preview_only');

    // 4. Missing storage
    const rNoStorage = mod!.loadPatternLabConfig(null);
    expect(rNoStorage.config.configVersion).toBe(1);
    expect(mod!.savePatternLabConfig(rNoStorage.config, null)).toBe(false);

    // 5. Mutating returned config doesn't alter saved storage
    const sGood = makeMemoryStorage();
    const cfgToSave = mod!.createDefaultPatternLabConfig();
    expect(mod!.savePatternLabConfig(cfgToSave, sGood)).toBe(true);
    const beforeDump = sGood.dump().flagpro_pattern_lab_v1;
    cfgToSave.bootstrapSeed = 999;
    expect(sGood.dump().flagpro_pattern_lab_v1).toBe(beforeDump);
    expect(sGood.dump().flagpro_validation_v1).toBeUndefined();
  });
});
