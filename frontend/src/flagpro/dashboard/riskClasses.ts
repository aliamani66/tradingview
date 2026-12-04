// Risk classes for a strategy, decided from its stage-2 numbers.
// Kept free of imports from backtestAnalyzer.ts so both can use it.

export type RiskClass = 'low' | 'medium' | 'high';
export type DrawdownLimitUnit = 'pct' | 'usd';

export interface RiskThresholds {
  lowMinWinRate: number;
  lowMaxEquityDdPct: number;
  lowMaxEquityDdMoney: number;
  lowDdUnit: DrawdownLimitUnit;
  lowMinActiveWeeks: number;
  medMinWinRate: number;
  medMaxEquityDdPct: number;
  medMaxEquityDdMoney: number;
  medDdUnit: DrawdownLimitUnit;
  medMinActiveWeeks: number;
  highMinWinRate: number;
  highMaxEquityDdPct: number;
  highMaxEquityDdMoney: number;
  highDdUnit: DrawdownLimitUnit;
  highMinActiveWeeks: number;
}

export type RiskNumericField = Exclude<
  keyof RiskThresholds,
  'lowDdUnit' | 'medDdUnit' | 'highDdUnit'
>;

export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = {
  lowMinWinRate: 60,
  lowMaxEquityDdPct: 5,
  lowMaxEquityDdMoney: 5,
  lowDdUnit: 'pct',
  lowMinActiveWeeks: 3,
  medMinWinRate: 50,
  medMaxEquityDdPct: 12,
  medMaxEquityDdMoney: 12,
  medDdUnit: 'pct',
  medMinActiveWeeks: 2,
  highMinWinRate: 0,
  highMaxEquityDdPct: 100,
  highMaxEquityDdMoney: 100,
  highDdUnit: 'pct',
  highMinActiveWeeks: 1,
};

