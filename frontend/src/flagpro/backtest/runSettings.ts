import { FlagProSettings, TF_TOP_DOWN_ORDER } from '../types';
import type { HtfAlignment } from './htfBuilder';

export const DEFAULT_WARMUP_MS = 8 * 7 * 86_400_000;
export const DEFAULT_RUNOFF_MS = 5 * 86_400_000;
// E-09: extra 1m history loaded once at run start, used ONLY to seed the HTF
// candles (weekly/daily pivots at the very start) — never walked step-by-step.
export const DEFAULT_HTF_HISTORY_MS = 365 * 86_400_000;

export interface BacktestRunSpec {
  id: string;
  symbol: string;
  fromMs: number;
  toMs: number; // entries are taken in [fromMs, toMs)
  stepSec: 60 | 300;
  spreadPips: number;
  htfAlignment: HtfAlignment;
  warmupMs: number;
  runoffMs: number; // data needed after toMs for exits
  pointSize: number;
  digits: number;
  settings: FlagProSettings; // already passed through buildBacktestSettings
}

export interface BuildBacktestSettingsOptions {
  /** Backtest step / base timeframe: 300 = 5m+ mode (1m completely excluded). */
  stepSec?: 60 | 300;
  /** When true, preserve each timeframe's `showBoxes` toggle from `base` (respecting UI settings). */
  respectTimeframeToggles?: boolean;
}

/**
 * Deep copy of `base` prepared for the deterministic backtest engine.
 * Structural settings (zigzag, IP/mouth/origin source, overlap, extension, SL, filters) are preserved.
 * By default turns every timeframe on; when `respectTimeframeToggles` is set, keeps UI timeframe checks
 * and when `stepSec === 300`, completely disables `1m` (5m+ mode).
 */
export function buildBacktestSettings(
  base: FlagProSettings,
  options?: BuildBacktestSettingsOptions,
): FlagProSettings {
  const s = structuredClone(base);
  const respectToggles = Boolean(options?.respectTimeframeToggles);
  const isFiveMinMode =
    options?.stepSec !== undefined ? options.stepSec === 300 : s.entryTimeframe === '5m';
  s.entryTimeframe = isFiveMinMode ? '5m' : '1m';
  for (const tf of TF_TOP_DOWN_ORDER) {
    const cfg = s.timeframes[tf];
    if (!cfg) continue;
    if (!respectToggles) {
      cfg.showBoxes = true;
    }
    if (isFiveMinMode && cfg.originIpSource === '1m') {
      cfg.originIpSource = 'auto_htf';
    }
    for (const role of Object.keys(cfg.visibleRoles) as (keyof typeof cfg.visibleRoles)[]) {
      cfg.visibleRoles[role] = true;
    }
  }
  if (isFiveMinMode && s.timeframes['1m']) {
    s.timeframes['1m'].showBoxes = false;
    s.timeframes['1m'].useAsIndepPivot = false;
    s.timeframes['1m'].showMouth = false;
  }
  s.tradeMacroTFs = true;
  s.historyDaysBack = 0;
  s.boxDisplayFilter = 'all';
  s.smartDisplayMode = false;
  s.enableProximityRadar = false;
  s.enableReactionRadar = false;
  s.autoRevealM1Reactions = false;
  s.showIndepPivotSourceNodes = false;
  s.enableTradeSimulation = true;
  s.minStopPips = 0;
  s.zoneLock = null;
  // Live-chart trade-ledger choice; fixed so a stored run never depends on it
  s.zoneLockApplyMode = 'reset';
  return s;
}
