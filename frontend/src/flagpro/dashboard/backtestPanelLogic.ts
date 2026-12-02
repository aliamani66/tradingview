import { CoverageInfo, DataGap, findDataGaps } from '../backtest/backtestApi';
import { HtfAlignment } from '../backtest/htfBuilder';
import { requiredDataRange } from '../backtest/runner';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { FlagProSettings } from '../types';

const DAY_MS = 86_400_000;
const MIN_RUN_SPAN_MS = 7 * DAY_MS;
const THREE_MONTHS_MS = 90 * DAY_MS;

/**
 * Picks the latest up-to-3-month run range inside `cov` that leaves `DEFAULT_WARMUP_MS`
 * of stored data before `fromMs` and `DEFAULT_RUNOFF_MS` after `toMs`.
 * Returns `null` when coverage is shorter than `warmup + 1 week + runoff`.
 */
export function defaultRunRange(
  cov: CoverageInfo,
  _nowMs: number,
): { fromMs: number; toMs: number } | null {
  if (!cov || cov.bars <= 0 || cov.lastMs <= cov.firstMs) return null;

  const earliestFromMs = cov.firstMs + DEFAULT_WARMUP_MS;
  // `lastMs` is the last 1m bar start; data reaches `lastMs + 60_000`
  const latestToMs = cov.lastMs + 60_000 - DEFAULT_RUNOFF_MS;

  if (latestToMs - earliestFromMs < MIN_RUN_SPAN_MS) {
    return null;
  }

  // Align to whole UTC days (`00:00:00Z`) so `<input type="date">` round-trips without slipping
  // before `earliestFromMs` or after `latestToMs`
  const toMs = Math.floor(latestToMs / DAY_MS) * DAY_MS;
  const minFromDayMs = Math.ceil(earliestFromMs / DAY_MS) * DAY_MS;
  const targetFrom = Math.max(minFromDayMs, toMs - THREE_MONTHS_MS);
  const fromMs = Math.ceil(targetFrom / DAY_MS) * DAY_MS;

  if (toMs - fromMs < MIN_RUN_SPAN_MS) return null;
  return { fromMs, toMs };
}

export type RunBlocker =
  | { kind: 'no_data' }
  | { kind: 'import_running' }
  | { kind: 'range_outside_data'; neededFromMs: number; neededToMs: number }
  | { kind: 'gaps'; gaps: DataGap[] };

export function checkRunnable(p: {
  cov: CoverageInfo;
  importRunning: boolean;
  spec: BacktestRunSpec;
  gapsAccepted: boolean;
}): RunBlocker | null {
  const { cov, importRunning, spec, gapsAccepted } = p;
  if (importRunning) {
    return { kind: 'import_running' };
  }
  if (!cov || cov.bars <= 0 || cov.lastMs <= 0) {
    return { kind: 'no_data' };
  }

  const req = requiredDataRange(spec);
  const storeEndExclusiveMs = cov.lastMs + 60_000;
  if (req.fromMs < cov.firstMs || req.toMs > storeEndExclusiveMs) {
    return {
      kind: 'range_outside_data',
      neededFromMs: req.fromMs,
      neededToMs: req.toMs,
    };
  }

  if (!gapsAccepted) {
    const gaps = findDataGaps(cov, req.fromMs, req.toMs);
    if (gaps.length > 0) {
      return { kind: 'gaps', gaps };
    }
  }

  return null;
}

export function buildRunSpec(p: {
  symbol: string;
  fromMs: number;
  toMs: number;
  stepSec: 60 | 300;
  spreadPips: number;
  htfAlignment: HtfAlignment;
  pointSize: number;
  digits: number;
  base: FlagProSettings;
}): BacktestRunSpec {
  return {
    id: `run_${p.symbol}_${p.fromMs}_${Date.now()}`,
    symbol: p.symbol,
    fromMs: p.fromMs,
    toMs: p.toMs,
    stepSec: p.stepSec,
    spreadPips: p.spreadPips,
    htfAlignment: p.htfAlignment,
    warmupMs: DEFAULT_WARMUP_MS,
    runoffMs: DEFAULT_RUNOFF_MS,
    pointSize: p.pointSize,
    digits: p.digits,
    settings: buildBacktestSettings(p.base),
  };
}

export function defaultInstrumentPrecision(symbol: string): {
  pointSize: number;
  digits: number;
} {
  const s = (symbol || '').toUpperCase();
  if (s.includes('XAU') || s.includes('XAG') || s.includes('BTC') || s.includes('ETH') || s.includes('US30') || s.includes('NAS') || s.includes('SPX')) {
    return { pointSize: 0.01, digits: 2 };
  }
  if (s.includes('JPY')) {
    return { pointSize: 0.001, digits: 3 };
  }
  return { pointSize: 0.00001, digits: 5 };
}
