import { beforeEach, describe, expect, it } from 'vitest';
import {
  classifyRisk,
  commitRiskField,
  DEFAULT_RISK_THRESHOLDS,
  sanitizeRiskThresholds,
} from '../dashboard/riskClasses';
import {
  LS_ANALYZER_RULES_KEY,
  loadAnalyzerRules,
  saveAnalyzerRules,
} from '../dashboard/backtestAnalyzer';

const T = DEFAULT_RISK_THRESHOLDS;

describe('classifyRisk', () => {
  it('uses inclusive limits with the default thresholds', () => {
    expect(classifyRisk({ winRate: 60, maxDdPct: 5, activeWeeks: 3 }, T)).toBe('low');
    expect(classifyRisk({ winRate: 59.9, maxDdPct: 5, activeWeeks: 3 }, T)).toBe('medium');
    expect(classifyRisk({ winRate: 60, maxDdPct: 5.1, activeWeeks: 3 }, T)).toBe('medium');
    expect(classifyRisk({ winRate: 60, maxDdPct: 5, activeWeeks: 2 }, T)).toBe('medium');
    expect(classifyRisk({ winRate: 50, maxDdPct: 12, activeWeeks: 2 }, T)).toBe('medium');
    expect(classifyRisk({ winRate: 49.9, maxDdPct: 1, activeWeeks: 9 }, T)).toBe('high');
    expect(classifyRisk({ winRate: 90, maxDdPct: 12.1, activeWeeks: 9 }, T)).toBe('high');
    expect(classifyRisk({ winRate: 100, maxDdPct: 0, activeWeeks: 1 }, T)).toBe('high');
  });

  it('is high risk when the account was wiped out, whatever the numbers', () => {
    expect(
      classifyRisk({ winRate: 90, maxDdPct: 1, activeWeeks: 9, accountWiped: true }, T)
    ).toBe('high');
  });
});

describe('sanitizeRiskThresholds', () => {
  it('returns the defaults for missing input', () => {
    expect(sanitizeRiskThresholds(undefined)).toEqual(DEFAULT_RISK_THRESHOLDS);
    expect(sanitizeRiskThresholds(null)).toEqual(DEFAULT_RISK_THRESHOLDS);
  });

  it('falls back to the default of each field that is invalid', () => {
    const out = sanitizeRiskThresholds({
      lowMinWinRate: NaN,
      lowMaxEquityDdPct: -3,
      lowMinActiveWeeks: 0,
    });
    expect(out.lowMinWinRate).toBe(60);
    expect(out.lowMaxEquityDdPct).toBe(5);
    expect(out.lowMinActiveWeeks).toBe(3);
  });

  it('clamps win rates to 0..100, drawdowns to 0.1..100 and rounds weeks to 1..52', () => {
    const high = sanitizeRiskThresholds({
      lowMinWinRate: 150,
      lowMaxEquityDdPct: 500,
      lowMinActiveWeeks: 2.7,
    });
    expect(high.lowMinWinRate).toBe(100);
    expect(high.lowMaxEquityDdPct).toBe(100);
    expect(high.lowMinActiveWeeks).toBe(3);

    const low = sanitizeRiskThresholds({
      lowMinWinRate: -10,
      lowMaxEquityDdPct: 0,
      lowMinActiveWeeks: 99,
    });
    expect(low.lowMinWinRate).toBe(0);
    expect(low.lowMaxEquityDdPct).toBe(0.1);
    expect(low.lowMinActiveWeeks).toBe(52);
  });

  it('keeps the medium limits no stricter than the low limits', () => {
    expect(sanitizeRiskThresholds({ lowMinWinRate: 55, medMinWinRate: 70 }).medMinWinRate).toBe(55);
    expect(
      sanitizeRiskThresholds({ lowMaxEquityDdPct: 8, medMaxEquityDdPct: 4 }).medMaxEquityDdPct
    ).toBe(8);
    expect(
      sanitizeRiskThresholds({ lowMinActiveWeeks: 2, medMinActiveWeeks: 5 }).medMinActiveWeeks
    ).toBe(2);
  });
});

describe('risk thresholds in analyzer rules storage', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    };
  });

  it('adds default risk limits to stored rules that have none', () => {
    localStorage.setItem(
      LS_ANALYZER_RULES_KEY,
      JSON.stringify({ excludeH4Plus: false, minSample: 5 })
    );
    const rules = loadAnalyzerRules();
    expect(rules.excludeH4Plus).toBe(false);
    expect(rules.minSample).toBe(5);
    expect(rules.risk).toEqual(DEFAULT_RISK_THRESHOLDS);
  });

  it('round-trips edited risk limits', () => {
    const rules = loadAnalyzerRules();
    saveAnalyzerRules({ ...rules, risk: { ...DEFAULT_RISK_THRESHOLDS, lowMinWinRate: 65 } });
    expect(loadAnalyzerRules().risk.lowMinWinRate).toBe(65);
  });
});

describe('commitRiskField', () => {
  it('keeps the same object for an empty or non-numeric draft', () => {
    expect(commitRiskField(T, 'lowMinWinRate', '')).toBe(T);
    expect(commitRiskField(T, 'lowMinWinRate', '   ')).toBe(T);
    expect(commitRiskField(T, 'lowMinWinRate', 'abc')).toBe(T);
  });
  it('commits a raised low limit without touching the medium limit', () => {
    const r = commitRiskField(T, 'lowMinWinRate', '70');
    expect(r.lowMinWinRate).toBe(70);
    expect(r.medMinWinRate).toBe(50);
  });
  it('still pulls the medium limit down on a real commit', () => {
    const r = commitRiskField(T, 'lowMinWinRate', '40');
    expect(r.lowMinWinRate).toBe(40);
    expect(r.medMinWinRate).toBe(40);
  });
});
