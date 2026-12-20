import {
  DashboardMoneyConfig,
  DEFAULT_LOT_SIZE,
  DEFAULT_RISK_PER_TRADE_USD,
  DEFAULT_STARTING_BALANCE,
} from '../analyticsEngine';
import { EXIT_STRATEGY_MODELS } from '../../engine/exitModelEvaluator';
import {
  STOP_LOSS_MODES_ORDER,
  type FlagProTimeframe,
  type StopLossMode,
} from '../../types';
import type {
  PatternLabCalendarConfig,
  PatternLabConfig,
  PatternLabDirection,
  PatternLabMoneyConfig,
  PatternLabRiskCap,
  PatternLabRiskMode,
  PatternLabSearchConfig,
  PatternLabThresholdsConfig,
  StorageLike,
} from './contracts';

export const PATTERN_LAB_STORAGE_KEY = 'flagpro_pattern_lab_v1';
export const PATTERN_LAB_CONFIG_VERSION = 1;
export const PATTERN_LAB_PROTOCOL_VERSION = 1;
export const PATTERN_LAB_ALGORITHM_VERSION = 'pl-v1';

export const DEFAULT_ALLOWED_TIMEFRAMES: readonly FlagProTimeframe[] = [
  '1m',
  '5m',
  '15m',
  '1h',
];
export const DEFAULT_ALLOWED_DIRECTIONS: readonly PatternLabDirection[] = ['BUY', 'SELL'];
export const DEFAULT_ALLOWED_SESSION_IDS: readonly string[] = ['london_ny', 'london_overlap'];

const DEFAULT_CALENDAR: PatternLabCalendarConfig = {
  anchorMonths: 12,
  confirmMonths: 3,
  stepMonths: 3,
  purgeHours: 24,
};

const DEFAULT_SEARCH: PatternLabSearchConfig = {
  contextLimit: 2,
  quotaPerGroup: 16,
  maxExact: 4,
  singles: 4,
  pairs: 3,
  shortlistLimit: 20,
};

const DEFAULT_THRESHOLDS: PatternLabThresholdsConfig = {
  minPfRatio: [11, 10],
  minTrainTrades: 24,
  minTrainHalfTrades: 8,
  minTrainWeeks: 8,
  minSharedFamilies: 2,
  minFamilyEvents: 5,
  minEvalTrades: 12,
  minEvalWeeks: 6,
  minTransferFamilies: 2,
  minTransferFamilyTrades: 10,
  minTransferWeeks: 8,
  bootstrapIterations: 2000,
  permIterations: 9999,
  holmAlpha: 0.05,
};

const DEFAULT_MONEY: PatternLabMoneyConfig = {
  startingBalance: DEFAULT_STARTING_BALANCE,
  lotSize: DEFAULT_LOT_SIZE,
  sizingMode: 'fixed_lot',
  riskPerTradeUsd: DEFAULT_RISK_PER_TRADE_USD,
  pipValuePerStdLot: 10,
  commissionPerLot: 6,
  swapBuyPerLotPerNight: 0,
  swapSellPerLotPerNight: 0,
  minStopPips: 0,
};

