import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { BacktestAnalyzerView } from '../dashboard/BacktestAnalyzerView';
import { computePortfolioSimulation } from '../dashboard/analyticsEngine';
import type { OptimizerProfile } from '../dashboard/backtestAnalyzer';
import {
  type SimulatedTradeSetup,
  type SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
  type StopLossMode,
} from '../types';
import {
  classifyRisk,
  commitAllRiskDrafts,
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

  it('is high risk when the account was wiped out if high limits allow it, otherwise null', () => {
    expect(
      classifyRisk({ winRate: 90, maxDdPct: 1, activeWeeks: 9, accountWiped: true }, T)
    ).toBe('high');
    expect(
      classifyRisk(
        { winRate: 90, maxDdPct: 100, maxDdMoney: 100, activeWeeks: 9, accountWiped: true },
        { ...T, highMaxEquityDdPct: 40 }
      )
    ).toBeNull();
  });

  it('uses high-risk thresholds and returns null when even high-risk limits are missed', () => {
    const withHigh = {
      ...T,
      highMinWinRate: 35,
      highMaxEquityDdPct: 25,
      highMinActiveWeeks: 2,
    };
    expect(classifyRisk({ winRate: 40, maxDdPct: 20, activeWeeks: 2 }, withHigh)).toBe('high');
    expect(classifyRisk({ winRate: 34.9, maxDdPct: 10, activeWeeks: 5 }, withHigh)).toBeNull();
    expect(classifyRisk({ winRate: 80, maxDdPct: 25.1, activeWeeks: 5 }, withHigh)).toBeNull();
    expect(classifyRisk({ winRate: 80, maxDdPct: 10, activeWeeks: 1 }, withHigh)).toBeNull();
  });

  it('supports independent dollar drawdown limits when ddUnit is usd', () => {
    const usdLimits = {
      ...T,
      lowDdUnit: 'usd' as const,
      lowMaxEquityDdPct: 5,
      lowMaxEquityDdMoney: 50,
      medDdUnit: 'usd' as const,
      medMaxEquityDdPct: 12,
      medMaxEquityDdMoney: 120,
      highDdUnit: 'usd' as const,
      highMaxEquityDdPct: 25,
      highMaxEquityDdMoney: 250,
    };
    // 15% > 5% pct, but $40 <= $50 usd -> passes low
    expect(classifyRisk({ winRate: 65, maxDdPct: 15, maxDdMoney: 40, activeWeeks: 4 }, usdLimits)).toBe('low');
    // 2% <= 5% pct, but $60 > $50 usd -> fails low, passes medium ($60 <= $120)
    expect(classifyRisk({ winRate: 65, maxDdPct: 2, maxDdMoney: 60, activeWeeks: 4 }, usdLimits)).toBe('medium');
    // $200 <= $250 -> passes high
    expect(classifyRisk({ winRate: 65, maxDdPct: 2, maxDdMoney: 200, activeWeeks: 4 }, usdLimits)).toBe('high');
    // $260 > $250 -> fails even high
    expect(classifyRisk({ winRate: 65, maxDdPct: 2, maxDdMoney: 260, activeWeeks: 4 }, usdLimits)).toBeNull();
    // missing maxDdMoney when usd mode is active -> fails safely instead of passing
    expect(classifyRisk({ winRate: 65, maxDdPct: 1, activeWeeks: 4 }, usdLimits)).toBeNull();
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
      lowMaxEquityDdMoney: -10,
      lowDdUnit: 'bad' as unknown as 'pct',
      lowMinActiveWeeks: 0,
    });
    expect(out.lowMinWinRate).toBe(60);
    expect(out.lowMaxEquityDdPct).toBe(5);
    expect(out.lowMaxEquityDdMoney).toBe(5);
    expect(out.lowDdUnit).toBe('pct');
    expect(out.lowMinActiveWeeks).toBe(3);
  });

  it('clamps win rates to 0..100, pct drawdowns to 0.1..100, usd drawdowns >= 0.1 without 100 cap, and weeks to 1..52', () => {
    const high = sanitizeRiskThresholds({
      lowMinWinRate: 150,
      lowMaxEquityDdPct: 500,
      lowMaxEquityDdMoney: 2500,
      lowDdUnit: 'usd',
      lowMinActiveWeeks: 2.7,
      highMaxEquityDdMoney: 5000,
      highDdUnit: 'usd',
    });
    expect(high.lowMinWinRate).toBe(100);
    expect(high.lowMaxEquityDdPct).toBe(100);
    expect(high.lowMaxEquityDdMoney).toBe(2500);
    expect(high.highMaxEquityDdMoney).toBe(5000);
    expect(high.lowMinActiveWeeks).toBe(3);

    const low = sanitizeRiskThresholds({
      lowMinWinRate: -10,
      lowMaxEquityDdPct: 0,
      lowMaxEquityDdMoney: 0,
      lowMinActiveWeeks: 99,
    });
    expect(low.lowMinWinRate).toBe(0);
    expect(low.lowMaxEquityDdPct).toBe(0.1);
    expect(low.lowMaxEquityDdMoney).toBe(0.1);
    expect(low.lowMinActiveWeeks).toBe(52);
  });

  it('keeps medium no stricter than low and high no stricter than medium (comparing drawdown only within matching active units)', () => {
    expect(sanitizeRiskThresholds({ lowMinWinRate: 55, medMinWinRate: 70, highMinWinRate: 60 })).toMatchObject({
      lowMinWinRate: 55,
      medMinWinRate: 55,
      highMinWinRate: 55,
    });
    expect(
      sanitizeRiskThresholds({ lowMaxEquityDdPct: 8, medMaxEquityDdPct: 4, highMaxEquityDdPct: 6 })
    ).toMatchObject({
      lowMaxEquityDdPct: 8,
      medMaxEquityDdPct: 8,
      highMaxEquityDdPct: 8,
    });
    expect(
      sanitizeRiskThresholds({ lowMinActiveWeeks: 2, medMinActiveWeeks: 5, highMinActiveWeeks: 4 })
    ).toMatchObject({
      lowMinActiveWeeks: 2,
      medMinActiveWeeks: 2,
      highMinActiveWeeks: 2,
    });
    // Dollar values are NOT constrained by an inactive dollar field on another tier still using pct
    const mixed = sanitizeRiskThresholds({
      lowDdUnit: 'pct',
      lowMaxEquityDdMoney: 400,
      medDdUnit: 'pct',
      medMaxEquityDdMoney: 500,
      highDdUnit: 'usd',
      highMaxEquityDdMoney: 150,
    });
    expect(mixed.highMaxEquityDdMoney).toBe(150);
    // When low and high both use usd, high is kept >= low
    const sameUsd = sanitizeRiskThresholds({
      lowDdUnit: 'usd',
      lowMaxEquityDdMoney: 200,
      medDdUnit: 'pct',
      highDdUnit: 'usd',
      highMaxEquityDdMoney: 120,
    });
    expect(sameUsd.highMaxEquityDdMoney).toBe(200);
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
  it('commits dollar and high-risk fields cleanly', () => {
    const r = commitRiskField({ ...T, highDdUnit: 'usd' }, 'highMaxEquityDdMoney', '275');
    expect(r.highMaxEquityDdMoney).toBe(275);
    const r2 = commitRiskField(T, 'highMinWinRate', '35');
    expect(r2.highMinWinRate).toBe(35);
  });
});

