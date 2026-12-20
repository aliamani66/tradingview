import { Candle } from '../../types/chart';
import {
  computePortfolioSimulation,
  DEFAULT_LOT_SIZE,
  DEFAULT_STARTING_BALANCE,
  defaultPipValuePerStdLot,
} from '../dashboard/analyticsEngine';
import {
  applyBacktestTimeframeConfigToSettings,
  applyStepSecToTimeframeConfig,
  buildPresetPayloadFromState,
  buildRunSpec,
  checkRunnable,
  defaultBacktestTimeframeConfig,
  defaultInstrumentPrecision,
  extractPresetSettingsForApply,
  resolveHeadlessDateRange,
  RUN_RANGE_PRESETS,
  RunRangePresetId,
} from '../dashboard/backtestPanelLogic';
import { runToSnapshot } from '../dashboard/dataSource';
import { mergeLoadedSettings } from '../store/useFlagProStore';
import { DEFAULT_FLAGPRO_SETTINGS, ExitStrategyModel, FlagProSettings, StopLossMode } from '../types';
import {
  backtestApi,
  BacktestPresetRecord,
  CoverageInfo,
  DataGap,
  findDataGaps,
  ImportStatus,
  StoredRun,
  StoredRunSummary,
} from './backtestApi';
import { ChunkedApiAdapter, ChunkedRunProgress, runChunkedBacktest } from './chunkedRunner';
import { HtfAlignment } from './htfBuilder';
import { BacktestRunResult } from './runner';
import { BacktestRunSpec } from './runSettings';

const VALID_RANGE_IDS = new Set<string>(RUN_RANGE_PRESETS.map((p) => p.id));

export type ParsedCliCommand =
  | {
      command: 'run';
      symbol?: string;
      presetRef?: string;
      rangePreset?: RunRangePresetId;
      fromDate?: string;
      toDate?: string;
      stepSec?: 60 | 300;
      spreadPips?: number;
      htfAlignment?: HtfAlignment;
      chunkDays?: number;
      workers?: number;
      acceptGaps: boolean;
      resumeRunId?: string;
      json: boolean;
    }
  | {
      command: 'presets_list';
      json: boolean;
    }
  | {
      command: 'presets_save';
      name: string;
      description?: string;
      fromRunId?: string;
      symbol?: string;
      stepSec?: 60 | 300;
      spreadPips?: number;
      htfAlignment?: HtfAlignment;
      json: boolean;
    }
  | {
      command: 'presets_delete';
      presetRef: string;
      json: boolean;
    };

function takeFlagValue(argv: string[], idx: number, flag: string): { val: string; nextIdx: number } {
  const next = argv[idx + 1];
  if (next === undefined || next.startsWith('--')) {
    throw new Error(`مقدار برای پرچم ${flag} وارد نشده است.`);
  }
  return { val: next, nextIdx: idx + 1 };
}

function parseStepFlag(raw: string): 60 | 300 {
  const clean = raw.trim().toLowerCase();
  if (clean === '60' || clean === '1m') return 60;
  if (clean === '300' || clean === '5m') return 300;
  throw new Error(`مقدار --step نامعتبر است (${raw}). فقط 60/1m یا 300/5m مجاز است.`);
}

function parseSpreadFlag(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`مقدار --spread نامعتبر است (${raw}).`);
  }
  return n;
}

function parseAlignmentFlag(raw: string): HtfAlignment {
  const clean = raw.trim().toLowerCase();
  if (clean === 'ny_close' || clean === 'epoch') return clean;
  throw new Error(`مقدار --alignment نامعتبر است (${raw}). فقط ny_close یا epoch مجاز است.`);
}

