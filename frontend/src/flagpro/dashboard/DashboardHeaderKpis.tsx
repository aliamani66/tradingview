import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Crown,
  Database,
  DollarSign,
  Download,
  Globe,
  History,
  Layers,
  RefreshCw,
  Scale,
  ShieldAlert,
  Sparkles,
  Target,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { StoredRunSummary } from '../backtest/backtestApi';
import { StoredSymbolSummary } from '../sync/flagProSyncBus';
import { FlagProComputedSnapshot, StopLossMode } from '../types';
import {
  AntiSlFilterId,
  EXIT_STRATEGY_MODELS,
  ExitStrategyModel,
  PortfolioKpis,
} from './analyticsEngine';
import { AnalyzerDashboardFilter } from './BacktestAnalyzerView';
import { DashboardSource, describeRun } from './dataSource';
import { DatasetScopeMode } from './dashboardTypes';

export interface DashboardHeaderKpisProps {
  snapshot: FlagProComputedSnapshot | null;
  dataSource: DashboardSource;
  onChangeDataSource: (next: DashboardSource) => void;
  storedRuns: StoredRunSummary[];
  storedSymbols: StoredSymbolSummary[];
  selectedSymbol: string;
  onSelectSymbol: (nextSym: string) => void;
  isRunSource: boolean;
  scopeMode: DatasetScopeMode;
  onChangeScopeMode: (mode: DatasetScopeMode) => void;
  pickedKingKeysCount: number;
  rawPoolCount: number;
  activeSetupsCount: number;
  onRunAutoOptimizer: () => void;
  onReloadFromDb: () => void;
  analyzerFilter: AnalyzerDashboardFilter | null;
  onClearAnalyzerFilter: () => void;
  enabledAntiSlFilters: Set<AntiSlFilterId>;
  onClearAntiSlFilters: () => void;
  // Simulation controls
  startingBalance: number;
  onChangeStartingBalance: (v: number) => void;
  lotSize: number;
  onChangeLotSize: (v: number) => void;
  commissionPerLot: number;
  onChangeCommissionPerLot: (v: number) => void;
  pipValuePerStdLot: number;
  onChangePipValuePerStdLot: (v: number) => void;
  slModeOverride: StopLossMode;
  onChangeSlMode: (v: StopLossMode) => void;
  exitModel: ExitStrategyModel;
  onChangeExitModel: (v: ExitStrategyModel) => void;
  onExportCsv: () => void;
  kpis: PortfolioKpis;
  basketOverrideNotice?: {
    ruleCount: number;
    overrideMode: 'per_rule' | 'global_override';
    onRestorePerRule: () => void;
  };
}

/**
 * Compact OLED top header, slim active-filter chips, simulation toolbar, and 2-tier KPI hierarchy.
 */
