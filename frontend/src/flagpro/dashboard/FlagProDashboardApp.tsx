import React, { useEffect, useMemo, useState } from 'react';
import {
  TrendingUp,
  Crown,
  Layers,
  Swords,
  Clock,
  Calendar,
  Shield,
  AlertTriangle,
  FileText,
  Database,
  RefreshCw,
  Save,
  Send,
  Trash2,
  Crosshair,
  Download,
  Sparkles,
  PanelRightClose,
  PanelRightOpen,
  CheckCircle2,
  GitBranch,
} from 'lucide-react';
import { buildFlagProTradesCsv } from '../engine/tradeSimulator';
import {
  deleteScenarioFromDb,
  fetchFlagProSnapshotFromDb,
  fetchFlagProSymbols,
  fetchSavedScenariosFromDb,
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
} from '../types';
import {
  buildAntiSlFilterAudit,
  buildChainAnalytics,
  buildFourSlModeBattle,
  buildPatternKingsLeaderboard,
  buildPeriodBreakdowns,
  buildScaleOutComparison,
  computePortfolioSimulation,
  DashboardMoneyConfig,
  ExitStrategyModel,
} from './analyticsEngine';
import { EquityCurveCanvas } from './EquityCurveCanvas';

type DashboardTabId =
  | 'equity'
  | 'chains'
  | 'kings'
  | 'scaleout'
  | 'sl_battle'
  | 'timeframes'
  | 'weekly'
  | 'filters'
  | 'loss_intel'
  | 'journal';

type DatasetScopeMode = 'chart_filtered' | 'raw_unfiltered' | 'custom_kings';

const SL_BATTLE_COLORS: Record<StopLossMode, string> = {
  fixed_pips: '#f59e0b',
  atr_buffer: '#38bdf8',
  pure_atr: '#a855f7',
  box_percent: '#10b981',
};