export function parseHeadlessCliArgs(argv: string[]): ParsedCliCommand {
  if (argv.length === 0) {
    throw new Error('دستور مشخص نشده است. از run یا presets استفاده کنید.');
  }
  const cmd = argv[0];
  if (cmd === 'presets') {
    const sub = argv[1];
    if (sub === 'list') {
      return { command: 'presets_list', json: argv.includes('--json') };
    }
    if (sub === 'delete') {
      let presetRef = '';
      let json = false;
      for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--json') json = true;
        else if (a === '--name' || a === '--id') {
          const { val, nextIdx } = takeFlagValue(argv, i, a);
          presetRef = val.trim();
          i = nextIdx;
        } else {
          throw new Error(`پرچم ناشناخته: ${a}`);
        }
      }
      if (!presetRef) throw new Error('نام یا شناسهٔ پریست (--name) الزامی است.');
      return { command: 'presets_delete', presetRef, json };
    }
    if (sub === 'save') {
      let name = '';
      let description: string | undefined;
      let fromRunId: string | undefined;
      let symbol: string | undefined;
      let stepSec: 60 | 300 | undefined;
      let spreadPips: number | undefined;
      let htfAlignment: HtfAlignment | undefined;
      let json = false;
      for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--json') json = true;
        else if (a === '--name') {
          const r = takeFlagValue(argv, i, a);
          name = r.val.trim();
          i = r.nextIdx;
        } else if (a === '--description') {
          const r = takeFlagValue(argv, i, a);
          description = r.val;
          i = r.nextIdx;
        } else if (a === '--from-run') {
          const r = takeFlagValue(argv, i, a);
          fromRunId = r.val.trim();
          i = r.nextIdx;
        } else if (a === '--symbol') {
          const r = takeFlagValue(argv, i, a);
          symbol = r.val.trim().toUpperCase();
          i = r.nextIdx;
        } else if (a === '--step') {
          const r = takeFlagValue(argv, i, a);
          stepSec = parseStepFlag(r.val);
          i = r.nextIdx;
        } else if (a === '--spread') {
          const r = takeFlagValue(argv, i, a);
          spreadPips = parseSpreadFlag(r.val);
          i = r.nextIdx;
        } else if (a === '--alignment') {
          const r = takeFlagValue(argv, i, a);
          htfAlignment = parseAlignmentFlag(r.val);
          i = r.nextIdx;
        } else {
          throw new Error(`پرچم ناشناخته: ${a}`);
        }
      }
      if (!name) throw new Error('نام پریست (--name) الزامی است.');
      return {
        command: 'presets_save',
        name,
        description,
        fromRunId,
        symbol,
        stepSec,
        spreadPips,
        htfAlignment,
        json,
      };
    }
    throw new Error(`زیرفرمان نامعتبر برای presets: ${String(sub || '')}`);
  }

  if (cmd !== 'run') {
    throw new Error(`فرمان ناشناخته: ${cmd}`);
  }

  let symbol: string | undefined;
  let presetRef: string | undefined;
  let rangePreset: RunRangePresetId | undefined;
  let fromDate: string | undefined;
  let toDate: string | undefined;
  let stepSec: 60 | 300 | undefined;
  let spreadPips: number | undefined;
  let htfAlignment: HtfAlignment | undefined;
  let chunkDays: number | undefined;
  let workers: number | undefined;
  let acceptGaps = false;
  let resumeRunId: string | undefined;
  let json = false;

  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--accept-gaps') acceptGaps = true;
    else if (a === '--symbol') {
      const r = takeFlagValue(argv, i, a);
      symbol = r.val.trim().toUpperCase();
      i = r.nextIdx;
    } else if (a === '--preset') {
      const r = takeFlagValue(argv, i, a);
      presetRef = r.val.trim();
      i = r.nextIdx;
    } else if (a === '--range') {
      const r = takeFlagValue(argv, i, a);
      if (!VALID_RANGE_IDS.has(r.val.trim())) {
        throw new Error(`بازهٔ --range نامعتبر است (${r.val}).`);
      }
      rangePreset = r.val.trim() as RunRangePresetId;
      i = r.nextIdx;
    } else if (a === '--from') {
      const r = takeFlagValue(argv, i, a);
      fromDate = r.val.trim();
      i = r.nextIdx;
    } else if (a === '--to') {
      const r = takeFlagValue(argv, i, a);
      toDate = r.val.trim();
      i = r.nextIdx;
    } else if (a === '--step') {
      const r = takeFlagValue(argv, i, a);
      stepSec = parseStepFlag(r.val);
      i = r.nextIdx;
    } else if (a === '--spread') {
      const r = takeFlagValue(argv, i, a);
      spreadPips = parseSpreadFlag(r.val);
      i = r.nextIdx;
    } else if (a === '--alignment') {
      const r = takeFlagValue(argv, i, a);
      htfAlignment = parseAlignmentFlag(r.val);
      i = r.nextIdx;
    } else if (a === '--chunk-days') {
      const r = takeFlagValue(argv, i, a);
      const d = Math.round(Number(r.val));
      if (!Number.isFinite(d) || d < 1 || d > 180) {
        throw new Error(`مقدار --chunk-days باید بین ۱ تا ۱۸۰ باشد (${r.val}).`);
      }
      chunkDays = d;
      i = r.nextIdx;
    } else if (a === '--workers') {
      const r = takeFlagValue(argv, i, a);
      const w = Math.round(Number(r.val));
      if (!Number.isFinite(w) || w < 1 || w > 128) {
        throw new Error(`مقدار --workers باید بین ۱ تا ۱۲۸ باشد (${r.val}).`);
      }
      workers = w;
      i = r.nextIdx;
    } else if (a === '--resume') {
      const r = takeFlagValue(argv, i, a);
      resumeRunId = r.val.trim();
      i = r.nextIdx;
    } else {
      throw new Error(`پرچم ناشناخته: ${a}`);
    }
  }

  return {
    command: 'run',
    symbol,
    presetRef,
    rangePreset,
    fromDate,
    toDate,
    stepSec,
    spreadPips,
    htfAlignment,
    chunkDays,
    ...(workers !== undefined ? { workers } : {}),
    acceptGaps,
    resumeRunId,
    json,
  };
}

