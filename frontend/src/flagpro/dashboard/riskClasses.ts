// Risk classes for a strategy, decided from its stage-2 numbers.
// Kept free of imports from backtestAnalyzer.ts so both can use it.

export type RiskClass = 'low' | 'medium' | 'high';

export interface RiskThresholds {
  lowMinWinRate: number;
  lowMaxEquityDdPct: number;
  lowMinActiveWeeks: number;
  medMinWinRate: number;
  medMaxEquityDdPct: number;
  medMinActiveWeeks: number;
}

export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = {
  lowMinWinRate: 60,
  lowMaxEquityDdPct: 5,
  lowMinActiveWeeks: 3,
  medMinWinRate: 50,
  medMaxEquityDdPct: 12,
  medMinActiveWeeks: 2,
};

function finiteOr(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// Fixes out-of-range or missing values. The medium limits are kept no stricter
// than the low limits, so a strategy that passes "low" always passes "medium".
export function sanitizeRiskThresholds(
  raw: Partial<RiskThresholds> | undefined | null
): RiskThresholds {
  const d = DEFAULT_RISK_THRESHOLDS;
  const src = raw ?? {};

  const lowMinWinRate = Math.min(100, Math.max(0, finiteOr(src.lowMinWinRate, d.lowMinWinRate)));
  const lowDdRaw = finiteOr(src.lowMaxEquityDdPct, d.lowMaxEquityDdPct);
  const lowMaxEquityDdPct = lowDdRaw < 0 ? d.lowMaxEquityDdPct : Math.min(100, Math.max(0.1, lowDdRaw));
  const lowWeeksRaw = Math.round(finiteOr(src.lowMinActiveWeeks, d.lowMinActiveWeeks));
  const lowMinActiveWeeks = lowWeeksRaw < 1 ? d.lowMinActiveWeeks : Math.min(52, lowWeeksRaw);

  const medMinWinRateRaw = Math.min(100, Math.max(0, finiteOr(src.medMinWinRate, d.medMinWinRate)));
  const medDdRaw = finiteOr(src.medMaxEquityDdPct, d.medMaxEquityDdPct);
  const medMaxEquityDdPct = medDdRaw < 0 ? d.medMaxEquityDdPct : Math.min(100, Math.max(0.1, medDdRaw));
  const medWeeksRaw = Math.round(finiteOr(src.medMinActiveWeeks, d.medMinActiveWeeks));
  const medMinActiveWeeks = medWeeksRaw < 1 ? d.medMinActiveWeeks : Math.min(52, medWeeksRaw);

  return {
    lowMinWinRate,
    lowMaxEquityDdPct,
    lowMinActiveWeeks,
    medMinWinRate: Math.min(medMinWinRateRaw, lowMinWinRate),
    medMaxEquityDdPct: Math.max(medMaxEquityDdPct, lowMaxEquityDdPct),
    medMinActiveWeeks: Math.min(medMinActiveWeeks, lowMinActiveWeeks),
  };
}

// Decides what a typed draft does to the limits. An empty or non-numeric draft changes nothing
// (the same object comes back); a number goes through sanitizeRiskThresholds like any other edit.
export function commitRiskField(
  current: RiskThresholds,
  field: keyof RiskThresholds,
  draft: string
): RiskThresholds {
  if (draft.trim() === '') return current;
  const n = Number(draft);
  if (!Number.isFinite(n)) return current;
  return sanitizeRiskThresholds({ ...current, [field]: n });
}

// Limits are inclusive. A strategy that wiped the account is always high risk.
export function classifyRisk(
  m: { winRate: number; maxDdPct: number; activeWeeks: number; accountWiped?: boolean },
  t: RiskThresholds
): RiskClass {
  if (m.accountWiped) return 'high';
  if (
    m.winRate >= t.lowMinWinRate &&
    m.maxDdPct <= t.lowMaxEquityDdPct &&
    m.activeWeeks >= t.lowMinActiveWeeks
  ) {
    return 'low';
  }
  if (
    m.winRate >= t.medMinWinRate &&
    m.maxDdPct <= t.medMaxEquityDdPct &&
    m.activeWeeks >= t.medMinActiveWeeks
  ) {
    return 'medium';
  }
  return 'high';
}

export const RISK_CLASS_LABELS_FA: Record<RiskClass, string> = {
  low: 'کم‌ریسک',
  medium: 'ریسک متوسط',
  high: 'پرریسک',
};
