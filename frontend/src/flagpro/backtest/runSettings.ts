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

/**
 * Deep copy of `base` with every display/selection switch set so the walk sees all timeframes and roles.
 * Structural settings (zigzag, IP/mouth/origin source, role toggles, overlap, extension, SL, filters) are untouched.
 * The zone lock is live-chart only, so it is cleared here and the analyzer always sees every zone;
 * its apply mode is set back to the default for the same reason.
 */
export function buildBacktestSettings(base: FlagProSettings): FlagProSettings {
  const s = structuredClone(base);
  for (const tf of TF_TOP_DOWN_ORDER) {
    const cfg = s.timeframes[tf];
    if (!cfg) continue;
    cfg.showBoxes = true;
    for (const role of Object.keys(cfg.visibleRoles) as (keyof typeof cfg.visibleRoles)[]) {
      cfg.visibleRoles[role] = true;
    }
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