const DAY_MS = 86_400_000;

/**
 * Picks optimal chunk length for CLI runs: explicit `--chunk-days` wins; otherwise
 * multi-year runs (`>= 180` days) default to 30-day chunks to halve chunk-border overhead
 * while still checkpointing every month to SQLite.
 */
export function resolveHeadlessChunkDays(
  explicitChunkDays: number | undefined,
  spanMs: number,
): number {
  if (typeof explicitChunkDays === 'number' && Number.isFinite(explicitChunkDays) && explicitChunkDays >= 1) {
    return Math.max(1, Math.min(180, Math.round(explicitChunkDays)));
  }
  return spanMs >= 180 * DAY_MS ? 30 : 14;
}

export interface HeadlessApiDeps extends ChunkedApiAdapter {
  getPreset: typeof backtestApi.getPreset;
  coverage: typeof backtestApi.coverage;
  importStatus: typeof backtestApi.importStatus;
  getRun: typeof backtestApi.getRun;
}

export interface HeadlessRunOptions {
  symbol?: string;
  presetRef?: string;
  rangePreset?: RunRangePresetId;
  fromDate?: string;
  toDate?: string;
  stepSec?: 60 | 300;
  spreadPips?: number;
  htfAlignment?: HtfAlignment;
  chunkDays?: number;
  workers?: number;
  acceptGaps?: boolean;
  resumeRunId?: string;
}

export interface HeadlessRunSummary {
  runId: string;
  status?: 'completed' | 'paused';
  completedUntilMs?: number;
  symbol: string;
  presetName: string | null;
  fromDate: string;
  toDate: string;
  stepSec: 60 | 300;
  spreadPips: number;
  htfAlignment: HtfAlignment;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  tradesCount: number;
  closedTrades: number;
  openTrades: number;
  winRate: number;
  profitFactor: number;
  netProfit: number;
  totalNetR: number;
  maxDdPct: number;
  maxEquityDdPct: number;
  elapsedMs: number;
  summaryFa: string;
}

function fmtDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export async function executeHeadlessBacktest(
  opts: HeadlessRunOptions,
  deps?: {
    api?: HeadlessApiDeps;
    loadM1?: (symbol: string, fromMs: number, toMs: number) => Promise<Candle[]>;
    executeChunk?: (p: {
      spec: BacktestRunSpec;
      m1: Candle[];
      workers?: number;
    }) => Promise<BacktestRunResult>;
    onProgress?: (p: ChunkedRunProgress) => void;
    signal?: AbortSignal;
    getAbortReason?: () => 'pause' | 'cancel';
  },
): Promise<HeadlessRunSummary> {
  const api: HeadlessApiDeps = deps?.api ?? {
    getPreset: backtestApi.getPreset,
    coverage: backtestApi.coverage,
    importStatus: backtestApi.importStatus,
    startRun: backtestApi.startRun,
    saveRunChunk: backtestApi.saveRunChunk,
    finalizeRun: backtestApi.finalizeRun,
    setRunStatus: backtestApi.setRunStatus,
    getRun: backtestApi.getRun,
  };

  let presetName: string | null = null;
  let resumeFromRun: StoredRunSummary | undefined;
  let spec: BacktestRunSpec;
  let gapsAcceptedList: DataGap[] = [];
  let effectiveChunkDays = opts.chunkDays ?? 14;

  if (opts.resumeRunId) {
    const full = await api.getRun(opts.resumeRunId, { includeCarry: true, includeTrades: false });
    resumeFromRun = full;
    const meta = (full.meta || {}) as Record<string, unknown>;
    const stepSec: 60 | 300 = full.stepSec === 300 ? 300 : 60;
    const base = meta.settings
      ? mergeLoadedSettings(meta.settings)
      : structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    const prec = defaultInstrumentPrecision(full.symbol);
    spec = {
      ...buildRunSpec({
        symbol: full.symbol,
        fromMs: full.fromMs,
        toMs: full.toMs,
        stepSec,
        spreadPips: full.spreadPips,
        htfAlignment: full.htfAlignment,
        pointSize: typeof meta.pointSize === 'number' && meta.pointSize > 0 ? meta.pointSize : prec.pointSize,
        digits: typeof meta.digits === 'number' ? meta.digits : prec.digits,
        base,
        respectTimeframeToggles: true,
      }),
      id: full.id,
    };
    const storedChunk = Number((meta.chunkDays ?? full.chunkDays) || 0);
    if (storedChunk > 0) {
      effectiveChunkDays = storedChunk;
    }
  } else {
    let baseSettings: FlagProSettings = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    let btTf = defaultBacktestTimeframeConfig(baseSettings, opts.stepSec ?? 60);
    let spreadPips = baseSettings.estimatedSpreadPips ?? 0.8;
    let htfAlignment: HtfAlignment = 'ny_close';
    let presetSymbol = '';

    if (opts.presetRef) {
      const preset = await api.getPreset(opts.presetRef);
      presetName = preset.name;
      const applied = extractPresetSettingsForApply(preset);
      baseSettings = applied.baseSettings;
      btTf = applied.btTfConfig;
      spreadPips = applied.spreadPips;
      htfAlignment = applied.htfAlignment;
      presetSymbol = applied.symbol;
    }

    const symbol = (opts.symbol || presetSymbol || '').trim().toUpperCase();
    if (!symbol) {
      throw new Error('نماد مشخص نشده است (--symbol).');
    }

    if (opts.stepSec !== undefined) {
      btTf = applyStepSecToTimeframeConfig(btTf, opts.stepSec);
    }
    const stepSec = btTf.tfs['1m']?.showBoxes ? 60 : 300;
    baseSettings = applyBacktestTimeframeConfigToSettings(baseSettings, btTf, stepSec);

    if (opts.spreadPips !== undefined) spreadPips = opts.spreadPips;
    if (opts.htfAlignment !== undefined) htfAlignment = opts.htfAlignment;

    const [cov, importSt]: [CoverageInfo, ImportStatus] = await Promise.all([
      api.coverage(symbol),
      api.importStatus(),
    ]);

    const { fromMs, toMs } = resolveHeadlessDateRange({
      cov,
      fromDate: opts.fromDate,
      toDate: opts.toDate,
      rangePreset: opts.rangePreset,
    });

    const prec = defaultInstrumentPrecision(symbol);
    spec = buildRunSpec({
      symbol,
      fromMs,
      toMs,
      stepSec,
      spreadPips,
      htfAlignment,
      pointSize: prec.pointSize,
      digits: prec.digits,
      base: baseSettings,
      respectTimeframeToggles: true,
    });

    const blocker = checkRunnable({
      cov,
      importRunning: Boolean(importSt.running),
      spec,
      gapsAccepted: Boolean(opts.acceptGaps),
    });

    if (blocker) {
      if (blocker.kind === 'no_data') {
        throw new Error(`دیتای ۱ دقیقه برای نماد ${symbol} در مخزن وجود ندارد.`);
      }
      if (blocker.kind === 'import_running') {
        throw new Error('عملیات ایمپورت تاریخچه در حال انجام است؛ بعد از اتمام دوباره اجرا کنید.');
      }
      if (blocker.kind === 'range_outside_data') {
        throw new Error(
          `دیتای موجود برای ${symbol} بازهٔ موردنیاز (${fmtDate(blocker.neededFromMs)} تا ${fmtDate(blocker.neededToMs)}) را پوشش نمی‌دهد.`,
        );
      }
      throw new Error(
        `${blocker.gaps.length} روز کاری با کندل کمتر از حد معمول در این بازه وجود دارد؛ برای اجرا با همین دیتا --accept-gaps را اضافه کنید.`,
      );
    }

    if (opts.acceptGaps) {
      gapsAcceptedList = findDataGaps(cov, spec.fromMs - spec.warmupMs, spec.toMs + spec.runoffMs);
    }
    effectiveChunkDays = resolveHeadlessChunkDays(opts.chunkDays, spec.toMs - spec.fromMs);
  }

  const startedAt = Date.now();
  const ac = new AbortController();
  const effectiveSignal = deps?.signal ?? ac.signal;
  const hasWorkers = typeof Worker !== 'undefined';
  const cpuCount =
    (globalThis as { __prochartsCpuCount?: number }).__prochartsCpuCount ?? 4;
  const cliWorkers = hasWorkers
    ? opts.workers ?? Math.max(1, cpuCount - 2)
    : 1;
  const chunkRes = await runChunkedBacktest({
    spec,
    engineSettings: {
      workerMode: 'manual',
      manualWorkers: cliWorkers,
      chunkDays: effectiveChunkDays,
      interChunkCooldownMs: 0,
      warnBeforeUnload: false,
      autoOpenOnComplete: false,
    },
    resumeFromRun,
    gapsAccepted: gapsAcceptedList,
    signal: effectiveSignal,
    getAbortReason: deps?.getAbortReason,
    coresOverride: hasWorkers ? Math.max(cpuCount, cliWorkers) : 1,
    loadM1: deps?.loadM1,
    executeChunk: deps?.executeChunk,
    api,
    onProgress: (p) => deps?.onProgress?.(p),
  });

  if (chunkRes.status === 'paused') {
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    const fromDate = fmtDate(spec.fromMs);
    const toDate = fmtDate(spec.toMs);
    const pausedUntilDate = fmtDate(chunkRes.completedUntilMs);
    const summaryFa = [
      `اجرای بک‌تست ${spec.symbol} موقتاً متوقف و در دیتابیس ذخیره شد (تا ${pausedUntilDate} · ${chunkRes.tradesCount} معامله).`,
      `برای ادامه از همین نقطه: npm run backtest:cli -- run --resume ${chunkRes.runId}`,
    ].join('\n');
    return {
      runId: chunkRes.runId,
      status: 'paused',
      completedUntilMs: chunkRes.completedUntilMs,
      symbol: spec.symbol,
      presetName,
      fromDate,
      toDate,
      stepSec: spec.stepSec,
      spreadPips: spec.spreadPips,
      htfAlignment: spec.htfAlignment,
      slMode: spec.settings.slMode,
      exitModel: spec.settings.exitModel,
      tradesCount: chunkRes.tradesCount,
      closedTrades: 0,
      openTrades: 0,
      winRate: 0,
      profitFactor: 0,
      netProfit: 0,
      totalNetR: 0,
      maxDdPct: 0,
      maxEquityDdPct: 0,
      elapsedMs,
      summaryFa,
    };
  }

  const stored = await api.getRun(chunkRes.runId, { includeCarry: false });
  const snap = runToSnapshot(stored);
  const slMode = snap.activeSettings.slMode;
  const exitModel = snap.activeSettings.exitModel;
  const sim = computePortfolioSimulation(
    snap.trades,
    {
      startingBalance: DEFAULT_STARTING_BALANCE,
      lotSize: DEFAULT_LOT_SIZE,
      pipValuePerStdLot: defaultPipValuePerStdLot(stored.symbol),
      commissionPerLot: snap.activeSettings.brokerCommissionPerLot ?? 0,
      swapBuyPerLotPerNight: 0,
      swapSellPerLotPerNight: 0,
      exitModel,
      slModeOverride: slMode,
    },
    { kpisOnly: true },
  );

  const elapsedMs = Math.max(0, Date.now() - startedAt);
  const fromDate = fmtDate(stored.fromMs);
  const toDate = fmtDate(stored.toMs);
  const stepLabel = stored.stepSec === 300 ? '5m+' : '1m+';
  const presetTag = presetName ? ` · پریست: ${presetName}` : '';
  const summaryFa = [
    `بک‌تست ${stored.symbol} (${fromDate} تا ${toDate} · ${stepLabel}${presetTag}) کامل و ذخیره شد.`,
    `معامله: ${sim.kpis.totalTrades} (${sim.kpis.closedTrades} بسته / ${sim.kpis.openTrades} باز) · وین‌ریت: ${sim.kpis.winRate.toFixed(1)}% · PF: ${sim.kpis.profitFactor.toFixed(2)}`,
    `سود خالص: $${sim.kpis.netProfit.toFixed(2)} (${sim.kpis.totalNetR >= 0 ? '+' : ''}${sim.kpis.totalNetR.toFixed(2)}R) · Max Equity DD: ${sim.kpis.maxEquityDdPct.toFixed(1)}%`,
    `شناسه اجرا: ${stored.id}`,
  ].join('\n');

  return {
    runId: stored.id,
    status: 'completed',
    completedUntilMs: stored.completedUntilMs ?? stored.toMs,
    symbol: stored.symbol,
    presetName,
    fromDate,
    toDate,
    stepSec: stored.stepSec === 300 ? 300 : 60,
    spreadPips: stored.spreadPips,
    htfAlignment: stored.htfAlignment,
    slMode,
    exitModel,
    tradesCount: stored.tradesCount,
    closedTrades: sim.kpis.closedTrades,
    openTrades: sim.kpis.openTrades,
    winRate: sim.kpis.winRate,
    profitFactor: sim.kpis.profitFactor,
    netProfit: sim.kpis.netProfit,
    totalNetR: sim.kpis.totalNetR,
    maxDdPct: sim.kpis.maxDdPct,
    maxEquityDdPct: sim.kpis.maxEquityDdPct,
    elapsedMs,
    summaryFa,
  };
}

