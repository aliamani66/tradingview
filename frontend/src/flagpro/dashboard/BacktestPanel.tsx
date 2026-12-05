import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  DownloadCloud,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  Square,
  Trash2,
} from 'lucide-react';
import {
  backtestApi,
  BacktestInventoryItem,
  CoverageInfo,
  DataGap,
  findDataGaps,
  ImportStatus,
  StoredRunSummary,
} from '../backtest/backtestApi';
import { ChunkedRunProgress, runChunkedBacktest } from '../backtest/chunkedRunner';
import {
  BacktestEngineSettings,
  detectCpuAdvisor,
  estimateChunkLoad,
  loadEngineSettings,
  resolveEffectiveWorkers,
  saveEngineSettings,
} from '../backtest/engineSettings';
import { HtfAlignment } from '../backtest/htfBuilder';
import { requiredDataRange } from '../backtest/runner';
import { loadStoredSettings } from '../store/useFlagProStore';
import {
  buildRunSpec,
  checkRunnable,
  defaultInstrumentPrecision,
  defaultRunRange,
  formatEngineSummaryLabel,
  formatRunProgressBadge,
  isRunResumable,
  presetRunRange,
  resetEngineSettingsToRecommended,
  stepAccuracyWarning,
  RUN_RANGE_PRESETS,
} from './backtestPanelLogic';
import { describeRun } from './dataSource';
import { FpNumberField } from './FpNumberField';

export interface BacktestRunLiveStatus {
  running: boolean;
  symbol: string;
  pct: number;
  chunkText: string;
  stageText: string;
  savedCount: number;
  stoppingMode?: 'pausing' | 'cancelling' | null;
  confirmCancelArmed?: boolean;
  onPause: () => void;
  onCancel: () => void;
}

export interface BacktestPanelProps {
  defaultSymbol: string;
  knownPointSize?: number;
  knownDigits?: number;
  storedRuns: StoredRunSummary[];
  activeRunId: string | null;
  onSelectRun: (runId: string) => void;
  onRunsChanged: (selectNewRunId?: string) => Promise<void>;
  onNotify: (msg: string) => void;
  onRunStatusChange?: (status: BacktestRunLiveStatus | null) => void;
}

function toUtcDateStr(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '';
  return new Date(ms).toISOString().slice(0, 10);
}

function parseUtcDateStartMs(dateStr: string): number {
  if (!dateStr) return 0;
  const parsed = Date.parse(`${dateStr}T00:00:00Z`);
  return Number.isFinite(parsed) ? parsed : 0;
}

const COMMON_SYMBOLS = [
  'XAUUSD',
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'AUDUSD',
  'USDCAD',
  'USDCHF',
  'BTCUSD',
  'US30',
  'NAS100',
];

