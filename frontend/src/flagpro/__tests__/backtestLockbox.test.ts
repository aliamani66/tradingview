import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_LOT_SIZE,
  DEFAULT_RISK_PER_TRADE_USD,
  DEFAULT_STARTING_BALANCE,
  DashboardMoneyConfig,
} from '../dashboard/analyticsEngine';
import { BacktestPanel } from '../dashboard/BacktestPanel';
import { DashboardValidationTab } from '../dashboard/DashboardValidationTab';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import {
  evaluateBasketOnLockbox,
  loadLockboxEnabled,
  LOCKBOX_TAIL_RATIO,
  LockboxUiReport,
  LS_BACKTEST_LOCKBOX_KEY,
  partitionBacktestLockboxPool,
  saveLockboxEnabled,
} from '../dashboard/validationLab';
import {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
  ZoneFilterFields,
  ZoneFilterRule,
} from '../types';

const DAY_MS = 86_400_000;
const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;

afterEach(() => {
  if (origLocalStorage === undefined) {
    delete (globalThis as Record<string, unknown>).localStorage;
  } else {
    (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  }
});

function makeSlOutcome(
  mode: StopLossMode,
  hitTP: number,
  isClosed: boolean,
  exitTimeMs: number
): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 50,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: hitTP > 0 ? 2010 : 1995,
    standardR: hitTP > 0 ? hitTP : isClosed ? -1 : 0,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: isClosed ? (hitTP > 0 ? hitTP * 0.5 : -1) : 0,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: exitTimeMs,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: exitTimeMs,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : isClosed ? 'Loss_SL' : 'Open_Trade',
    tpTimes: [exitTimeMs, exitTimeMs, exitTimeMs, exitTimeMs, exitTimeMs, exitTimeMs],
  };
}

function makeSetup(params: {
  id: string;
  entryTimeMs: number;
  tfTag?: string;
  nodeTypeKey?: string;
  isBuy?: boolean;
  perMode?: Partial<Record<StopLossMode, { hitTP: number; isClosed: boolean; exitTimeMs: number }>>;
}): SimulatedTradeSetup {
  const { id, entryTimeMs, tfTag = 'M5', nodeTypeKey = 'M5 ▲ Origin(H4)', isBuy = true, perMode = {} } = params;
  const modes: StopLossMode[] = ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'];
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of modes) {
    const spec = perMode[m] ?? { hitTP: 2, isClosed: true, exitTimeMs: entryTimeMs + 3_600_000 };
    slModes[m] = makeSlOutcome(m, spec.hitTP, spec.isClosed, spec.exitTimeMs);
  }
  return {
    id,
    boxId: `box_${id}`,
    boxName: `Box ${id}`,
    roleTag: isBuy ? 'Origin-BU' : 'Origin-BE',
    conciseRole: 'Origin',
    originSourceTfTag: 'H4',
    tf: tfTag === 'M15' ? '15m' : '5m',
    tfTag,
    isBuy,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.8,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: entryTimeMs + 1_800_000,
    tp2TimeMs: entryTimeMs + 3_600_000,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: entryTimeMs + 3_600_000,
    realizedR: 2,
    scaleOutAvgR: 1,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey,
    slModes,
    color: '#00e676',
  } as SimulatedTradeSetup;
}

const baseMoneyCfg: DashboardMoneyConfig = {
  startingBalance: DEFAULT_STARTING_BALANCE,
  lotSize: DEFAULT_LOT_SIZE,
  sizingMode: 'fixed_lot',
  riskPerTradeUsd: DEFAULT_RISK_PER_TRADE_USD,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  swapBuyPerLotPerNight: 0,
  swapSellPerLotPerNight: 0,
  exitModel: 'fixed_2r',
  slModeOverride: 'atr_buffer',
  minStopPips: 0,
};