export async function savePresetHeadless(
  opts: {
    name: string;
    description?: string;
    fromRunId?: string;
    symbol?: string;
    stepSec?: 60 | 300;
    spreadPips?: number;
    htfAlignment?: HtfAlignment;
  },
  api: Pick<typeof backtestApi, 'getRun' | 'savePreset'> = backtestApi,
): Promise<BacktestPresetRecord> {
  let baseSettings = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
  let stepSec: 60 | 300 = opts.stepSec ?? 60;
  let spreadPips = opts.spreadPips ?? (baseSettings.estimatedSpreadPips ?? 0.8);
  let htfAlignment: HtfAlignment = opts.htfAlignment ?? 'ny_close';
  let symbol = (opts.symbol || '').trim().toUpperCase();

  if (opts.fromRunId) {
    const run = await api.getRun(opts.fromRunId, { includeCarry: false });
    const meta = (run.meta || {}) as Record<string, unknown>;
    if (meta.settings) {
      baseSettings = mergeLoadedSettings(meta.settings);
    }
    if (opts.stepSec === undefined) stepSec = run.stepSec === 300 ? 300 : 60;
    if (opts.spreadPips === undefined) spreadPips = run.spreadPips;
    if (opts.htfAlignment === undefined) htfAlignment = run.htfAlignment;
    if (!symbol) symbol = run.symbol;
  }

  let btTf = defaultBacktestTimeframeConfig(baseSettings, stepSec);
  if (stepSec === 300) {
    btTf = applyStepSecToTimeframeConfig(btTf, 300);
  }
  const payload = buildPresetPayloadFromState({
    name: opts.name,
    description: opts.description,
    symbol,
    spreadPips,
    htfAlignment,
    btTfConfig: btTf,
    baseSettings,
  });
  return api.savePreset(payload);
}

