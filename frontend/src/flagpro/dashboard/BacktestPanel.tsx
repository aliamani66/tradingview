import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Database,
  DownloadCloud,
  Play,
  Square,
  Trash2,
} from 'lucide-react';
import {
  backtestApi,
  CoverageInfo,
  DataGap,
  findDataGaps,
  ImportStatus,
  StoredRunSummary,
} from '../backtest/backtestApi';
import { HtfAlignment } from '../backtest/htfBuilder';
import {
  BacktestProgress,
  requiredDataRange,
  runBacktestInWorkers,
} from '../backtest/runner';
import { loadStoredSettings } from '../store/useFlagProStore';
import {
  buildRunSpec,
  checkRunnable,
  defaultInstrumentPrecision,
  defaultRunRange,
} from './backtestPanelLogic';
import { describeRun } from './dataSource';

export interface BacktestPanelProps {
  defaultSymbol: string;
  knownPointSize?: number;
  knownDigits?: number;
  storedRuns: StoredRunSummary[];
  activeRunId: string | null;
  onSelectRun: (runId: string) => void;
  onRunsChanged: (selectNewRunId?: string) => Promise<void>;
  onNotify: (msg: string) => void;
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

  // 2. Coverage state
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

  // Execution progress state
  const [runningBacktest, setRunningBacktest] = useState<boolean>(false);
  const [runStageText, setRunStageText] = useState<string>('');
  const [progress, setProgress] = useState<BacktestProgress | null>(null);
  const [runStartedAtMs, setRunStartedAtMs] = useState<number>(0);
  const [runError, setRunError] = useState<string>('');
  const abortRef = useRef<AbortController | null>(null);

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
        }
      }
    } catch {
      setCoverage({ symbol: sym, firstMs: 0, lastMs: 0, bars: 0, days: [] });
    } finally {
      setLoadingCoverage(false);
    }
  };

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

  const handleStartRun = async () => {
    setRunError('');
    if (!fromMs || !toMs || toMs <= fromMs) {
      setRunError('بازه تاریخ شروع و پایان معتبر نیست.');
      return;
    }
    const freshSettings = loadStoredSettings();
    const spec = buildRunSpec({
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

    const ac = new AbortController();
    abortRef.current = ac;
    setRunningBacktest(true);
    setRunStartedAtMs(Date.now());
    setProgress({ doneSteps: 0, totalSteps: Math.max(1, Math.ceil((toMs - fromMs) / (stepSec * 1000))) });
    setRunStageText('در حال بارگذاری کندل‌های ۱ دقیقه از مخزن بک‌تست...');

    try {
      const req = requiredDataRange(spec);
      const m1 = await backtestApi.loadM1(spec.symbol, req.fromMs, req.toMs, (loaded) => {
        setRunStageText(`بارگذاری کندل‌های ۱ دقیقه (${loaded.toLocaleString('en-US')} کندل)...`);
      });
      if (ac.signal.aborted) throw new Error('cancelled');

      setRunStageText('در حال اجرای گام‌به‌گام بدون نگاه به آینده (Walk-Forward)...');
      const result = await runBacktestInWorkers({
        spec,
        m1,
        signal: ac.signal,
        onProgress: (p) => setProgress(p),
      });

      setRunStageText('در حال ذخیره‌سازی نتایج در دیتابیس...');
      await backtestApi.saveRun(result, {
        gapsAccepted: gapsAccepted ? rangeGaps : [],
      });
      await onRunsChanged(spec.id);
      onNotify(
        `بک‌تست کامل و ذخیره شد (${result.trades.length.toLocaleString('en-US')} معامله در ${(
          result.stats.elapsedMs / 1000
        ).toFixed(1)} ثانیه).`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'cancelled') {
        onNotify('اجرای بک‌تست لغو شد.');
      } else {
        setRunError(msg);
      }
    } finally {
      setRunningBacktest(false);
      setRunStageText('');
      abortRef.current = null;
    }
  };

  const handleCancelRun = () => {
    abortRef.current?.abort();
  };

  const elapsedSec = runningBacktest && runStartedAtMs > 0
    ? Math.max(0, Math.floor((Date.now() - runStartedAtMs) / 1000))
    : 0;
  const pct =
    progress && progress.totalSteps > 0
      ? Math.min(100, (progress.doneSteps / progress.totalSteps) * 100)
      : 0;
  const estRemainSec =
    progress && progress.doneSteps > 50 && elapsedSec > 0
      ? Math.max(
          0,
          Math.round(
            ((progress.totalSteps - progress.doneSteps) / progress.doneSteps) * elapsedSec,
          ),
        )
      : null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* BLOCK 1: IMPORT HISTORY */}
        <div className="xl:col-span-6 fp-card p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] pb-2.5">
            <div>
              <h2 className="text-[14px] font-bold text-[#38bdf8] flex items-center gap-2">
                <DownloadCloud className="w-4 h-4 shrink-0" />
                <span>۱. واردکردن تاریخچه ۱ دقیقه (مخزن مجزای بک‌تست)</span>
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                فقط کندل‌های واقعی ۱ دقیقه بدون هیچ کندل ساختگی و بدون دست‌زدن به کش چارت زنده ذخیره می‌شوند.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px]">
            <label className="space-y-1">
              <span className="text-slate-400">نماد:</span>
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
              <span className="text-slate-400">منبع داده:</span>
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
              <span className="text-slate-400">از تاریخ (UTC):</span>
              <input
                type="date"
                value={importStartDate}
                onChange={(e) => setImportStartDate(e.target.value)}
                dir="ltr"
                className="fp-input fp-num w-full px-2.5 py-1.5"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">تا تاریخ (UTC):</span>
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
                <span className="text-slate-400">پراکسی اختیاری (مثال: http://127.0.0.1:10809):</span>
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="در صورت خالی بودن از تنظیم سیستم استفاده می‌شود"
                  dir="ltr"
                  className="fp-input fp-num w-full px-2.5 py-1.5 text-slate-200"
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
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0284c7] hover:bg-[#0369a1] text-white text-[12px] font-bold cursor-pointer"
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
                  className="px-2.5 py-1.5 rounded-lg bg-[#111a2e] hover:bg-slate-800 border border-slate-700/70 text-[11px] font-semibold text-amber-300 cursor-pointer"
                >
                  آرشیو ۱۲ ساله (MT5)
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleCancelImport()}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[12px] font-bold cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>توقف دانلود</span>
              </button>
            )}
          </div>

          {importStatus && (importStatus.running || importStatus.message || importStatus.error) && (
            <div className="rounded-lg bg-[#060911] border border-slate-800 p-2.5 space-y-1.5 text-[11.5px]">
              <div className="flex items-center justify-between">
                <span className="text-slate-300 font-semibold">
                  {importStatus.message || (importStatus.running ? 'در حال دریافت...' : 'پایان عملیات')}
                </span>
                <span dir="ltr" className="fp-num text-[#38bdf8] font-bold">
                  {importStatus.progressPct.toFixed(1)}% ({importStatus.completedDays}/{importStatus.totalDays}d ·{' '}
                  {importStatus.barsImported.toLocaleString('en-US')} bars)
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-[#38bdf8] transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, importStatus.progressPct))}%` }}
                />
              </div>
              {importStatus.error && (
                <div className="text-rose-400 font-semibold">{importStatus.error}</div>
              )}
            </div>
          )}
        </div>

        {/* BLOCK 2: COVERAGE & DATA GAPS */}
        <div className="xl:col-span-6 fp-card p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-[rgba(148,163,184,0.14)] pb-2.5">
            <div>
              <h2 className="text-[14px] font-bold text-emerald-400 flex items-center gap-2">
                <Database className="w-4 h-4 shrink-0" />
                <span>۲. پوشش داده مخزن بک‌تست ({coverage.symbol})</span>
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                بررسی کامل‌بودن کندل‌های ۱ دقیقه و شناسایی روزهای ناقص در بازه انتخابی (با احتساب ۸ هفته گرم‌شدن و ۵ روز خروج).
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refreshCoverage(symbol, false)}
              className="px-2.5 py-1 rounded-lg bg-[#111a2e] hover:bg-slate-800 border border-slate-700/70 text-[11px] text-slate-200 cursor-pointer"
            >
              {loadingCoverage ? '...' : 'بروزرسانی پوشش'}
            </button>
          </div>

          {coverage.bars <= 0 ? (
            <div className="p-4 rounded-lg bg-[#060911] border border-amber-500/30 text-amber-300 text-[12px]">
              هنوز هیچ کندل ۱ دقیقه‌ای برای <b>{symbol}</b> در مخزن بک‌تست وارد نشده است. ابتدا از بخش سمت راست تاریخچه (حدود ۴ تا ۶ ماه برای پوشش ۲ ماه بک‌تست + ۸ هفته گرم‌شدن) را وارد کنید.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2.5 rounded-lg bg-[#060911] border border-slate-800">
                  <div className="text-[10.5px] text-slate-400">اولین کندل</div>
                  <div dir="ltr" className="fp-num text-[13px] font-bold text-white mt-0.5">
                    {toUtcDateStr(coverage.firstMs)}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#060911] border border-slate-800">
                  <div className="text-[10.5px] text-slate-400">آخرین کندل</div>
                  <div dir="ltr" className="fp-num text-[13px] font-bold text-white mt-0.5">
                    {toUtcDateStr(coverage.lastMs)}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#060911] border border-slate-800">
                  <div className="text-[10.5px] text-slate-400">کل کندل‌های ۱ دقیقه</div>
                  <div dir="ltr" className="fp-num text-[13px] font-bold text-emerald-400 mt-0.5">
                    {coverage.bars.toLocaleString('en-US')}
                  </div>
                </div>
              </div>

              <div className="rounded-lg bg-[#060911] border border-slate-800 p-2.5 text-[11.5px]">
                {rangeGaps.length === 0 ? (
                  <div className="text-emerald-400 font-semibold">
                    هیچ روز کاری ناقصی در بازه موردنیاز بک‌تست دیده نشد.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="text-amber-300 font-bold flex items-center gap-1.5">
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
        <div className="border-b border-[rgba(148,163,184,0.14)] pb-2.5">
          <h2 className="text-[14.5px] font-bold text-amber-300 flex items-center gap-2">
            <Play className="w-4 h-4 shrink-0" />
            <span>۳. اجرای بک‌تست عمیق بدون نگاه به آینده (Walk-Forward روی همه تایم‌فریم‌ها)</span>
          </h2>
          <p className="text-[11.5px] text-slate-400 mt-0.5">
            در هر گام زمانی فقط کندل‌های بسته‌شده تا همان لحظه دیده می‌شوند و هر معامله با همان اسمی ثبت می‌شود که گره در لحظه ورود داشته است.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 text-[12px]">
          <label className="space-y-1">
            <span className="text-slate-400">شروع ورودها (UTC):</span>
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
            <span className="text-slate-400">پایان ورودها (UTC):</span>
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
            <span className="text-slate-400">گام ساعت شبیه‌سازی:</span>
            <select
              value={stepSec}
              onChange={(e) => setStepSec(Number(e.target.value) as 60 | 300)}
              className="fp-select w-full px-2.5 py-1.5 font-semibold"
            >
              <option value={60}>۱ دقیقه (دقیق)</option>
              <option value={300}>۵ دقیقه (سریع)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">اسپرد ثابت (پیپ):</span>
            <input
              type="number"
              min={0}
              step={0.1}
              value={spreadPips}
              onChange={(e) => setSpreadPips(Math.max(0, Number(e.target.value) || 0))}
              dir="ltr"
              className="fp-input fp-num w-full px-2.5 py-1.5 text-amber-300 font-bold"
            />
            <span className="block text-[10px] text-amber-300/80">
              با اسپرد واقعی بروکر تنظیم شود
            </span>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">تراز کندل‌های تایم بالا:</span>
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
            <span className="text-slate-400">اندازه پوینت (Point):</span>
            <input
              type="number"
              step="any"
              value={pointSize}
              onChange={(e) => setPointSize(Math.max(1e-6, Number(e.target.value) || 0.01))}
              dir="ltr"
              className="fp-input fp-num w-full px-2.5 py-1.5 text-slate-200"
            />
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">اعشار قیمت (Digits):</span>
            <input
              type="number"
              min={0}
              max={8}
              value={digits}
              onChange={(e) => setDigits(Math.max(0, Math.min(8, Math.round(Number(e.target.value) || 2))))}
              dir="ltr"
              className="fp-input fp-num w-full px-2.5 py-1.5 text-slate-200"
            />
          </label>
        </div>

        {/* Blocker warnings */}
        {blocker && (
          <div className="rounded-lg bg-amber-500/10 border border-amber-500/40 p-3 text-[12px] text-amber-200 space-y-2">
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
                <label className="flex items-center gap-2 font-bold text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gapsAccepted}
                    onChange={(e) => setGapsAccepted(e.target.checked)}
                    className="w-4 h-4 accent-amber-400"
                  />
                  <span>با همین داده اجرا شود</span>
                </label>
              </div>
            )}
          </div>
        )}

        {runError && (
          <div className="rounded-lg bg-rose-500/15 border border-rose-500/40 p-2.5 text-[12px] text-rose-300 font-semibold">
            خطا در اجرا: {runError}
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
                  ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer shadow-lg'
              }`}
            >
              <Play className="w-4 h-4" />
              <span>شروع اجرای بک‌تست عمیق</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCancelRun}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[12.5px] font-extrabold cursor-pointer"
            >
              <Square className="w-4 h-4" />
              <span>لغو اجرا</span>
            </button>
          )}

          {runningBacktest && progress && (
            <div className="flex-1 min-w-[260px] rounded-lg bg-[#060911] border border-slate-800 p-2.5 space-y-1.5 text-[11.5px]">
              <div className="flex items-center justify-between">
                <span className="text-slate-300 font-semibold">{runStageText}</span>
                <span dir="ltr" className="fp-num text-emerald-400 font-bold">
                  {progress.doneSteps.toLocaleString('en-US')} / {progress.totalSteps.toLocaleString('en-US')} ({pct.toFixed(1)}%)
                  {' · '}
                  {elapsedSec}s
                  {estRemainSec !== null ? ` (ETA ~${estRemainSec}s)` : ''}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* STORED RUNS LIST */}
      <div className="fp-card p-4 space-y-3">
        <h3 className="text-[14px] font-bold text-slate-200 flex items-center gap-2">
          <Database className="w-4 h-4 text-[#38bdf8] shrink-0" />
          <span>اجراهای بک‌تست ذخیره‌شده (<span className="fp-num">{storedRuns.length}</span>)</span>
        </h3>
        {storedRuns.length === 0 ? (
          <div className="text-[12px] text-slate-500 py-3">
            هنوز هیچ اجرای بک‌تستی ذخیره نشده است.
          </div>
        ) : (
          <div className="fp-table-wrap">
            <table className="fp-table">
              <thead>
                <tr>
                  <th className="text-right">مشخصات اجرا</th>
                  <th className="text-center">اسپرد</th>
                  <th className="text-center">تراز تایم بالا</th>
                  <th className="text-center">زمان ساخت</th>
                  <th className="text-center">عملیات</th>
                </tr>
              </thead>
              <tbody>
                {storedRuns.map((r) => {
                  const isSel = activeRunId === r.id;
                  return (
                    <tr
                      key={r.id}
                      className={isSel ? 'bg-[#0c4a6e]/35' : ''}
                    >
                      <td className="font-bold text-white">{describeRun(r)}</td>
                      <td dir="ltr" className="text-center fp-num text-amber-300">
                        {r.spreadPips}p
                      </td>
                      <td dir="ltr" className="text-center fp-num text-slate-300">
                        {r.htfAlignment}
                      </td>
                      <td dir="ltr" className="text-center fp-num text-slate-400">
                        {new Date(r.createdAtMs).toISOString().slice(0, 16).replace('T', ' ')}
                      </td>
                      <td>
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onSelectRun(r.id)}
                            className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                              isSel
                                ? 'bg-emerald-600 text-white'
                                : 'bg-[#0284c7] hover:bg-[#0369a1] text-white'
                            }`}
                          >
                            {isSel ? 'فعال در داشبورد' : 'نمایش آمار در داشبورد'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await backtestApi.deleteRun(r.id);
                              await onRunsChanged();
                              onNotify('اجرای بک‌تست حذف شد.');
                            }}
                            className="p-1 rounded text-slate-400 hover:text-rose-400 cursor-pointer"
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