function isFinitePositive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNonNegative(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

/**
 * Copy only money, sizing, and cost fields from DashboardMoneyConfig.
 * Strips zoneFilter, usePerRuleModels, exitModel, and slModeOverride so Pattern Lab stays isolated.
 */
export function copyMoneyConfigForPatternLab(
  src?: Partial<DashboardMoneyConfig> | null
): PatternLabMoneyConfig {
  const s = src ?? {};
  return {
    startingBalance: isFinitePositive(s.startingBalance)
      ? s.startingBalance
      : DEFAULT_MONEY.startingBalance,
    lotSize: isFinitePositive(s.lotSize) ? s.lotSize : DEFAULT_MONEY.lotSize,
    sizingMode: s.sizingMode === 'fixed_risk_usd' ? 'fixed_risk_usd' : 'fixed_lot',
    riskPerTradeUsd: isFinitePositive(s.riskPerTradeUsd)
      ? s.riskPerTradeUsd
      : DEFAULT_MONEY.riskPerTradeUsd,
    pipValuePerStdLot: isFinitePositive(s.pipValuePerStdLot)
      ? s.pipValuePerStdLot
      : DEFAULT_MONEY.pipValuePerStdLot,
    commissionPerLot: isFiniteNonNegative(s.commissionPerLot)
      ? s.commissionPerLot
      : DEFAULT_MONEY.commissionPerLot,
    swapBuyPerLotPerNight: isFiniteNonNegative(s.swapBuyPerLotPerNight)
      ? s.swapBuyPerLotPerNight
      : DEFAULT_MONEY.swapBuyPerLotPerNight,
    swapSellPerLotPerNight: isFiniteNonNegative(s.swapSellPerLotPerNight)
      ? s.swapSellPerLotPerNight
      : DEFAULT_MONEY.swapSellPerLotPerNight,
    minStopPips: isFiniteNonNegative(s.minStopPips) ? s.minStopPips : DEFAULT_MONEY.minStopPips,
  };
}

export function createDefaultPatternLabConfig(
  moneySrc?: Partial<DashboardMoneyConfig> | null
): PatternLabConfig {
  return {
    configVersion: PATTERN_LAB_CONFIG_VERSION,
    protocolVersion: PATTERN_LAB_PROTOCOL_VERSION,
    algorithmVersion: PATTERN_LAB_ALGORITHM_VERSION,
    money: copyMoneyConfigForPatternLab(moneySrc),
    risk: {
      maxOpenRisk: null,
      maxEquityDrawdown: null,
    },
    calendar: { ...DEFAULT_CALENDAR },
    bootstrapSeed: 7,
    allowedTimeframes: [...DEFAULT_ALLOWED_TIMEFRAMES],
    allowedDirections: [...DEFAULT_ALLOWED_DIRECTIONS],
    allowedSessionIds: [...DEFAULT_ALLOWED_SESSION_IDS],
    stopLossModes: [...STOP_LOSS_MODES_ORDER],
    exitModels: EXIT_STRATEGY_MODELS.map((m) => m.model),
    search: { ...DEFAULT_SEARCH },
    thresholds: {
      ...DEFAULT_THRESHOLDS,
      minPfRatio: [DEFAULT_THRESHOLDS.minPfRatio[0], DEFAULT_THRESHOLDS.minPfRatio[1]],
    },
  };
}

function sanitizeRiskCap(
  raw: unknown,
  label: string,
  warnings: string[]
): PatternLabRiskCap | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') {
    warnings.push(`سقف ${label} نامعتبر است و حذف شد (فقط پیش‌نمایش).`);
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const unit = rec.unit;
  const value = rec.value;
  if (unit !== 'usd' && unit !== 'pct') {
    warnings.push(`واحد سقف ${label} نامعتبر است و حذف شد.`);
    return null;
  }
  if (!isFinitePositive(value)) {
    warnings.push(`مقدار سقف ${label} باید عدد مثبت باشد (فقط پیش‌نمایش).`);
    return null;
  }
  if (unit === 'pct' && value > 100) {
    warnings.push(`سقف درصدی ${label} خارج از بازهٔ (0, 100] است و حذف شد.`);
    return null;
  }
  return { unit, value };
}

/**
 * Determine whether Pattern Lab can enforce portfolio risk caps or must run in preview_only mode.
 * Missing caps are NEVER inferred from riskPerTradeUsd.
 */
export function resolvePatternLabRiskMode(cfg: PatternLabConfig): PatternLabRiskMode {
  const openOk =
    cfg.risk.maxOpenRisk !== null &&
    isFinitePositive(cfg.risk.maxOpenRisk.value) &&
    (cfg.risk.maxOpenRisk.unit !== 'pct' || cfg.risk.maxOpenRisk.value <= 100);
  const ddOk =
    cfg.risk.maxEquityDrawdown !== null &&
    isFinitePositive(cfg.risk.maxEquityDrawdown.value) &&
    (cfg.risk.maxEquityDrawdown.unit !== 'pct' || cfg.risk.maxEquityDrawdown.value <= 100);
  return openOk && ddOk ? 'enforced' : 'preview_only';
}

function defaultBrowserStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {}
  return null;
}

export interface LoadPatternLabConfigResult {
  config: PatternLabConfig;
  warnings: string[];
}

export function loadPatternLabConfig(
  storage: StorageLike | null | undefined = defaultBrowserStorage()
): LoadPatternLabConfigResult {
  const warnings: string[] = [];
  const defaults = createDefaultPatternLabConfig();
  if (!storage) {
    return { config: defaults, warnings: ['حافظهٔ محلی در دسترس نیست؛ تنظیمات پیش‌فرض بارگذاری شد.'] };
  }

  let rawText: string | null = null;
  try {
    rawText = storage.getItem(PATTERN_LAB_STORAGE_KEY);
  } catch {
    return { config: defaults, warnings: ['خواندن حافظهٔ محلی ناموفق بود؛ پیش‌فرض استفاده شد.'] };
  }
  if (!rawText) {
    return { config: defaults, warnings };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { config: defaults, warnings: ['ساختار JSON تنظیمات خراب بود؛ پیش‌فرض جایگزین شد.'] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { config: defaults, warnings: ['قالب تنظیمات معتبر نیست؛ پیش‌فرض جایگزین شد.'] };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.configVersion !== PATTERN_LAB_CONFIG_VERSION) {
    return {
      config: defaults,
      warnings: [`نسخهٔ تنظیمات (${String(obj.configVersion)}) ناشناخته است؛ پیش‌فرض بارگذاری شد.`],
    };
  }

  const moneyRaw = (obj.money && typeof obj.money === 'object' ? obj.money : {}) as Record<
    string,
    unknown
  >;
  const money = copyMoneyConfigForPatternLab(moneyRaw as Partial<DashboardMoneyConfig>);
  if ('startingBalance' in moneyRaw && !isFinitePositive(moneyRaw.startingBalance)) {
    warnings.push('سرمایهٔ اولیه نامعتبر بود و به پیش‌فرض برگشت.');
  }
  if ('lotSize' in moneyRaw && !isFinitePositive(moneyRaw.lotSize)) {
    warnings.push('حجم پیش‌فرض نامعتبر بود و به پیش‌فرض برگشت.');
  }
  if ('pipValuePerStdLot' in moneyRaw && !isFinitePositive(moneyRaw.pipValuePerStdLot)) {
    warnings.push('ارزش پیپ نامعتبر بود و به پیش‌فرض برگشت.');
  }
  if ('commissionPerLot' in moneyRaw && !isFiniteNonNegative(moneyRaw.commissionPerLot)) {
    warnings.push('کارمزد هر لات نامعتبر بود و به پیش‌فرض برگشت.');
  }
  if ('minStopPips' in moneyRaw && !isFiniteNonNegative(moneyRaw.minStopPips)) {
    warnings.push('حداقل استاپ نامعتبر بود و به پیش‌فرض برگشت.');
  }

  const riskRaw = (obj.risk && typeof obj.risk === 'object' ? obj.risk : {}) as Record<
    string,
    unknown
  >;
  const maxOpenRisk = sanitizeRiskCap(riskRaw.maxOpenRisk, 'ریسک باز', warnings);
  const maxEquityDrawdown = sanitizeRiskCap(
    riskRaw.maxEquityDrawdown,
    'افت اکوییتی',
    warnings
  );

  const calRaw = (
    obj.calendar && typeof obj.calendar === 'object' ? obj.calendar : {}
  ) as Record<string, unknown>;
  const anchorMonths = isPositiveInt(calRaw.anchorMonths)
    ? calRaw.anchorMonths
    : (warnings.push('طول آموزش پایه نامعتبر بود؛ ۱۲ ماه اعمال شد.'), DEFAULT_CALENDAR.anchorMonths);
  const confirmMonths = isPositiveInt(calRaw.confirmMonths)
    ? calRaw.confirmMonths
    : (warnings.push('طول تأیید داخلی نامعتبر بود؛ ۳ ماه اعمال شد.'),
      DEFAULT_CALENDAR.confirmMonths);
  const stepMonths = isPositiveInt(calRaw.stepMonths)
    ? calRaw.stepMonths
    : (warnings.push('طول گام تقویم نامعتبر بود؛ ۳ ماه اعمال شد.'), DEFAULT_CALENDAR.stepMonths);
  const purgeHours = isFiniteNonNegative(calRaw.purgeHours)
    ? calRaw.purgeHours
    : (warnings.push('حاشیهٔ زمانی نامعتبر بود؛ ۲۴ ساعت اعمال شد.'), DEFAULT_CALENDAR.purgeHours);

  const validSlSet = new Set<string>(STOP_LOSS_MODES_ORDER);
  const stopLossModes = Array.isArray(obj.stopLossModes)
    ? (obj.stopLossModes.filter((x): x is StopLossMode => typeof x === 'string' && validSlSet.has(x)) as StopLossMode[])
    : defaults.stopLossModes;

  const validExitSet = new Set<string>(EXIT_STRATEGY_MODELS.map((m) => m.model));
  const exitModels = Array.isArray(obj.exitModels)
    ? obj.exitModels.filter((x): x is typeof defaults.exitModels[number] => typeof x === 'string' && validExitSet.has(x))
    : defaults.exitModels;

  const allowedTimeframes = Array.isArray(obj.allowedTimeframes)
    ? obj.allowedTimeframes.filter(
        (x): x is FlagProTimeframe => typeof x === 'string' && x.length > 0
      )
    : defaults.allowedTimeframes;

  const allowedDirections = Array.isArray(obj.allowedDirections)
    ? obj.allowedDirections.filter((x): x is PatternLabDirection => x === 'BUY' || x === 'SELL')
    : defaults.allowedDirections;

  const allowedSessionIds = Array.isArray(obj.allowedSessionIds)
    ? obj.allowedSessionIds.filter((x): x is string => typeof x === 'string' && x.length > 0)
    : defaults.allowedSessionIds;

  return {
    config: {
      configVersion: PATTERN_LAB_CONFIG_VERSION,
      protocolVersion: isPositiveInt(obj.protocolVersion)
        ? obj.protocolVersion
        : PATTERN_LAB_PROTOCOL_VERSION,
      algorithmVersion:
        typeof obj.algorithmVersion === 'string' && obj.algorithmVersion.trim().length > 0
          ? obj.algorithmVersion
          : PATTERN_LAB_ALGORITHM_VERSION,
      money,
      risk: { maxOpenRisk, maxEquityDrawdown },
      calendar: { anchorMonths, confirmMonths, stepMonths, purgeHours },
      bootstrapSeed: isPositiveInt(obj.bootstrapSeed) ? obj.bootstrapSeed : 7,
      allowedTimeframes: allowedTimeframes.length > 0 ? allowedTimeframes : defaults.allowedTimeframes,
      allowedDirections: allowedDirections.length > 0 ? allowedDirections : defaults.allowedDirections,
      allowedSessionIds: allowedSessionIds.length > 0 ? allowedSessionIds : defaults.allowedSessionIds,
      stopLossModes: stopLossModes.length > 0 ? stopLossModes : defaults.stopLossModes,
      exitModels: exitModels.length > 0 ? exitModels : defaults.exitModels,
      search: { ...DEFAULT_SEARCH },
      thresholds: {
        ...DEFAULT_THRESHOLDS,
        minPfRatio: [DEFAULT_THRESHOLDS.minPfRatio[0], DEFAULT_THRESHOLDS.minPfRatio[1]],
      },
    },
    warnings,
  };
}

export function savePatternLabConfig(
  cfg: PatternLabConfig,
  storage: StorageLike | null | undefined = defaultBrowserStorage()
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(PATTERN_LAB_STORAGE_KEY, JSON.stringify(cfg));
    return true;
  } catch {
    return false;
  }
}