export const BacktestPanel: React.FC<BacktestPanelProps> = ({
  defaultSymbol,
  knownPointSize,
  knownDigits,
  storedRuns,
  activeRunId,
  onSelectRun,
  onRunsChanged,
  onNotify,
  onRunStatusChange,
}) => {
  const initSym = defaultSymbol || 'XAUUSD';
  const storedCfg = useMemo(() => loadStoredSettings(), []);

  // 1. Import state
  const [symbol, setSymbol] = useState<string>(initSym);
  const [importSource, setImportSource] = useState<'dukascopy' | 'local_hcc'>('dukascopy');
  const [importStartDate, setImportStartDate] = useState<string>(() => {
    const now = Date.now();
    // 60d (2 months backtest) + 56d (8w warmup) + 5d (runoff) + weekend margin
    return toUtcDateStr(now - 130 * 86_400_000);
  });
  const [importEndDate, setImportEndDate] = useState<string>(() =>
    toUtcDateStr(Date.now() - 86_400_000),
  );
  const [proxyUrl, setProxyUrl] = useState<string>('');
  const [importStatus, setImportStatus] = useState<ImportStatus | null>(null);

  // 2. Coverage & Repository Inventory state
  const [inventory, setInventory] = useState<BacktestInventoryItem[]>([]);
  const [coverage, setCoverage] = useState<CoverageInfo>({
    symbol: initSym,
    firstMs: 0,
    lastMs: 0,
    bars: 0,
    days: [],
  });
  const [loadingCoverage, setLoadingCoverage] = useState<boolean>(false);

  // 3. Run form state
  const [runFromDate, setRunFromDate] = useState<string>('');
  const [runToDate, setRunToDate] = useState<string>('');
  const [stepSec, setStepSec] = useState<60 | 300>(60);
  const [spreadPips, setSpreadPips] = useState<number>(
    storedCfg.estimatedSpreadPips ?? 0.8,
  );
  const [htfAlignment, setHtfAlignment] = useState<HtfAlignment>('ny_close');
  const [pointSize, setPointSize] = useState<number>(
    knownPointSize && knownPointSize > 0
      ? knownPointSize
      : defaultInstrumentPrecision(initSym).pointSize,
  );
  const [digits, setDigits] = useState<number>(
    typeof knownDigits === 'number'
      ? knownDigits
      : defaultInstrumentPrecision(initSym).digits,
  );
  const [gapsAccepted, setGapsAccepted] = useState<boolean>(false);

  // Engine settings & chunked execution state
  const [engineSettings, setEngineSettings] = useState<BacktestEngineSettings>(() =>
    loadEngineSettings(),
  );
  const [showEngineSettings, setShowEngineSettings] = useState<boolean>(false);
  const cpuAdvisor = useMemo(() => detectCpuAdvisor(), []);
  const effectiveWorkers = useMemo(
    () => resolveEffectiveWorkers(engineSettings, cpuAdvisor.detectedCores),
    [engineSettings, cpuAdvisor.detectedCores],
  );

  const updateEngineSettings = (patch: Partial<BacktestEngineSettings>) => {
    setEngineSettings((prev) => {
      const next = { ...prev, ...patch };
      saveEngineSettings(next);
      return next;
    });
  };

  // Execution progress state
  const [runningBacktest, setRunningBacktest] = useState<boolean>(false);
  const [activeRunIdInTab, setActiveRunIdInTab] = useState<string | null>(null);
  const [runStageText, setRunStageText] = useState<string>('');
  const [chunkProgress, setChunkProgress] = useState<ChunkedRunProgress | null>(null);
  const [runStartedAtMs, setRunStartedAtMs] = useState<number>(0);
  const [runError, setRunError] = useState<string>('');
  const [stoppingMode, setStoppingMode] = useState<'pausing' | 'cancelling' | null>(null);
  const [confirmCancelArmed, setConfirmCancelArmed] = useState<boolean>(false);
  const abortRef = useRef<AbortController | null>(null);
  const abortReasonRef = useRef<'pause' | 'cancel'>('cancel');
  const activeRunIdRef = useRef<string | null>(null);
  const chunkProgressRef = useRef<ChunkedRunProgress | null>(null);
  const confirmCancelArmedRef = useRef<boolean>(false);
  const cancelArmTimerRef = useRef<number | null>(null);

  const disarmCancelConfirm = () => {
    confirmCancelArmedRef.current = false;
    setConfirmCancelArmed(false);
    if (cancelArmTimerRef.current !== null) {
      window.clearTimeout(cancelArmTimerRef.current);
      cancelArmTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (cancelArmTimerRef.current !== null) {
        window.clearTimeout(cancelArmTimerRef.current);
      }
    };
  }, []);

  const refreshInventory = async () => {
    try {
      const items = await backtestApi.inventory();
      setInventory(items);
    } catch {
      // ignore transient errors
    }
  };

  const refreshCoverage = async (sym: string, applyDefaultDates = false) => {
    setLoadingCoverage(true);
    try {
      const cov = await backtestApi.coverage(sym);
      setCoverage(cov);
      if (applyDefaultDates || (!runFromDate && !runToDate)) {
        const def = defaultRunRange(cov, Date.now());
        if (def) {
          setRunFromDate(toUtcDateStr(def.fromMs));
          setRunToDate(toUtcDateStr(def.toMs));
        } else {
          setRunFromDate('');
          setRunToDate('');
        }
      }
    } catch {
      setCoverage({ symbol: sym, firstMs: 0, lastMs: 0, bars: 0, days: [] });
    } finally {
      setLoadingCoverage(false);
    }
  };

  useEffect(() => {
    void refreshInventory();
  }, []);

  useEffect(() => {
    const prec =
      symbol === defaultSymbol && knownPointSize && knownPointSize > 0
        ? { pointSize: knownPointSize, digits: knownDigits ?? 2 }
        : defaultInstrumentPrecision(symbol);
    setPointSize(prec.pointSize);
    setDigits(prec.digits);
    setGapsAccepted(false);
    void refreshCoverage(symbol, true);
  }, [symbol]);

  // Poll import status on mount and every 2s while running
  useEffect(() => {
    let active = true;
    let timer: number | null = null;

    const poll = async () => {
      try {
        const st = await backtestApi.importStatus();
        if (!active) return;
        setImportStatus((prev) => {
          if (prev?.running && !st.running) {
            void refreshInventory();
            void refreshCoverage(symbol, true);
          }
          return st;
        });
        if (st.running) {
          timer = window.setTimeout(poll, 2000);
        }
      } catch {
        // ignore transient errors
      }
    };

    void poll();
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [symbol, importStatus?.running]);

  const fromMs = parseUtcDateStartMs(runFromDate);
  const toMs = parseUtcDateStartMs(runToDate);

  const candidateSpec = useMemo(() => {
    const base = loadStoredSettings();
    return buildRunSpec({
      symbol,
      fromMs: fromMs || Date.now() - 60 * 86_400_000,
      toMs: toMs || Date.now(),
      stepSec,
      spreadPips,
      htfAlignment,
      pointSize,
      digits,
      base,
    });
  }, [symbol, fromMs, toMs, stepSec, spreadPips, htfAlignment, pointSize, digits]);

  const rangeGaps: DataGap[] = useMemo(() => {
    if (!fromMs || !toMs || toMs <= fromMs || coverage.bars <= 0) return [];
    const req = requiredDataRange(candidateSpec);
    return findDataGaps(coverage, req.fromMs, req.toMs);
  }, [coverage, candidateSpec, fromMs, toMs]);

  const blocker = useMemo(() => {
    if (!fromMs || !toMs || toMs <= fromMs) return null;
    return checkRunnable({
      cov: coverage,
      importRunning: Boolean(importStatus?.running),
      spec: candidateSpec,
      gapsAccepted,
    });
  }, [coverage, importStatus?.running, candidateSpec, gapsAccepted, fromMs, toMs]);

  const handleStartImport = async () => {
    try {
      const res = await backtestApi.startImport({
        symbol: symbol.trim().toUpperCase(),
        startDate: importStartDate,
        endDate: importEndDate,
        source: importSource,
        proxyUrl: proxyUrl.trim() || undefined,
      });
      onNotify(res.message || (res.started ? 'واردکردن تاریخچه شروع شد.' : 'شروع نشد.'));
      const st = await backtestApi.importStatus();
      setImportStatus(st);
    } catch (err) {
      onNotify(`خطا در شروع واردکردن: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleCancelImport = async () => {
    try {
      await backtestApi.cancelImport();
      const st = await backtestApi.importStatus();
      setImportStatus(st);
      onNotify('عملیات واردکردن متوقف شد.');
    } catch {}
  };

  const preflightEstimate = useMemo(() => {
    const spanDays =
      fromMs && toMs && toMs > fromMs ? Math.max(1, Math.ceil((toMs - fromMs) / 86_400_000)) : 30;
    return estimateChunkLoad({
      workers: effectiveWorkers,
      chunkDays: engineSettings.chunkDays,
      stepSec,
      totalSpanDays: spanDays,
    });
  }, [fromMs, toMs, effectiveWorkers, engineSettings.chunkDays, stepSec]);

  useEffect(() => {
    if (!runningBacktest || !engineSettings.warnBeforeUnload) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [runningBacktest, engineSettings.warnBeforeUnload]);

  const handleStartRun = async (resumeRun?: StoredRunSummary) => {
    setRunError('');
    const isResume = Boolean(resumeRun);
    const freshSettings = loadStoredSettings();

    let spec;
    if (resumeRun) {
      const rMeta = (resumeRun.meta || {}) as Record<string, unknown>;
      spec = {
        ...buildRunSpec({
          symbol: resumeRun.symbol,
          fromMs: resumeRun.fromMs,
          toMs: resumeRun.toMs,
          stepSec: resumeRun.stepSec === 300 ? 300 : 60,
          spreadPips: resumeRun.spreadPips,
          htfAlignment: resumeRun.htfAlignment,
          pointSize: typeof rMeta.pointSize === 'number' ? rMeta.pointSize : pointSize,
          digits: typeof rMeta.digits === 'number' ? rMeta.digits : digits,
          base: freshSettings,
        }),
        id: resumeRun.id,
      };
    } else {
      if (!fromMs || !toMs || toMs <= fromMs) {
        setRunError('بازه تاریخ شروع و پایان معتبر نیست.');
        return;
      }
      spec = buildRunSpec({
        symbol: symbol.trim().toUpperCase(),
        fromMs,
        toMs,
        stepSec,
        spreadPips,
        htfAlignment,
        pointSize,
        digits,
        base: freshSettings,
      });

      const blk = checkRunnable({
        cov: coverage,
        importRunning: Boolean(importStatus?.running),
        spec,
        gapsAccepted,
      });
      if (blk) return;
    }

    const ac = new AbortController();
    abortRef.current = ac;
    abortReasonRef.current = 'cancel';
    activeRunIdRef.current = spec.id;
    setActiveRunIdInTab(spec.id);
    setRunningBacktest(true);
    setRunStartedAtMs(Date.now());
    const initProgress: ChunkedRunProgress = {
      chunkIdx: resumeRun?.chunksDone ?? 0,
      chunksDone: resumeRun?.chunksDone ?? 0,
      chunksTotal: Math.max(1, resumeRun?.chunksTotal ?? preflightEstimate.chunksTotal),
      overallPct: 0,
      stage: 'loading',
      stageFa: isResume ? 'در حال ادامهٔ اجرای ذخیره‌شده...' : 'در حال آماده‌سازی تکه اول...',
      completedUntilMs: resumeRun?.completedUntilMs ?? spec.fromMs,
      savedTradesCount: resumeRun?.tradesCount ?? 0,
    };
    chunkProgressRef.current = initProgress;
    setChunkProgress(initProgress);
    setRunStageText(initProgress.stageFa);

    try {
      const result = await runChunkedBacktest({
        spec,
        engineSettings,
        resumeFromRun: resumeRun,
        gapsAccepted: !isResume && gapsAccepted ? rangeGaps : [],
        signal: ac.signal,
        getAbortReason: () => abortReasonRef.current,
        coresOverride: cpuAdvisor.detectedCores,
        onProgress: (p) => {
          chunkProgressRef.current = p;
          setChunkProgress(p);
          setRunStageText(p.stageFa);
        },
      });

      if (result.status === 'paused') {
        await onRunsChanged();
        onNotify(
          `اجرا موقتاً متوقف شد (${result.tradesCount.toLocaleString('en-US')} معامله تا ${toUtcDateStr(
            result.completedUntilMs,
          )} در دیتابیس محفوظ ماند).`,
        );
      } else {
        await onRunsChanged(engineSettings.autoOpenOnComplete ? result.runId : undefined);
        // K-01: trades that were open at a chunk border are followed, not dropped; say how many.
        const followed =
          result.boundaryTradesCount > 0
            ? ` · ${result.boundaryTradesCount.toLocaleString('en-US')} معاملهٔ بازِ مرز تکه تا بسته شدن دنبال شد`
            : '';
        const stillOpen =
          result.boundaryStillOpenCount > 0
            ? ` · ${result.boundaryStillOpenCount.toLocaleString('en-US')} معامله هنوز باز است`
            : '';
        onNotify(
          `بک‌تست کامل و ذخیره شد (${result.tradesCount.toLocaleString('en-US')} معامله${followed}${stillOpen}).`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'cancelled') {
        const killId = activeRunIdRef.current;
        if (killId) {
          await backtestApi.deleteRun(killId).catch(() => {});
        }
        await onRunsChanged();
        onNotify('اجرای بک‌تست لغو و پاک شد.');
      } else {
        await onRunsChanged();
        setRunError(msg);
      }
    } finally {
      disarmCancelConfirm();
      setStoppingMode(null);
      setRunningBacktest(false);
      setRunStageText('');
      activeRunIdRef.current = null;
      setActiveRunIdInTab(null);
      abortRef.current = null;
    }
  };

  const handlePauseRun = () => {
    if (!abortRef.current) return;
    disarmCancelConfirm();
    setStoppingMode('pausing');
    setRunStageText('در حال توقف موقت و ذخیره وضعیت...');
    abortReasonRef.current = 'pause';
    abortRef.current.abort();
  };

  const handleCancelRun = () => {
    if (!abortRef.current) return;
    const savedChunks = chunkProgressRef.current?.chunksDone ?? 0;
    if (savedChunks > 0 && !confirmCancelArmedRef.current) {
      confirmCancelArmedRef.current = true;
      setConfirmCancelArmed(true);
      if (cancelArmTimerRef.current !== null) {
        window.clearTimeout(cancelArmTimerRef.current);
      }
      cancelArmTimerRef.current = window.setTimeout(() => {
        confirmCancelArmedRef.current = false;
        setConfirmCancelArmed(false);
        cancelArmTimerRef.current = null;
      }, 5000);
      onNotify('تکه ذخیره شده وجود دارد؛ برای لغو و حذف کامل، دوباره روی «لغو» کلیک کنید (یا برای حفظ تکه‌ها Pause بزنید).');
      return;
    }
    disarmCancelConfirm();
    setStoppingMode('cancelling');
    setRunStageText('در حال لغو و پاک‌سازی...');
    abortReasonRef.current = 'cancel';
    abortRef.current.abort();
  };

  const elapsedSec = runningBacktest && runStartedAtMs > 0
    ? Math.max(0, Math.floor((Date.now() - runStartedAtMs) / 1000))
    : 0;
  const pct = chunkProgress ? Math.min(100, Math.max(0, chunkProgress.overallPct)) : 0;
  const estRemainSec =
    pct >= 3 && elapsedSec > 0 && pct < 100
      ? Math.max(0, Math.round(((100 - pct) / pct) * elapsedSec))
      : null;
  const chunkText = chunkProgress
    ? `تکه ${Math.min(chunkProgress.chunksTotal, chunkProgress.chunksDone + 1)}/${chunkProgress.chunksTotal}`
    : '';
  const savedCount = chunkProgress?.savedTradesCount ?? 0;

  useEffect(() => {
    if (!onRunStatusChange) return;
    if (!runningBacktest) {
      onRunStatusChange(null);
      return;
    }
    onRunStatusChange({
      running: true,
      symbol,
      pct,
      chunkText,
      stageText: runStageText || 'در حال اجرا...',
      savedCount,
      stoppingMode,
      confirmCancelArmed,
      onPause: handlePauseRun,
      onCancel: handleCancelRun,
    });
  }, [runningBacktest, symbol, pct, chunkText, runStageText, savedCount, stoppingMode, confirmCancelArmed, onRunStatusChange]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* BLOCK 1: IMPORT HISTORY */}
        <div className="xl:col-span-6 fp-card p-4 space-y-3">
          <div style={{ borderColor: 'var(--fp-border)' }} className="flex items-center justify-between border-b pb-2.5">
            <div>
              <h2 className="text-[14px] font-bold fp-accent flex items-center gap-2">
                <DownloadCloud className="w-4 h-4 shrink-0" />
                <span>۱. واردکردن تاریخچه ۱ دقیقه (مخزن مجزای بک‌تست)</span>
              </h2>
              <p className="text-[11px] fp-muted mt-0.5">
                فقط کندل‌های واقعی ۱ دقیقه بدون هیچ کندل ساختگی و بدون دست‌زدن به کش چارت زنده ذخیره می‌شوند.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px]">
            <label className="space-y-1">
              <span className="fp-muted">نماد:</span>
              <input
                list="bt-symbols-list"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                dir="ltr"
                className="fp-input fp-num w-full px-2.5 py-1.5 font-bold"
              />
              <datalist id="bt-symbols-list">
                {COMMON_SYMBOLS.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>

            <label className="space-y-1">
              <span className="fp-muted">منبع داده:</span>
              <select
                value={importSource}
                onChange={(e) => setImportSource(e.target.value as 'dukascopy' | 'local_hcc')}
                className="fp-select w-full px-2.5 py-1.5 font-semibold"
              >
                <option value="dukascopy">Dukascopy (دانلود آنلاین)</option>
                <option value="local_hcc">MT5 محلی (.hcc) + ترمینال زنده MT5</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="fp-muted">از تاریخ (UTC):</span>
              <input
                type="date"
                value={importStartDate}
                onChange={(e) => setImportStartDate(e.target.value)}
                dir="ltr"
                className="fp-input fp-num w-full px-2.5 py-1.5"
              />
            </label>

            <label className="space-y-1">
              <span className="fp-muted">تا تاریخ (UTC):</span>
              <input
                type="date"
                value={importEndDate}
                onChange={(e) => setImportEndDate(e.target.value)}
                dir="ltr"
                className="fp-input fp-num w-full px-2.5 py-1.5"
              />
            </label>

            {importSource === 'dukascopy' && (
              <label className="sm:col-span-2 space-y-1">
                <span className="fp-muted">پراکسی اختیاری (مثال: http://127.0.0.1:10809):</span>
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="در صورت خالی بودن از تنظیم سیستم استفاده می‌شود"
                  dir="ltr"
                  className="fp-input fp-num w-full px-2.5 py-1.5 fp-text"
                />
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!importStatus?.running ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleStartImport()}
                  className="fp-btn-primary flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12px] font-bold cursor-pointer"
                >
                  <DownloadCloud className="w-3.5 h-3.5" />
                  <span>شروع واردکردن تاریخچه</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const now = Date.now();
                    setImportSource('local_hcc');
                    setImportStartDate(toUtcDateStr(now - 12 * 365 * 86_400_000));
                    setImportEndDate(toUtcDateStr(now - 86_400_000));
                  }}
                  title="انتخاب خودکار بازه ۱۲ ساله از آرشیو MT5 محلی و متاتریدر زنده"
                  className="fp-btn-secondary px-2.5 py-1.5 rounded-lg text-[11px] font-semibold fp-warn cursor-pointer"
                >
                  آرشیو ۱۲ ساله (MT5)
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleCancelImport()}
                className="fp-btn-danger flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12px] font-bold cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>توقف دانلود</span>
              </button>
            )}
          </div>

          {importStatus && (importStatus.running || importStatus.message || importStatus.error) && (
            <div className="fp-well rounded-lg p-2.5 space-y-1.5 text-[11.5px]">
              <div className="flex items-center justify-between">
                <span className="fp-text-secondary font-semibold">
                  {importStatus.message || (importStatus.running ? 'در حال دریافت...' : 'پایان عملیات')}
                </span>
                <span dir="ltr" className="fp-num fp-accent font-bold">
                  {importStatus.progressPct.toFixed(1)}% ({importStatus.completedDays}/{importStatus.totalDays}d ·{' '}
                  {importStatus.barsImported.toLocaleString('en-US')} bars)
                </span>
              </div>
              <div style={{ backgroundColor: 'var(--fp-surface-elevated)' }} className="w-full h-2 rounded-full overflow-hidden">
                <div
                  className="h-full transition-all"
                  style={{
                    backgroundColor: 'var(--fp-accent)',
                    width: `${Math.min(100, Math.max(0, importStatus.progressPct))}%`,
                  }}
                />
              </div>
              {importStatus.error && (
                <div className="fp-loss font-semibold">{importStatus.error}</div>
              )}
            </div>
          )}
        </div>

        {/* BLOCK 2: COVERAGE & DATA GAPS */}
        <div className="xl:col-span-6 fp-card p-4 space-y-3">
          <div style={{ borderColor: 'var(--fp-border)' }} className="flex items-center justify-between border-b pb-2.5">
            <div>
              <h2 className="text-[14px] font-bold fp-profit flex items-center gap-2">
                <Database className="w-4 h-4 shrink-0" />
                <span>۲. پوشش داده مخزن بک‌تست ({coverage.symbol})</span>
              </h2>
              <p className="text-[11px] fp-muted mt-0.5">
                بررسی کامل‌بودن کندل‌های ۱ دقیقه و انتخاب مستقیم از نمادهای موجود در دیتابیس.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void refreshInventory();
                void refreshCoverage(symbol, false);
              }}
              className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
            >
              {loadingCoverage ? '...' : 'بروزرسانی پوشش'}
            </button>
          </div>

          {/* All Symbols Currently Stored in Backtest Repository */}
          {inventory.length > 0 && (
            <div className="fp-well rounded-lg p-2.5 space-y-1.5">
              <div className="text-[10.5px] font-bold fp-text-secondary flex items-center justify-between">
                <span>داده‌های موجود در مخزن دیتابیس ({inventory.length.toLocaleString('fa-IR')} نماد — برای انتخاب کلیک کنید):</span>
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                {inventory.map((item) => {
                  const isActiveSym = item.symbol.toUpperCase() === symbol.trim().toUpperCase();
                  return (
                    <button
                      key={item.symbol}
                      type="button"
                      onClick={() => {
                        setSymbol(item.symbol);
                        setGapsAccepted(false);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-right transition-all cursor-pointer ${
                        isActiveSym
                          ? 'fp-callout-profit shadow-sm'
                          : 'fp-card hover:border-[var(--fp-border-strong)] fp-text-secondary'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span dir="ltr" className="fp-num font-extrabold text-[11.5px] fp-profit">
                          {item.symbol}
                        </span>
                        <span dir="ltr" className="fp-num text-[10px] fp-muted">
                          ({item.bars.toLocaleString('en-US')} bars)
                        </span>
                      </div>
                      <div dir="ltr" className="fp-num text-[9.5px] fp-muted">
                        {toUtcDateStr(item.firstMs)} → {toUtcDateStr(item.lastMs)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {coverage.bars <= 0 ? (
            <div className="fp-callout-warn p-4 rounded-lg fp-warn text-[12px]">
              هنوز هیچ کندل ۱ دقیقه‌ای برای <b>{symbol}</b> در مخزن بک‌تست وارد نشده است. یکی از نمادهای بالا را انتخاب کنید یا از بخش سمت راست تاریخچه را وارد کنید.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="fp-well p-2.5 rounded-lg">
                  <div className="text-[10.5px] fp-muted">اولین کندل</div>
                  <div dir="ltr" className="fp-num text-[13px] font-bold fp-text mt-0.5">
                    {toUtcDateStr(coverage.firstMs)}
                  </div>
                </div>
                <div className="fp-well p-2.5 rounded-lg">
                  <div className="text-[10.5px] fp-muted">آخرین کندل</div>
                  <div dir="ltr" className="fp-num text-[13px] font-bold fp-text mt-0.5">
                    {toUtcDateStr(coverage.lastMs)}
                  </div>
                </div>
                <div className="fp-well p-2.5 rounded-lg">
                  <div className="text-[10.5px] fp-muted">کل کندل‌های ۱ دقیقه</div>
                  <div dir="ltr" className="fp-num text-[13px] font-bold fp-profit mt-0.5">
                    {coverage.bars.toLocaleString('en-US')}
                  </div>
                </div>
              </div>

              <div className="fp-well rounded-lg p-2.5 text-[11.5px]">
                {rangeGaps.length === 0 ? (
                  <div className="fp-profit font-semibold">
                    هیچ روز کاری ناقصی در بازه موردنیاز بک‌تست دیده نشد.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="fp-warn font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {rangeGaps.length} روز کاری با کندل کمتر از حد معمول در بازه موردنیاز (تعطیلی بازار یا دانلود ناقص):
                      </span>
                    </div>
                    <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1.5 pt-1">
                      {rangeGaps.map((g) => (
                        <span
                          key={g.day}
                          dir="ltr"
                          className="fp-badge fp-badge-warn fp-num"
                        >
                          {g.day} ({g.bars}/{g.expected})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* BLOCK 3: RUN WALK-FORWARD BACKTEST */}
      <div className="fp-card p-4 space-y-3.5">
        <div style={{ borderColor: 'var(--fp-border)' }} className="border-b pb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-bold fp-warn flex items-center gap-2">
              <Play className="w-4 h-4 shrink-0" />
              <span>۳. اجرای بک‌تست عمیق بدون نگاه به آینده (Walk-Forward روی همه تایم‌فریم‌ها)</span>
            </h2>
            <p className="text-[11.5px] fp-muted mt-0.5">
              در هر گام زمانی فقط کندل‌های بسته‌شده تا همان لحظه دیده می‌شوند و هر معامله با همان اسمی ثبت می‌شود که گره در لحظه ورود داشته است.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowEngineSettings((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                showEngineSettings ? 'fp-btn-primary' : 'fp-btn-secondary'
              }`}
              title="تنظیمات هسته CPU، تعداد کارگر و دوره ذخیره تکه‌ای"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>تنظیمات موتور</span>
              <span className="fp-badge fp-num">{formatEngineSummaryLabel(engineSettings, cpuAdvisor.detectedCores)}</span>
            </button>
            {coverage.bars > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="fp-muted font-semibold">انتخاب سریع بازه:</span>
                {RUN_RANGE_PRESETS.map((preset) => {
                  const r = presetRunRange(coverage, preset.id);
                  const rFrom = r ? toUtcDateStr(r.fromMs) : '';
                  const rTo = r ? toUtcDateStr(r.toMs) : '';
                  const isSelected = Boolean(r && runFromDate === rFrom && runToDate === rTo);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={!r}
                      onClick={() => {
                        if (!r) return;
                        setRunFromDate(rFrom);
                        setRunToDate(rTo);
                        setGapsAccepted(false);
                      }}
                      title={
                        r
                          ? `${rFrom} → ${rTo}`
                          : 'دیتای کافی در مخزن برای این بازه (با احتساب ۸ هفته گرم‌شدن) وجود ندارد'
                      }
                      className={`px-2.5 py-1 rounded-lg font-bold transition-all ${
                        !r
                          ? 'fp-well fp-soft cursor-not-allowed opacity-50'
                          : isSelected
                          ? 'fp-btn-primary shadow-sm cursor-pointer'
                          : 'fp-btn-secondary cursor-pointer'
                      }`}
                    >
                      {preset.labelFa}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Engine Settings Drawer */}
        {showEngineSettings && (
          <div className="fp-well rounded-lg p-3 space-y-3 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2" style={{ borderColor: 'var(--fp-border)' }}>
              <div className="flex items-center gap-2 font-bold fp-text">
                <Cpu className="w-4 h-4 fp-accent" />
                <span>تنظیمات موتور بک‌تست و مصرف رم</span>
                <span className="fp-badge fp-badge-accent fp-num">
                  CPU: {cpuAdvisor.detectedCores} هسته · پیشنهادی: {cpuAdvisor.recommendedWorkers} کارگر
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const rec = resetEngineSettingsToRecommended();
                  setEngineSettings(rec);
                  saveEngineSettings(rec);
                }}
                className="fp-btn-secondary flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>بازگشت به پیشنهادی</span>
              </button>
            </div>
            <div className="text-[11px] fp-muted">{cpuAdvisor.reasonFa}</div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="space-y-1">
                <span className="fp-muted block">تعداد کارگر هم‌زمان (Workers):</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateEngineSettings({ workerMode: 'auto' })}
                    className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                      engineSettings.workerMode === 'auto' ? 'fp-btn-primary' : 'fp-btn-secondary'
                    }`}
                  >
                    خودکار ({cpuAdvisor.recommendedWorkers})
                  </button>
                  <button
                    type="button"
                    onClick={() => updateEngineSettings({ workerMode: 'manual' })}
                    className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                      engineSettings.workerMode === 'manual' ? 'fp-btn-primary' : 'fp-btn-secondary'
                    }`}
                  >
                    دستی
                  </button>
                  {engineSettings.workerMode === 'manual' && (
                    <FpNumberField
                      min={1}
                      max={cpuAdvisor.maxAllowedWorkers}
                      step={1}
                      value={engineSettings.manualWorkers}
                      onChange={(raw) =>
                        updateEngineSettings({
                          manualWorkers: Math.max(
                            1,
                            Math.min(cpuAdvisor.maxAllowedWorkers, Math.round(Number(raw) || 1)),
                          ),
                        })
                      }
                      widthClass="w-16"
                      ariaLabel="تعداد کارگر"
                    />
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <span className="fp-muted block">دورهٔ ذخیره تکه‌ای (روز):</span>
                <div className="flex flex-wrap items-center gap-1">
                  {[7, 14, 30, 60].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => updateEngineSettings({ chunkDays: d })}
                      className={`px-2 py-1 rounded text-[11px] font-bold fp-num cursor-pointer ${
                        engineSettings.chunkDays === d ? 'fp-btn-primary' : 'fp-btn-secondary'
                      }`}
                    >
                      {d}d
                    </button>
                  ))}
                  <FpNumberField
                    min={1}
                    max={180}
                    step={1}
                    value={engineSettings.chunkDays}
                    onChange={(raw) =>
                      updateEngineSettings({
                        chunkDays: Math.max(1, Math.min(180, Math.round(Number(raw) || 14))),
                      })
                    }
                    widthClass="w-16"
                    ariaLabel="روز هر تکه"
                  />
                </div>
              </div>

              <label className="space-y-1">
                <span className="fp-muted block">وقفهٔ آزادسازی حافظه بین تکه‌ها:</span>
                <select
                  value={engineSettings.interChunkCooldownMs}
                  onChange={(e) =>
                    updateEngineSettings({ interChunkCooldownMs: Number(e.target.value) || 0 })
                  }
                  className="fp-select w-full px-2 py-1 font-semibold"
                >
                  <option value={0}>۰ میلی‌ثانیه (بدون مکث)</option>
                  <option value={150}>۱۵۰ میلی‌ثانیه (پیشنهادی)</option>
                  <option value={500}>۵۰۰ میلی‌ثانیه (رم ضعیف)</option>
                  <option value={1000}>۱۰۰۰ میلی‌ثانیه (حداکثر ایمنی)</option>
                </select>
              </label>

              <div className="space-y-1.5 pt-1">
                <label className="flex items-center gap-2 cursor-pointer text-[11.5px]">
                  <input
                    type="checkbox"
                    checked={engineSettings.warnBeforeUnload}
                    onChange={(e) => updateEngineSettings({ warnBeforeUnload: e.target.checked })}
                  />
                  <span>هشدار قبل از بستن تب هنگام اجرا</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-[11.5px]">
                  <input
                    type="checkbox"
                    checked={engineSettings.autoOpenOnComplete}
                    onChange={(e) =>
                      updateEngineSettings({ autoOpenOnComplete: e.target.checked })
                    }
                  />
                  <span>بازکردن خودکار آمار پس از اتمام</span>
                </label>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 text-[12px]">
          <label className="space-y-1">
            <span className="fp-muted">شروع ورودها (UTC):</span>
            <input
              type="date"
              value={runFromDate}
              onChange={(e) => {
                setRunFromDate(e.target.value);
                setGapsAccepted(false);
              }}
              dir="ltr"
              className="fp-input fp-num w-full px-2.5 py-1.5"
            />
          </label>

          <label className="space-y-1">
            <span className="fp-muted">پایان ورودها (UTC):</span>
            <input
              type="date"
              value={runToDate}
              onChange={(e) => {
                setRunToDate(e.target.value);
                setGapsAccepted(false);
              }}
              dir="ltr"
              className="fp-input fp-num w-full px-2.5 py-1.5"
            />
          </label>

          <label className="space-y-1">
            <span className="fp-muted">گام ساعت شبیه‌سازی:</span>
            <select
              value={stepSec}
              onChange={(e) => setStepSec(Number(e.target.value) as 60 | 300)}
              className="fp-select w-full px-2.5 py-1.5 font-semibold"
            >
              <option value={60}>۱ دقیقه (دقیق)</option>
              <option value={300}>۵ دقیقه (سریع — دقیق نیست)</option>
            </select>
            {stepSec === 300 && (
              <span className="block text-[10px] fp-warn opacity-90">
                {stepAccuracyWarning(stepSec)}
              </span>
            )}
          </label>

          <label className="space-y-1">
            <span className="fp-muted block">اسپرد ثابت (پیپ):</span>
            <FpNumberField
              min={0}
              step={0.1}
              value={spreadPips}
              onChange={(raw) => setSpreadPips(Math.max(0, Number(raw) || 0))}
              widthClass="w-full"
              inputClassName="fp-warn py-1.5"
              ariaLabel="اسپرد ثابت"
            />
            <span className="block text-[10px] fp-warn opacity-85">
              با اسپرد واقعی بروکر تنظیم شود
            </span>
          </label>

          <label className="space-y-1">
            <span className="fp-muted">تراز کندل‌های تایم بالا:</span>
            <select
              value={htfAlignment}
              onChange={(e) => setHtfAlignment(e.target.value as HtfAlignment)}
              className="fp-select w-full px-2.5 py-1.5 font-semibold"
            >
              <option value="ny_close">بسته‌شدن نیویورک (17:00 NY)</option>
              <option value="epoch">پایه UTC (epoch)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="fp-muted block">اندازه پوینت (Point):</span>
            <FpNumberField
              step="any"
              value={pointSize}
              onChange={(raw) => setPointSize(Math.max(1e-6, Number(raw) || 0.01))}
              widthClass="w-full"
              inputClassName="py-1.5"
              ariaLabel="اندازه پوینت"
            />
          </label>

          <label className="space-y-1">
            <span className="fp-muted block">اعشار قیمت (Digits):</span>
            <FpNumberField
              min={0}
              max={8}
              step={1}
              value={digits}
              onChange={(raw) => setDigits(Math.max(0, Math.min(8, Math.round(Number(raw) || 2))))}
              widthClass="w-full"
              inputClassName="py-1.5"
              ariaLabel="اعشار قیمت"
            />
          </label>
        </div>

        {/* Blocker warnings */}
        {blocker && (
          <div className="fp-callout-warn rounded-lg p-3 text-[12px] space-y-2">
            {blocker.kind === 'no_data' && (
              <div>برای اجرای بک‌تست، ابتدا تاریخچه ۱ دقیقه این نماد را وارد کنید.</div>
            )}
            {blocker.kind === 'import_running' && (
              <div>تا پایان عملیات واردکردن تاریخچه صبر کنید.</div>
            )}
            {blocker.kind === 'range_outside_data' && (
              <div>
                بازه انتخابی (با احتساب ۸ هفته گرم‌شدن قبل و ۵ روز خروج بعد) به داده از{' '}
                <b dir="ltr" className="fp-num">{toUtcDateStr(blocker.neededFromMs)}</b> تا{' '}
                <b dir="ltr" className="fp-num">{toUtcDateStr(blocker.neededToMs)}</b> نیاز دارد که خارج از پوشش فعلی مخزن است.
              </div>
            )}
            {blocker.kind === 'gaps' && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  در بازه موردنیاز <b className="fp-num">{blocker.gaps.length}</b> روز کاری با کندل کمتر از حد معمول وجود دارد.
                </span>
                <label className="flex items-center gap-2 font-bold fp-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gapsAccepted}
                    onChange={(e) => setGapsAccepted(e.target.checked)}
                    style={{ accentColor: 'var(--fp-warn)' }}
                    className="w-4 h-4"
                  />
                  <span>با همین داده اجرا شود</span>
                </label>
              </div>
            )}
          </div>
        )}

        {runError && (
          <div className="fp-callout-loss rounded-lg p-2.5 text-[12px] fp-loss font-semibold">
            خطا در اجرا: {runError}
          </div>
        )}

        {fromMs > 0 && toMs > fromMs && (
          <div className="fp-well rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <span className="fp-text-secondary">
              این بازه در{' '}
              <b className="fp-num fp-text">{preflightEstimate.chunksTotal}</b> تکهٔ{' '}
              <b className="fp-num fp-text">{engineSettings.chunkDays}</b> روزه با{' '}
              <b className="fp-num fp-text">{effectiveWorkers}</b> کارگر اجرا و پایان هر تکه در دیتابیس ذخیره می‌شود.
            </span>
            <span
              className={`fp-badge ${
                preflightEstimate.riskLevel === 'heavy'
                  ? 'fp-badge-warn'
                  : preflightEstimate.riskLevel === 'balanced'
                  ? 'fp-badge-accent'
                  : 'fp-badge-profit'
              }`}
            >
              {preflightEstimate.labelFa}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {!runningBacktest ? (
            <button
              type="button"
              disabled={Boolean(blocker) || !runFromDate || !runToDate}
              onClick={() => void handleStartRun()}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-[12.5px] font-extrabold transition-all ${
                Boolean(blocker) || !runFromDate || !runToDate
                  ? 'fp-well fp-soft cursor-not-allowed opacity-60'
                  : 'fp-btn-profit cursor-pointer shadow-sm'
              }`}
            >
              <Play className="w-4 h-4" />
              <span>شروع اجرای بک‌تست عمیق</span>
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={stoppingMode !== null}
                onClick={handlePauseRun}
                className={`fp-btn-secondary fp-warn flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[12.5px] font-extrabold ${
                  stoppingMode !== null ? 'opacity-60 cursor-wait' : 'cursor-pointer'
                }`}
                title="توقف فوری و حفظ تکه‌های ذخیره‌شده برای ادامه بعدی"
              >
                <Pause className="w-4 h-4" />
                <span>{stoppingMode === 'pausing' ? 'در حال توقف...' : 'توقف موقت (Pause)'}</span>
              </button>
              <button
                type="button"
                disabled={stoppingMode !== null}
                onClick={handleCancelRun}
                className={`fp-btn-danger flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[12.5px] font-extrabold ${
                  stoppingMode !== null ? 'opacity-60 cursor-wait' : 'cursor-pointer'
                }`}
              >
                <Square className="w-4 h-4" />
                <span>
                  {stoppingMode === 'cancelling'
                    ? 'در حال لغو...'
                    : confirmCancelArmed
                      ? 'تایید لغو و حذف؟'
                      : 'لغو اجرا'}
                </span>
              </button>
            </div>
          )}

          {runningBacktest && chunkProgress && (
            <div className="flex-1 min-w-[260px] fp-well rounded-lg p-2.5 space-y-1.5 text-[11.5px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="fp-text-secondary font-semibold">
                  <span className="fp-badge fp-badge-accent fp-num ml-1.5">{chunkText}</span>
                  {runStageText}
                </span>
                <span dir="ltr" className="fp-num fp-profit font-bold">
                  {pct.toFixed(0)}% · {elapsedSec}s
                  {estRemainSec !== null ? ` (ETA ~${estRemainSec}s)` : ''}
                </span>
              </div>
              <div style={{ backgroundColor: 'var(--fp-surface-elevated)' }} className="w-full h-2 rounded-full overflow-hidden">
                <div
                  className="h-full transition-all"
                  style={{ backgroundColor: 'var(--fp-profit)', width: `${pct}%` }}
                />
              </div>
              <div className="text-[10.5px] fp-muted flex items-center justify-between">
                <span>
                  ذخیره‌شده تا <b dir="ltr" className="fp-num">{toUtcDateStr(chunkProgress.completedUntilMs)}</b> ·{' '}
                  <b className="fp-num">{savedCount.toLocaleString('en-US')}</b> معامله
                </span>
                <span>کارگر فعال: <b className="fp-num">{effectiveWorkers}</b></span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* STORED RUNS LIST */}
      <div className="fp-card p-4 space-y-3">
        <h3 className="text-[14px] font-bold fp-text flex items-center gap-2">
          <Database className="w-4 h-4 fp-accent shrink-0" />
          <span>اجراهای بک‌تست ذخیره‌شده (<span className="fp-num">{storedRuns.length}</span>)</span>
        </h3>
        {storedRuns.length === 0 ? (
          <div className="text-[12px] fp-soft py-3">
            هنوز هیچ اجرای بک‌تستی ذخیره نشده است.
          </div>
        ) : (
          <div className="fp-table-wrap">
            <table className="fp-table">
              <thead>
                <tr>
                  <th className="text-right">مشخصات اجرا</th>
                  <th className="text-center">وضعیت</th>
                  <th className="text-center">اسپرد</th>
                  <th className="text-center">تراز تایم بالا</th>
                  <th className="text-center">زمان ساخت</th>
                  <th className="text-center">عملیات</th>
                </tr>
              </thead>
              <tbody>
                {storedRuns.map((r) => {
                  const isSel = activeRunId === r.id;
                  const resumable = isRunResumable(r, activeRunIdInTab);
                  const statusLabel = formatRunProgressBadge(r);
                  return (
                    <tr
                      key={r.id}
                      style={isSel ? { backgroundColor: 'var(--fp-table-selected)' } : undefined}
                    >
                      <td className="font-bold fp-text">
                        {describeRun(r)}
                        {r.stepSec === 300 && (
                          <span className="fp-badge fp-badge-warn mr-1.5">گام ۵ دقیقه — دقیق نیست</span>
                        )}
                      </td>
                      <td className="text-center">
                        <span
                          className={`fp-badge fp-num ${
                            resumable ? 'fp-badge-warn' : 'fp-badge-profit'
                          }`}
                        >
                          {statusLabel}
                        </span>
                      </td>
                      <td dir="ltr" className="text-center fp-num fp-warn">
                        {r.spreadPips}p
                      </td>
                      <td dir="ltr" className="text-center fp-num fp-text-secondary">
                        {r.htfAlignment}
                      </td>
                      <td dir="ltr" className="text-center fp-num fp-muted">
                        {new Date(r.createdAtMs).toISOString().slice(0, 16).replace('T', ' ')}
                      </td>
                      <td>
                        <div className="flex flex-wrap items-center justify-center gap-1.5">
                          {resumable ? (
                            <>
                              <button
                                type="button"
                                disabled={runningBacktest}
                                onClick={() => void handleStartRun(r)}
                                className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold ${
                                  runningBacktest
                                    ? 'fp-well fp-soft cursor-not-allowed opacity-50'
                                    : 'fp-btn-profit cursor-pointer'
                                }`}
                              >
                                <Play className="w-3 h-3" />
                                <span>ادامه (Resume)</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onSelectRun(r.id)}
                                className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                                  isSel ? 'fp-btn-profit' : 'fp-btn-primary'
                                }`}
                              >
                                آمار تا اینجا
                              </button>
                              <button
                                type="button"
                                disabled={runningBacktest}
                                onClick={async () => {
                                  await backtestApi.finalizeRun(r.id, { earlyFinalize: true });
                                  await onRunsChanged(r.id);
                                  onNotify('اجرا با همین مقدار تکمیل و نهایی شد.');
                                }}
                                title="بستن تاریخ پایان روی آخرین تکه ذخیره‌شده و تبدیل به اجرای کامل"
                                className="fp-btn-secondary flex items-center gap-1 px-2 py-1 rounded text-[11px] font-bold cursor-pointer"
                              >
                                <CheckCircle2 className="w-3 h-3" />
                                <span>تکمیل با همین مقدار</span>
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectRun(r.id)}
                              className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                                isSel ? 'fp-btn-profit' : 'fp-btn-primary'
                              }`}
                            >
                              {isSel ? 'فعال در داشبورد' : 'نمایش آمار در داشبورد'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              await backtestApi.deleteRun(r.id);
                              await onRunsChanged();
                              onNotify('اجرای بک‌تست حذف شد.');
                            }}
                            className="p-1 rounded fp-muted hover:text-[var(--fp-loss)] cursor-pointer"
                            title="حذف اجرا"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