export async function runHeadlessCliEntry(argv: string[]): Promise<number> {
  try {
    const parsed = parseHeadlessCliArgs(argv);
    if (parsed.command === 'presets_list') {
      const list = await backtestApi.listPresets();
      if (parsed.json) {
        console.log(JSON.stringify(list, null, 2));
      } else if (list.length === 0) {
        console.log('هیچ پریستی ذخیره نشده است.');
      } else {
        for (const p of list) {
          const stepLabel = p.stepSec === 300 ? '5m+' : '1m+';
          console.log(`• ${p.name} | ${p.symbol || 'هر نماد'} | ${stepLabel} | اسپرد ${p.spreadPips} | ${p.htfAlignment} | id=${p.id}`);
        }
      }
      return 0;
    }

    if (parsed.command === 'presets_save') {
      const saved = await savePresetHeadless(parsed);
      if (parsed.json) {
        console.log(JSON.stringify(saved, null, 2));
      } else {
        console.log(`پریست «${saved.name}» ذخیره شد (id=${saved.id}, step=${saved.stepSec}, spread=${saved.spreadPips}).`);
      }
      return 0;
    }

    if (parsed.command === 'presets_delete') {
      const deleted = await backtestApi.deletePreset(parsed.presetRef);
      if (parsed.json) {
        console.log(JSON.stringify({ deleted, ref: parsed.presetRef }));
      } else {
        console.log(deleted ? `پریست «${parsed.presetRef}» حذف شد.` : `پریست «${parsed.presetRef}» پیدا نشد.`);
      }
      return deleted ? 0 : 1;
    }

    let lastLoggedChunk = -1;
    const cliAbort = new AbortController();
    let abortReason: 'pause' | 'cancel' = 'pause';
    const proc = (
      globalThis as {
        process?: {
          on?: (ev: string, fn: () => void) => void;
          off?: (ev: string, fn: () => void) => void;
        };
      }
    ).process;
    const onSig = () => {
      if (!cliAbort.signal.aborted) {
        abortReason = 'pause';
        console.error('\nدر حال توقف امن و ذخیره وضعیت در SQLite برای ادامه بعدی (Resume)...');
        cliAbort.abort();
      }
    };
    proc?.on?.('SIGINT', onSig);
    proc?.on?.('SIGTERM', onSig);
    let summary: HeadlessRunSummary;
    try {
      summary = await executeHeadlessBacktest(parsed, {
        signal: cliAbort.signal,
        getAbortReason: () => abortReason,
        onProgress: (p) => {
          if (!parsed.json && p.chunkIdx !== lastLoggedChunk) {
            lastLoggedChunk = p.chunkIdx;
            console.error(`[${p.overallPct}%] ${p.stageFa}`);
          }
        },
      });
    } finally {
      proc?.off?.('SIGINT', onSig);
      proc?.off?.('SIGTERM', onSig);
    }
    if (parsed.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(summary.summaryFa);
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`خطا: ${msg}`);
    return 1;
  }
}