describe('BacktestAnalyzerView risk threshold UI', () => {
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

  const moneyCfg = {
    startingBalance: 1000,
    lotSize: 0.1,
    pipValuePerStdLot: 10,
    commissionPerLot: 0,
    exitModel: 'scale_out_be' as const,
  };
  const t0 = Date.UTC(2026, 0, 5, 10, 0);
  const mkOutcome = (mode: StopLossMode): SingleSlModeOutcome => ({
    mode,
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 5,
    hitTP: 1,
    isClosed: true,
    exitTimeMs: t0 + 120_000,
    exitPrice: 2005,
    standardR: -1,
    scaleOutHitTP: 1,
    scaleOutAvgR: 0.25,
    outcomeLabel: 'Win_1:1',
    maeR: 0.2,
    scaleOutClosed: true,
    scaleOutExitTimeMs: t0 + 120_000,
    scaleOutMaeR: 0.2,
    beOnlyHitTP: 1,
    beOnlyClosed: true,
    beOnlyExitTimeMs: t0 + 120_000,
    beOnlyMaeR: 0.2,
    tpTimes: [t0 + 60_000, 0, 0, 0],
    maeBeforeTp: [0, 0, 0, 0],
    stoppedOut: true,
  });
  const slModes = Object.fromEntries(
    STOP_LOSS_MODES_ORDER.map((m) => [m, mkOutcome(m)])
  ) as Record<StopLossMode, SingleSlModeOutcome>;
  const sampleSetup: SimulatedTradeSetup = {
    id: 's1',
    boxId: 'b1',
    boxName: 'Box 1',
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: t0 - 600_000,
    confirmTimeMs: t0 - 300_000,
    entryTimeMs: t0,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 5,
    spreadPips: 1,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: t0 + 60_000,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 1,
    isClosed: true,
    exitTimeMs: t0 + 120_000,
    realizedR: 1,
    scaleOutAvgR: 0.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: 'M5 Origin(H4) BU',
    slModes,
    color: '#38bdf8',
  };
  const sampleTrades = computePortfolioSimulation([sampleSetup], moneyCfg).evaluatedTrades;

  it('renders low, medium, and high risk cards with pct/usd unit toggles and uncapped dollar value', () => {
    const rules = loadAnalyzerRules();
    saveAnalyzerRules({
      ...rules,
      risk: {
        ...T,
        lowDdUnit: 'usd',
        lowMaxEquityDdMoney: 250,
        highMinWinRate: 35,
        highDdUnit: 'usd',
        highMaxEquityDdMoney: 600,
      },
    });
    const html = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: sampleTrades,
        moneyCfg,
        activeFilter: null,
        onApplyToDashboard: () => {},
        onNotify: () => {},
        subTab: 'settings',
      })
    );
    expect(html).toContain('کم‌ریسک');
    expect(html).toContain('ریسک متوسط');
    expect(html).toContain('پرریسک');
    expect(html).toContain('سقف افت ($)');
    expect(html).toContain('value="250"');
    expect(html).toContain('value="600"');
    expect(html).toContain('value="35"');
  });

  it('renders topProfit rows cleanly when riskClass is null (outside high-risk limits)', () => {
    const nullRiskProfile: OptimizerProfile = {
      rank: 1,
      goal: 'max_profit',
      compositeScore: 60,
      returnToDdRatio: 2,
      titleFa: 'test',
      subtitleFa: 'test',
      slMode: 'atr_buffer',
      slModeTitleFa: 'ATR',
      exitModel: 'scale_out_be',
      exitModelTitleFa: 'Scale',
      sessionId: 'all_24h',
      sessionTitleFa: 'کل روز',
      allowedTfs: ['M5'],
      allowedHours: [0, 1, 2],
      side: 'ALL',
      selectedZoneKeys: ['M5 Origin(H4) BU'],
      trades: 10,
      winRate: 25,
      profitFactor: 1.5,
      netProfit: 200,
      maxDdMoney: 300,
      maxDdPct: 30,
      maxEquityDdMoney: 350,
      maxEquityDdPct: 35,
      oosConsistent: true,
      last30Pf: 1.4,
      last30NetMoney: 80,
      last30Trades: 4,
      trainSplitActive: true,
      riskClass: null,
      activeWeeks: 4,
      profitableWeeks: 3,
      totalWeeks: 4,
      worstWeekMoney: -20,
      profitableWeeksPct: 75,
    };
    const html = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: sampleTrades,
        moneyCfg,
        activeFilter: null,
        onApplyToDashboard: () => {},
        onNotify: () => {},
        subTab: 'output',
        activeCategory: 'topProfit',
        categories: {
          low: [],
          medium: [],
          high: [],
          topProfit: [nullRiskProfile],
          totalWeeks: 4,
        },
      })
    );
    expect(html).toContain('M5');
    expect(html).toContain('$200');
  });

  it('commitAllRiskDrafts flushes all pending risk limit drafts cleanly and ignores invalid drafts', () => {
    const flushed = commitAllRiskDrafts(T, {
      lowMinWinRate: '72',
      medMaxEquityDdPct: '15',
      highMinActiveWeeks: '2',
      lowMaxEquityDdPct: 'invalid',
    });
    expect(flushed.lowMinWinRate).toBe(72);
    expect(flushed.medMaxEquityDdPct).toBe(15);
    expect(flushed.highMinActiveWeeks).toBe(2);
    expect(flushed.lowMaxEquityDdPct).toBe(T.lowMaxEquityDdPct);
  });

  it('shows Save & Apply button in risk threshold card and spinning computing indicator while analyzing', () => {
    const settingsHtml = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: sampleTrades,
        moneyCfg,
        activeFilter: null,
        onApplyToDashboard: () => {},
        onNotify: () => {},
        subTab: 'settings',
      })
    );
    expect(settingsHtml).toContain('ذخیره و بازمحاسبه');
    expect(settingsHtml).toContain('ذخیرهٔ خودکار فعال');

    const busyHtml = renderToStaticMarkup(
      React.createElement(BacktestAnalyzerView, {
        trades: sampleTrades,
        moneyCfg,
        activeFilter: null,
        onApplyToDashboard: () => {},
        onNotify: () => {},
        subTab: 'output',
        isCalculating: true,
      })
    );
    expect(busyHtml).toContain('در حال محاسبه...');
    expect(busyHtml).toContain('animate-spin');
  });
});
