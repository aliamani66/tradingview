import { BacktestTrade } from '../backtest/tradePass';
import {
  evaluateTradeWithExitModel,
  getActiveTpConfigForExitModel,
} from '../engine/exitModelEvaluator';
import {
  ExitStrategyModel,
  SimulatedTradeSetup,
  StopLossMode,
  TP_R_MULTIPLIERS,
} from '../types';

const HOUR_MS = 3_600_000;
const PADDING_MS = 12 * HOUR_MS;
const MAX_SPAN_MS = 14 * 86_400_000;

/**
 * Computes `[fromMs, toMs]` around the trade's box start and exit (+12h each side),
 * capped to a 14-day maximum span (including whole-hour rounding on the backend) while
 * keeping `trade.entryTimeMs` strictly inside the window.
 */
export function inspectWindowFor(trade: BacktestTrade): {
  fromMs: number;
  toMs: number;
} {
  const boxStart = trade.boxGeometry?.t1Ms || trade.boxStartTimeMs || trade.entryTimeMs;
  const rawExit =
    !trade.isOpen && trade.exitTimeMs && trade.exitTimeMs >= trade.entryTimeMs
      ? trade.exitTimeMs
      : trade.entryTimeMs;

  let fromMs = Math.min(boxStart, trade.entryTimeMs) - PADDING_MS;
  let toMs = Math.max(rawExit, trade.entryTimeMs) + PADDING_MS;

  // Keep room for backend whole-hour rounding (`floor(from)` .. `ceil(to)`) within 14 days
  const safeMaxSpan = MAX_SPAN_MS - 2 * HOUR_MS;
  if (toMs - fromMs > safeMaxSpan) {
    // Anchor around entryTimeMs: keep up to 3 days before entry (for box context) and rest after
    const preBudget = Math.min(3 * 86_400_000, Math.floor(safeMaxSpan / 2));
    fromMs = Math.max(fromMs, trade.entryTimeMs - preBudget);
    if (toMs - fromMs > safeMaxSpan) {
      toMs = fromMs + safeMaxSpan;
    }
    if (trade.entryTimeMs >= toMs) {
      toMs = trade.entryTimeMs + PADDING_MS;
      fromMs = toMs - safeMaxSpan;
    }
  }

  return { fromMs, toMs };
}

/**
 * Computes a bounded backend inspect-window `[fromMs, toMs]` (<= 14 days ending after the
 * newest trade exit) together with an anchor & focus timestamp for rendering all journal trades.
 */
export function journalInspectSpanFor(trades: readonly BacktestTrade[]): {
  fromMs: number;
  toMs: number;
  minEntryMs: number;
  maxExitMs: number;
  anchorTimeMs: number;
  focusEntryTimeMs: number;
} | null {
  if (!trades || trades.length === 0) return null;

  let earliestStart = Infinity;
  let minEntryMs = Infinity;
  let maxEntryMs = 0;
  let maxExitMs = 0;

  for (let i = 0; i < trades.length; i++) {
    const tr = trades[i];
    const startTs = tr.boxGeometry?.t1Ms || tr.boxStartTimeMs || tr.entryTimeMs;
    const endTs =
      !tr.isOpen && tr.exitTimeMs && tr.exitTimeMs >= tr.entryTimeMs
        ? tr.exitTimeMs
        : tr.entryTimeMs;
    if (startTs < earliestStart) earliestStart = startTs;
    if (tr.entryTimeMs < minEntryMs) minEntryMs = tr.entryTimeMs;
    if (tr.entryTimeMs > maxEntryMs) maxEntryMs = tr.entryTimeMs;
    if (endTs > maxExitMs) maxExitMs = endTs;
  }

  const safeMaxSpan = MAX_SPAN_MS - 2 * HOUR_MS;
  const toMs = maxExitMs + PADDING_MS;
  const fromMs = Math.max(earliestStart - PADDING_MS, toMs - safeMaxSpan);
  const anchorTimeMs =
    maxExitMs - minEntryMs <= 10 * 86_400_000
      ? Math.round((minEntryMs + maxExitMs) / 2)
      : maxEntryMs;

  return {
    fromMs,
    toMs,
    minEntryMs,
    maxExitMs,
    anchorTimeMs,
    focusEntryTimeMs: maxEntryMs,
  };
}

