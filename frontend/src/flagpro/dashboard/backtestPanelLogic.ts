import {
  BacktestPresetRecord,
  CoverageInfo,
  DataGap,
  findDataGaps,
  SaveBacktestPresetInput,
  StoredRunSummary,
} from '../backtest/backtestApi';
import { mergeLoadedSettings } from '../store/useFlagProStore';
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
import { FlagProSettings, FlagProTimeframe, TF_TOP_DOWN_ORDER } from '../types';

export const LS_BACKTEST_SETTINGS_KEY = 'flagpro_backtest_settings_v1';

export interface BacktestTfToggle {
  showBoxes: boolean;
  useAsIndepPivot: boolean;
  showMouth: boolean;
}

export interface BacktestTimeframeConfig {
  tfs: Record<FlagProTimeframe, BacktestTfToggle>;
  savedM1?: BacktestTfToggle;
  stepSec?: 60 | 300;
}

export function deriveStepSecFromTimeframeConfig(cfg: BacktestTimeframeConfig): 60 | 300 {
  return cfg.tfs['1m']?.showBoxes ? 60 : 300;
}

export function toggleBacktestTimeframeField(
  cfg: BacktestTimeframeConfig,
  tf: FlagProTimeframe,
  field: keyof BacktestTfToggle,
): BacktestTimeframeConfig {
  const cur = cfg.tfs[tf];
  let nextSlot: BacktestTfToggle = { ...cur, [field]: !cur[field] };
  if (tf === '1m') {
    const nextVal = !cur[field];
    if (field === 'showBoxes' && !nextVal) {
      nextSlot = { showBoxes: false, useAsIndepPivot: false, showMouth: false };
    } else if ((field === 'useAsIndepPivot' || field === 'showMouth') && nextVal && !cur.showBoxes) {
      nextSlot = { ...cur, [field]: true, showBoxes: true };
    }
  }
  const nextTfs = { ...cfg.tfs, [tf]: nextSlot };
  return {
    ...cfg,
    tfs: nextTfs,
    stepSec: deriveStepSecFromTimeframeConfig({ tfs: nextTfs }),
  };
}

export function defaultBacktestTimeframeConfig(
  base?: FlagProSettings,
  stepSec?: 60 | 300,
): BacktestTimeframeConfig {
  const effStep: 60 | 300 = stepSec ?? 60;
  const tfs = {} as Record<FlagProTimeframe, BacktestTfToggle>;
  for (const tf of TF_TOP_DOWN_ORDER) {
    const src = base?.timeframes[tf];
    tfs[tf] = {
      showBoxes: true,
      useAsIndepPivot: src ? Boolean(src.useAsIndepPivot) : tf !== '1m',
      showMouth: src ? Boolean(src.showMouth) : tf !== '1m',
    };
  }
  const cfg: BacktestTimeframeConfig = { tfs, stepSec: effStep };
  return effStep === 300 ? applyStepSecToTimeframeConfig(cfg, 300) : cfg;
}

export function applyStepSecToTimeframeConfig(
  cfg: BacktestTimeframeConfig,
  nextStepSec: 60 | 300,
): BacktestTimeframeConfig {
  const nextTfs = { ...cfg.tfs };
  if (nextStepSec === 300) {
    const curM1 = cfg.tfs['1m'];
    const m1HasAny = Boolean(curM1?.showBoxes || curM1?.useAsIndepPivot || curM1?.showMouth);
    const savedM1 = m1HasAny
      ? { ...curM1 }
      : cfg.savedM1 ?? { showBoxes: true, useAsIndepPivot: false, showMouth: false };
    nextTfs['1m'] = { showBoxes: false, useAsIndepPivot: false, showMouth: false };
    return { tfs: nextTfs, savedM1, stepSec: 300 };
  }
  const restored = cfg.savedM1 ?? curOrDefaultM1(cfg.tfs['1m']);
  nextTfs['1m'] = { ...restored };
  return { tfs: nextTfs, savedM1: cfg.savedM1, stepSec: 60 };
}

function curOrDefaultM1(cur?: BacktestTfToggle): BacktestTfToggle {
  if (cur && (cur.showBoxes || cur.useAsIndepPivot || cur.showMouth)) {
    return { ...cur };
  }
  return { showBoxes: true, useAsIndepPivot: false, showMouth: false };
}

