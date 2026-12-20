import { StoredRun, StoredRunSummary } from '../backtest/backtestApi';
import { BacktestTrade } from '../backtest/tradePass';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagProComputedSnapshot,
  FlagProSettings,
  SimulatedTradeSetup,
} from '../types';
import { summarizeTradeStats } from '../engine/tradeStatsSummary';
import { mergeLoadedSettings } from '../store/useFlagProStore';

export type DashboardSource =
  | { kind: 'live' }
  | { kind: 'run'; runId: string };

function fmtUtcDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '----/--/--';
  return new Date(ms).toISOString().slice(0, 10);
}

export interface LineageAvailabilityReport {
  totalCount: number;
  withLineageCount: number;
  missingLineageCount: number;
  allComplete: boolean;
  messageFa: string | null;
}

/**
 * Assess per-row structural lineage availability without trusting a run-level flag on mixed resumes.
 * Never fabricates missing parents for legacy records.
 */
export function assessLineageAvailability(
  trades: readonly SimulatedTradeSetup[]
): LineageAvailabilityReport {
  let withLineageCount = 0;
  let missingLineageCount = 0;
  for (const t of trades) {
    if (t.passport?.lineage && t.passport.lineage.version === 1) {
      withLineageCount += 1;
    } else {
      missingLineageCount += 1;
    }
  }
  const allComplete = trades.length > 0 && missingLineageCount === 0;
  return {
    totalCount: trades.length,
    withLineageCount,
    missingLineageCount,
    allComplete,
    messageFa:
      missingLineageCount > 0 ? 'برای این رابطه بک‌تست تازه بگیرید' : null,
  };
}

export function isBacktestSnapshot(s: FlagProComputedSnapshot | null): boolean {
  return s?.chartTf === 'backtest';
}

export function describeRun(r: StoredRunSummary): string {
  const stepLabel = r.stepSec === 300 ? '5m' : `${Math.max(1, Math.round(r.stepSec / 60))}m`;
  const countStr = Number(r.tradesCount || 0).toLocaleString('en-US');
  const isIncomplete = r.status !== undefined && r.status !== 'completed';
  const isPartialDone =
    r.status === 'completed' &&
    (r.meta?.partial === true ||
      Boolean(r.chunksTotal && r.chunksTotal > 0 && (r.chunksDone ?? 0) < r.chunksTotal));
  const endMs =
    isIncomplete && (r.completedUntilMs ?? 0) > r.fromMs ? r.completedUntilMs! : r.toMs;
  const suffix = isIncomplete ? ' · ناتمام' : isPartialDone ? ' · ناقص' : '';
  return `${r.symbol} · ${fmtUtcDate(r.fromMs)} → ${fmtUtcDate(endMs)} · ${stepLabel} · ${countStr} معامله${suffix}`;
}