export function replayStartMs(trade: BacktestTrade): number {
  return trade.entryTimeMs - 60_000;
}

export interface InspectOverlayShape {
  box: {
    t1Ms: number;
    t2Ms: number;
    top: number;
    bottom: number;
    label: string;
    isBuy: boolean;
  };
  lines: Array<{
    kind: 'entry' | 'sl' | 'tp1' | 'tp2' | 'tp3' | 'tp4' | 'tp5' | 'tp6';
    price: number;
    hitTimeMs?: number;
  }>;
  entry: { timeMs: number; price: number };
  exit: { timeMs: number; price: number; reason: string; isWin: boolean } | null;
  activeTpLevels?: number[];
  maxTargetR?: number;
  matchedRuleLabel?: string;
  appliedSlMode?: StopLossMode;
  appliedExitModel?: ExitStrategyModel;
}

export interface BuildInspectOverlayOptions {
  exitModel?: ExitStrategyModel;
  slMode?: StopLossMode;
}

export function buildInspectOverlay(
  trade: BacktestTrade,
  opts?: BuildInspectOverlayOptions
): InspectOverlayShape {
  const tradeWithMeta = trade as BacktestTrade &
    Partial<SimulatedTradeSetup> & {
      inspectExitModel?: ExitStrategyModel;
      inspectSlMode?: StopLossMode;
    };
  const slMode: StopLossMode =
    opts?.slMode ?? tradeWithMeta.inspectSlMode ?? tradeWithMeta.appliedSlMode ?? 'atr_buffer';
  const exitModel: ExitStrategyModel | undefined =
    opts?.exitModel ?? tradeWithMeta.inspectExitModel ?? tradeWithMeta.appliedExitModel;
  const modeRes = trade.slModes?.[slMode];

  const slPrice = modeRes ? modeRes.slPrice : trade.slPrice;
  const risk = modeRes ? modeRes.riskPrice : trade.risk;
  const sign = trade.isBuy ? 1 : -1;
  const tp1 = modeRes ? trade.entryPrice + sign * risk * TP_R_MULTIPLIERS[0] : trade.tp1;
  const tp2 = modeRes ? trade.entryPrice + sign * risk * TP_R_MULTIPLIERS[1] : trade.tp2;
  const tp3 = modeRes ? trade.entryPrice + sign * risk * TP_R_MULTIPLIERS[2] : trade.tp3;
  const tp4 = modeRes ? trade.entryPrice + sign * risk * TP_R_MULTIPLIERS[3] : trade.tp4;
  const tp5 = modeRes
    ? trade.entryPrice + sign * risk * TP_R_MULTIPLIERS[4]
    : trade.tp5 ?? trade.entryPrice + sign * risk * TP_R_MULTIPLIERS[4];
  const tp6 = modeRes
    ? trade.entryPrice + sign * risk * TP_R_MULTIPLIERS[5]
    : trade.tp6 ?? trade.entryPrice + sign * risk * TP_R_MULTIPLIERS[5];
  const tps: [number, number, number, number, number, number] = [tp1, tp2, tp3, tp4, tp5, tp6];
  const tpTimes: [number, number, number, number, number, number] = [
    modeRes?.tpTimes?.[0] ?? trade.tp1TimeMs ?? 0,
    modeRes?.tpTimes?.[1] ?? trade.tp2TimeMs ?? 0,
    modeRes?.tpTimes?.[2] ?? trade.tp3TimeMs ?? 0,
    modeRes?.tpTimes?.[3] ?? trade.tp4TimeMs ?? 0,
    modeRes?.tpTimes?.[4] ?? trade.tp5TimeMs ?? 0,
    modeRes?.tpTimes?.[5] ?? trade.tp6TimeMs ?? 0,
  ];

  const geom = trade.boxGeometry ?? {
    t1Ms: trade.boxStartTimeMs,
    t2Ms: trade.entryTimeMs,
    top: Math.max(trade.entryPrice, slPrice),
    bottom: Math.min(trade.entryPrice, slPrice),
    confirmationTimeMs: trade.confirmTimeMs,
  };

  const effectiveExitModel: ExitStrategyModel = exitModel ?? 'scale_out_be';
  const tpConfig = getActiveTpConfigForExitModel(effectiveExitModel);

  let exit: InspectOverlayShape['exit'] = null;
  if (exitModel) {
    const ev = evaluateTradeWithExitModel(trade, slMode, exitModel);
    if (ev.isClosed && ev.exitTimeMs > 0 && ev.exitTimeMs >= trade.entryTimeMs) {
      exit = {
        timeMs: ev.exitTimeMs,
        price: ev.exitPrice,
        reason: ev.exitReason,
        isWin: ev.rResult >= 0,
      };
    }
  } else if (!trade.isOpen && trade.isClosed && trade.exitTimeMs > 0 && trade.exitTimeMs >= trade.entryTimeMs) {
    const activeSlMode = trade.slModes
      ? Object.values(trade.slModes).find(
          (m) => m && Math.abs(m.slPrice - trade.slPrice) < 1e-8,
        )
      : undefined;
    const exitPrice =
      tradeWithMeta.exitPrice ??
      activeSlMode?.exitPrice ??
      (trade.hitTP >= 1 && trade.hitTP <= 6 ? tps[trade.hitTP - 1] : slPrice);

    const netR = tradeWithMeta.rResult ?? trade.scaleOutAvgR;
    let reason = tradeWithMeta.exitReason || 'SL (-1R)';
    const isWin = trade.hitTP > 0 || netR > 0;
    if (!tradeWithMeta.exitReason) {
      if (trade.hitTP >= 6) {
        reason = `TP6 ✓ (+${netR}R)`;
      } else if (trade.hitTP > 0) {
        reason = `TP${trade.hitTP} ✓ → برگشت به SL/BE (+${netR}R)`;
      }
    }

    exit = {
      timeMs: trade.exitTimeMs,
      price: exitPrice,
      reason,
      isWin,
    };
  }

  return {
    box: {
      t1Ms: geom.t1Ms,
      t2Ms: Math.max(geom.t2Ms, trade.entryTimeMs),
      top: geom.top,
      bottom: geom.bottom,
      label: trade.nodeName || trade.nodeTypeKey || trade.roleTag,
      isBuy: trade.isBuy,
    },
    lines: [
      { kind: 'entry', price: trade.entryPrice },
      { kind: 'sl', price: slPrice },
      { kind: 'tp1', price: tp1, hitTimeMs: tpTimes[0] || 0 },
      { kind: 'tp2', price: tp2, hitTimeMs: tpTimes[1] || 0 },
      { kind: 'tp3', price: tp3, hitTimeMs: tpTimes[2] || 0 },
      { kind: 'tp4', price: tp4, hitTimeMs: tpTimes[3] || 0 },
      { kind: 'tp5', price: tp5, hitTimeMs: tpTimes[4] || 0 },
      { kind: 'tp6', price: tp6, hitTimeMs: tpTimes[5] || 0 },
    ],
    entry: {
      timeMs: trade.entryTimeMs,
      price: trade.entryPrice,
    },
    exit,
    activeTpLevels: tpConfig.activeTpLevels,
    maxTargetR: tpConfig.maxTargetR,
    matchedRuleLabel: tradeWithMeta.matchedRuleLabel,
    appliedSlMode: tradeWithMeta.appliedSlMode ?? (opts?.slMode ? slMode : undefined),
    appliedExitModel: exitModel,
  };
}