export function loadBacktestTimeframeConfig(
  base?: FlagProSettings,
  stepSec?: 60 | 300,
): BacktestTimeframeConfig {
  const def = defaultBacktestTimeframeConfig(base, 60);
  try {
    const raw =
      typeof localStorage !== 'undefined' ? localStorage.getItem(LS_BACKTEST_SETTINGS_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BacktestTimeframeConfig>;
      if (parsed && parsed.tfs && typeof parsed.tfs === 'object') {
        const merged = { ...def.tfs };
        for (const tf of TF_TOP_DOWN_ORDER) {
          const item = parsed.tfs[tf];
          if (item && typeof item === 'object') {
            merged[tf] = {
              showBoxes: Boolean(item.showBoxes),
              useAsIndepPivot: Boolean(item.useAsIndepPivot),
              showMouth: Boolean(item.showMouth),
            };
          }
        }
        const derivedStep = deriveStepSecFromTimeframeConfig({ tfs: merged });
        const cfg: BacktestTimeframeConfig = {
          tfs: merged,
          ...(parsed.savedM1 ? { savedM1: { ...parsed.savedM1 } } : {}),
          stepSec: stepSec ?? derivedStep,
        };
        return stepSec === 300 ? applyStepSecToTimeframeConfig(cfg, 300) : cfg;
      }
    }
  } catch {}
  return stepSec === 300 ? applyStepSecToTimeframeConfig(def, 300) : def;
}

export function saveBacktestTimeframeConfig(cfg: BacktestTimeframeConfig): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LS_BACKTEST_SETTINGS_KEY, JSON.stringify(cfg));
    }
  } catch {}
}

export function applyBacktestTimeframeConfigToSettings(
  base: FlagProSettings,
  cfg: BacktestTimeframeConfig,
  stepSec?: 60 | 300,
): FlagProSettings {
  const effStep = stepSec ?? deriveStepSecFromTimeframeConfig(cfg);
  const next = structuredClone(base);
  next.entryTimeframe = effStep === 300 ? '5m' : '1m';
  for (const tf of TF_TOP_DOWN_ORDER) {
    const slot = next.timeframes[tf];
    const override = cfg.tfs[tf];
    if (!slot || !override) continue;
    slot.showBoxes = override.showBoxes;
    slot.useAsIndepPivot = override.useAsIndepPivot;
    slot.showMouth = override.showMouth;
    if (effStep === 300 && slot.originIpSource === '1m') {
      slot.originIpSource = 'auto_htf';
    }
  }
  if (effStep === 300 && next.timeframes['1m']) {
    next.timeframes['1m'].showBoxes = false;
    next.timeframes['1m'].useAsIndepPivot = false;
    next.timeframes['1m'].showMouth = false;
  }
  return next;
}

export function resolveRequestedSymbolOnRunLoad(
  urlSymbol: string,
  runSymbol: string,
): { useLiveForSymbol: string | null } {
  const req = (urlSymbol || '').trim();
  const actual = (runSymbol || '').trim();
  if (req && actual && req.toUpperCase() !== actual.toUpperCase()) {
    return { useLiveForSymbol: req };
  }
  return { useLiveForSymbol: null };
}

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
  respectTimeframeToggles?: boolean;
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
    settings: buildBacktestSettings(p.base, {
      stepSec: p.stepSec,
      respectTimeframeToggles: p.respectTimeframeToggles,
    }),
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

/**
 * Resolves precision for `symbol`, only trusting `knownPointSize`/`knownDigits` when their
 * owner symbol actually matches `symbol` so an old snapshot never leaks onto a newly chosen symbol.
 */
export function resolveInstrumentPrecision(params: {
  symbol: string;
  defaultSymbol?: string;
  knownSymbol?: string;
  knownPointSize?: number;
  knownDigits?: number;
}): { pointSize: number; digits: number } {
  const sym = (params.symbol || '').trim().toUpperCase();
  const ownerSym = (params.knownSymbol ?? params.defaultSymbol ?? '').trim().toUpperCase();
  const fallback = defaultInstrumentPrecision(sym);
  if (sym && ownerSym && ownerSym === sym && params.knownPointSize && params.knownPointSize > 0) {
    return {
      pointSize: params.knownPointSize,
      digits: typeof params.knownDigits === 'number' ? params.knownDigits : fallback.digits,
    };
  }
  return fallback;
}

export function isRunResumable(
  run: StoredRunSummary,
  activeRunIdInTab: string | null,
): boolean {
  if (!run.status || run.status === 'completed') return false;
  if (activeRunIdInTab && run.id === activeRunIdInTab) return false;
  return true;
}

/**
 * Ensures resuming a stored run always uses its persisted `chunkDays` even if the user
 * subsequently changed `chunkDays` in UI settings (preventing K-03 mismatch errors).
 */