function finiteOr(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clampUnit(value: unknown, fallback: DrawdownLimitUnit): DrawdownLimitUnit {
  return value === 'usd' || value === 'pct' ? value : fallback;
}

function clampPctDd(value: unknown, fallback: number): number {
  const raw = finiteOr(value, fallback);
  return raw < 0 ? fallback : Math.min(100, Math.max(0.1, raw));
}

function clampMoneyDd(value: unknown, fallback: number): number {
  const raw = finiteOr(value, fallback);
  return raw < 0 ? fallback : Math.max(0.1, raw);
}

function clampWeeks(value: unknown, fallback: number): number {
  const raw = Math.round(finiteOr(value, fallback));
  return raw < 1 ? fallback : Math.min(52, raw);
}

// Fixes out-of-range or missing values. Looser tiers (medium, high) are kept no stricter
// than stricter tiers; drawdown limits compare only across tiers using the same active unit.
export function sanitizeRiskThresholds(
  raw: Partial<RiskThresholds> | undefined | null
): RiskThresholds {
  const d = DEFAULT_RISK_THRESHOLDS;
  const src = raw ?? {};

  const lowMinWinRate = Math.min(100, Math.max(0, finiteOr(src.lowMinWinRate, d.lowMinWinRate)));
  const lowDdUnit = clampUnit(src.lowDdUnit, d.lowDdUnit);
  const lowMaxEquityDdPct = clampPctDd(src.lowMaxEquityDdPct, d.lowMaxEquityDdPct);
  const lowMaxEquityDdMoney = clampMoneyDd(src.lowMaxEquityDdMoney, d.lowMaxEquityDdMoney);
  const lowMinActiveWeeks = clampWeeks(src.lowMinActiveWeeks, d.lowMinActiveWeeks);

  const medMinWinRate = Math.min(
    Math.min(100, Math.max(0, finiteOr(src.medMinWinRate, d.medMinWinRate))),
    lowMinWinRate
  );
  const medDdUnit = clampUnit(src.medDdUnit, d.medDdUnit);
  let medMaxEquityDdPct = clampPctDd(src.medMaxEquityDdPct, d.medMaxEquityDdPct);
  let medMaxEquityDdMoney = clampMoneyDd(src.medMaxEquityDdMoney, d.medMaxEquityDdMoney);
  const medMinActiveWeeks = Math.min(
    clampWeeks(src.medMinActiveWeeks, d.medMinActiveWeeks),
    lowMinActiveWeeks
  );

  const highMinWinRate = Math.min(
    Math.min(100, Math.max(0, finiteOr(src.highMinWinRate, d.highMinWinRate))),
    medMinWinRate
  );
  const highDdUnit = clampUnit(src.highDdUnit, d.highDdUnit);
  let highMaxEquityDdPct = clampPctDd(src.highMaxEquityDdPct, d.highMaxEquityDdPct);
  let highMaxEquityDdMoney = clampMoneyDd(src.highMaxEquityDdMoney, d.highMaxEquityDdMoney);
  const highMinActiveWeeks = Math.min(
    clampWeeks(src.highMinActiveWeeks, d.highMinActiveWeeks),
    medMinActiveWeeks
  );

  let maxActivePct = lowDdUnit === 'pct' ? lowMaxEquityDdPct : undefined;
  let maxActiveMoney = lowDdUnit === 'usd' ? lowMaxEquityDdMoney : undefined;

  if (medDdUnit === 'pct') {
    if (maxActivePct !== undefined) medMaxEquityDdPct = Math.max(medMaxEquityDdPct, maxActivePct);
    maxActivePct = medMaxEquityDdPct;
  } else {
    if (maxActiveMoney !== undefined) medMaxEquityDdMoney = Math.max(medMaxEquityDdMoney, maxActiveMoney);
    maxActiveMoney = medMaxEquityDdMoney;
  }

  if (highDdUnit === 'pct') {
    if (maxActivePct !== undefined) highMaxEquityDdPct = Math.max(highMaxEquityDdPct, maxActivePct);
  } else {
    if (maxActiveMoney !== undefined) highMaxEquityDdMoney = Math.max(highMaxEquityDdMoney, maxActiveMoney);
  }

  return {
    lowMinWinRate,
    lowMaxEquityDdPct,
    lowMaxEquityDdMoney,
    lowDdUnit,
    lowMinActiveWeeks,
    medMinWinRate,
    medMaxEquityDdPct,
    medMaxEquityDdMoney,
    medDdUnit,
    medMinActiveWeeks,
    highMinWinRate,
    highMaxEquityDdPct,
    highMaxEquityDdMoney,
    highDdUnit,
    highMinActiveWeeks,
  };
}

// Decides what a typed draft does to the limits. An empty or non-numeric draft changes nothing
// (the same object comes back); a number goes through sanitizeRiskThresholds like any other edit.
export function commitRiskField(
  current: RiskThresholds,
  field: RiskNumericField,
  draft: string
): RiskThresholds {
  if (draft.trim() === '') return current;
  const n = Number(draft);
  if (!Number.isFinite(n)) return current;
  return sanitizeRiskThresholds({ ...current, [field]: n });
}

export function commitAllRiskDrafts(
  current: RiskThresholds,
  drafts: Partial<Record<RiskNumericField, string>>
): RiskThresholds {
  let next = current;
  for (const [field, draft] of Object.entries(drafts) as Array<[RiskNumericField, string | undefined]>) {
    if (draft === undefined) continue;
    next = commitRiskField(next, field, draft);
  }
  return next;
}

interface TierCheckInput {
  winRate: number;
  maxDdPct: number;
  maxDdMoney?: number;
  activeWeeks: number;
  accountWiped?: boolean;
}

function passesTier(
  m: TierCheckInput,
  minWinRate: number,
  ddUnit: DrawdownLimitUnit,
  maxDdPct: number,
  maxDdMoney: number,
  minActiveWeeks: number
): boolean {
  if (m.winRate < minWinRate || m.activeWeeks < minActiveWeeks) return false;
  if (ddUnit === 'usd') return m.maxDdMoney !== undefined && m.maxDdMoney <= maxDdMoney;
  return m.maxDdPct <= maxDdPct;
}

// Limits are inclusive. A wiped account can never be low or medium, and is excluded
// altogether (returns null) if it also fails the high-risk thresholds.
export function classifyRisk(m: TierCheckInput, t: RiskThresholds): RiskClass | null {
  if (
    !m.accountWiped &&
    passesTier(m, t.lowMinWinRate, t.lowDdUnit, t.lowMaxEquityDdPct, t.lowMaxEquityDdMoney, t.lowMinActiveWeeks)
  ) {
    return 'low';
  }
  if (
    !m.accountWiped &&
    passesTier(m, t.medMinWinRate, t.medDdUnit, t.medMaxEquityDdPct, t.medMaxEquityDdMoney, t.medMinActiveWeeks)
  ) {
    return 'medium';
  }
  if (
    passesTier(m, t.highMinWinRate, t.highDdUnit, t.highMaxEquityDdPct, t.highMaxEquityDdMoney, t.highMinActiveWeeks)
  ) {
    return 'high';
  }
  return null;
}

export const RISK_CLASS_LABELS_FA: Record<RiskClass, string> = {
  low: 'کم‌ریسک',
  medium: 'ریسک متوسط',
  high: 'پرریسک',
};