export const FlagProDashboardApp: React.FC = () => {
  const initialSymbol =
    new URLSearchParams(window.location.search).get('symbol') || '';

  const [activeTab, setActiveTab] = useState<DashboardTabId>('equity');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol);
  const [storedSymbols, setStoredSymbols] = useState<StoredSymbolSummary[]>([]);
  const [snapshot, setSnapshot] = useState<FlagProComputedSnapshot | null>(null);
  const [savedScenarios, setSavedScenarios] = useState<SavedDashboardScenario[]>([]);
  const [syncPulseAt, setSyncPulseAt] = useState<number>(Date.now());
  const [toast, setToast] = useState<string | null>(null);

  // Money & Simulation Controls
  const [scopeMode, setScopeMode] = useState<DatasetScopeMode>('chart_filtered');
  const [startingBalance, setStartingBalance] = useState<number>(100);
  const [lotSize, setLotSize] = useState<number>(0.04);
  const [commissionPerLot, setCommissionPerLot] = useState<number>(6);
  const [exitModel, setExitModel] = useState<ExitStrategyModel>('scale_out_be');
  const [showDrawdown, setShowDrawdown] = useState<boolean>(true);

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

  // Initial load from SQLite DB
  const reloadFromDatabase = async (symOverride?: string) => {
    const targetSym = symOverride ?? selectedSymbol;
    const [syms, snap, scenarios] = await Promise.all([
      fetchFlagProSymbols(),
      fetchFlagProSnapshotFromDb(targetSym || undefined),
      fetchSavedScenariosFromDb(),
    ]);
    setStoredSymbols(syms);
    setSavedScenarios(scenarios);
    if (snap) {
      setSnapshot(snap);
      if (!targetSym) setSelectedSymbol(snap.symbol);
      setSyncPulseAt(Date.now());
    }
  };

  useEffect(() => {
    void reloadFromDatabase(initialSymbol);
  }, []);

  // Live Cross-Tab Instant Subscription (`BroadcastChannel`)
  useEffect(() => {
    const unsub = subscribeFlagProSync((msg) => {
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
  }, []);

  const moneyCfg: DashboardMoneyConfig = useMemo(
    () => ({
      startingBalance,
      lotSize,
      pipValuePerStdLot: 10,
      commissionPerLot,
      exitModel,
      slModeOverride: snapshot?.activeSettings?.slMode || 'atr_buffer',
    }),
    [startingBalance, lotSize, commissionPerLot, exitModel, snapshot?.activeSettings?.slMode]
  );

  const rawPool: SimulatedTradeSetup[] = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.allEvaluatedTrades && snapshot.allEvaluatedTrades.length > 0
      ? snapshot.allEvaluatedTrades
      : snapshot.trades || [];
  }, [snapshot]);

  const activeSetups: SimulatedTradeSetup[] = useMemo(() => {
    if (!snapshot) return [];
    if (scopeMode === 'raw_unfiltered') {
      return rawPool;
    }
    if (scopeMode === 'custom_kings' && pickedKingKeys.length > 0) {
      const set = new Set(pickedKingKeys);
      return rawPool.filter((t) => set.has(`${t.tfTag} | ${t.conciseRole}`));
    }
    return snapshot.trades || [];
  }, [snapshot, scopeMode, rawPool, pickedKingKeys]);

  const sim = useMemo(
    () => computePortfolioSimulation(activeSetups, moneyCfg),
    [activeSetups, moneyCfg]
  );

  const rawLeaderboardSim = useMemo(
    () => computePortfolioSimulation(rawPool, moneyCfg),
    [rawPool, moneyCfg]
  );

  const kingsRows = useMemo(
    () => buildPatternKingsLeaderboard(rawLeaderboardSim.evaluatedTrades),
    [rawLeaderboardSim]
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

  // Smart Auto-Optimizer: automatically selects profitable Kings with PF >= 1.35 & Net$ > 0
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
    notify(`✨ بهینه‌ساز هوشمند ${winners.length} الگوی برتر سودده را انتخاب کرد!`);
  };

  const handlePushPickedKingsToChart = () => {
    if (pickedKingKeys.length === 0) {
      notify('ابتدا حداقل یک الگو را از جدول سلاطین تیک بزنید.');
      return;
    }
    // Format tokens as `Role|TF` matching `isQualifiedGoldenKing`
    const csvTokens = pickedKingKeys
      .map((k) => {
        const [tf, role] = k.split('|').map((s) => s.trim());
        return `${role}|${tf}`;
      })
      .join(', ');

    sendDashboardCommandToChart({
      type: 'apply_settings_to_chart',
      settingsPatch: {
        onlyTradeKings: true,
        allowedKingsCsv: csvTokens,
      },
    });
    notify('🚀 لیست الگوهای منتخب مستقیماً روی چارت زنده اعمال شد!');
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
              allowedKingsCsv: pickedKingKeys
                .map((k) => {
                  const [tf, role] = k.split('|').map((s) => s.trim());
                  return `${role}|${tf}`;
                })
                .join(', '),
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
      const updated = await fetchSavedScenariosFromDb();
      setSavedScenarios(updated);
      notify('💾 سناریو با موفقیت در دیتابیس SQLite ذخیره شد.');
    }
  };

  const handleExportCsv = () => {
    if (!snapshot || activeSetups.length === 0) return;
    const csv = buildFlagProTradesCsv(
      snapshot.symbol,
      activeSetups,
      snapshot.digits || 2
    );
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `FlagPro_Dashboard_${snapshot.symbol}_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredJournal = useMemo(() => {
    const q = journalSearch.trim().toLowerCase();
    return sim.evaluatedTrades.filter((item) => {
      if (journalTfFilter !== 'ALL' && item.setup.tfTag !== journalTfFilter) {
        return false;
      }
      if (journalOutcomeFilter === 'WIN' && item.effectiveR <= 0) return false;
      if (journalOutcomeFilter === 'LOSS' && item.effectiveR >= 0) return false;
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

  const navItems: Array<{ id: DashboardTabId; label: string; icon: React.ReactNode }> = [
    { id: 'equity', label: 'نمودار رشد و اکوئیتی', icon: <TrendingUp className="w-4 h-4" /> },
    { id: 'chains', label: 'زنجیره‌ها و شناسنامه گره‌ها', icon: <GitBranch className="w-4 h-4 text-teal-400" /> },
    { id: 'kings', label: 'سلاطین برگزیده الگوها', icon: <Crown className="w-4 h-4 text-amber-400" /> },
    { id: 'scaleout', label: 'خروج پلکانی (0.04)', icon: <Layers className="w-4 h-4 text-cyan-400" /> },
    { id: 'sl_battle', label: 'نبرد ۴ مدل استاپ‌لاس', icon: <Swords className="w-4 h-4 text-purple-400" /> },
    { id: 'timeframes', label: 'تایم‌فریم‌ها و انتظار ورود', icon: <Clock className="w-4 h-4 text-emerald-400" /> },
    { id: 'weekly', label: 'کارنامه هفته به هفته', icon: <Calendar className="w-4 h-4 text-sky-400" /> },
    { id: 'filters', label: 'دقت فیلترهای ضد استاپ', icon: <Shield className="w-4 h-4 text-indigo-400" /> },
    { id: 'loss_intel', label: 'هوش باخت‌ها و استاپ‌ها', icon: <AlertTriangle className="w-4 h-4 text-rose-400" /> },
    { id: 'journal', label: 'ژورنال جامع معاملات', icon: <FileText className="w-4 h-4 text-slate-300" /> },
  ];

  const digits = snapshot?.digits ?? 2;

  return (
    <div
      dir="rtl"
      style={{
        direction: 'rtl',
        textAlign: 'right',
        fontFamily: "IRANSansX, Vazirmatn, 'Segoe UI', Tahoma, sans-serif",
      }}
      className="h-screen w-screen flex bg-[#070b14] text-slate-100 overflow-hidden"
    >
      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 left-5 z-50 flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0f172a] border border-[#38bdf8] text-[12.5px] font-semibold text-white shadow-2xl">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Right Sidebar Navigation */}
      {sidebarOpen && (
        <aside className="w-[235px] shrink-0 bg-[#090e1a] border-l border-[#1e293b] flex flex-col h-full">
          <div className="px-3.5 py-3.5 border-b border-[#1e293b] bg-[#060a12] flex items-center justify-between">
            <div>
              <div className="text-[14.5px] font-extrabold text-[#38bdf8]">
                FlagPro Studio
              </div>
              <div className="text-[10.5px] text-slate-400">
                داشبورد زنده بک‌تست و بهینه‌ساز
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              title="بستن منو (تمام‌صفحه)"
              className="p-1.5 rounded bg-[#1e293b] hover:bg-[#334155] text-slate-300 cursor-pointer"
            >
              <PanelRightClose className="w-4 h-4" />
            </button>
          </div>

          <nav className="flex-1 overflow-y-auto p-2 space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[12px] font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-gradient-to-l from-[#0284c7] to-[#0369a1] text-white shadow-lg border border-[#38bdf8]/50'
                      : 'text-slate-400 hover:text-white hover:bg-[#1e293b]/70'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-3 border-t border-[#1e293b] bg-[#060a12] space-y-1 text-[10.5px]">
            <div className="flex items-center gap-1.5 text-emerald-400 font-bold">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>همگام زنده با چارت + SQLite</span>
            </div>
            <div className="text-slate-500">
              آخرین دریافت: {new Date(syncPulseAt).toLocaleTimeString()}
            </div>
          </div>
        </aside>
      )}

      {/* Main Content Workspace */}
      <main className="flex-1 min-w-0 h-full overflow-y-auto p-4 space-y-3.5">
        {/* Top Institutional Header & Controls */}
        <header className="rounded-xl bg-gradient-to-l from-[#0f172a] to-[#090e1a] border border-[#1e293b] p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="p-1.5 rounded-lg bg-[#1e293b] hover:bg-[#334155] text-[#38bdf8] cursor-pointer"
              >
                <PanelRightOpen className="w-4 h-4" />
              </button>
            )}
            <div>
              <h1 className="text-[15.5px] font-extrabold text-[#38bdf8] flex items-center gap-2">
                <span>🎯 آزمایشگاه و داشبورد جامع بک‌تست FlagPro</span>
                {snapshot && (
                  <span
                    dir="ltr"
                    className="px-2 py-0.5 rounded bg-[#0c4a6e] border border-[#38bdf8]/40 text-[11.5px] text-white"
                  >
                    {snapshot.symbol} · {snapshot.chartTf}
                  </span>
                )}
              </h1>
              <div className="text-[11px] text-slate-400 mt-0.5">
                هر تغییری در تنظیمات تب <b className="text-white">FlagPro</b> روی چارت بدهید، نتایج آنی و بدون نیاز به فایل در این تب به‌روز می‌شوند.
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Symbol Switcher from SQLite DB */}
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#070b14] border border-[#334155]">
              <Database className="w-3.5 h-3.5 text-[#38bdf8]" />
              <span className="text-[11px] text-slate-400">نماد دیتابیس:</span>
              <select
                value={selectedSymbol}
                onChange={(e) => {
                  setSelectedSymbol(e.target.value);
                  void reloadFromDatabase(e.target.value);
                }}
                dir="ltr"
                className="bg-transparent text-[12px] font-bold text-[#38bdf8] outline-none cursor-pointer"
              >
                {storedSymbols.length === 0 && snapshot && (
                  <option value={snapshot.symbol} className="bg-[#0f172a]">
                    {snapshot.symbol} ({snapshot.chartTf})
                  </option>
                )}
                {storedSymbols.map((s) => (
                  <option
                    key={s.symbol}
                    value={s.symbol}
                    className="bg-[#0f172a]"
                  >
                    {s.symbol} ({s.chart_tf}) — {s.total_trades} ترید
                  </option>
                ))}
              </select>
            </div>

            {/* Dataset Scope Mode */}
            <div className="flex rounded-lg bg-[#070b14] border border-[#334155] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setScopeMode('chart_filtered')}
                className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                  scopeMode === 'chart_filtered'
                    ? 'bg-[#0284c7] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                🎯 خروجی تیک‌های چارت ({snapshot?.trades?.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setScopeMode('raw_unfiltered')}
                className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                  scopeMode === 'raw_unfiltered'
                    ? 'bg-[#0284c7] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                🌐 کل ستاپ‌های خام ({rawPool.length})
              </button>
              {pickedKingKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => setScopeMode('custom_kings')}
                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                    scopeMode === 'custom_kings'
                      ? 'bg-amber-600 text-white'
                      : 'text-amber-300 hover:text-white'
                  }`}
                >
                  👑 گلچین من ({pickedKingKeys.length})
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handleRunAutoOptimizer}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-l from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-[11.5px] font-bold shadow cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>بهینه‌ساز خودکار</span>
            </button>

            <button
              type="button"
              onClick={() => void reloadFromDatabase()}
              title="بارگذاری مجدد از دیتابیس SQLite"
              className="p-1.5 rounded-lg bg-[#1e293b] hover:bg-[#334155] text-slate-300 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Capital, Lot Size & Exit Strategy Simulation Strip */}
        <div className="rounded-xl bg-[#0b1120] border border-[#1e293b] px-3.5 py-2 flex flex-wrap items-center justify-between gap-3 text-[11.5px]">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5">
              <span className="text-slate-400">بالانس پایه ($):</span>
              <input
                type="number"
                min={10}
                value={startingBalance}
                onChange={(e) =>
                  setStartingBalance(Math.max(10, Number(e.target.value) || 100))
                }
                dir="ltr"
                className="w-20 px-2 py-0.5 rounded bg-[#070b14] border border-[#334155] text-center font-bold text-white"
              />
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-400">حجم کل معامله (لات):</span>
              <input
                type="number"
                min={0.01}
                step={0.01}
                value={lotSize}
                onChange={(e) =>
                  setLotSize(Math.max(0.01, Number(e.target.value) || 0.04))
                }
                dir="ltr"
                className="w-18 px-2 py-0.5 rounded bg-[#070b14] border border-[#334155] text-center font-bold text-[#38bdf8]"
              />
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-400">کمیسیون هر لات ($):</span>
              <input
                type="number"
                min={0}
                step={0.5}
                value={commissionPerLot}
                onChange={(e) =>
                  setCommissionPerLot(Math.max(0, Number(e.target.value) || 0))
                }
                dir="ltr"
                className="w-16 px-2 py-0.5 rounded bg-[#070b14] border border-[#334155] text-center font-bold text-white"
              />
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-400">مدل مدیریت خروج:</span>
              <select
                value={exitModel}
                onChange={(e) => setExitModel(e.target.value as ExitStrategyModel)}
                className="px-2 py-0.5 rounded bg-[#070b14] border border-[#334155] text-amber-300 font-semibold outline-none"
              >
                <option value="scale_out_be">
                  💎 خروج پلکانی ۴ پله (TP1..TP4 + ریسک‌فری)
                </option>
                <option value="fixed_1r">خروج یکجا روی TP1 (1:1)</option>
                <option value="fixed_2r">خروج یکجا روی TP2 (1:2)</option>
                <option value="fixed_3r">خروج یکجا روی TP3 (1:3)</option>
                <option value="fixed_4r">خروج یکجا روی TP4 (1:4)</option>
              </select>
            </label>
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-[11px] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>دانلود اکسل معاملات (CSV)</span>
          </button>
        </div>

        {/* 9 Institutional KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-2">
          <div className="rounded-lg bg-[#0f172a] border border-slate-700 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">💵 بالانس شروع</div>
            <div dir="ltr" className="text-[16px] font-extrabold text-white mt-0.5">
              ${sim.kpis.startingBalance}
            </div>
          </div>

          <div className="rounded-lg bg-[#0f172a] border border-emerald-500/40 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">📈 سود خالص</div>
            <div
              dir="ltr"
              className={`text-[16px] font-extrabold mt-0.5 ${
                sim.kpis.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {sim.kpis.netProfit >= 0 ? '+' : ''}${sim.kpis.netProfit}
            </div>
            <div dir="ltr" className="text-[9.5px] text-slate-400">
              {sim.kpis.netProfitPct >= 0 ? '+' : ''}
              {sim.kpis.netProfitPct}%
            </div>
          </div>

          <div className="rounded-lg bg-[#0f172a] border border-amber-500/40 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">🏁 بالانس نهایی</div>
            <div dir="ltr" className="text-[16px] font-extrabold text-amber-300 mt-0.5">
              ${sim.kpis.finalBalance}
            </div>
            <div dir="ltr" className="text-[9.5px] text-slate-400">
              سقف: ${sim.kpis.peakBalance}
            </div>
          </div>

          <div className="rounded-lg bg-[#0f172a] border border-rose-500/40 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">🛡️ حداکثر افت (DD)</div>
            <div dir="ltr" className="text-[16px] font-extrabold text-rose-400 mt-0.5">
              ${sim.kpis.maxDdMoney}
            </div>
            <div dir="ltr" className="text-[9.5px] text-slate-400">
              {sim.kpis.maxDdPct}% از سقف
            </div>
          </div>

          <div className="rounded-lg bg-[#0f172a] border border-sky-500/40 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">⚖️ پرافیت فاکتور</div>
            <div dir="ltr" className="text-[16px] font-extrabold text-sky-400 mt-0.5">
              {sim.kpis.profitFactor}
            </div>
            <div className="text-[9.5px] text-slate-400">نسبت سود به ضرر</div>
          </div>

          <div className="rounded-lg bg-[#0f172a] border border-emerald-500/40 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">🎯 وین‌ریت</div>
            <div dir="ltr" className="text-[16px] font-extrabold text-emerald-400 mt-0.5">
              {sim.kpis.winRate}%
            </div>
            <div dir="ltr" className="text-[9.5px] text-slate-400">
              {sim.kpis.wins}W / {sim.kpis.losses}L
            </div>
          </div>

          <div className="rounded-lg bg-[#0f172a] border border-slate-700 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">📊 تعداد معاملات</div>
            <div dir="ltr" className="text-[16px] font-extrabold text-white mt-0.5">
              {sim.kpis.totalTrades}
            </div>
            <div dir="ltr" className="text-[9.5px] text-slate-400">
              مجموع {sim.kpis.totalNetR}R
            </div>
          </div>

          <div className="rounded-lg bg-[#0f172a] border border-purple-500/40 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">⚡ امید ریاضی ترید</div>
            <div dir="ltr" className="text-[16px] font-extrabold text-purple-300 mt-0.5">
              ${sim.kpis.avgTradeMoney}
            </div>
            <div dir="ltr" className="text-[9.5px] text-slate-400">
              {sim.kpis.avgTradeR}R در هر ترید
            </div>
          </div>

          <div className="rounded-lg bg-[#0f172a] border border-cyan-500/40 p-2.5 text-center">
            <div className="text-[10px] text-slate-400">🔄 معامله باز همزمان</div>
            <div dir="ltr" className="text-[16px] font-extrabold text-cyan-300 mt-0.5">
              {sim.kpis.maxConcurrent}
            </div>
            <div dir="ltr" className="text-[9.5px] text-slate-400">
              میانگین: {sim.kpis.avgConcurrent}
            </div>
          </div>
        </div>

        {/* ===================================================================== */}
        {/* TAB 1: EQUITY CURVE & SAVED SCENARIOS (SQLite)                        */}
        {/* ===================================================================== */}
        {activeTab === 'equity' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-7 rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[14px] font-bold text-[#38bdf8]">
                    📈 منحنی تعاملی رشد سرمایه و افت حساب (Drawdown)
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    موس را روی نقاط نمودار ببرید تا جزئیات معامله به معامله نمایش داده شود
                  </p>
                </div>
                <label className="flex items-center gap-1.5 text-[11.5px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showDrawdown}
                    onChange={(e) => setShowDrawdown(e.target.checked)}
                    className="accent-[#38bdf8]"
                  />
                  <span>نمایش سقف سرمایه و میله‌های افت</span>
                </label>
              </div>

              <EquityCurveCanvas
                curve={sim.curve}
                showDrawdown={showDrawdown}
                startingBalance={startingBalance}
                height={370}
              />
            </div>

            <div className="xl:col-span-5 rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <div>
                  <h2 className="text-[14px] font-bold text-amber-300">
                    💾 سناریوها و چیدمان‌های ذخیره‌شده در دیتابیس
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    هر ترکیب از باکس‌ها، تایم‌فریم‌ها و فیلترها را ذخیره و با یک کلیک روی چارت اعمال کنید
                  </p>
                </div>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={newScenarioName}
                  onChange={(e) => setNewScenarioName(e.target.value)}
                  placeholder="نام سناریو (مثلاً Origin 5m/1m روی IP یک‌ساعته)..."
                  className="flex-1 px-3 py-1.5 rounded-lg bg-[#070b14] border border-[#334155] text-[12px] text-white outline-none focus:border-[#38bdf8]"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveCurrentScenario()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11.5px] font-bold cursor-pointer shrink-0"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>ذخیره در دیتابیس</span>
                </button>
              </div>

              <div className="overflow-x-auto max-h-[300px] overflow-y-auto">
                <table className="w-full text-[11.5px] border-collapse">
                  <thead>
                    <tr className="bg-[#1e293b] text-slate-300">
                      <th className="p-2 text-right">نام سناریو</th>
                      <th className="p-2 text-center">تعداد</th>
                      <th className="p-2 text-center">وین‌ریت</th>
                      <th className="p-2 text-center">PF</th>
                      <th className="p-2 text-center">سود خالص</th>
                      <th className="p-2 text-center">عملیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {savedScenarios.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="p-6 text-center text-slate-500">
                          هنوز سناریویی ذخیره نکرده‌اید. چیدمان دلخواه را بسازید و دکمه «ذخیره در دیتابیس» را بزنید.
                        </td>
                      </tr>
                    ) : (
                      savedScenarios.map((sc) => (
                        <tr key={sc.id} className="hover:bg-slate-800/50">
                          <td className="p-2">
                            <div className="font-bold text-white">{sc.name}</div>
                            <div className="text-[10px] text-slate-400">
                              {sc.description}
                            </div>
                          </td>
                          <td dir="ltr" className="p-2 text-center">
                            {sc.metricsSummary?.trades ?? 0}
                          </td>
                          <td dir="ltr" className="p-2 text-center text-emerald-400 font-bold">
                            {sc.metricsSummary?.winRate ?? 0}%
                          </td>
                          <td dir="ltr" className="p-2 text-center text-sky-400">
                            {sc.metricsSummary?.profitFactor ?? 0}
                          </td>
                          <td
                            dir="ltr"
                            className={`p-2 text-center font-bold ${
                              (sc.metricsSummary?.netMoney ?? 0) >= 0
                                ? 'text-emerald-400'
                                : 'text-rose-400'
                            }`}
                          >
                            ${sc.metricsSummary?.netMoney ?? 0}
                          </td>
                          <td className="p-2">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  sendDashboardCommandToChart({
                                    type: 'apply_settings_to_chart',
                                    settingsPatch: sc.settingsPatch,
                                  });
                                  notify(`🚀 سناریوی «${sc.name}» روی چارت اعمال شد!`);
                                }}
                                title="اعمال مستقیم این سناریو روی چارت زنده"
                                className="px-2 py-1 rounded bg-[#0284c7] hover:bg-[#0369a1] text-white text-[10.5px] font-bold flex items-center gap-1 cursor-pointer"
                              >
                                <Send className="w-3 h-3" />
                                <span>اعمال</span>
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await deleteScenarioFromDb(sc.id);
                                  setSavedScenarios(await fetchSavedScenariosFromDb());
                                }}
                                className="p-1 rounded text-slate-400 hover:text-rose-400 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 1.5: STRUCTURAL CHAINS & NODE PASSPORTS LAB                       */}
        {/* ===================================================================== */}
        {activeTab === 'chains' && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#0f172a] border border-teal-500/40 p-4 space-y-2">
              <h2 className="text-[15px] font-bold text-teal-300">
                🔗 آزمایشگاه ۳ بُعدی زنجیره‌ها و شناسنامه گره‌ها (Node Passports & Structural Chains)
              </h2>
              <p className="text-[11.5px] text-slate-400">
                عملکرد معاملات به تفکیک <b className="text-white">۱. مرجع پیوت مستقل تایم بالا</b> (مثلاً <bdi dir="ltr">LS ➔ H4</bdi> یا <bdi dir="ltr">Origin ⬅ H1</bdi>)،{' '}
                <b className="text-white">۲. زنجیره تودرتوی مولتی‌تایم‌فریم</b> (<bdi dir="ltr">H4 ⊃ H1 ⊃ M5</bdi>) و{' '}
                <b className="text-white">۳. زنجیره علّی و نسل سواپ</b> (<bdi dir="ltr">G0 / G1 / G2</bdi>).
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {[
                {
                  title: '🎯 ۱. عملکرد بر اساس پیوت مستقل تایم بالا (Anchor IP)',
                  rows: chainAnalytics.byAnchorIpTf,
                },
                {
                  title: '🪆 ۲. وضعیت هم‌جهتی تودرتو با گره تایم بالا (HTF ⊃ LTF)',
                  rows: chainAnalytics.byFractalAlignment,
                },
                {
                  title: '🔄 ۳. عملکرد به تفکیک نسل سواپ (Swap Generation)',
                  rows: chainAnalytics.bySwapGeneration,
                },
              ].map((card) => (
                <div
                  key={card.title}
                  className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-2.5"
                >
                  <h3 className="text-[13.5px] font-bold text-[#38bdf8]">
                    {card.title}
                  </h3>
                  <div className="overflow-x-auto max-h-[260px] overflow-y-auto">
                    <table className="w-full text-[11.5px] border-collapse">
                      <thead>
                        <tr className="bg-[#1e293b] text-slate-300">
                          <th className="p-2 text-right">دسته ساختاری</th>
                          <th className="p-2 text-center">تعداد</th>
                          <th className="p-2 text-center">وین‌ریت</th>
                          <th className="p-2 text-center">PF</th>
                          <th className="p-2 text-center">سود خالص</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {card.rows.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="p-4 text-center text-slate-500">
                              داده‌ای در این بازه ثبت نشده است
                            </td>
                          </tr>
                        ) : (
                          card.rows.map((r) => (
                            <tr key={r.periodKey} className="hover:bg-slate-800/40">
                              <td className="p-2 font-semibold text-white">
                                {r.label}
                              </td>
                              <td dir="ltr" className="p-2 text-center">
                                {r.trades}
                              </td>
                              <td dir="ltr" className="p-2 text-center text-emerald-400 font-bold">
                                {r.winRate}%
                              </td>
                              <td dir="ltr" className="p-2 text-center text-sky-400">
                                {r.profitFactor}
                              </td>
                              <td
                                dir="ltr"
                                className={`p-2 text-center font-bold ${
                                  r.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {r.netMoney >= 0 ? '+' : ''}${r.netMoney}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {[
                {
                  title: '🪆 جدول دقیق زنجیره‌های تودرتوی مولتی‌تایم‌فریم (Fractal MTF Chains)',
                  rows: chainAnalytics.byFractalChain,
                },
                {
                  title: '⚡ جدول دقیق زنجیره‌های علّی و تبارشناسی سواپ (Causal & Swap Chains)',
                  rows: chainAnalytics.byCausalChain,
                },
              ].map((card) => (
                <div
                  key={card.title}
                  className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-2.5"
                >
                  <h3 className="text-[13.5px] font-bold text-amber-300">
                    {card.title}
                  </h3>
                  <div className="overflow-x-auto max-h-[320px] overflow-y-auto">
                    <table className="w-full text-[11.5px] border-collapse">
                      <thead>
                        <tr className="bg-[#1e293b] text-slate-300">
                          <th className="p-2 text-right">مسیر زنجیره</th>
                          <th className="p-2 text-center">ترید</th>
                          <th className="p-2 text-center">وین‌ریت</th>
                          <th className="p-2 text-center">PF</th>
                          <th className="p-2 text-center">مجموع R</th>
                          <th className="p-2 text-center">سود ($)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {card.rows.map((r) => (
                          <tr key={r.periodKey} className="hover:bg-slate-800/40">
                            <td dir="ltr" className="p-2 text-right font-mono text-[11px] text-white">
                              {r.label}
                            </td>
                            <td dir="ltr" className="p-2 text-center">
                              {r.trades}
                            </td>
                            <td dir="ltr" className="p-2 text-center text-emerald-400 font-bold">
                              {r.winRate}%
                            </td>
                            <td dir="ltr" className="p-2 text-center text-sky-400">
                              {r.profitFactor}
                            </td>
                            <td
                              dir="ltr"
                              className={`p-2 text-center font-bold ${
                                r.netR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {r.netR >= 0 ? '+' : ''}
                              {r.netR}R
                            </td>
                            <td
                              dir="ltr"
                              className={`p-2 text-center font-extrabold ${
                                r.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {r.netMoney >= 0 ? '+' : ''}${r.netMoney}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 2: GOLDEN KINGS & PATTERN LEADERBOARD                             */}
        {/* ===================================================================== */}
        {activeTab === 'kings' && (
          <div className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[15px] font-bold text-amber-300">
                  👑 جدول رتبه‌بندی کامل ساختارها و سلاطین برگزیده ({kingsRows.length} ساختار)
                </h2>
                <p className="text-[11.5px] text-slate-400">
                  الگوهای برتر را تیک بزنید تا هم در داشبورد شبیه‌سازی شوند و هم با یک کلیک به عنوان فیلتر روی چارت زنده قفل گردند.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const top = kingsRows
                      .filter((r) => r.verdict === 'king' || r.verdict === 'profitable')
                      .map((r) => r.key);
                    setPickedKingKeys(top);
                    setScopeMode('custom_kings');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11.5px] font-bold cursor-pointer"
                >
                  تیک خودکار تمام الگوهای سودده
                </button>
                <button
                  type="button"
                  onClick={handlePushPickedKingsToChart}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0284c7] hover:bg-[#0369a1] text-white text-[11.5px] font-bold cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>ارسال الگوهای تیک‌خورده به چارت زنده ({pickedKingKeys.length})</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-[12px] border-collapse">
                <thead>
                  <tr className="bg-[#1e293b] text-slate-300">
                    <th className="p-2.5 text-center">انتخاب</th>
                    <th className="p-2.5 text-right">تایم‌فریم و نام باکس</th>
                    <th className="p-2.5 text-center">وضعیت</th>
                    <th className="p-2.5 text-center">تعداد</th>
                    <th className="p-2.5 text-center">وین‌ریت</th>
                    <th className="p-2.5 text-center">TP1 / TP2 / TP3 / TP4</th>
                    <th className="p-2.5 text-center">پرافیت فاکتور</th>
                    <th className="p-2.5 text-center">مجموع R</th>
                    <th className="p-2.5 text-center">سود خالص ($)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {kingsRows.map((r) => {
                    const checked = pickedKingKeys.includes(r.key);
                    return (
                      <tr key={r.key} className="hover:bg-slate-800/50">
                        <td className="p-2 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...pickedKingKeys, r.key]
                                : pickedKingKeys.filter((x) => x !== r.key);
                              setPickedKingKeys(next);
                              if (next.length > 0) setScopeMode('custom_kings');
                            }}
                            className="w-4 h-4 accent-amber-400 cursor-pointer"
                          />
                        </td>
                        <td dir="ltr" className="p-2 text-right font-bold text-white">
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[#38bdf8] mr-1.5">
                            {r.tfTag}
                          </span>
                          {r.conciseRole}
                        </td>
                        <td className="p-2 text-center">
                          {r.verdict === 'king' && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10.5px] font-bold">
                              👑 سلطان طلایی
                            </span>
                          )}
                          {r.verdict === 'profitable' && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10.5px] font-bold">
                              ✅ سودده
                            </span>
                          )}
                          {r.verdict === 'neutral' && (
                            <span className="px-2 py-0.5 rounded-full bg-slate-600/30 text-slate-300 text-[10.5px]">
                              ⚖️ مرزی
                            </span>
                          )}
                          {r.verdict === 'toxic' && (
                            <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[10.5px] font-bold">
                              ⛔ فرسایشی
                            </span>
                          )}
                        </td>
                        <td dir="ltr" className="p-2 text-center font-semibold">
                          {r.trades}
                        </td>
                        <td dir="ltr" className="p-2 text-center font-bold text-emerald-400">
                          {r.winRate}%
                        </td>
                        <td dir="ltr" className="p-2 text-center text-slate-300 text-[11px]">
                          {r.tp1Hits} / {r.tp2Hits} / {r.tp3Hits} / {r.tp4Hits}
                        </td>
                        <td dir="ltr" className="p-2 text-center font-bold text-sky-400">
                          {r.profitFactor}
                        </td>
                        <td
                          dir="ltr"
                          className={`p-2 text-center font-bold ${
                            r.netR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {r.netR >= 0 ? '+' : ''}
                          {r.netR}R
                        </td>
                        <td
                          dir="ltr"
                          className={`p-2 text-center font-extrabold ${
                            r.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {r.netMoney >= 0 ? '+' : ''}${r.netMoney}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 3: SCALE-OUT 0.04 LOT vs FIXED TP COMPARISON                      */}
        {/* ===================================================================== */}
        {activeTab === 'scaleout' && (
          <div className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-3">
            <h2 className="text-[15px] font-bold text-cyan-300">
              💎 مقایسه خروج پلکانی ({lotSize} لات در ۴ پله + ریسک‌فری خودکار) با خروج تک‌تارگت
            </h2>
            <p className="text-[11.5px] text-slate-400">
              در مدل پلکانی، با رسیدن قیمت به TP1 یک‌پنجم/یک‌چهارم پوزیشن بسته شده و استاپ روی نقطه ورود (Break-Even) قفل می‌شود؛ در TP2 استاپ به TP1 و در TP3 استاپ به TP2 منتقل می‌گردد.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-[12.5px] border-collapse">
                <thead>
                  <tr className="bg-[#1e293b] text-slate-300">
                    <th className="p-3 text-right">استراتژی مدیریت خروج</th>
                    <th className="p-3 text-center">تعداد ترید</th>
                    <th className="p-3 text-center">وین‌ریت</th>
                    <th className="p-3 text-center">پرافیت فاکتور</th>
                    <th className="p-3 text-center">حداکثر افت (DD)</th>
                    <th className="p-3 text-center">مجموع R</th>
                    <th className="p-3 text-center">سود خالص ($)</th>
                    <th className="p-3 text-center">انتخاب</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {scaleOutRows.map((row) => (
                    <tr
                      key={row.model}
                      className={
                        exitModel === row.model
                          ? 'bg-sky-900/25'
                          : 'hover:bg-slate-800/40'
                      }
                    >
                      <td className="p-3 font-bold text-white">{row.title}</td>
                      <td dir="ltr" className="p-3 text-center">
                        {row.kpis.totalTrades}
                      </td>
                      <td dir="ltr" className="p-3 text-center font-bold text-emerald-400">
                        {row.kpis.winRate}%
                      </td>
                      <td dir="ltr" className="p-3 text-center font-bold text-sky-400">
                        {row.kpis.profitFactor}
                      </td>
                      <td dir="ltr" className="p-3 text-center text-rose-400">
                        ${row.kpis.maxDdMoney} ({row.kpis.maxDdPct}%)
                      </td>
                      <td dir="ltr" className="p-3 text-center font-bold text-amber-300">
                        {row.kpis.totalNetR}R
                      </td>
                      <td
                        dir="ltr"
                        className={`p-3 text-center font-extrabold ${
                          row.kpis.netProfit >= 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {row.kpis.netProfit >= 0 ? '+' : ''}${row.kpis.netProfit}
                      </td>
                      <td className="p-3 text-center">
                        <button
                          type="button"
                          onClick={() => setExitModel(row.model)}
                          className={`px-3 py-1 rounded text-[11px] font-bold cursor-pointer ${
                            exitModel === row.model
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                          }`}
                        >
                          {exitModel === row.model ? 'فعال ✓' : 'فعال‌سازی'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 4: 4-MODE STOP LOSS BATTLE LAB                                    */}
        {/* ===================================================================== */}
        {activeTab === 'sl_battle' && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-3">
              <h2 className="text-[15px] font-bold text-purple-300">
                ⚔️ نبرد هم‌زمان ۴ مدل استاپ‌لاس روی معاملات یکسان
              </h2>
              <EquityCurveCanvas
                curve={sim.curve}
                startingBalance={startingBalance}
                height={320}
                comparisonSeries={slBattle.map((b) => ({
                  label: b.title,
                  color: SL_BATTLE_COLORS[b.mode],
                  points: b.curve,
                }))}
              />

              <div className="overflow-x-auto pt-2">
                <table className="w-full text-[12px] border-collapse">
                  <thead>
                    <tr className="bg-[#1e293b] text-slate-300">
                      <th className="p-2.5 text-right">مدل محاسبه حد ضرر</th>
                      <th className="p-2.5 text-center">متوسط فاصله SL</th>
                      <th className="p-2.5 text-center">وین‌ریت</th>
                      <th className="p-2.5 text-center">پرافیت فاکتور</th>
                      <th className="p-2.5 text-center">حداکثر افت (DD)</th>
                      <th className="p-2.5 text-center">سود خالص ($)</th>
                      <th className="p-2.5 text-center">ارسال به چارت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {slBattle.map((b) => (
                      <tr key={b.mode} className="hover:bg-slate-800/40">
                        <td className="p-2.5 font-bold flex items-center gap-2">
                          <span
                            className="w-3 h-3 rounded-full inline-block"
                            style={{ backgroundColor: SL_BATTLE_COLORS[b.mode] }}
                          />
                          <span>{b.title}</span>
                        </td>
                        <td dir="ltr" className="p-2.5 text-center text-slate-300">
                          {b.avgSlPips} pips
                        </td>
                        <td dir="ltr" className="p-2.5 text-center font-bold text-emerald-400">
                          {b.kpis.winRate}%
                        </td>
                        <td dir="ltr" className="p-2.5 text-center font-bold text-sky-400">
                          {b.kpis.profitFactor}
                        </td>
                        <td dir="ltr" className="p-2.5 text-center text-rose-400">
                          ${b.kpis.maxDdMoney} ({b.kpis.maxDdPct}%)
                        </td>
                        <td
                          dir="ltr"
                          className={`p-2.5 text-center font-extrabold ${
                            b.kpis.netProfit >= 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {b.kpis.netProfit >= 0 ? '+' : ''}${b.kpis.netProfit}
                        </td>
                        <td className="p-2.5 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              sendDashboardCommandToChart({
                                type: 'apply_settings_to_chart',
                                settingsPatch: { slMode: b.mode },
                              });
                              notify(`مدل استاپ «${b.title}» روی چارت فعال شد!`);
                            }}
                            className="px-2.5 py-1 rounded bg-[#0284c7] hover:bg-[#0369a1] text-white text-[11px] font-bold cursor-pointer"
                          >
                            اعمال روی چارت
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 5: TIMEFRAMES, SESSIONS & WAIT BARS                               */}
        {/* ===================================================================== */}
        {activeTab === 'timeframes' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {[
              { title: '⏱️ عملکرد به تفکیک تایم‌فریم', rows: breakdowns.byTimeframe },
              { title: '🌍 عملکرد به تفکیک سشن معاملاتی', rows: breakdowns.bySession },
              { title: '⏳ تحلیل زمان انتظار پولبک تا ورود', rows: breakdowns.byWaitBucket },
              { title: '🕒 تفکیک ساعت‌به‌ساعت (UTC)', rows: breakdowns.byHour },
            ].map((card) => (
              <div
                key={card.title}
                className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-2.5"
              >
                <h3 className="text-[14px] font-bold text-[#38bdf8]">
                  {card.title}
                </h3>
                <div className="overflow-x-auto max-h-[280px] overflow-y-auto">
                  <table className="w-full text-[11.5px] border-collapse">
                    <thead>
                      <tr className="bg-[#1e293b] text-slate-300">
                        <th className="p-2 text-right">بخش</th>
                        <th className="p-2 text-center">تعداد</th>
                        <th className="p-2 text-center">وین‌ریت</th>
                        <th className="p-2 text-center">PF</th>
                        <th className="p-2 text-center">سود خالص</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {card.rows.map((r) => (
                        <tr key={r.periodKey} className="hover:bg-slate-800/40">
                          <td className="p-2 font-semibold text-white">
                            {r.label}
                          </td>
                          <td dir="ltr" className="p-2 text-center">
                            {r.trades}
                          </td>
                          <td dir="ltr" className="p-2 text-center text-emerald-400 font-bold">
                            {r.winRate}%
                          </td>
                          <td dir="ltr" className="p-2 text-center text-sky-400">
                            {r.profitFactor}
                          </td>
                          <td
                            dir="ltr"
                            className={`p-2 text-center font-bold ${
                              r.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {r.netMoney >= 0 ? '+' : ''}${r.netMoney}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 6: WEEKLY PERFORMANCE REPORT                                      */}
        {/* ===================================================================== */}
        {activeTab === 'weekly' && (
          <div className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-3">
            <h2 className="text-[15px] font-bold text-sky-400">
              📅 کارنامه عملکرد هفته به هفته
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-[12px] border-collapse">
                <thead>
                  <tr className="bg-[#1e293b] text-slate-300">
                    <th className="p-2.5 text-right">بازه هفتگی</th>
                    <th className="p-2.5 text-center">معاملات</th>
                    <th className="p-2.5 text-center">برد / باخت</th>
                    <th className="p-2.5 text-center">وین‌ریت</th>
                    <th className="p-2.5 text-center">پرافیت فاکتور</th>
                    <th className="p-2.5 text-center">مجموع R</th>
                    <th className="p-2.5 text-center">سود هفتگی ($)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {breakdowns.byWeek.map((w) => (
                    <tr key={w.periodKey} className="hover:bg-slate-800/40">
                      <td className="p-2.5 font-bold text-white">{w.label}</td>
                      <td dir="ltr" className="p-2.5 text-center">
                        {w.trades}
                      </td>
                      <td dir="ltr" className="p-2.5 text-center text-slate-300">
                        {w.wins}W / {w.losses}L
                      </td>
                      <td dir="ltr" className="p-2.5 text-center font-bold text-emerald-400">
                        {w.winRate}%
                      </td>
                      <td dir="ltr" className="p-2.5 text-center text-sky-400">
                        {w.profitFactor}
                      </td>
                      <td dir="ltr" className="p-2.5 text-center font-bold text-amber-300">
                        {w.netR}R
                      </td>
                      <td
                        dir="ltr"
                        className={`p-2.5 text-center font-extrabold ${
                          w.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {w.netMoney >= 0 ? '+' : ''}${w.netMoney}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 7: ANTI-SL SMART FILTERS PRECISION AUDIT                          */}
        {/* ===================================================================== */}
        {activeTab === 'filters' && (
          <div className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-3">
            <h2 className="text-[15px] font-bold text-indigo-300">
              🛡️ جدول تفکیکی دقت و کارایی ۶ فیلتر هوشمند ضد استاپ (بر مبنای کل ستاپ‌های خام)
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-[12px] border-collapse">
                <thead>
                  <tr className="bg-[#1e293b] text-slate-300">
                    <th className="p-2.5 text-right">نام فیلتر محافظ</th>
                    <th className="p-2.5 text-center">کل معاملات شکارشده</th>
                    <th className="p-2.5 text-center">استاپ‌های نجات‌یافته</th>
                    <th className="p-2.5 text-center">بردهای حذف‌شده</th>
                    <th className="p-2.5 text-center">دقت واقعی فیلتر</th>
                    <th className="p-2.5 text-center">تاثیر خالص دلاری</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {filterAudit.map((f) => (
                    <tr key={f.id} className="hover:bg-slate-800/40">
                      <td className="p-2.5 font-bold text-white">{f.title}</td>
                      <td dir="ltr" className="p-2.5 text-center">
                        {f.removedCount}
                      </td>
                      <td dir="ltr" className="p-2.5 text-center text-emerald-400 font-bold">
                        {f.savedStops}
                      </td>
                      <td dir="ltr" className="p-2.5 text-center text-amber-300">
                        {f.missedWins}
                      </td>
                      <td dir="ltr" className="p-2.5 text-center font-bold text-sky-400">
                        {f.precisionPct}%
                      </td>
                      <td
                        dir="ltr"
                        className={`p-2.5 text-center font-extrabold ${
                          f.moneySavedImpact >= 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {f.moneySavedImpact >= 0 ? '+' : ''}${f.moneySavedImpact}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 8: LOSS INTELLIGENCE & STOP FORENSICS                             */}
        {/* ===================================================================== */}
        {activeTab === 'loss_intel' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-xl bg-[#0f172a] border border-rose-500/30 p-4 space-y-2">
              <h3 className="text-[14px] font-bold text-rose-400">
                🚨 زنجیره استاپ‌ها و ریسک توالی باخت
              </h3>
              <div className="text-[12px] text-slate-300 space-y-2 pt-1">
                <div className="flex justify-between p-2 rounded bg-[#070b14]">
                  <span>بیشترین باخت متوالی (Max Loss Streak):</span>
                  <b dir="ltr" className="text-rose-400">
                    {sim.kpis.maxConsecLosses} ترید
                  </b>
                </div>
                <div className="flex justify-between p-2 rounded bg-[#070b14]">
                  <span>بیشترین برد متوالی (Max Win Streak):</span>
                  <b dir="ltr" className="text-emerald-400">
                    {sim.kpis.maxConsecWins} ترید
                  </b>
                </div>
                <div className="flex justify-between p-2 rounded bg-[#070b14]">
                  <span>مجموع ضرر ناخالص استاپ‌ها:</span>
                  <b dir="ltr" className="text-rose-400">
                    -${sim.kpis.grossLoss}
                  </b>
                </div>
              </div>
            </div>

            <div className="lg:col-span-2 rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-2">
              <h3 className="text-[14px] font-bold text-amber-300">
                🔍 پرضررترین ساختارها (کاندیداهای حذف از تیک‌های چارت)
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-[11.5px] border-collapse">
                  <thead>
                    <tr className="bg-[#1e293b] text-slate-300">
                      <th className="p-2 text-right">الگو</th>
                      <th className="p-2 text-center">تعداد استاپ</th>
                      <th className="p-2 text-center">وین‌ریت</th>
                      <th className="p-2 text-center">برآیند دلاری</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {[...kingsRows]
                      .filter((r) => r.losses > 0)
                      .sort((a, b) => a.netMoney - b.netMoney)
                      .slice(0, 8)
                      .map((r) => (
                        <tr key={r.key}>
                          <td dir="ltr" className="p-2 text-right font-bold text-white">
                            {r.key}
                          </td>
                          <td dir="ltr" className="p-2 text-center text-rose-400 font-bold">
                            {r.losses}
                          </td>
                          <td dir="ltr" className="p-2 text-center">
                            {r.winRate}%
                          </td>
                          <td
                            dir="ltr"
                            className={`p-2 text-center font-bold ${
                              r.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            ${r.netMoney}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ===================================================================== */}
        {/* TAB 9: FULL INTERACTIVE TRADE JOURNAL (+ JUMP TO CHART BOX!)          */}
        {/* ===================================================================== */}
        {activeTab === 'journal' && (
          <div className="rounded-xl bg-[#0f172a] border border-[#1e293b] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-bold text-[#38bdf8]">
                📑 ژورنال جامع معاملات ({filteredJournal.length} ردیف)
              </h2>

              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <input
                  type="text"
                  value={journalSearch}
                  onChange={(e) => setJournalSearch(e.target.value)}
                  placeholder="جستجوی نام گره، زنجیره یا پیوت (مثلاً H4، G1، Origin)..."
                  className="w-64 px-2.5 py-1 rounded bg-[#070b14] border border-[#334155] text-white outline-none"
                />
                <select
                  value={journalTfFilter}
                  onChange={(e) => setJournalTfFilter(e.target.value)}
                  className="px-2 py-1 rounded bg-[#070b14] border border-[#334155] text-white"
                >
                  <option value="ALL">همه تایم‌فریم‌ها</option>
                  <option value="M1">M1</option>
                  <option value="M5">M5</option>
                  <option value="M15">M15</option>
                  <option value="H1">H1</option>
                  <option value="H4">H4</option>
                </select>
                <select
                  value={journalOutcomeFilter}
                  onChange={(e) => setJournalOutcomeFilter(e.target.value)}
                  className="px-2 py-1 rounded bg-[#070b14] border border-[#334155] text-white"
                >
                  <option value="ALL">همه نتایج</option>
                  <option value="WIN">فقط بردها (TP)</option>
                  <option value="LOSS">فقط باخت‌ها (SL)</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto max-h-[470px] overflow-y-auto">
              <table className="w-full text-[11.5px] border-collapse">
                <thead className="sticky top-0 bg-[#1e293b] text-slate-300 z-10">
                  <tr>
                    <th className="p-2 text-center">#</th>
                    <th className="p-2 text-center">زمان ورود (UTC)</th>
                    <th className="p-2 text-center">تایم</th>
                    <th className="p-2 text-right">نام کلی و شناسنامه / زنجیره گره</th>
                    <th className="p-2 text-center">جهت</th>
                    <th className="p-2 text-center">ورود / SL</th>
                    <th className="p-2 text-center">ریسک (پیپ)</th>
                    <th className="p-2 text-center">نتیجه</th>
                    <th className="p-2 text-center">سود خالص</th>
                    <th className="p-2 text-center">چارت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {filteredJournal.map((row, idx) => (
                    <tr key={row.setup.id} className="hover:bg-slate-800/50">
                      <td dir="ltr" className="p-2 text-center text-slate-400">
                        {idx + 1}
                      </td>
                      <td dir="ltr" className="p-2 text-center text-slate-300">
                        {new Date(row.setup.entryTimeMs)
                          .toISOString()
                          .replace('T', ' ')
                          .slice(0, 16)}
                      </td>
                      <td dir="ltr" className="p-2 text-center font-bold text-[#38bdf8]">
                        {row.setup.tfTag}
                      </td>
                      <td className="p-2 text-right space-y-0.5 max-w-[360px]">
                        <div dir="ltr" className="font-bold text-white">
                          {row.setup.passport?.shortChartTitle || row.setup.conciseRole}
                        </div>
                        {row.setup.passport && (
                          <>
                            <div className="text-[10.5px] text-slate-300 leading-snug">
                              {row.setup.passport.descriptionFa}
                            </div>
                            <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10px] text-slate-400">
                              <span>
                                علّی:{' '}
                                <bdi dir="ltr" className="font-mono text-cyan-300">
                                  {row.setup.passport.causalChainText}
                                </bdi>
                              </span>
                              <span>
                                تودرتو:{' '}
                                <bdi dir="ltr" className="font-mono text-emerald-300">
                                  {row.setup.passport.fractalChainText}
                                </bdi>
                              </span>
                            </div>
                          </>
                        )}
                      </td>
                      <td className="p-2 text-center">
                        <span
                          className={`px-2 py-0.5 rounded font-bold text-[10px] ${
                            row.setup.isBuy
                              ? 'bg-emerald-500/20 text-emerald-400'
                              : 'bg-rose-500/20 text-rose-400'
                          }`}
                        >
                          {row.setup.isBuy ? 'BUY' : 'SELL'}
                        </span>
                      </td>
                      <td dir="ltr" className="p-2 text-center font-mono text-[11px]">
                        {row.setup.entryPrice.toFixed(digits)} /{' '}
                        <span className="text-orange-400">
                          {row.setup.slPrice.toFixed(digits)}
                        </span>
                      </td>
                      <td dir="ltr" className="p-2 text-center">
                        {row.riskPips}p
                      </td>
                      <td dir="ltr" className="p-2 text-center font-bold">
                        <span
                          className={
                            row.effectiveR > 0
                              ? 'text-emerald-400'
                              : row.effectiveR < 0
                              ? 'text-rose-400'
                              : 'text-sky-400'
                          }
                        >
                          {row.outcomeLabel} ({row.effectiveR >= 0 ? '+' : ''}
                          {row.effectiveR}R)
                        </span>
                      </td>
                      <td
                        dir="ltr"
                        className={`p-2 text-center font-extrabold ${
                          row.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {row.netMoney >= 0 ? '+' : ''}${row.netMoney}
                      </td>
                      <td className="p-2 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            sendDashboardCommandToChart({
                              type: 'focus_box_on_chart',
                              symbol: snapshot?.symbol || '',
                              boxId: row.setup.boxId,
                              entryTimeMs: row.setup.entryTimeMs,
                            });
                            notify('🎯 چارت روی این گره و خطوط معامله آن فوکوس شد!');
                          }}
                          title="پرش به این گره و نمایش خطوط معامله روی تب چارت"
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-[#0284c7] text-slate-200 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Crosshair className="w-3 h-3" />
                          <span>فوکوس</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