export function resolveResumeEngineSettings(
  uiSettings: BacktestEngineSettings,
  resumeRun?: StoredRunSummary,
): BacktestEngineSettings {
  if (!resumeRun) return uiSettings;
  const meta = (resumeRun.meta || {}) as Record<string, unknown>;
  const storedChunkDays = Number(meta.chunkDays ?? resumeRun.chunkDays ?? 0);
  if (Number.isFinite(storedChunkDays) && storedChunkDays >= 1) {
    return { ...uiSettings, chunkDays: Math.round(storedChunkDays) };
  }
  return uiSettings;
}

export function findExternalRunningJobs(
  runs: StoredRunSummary[],
  activeRunIdInTab: string | null,
): StoredRunSummary[] {
  return runs.filter(
    (r) => r.status === 'running' && (!activeRunIdInTab || r.id !== activeRunIdInTab),
  );
}

export function shouldPollStoredRuns(
  activeTab: string,
  runs: StoredRunSummary[],
  activeRunIdInTab: string | null,
): boolean {
  if (activeTab === 'backtest') return true;
  return findExternalRunningJobs(runs, activeRunIdInTab).length > 0;
}

export function formatExternalRunSummary(run: StoredRunSummary): string {
  const span = Math.max(1, run.toMs - run.fromMs);
  const doneMs = Math.max(0, (run.completedUntilMs ?? run.fromMs) - run.fromMs);
  const pct = Math.max(0, Math.min(99, Math.round((doneMs / span) * 100)));
  const chunks =
    run.chunksTotal && run.chunksTotal > 0
      ? `تکه ${run.chunksDone ?? 0}/${run.chunksTotal}`
      : `${pct}%`;
  const trades = run.tradesCount.toLocaleString('en-US');
  return `در حال اجرا در پس‌زمینه: ${run.symbol} · ${chunks} (${pct}%) · ${trades} معامله`;
}

export function stepAccuracyWarning(stepSec: number): string | null {
  if (stepSec !== 300) return null;
  return 'حالت ۵m به بالا (بدون ۱ دقیقه): ساختار، ورود و SL/TP فقط روی کندل‌های ۵ دقیقه شبیه‌سازی می‌شوند.';
}

export function isPartialCompletedRun(run: StoredRunSummary): boolean {
  if (run.status !== 'completed') return false;
  if (run.meta?.partial === true) return true;
  return Boolean(run.chunksTotal && run.chunksTotal > 0 && (run.chunksDone ?? 0) < run.chunksTotal);
}

export function formatRunProgressBadge(run: StoredRunSummary): string {
  if (!run.status || run.status === 'completed') {
    if (isPartialCompletedRun(run)) {
      const endMs = run.completedUntilMs && run.completedUntilMs > 0 ? run.completedUntilMs : run.toMs;
      const dateStr = endMs > 0 ? new Date(endMs).toISOString().slice(0, 10) : '----/--/--';
      return `ناقص · تکمیل تا ${dateStr}`;
    }
    return 'کامل';
  }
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
  const modeTag = settings.workerMode === 'smart_auto' ? ' هوشمند' : '';
  return `${workers} کارگر${modeTag} · ذخیره هر ${settings.chunkDays} روز`;
}

export function resetEngineSettingsToRecommended(): BacktestEngineSettings {
  return { ...DEFAULT_ENGINE_SETTINGS };
}

export interface BacktestPresetConfig {
  settings: FlagProSettings;
  btTfConfig: BacktestTimeframeConfig;
  runFromDate?: string;
  runToDate?: string;
}

export interface TypedSaveBacktestPresetInput extends Omit<SaveBacktestPresetInput, 'config'> {
  config: BacktestPresetConfig & Record<string, unknown>;
}

export function buildPresetPayloadFromState(p: {
  id?: string;
  name: string;
  description?: string;
  symbol?: string;
  spreadPips: number;
  htfAlignment: HtfAlignment;
  btTfConfig: BacktestTimeframeConfig;
  baseSettings: FlagProSettings;
  runFromDate?: string;
  runToDate?: string;
}): TypedSaveBacktestPresetInput {
  const cleanName = (p.name || '').trim();
  if (!cleanName) {
    throw new Error('نام پریست نباید خالی باشد.');
  }
  const stepSec = deriveStepSecFromTimeframeConfig(p.btTfConfig);
  const appliedSettings = applyBacktestTimeframeConfigToSettings(
    p.baseSettings,
    p.btTfConfig,
    stepSec,
  );
  const cleanFrom = (p.runFromDate || '').trim();
  const cleanTo = (p.runToDate || '').trim();
  return {
    ...(p.id ? { id: p.id } : {}),
    name: cleanName,
    description: (p.description || '').trim(),
    symbol: (p.symbol || '').trim().toUpperCase(),
    step_sec: stepSec,
    spread_pips: Math.max(0, Number(p.spreadPips) || 0),
    htf_alignment: p.htfAlignment,
    config: {
      settings: appliedSettings,
      btTfConfig: structuredClone(p.btTfConfig),
      ...(cleanFrom ? { runFromDate: cleanFrom } : {}),
      ...(cleanTo ? { runToDate: cleanTo } : {}),
    },
  };
}