export const DashboardHeaderKpis: React.FC<DashboardHeaderKpisProps> = ({
  snapshot,
  dataSource,
  onChangeDataSource,
  storedRuns,
  storedSymbols,
  selectedSymbol,
  onSelectSymbol,
  isRunSource,
  scopeMode,
  onChangeScopeMode,
  pickedKingKeysCount,
  rawPoolCount,
  activeSetupsCount,
  onRunAutoOptimizer,
  onReloadFromDb,
  analyzerFilter,
  onClearAnalyzerFilter,
  enabledAntiSlFilters,
  onClearAntiSlFilters,
  startingBalance,
  onChangeStartingBalance,
  lotSize,
  onChangeLotSize,
  commissionPerLot,
  onChangeCommissionPerLot,
  pipValuePerStdLot,
  onChangePipValuePerStdLot,
  slModeOverride,
  onChangeSlMode,
  exitModel,
  onChangeExitModel,
  onExportCsv,
  kpis,
  basketOverrideNotice,
}) => {
  const isProfitable = kpis.netProfit >= 0;

  return (
    <div className="space-y-2">
      {/* Compact Single-Row Top Header */}
      <header className="fp-card-elevated px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h1 className="text-[13.5px] font-extrabold text-white tracking-tight flex items-center gap-1.5">
            <span>داشبورد تحلیلی FlagPro</span>
          </h1>
          {snapshot && (
            <span dir="ltr" className="fp-badge fp-badge-accent fp-num">
              {snapshot.symbol} · {snapshot.chartTf}
            </span>
          )}
          {dataSource.kind === 'live' && (
            <span
              title="اسم گره‌ها در منبع زنده با نگاه به آینده ساخته می‌شوند؛ برای تصمیم‌گیری از یک اجرای بک‌تست استفاده کنید."
              className="fp-badge fp-badge-warn"
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>حالت زنده (Look-Ahead) — برای ارزیابی دقیق بک‌تست انتخاب کنید</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Source Selector */}
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#060911] border border-slate-700/70">
            <History className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
            <span className="text-[10.5px] text-slate-400">منبع:</span>
            <select
              value={dataSource.kind === 'run' ? `run:${dataSource.runId}` : 'live'}
              onChange={(e) => {
                const val = e.target.value;
                if (val.startsWith('run:')) {
                  onChangeDataSource({ kind: 'run', runId: val.slice(4) });
                } else {
                  onChangeDataSource({ kind: 'live' });
                }
              }}
              className="bg-transparent text-[11.5px] font-bold text-amber-300 outline-none cursor-pointer max-w-[270px]"
            >
              <option value="live" className="bg-[#0c1220] text-white">
                چارت زنده
              </option>
              {storedRuns.map((r) => (
                <option key={r.id} value={`run:${r.id}`} className="bg-[#0c1220] text-white">
                  {describeRun(r)}
                </option>
              ))}
            </select>
          </div>

          {/* DB Symbol Switcher (Live Only) */}
          {dataSource.kind === 'live' && (
            <div className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#060911] border border-slate-700/70">
              <Database className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
              <select
                value={selectedSymbol}
                onChange={(e) => onSelectSymbol(e.target.value)}
                dir="ltr"
                className="bg-transparent text-[11.5px] font-bold text-[#38bdf8] fp-num outline-none cursor-pointer"
              >
                {storedSymbols.length === 0 && snapshot && (
                  <option value={snapshot.symbol} className="bg-[#0c1220]">
                    {snapshot.symbol} ({snapshot.chartTf})
                  </option>
                )}
                {storedSymbols.map((s) => (
                  <option key={s.symbol} value={s.symbol} className="bg-[#0c1220]">
                    {s.symbol} ({s.chart_tf} · {s.raw_trades})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Scope Mode Pills (Live Only) */}
          {!isRunSource && (
            <div className="flex rounded-lg bg-[#060911] border border-slate-700/70 p-0.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => onChangeScopeMode('chart_filtered')}
                className={`flex items-center gap-1 px-2 py-1 rounded-md font-semibold cursor-pointer ${
                  scopeMode === 'chart_filtered'
                    ? 'bg-[#0284c7] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Target className="w-3 h-3" />
                <span>چارت (<span className="fp-num">{snapshot?.trades?.length ?? 0}</span>)</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeScopeMode('raw_unfiltered')}
                className={`flex items-center gap-1 px-2 py-1 rounded-md font-semibold cursor-pointer ${
                  scopeMode === 'raw_unfiltered'
                    ? 'bg-[#0284c7] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Globe className="w-3 h-3" />
                <span>خام (<span className="fp-num">{rawPoolCount}</span>)</span>
              </button>
              {pickedKingKeysCount > 0 && (
                <button
                  type="button"
                  onClick={() => onChangeScopeMode('custom_kings')}
                  className={`flex items-center gap-1 px-2 py-1 rounded-md font-semibold cursor-pointer ${
                    scopeMode === 'custom_kings'
                      ? 'bg-amber-600 text-white'
                      : 'text-amber-300 hover:text-white'
                  }`}
                >
                  <Crown className="w-3 h-3" />
                  <span>گلچین (<span className="fp-num">{pickedKingKeysCount}</span>)</span>
                </button>
              )}
            </div>
          )}

          {!isRunSource && (
            <button
              type="button"
              onClick={onRunAutoOptimizer}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold cursor-pointer"
            >
              <Sparkles className="w-3 h-3" />
              <span>بهینه‌ساز خودکار</span>
            </button>
          )}

          <button
            type="button"
            onClick={onReloadFromDb}
            title="بارگذاری مجدد از دیتابیس SQLite"
            className="p-1.5 rounded-lg bg-[#060911] hover:bg-slate-800 border border-slate-700/70 text-slate-300 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Slim Active Filter Chips Bar */}
      {(analyzerFilter || enabledAntiSlFilters.size > 0) && (
        <div className="rounded-lg bg-[#0c4a6e]/25 border border-[#38bdf8]/40 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sky-200 font-semibold flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              دیتای فعال: <strong className="text-white fp-num">{activeSetupsCount}</strong> از <span className="fp-num">{rawPoolCount}</span>
            </span>
            {analyzerFilter && (
              <span className="fp-badge fp-badge-accent">
                فیلتر تحلیلگر: {analyzerFilter.allowedTfs.length} TF
                {analyzerFilter.selectedZoneKeys.length > 0 ? ` · ${analyzerFilter.selectedZoneKeys.length} ناحیه` : ''}
                {analyzerFilter.side !== 'ALL' ? ` · ${analyzerFilter.side}` : ''}
              </span>
            )}
            {basketOverrideNotice && basketOverrideNotice.ruleCount > 0 && (
              <span className="fp-badge fp-badge-neutral">
                سبد {basketOverrideNotice.ruleCount} قانون:{' '}
                {basketOverrideNotice.overrideMode === 'per_rule'
                  ? 'مستقل هر ردیف'
                  : 'سراسری'}
              </span>
            )}
            {enabledAntiSlFilters.size > 0 && (
              <span className="fp-badge fp-badge-neutral">
                {enabledAntiSlFilters.size} فیلتر ضد استاپ فعال
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {basketOverrideNotice &&
              basketOverrideNotice.ruleCount > 0 &&
              basketOverrideNotice.overrideMode === 'global_override' && (
                <button
                  type="button"
                  onClick={basketOverrideNotice.onRestorePerRule}
                  className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white text-[10.5px] font-bold cursor-pointer"
                >
                  بازگشت به مدل مستقل هر ردیف
                </button>
              )}
            {analyzerFilter && (
              <button
                type="button"
                onClick={onClearAnalyzerFilter}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-rose-600/80 hover:bg-rose-500 text-white text-[10.5px] font-bold cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>پاک‌کردن فیلتر تحلیلگر</span>
              </button>
            )}
            {enabledAntiSlFilters.size > 0 && (
              <button
                type="button"
                onClick={onClearAntiSlFilters}
                className="px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10.5px] font-bold cursor-pointer"
              >
                خاموش‌کردن فیلترهای ضد استاپ
              </button>
            )}
          </div>
        </div>
      )}

      {/* Compact Capital & Simulation Toolbar */}
      <div className="fp-card px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="flex items-center gap-1">
            <span className="text-slate-400">بالانس ($):</span>
            <input
              type="number"
              min={10}
              value={startingBalance}
              onChange={(e) => onChangeStartingBalance(Math.max(10, Number(e.target.value) || 100))}
              dir="ltr"
              className="fp-input fp-num w-18 px-1.5 py-0.5 text-center font-bold text-white"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="text-slate-400">لات:</span>
            <input
              type="number"
              min={0.01}
              step={0.01}
              value={lotSize}
              onChange={(e) => onChangeLotSize(Math.max(0.01, Number(e.target.value) || 0.04))}
              dir="ltr"
              className="fp-input fp-num w-16 px-1.5 py-0.5 text-center font-bold text-[#38bdf8]"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="text-slate-400">کمیسیون ($):</span>
            <input
              type="number"
              min={0}
              step={0.5}
              value={commissionPerLot}
              onChange={(e) => onChangeCommissionPerLot(Math.max(0, Number(e.target.value) || 0))}
              dir="ltr"
              className="fp-input fp-num w-14 px-1.5 py-0.5 text-center font-bold text-white"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="text-slate-400">ارزش پیپ ($):</span>
            <input
              type="number"
              min={0.1}
              step={0.1}
              value={pipValuePerStdLot}
              onChange={(e) => onChangePipValuePerStdLot(Math.max(0.1, Number(e.target.value) || 1))}
              dir="ltr"
              className="fp-input fp-num w-14 px-1.5 py-0.5 text-center font-bold text-white"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="text-slate-400">استاپ:</span>
            <select
              value={slModeOverride}
              onChange={(e) => onChangeSlMode(e.target.value as StopLossMode)}
              className="fp-select px-2 py-0.5 text-cyan-300 font-semibold cursor-pointer"
            >
              <option value="atr_buffer">ATR + بافر</option>
              <option value="fixed_pips">پیپ ثابت</option>
              <option value="pure_atr">ATR خالص</option>
              <option value="box_percent">درصدی باکس</option>
            </select>
          </label>
          <label className="flex items-center gap-1">
            <span className="text-slate-400">مدل خروج:</span>
            <select
              value={exitModel}
              onChange={(e) => onChangeExitModel(e.target.value as ExitStrategyModel)}
              className="fp-select px-2 py-0.5 text-amber-300 font-semibold cursor-pointer max-w-[220px]"
            >
              {EXIT_STRATEGY_MODELS.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.title}
                </option>
              ))}
            </select>
          </label>
        </div>

        <button
          type="button"
          onClick={onExportCsv}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>خروجی CSV</span>
        </button>
      </div>

      {/* 2-Tier KPI Hierarchy */}
      {/* Tier 1: 5 Hero Financial Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2">
        {/* Hero 1: Net Profit */}
        <div
          className={`fp-card-elevated px-3 py-2 flex flex-col justify-between min-w-0 border-r-2 ${
            isProfitable ? 'border-r-emerald-400' : 'border-r-rose-500'
          }`}
        >
          <div className="flex items-center justify-between text-[10.5px] text-slate-400">
            <span>سود خالص</span>
            <TrendingUp className={`w-3.5 h-3.5 shrink-0 ${isProfitable ? 'text-emerald-400' : 'text-rose-400'}`} />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1">
            <span
              dir="ltr"
              className={`fp-num text-[17px] font-extrabold ${
                isProfitable ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {isProfitable ? '+' : ''}${kpis.netProfit}
            </span>
            <span
              dir="ltr"
              className={`inline-flex items-center gap-0.5 fp-num text-[10.5px] font-bold ${
                isProfitable ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {isProfitable ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
              {kpis.netProfitPct >= 0 ? '+' : ''}{kpis.netProfitPct}%
            </span>
          </div>
        </div>

        {/* Hero 2: Final Balance */}
        <div className="fp-card-elevated px-3 py-2 flex flex-col justify-between min-w-0 border-r-2 border-r-amber-400">
          <div className="flex items-center justify-between text-[10.5px] text-slate-400">
            <span>بالانس نهایی</span>
            <Wallet className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1">
            <span dir="ltr" className="fp-num text-[17px] font-extrabold text-amber-300">
              ${kpis.finalBalance}
            </span>
            <span dir="ltr" className="fp-num text-[10px] text-slate-400">
              سقف: ${kpis.peakBalance}
            </span>
          </div>
        </div>

        {/* Hero 3: Max Drawdown */}
        <div className="fp-card-elevated px-3 py-2 flex flex-col justify-between min-w-0 border-r-2 border-r-rose-500">
          <div className="flex items-center justify-between text-[10.5px] text-slate-400">
            <span>حداکثر افت (DD)</span>
            <ShieldAlert className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1">
            <span dir="ltr" className="fp-num text-[17px] font-extrabold text-rose-400">
              ${kpis.maxDdMoney}
            </span>
            <span dir="ltr" className="fp-num text-[10px] text-slate-400">
              {kpis.maxDdPct}% · Eq: {kpis.maxEquityDdPct}%
            </span>
          </div>
        </div>

        {/* Hero 4: Profit Factor */}
        <div className="fp-card-elevated px-3 py-2 flex flex-col justify-between min-w-0 border-r-2 border-r-sky-400">
          <div className="flex items-center justify-between text-[10.5px] text-slate-400">
            <span>پرافیت فاکتور</span>
            <Scale className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1">
            <span dir="ltr" className="fp-num text-[17px] font-extrabold text-[#38bdf8]">
              {kpis.profitFactor}
            </span>
            <span className="text-[10px] text-slate-400">نسبت سود/ضرر</span>
          </div>
        </div>

        {/* Hero 5: Win Rate */}
        <div className="fp-card-elevated px-3 py-2 flex flex-col justify-between min-w-0 border-r-2 border-r-emerald-400 col-span-2 sm:col-span-2 xl:col-span-1">
          <div className="flex items-center justify-between text-[10.5px] text-slate-400">
            <span>وین‌ریت</span>
            <Target className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1">
            <span dir="ltr" className="fp-num text-[17px] font-extrabold text-emerald-400">
              {kpis.winRate}%
            </span>
            <span dir="ltr" className="fp-num text-[10px] text-slate-400">
              {kpis.wins}W / {kpis.losses}L
            </span>
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            برد {kpis.wins} · باخت {kpis.losses} · سربه‌سر {kpis.breakevenTrades} · باز {kpis.openTrades}
          </div>
        </div>
      </div>

      {/* Tier 2: Compact Secondary Metrics Strip */}
      <div className="fp-card px-3 py-1.5 grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-slate-400">
            <DollarSign className="w-3.5 h-3.5 text-slate-500" />
            <span>بالانس شروع</span>
          </span>
          <span dir="ltr" className="fp-num font-bold text-white">${kpis.startingBalance}</span>
        </div>

        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-slate-400">
            <BarChart3 className="w-3.5 h-3.5 text-slate-500" />
            <span>معاملات / مجموع R</span>
          </span>
          <span dir="ltr" className="fp-num font-bold text-white">
            {kpis.totalTrades} <span className="text-amber-300">({kpis.totalNetR}R)</span>
          </span>
        </div>

        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-slate-400">
            <Activity className="w-3.5 h-3.5 text-slate-500" />
            <span>امید ریاضی ترید</span>
          </span>
          <span dir="ltr" className="fp-num font-bold text-purple-300">
            ${kpis.avgTradeMoney} <span className="text-slate-400">({kpis.avgTradeR}R)</span>
          </span>
        </div>

        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-slate-400">
            <Layers className="w-3.5 h-3.5 text-slate-500" />
            <span>باز همزمان (بیشینه/میانگین)</span>
          </span>
          <span dir="ltr" className="fp-num font-bold text-cyan-300">
            {kpis.maxConcurrent} / {kpis.avgConcurrent}
          </span>
        </div>
      </div>
    </div>
  );
};
