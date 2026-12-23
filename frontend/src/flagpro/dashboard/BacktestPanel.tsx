import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  Cpu,
  Database,
  DownloadCloud,
  Eye,
  Loader2,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Save,
  Settings2,
  Square,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  backtestApi,
  BacktestInventoryItem,
  BacktestPresetRecord,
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
import { loadStoredSettings, useFlagProStore } from '../store/useFlagProStore';
import { TF_TOP_DOWN_ORDER, FlagProTimeframe } from '../types';
import {
  applyBacktestTimeframeConfigToSettings,
  BacktestTfToggle,
  BacktestTimeframeConfig,
  buildPresetPayloadFromState,
  buildRunSpec,
  checkRunnable,
  defaultBacktestTimeframeConfig,
  defaultRunRange,
  deriveStepSecFromTimeframeConfig,
  extractPresetSettingsForApply,
  formatEngineSummaryLabel,
  formatExternalRunSummary,
  formatRunProgressBadge,
  findExternalRunningJobs,
  isPartialCompletedRun,
  isRunResumable,
  loadBacktestTimeframeConfig,
  presetRunRange,
  resetEngineSettingsToRecommended,
  resolveInstrumentPrecision,
  resolveResumeEngineSettings,
  saveBacktestTimeframeConfig,
  stepAccuracyWarning,
  toggleBacktestTimeframeField,
  RUN_RANGE_PRESETS,
} from './backtestPanelLogic';
import { describeRun } from './dataSource';
import { FpNumberField } from './FpNumberField';
import type { LockboxUiReport } from './validationLab';
import { LockboxBanner } from './LockboxBanner';