export function extractPresetSettingsForApply(preset: BacktestPresetRecord): {
  baseSettings: FlagProSettings;
  btTfConfig: BacktestTimeframeConfig;
  stepSec: 60 | 300;
  spreadPips: number;
  htfAlignment: HtfAlignment;
  symbol: string;
  runFromDate: string;
  runToDate: string;
} {
  const rawCfg = (preset.config || {}) as Partial<BacktestPresetConfig>;
  const mergedBase = mergeLoadedSettings(rawCfg.settings ?? {});
  const rawBt = rawCfg.btTfConfig;
  let btTfConfig: BacktestTimeframeConfig;
  if (rawBt && rawBt.tfs && typeof rawBt.tfs === 'object') {
    const def = defaultBacktestTimeframeConfig(mergedBase, preset.stepSec);
    const tfs = { ...def.tfs };
    for (const tf of TF_TOP_DOWN_ORDER) {
      const slot = rawBt.tfs[tf];
      if (slot && typeof slot === 'object') {
        tfs[tf] = {
          showBoxes: Boolean(slot.showBoxes),
          useAsIndepPivot: Boolean(slot.useAsIndepPivot),
          showMouth: Boolean(slot.showMouth),
        };
      }
    }
    btTfConfig = {
      tfs,
      ...(rawBt.savedM1 ? { savedM1: { ...rawBt.savedM1 } } : {}),
      stepSec: preset.stepSec,
    };
    if (preset.stepSec === 300) {
      btTfConfig = applyStepSecToTimeframeConfig(btTfConfig, 300);
    }
  } else {
    btTfConfig = defaultBacktestTimeframeConfig(mergedBase, preset.stepSec);
  }
  const stepSec = deriveStepSecFromTimeframeConfig(btTfConfig);
  const baseSettings = applyBacktestTimeframeConfigToSettings(mergedBase, btTfConfig, stepSec);
  return {
    baseSettings,
    btTfConfig,
    stepSec,
    spreadPips: Math.max(0, Number(preset.spreadPips) || 0),
    htfAlignment: preset.htfAlignment,
    symbol: (preset.symbol || '').trim().toUpperCase(),
    runFromDate: typeof rawCfg.runFromDate === 'string' ? rawCfg.runFromDate.trim() : '',
    runToDate: typeof rawCfg.runToDate === 'string' ? rawCfg.runToDate.trim() : '',
  };
}

function parseUtcDateBoundaryMs(dateStr: string): number {
  const clean = (dateStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return 0;
  const ms = Date.parse(`${clean}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : 0;
}

export function resolveHeadlessDateRange(p: {
  cov: CoverageInfo;
  fromDate?: string;
  toDate?: string;
  rangePreset?: RunRangePresetId;
  nowMs?: number;
}): { fromMs: number; toMs: number } {
  if (p.fromDate || p.toDate) {
    const fromMs = parseUtcDateBoundaryMs(p.fromDate || '');
    const toMs = parseUtcDateBoundaryMs(p.toDate || '');
    if (!fromMs || !toMs || toMs <= fromMs) {
      throw new Error('تاریخ شروع و پایان باید به فرمت YYYY-MM-DD و پایان بعد از شروع باشد.');
    }
    return { fromMs, toMs };
  }
  if (p.rangePreset) {
    const ranged = presetRunRange(p.cov, p.rangePreset);
    if (!ranged) {
      throw new Error(`دادهٔ کافی برای بازهٔ «${p.rangePreset}» در مخزن موجود نیست.`);
    }
    return ranged;
  }
  const def = defaultRunRange(p.cov, p.nowMs ?? Date.now());
  if (!def) {
    throw new Error('دادهٔ کافی برای اجرای بازهٔ پیش‌فرض (۲ ماه با گرم‌شدن ۸ هفته) موجود نیست.');
  }
  return def;
}