describe('N-28 Final 20% Lockbox', () => {
  it('persists lockbox toggle in localStorage with default false', () => {
    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    expect(LOCKBOX_TAIL_RATIO).toBe(0.2);
    expect(loadLockboxEnabled(false)).toBe(false);
    saveLockboxEnabled(true);
    expect(store.get(LS_BACKTEST_LOCKBOX_KEY)).toBe('1');
    expect(loadLockboxEnabled(false)).toBe(true);
    saveLockboxEnabled(false);
    expect(loadLockboxEnabled(true)).toBe(false);
  });

  it('partitions 100-day pool cleanly at day 80 and purges day-78 boundary trade exiting on day 82', () => {
    const minTimeMs = Date.UTC(2026, 0, 1);
    const maxTimeMs = minTimeMs + 100 * DAY_MS;

    const devDay10 = makeSetup({ id: 'dev_10', entryTimeMs: minTimeMs + 10 * DAY_MS });
    const devDay79 = makeSetup({ id: 'dev_79', entryTimeMs: minTimeMs + 79 * DAY_MS });
    // Opens on day 78 and exits on day 82 only on box_percent -> must be purged across all models
    const leakDay78 = makeSetup({
      id: 'leak_78_82',
      entryTimeMs: minTimeMs + 78 * DAY_MS,
      perMode: {
        fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: minTimeMs + 78 * DAY_MS + 3_600_000 },
        atr_buffer: { hitTP: 2, isClosed: true, exitTimeMs: minTimeMs + 78 * DAY_MS + 3_600_000 },
        pure_atr: { hitTP: 2, isClosed: true, exitTimeMs: minTimeMs + 78 * DAY_MS + 3_600_000 },
        box_percent: { hitTP: 2, isClosed: true, exitTimeMs: minTimeMs + 82 * DAY_MS },
      },
    });
    const vaultDay80 = makeSetup({ id: 'vault_80', entryTimeMs: minTimeMs + 80 * DAY_MS });
    const vaultDay95 = makeSetup({ id: 'vault_95', entryTimeMs: minTimeMs + 95 * DAY_MS });
    const vaultDay100 = makeSetup({ id: 'vault_100', entryTimeMs: maxTimeMs });

    const part = partitionBacktestLockboxPool({
      pool: [devDay10, leakDay78, devDay79, vaultDay80, vaultDay95, vaultDay100],
      minTimeMs,
      maxTimeMs,
    });

    expect(part.cutoffMs).toBe(minTimeMs + 80 * DAY_MS);
    expect(part.purgedBoundaryCount).toBe(1);
    expect(part.devPool.map((t) => t.id)).toEqual(['dev_10', 'dev_79']);
    expect(part.vaultPool.map((t) => t.id)).toEqual(['vault_80', 'vault_95', 'vault_100']);
  });

  it('evaluates a 2-rule basket with per-rule models on vaultPool with whole-dollar formatting and returns null when empty', () => {
    const cutoffMs = Date.UTC(2026, 2, 22);
    const maxTimeMs = cutoffMs + 20 * DAY_MS;

    const tRule1Win = makeSetup({
      id: 'v1',
      entryTimeMs: cutoffMs + 2 * DAY_MS,
      tfTag: 'M5',
      nodeTypeKey: 'M5 ▲ Origin(H4)',
      perMode: {
        fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: cutoffMs + 2 * DAY_MS + 3_600_000 },
        atr_buffer: { hitTP: 0, isClosed: true, exitTimeMs: cutoffMs + 2 * DAY_MS + 3_600_000 },
      },
    });
    const tRule2Loss = makeSetup({
      id: 'v2',
      entryTimeMs: cutoffMs + 12 * DAY_MS,
      tfTag: 'M15',
      nodeTypeKey: 'M15 ▲ Flag',
      perMode: {
        fixed_pips: { hitTP: 2, isClosed: true, exitTimeMs: cutoffMs + 12 * DAY_MS + 3_600_000 },
        atr_buffer: { hitTP: 0, isClosed: true, exitTimeMs: cutoffMs + 12 * DAY_MS + 3_600_000 },
      },
    });
    const tUnmatched = makeSetup({
      id: 'v_skip',
      entryTimeMs: cutoffMs + 15 * DAY_MS,
      tfTag: 'H1',
      nodeTypeKey: 'H1 ▲ Swap1[Flag]',
    });

    const allHours = Array.from({ length: 24 }, (_, h) => h);
    const rules: ZoneFilterRule[] = [
      {
        id: 'r1',
        label: 'قانون ۱',
        allowedTfs: ['M5'],
        allowedHours: allHours,
        side: 'BUY',
        selectedZoneKeys: ['M5 ▲ Origin(H4)'],
        grouping: 'exact',
        slMode: 'fixed_pips',
        exitModel: 'fixed_2r',
      },
      {
        id: 'r2',
        label: 'قانون ۲',
        allowedTfs: ['M15'],
        allowedHours: allHours,
        side: 'BUY',
        selectedZoneKeys: ['M15 ▲ Flag'],
        grouping: 'exact',
        slMode: 'atr_buffer',
        exitModel: 'fixed_1r',
      },
    ];
    const zoneFilter: ZoneFilterFields = {
      allowedTfs: ['M5', 'M15'],
      allowedHours: allHours,
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H4)', 'M15 ▲ Flag'],
      grouping: 'exact',
      rules,
    };

    expect(
      evaluateBasketOnLockbox({
        vaultPool: [tRule1Win, tRule2Loss, tUnmatched],
        cutoffMs,
        maxTimeMs,
        moneyCfg: baseMoneyCfg,
        zoneFilter: null,
        usePerRuleModels: true,
      })
    ).toBeNull();

    const report = evaluateBasketOnLockbox({
      vaultPool: [tRule1Win, tRule2Loss, tUnmatched],
      cutoffMs,
      maxTimeMs,
      moneyCfg: baseMoneyCfg,
      zoneFilter,
      usePerRuleModels: true,
    });

    expect(report).not.toBeNull();
    expect(report!.evaluatedCount).toBe(2);
    expect(report!.winsCount).toBe(1);
    expect(report!.lossesCount).toBe(1);
    expect(report!.matchedIds).toEqual(['v1', 'v2']);
    expect(report!.netDollarsText).toBe('+$30');
    expect(report!.netDollarsText).not.toContain('.');
    expect(report!.netDollarsText).not.toBe('-$0');
    expect(report!.isPositive).toBe(true);
    expect(report!.monthlyBars.length).toBeGreaterThanOrEqual(1);
    expect(report!.monthlyBars.some((b) => b.state === 'pos')).toBe(true);
  });

  it('renders BacktestPanel lockbox card in run sub-tab only, with reveal result and modified-basket warning', () => {
    const sampleReport: LockboxUiReport = {
      cutoffMs: Date.UTC(2026, 2, 22),
      endMs: Date.UTC(2026, 3, 11),
      visibleTradesCount: 120,
      vaultRawCount: 35,
      purgedBoundaryCount: 4,
      evaluatedCount: 14,
      winsCount: 9,
      lossesCount: 5,
      wrPctText: '64.3٪',
      pfText: '2.15',
      netDollarsText: '+$240',
      maxDropPctText: '3.2٪',
      isPositive: true,
      monthlyBars: [
        { ym: '2026-03', dollarsText: '+$90', count: 6, state: 'pos' },
        { ym: '2026-04', dollarsText: '+$150', count: 8, state: 'pos' },
      ],
      matchedIds: ['v1', 'v2'],
    };
    const spanInfo = {
      minTimeMs: Date.UTC(2026, 0, 1),
      cutoffMs: Date.UTC(2026, 2, 22),
      maxTimeMs: Date.UTC(2026, 3, 11),
      devCount: 120,
      vaultCount: 35,
      purgedCount: 4,
    };

    const runHtmlBeforeReveal = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'XAUUSD',
        storedRuns: [],
        activeRunId: 'run_1',
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
        lockboxEnabled: true,
        activeRunSpanInfo: spanInfo,
        basketRuleCount: 2,
        lockboxRevealed: false,
      })
    );
    expect(runHtmlBeforeReveal).toContain('data-testid="backtest-lockbox-card"');
    expect(runHtmlBeforeReveal).toContain('باز کردن و تست نهایی سبد فعلی روی ۲۰٪ قفل‌شده');
    expect(runHtmlBeforeReveal).toContain('2026-03-22');

    const runHtmlAfterReveal = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'XAUUSD',
        storedRuns: [],
        activeRunId: 'run_1',
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
        lockboxEnabled: true,
        activeRunSpanInfo: spanInfo,
        basketRuleCount: 2,
        lockboxRevealed: true,
        basketModifiedAfterReveal: true,
        lockboxReport: sampleReport,
        onPreviewLockboxOnChart: () => {},
      })
    );
    expect(runHtmlAfterReveal).toContain('+$240');
    expect(runHtmlAfterReveal).toContain('64.3٪');
    expect(runHtmlAfterReveal).toContain('2.15');
    expect(runHtmlAfterReveal).toContain('دیدن معاملات ۲۰٪ روی چارت');
    expect(runHtmlAfterReveal).toContain('سبد پس از دیدن صندوق ۲۰٪ تغییر داده شده است');

    const dataTabHtml = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'XAUUSD',
        storedRuns: [],
        activeRunId: 'run_1',
        initialSubTab: 'data',
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
        lockboxEnabled: true,
        activeRunSpanInfo: spanInfo,
      })
    );
    expect(dataTabHtml).not.toContain('data-testid="backtest-lockbox-card"');
  });

  it('renders validation-lockbox-banner at top of DashboardValidationTab when lockbox is enabled', () => {
    const spanInfo = {
      minTimeMs: Date.UTC(2026, 0, 1),
      cutoffMs: Date.UTC(2026, 2, 22),
      maxTimeMs: Date.UTC(2026, 3, 11),
      devCount: 120,
      vaultCount: 35,
      purgedCount: 4,
    };
    const sampleReport: LockboxUiReport = {
      cutoffMs: spanInfo.cutoffMs,
      endMs: spanInfo.maxTimeMs,
      visibleTradesCount: 120,
      vaultRawCount: 35,
      purgedBoundaryCount: 4,
      evaluatedCount: 14,
      winsCount: 9,
      lossesCount: 5,
      wrPctText: '64.3٪',
      pfText: '2.15',
      netDollarsText: '+$240',
      maxDropPctText: '3.2٪',
      isPositive: true,
      monthlyBars: [{ ym: '2026-03', dollarsText: '+$240', count: 14, state: 'pos' }],
      matchedIds: ['v1'],
    };

    const hiddenHtml = renderToStaticMarkup(
      React.createElement(DashboardValidationTab, {
        pool: [],
        moneyCfg: baseMoneyCfg,
        excludeH4Plus: true,
        riskThresholds: DEFAULT_RISK_THRESHOLDS,
        onApplyStableBasket: () => {},
      })
    );
    expect(hiddenHtml).not.toContain('data-testid="validation-lockbox-banner"');

    const bannerHtml = renderToStaticMarkup(
      React.createElement(DashboardValidationTab, {
        pool: [],
        moneyCfg: baseMoneyCfg,
        excludeH4Plus: true,
        riskThresholds: DEFAULT_RISK_THRESHOLDS,
        basketRules: [
          {
            id: 'r1',
            allowedTfs: ['M5'],
            allowedHours: [8, 9],
            side: 'BUY',
            selectedZoneKeys: ['M5 ▲ Origin(H4)'],
            grouping: 'exact',
          },
        ],
        onApplyStableBasket: () => {},
        onPreviewTradesOnChart: () => {},
        lockboxEnabled: true,
        activeRunSpanInfo: spanInfo,
        lockboxRevealed: true,
        basketModifiedAfterReveal: true,
        lockboxReport: sampleReport,
      })
    );
    expect(bannerHtml).toContain('data-testid="validation-lockbox-banner"');
    expect(bannerHtml).toContain('۲۰٪ پایانی بک‌تست قفل و از این تب مخفی است');
    expect(bannerHtml).toContain('+$240');
    expect(bannerHtml).toContain('دیدن معاملات ۲۰٪ روی چارت');
    expect(bannerHtml).toContain('سبد پس از دیدن صندوق ۲۰٪ تغییر داده شده است');
  });
});
