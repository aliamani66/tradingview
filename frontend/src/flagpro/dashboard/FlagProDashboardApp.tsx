import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import {
  backtestApi,
  StoredRunSummary,
} from '../backtest/backtestApi';
import { BacktestTrade } from '../backtest/tradePass';
import { formatPickedKingsCsv } from '../engine/tradeFilters';
import { buildFlagProTradesCsv } from '../engine/tradeSimulator';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';
import {
  deleteScenarioFromDb,
  fetchFlagProSnapshotFromDb,
  fetchFlagProSymbols,
  fetchSavedScenariosFromDb,
  isChartTabOpen,
  saveScenarioToDb,
  sendDashboardCommandToChart,
  StoredSymbolSummary,
  subscribeFlagProSync,
} from '../sync/flagProSyncBus';
import {
  FlagProComputedSnapshot,
  SavedDashboardScenario,
  SimulatedTradeSetup,
  StopLossMode,
  ZoneLockSettings,
} from '../types';
import {
  AntiSlFilterId,
  buildAntiSlFilterAudit,
  buildChainAnalytics,
  buildFourSlModeBattle,
  buildPatternKingsLeaderboard,
  buildPeriodBreakdowns,
  buildScaleOutComparison,
  computePortfolioSimulation,
  DashboardMoneyConfig,
  defaultPipValuePerStdLot,
  EvaluatedMoneyTrade,
  ExitStrategyModel,
  setupMatchesAnyAntiSlFilter,
} from './analyticsEngine';
import {
  extractTopStrategies,
  loadAnalyzerRules,
} from './backtestAnalyzer';
import {
  AnalyzerDashboardFilter,
  BacktestAnalyzerView,
} from './BacktestAnalyzerView';
import { BacktestPanel } from './BacktestPanel';
import { DashboardChainsTab } from './DashboardChainsTab';
import { DashboardEquityTab } from './DashboardEquityTab';
import { DashboardHeaderKpis } from './DashboardHeaderKpis';
import { DashboardKingsTab } from './DashboardKingsTab';
import { DashboardMonitoringTabs } from './DashboardMonitoringTabs';
import { DashboardOptimizationTabs } from './DashboardOptimizationTabs';
import { DashboardSidebar } from './DashboardSidebar';
import { DashboardTabId, DatasetScopeMode } from './dashboardTypes';
import {
  DashboardSource,
  isBacktestSnapshot,
  runToSnapshot,
} from './dataSource';
import { formatEquityDateTime, getEquityTimeSpan } from './equityDateAxis';
import { buildMouthDpTable } from './mouthDpTable';
import {
  buildNodeTypeTable,
  splitTimeMs,
} from './nodeTypeTable';
import { TableSortState } from './tableSort';
import './dashboard.css';

const LS_DASHBOARD_SOURCE_KEY = 'flagpro_dashboard_source_v1';

function loadInitialDashboardSource(): DashboardSource {
  try {
    const raw = localStorage.getItem(LS_DASHBOARD_SOURCE_KEY);
    if (!raw) return { kind: 'live' };
    const parsed = JSON.parse(raw);
    if (parsed?.kind === 'run' && typeof parsed.runId === 'string' && parsed.runId) {
      return { kind: 'run', runId: parsed.runId };
    }
  } catch {}
  return { kind: 'live' };
}

function persistDashboardSource(src: DashboardSource): void {
  try {
    localStorage.setItem(LS_DASHBOARD_SOURCE_KEY, JSON.stringify(src));
  } catch {}
}