function normalizeStoredTrade(raw: Partial<BacktestTrade>, idx: number): SimulatedTradeSetup & Partial<BacktestTrade> {
  const isClosed = Boolean(raw.isClosed);
  const isOpen = typeof raw.isOpen === 'boolean' ? raw.isOpen : !isClosed;
  const entryPrice = Number(raw.entryPrice ?? 0);
  const slPrice = Number(raw.slPrice ?? entryPrice);
  const risk = Number(raw.risk ?? Math.abs(entryPrice - slPrice));
  const isBuy = Boolean(raw.isBuy);

  return {
    id: raw.id || `bt_legacy_${idx}`,
    boxId: raw.boxId || raw.nodeKey || `box_${idx}`,
    boxName: raw.boxName || raw.nodeName || '',
    roleTag: raw.roleTag || raw.conciseRole || (isBuy ? 'Flag-BU' : 'Flag-BE'),
    conciseRole: raw.conciseRole || (isBuy ? 'Flag-BU' : 'Flag-BE'),
    originSourceTfTag: raw.originSourceTfTag || '',
    tf: raw.tf || '5m',
    tfTag: raw.tfTag || 'M5',
    isBuy,
    boxStartTimeMs: Number(raw.boxStartTimeMs ?? raw.boxGeometry?.t1Ms ?? 0),
    confirmTimeMs: Number(raw.confirmTimeMs ?? raw.boxGeometry?.confirmationTimeMs ?? 0),
    entryTimeMs: Number(raw.entryTimeMs ?? 0),
    waitBarsToEntry: Number(raw.waitBarsToEntry ?? 1),
    entryPrice,
    slPrice,
    risk,
    riskPips: Number(raw.riskPips ?? 0),
    spreadPips: Number(raw.spreadPips ?? 0),
    tp1: Number(raw.tp1 ?? (isBuy ? entryPrice + risk : entryPrice - risk)),
    tp2: Number(raw.tp2 ?? (isBuy ? entryPrice + risk * 2 : entryPrice - risk * 2)),
    tp3: Number(raw.tp3 ?? (isBuy ? entryPrice + risk * 3 : entryPrice - risk * 3)),
    tp4: Number(raw.tp4 ?? (isBuy ? entryPrice + risk * 4 : entryPrice - risk * 4)),
    tp5: Number(raw.tp5 ?? (isBuy ? entryPrice + risk * 6 : entryPrice - risk * 6)),
    tp6: Number(raw.tp6 ?? (isBuy ? entryPrice + risk * 10 : entryPrice - risk * 10)),
    tp1TimeMs: Number(raw.tp1TimeMs ?? 0),
    tp2TimeMs: Number(raw.tp2TimeMs ?? 0),
    tp3TimeMs: Number(raw.tp3TimeMs ?? 0),
    tp4TimeMs: Number(raw.tp4TimeMs ?? 0),
    tp5TimeMs: Number(raw.tp5TimeMs ?? 0),
    tp6TimeMs: Number(raw.tp6TimeMs ?? 0),
    mfeR: raw.mfeR !== undefined ? Number(raw.mfeR) : undefined,
    mfeTimeMs: raw.mfeTimeMs !== undefined ? Number(raw.mfeTimeMs) : undefined,
    hitTP: Number(raw.hitTP ?? 0),
    isClosed,
    exitTimeMs: Number(raw.exitTimeMs ?? 0),
    realizedR: Number(raw.realizedR ?? 0),
    scaleOutAvgR: Number(raw.scaleOutAvgR ?? 0),
    smartScore: Number(raw.smartScore ?? 0),
    isGoldenKing: Boolean(raw.isGoldenKing),
    rejectedByChartFilter: raw.rejectedByChartFilter ?? null,
    passesRoleFilter: raw.passesRoleFilter !== false,
    nodeName: raw.nodeName,
    nodeTypeKey: raw.nodeTypeKey,
    identity: raw.identity,
    // Keep `slModes` undefined when absent on older stored records so `buildFourSlModeBattle` skips them cleanly
    slModes: raw.slModes as SimulatedTradeSetup['slModes'],
    passport: raw.passport,
    entryContext: raw.entryContext,
    ...(raw.atrInsufficient !== undefined ? { atrInsufficient: Boolean(raw.atrInsufficient) } : {}),
    color: raw.color || (isBuy ? '#00e676' : '#ff5252'),
    nodeKey: raw.nodeKey,
    labelFirstSeenMs: raw.labelFirstSeenMs,
    isOpen,
    dpBreakDir: raw.dpBreakDir ?? null,
    mouthBreakDir: raw.mouthBreakDir ?? null,
    mouthParentTfTag: raw.mouthParentTfTag ?? '',
    boxGeometry: raw.boxGeometry,
  };
}

export function runToSnapshot(run: StoredRun): FlagProComputedSnapshot {
  const meta = (run.meta || {}) as Record<string, unknown>;
  const digits = typeof meta.digits === 'number' ? meta.digits : 2;
  const pointSize = typeof meta.pointSize === 'number' && meta.pointSize > 0 ? meta.pointSize : 0.01;
  const pipSize =
    typeof meta.pipSize === 'number' && meta.pipSize > 0
      ? meta.pipSize
      : digits === 2 || digits === 3 || digits === 5
      ? pointSize * 10
      : pointSize;

  const activeSettings: FlagProSettings = meta.settings
    ? mergeLoadedSettings(meta.settings)
    : structuredClone(DEFAULT_FLAGPRO_SETTINGS);

  const allEvaluatedTrades = (Array.isArray(run.trades) ? run.trades : []).map((t, idx) =>
    normalizeStoredTrade(t, idx),
  );
  const trades = allEvaluatedTrades.filter((t) => !t.rejectedByChartFilter);

  // One shared rule with the live chart (M-01 / M-02). `isOpen` is `!isClosed` for stored trades, so `isClosed` is the single test.
  const tradeStats = summarizeTradeStats(trades);

  const effectiveMaxTimeMs =
    run.status !== undefined &&
    run.status !== 'completed' &&
    (run.completedUntilMs ?? 0) > run.fromMs
      ? run.completedUntilMs!
      : run.toMs;

  return {
    symbol: run.symbol,
    chartTf: 'backtest',
    digits,
    pointSize,
    pipSize,
    computedAtMs: run.createdAtMs || Date.now(),
    minTimeMs: run.fromMs,
    maxTimeMs: effectiveMaxTimeMs,
    chartZigZag: [],
    boxes: [],
    visibleBoxes: [],
    independentPivots: [],
    rsLines: [],
    trades,
    allEvaluatedTrades,
    activeSettings,
    stats: {
      totalBoxes: 0,
      visibleBoxes: 0,
      lockedIndepPivots: 0,
      ...tradeStats,
    },
  };
}
