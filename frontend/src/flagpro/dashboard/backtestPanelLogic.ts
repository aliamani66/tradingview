import { CoverageInfo, DataGap, findDataGaps, StoredRunSummary } from '../backtest/backtestApi';
import {
  BacktestEngineSettings,
  DEFAULT_ENGINE_SETTINGS,
  resolveEffectiveWorkers,
} from '../backtest/engineSettings';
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
const TWO_MONTHS_MS = 60 * DAY_MS;

export type RunRangePresetId = '3m' | '6m' | '1y' | '2y' | '3y' | 'all';

export const RUN_RANGE_PRESETS: Array<{ id: RunRangePresetId; labelFa: string; days: number | null }> = [
  { id: '3m', labelFa: '۳ ماه اخیر', days: 90 },
  { id: '6m', labelFa: '۶ ماه اخیر', days: 180 },
  { id: '1y', labelFa: '۱ سال اخیر', days: 365 },
  { id: '2y', labelFa: '۲ سال اخیر', days: 730 },
  { id: '3y', labelFa: '۳ سال اخیر', days: 1095 },
  { id: 'all', labelFa: 'کل بازهٔ موجود', days: null },
];

function computeValidCoverageBounds(
  cov: CoverageInfo,
): { minFromDayMs: number; toMs: number } | null {
  if (!cov || cov.bars <= 0 || cov.lastMs <= cov.firstMs) return null;
  const earliestFromMs = cov.firstMs + DEFAULT_WARMUP_MS;
  // `lastMs` is the last 1m bar start; data reaches `lastMs + 60_000`
  const latestToMs = cov.lastMs + 60_000 - DEFAULT_RUNOFF_MS;
  if (latestToMs - earliestFromMs < MIN_RUN_SPAN_MS) return null;

  // Align to whole UTC days (`00:00:00Z`) so `<input type="date">` round-trips cleanly
  const toMs = Math.floor(latestToMs / DAY_MS) * DAY_MS;
  const minFromDayMs = Math.ceil(earliestFromMs / DAY_MS) * DAY_MS;
  if (toMs - minFromDayMs < MIN_RUN_SPAN_MS) return null;
  return { minFromDayMs, toMs };
}

/**
 * Picks the latest up-to-2-month run range inside `cov` that leaves `DEFAULT_WARMUP_MS`
 * of stored data before `fromMs` and `DEFAULT_RUNOFF_MS` after `toMs`.
 * Returns `null` when coverage is shorter than `warmup + 1 week + runoff`.
 */
export function defaultRunRange(
  cov: CoverageInfo,
  _nowMs: number,
): { fromMs: number; toMs: number } | null {
  const bounds = computeValidCoverageBounds(cov);
  if (!bounds) return null;
  const { minFromDayMs, toMs } = bounds;
  const targetFrom = Math.max(minFromDayMs, toMs - TWO_MONTHS_MS);
  const fromMs = Math.ceil(targetFrom / DAY_MS) * DAY_MS;
  if (toMs - fromMs < MIN_RUN_SPAN_MS) return null;
  return { fromMs, toMs };
}

/**
 * Computes `[fromMs, toMs]` for a quick preset (`3m`, `6m`, `1y`, `2y`, `3y`, `all`) inside `cov`
 * while preserving warmup before `fromMs` and runoff after `toMs`. Returns `null` when available
 * runnable coverage is shorter than the preset (with a 7-day tolerance).
 */
export function presetRunRange(
  cov: CoverageInfo,
  presetId: RunRangePresetId,
): { fromMs: number; toMs: number } | null {
  const bounds = computeValidCoverageBounds(cov);
  if (!bounds) return null;
  const { minFromDayMs, toMs } = bounds;
  if (presetId === 'all') {
    return { fromMs: minFromDayMs, toMs };
  }
  const meta = RUN_RANGE_PRESETS.find((p) => p.id === presetId);
  const days = meta?.days ?? 60;
  const availSpan = toMs - minFromDayMs;
  if (availSpan < Math.max(MIN_RUN_SPAN_MS, (days - 7) * DAY_MS)) {
    return null;
  }
  const fromMs = Math.max(minFromDayMs, Math.ceil((toMs - days * DAY_MS) / DAY_MS) * DAY_MS);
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

export function isRunResumable(
  run: StoredRunSummary,
  activeRunIdInTab: string | null,
): boolean {
  if (!run.status || run.status === 'completed') return false;
  if (activeRunIdInTab && run.id === activeRunIdInTab) return false;
  return true;
}

export function stepAccuracyWarning(stepSec: number): string | null {
  if (stepSec !== 300) return null;
  return '⚠ با گام ۵ دقیقه، حذف یا تغییر اسم یک گره تا ۴ دقیقه دیر دیده می‌شود و معامله‌ها با بازار زنده یکی نیست؛ فقط برای تست سریع است. برای نتیجهٔ رسمی گام ۱ دقیقه را انتخاب کنید.';
}

export function formatRunProgressBadge(run: StoredRunSummary): string {
  if (!run.status || run.status === 'completed') return 'کامل';
  const span = Math.max(1, run.toMs - run.fromMs);
  const doneMs = Math.max(0, (run.completedUntilMs ?? run.fromMs) - run.fromMs);
  const pct = Math.max(0, Math.min(99, Math.round((doneMs / span) * 100)));
  const dateStr =
    run.completedUntilMs && run.completedUntilMs > 0
      ? new Date(run.completedUntilMs).toISOString().slice(0, 10)
      : '----/--/--';
  return `ناتمام · ${pct}% · ذخیره تا ${dateStr}`;
}

export function formatEngineSummaryLabel(
  settings: BacktestEngineSettings,
  coresOverride?: number,
): string {
  const workers = resolveEffectiveWorkers(settings, coresOverride);
  return `${workers} کارگر · ذخیره هر ${settings.chunkDays} روز`;
}

export function resetEngineSettingsToRecommended(): BacktestEngineSettings {
  return { ...DEFAULT_ENGINE_SETTINGS };
}
