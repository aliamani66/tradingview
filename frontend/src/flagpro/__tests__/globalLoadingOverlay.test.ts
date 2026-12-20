import { describe, it, expect, vi } from 'vitest';
import {
  pushBusyTask,
  updateBusyTask,
  removeBusyTask,
  getTopBusyTask,
  yieldForPaint,
  DashboardBusyTask,
} from '../dashboard/DashboardLoadingOverlay';
import {
  runValidationCheckupTask,
  runTruthScanWorkerTask,
} from '../dashboard/validationWorkerClient';
import { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import {
  DEFAULT_VALIDATION_LAB_CONFIG,
  FixedMarketFilter,
  DAY_MS,
} from '../dashboard/validationLab';

const rawDashSources = import.meta.glob('../dashboard/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const overlaySrc = rawDashSources['../dashboard/DashboardLoadingOverlay.tsx'] ?? '';
const appSrc = rawDashSources['../dashboard/FlagProDashboardApp.tsx'] ?? '';
const valTabSrc = rawDashSources['../dashboard/DashboardValidationTab.tsx'] ?? '';
const truthTabSrc = rawDashSources['../dashboard/DashboardTruthScanTab.tsx'] ?? '';
const inspectorSrc = rawDashSources['../dashboard/NodeInspectorModal.tsx'] ?? '';
const chartContainerModules = import.meta.glob('../../components/ChartContainer.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const chartContainerSrc = chartContainerModules['../../components/ChartContainer.tsx'] ?? '';

function makeMinimalSetup(id: string, dayOffset: number, hitTP = 2): SimulatedTradeSetup {
  const entryTimeMs = Date.UTC(2024, 0, 1) + dayOffset * DAY_MS;
  const exitTimeMs = entryTimeMs + 3_600_000;
  const modes: StopLossMode[] = ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'];
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of modes) {
    slModes[m] = {
      mode: m,
      slPrice: 1995,
      riskPrice: 5,
      riskPips: 50,
      hitTP,
      isClosed: true,
      exitTimeMs,
      exitPrice: 2000,
      standardR: hitTP > 0 ? hitTP : -1,
      scaleOutHitTP: hitTP,
      scaleOutAvgR: hitTP > 0 ? 1.25 : -1,
      scaleOutClosed: true,
      scaleOutExitTimeMs: exitTimeMs,
      beOnlyHitTP: hitTP,
      beOnlyClosed: true,
      beOnlyExitTimeMs: exitTimeMs,
      outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
      tpTimes: [exitTimeMs, exitTimeMs, 0, 0, 0, 0],
    } as SingleSlModeOutcome;
  }
  return {
    id,
    boxId: `box_${id}`,
    boxName: `Box ${id}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.5,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: 0,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP,
    isClosed: true,
    exitTimeMs,
    realizedR: hitTP > 0 ? 2 : -1,
    scaleOutAvgR: hitTP > 0 ? 1.25 : -1,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    color: '#26a69a',
    nodeTypeKey: 'M5 ▲ Origin(H4)',
    slModes,
  };
}

describe('DashboardLoadingOverlay busy task queue', () => {
  it('supports overlapping busy tasks without clearing overlay until the last finishes, clamping pct', () => {
    let queue: DashboardBusyTask[] = [];
    queue = pushBusyTask(queue, { id: 'db', titleFa: 'دریافت از دیتابیس' });
    expect(getTopBusyTask(queue)?.titleFa).toBe('دریافت از دیتابیس');

    queue = pushBusyTask(queue, {
      id: 'checkup',
      titleFa: 'چکاپ ۴گانه',
      detailFa: 'گام ۱',
      pct: 140,
    });
    expect(getTopBusyTask(queue)?.id).toBe('checkup');
    expect(getTopBusyTask(queue)?.pct).toBe(100);

    queue = updateBusyTask(queue, 'checkup', { pct: -15, detailFa: 'گام ۲' });
    expect(getTopBusyTask(queue)?.pct).toBe(0);
    expect(getTopBusyTask(queue)?.detailFa).toBe('گام ۲');

    queue = removeBusyTask(queue, 'checkup');
    expect(getTopBusyTask(queue)?.id).toBe('db');

    queue = removeBusyTask(queue, 'db');
    expect(getTopBusyTask(queue)).toBeNull();
  });

  it('yieldForPaint resolves asynchronously so browser paint commits before heavy work', async () => {
    let settled = false;
    const p = yieldForPaint().then(() => {
      settled = true;
    });
    expect(settled).toBe(false);
    await p;
    expect(settled).toBe(true);
  });

  it('renders a full-viewport blocking loading overlay (fixed inset-0) with spinner, progress, and cancel action', () => {
    expect(overlaySrc).toContain('fixed inset-0');
    expect(overlaySrc).toContain('animate-spin');
    expect(overlaySrc).toContain('DashboardBusyProvider');
    expect(overlaySrc).toContain('useDashboardBusy');
    expect(overlaySrc).toContain('لغو عملیات');
  });
});

describe('Off-thread worker client + universal overlay wiring across FlagPro UI', () => {
  it('runs checkup via validationWorkerClient with fallback & stage progress updates', async () => {
    const pool = Array.from({ length: 16 }, (_, i) =>
      makeMinimalSetup(`t_${i}`, i * 6, i % 4 === 0 ? 0 : 2)
    );
    const minTimeMs = Date.UTC(2024, 0, 1);
    const maxTimeMs = minTimeMs + 100 * DAY_MS;
    const moneyCfg: DashboardMoneyConfig = {
      startingBalance: 1000,
      lotSize: 0.06,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'scale_out_be',
      slModeOverride: 'fixed_pips',
    };
    const market: FixedMarketFilter = {
      allowedTfs: ['M5'],
      allowedHours: [],
      side: 'ALL',
      grouping: 'exact',
      slMode: 'fixed_pips',
      exitModel: 'scale_out_be',
    };
    const onProgress = vi.fn();

    const res = await runValidationCheckupTask(
      {
        pool,
        minTimeMs,
        maxTimeMs,
        market,
        moneyCfg,
        config: {
          ...DEFAULT_VALIDATION_LAB_CONFIG,
          trainDays: 30,
          stepDays: 15,
          kFolds: 4,
          minTrainTrades: 2,
          stableMinOosTrades: 2,
          maxStagnationDays: 0,
          stableMinProfitableMonthsPct: 0,
        },
        excludeH4Plus: true,
        riskThresholds: DEFAULT_RISK_THRESHOLDS,
        evalTarget: 'discover_stable',
        basketRules: [],
        maxAllowedDdPct: 10,
      },
      { onProgress }
    );

    expect(res.wf.status).toBe('ready');
    expect(res.cpcv.status).toBe('ready');
    expect(res.mc).toBeDefined();
    expect(res.regimes).toBeDefined();
    expect(onProgress.mock.calls.length).toBeGreaterThanOrEqual(4);

    const truthAudit = await runTruthScanWorkerTask({
      kind: 'truth_audit',
      pool,
      moneyCfg,
      minTimeMs,
      maxTimeMs,
      excludeH4Plus: true,
    });
    expect(truthAudit.kind).toBe('truth_audit');
  });

  it('wires global loading overlay in FlagProDashboardApp, DashboardValidationTab, DashboardTruthScanTab, NodeInspectorModal, and ChartContainer', () => {
    expect(overlaySrc).toContain('<DashboardLoadingOverlay');
    expect(appSrc).toContain('DashboardBusyProvider');
    expect(appSrc).toContain('useDashboardBusy');
    expect(appSrc).toContain('reloadFromDatabase');
    expect(valTabSrc).toContain('runValidationCheckupTask');
    expect(valTabSrc).toContain('useDashboardBusy');
    expect(truthTabSrc).toContain('runTruthScanWorkerTask');
    expect(truthTabSrc).toContain('useDashboardBusy');
    expect(inspectorSrc).toContain('yieldForPaint');
    expect(inspectorSrc).toContain('Loader2');
    expect(chartContainerSrc).toContain('isComputingFlagPro');
    expect(chartContainerSrc).toContain('isComputingByPane');
  });
});