export interface BacktestRunLiveStatus {
  running: boolean;
  external?: boolean;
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

export type BacktestPanelSubTab = 'run' | 'data';

export interface BacktestPanelProps {
  defaultSymbol: string;
  knownSymbol?: string;
  knownPointSize?: number;
  knownDigits?: number;
  storedRuns: StoredRunSummary[];
  activeRunId: string | null;
  initialSubTab?: BacktestPanelSubTab;
  onSymbolChange?: (symbol: string) => void;
  onSelectRun: (runId: string) => void;
  onRunsChanged: (selectNewRunId?: string) => Promise<void>;
  onNotify: (msg: string) => void;
  onRunStatusChange?: (status: BacktestRunLiveStatus | null) => void;
  lockboxEnabled?: boolean;
  onToggleLockbox?: (next: boolean) => void;
  activeRunSpanInfo?: {
    minTimeMs: number;
    cutoffMs: number;
    maxTimeMs: number;
    devCount: number;
    vaultCount: number;
    purgedCount: number;
  } | null;
  basketRuleCount?: number;
  lockboxRevealed?: boolean;
  basketModifiedAfterReveal?: boolean;
  lockboxReport?: LockboxUiReport | null;
  onRevealLockbox?: () => void;
  onPreviewLockboxOnChart?: (ids: string[]) => void;
}

export const BacktestGapsInlineBanner: React.FC<{
  gapsCount: number;
  gapsAccepted: boolean;
  onChangeAccepted: (next: boolean) => void;
}> = ({ gapsCount, gapsAccepted, onChangeAccepted }) => (
  <div
    data-testid="backtest-gaps-inline-banner"
    className="fp-callout-warn rounded-lg px-3 py-1.5 text-[11.5px] inline-flex flex-wrap items-center gap-3 w-fit"
  >
    <span>
      در بازه موردنیاز <b className="fp-num">{gapsCount}</b> روز کاری با کندل کمتر از حد معمول وجود دارد.
    </span>
    <label className="inline-flex items-center gap-1.5 font-bold fp-text cursor-pointer shrink-0">
      <input
        type="checkbox"
        checked={gapsAccepted}
        onChange={(e) => onChangeAccepted(e.target.checked)}
        style={{ accentColor: 'var(--fp-warn)' }}
        className="w-3.5 h-3.5"
      />
      <span>با همین داده اجرا شود</span>
    </label>
  </div>
);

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
  knownSymbol,
  knownPointSize,
  knownDigits,
  storedRuns,
  activeRunId,
  initialSubTab = 'run',
  onSymbolChange,
  onSelectRun,
  onRunsChanged,
  onNotify,
  onRunStatusChange,
  lockboxEnabled = false,
  onToggleLockbox,
  activeRunSpanInfo = null,
  basketRuleCount = 0,
  lockboxRevealed = false,
  basketModifiedAfterReveal = false,
  lockboxReport = null,
  onRevealLockbox,
  onPreviewLockboxOnChart,
}) => {
  const initSym = defaultSymbol || 'XAUUSD';
  const storedCfg = useMemo(() => loadStoredSettings(), []);
  const [subTab, setSubTab] = useState<BacktestPanelSubTab>(initialSubTab);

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

  const initialBtCfg = useMemo(() => loadBacktestTimeframeConfig(storedCfg), []);
  // 3. Run form state
  const [runFromDate, setRunFromDate] = useState<string>('');
  const [runToDate, setRunToDate] = useState<string>('');
  const [btTfConfig, setBtTfConfig] = useState<BacktestTimeframeConfig>(() => initialBtCfg);
  const stepSec = deriveStepSecFromTimeframeConfig(btTfConfig);
  const [spreadPips, setSpreadPips] = useState<number>(
    storedCfg.estimatedSpreadPips ?? 0.8,
  );
  const [htfAlignment, setHtfAlignment] = useState<HtfAlignment>('ny_close');
  const initialPrecision = resolveInstrumentPrecision({
    symbol: initSym,
    defaultSymbol,
    knownSymbol,
    knownPointSize,
    knownDigits,
  });
  const [pointSize, setPointSize] = useState<number>(initialPrecision.pointSize);
  const [digits, setDigits] = useState<number>(initialPrecision.digits);
  const [gapsAccepted, setGapsAccepted] = useState<boolean>(false);

  // Saved presets state (N-17)
  const [presets, setPresets] = useState<BacktestPresetRecord[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [presetNameInput, setPresetNameInput] = useState<string>('');
  const [savingPreset, setSavingPreset] = useState<boolean>(false);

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
  const [calibrating, setCalibrating] = useState<boolean>(false);
  const calibrateAbortRef = useRef<AbortController | null>(null);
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

  const refreshPresets = async () => {
    try {
      const list = await backtestApi.listPresets();
      setPresets(list);
    } catch {
      // ignore transient errors
    }
  };

  const serverExecActiveRef = useRef<boolean>(false);
  const serverPollTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

  const stopServerPolling = () => {
    if (serverPollTimerRef.current !== null) {
      window.clearInterval(serverPollTimerRef.current);
      serverPollTimerRef.current = null;
    }
  };

  const startServerPolling = () => {
    stopServerPolling();
    serverExecActiveRef.current = true;
    serverPollTimerRef.current = window.setInterval(() => {
      void backtestApi
        .getServerRunProgress()
        .then((st) => {
          if (!mountedRef.current) return;
          if (st.chunkProgress) {
            const p = st.chunkProgress as ChunkedRunProgress;
            chunkProgressRef.current = p;
            setChunkProgress(p);
            setRunStageText(p.stageFa);
          }
          setStoppingMode(st.stoppingMode);
          if (!st.running) {
            stopServerPolling();
            serverExecActiveRef.current = false;
            disarmCancelConfirm();
            setRunningBacktest(false);
            setStoppingMode(null);
            setRunStageText('');
            activeRunIdRef.current = null;
            setActiveRunIdInTab(null);
            if (st.status === 'error' && st.error) {
              setRunError(st.error);
              onNotify(`خطا در اجرای بک‌تست: ${st.error}`);
            } else if (st.status === 'paused') {
              onNotify('اجرای بک‌تست در بک‌اند موقتاً متوقف و ذخیره شد.');
            } else if (st.status === 'cancelled') {
              onNotify('اجرای بک‌تست لغو و پاک شد.');
            } else if (st.status === 'completed') {
              const targetOpen =
                engineSettings.autoOpenOnComplete && st.runId ? st.runId : undefined;
              void onRunsChanged(targetOpen);
              onNotify('بک‌تست عمیق در بک‌اند کامل و ذخیره شد.');
              return;
            }
            void onRunsChanged();
          }
        })
        .catch(() => {});
    }, 1000);
  };

  useEffect(() => {
    mountedRef.current = true;
    void refreshInventory();
    void refreshPresets();
    void backtestApi
      .getServerRunProgress?.()
      ?.then((st) => {
        if (!mountedRef.current || !st?.running) return;
        serverExecActiveRef.current = true;
        activeRunIdRef.current = st.runId;
        setActiveRunIdInTab(st.runId);
        setRunningBacktest(true);
        setRunStartedAtMs(st.startedAtMs || Date.now());
        setStoppingMode(st.stoppingMode ?? null);
        if (st.chunkProgress) {
          const p = st.chunkProgress as ChunkedRunProgress;
          chunkProgressRef.current = p;
          setChunkProgress(p);
          setRunStageText(p.stageFa);
        }
        startServerPolling();
      })
      ?.catch(() => {});
    return () => {
      mountedRef.current = false;
      stopServerPolling();
    };
  }, []);

  const lastSyncedDefaultRef = useRef<string>(initSym);
  useEffect(() => {
    const cleanDef = (defaultSymbol || '').trim().toUpperCase();
    if (!cleanDef || runningBacktest) return;
    if (cleanDef !== lastSyncedDefaultRef.current) {
      lastSyncedDefaultRef.current = cleanDef;
      setSymbol(cleanDef);
      setGapsAccepted(false);
    }
  }, [defaultSymbol, runningBacktest]);

  useEffect(() => {
    const prec = resolveInstrumentPrecision({
      symbol,
      defaultSymbol,
      knownSymbol,
      knownPointSize,
      knownDigits,
    });
    setPointSize(prec.pointSize);
    setDigits(prec.digits);
  }, [symbol, defaultSymbol, knownSymbol, knownPointSize, knownDigits]);

  const skipNextDefaultDatesRef = useRef<boolean>(false);

  useEffect(() => {
    setGapsAccepted(false);
    const shouldApplyDefaultDates = !skipNextDefaultDatesRef.current;
    skipNextDefaultDatesRef.current = false;
    void refreshCoverage(symbol, shouldApplyDefaultDates);
  }, [symbol]);

  const handleToggleBtTf = (tf: FlagProTimeframe, field: keyof BacktestTfToggle) => {
    setBtTfConfig((prev) => {
      const next = toggleBacktestTimeframeField(prev, tf, field);
      saveBacktestTimeframeConfig(next);
      return next;
    });
  };

  const handleResetBtTfs = () => {
    const next = defaultBacktestTimeframeConfig(loadStoredSettings());
    saveBacktestTimeframeConfig(next);
    setBtTfConfig(next);
  };

  const handleApplyPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    const found = presets.find((p) => p.id === presetId);
    if (!found) return;
    const applied = extractPresetSettingsForApply(found);
    saveBacktestTimeframeConfig(applied.btTfConfig);
    setBtTfConfig(applied.btTfConfig);
    setSpreadPips(applied.spreadPips);
    setHtfAlignment(applied.htfAlignment);
    if (applied.symbol && applied.symbol !== symbol) {
      skipNextDefaultDatesRef.current = Boolean(applied.runFromDate || applied.runToDate);
      setSymbol(applied.symbol);
      setGapsAccepted(false);
      onSymbolChange?.(applied.symbol);
    }
    if (applied.runFromDate) setRunFromDate(applied.runFromDate);
    if (applied.runToDate) setRunToDate(applied.runToDate);
    useFlagProStore.getState().updateSettings(applied.baseSettings);
    setPresetNameInput(found.name);
    onNotify(`پریست «${found.name}» اعمال شد.`);
  };

  const handleSavePreset = async () => {
    const name = presetNameInput.trim();
    if (!name) {
      onNotify('ابتدا یک نام برای پریست وارد کنید.');
      return;
    }
    setSavingPreset(true);
    try {
      const payload = buildPresetPayloadFromState({
        name,
        symbol,
        spreadPips,
        htfAlignment,
        btTfConfig,
        baseSettings: loadStoredSettings(),
        runFromDate,
        runToDate,
      });
      const saved = await backtestApi.savePreset(payload);
      await refreshPresets();
      setSelectedPresetId(saved.id);
      setPresetNameInput(saved.name);
      onNotify(`پریست «${saved.name}» ذخیره شد و از طریق بات قابل اجراست.`);
    } catch (err) {
      onNotify(`خطا در ذخیرهٔ پریست: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeletePreset = async () => {
    if (!selectedPresetId) return;
    const found = presets.find((p) => p.id === selectedPresetId);
    try {
      await backtestApi.deletePreset(selectedPresetId);
      await refreshPresets();
      setSelectedPresetId('');
      if (found && presetNameInput.trim() === found.name) {
        setPresetNameInput('');
      }
      onNotify('پریست حذف شد.');
    } catch (err) {
      onNotify(`خطا در حذف پریست: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleCommitSymbol = (rawSym: string) => {
    const clean = rawSym.trim().toUpperCase();
    if (!clean) return;
    setSymbol(clean);
    setGapsAccepted(false);
    lastSyncedDefaultRef.current = clean;
    onSymbolChange?.(clean);
  };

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

  const readAbortReason = (): 'pause' | 'cancel' => abortReasonRef.current;

  const handleStartRun = async (resumeRun?: StoredRunSummary) => {
    setRunError('');
    const isResume = Boolean(resumeRun);
    if (!resumeRun) {
      if (!fromMs || !toMs || toMs <= fromMs) {
        setRunError('بازه تاریخ شروع و پایان معتبر نیست.');
        return;
      }
    }

    const ac = new AbortController();
    abortRef.current = ac;
    abortReasonRef.current = 'cancel';
    const initialRunId = resumeRun?.id ?? `run_${symbol.trim().toUpperCase()}_${Date.now()}`;
    activeRunIdRef.current = initialRunId;
    setActiveRunIdInTab(initialRunId);
    setRunningBacktest(true);
    setRunStartedAtMs(Date.now());

    const initSpan = resumeRun ? Math.max(1, resumeRun.toMs - resumeRun.fromMs) : 1;
    const initDoneMs = resumeRun
      ? Math.max(0, (resumeRun.completedUntilMs ?? resumeRun.fromMs) - resumeRun.fromMs)
      : 0;
    const initPct = resumeRun ? Math.min(99, Math.max(0, Math.round((initDoneMs / initSpan) * 100))) : 0;

    const initProgress: ChunkedRunProgress = {
      chunkIdx: resumeRun?.chunksDone ?? 0,
      chunksDone: resumeRun?.chunksDone ?? 0,
      chunksTotal: Math.max(1, resumeRun?.chunksTotal ?? preflightEstimate.chunksTotal),
      overallPct: initPct,
      stage: 'loading',
      stageFa: isResume
        ? 'در حال دریافت وضعیت تکهٔ قبلی و ادامهٔ اجرا...'
        : 'در حال آماده‌سازی تکه اول...',
      completedUntilMs: resumeRun?.completedUntilMs ?? fromMs,
      savedTradesCount: resumeRun?.tradesCount ?? 0,
    };
    chunkProgressRef.current = initProgress;
    setChunkProgress(initProgress);
    setRunStageText(initProgress.stageFa);

    try {
      let effectiveResumeRun = resumeRun;
      if (resumeRun && (resumeRun.chunksDone ?? 0) > 0 && !resumeRun.meta?.htfCarry) {
        effectiveResumeRun = await backtestApi.getRun(resumeRun.id, {
          includeCarry: true,
          includeTrades: false,
        });
      }
      if (ac.signal.aborted) {
        throw new Error('cancelled');
      }

      const freshSettings = loadStoredSettings();
      const runStepSec: 60 | 300 = effectiveResumeRun
        ? effectiveResumeRun.stepSec === 300
          ? 300
          : 60
        : stepSec;
      const baseWithBacktestTfs = applyBacktestTimeframeConfigToSettings(
        freshSettings,
        btTfConfig,
        runStepSec,
      );

      let spec;
      if (effectiveResumeRun) {
        const rMeta = (effectiveResumeRun.meta || {}) as Record<string, unknown>;
        spec = {
          ...buildRunSpec({
            symbol: effectiveResumeRun.symbol,
            fromMs: effectiveResumeRun.fromMs,
            toMs: effectiveResumeRun.toMs,
            stepSec: runStepSec,
            spreadPips: effectiveResumeRun.spreadPips,
            htfAlignment: effectiveResumeRun.htfAlignment,
            pointSize: typeof rMeta.pointSize === 'number' ? rMeta.pointSize : pointSize,
            digits: typeof rMeta.digits === 'number' ? rMeta.digits : digits,
            base: baseWithBacktestTfs,
            respectTimeframeToggles: true,
          }),
          id: effectiveResumeRun.id,
        };
      } else {
        spec = buildRunSpec({
          symbol: symbol.trim().toUpperCase(),
          fromMs,
          toMs,
          stepSec,
          spreadPips,
          htfAlignment,
          pointSize,
          digits,
          base: baseWithBacktestTfs,
          respectTimeframeToggles: true,
        });

        const blk = checkRunnable({
          cov: coverage,
          importRunning: Boolean(importStatus?.running),
          spec,
          gapsAccepted,
        });
        if (blk) return;
      }

      activeRunIdRef.current = spec.id;
      setActiveRunIdInTab(spec.id);

      const started = await backtestApi.startServerRun({
        spec,
        engineSettings: resolveResumeEngineSettings(engineSettings, effectiveResumeRun),
        ...(effectiveResumeRun ? { resumeRunId: effectiveResumeRun.id } : {}),
        gapsAccepted: !isResume && gapsAccepted ? rangeGaps : [],
        coresOverride: cpuAdvisor.detectedCores,
      });
      if (!started.started) {
        throw new Error(
          started.reason === 'already_running'
            ? 'یک بک‌تست هم‌اکنون در بک‌اند در حال اجراست.'
            : 'شروع اجرای بک‌تست در بک‌اند ناموفق بود.',
        );
      }
      startServerPolling();
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'cancelled') {
        const killId = activeRunIdRef.current;
        const pausedBeforeStart = isResume && readAbortReason() === 'pause';
        if (killId && !pausedBeforeStart) {
          await backtestApi.deleteRun(killId).catch(() => {});
        }
        await onRunsChanged();
        onNotify(
          pausedBeforeStart
            ? 'ادامه اجرا متوقف شد و وضعیت قبلی در دیتابیس محفوظ ماند.'
            : 'اجرای بک‌تست لغو و پاک شد.',
        );
      } else {
        await onRunsChanged();
        setRunError(msg);
        onNotify(`خطا در اجرای بک‌تست: ${msg}`);
      }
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
    if (serverExecActiveRef.current) {
      disarmCancelConfirm();
      setStoppingMode('pausing');
      setRunStageText('در حال توقف موقت و ذخیره وضعیت...');
      void backtestApi.pauseServerRun().catch(() => {});
      return;
    }
    if (!abortRef.current) return;
    disarmCancelConfirm();
    setStoppingMode('pausing');
    setRunStageText('در حال توقف موقت و ذخیره وضعیت...');
    abortReasonRef.current = 'pause';
    abortRef.current.abort();
  };

  const handleCancelRun = () => {
    if (!serverExecActiveRef.current && !abortRef.current) return;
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
    if (serverExecActiveRef.current) {
      void backtestApi.cancelServerRun().catch(() => {});
      return;
    }
    abortReasonRef.current = 'cancel';
    abortRef.current?.abort();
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
      <div className="fp-tabs-shell">
        <div role="tablist" aria-label="بخش‌های بک‌تست عمیق" className="fp-tabs-bar">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'run'}
            onClick={() => setSubTab('run')}
            style={{ '--fp-tab-accent': 'var(--fp-warn)' } as React.CSSProperties}
            className="fp-tab-btn"
          >
            <Play className="w-3.5 h-3.5 shrink-0" />
            <span>▶ اجرای بک‌تست، تنظیمات و لیست اجراها</span>
            <span className={`fp-badge fp-num ${subTab === 'run' ? 'fp-badge-accent' : 'fp-badge-neutral'}`}>
              {storedRuns.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'data'}
            onClick={() => setSubTab('data')}
            style={{ '--fp-tab-accent': 'var(--fp-accent)' } as React.CSSProperties}
            className="fp-tab-btn"
          >
            <DownloadCloud className="w-3.5 h-3.5 shrink-0" />
            <span>📥 دانلود و مخزن دیتای ۱ دقیقه</span>
            <span className={`fp-badge fp-num ${subTab === 'data' ? 'fp-badge-profit' : 'fp-badge-neutral'}`}>
              {inventory.length}
            </span>
            {importStatus?.running && (
              <span className="fp-badge fp-badge-warn fp-num">
                در حال دانلود {importStatus.progressPct.toFixed(0)}%
              </span>
            )}
          </button>
        </div>
      </div>

      {subTab === 'run' && (
        <>
          {onToggleLockbox && (
            <label className="fp-card flex items-center gap-2 p-3 text-xs cursor-pointer">
              <input type="checkbox" checked={lockboxEnabled}
                onChange={event => onToggleLockbox(event.target.checked)} />
              قفل کردن ۲۰٪ پایانی بک‌تست برای آزمون نهایی سبد
            </label>
          )}
          {lockboxEnabled && activeRunSpanInfo && (
            <LockboxBanner
              testId="backtest-lockbox-card"
              activeRunSpanInfo={activeRunSpanInfo}
              basketRuleCount={basketRuleCount}
              lockboxRevealed={lockboxRevealed}
              basketModifiedAfterReveal={basketModifiedAfterReveal}
              lockboxReport={lockboxReport}
              onRevealLockbox={onRevealLockbox}
              onPreviewTradesOnChart={onPreviewLockboxOnChart}
            />
          )}
          {/* BLOCK 3: RUN WALK-FORWARD BACKTEST */}
          <div className="fp-card p-4 space-y-3.5">
            <div style={{ borderColor: 'var(--fp-border)' }} className="border-b pb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14.5px] font-bold fp-warn flex items-center gap-2">
                  <Play className="w-4 h-4 shrink-0" />
                  <span>اجرای بک‌تست عمیق بدون نگاه به آینده (Walk-Forward روی همه تایم‌فریم‌ها)</span>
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

            {/* Direct Symbol Selector & Coverage Summary (N-20) */}
            <div className="fp-well rounded-lg px-3 py-2 flex flex-wrap items-center gap-2.5 text-[11.5px]">
              <label className="inline-flex items-center gap-1.5">
                <span className="fp-muted font-bold">جفت‌ارز / نماد:</span>
                <input
                  list="bt-symbols-list"
                  aria-label="نماد بک‌تست"
                  value={symbol}
                  onChange={(e) => {
                    const next = e.target.value.toUpperCase();
                    setSymbol(next);
                    if (
                      inventory.some((it) => it.symbol.toUpperCase() === next.trim()) ||
                      COMMON_SYMBOLS.includes(next.trim())
                    ) {
                      lastSyncedDefaultRef.current = next.trim();
                      onSymbolChange?.(next.trim());
                    }
                  }}
                  onBlur={(e) => handleCommitSymbol(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCommitSymbol(e.currentTarget.value);
                  }}
                  dir="ltr"
                  className="fp-input fp-num w-28 px-2 py-1 font-bold"
                />
                <datalist id="bt-symbols-list">
                  {COMMON_SYMBOLS.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </label>

              {inventory.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  {inventory.map((item) => {
                    const isActiveSym = item.symbol.toUpperCase() === symbol.trim().toUpperCase();
                    return (
                      <button
                        key={item.symbol}
                        type="button"
                        onClick={() => handleCommitSymbol(item.symbol)}
                        dir="ltr"
                        className={`fp-num px-2 py-0.5 rounded font-bold text-[11px] cursor-pointer ${
                          isActiveSym ? 'fp-btn-primary' : 'fp-btn-secondary fp-text-secondary'
                        }`}
                      >
                        {item.symbol}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="mr-auto flex items-center gap-2 text-[11px]">
                {coverage.bars > 0 ? (
                  <span dir="ltr" className="fp-badge fp-badge-profit fp-num">
                    موجود در مخزن: {toUtcDateStr(coverage.firstMs)} → {toUtcDateStr(coverage.lastMs)} ·{' '}
                    {coverage.bars.toLocaleString('en-US')} کندل
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSubTab('data')}
                    className="fp-btn-secondary fp-warn px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer"
                  >
                    رفتن به تب دانلود دیتا ←
                  </button>
                )}
              </div>
            </div>

            {blocker?.kind === 'gaps' && (
              <BacktestGapsInlineBanner
                gapsCount={blocker.gaps.length}
                gapsAccepted={gapsAccepted}
                onChangeAccepted={setGapsAccepted}
              />
            )}

            {/* Saved Presets Bar (N-17) */}
            <div
              data-testid="backtest-presets-bar"
              className="fp-well rounded-lg px-3 py-2 flex flex-wrap items-center gap-2 text-[11.5px]"
            >
              <div className="flex items-center gap-1.5 font-bold fp-text-secondary">
                <Bookmark className="w-3.5 h-3.5 fp-accent shrink-0" />
                <span>پریست تنظیمات:</span>
              </div>
              <select
                aria-label="انتخاب پریست تنظیمات"
                value={selectedPresetId}
                onChange={(e) => handleApplyPreset(e.target.value)}
                className="fp-select px-2.5 py-1 font-semibold min-w-[170px]"
              >
                <option value="">-- انتخاب پریست ذخیره‌شده --</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.stepSec === 300 ? '5m+' : '1m+'} · {p.spreadPips}p)
                  </option>
                ))}
              </select>
              {selectedPresetId && (
                <button
                  type="button"
                  onClick={() => void handleDeletePreset()}
                  title="حذف پریست انتخاب‌شده"
                  className="fp-btn-secondary p-1.5 rounded fp-loss cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              <div className="flex flex-wrap items-center gap-1.5 mr-auto">
                <input
                  type="text"
                  value={presetNameInput}
                  onChange={(e) => setPresetNameInput(e.target.value)}
                  placeholder="نام پریست جدید (مثلاً طلا ۵ دقیقه)..."
                  className="fp-input px-2.5 py-1 w-52 text-[11.5px]"
                />
                <button
                  type="button"
                  disabled={savingPreset}
                  onClick={() => void handleSavePreset()}
                  className="fp-btn-primary flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>ذخیره پریست</span>
                </button>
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
                  <div className="flex items-center gap-1.5">
                    {calibrating ? (
                      <button
                        type="button"
                        onClick={() => calibrateAbortRef.current?.abort()}
                        className="fp-btn-danger flex items-center gap-1 px-2 py-1 rounded text-[11px] font-bold cursor-pointer"
                      >
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>در حال کالیبره بک‌اند... (لغو)</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={runningBacktest || calibrating}
                        onClick={async () => {
                          const ac = new AbortController();
                          calibrateAbortRef.current = ac;
                          setCalibrating(true);
                          try {
                            const res = await backtestApi.calibrateServerHardware(
                              { stepSec },
                              ac.signal,
                            );
                            updateEngineSettings({
                              workerMode: 'smart_auto',
                              calibratedWorkers: res.recommendedWorkers,
                              calibratedBarsPerSec: res.barsPerSec,
                              calibratedAtMs: res.calibratedAtMs,
                              chunkDays: res.chunkDays,
                              interChunkCooldownMs: res.interChunkCooldownMs,
                            });
                            onNotify(
                              `کالیبره بک‌اند انجام شد: ${res.recommendedWorkers} کارگر · تکه ${res.chunkDays} روز (${res.barsPerSec} کندل/ثانیه)`,
                            );
                          } catch (err) {
                            if (!ac.signal.aborted) {
                              const msg = err instanceof Error ? err.message : String(err);
                              onNotify(`خطا در کالیبراسیون بک‌اند: ${msg}`);
                            }
                          } finally {
                            setCalibrating(false);
                            calibrateAbortRef.current = null;
                          }
                        }}
                        className={`fp-btn-secondary flex items-center gap-1 px-2 py-1 rounded text-[11px] font-bold ${
                          runningBacktest ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                        }`}
                        title="سنجش واقعی کارگرهای Node.js روی همین بک‌اند"
                      >
                        <span>⚡ کالیبرهٔ هوشمند بک‌اند (Smart Auto)</span>
                      </button>
                    )}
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
                      {engineSettings.calibratedWorkers ? (
                        <button
                          type="button"
                          onClick={() => updateEngineSettings({ workerMode: 'smart_auto' })}
                          className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                            engineSettings.workerMode === 'smart_auto' ? 'fp-btn-primary' : 'fp-btn-secondary'
                          }`}
                        >
                          هوشمند ({engineSettings.calibratedWorkers})
                        </button>
                      ) : null}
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

            {/* Visible Independent Backtest Timeframe & Structure Toggles */}
            <div
              data-testid="backtest-tf-settings"
              className="fp-well rounded-lg p-3 space-y-2 text-[11.5px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold fp-text-secondary flex items-center gap-2">
                  <Settings2 className="w-3.5 h-3.5 fp-accent shrink-0" />
                  <span>تنظیمات تایم‌فریم‌های بک‌تست (مستقل از چارت زنده):</span>
                  <span
                    className="fp-badge fp-badge-accent"
                    title={stepAccuracyWarning(stepSec) ?? undefined}
                  >
                    {stepSec === 300 ? 'تایم ورود: ۵ دقیقه (۵m+ بدون ۱m)' : 'تایم ورود: ۱ دقیقه (1m+ کامل)'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleResetBtTfs}
                  className="fp-btn-secondary flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>بازنشانی تایم‌ها</span>
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                {TF_TOP_DOWN_ORDER.map((tf) => {
                  const cfg = btTfConfig.tfs[tf];
                  return (
                    <div
                      key={tf}
                      className="fp-card rounded-lg p-2 space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span dir="ltr" className="fp-num font-extrabold text-[12px] fp-text">
                          {tf}
                        </span>
                      </div>
                      <div className="space-y-1 text-[10.5px]">
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={cfg.showBoxes}
                            onChange={() => handleToggleBtTf(tf, 'showBoxes')}
                          />
                          <span>باکس/معامله</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={cfg.useAsIndepPivot}
                            onChange={() => handleToggleBtTf(tf, 'useAsIndepPivot')}
                          />
                          <span>IP مستقل</span>
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={cfg.showMouth}
                            onChange={() => handleToggleBtTf(tf, 'showMouth')}
                          />
                          <span>دهانه (Mouth)</span>
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-[12px]">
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
            {blocker && blocker.kind !== 'gaps' && (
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
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-bold fp-text flex items-center gap-2">
                <Database className="w-4 h-4 fp-accent shrink-0" />
                <span>اجراهای بک‌تست ذخیره‌شده (<span className="fp-num">{storedRuns.length}</span>)</span>
              </h3>
              <button
                type="button"
                onClick={() => void onRunsChanged()}
                title="به‌روزرسانی لیست اجراهای بک‌تست"
                className="fp-btn-secondary flex items-center gap-1 px-2 py-1 rounded text-[11px] font-bold cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>بروزرسانی</span>
              </button>
            </div>
            {!runningBacktest && findExternalRunningJobs(storedRuns, activeRunIdInTab).length > 0 && (
              <div
                data-testid="external-backtest-banner"
                className="fp-callout-profit rounded-lg px-3 py-2 text-[11.5px] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 font-bold fp-profit">
                  <span
                    className="w-2 h-2 rounded-full animate-pulse shrink-0"
                    style={{ backgroundColor: 'var(--fp-profit)' }}
                  />
                  <span>
                    {findExternalRunningJobs(storedRuns, activeRunIdInTab)
                      .map((r) => formatExternalRunSummary(r))
                      .join(' | ')}
                  </span>
                </div>
                <span className="text-[10.5px] fp-muted">به‌روزرسانی خودکار هر ۸ ثانیه</span>
              </div>
            )}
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
                              <span className="fp-badge fp-badge-accent mr-1.5">۵m به بالا (بدون ۱m)</span>
                            )}
                          </td>
                          <td className="text-center">
                            <span
                              className={`fp-badge fp-num ${
                                resumable || isPartialCompletedRun(r) ? 'fp-badge-warn' : 'fp-badge-profit'
                              }`}
                            >
                              {statusLabel}
                            </span>
                            {r.status === 'running' && r.id !== activeRunIdInTab && (
                              <span className="fp-badge fp-badge-profit fp-num mr-1">
                                در حال اجرا{r.chunksTotal && r.chunksTotal > 0 ? ` (${r.chunksDone ?? 0}/${r.chunksTotal})` : ''}
                              </span>
                            )}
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
        </>
      )}

      {subTab === 'data' && (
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
                  onChange={(e) => {
                    const next = e.target.value.toUpperCase();
                    setSymbol(next);
                    if (
                      inventory.some((it) => it.symbol.toUpperCase() === next.trim()) ||
                      COMMON_SYMBOLS.includes(next.trim())
                    ) {
                      lastSyncedDefaultRef.current = next.trim();
                      onSymbolChange?.(next.trim());
                    }
                  }}
                  onBlur={(e) => handleCommitSymbol(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCommitSymbol(e.currentTarget.value);
                  }}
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
                        onClick={() => handleCommitSymbol(item.symbol)}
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
      )}
    </div>
  );
};
