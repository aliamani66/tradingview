import { BacktestTrade } from '../backtest/tradePass';
import {
  ExitStrategyModel,
  FIXED_EXIT_CONFIGS,
  resolveEffectiveRForExitModel,
} from '../dashboard/analyticsEngine';
import { StopLossMode, TP_R_MULTIPLIERS } from '../types';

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
    !trade.isOpen && trade.exitTimeMs && trade.exitTimeMs > trade.entryTimeMs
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
}

export interface BuildInspectOverlayOptions {
  exitModel?: ExitStrategyModel;
  slMode?: StopLossMode;
}

export function buildInspectOverlay(
  trade: BacktestTrade,
  opts?: BuildInspectOverlayOptions
): InspectOverlayShape {
  const tradeWithMeta = trade as BacktestTrade & {
    inspectExitModel?: ExitStrategyModel;
    inspectSlMode?: StopLossMode;
  };
  const slMode: StopLossMode =
    opts?.slMode ?? tradeWithMeta.inspectSlMode ?? 'atr_buffer';
  const exitModel: ExitStrategyModel | undefined =
    opts?.exitModel ?? tradeWithMeta.inspectExitModel;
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

  let exit: InspectOverlayShape['exit'] = null;
  if (exitModel) {
    const resolved = resolveEffectiveRForExitModel(trade, exitModel, slMode);
    if (!trade.isOpen && resolved.effectiveIsClosed && resolved.effectiveExitTimeMs > 0) {
      let exitPrice = slPrice;
      let reason = 'SL (-1R)';
      const isWin = resolved.effectiveR >= 0;
      const fixedCfg = FIXED_EXIT_CONFIGS[exitModel];

      if (resolved.effectiveR < 0) {
        exitPrice = slPrice;
        reason = 'SL (-1R)';
      } else if (fixedCfg) {
        const lvl = fixedCfg.targetLevel;
        exitPrice = tps[lvl - 1] ?? slPrice;
        reason = `TP${lvl} ✓ (+${resolved.effectiveR}R)`;
      } else if (resolved.outcomeLabel === 'BreakEven_TP1') {
        exitPrice = trade.entryPrice;
        reason = 'TP1 ✓ → برگشت به BE (+0R)';
      } else if (resolved.outcomeLabel.startsWith('Win_1:')) {
        const lvl = Math.max(1, Math.min(6, resolved.hitTP));
        exitPrice = tps[lvl - 1] ?? slPrice;
        reason = `TP${lvl} ✓ (+${resolved.effectiveR}R)`;
      } else if (resolved.hitTP > 0) {
        exitPrice = trade.entryPrice;
        reason = `TP${resolved.hitTP} ✓ → برگشت به SL/BE (+${resolved.effectiveR}R)`;
      }

      exit = {
        timeMs: resolved.effectiveExitTimeMs,
        price: exitPrice,
        reason,
        isWin,
      };
    }
  } else if (!trade.isOpen && trade.isClosed && trade.exitTimeMs > 0) {
    const activeSlMode = trade.slModes
      ? Object.values(trade.slModes).find(
          (m) => m && Math.abs(m.slPrice - trade.slPrice) < 1e-8,
        )
      : undefined;
    const exitPrice =
      activeSlMode?.exitPrice ??
      (trade.hitTP >= 1 && trade.hitTP <= 6 ? tps[trade.hitTP - 1] : slPrice);

    let reason = 'SL (-1R)';
    const isWin = trade.hitTP > 0 || trade.scaleOutAvgR > 0;
    if (trade.hitTP >= 6) {
      reason = `TP6 ✓ (+${trade.scaleOutAvgR}R)`;
    } else if (trade.hitTP > 0) {
      reason = `TP${trade.hitTP} ✓ → برگشت به SL/BE (+${trade.scaleOutAvgR}R)`;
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
  };
}