export const FlagProDashboardApp: React.FC = () => {
  const initialSymbol =
    new URLSearchParams(window.location.search).get('symbol') || '';

  const [activeTab, setActiveTab] = useState<DashboardTabId>('equity');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol);
  const [storedSymbols, setStoredSymbols] = useState<StoredSymbolSummary[]>([]);
  const [storedRuns, setStoredRuns] = useState<StoredRunSummary[]>([]);
  const [dataSource, setDataSourceState] = useState<DashboardSource>(
    loadInitialDashboardSource
  );
  const [minSample, setMinSample] = useState<number>(30);
  const [analyzerFilter, setAnalyzerFilter] =
    useState<AnalyzerDashboardFilter | null>(null);
  const [autoSmartPaused, setAutoSmartPaused] = useState<boolean>(false);
  const [enabledAntiSlFilters, setEnabledAntiSlFilters] = useState<Set<AntiSlFilterId>>(() => {
    try {
      const raw = localStorage.getItem('flagpro_antisl_filters_v1');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr as AntiSlFilterId[]);
      }
    } catch {}
    return new Set();
  });

  const updateAntiSlFilters = (next: Set<AntiSlFilterId>) => {
    setEnabledAntiSlFilters(next);
    try {
      localStorage.setItem(
        'flagpro_antisl_filters_v1',
        JSON.stringify(Array.from(next))
      );
    } catch {}
  };

  const toggleAntiSlFilter = (id: AntiSlFilterId) => {
    const next = new Set(enabledAntiSlFilters);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    updateAntiSlFilters(next);
  };

  const [tableSorts, setTableSorts] = useState<Record<string, TableSortState>>({});
  const toggleTblSort = (tbl: string, key: string) => {
    setTableSorts((prev) => {
      const cur = prev[tbl];
      return {
        ...prev,
        [tbl]: cur && cur.key === key ? { key, desc: !cur.desc } : { key, desc: true },
      };
    });
  };
  const tblArrow = (tbl: string, key: string) => {
    const cur = tableSorts[tbl];
    return cur && cur.key === key ? (cur.desc ? ' ↓' : ' ↑') : '';
  };

  const [snapshot, setSnapshot] = useState<FlagProComputedSnapshot | null>(null);
  const [savedScenarios, setSavedScenarios] = useState<SavedDashboardScenario[]>([]);
  const [syncPulseAt, setSyncPulseAt] = useState<number>(Date.now());
  const [toast, setToast] = useState<string | null>(null);

  // Money & Simulation Controls
  const [scopeMode, setScopeMode] = useState<DatasetScopeMode>('chart_filtered');
  const [startingBalance, setStartingBalance] = useState<number>(100);
  const [lotSize, setLotSize] = useState<number>(0.04);
  const [pipValuePerStdLot, setPipValuePerStdLot] = useState<number>(10);
  const [commissionPerLot, setCommissionPerLot] = useState<number>(6);
  const [exitModel, setExitModel] = useState<ExitStrategyModel>('scale_out_be');
  const [slModeOverride, setSlModeOverride] = useState<StopLossMode>('atr_buffer');
  const [showDrawdown, setShowDrawdown] = useState<boolean>(true);
  // Kings/node/mouth tables default to the raw pool; this switches them to the active-filter trades.
  const [tablesUseActiveFilter, setTablesUseActiveFilter] = useState<boolean>(false);

  // Custom Kings Picker & Journal Filters
  const [pickedKingKeys, setPickedKingKeys] = useState<string[]>([]);
  const [newScenarioName, setNewScenarioName] = useState<string>('');
  const [journalSearch, setJournalSearch] = useState<string>('');
  const [journalTfFilter, setJournalTfFilter] = useState<string>('ALL');
  const [journalOutcomeFilter, setJournalOutcomeFilter] = useState<string>('ALL');

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3200);
  };

  useEffect(() => {
    document.title = `داشبورد تحلیلی FlagPro ${snapshot?.symbol ? `— ${snapshot.symbol}` : ''}`;
  }, [snapshot?.symbol]);

  useEffect(() => {
    const sym = snapshot?.symbol || selectedSymbol;
    if (sym) setPipValuePerStdLot(defaultPipValuePerStdLot(sym));
  }, [snapshot?.symbol, selectedSymbol]);

  const setDataSource = (next: DashboardSource) => {
    const changed =
      next.kind !== dataSource.kind ||
      (next.kind === 'run' &&
        dataSource.kind === 'run' &&
        next.runId !== dataSource.runId);
    setDataSourceState(next);
    persistDashboardSource(next);
    if (next.kind === 'run') {
      setScopeMode('raw_unfiltered');
    }
    if (changed) {
      setAutoSmartPaused(false);
    }
  };

  const refreshRunsList = async (selectNewRunId?: string) => {
    try {
      const runs = await backtestApi.listRuns();
      runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
      setStoredRuns(runs);
      if (selectNewRunId) {
        setDataSource({ kind: 'run', runId: selectNewRunId });
      } else if (
        dataSource.kind === 'run' &&
        !runs.some((r) => r.id === dataSource.runId)
      ) {
        setDataSource({ kind: 'live' });
      }
    } catch {
      setStoredRuns([]);
    }
  };

  const reloadFromDatabase = async (symOverride?: string) => {
    const targetSym = symOverride ?? selectedSymbol;
    const [syms, scenarios, runs] = await Promise.all([
      fetchFlagProSymbols(),
      fetchSavedScenariosFromDb(),
      backtestApi.listRuns().catch(() => [] as StoredRunSummary[]),
    ]);
    runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
    setStoredSymbols(syms);
    setSavedScenarios(scenarios);
    setStoredRuns(runs);

    if (dataSource.kind === 'run') {
      try {
        const run = await backtestApi.getRun(dataSource.runId);
        setSnapshot(runToSnapshot(run));
        setSelectedSymbol(run.symbol);
        setScopeMode('raw_unfiltered');
        setSyncPulseAt(Date.now());
        return;
      } catch {
        setDataSource({ kind: 'live' });
      }
    }

    const snap = await fetchFlagProSnapshotFromDb(targetSym || undefined);
    if (snap) {
      setSnapshot(snap);
      if (!targetSym) setSelectedSymbol(snap.symbol);
      setSyncPulseAt(Date.now());
    }
  };

  useEffect(() => {
    void reloadFromDatabase(initialSymbol);
  }, []);

  useEffect(() => {
    if (dataSource.kind === 'run') {
      setScopeMode('raw_unfiltered');
      backtestApi
        .getRun(dataSource.runId)
        .then((run) => {
          setSnapshot(runToSnapshot(run));
          setSelectedSymbol(run.symbol);
          setSyncPulseAt(Date.now());
        })
        .catch(() => {
          setDataSource({ kind: 'live' });
        });
    } else {
      void fetchFlagProSnapshotFromDb(selectedSymbol || undefined).then((snap) => {
        if (snap) {
          setSnapshot(snap);
          setSyncPulseAt(Date.now());
        }
      });
    }
  }, [dataSource.kind, dataSource.kind === 'run' ? dataSource.runId : 'live']);

  useEffect(() => {
    const unsub = subscribeFlagProSync((msg) => {
      if (dataSource.kind === 'run') return;
      if (msg.type === 'snapshot_updated' && msg.snapshot) {
        setSnapshot(msg.snapshot);
        setSelectedSymbol(msg.snapshot.symbol);
        setSyncPulseAt(Date.now());
        fetchFlagProSymbols()
          .then((list) => setStoredSymbols(list))
          .catch(() => {});
      }
    });
    return unsub;
  }, [dataSource.kind]);

  const moneyCfg: DashboardMoneyConfig = useMemo(
    () => ({
      startingBalance,
      lotSize,
      pipValuePerStdLot,
      commissionPerLot,
      exitModel,
      slModeOverride,
    }),
    [startingBalance, lotSize, pipValuePerStdLot, commissionPerLot, exitModel, slModeOverride]
  );

  const rawPool: SimulatedTradeSetup[] = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.allEvaluatedTrades && snapshot.allEvaluatedTrades.length > 0
      ? snapshot.allEvaluatedTrades
      : snapshot.trades || [];
  }, [snapshot]);

  const isRunSource = isBacktestSnapshot(snapshot) || dataSource.kind === 'run';

  const activeSetups: SimulatedTradeSetup[] = useMemo(() => {
    if (!snapshot) return [];
    let base: SimulatedTradeSetup[];
    if (isRunSource || scopeMode === 'raw_unfiltered') {
      base = rawPool;
    } else if (scopeMode === 'custom_kings' && pickedKingKeys.length > 0) {
      const set = new Set(pickedKingKeys);
      base = rawPool.filter(
        (t) => set.has(t.nodeTypeKey || `${t.tfTag} | ${t.conciseRole}`)
      );
    } else {
      base = snapshot.trades || [];
    }

    if (analyzerFilter) {
      base = base.filter((t) => tradeMatchesZoneFilter(t, analyzerFilter));
    }

    if (enabledAntiSlFilters.size > 0) {
      base = base.filter(
        (t) => !setupMatchesAnyAntiSlFilter(t, enabledAntiSlFilters, moneyCfg.slModeOverride)
      );
    }

    return base;
  }, [
    snapshot,
    isRunSource,
    scopeMode,
    rawPool,
    pickedKingKeys,
    analyzerFilter,
    enabledAntiSlFilters,
    moneyCfg.slModeOverride,
  ]);

  const sim = useMemo(
    () => computePortfolioSimulation(activeSetups, moneyCfg),
    [activeSetups, moneyCfg]
  );

  const rawAntiSlPool: SimulatedTradeSetup[] = useMemo(() => {
    return enabledAntiSlFilters.size > 0
      ? rawPool.filter(
          (t) => !setupMatchesAnyAntiSlFilter(t, enabledAntiSlFilters, moneyCfg.slModeOverride)
        )
      : rawPool;
  }, [rawPool, enabledAntiSlFilters, moneyCfg.slModeOverride]);

  const rawLeaderboardSim = useMemo(
    () => computePortfolioSimulation(rawAntiSlPool, moneyCfg),
    [rawAntiSlPool, moneyCfg]
  );

  // Auto-apply Smart Analyzer preset on load / run change when `autoRunSmart` is enabled
  const lastAutoSmartKeyRef = React.useRef<string>('');
  useEffect(() => {
    if (autoSmartPaused) return;
    if (rawAntiSlPool.length === 0) return;
    const rules = loadAnalyzerRules();
    if (!rules.autoRunSmart) return;
    const dsKey = `${dataSource.kind === 'run' ? dataSource.runId : snapshot?.symbol || ''}:${rawAntiSlPool.length}:${enabledAntiSlFilters.size}`;
    if (lastAutoSmartKeyRef.current === dsKey) return;
    lastAutoSmartKeyRef.current = dsKey;
    const profiles = extractTopStrategies({
      rawSetups: rawAntiSlPool,
      moneyCfg,
      excludeH4AndAbove: rules.excludeH4Plus,
      minSample: rules.minSample,
      topN: 20,
      // The analyzer's floating-drawdown cap (maxEqDdCapPct) is only component state there, not saved in the rules.
      riskThresholds: rules.risk,
    });
    // Profiles flagged accountWiped (floating drawdown 100%) are never applied automatically.
    const picked = profiles.find((p) => !p.accountWiped);
    if (picked) {
      setSlModeOverride(picked.slMode);
      setExitModel(picked.exitModel);
      setAnalyzerFilter({
        allowedTfs: picked.allowedTfs,
        allowedHours: picked.allowedHours,
        side: picked.side,
        selectedZoneKeys: picked.selectedZoneKeys,
        grouping: 'exact',
      });
    }
  }, [rawAntiSlPool, dataSource, snapshot?.symbol, enabledAntiSlFilters.size]);

  const tablePoolTrades = tablesUseActiveFilter
    ? sim.evaluatedTrades
    : rawLeaderboardSim.evaluatedTrades;

  const kingsRows = useMemo(
    () => buildPatternKingsLeaderboard(tablePoolTrades),
    [tablePoolTrades]
  );

  // Read once, then kept in step with the limits saved in BacktestAnalyzerView (onRiskThresholdsChange).
  const [riskThresholds, setRiskThresholds] = useState(() => loadAnalyzerRules().risk);

  const nodeTypeRows = useMemo(() => {
    const splitAt =
      isRunSource && snapshot && snapshot.maxTimeMs > snapshot.minTimeMs
        ? splitTimeMs(snapshot.minTimeMs, snapshot.maxTimeMs)
        : undefined;
    return buildNodeTypeTable(tablePoolTrades, {
      minSample,
      splitAtMs: splitAt,
      slMode: moneyCfg.slModeOverride,
      startingBalance: moneyCfg.startingBalance,
      riskThresholds,
    });
  }, [tablePoolTrades, minSample, isRunSource, snapshot, moneyCfg.slModeOverride, moneyCfg.startingBalance, riskThresholds]);

  const mouthDpRows = useMemo(
    () => buildMouthDpTable(tablePoolTrades),
    [tablePoolTrades]
  );

  const slBattle = useMemo(
    () => buildFourSlModeBattle(activeSetups, moneyCfg),
    [activeSetups, moneyCfg]
  );

  const scaleOutRows = useMemo(
    () => buildScaleOutComparison(activeSetups, moneyCfg),
    [activeSetups, moneyCfg]
  );

  const filterAudit = useMemo(
    () => buildAntiSlFilterAudit(rawPool, moneyCfg),
    [rawPool, moneyCfg]
  );

  const breakdowns = useMemo(
    () => buildPeriodBreakdowns(sim.evaluatedTrades),
    [sim.evaluatedTrades]
  );

  const chainAnalytics = useMemo(
    () => buildChainAnalytics(sim.evaluatedTrades),
    [sim.evaluatedTrades]
  );

  const handleRunAutoOptimizer = () => {
    const winners = kingsRows
      .filter((r) => r.netMoney > 0 && r.profitFactor >= 1.3)
      .map((r) => r.key);
    if (winners.length === 0) {
      notify('الگوی سودده کافی برای بهینه‌سازی خودکار در این بازه یافت نشد.');
      return;
    }
    setPickedKingKeys(winners);
    setScopeMode('custom_kings');
    notify(`بهینه‌ساز هوشمند ${winners.length} الگوی برتر سودده را انتخاب کرد.`);
  };

  const handlePushPickedKingsToChart = () => {
    if (pickedKingKeys.length === 0) {
      notify('ابتدا حداقل یک الگو را از جدول سلاطین تیک بزنید.');
      return;
    }
    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: {
        onlyTradeKings: true,
        allowedKingsCsv: formatPickedKingsCsv(pickedKingKeys),
      },
    });
    notify('لیست الگوهای منتخب مستقیماً روی چارت زنده اعمال شد.');
  };

  const handleApplyZoneLockToChart = async (lock: ZoneLockSettings) => {
    if (!(await isChartTabOpen())) {
      notify('تب چارت باز نیست؛ اول چارت را باز کنید و دوباره بزنید.');
      return;
    }
    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: {
        zoneLock: lock,
        ...(moneyCfg.slModeOverride ? { slMode: moneyCfg.slModeOverride } : {}),
      },
    });
    const sideFa =
      lock.side === 'ALL' ? 'خرید و فروش' : lock.side === 'BUY' ? 'فقط خرید' : 'فقط فروش';
    notify(
      `قفل نواحی روی اندیکاتور اعمال شد: ${lock.selectedZoneKeys.length || 'همه'} ناحیه · ${lock.allowedTfs.join('، ')} · ${lock.allowedHours.length} ساعت · ${sideFa}`
    );
  };

  const handleSaveCurrentScenario = async () => {
    if (!snapshot) return;
    const title =
      newScenarioName.trim() ||
      `سناریوی ${snapshot.symbol} (${sim.kpis.winRate}% WR)`;
    const item: SavedDashboardScenario = {
      id: `sc_${Date.now()}`,
      name: title,
      description: `${snapshot.symbol} · ${snapshot.chartTf} · ${
        scopeMode === 'custom_kings'
          ? `${pickedKingKeys.length} الگوی منتخب`
          : 'تنظیمات فعال چارت'
      }`,
      settingsPatch:
        scopeMode === 'custom_kings' && pickedKingKeys.length > 0
          ? {
              ...snapshot.activeSettings,
              onlyTradeKings: true,
              allowedKingsCsv: formatPickedKingsCsv(pickedKingKeys),
            }
          : snapshot.activeSettings,
      metricsSummary: {
        trades: sim.kpis.totalTrades,
        winRate: sim.kpis.winRate,
        profitFactor: sim.kpis.profitFactor,
        netMoney: sim.kpis.netProfit,
        maxDdPct: sim.kpis.maxDdPct,
      },
      createdAtMs: Date.now(),
    };

    const ok = await saveScenarioToDb(item);
    if (ok) {
      setNewScenarioName('');
      setSavedScenarios(await fetchSavedScenariosFromDb());
      notify('سناریو با موفقیت در دیتابیس SQLite ذخیره شد.');
    }
  };

  const handleExportCsv = () => {
    if (!snapshot || activeSetups.length === 0) return;
    const csv = buildFlagProTradesCsv(snapshot.symbol, activeSetups, snapshot.digits);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `FlagPro_Dashboard_${snapshot.symbol}_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const equityDateSpan = useMemo(() => {
    const { minTs, maxTs } = getEquityTimeSpan(sim.curve);
    return {
      start: formatEquityDateTime(minTs).slice(0, 10),
      end: formatEquityDateTime(maxTs).slice(0, 10),
    };
  }, [sim.curve]);

  const filteredJournal = useMemo(() => {
    const q = journalSearch.trim().toLowerCase();
    return sim.evaluatedTrades.filter((item) => {
      if (journalTfFilter !== 'ALL' && item.setup.tfTag !== journalTfFilter) return false;
      if (journalOutcomeFilter === 'WIN' && item.effectiveR <= 0) return false;
      if (journalOutcomeFilter === 'LOSS' && item.effectiveR >= 0) return false;
      const rawTp = item.rawHitTP ?? item.hitTP;
      if (journalOutcomeFilter === 'BIG_TP4' && rawTp < 4) return false;
      if (journalOutcomeFilter === 'BIG_TP5' && rawTp < 5) return false;
      if (journalOutcomeFilter === 'BIG_TP6' && rawTp < 6) return false;
      if (q) {
        const hay = [
          item.setup.conciseRole,
          item.setup.roleTag,
          item.setup.tfTag,
          item.setup.passport?.shortChartTitle || '',
          item.setup.passport?.descriptionFa || '',
          item.setup.passport?.causalChainText || '',
          item.setup.passport?.fractalChainText || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sim.evaluatedTrades, journalSearch, journalTfFilter, journalOutcomeFilter]);

  const digits = snapshot?.digits ?? 2;

  return (
    <div dir="rtl" className="fp-dashboard h-screen w-screen flex overflow-hidden">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 left-5 z-50 flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#111a2e] border border-[#38bdf8]/60 text-[12px] font-semibold text-white shadow-2xl">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Right Grouped Sidebar / Mini-Rail */}
      <DashboardSidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        syncPulseAt={syncPulseAt}
      />

      {/* Main Content Workspace */}
      <main className="flex-1 min-w-0 h-full overflow-y-auto p-3.5 space-y-3">
        <DashboardHeaderKpis
          snapshot={snapshot}
          dataSource={dataSource}
          onChangeDataSource={setDataSource}
          storedRuns={storedRuns}
          storedSymbols={storedSymbols}
          selectedSymbol={selectedSymbol}
          onSelectSymbol={(nextSym) => {
            if (nextSym !== selectedSymbol) setAutoSmartPaused(false);
            setSelectedSymbol(nextSym);
            void reloadFromDatabase(nextSym);
          }}
          isRunSource={isRunSource}
          scopeMode={scopeMode}
          onChangeScopeMode={setScopeMode}
          pickedKingKeysCount={pickedKingKeys.length}
          rawPoolCount={rawPool.length}
          activeSetupsCount={activeSetups.length}
          onRunAutoOptimizer={handleRunAutoOptimizer}
          onReloadFromDb={() => void reloadFromDatabase()}
          analyzerFilter={analyzerFilter}
          onClearAnalyzerFilter={() => {
            setAnalyzerFilter(null);
            setAutoSmartPaused(true);
          }}
          enabledAntiSlFilters={enabledAntiSlFilters}
          onClearAntiSlFilters={() => updateAntiSlFilters(new Set())}
          startingBalance={startingBalance}
          onChangeStartingBalance={setStartingBalance}
          lotSize={lotSize}
          onChangeLotSize={setLotSize}
          commissionPerLot={commissionPerLot}
          onChangeCommissionPerLot={setCommissionPerLot}
          pipValuePerStdLot={pipValuePerStdLot}
          onChangePipValuePerStdLot={setPipValuePerStdLot}
          slModeOverride={slModeOverride}
          onChangeSlMode={setSlModeOverride}
          exitModel={exitModel}
          onChangeExitModel={setExitModel}
          onExportCsv={handleExportCsv}
          kpis={sim.kpis}
        />

        {activeTab === 'backtest' && (
          <BacktestPanel
            defaultSymbol={snapshot?.symbol || selectedSymbol || 'XAUUSD'}
            knownPointSize={snapshot?.pointSize}
            knownDigits={snapshot?.digits}
            storedRuns={storedRuns}
            activeRunId={dataSource.kind === 'run' ? dataSource.runId : null}
            onSelectRun={(runId) => {
              setDataSource({ kind: 'run', runId });
              setActiveTab('kings');
            }}
            onRunsChanged={refreshRunsList}
            onNotify={notify}
          />
        )}

        {activeTab === 'analyzer' && (
          <BacktestAnalyzerView
            trades={rawLeaderboardSim.evaluatedTrades}
            rawSetups={rawAntiSlPool}
            moneyCfg={moneyCfg}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            activeFilter={analyzerFilter}
            autoSmartPaused={autoSmartPaused}
            onResumeAutoSmart={() => setAutoSmartPaused(false)}
            onApplyToDashboard={(f) => {
              setAnalyzerFilter(f);
              if (f) {
                setAutoSmartPaused(false);
                setActiveTab('equity');
              } else {
                setAutoSmartPaused(true);
              }
            }}
            onSyncFilter={setAnalyzerFilter}
            onChangeExitModel={setExitModel}
            onChangeSlMode={setSlModeOverride}
            onApplyToChart={(lock) => void handleApplyZoneLockToChart(lock)}
            onRiskThresholdsChange={setRiskThresholds}
            onNotify={notify}
          />
        )}

        {activeTab === 'equity' && (
          <DashboardEquityTab
            curve={sim.curve}
            startingBalance={startingBalance}
            showDrawdown={showDrawdown}
            onToggleShowDrawdown={setShowDrawdown}
            equityDateSpan={equityDateSpan}
            savedScenarios={savedScenarios}
            newScenarioName={newScenarioName}
            onChangeNewScenarioName={setNewScenarioName}
            onSaveScenario={() => void handleSaveCurrentScenario()}
            onApplyScenario={(sc) => {
              sendDashboardCommandToChart({
                type: 'apply_settings_to_chart',
                settingsPatch: sc.settingsPatch,
              });
              notify(`سناریوی «${sc.name}» روی چارت اعمال شد.`);
            }}
            onDeleteScenario={async (id) => {
              await deleteScenarioFromDb(id);
              setSavedScenarios(await fetchSavedScenariosFromDb());
            }}
          />
        )}

        {activeTab === 'chains' && <DashboardChainsTab chainAnalytics={chainAnalytics} />}

        {activeTab === 'kings' && (
          <DashboardKingsTab
            isRunSource={isRunSource}
            nodeTypeRows={nodeTypeRows}
            evaluatedTrades={tablePoolTrades}
            poolNote={{
              rawCount: rawLeaderboardSim.kpis.totalTrades,
              activeCount: sim.kpis.totalTrades,
              useActiveFilter: tablesUseActiveFilter,
              onToggleActiveFilter: setTablesUseActiveFilter,
            }}
            mouthDpRows={mouthDpRows}
            minTimeMs={snapshot?.minTimeMs}
            maxTimeMs={snapshot?.maxTimeMs}
            minSample={minSample}
            onChangeMinSample={setMinSample}
            slMode={moneyCfg.slModeOverride ?? slModeOverride}
            startingBalance={moneyCfg.startingBalance}
            riskThresholds={riskThresholds}
            kingsRows={kingsRows}
            pickedKingKeys={pickedKingKeys}
            onPickKings={(keys, switchToCustom) => {
              setPickedKingKeys(keys);
              if (switchToCustom) setScopeMode('custom_kings');
            }}
            onPushPickedKingsToChart={handlePushPickedKingsToChart}
            sortState={tableSorts.kings}
            onToggleSort={(k) => toggleTblSort('kings', k)}
            sortArrow={(k) => tblArrow('kings', k)}
          />
        )}

        {(activeTab === 'scaleout' || activeTab === 'sl_battle' || activeTab === 'timeframes') && (
          <DashboardOptimizationTabs
            activeTab={activeTab}
            lotSize={lotSize}
            startingBalance={startingBalance}
            curve={sim.curve}
            exitModel={exitModel}
            onSelectExitModel={setExitModel}
            scaleOutRows={scaleOutRows}
            slBattle={slBattle}
            onApplySlModeToChart={(mode, title) => {
              sendDashboardCommandToChart({
                type: 'apply_settings_to_chart',
                settingsPatch: { slMode: mode },
              });
              notify(`مدل استاپ «${title}» روی چارت فعال شد.`);
            }}
            slSortState={tableSorts.sl}
            onToggleSlSort={(k) => toggleTblSort('sl', k)}
            slSortArrow={(k) => tblArrow('sl', k)}
            breakdowns={breakdowns}
          />
        )}

        {(activeTab === 'weekly' ||
          activeTab === 'filters' ||
          activeTab === 'loss_intel' ||
          activeTab === 'journal') && (
          <DashboardMonitoringTabs
            activeTab={activeTab}
            byWeek={breakdowns.byWeek}
            weeklySort={tableSorts.weekly}
            onToggleSort={toggleTblSort}
            sortArrow={tblArrow}
            filterAudit={filterAudit}
            enabledAntiSlFilters={enabledAntiSlFilters}
            onUpdateAntiSlFilters={updateAntiSlFilters}
            onToggleAntiSlFilter={toggleAntiSlFilter}
            onEnableProfitableFilters={(ids) => {
              updateAntiSlFilters(new Set(ids));
              notify(`${ids.length} فیلتر سودآور روی کل داشبورد فعال شدند.`);
            }}
            kpis={sim.kpis}
            kingsRows={kingsRows}
            filteredJournal={filteredJournal}
            journalSearch={journalSearch}
            onChangeJournalSearch={setJournalSearch}
            journalTfFilter={journalTfFilter}
            onChangeJournalTfFilter={setJournalTfFilter}
            journalOutcomeFilter={journalOutcomeFilter}
            onChangeJournalOutcomeFilter={setJournalOutcomeFilter}
            journalSort={tableSorts.journal}
            digits={digits}
            isRunSource={isRunSource}
            onFocusTrade={(row) => {
              sendDashboardCommandToChart({
                type: 'focus_box_on_chart',
                symbol: snapshot?.symbol || '',
                boxId: row.setup.boxId,
                entryTimeMs: row.setup.entryTimeMs,
              });
              notify('چارت روی این گره و خطوط معامله آن فوکوس شد.');
            }}
            onInspectTrade={async (row) => {
              const open = await isChartTabOpen();
              if (!open) {
                notify('تب چارت باز نیست');
                return;
              }
              sendDashboardCommandToChart({
                type: 'inspect_backtest_trade',
                symbol: snapshot?.symbol || '',
                trade: row.setup as BacktestTrade,
                exitModel,
                slMode: slModeOverride,
              });
              notify('معامله در حالت ریپلی روی تب چارت باز شد.');
            }}
          />
        )}
      </main>
    </div>
  );
};
