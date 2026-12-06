import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Database,
  DollarSign,
  Download,
  Globe,
  History,
  Layers,
  Palette,
  Pause,
  RefreshCw,
  Scale,
  ShieldAlert,
  Sparkles,
  Square,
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
  DEFAULT_LOT_SIZE,
  DEFAULT_STARTING_BALANCE,
  EXIT_STRATEGY_MODELS,
  ExitStrategyModel,
  PortfolioKpis,
} from './analyticsEngine';
import { AnalyzerDashboardFilter } from './BacktestAnalyzerView';
import type { BacktestRunLiveStatus } from './BacktestPanel';
import { DashboardSource, describeRun } from './dataSource';
import { formatWholeDollar } from './dashboardFormat';
import { DASHBOARD_THEMES, DashboardThemeId } from './dashboardThemes';
import { DatasetScopeMode } from './dashboardTypes';
import { FpNumberField } from './FpNumberField';
import { EXIT_MODEL_SHORT_LABELS } from './nodeTypeTable';
import { SL_MODE_SHORT_LABELS_FA } from '../ui/zoneLockSummary';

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
  rawPoolCount: number;
  activeSetupsCount: number;
  onReloadFromDb: () => void;
  backtestLiveStatus?: BacktestRunLiveStatus | null;
  onJumpToBacktest?: () => void;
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
  swapBuyPerLotPerNight: number;
  onChangeSwapBuyPerLotPerNight: (v: number) => void;
  swapSellPerLotPerNight: number;
  onChangeSwapSellPerLotPerNight: (v: number) => void;
  pipValuePerStdLot: number;
  onChangePipValuePerStdLot: (v: number) => void;
  minStopPips: number;
  onChangeMinStopPips: (v: number) => void;
  slModeOverride: StopLossMode;
  onChangeSlMode: (v: StopLossMode) => void;
  exitModel: ExitStrategyModel;
  onChangeExitModel: (v: ExitStrategyModel) => void;
  onExportCsv: () => void;
  kpis: PortfolioKpis;
  themeId: DashboardThemeId;
  onChangeTheme: (next: DashboardThemeId) => void;
  basketOverrideNotice?: {
    ruleCount: number;
    overrideMode: 'per_rule' | 'global_override';
    singleRuleSlMode?: StopLossMode;
    singleRuleExitModel?: ExitStrategyModel;
    onRestorePerRule: () => void;
  };
}

/**
 * Multi-theme dashboard top bar, theme switcher, custom numeric steppers, and 6 elevated Hero KPI tiles.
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
  rawPoolCount,
  activeSetupsCount,
  onReloadFromDb,
  backtestLiveStatus,
  onJumpToBacktest,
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
  swapBuyPerLotPerNight,
  onChangeSwapBuyPerLotPerNight,
  swapSellPerLotPerNight,
  onChangeSwapSellPerLotPerNight,
  pipValuePerStdLot,
  onChangePipValuePerStdLot,
  minStopPips,
  onChangeMinStopPips,
  slModeOverride,
  onChangeSlMode,
  exitModel,
  onChangeExitModel,
  onExportCsv,
  kpis,
  themeId,
  onChangeTheme,
  basketOverrideNotice,
}) => {
  const isProfitable = kpis.netProfit >= 0;
  const isPositiveR = kpis.totalNetR >= 0;

  return (
    <div className="fp-top-deck p-3 space-y-2.5">
      {/* Compact Single-Row Top Header */}
      <header className="fp-card-elevated px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h1 className="text-[14px] font-extrabold fp-text tracking-tight flex items-center gap-1.5">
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

        <div className="flex flex-wrap items-center gap-2">
          {/* Theme Switcher Pill */}
          <div
            title="انتخاب تم رنگی داشبورد"
            className="fp-pill-group text-[10.5px]"
          >
            <span className="px-1.5 fp-muted flex items-center" aria-hidden="true">
              <Palette className="w-3.5 h-3.5" />
            </span>
            {DASHBOARD_THEMES.map((t) => {
              const active = themeId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onChangeTheme(t.id)}
                  data-active={active}
                  className="fp-pill-btn flex items-center gap-1.5"
                >
                  <span className="flex items-center gap-0.5 shrink-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full border shadow-sm"
                      style={{ backgroundColor: t.swatches[0], borderColor: 'var(--fp-border-strong)' }}
                    />
                    <span
                      className="w-2.5 h-2.5 rounded-full border shadow-sm"
                      style={{ backgroundColor: t.swatches[1], borderColor: 'var(--fp-border-strong)' }}
                    />
                  </span>
                  <span>{t.shortFa}</span>
                </button>
              );
            })}
          </div>

          {/* Source Selector */}
          <div className="fp-well flex items-center gap-1.5 px-2.5 py-1 rounded-lg">
            <History className="w-3.5 h-3.5 fp-accent shrink-0" />
            <span className="text-[10.5px] fp-muted">منبع:</span>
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
              className="bg-transparent text-[11.5px] font-bold fp-warn outline-none cursor-pointer max-w-[260px]"
            >
              <option value="live">چارت زنده</option>
              {storedRuns.map((r) => (
                <option key={r.id} value={`run:${r.id}`}>
                  {describeRun(r)}
                  {r.stepSec === 300 ? ' — گام ۵ دقیقه (دقیق نیست)' : ''}
                </option>
              ))}
            </select>
          </div>

          {/* DB Symbol Switcher (Live Only) */}
          {dataSource.kind === 'live' && (
            <div className="fp-well flex items-center gap-1 px-2 py-1 rounded-lg">
              <Database className="w-3.5 h-3.5 fp-accent shrink-0" />
              <select
                value={selectedSymbol}
                onChange={(e) => onSelectSymbol(e.target.value)}
                dir="ltr"
                className="bg-transparent text-[11.5px] font-bold fp-accent fp-num outline-none cursor-pointer"
              >
                {storedSymbols.length === 0 && snapshot && (
                  <option value={snapshot.symbol}>
                    {snapshot.symbol} ({snapshot.chartTf})
                  </option>
                )}
                {storedSymbols.map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.symbol} ({s.chart_tf} · {s.raw_trades})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Scope Mode Pills (Live Only) */}
          {!isRunSource && (
            <div className="fp-pill-group text-[10.5px]">
              <button
                type="button"
                disabled={analyzerFilter !== null}
                title={
                  analyzerFilter !== null
                    ? 'تا زمان فعال‌بودن فیلتر تحلیلگر، کل دیتای خام مبنا قرار می‌گیرد؛ برای مشاهدهٔ صرفاً فیلتر چارت، فیلتر تحلیلگر را پاک کنید'
                    : 'نمایش معاملات فیلترشده روی چارت'
                }
                onClick={() => onChangeScopeMode('chart_filtered')}
                data-active={analyzerFilter === null && scopeMode === 'chart_filtered'}
                className={`fp-pill-btn flex items-center gap-1 ${
                  analyzerFilter !== null ? 'opacity-50 cursor-not-allowed' : ''
                }`}
              >
                <Target className="w-3 h-3" />
                <span>چارت (<span className="fp-num">{snapshot?.trades?.length ?? 0}</span>)</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeScopeMode('raw_unfiltered')}
                data-active={analyzerFilter !== null || scopeMode === 'raw_unfiltered'}
                className="fp-pill-btn flex items-center gap-1"
              >
                <Globe className="w-3 h-3" />
                <span>خام (<span className="fp-num">{rawPoolCount}</span>)</span>
              </button>
            </div>
          )}

          {backtestLiveStatus?.running && (
            <div className="fp-callout-profit flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px]">
              <button
                type="button"
                onClick={onJumpToBacktest}
                title={backtestLiveStatus.stageText}
                className="flex items-center gap-1.5 font-bold fp-profit cursor-pointer"
              >
                <span
                  className="w-2 h-2 rounded-full animate-pulse"
                  style={{ backgroundColor: 'var(--fp-profit)' }}
                />
                <span dir="ltr" className="fp-num">
                  بک‌تست {backtestLiveStatus.symbol} · {backtestLiveStatus.chunkText ? `${backtestLiveStatus.chunkText} · ` : ''}{backtestLiveStatus.pct.toFixed(0)}%
                </span>
              </button>
              <button
                type="button"
                disabled={Boolean(backtestLiveStatus.stoppingMode)}
                onClick={backtestLiveStatus.onPause}
                title="توقف موقت و ذخیره تکه‌های انجام‌شده"
                className={`fp-btn-secondary fp-warn flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                  backtestLiveStatus.stoppingMode ? 'opacity-60 cursor-wait' : 'cursor-pointer'
                }`}
              >
                <Pause className="w-2.5 h-2.5" />
                <span>{backtestLiveStatus.stoppingMode === 'pausing' ? 'توقف...' : 'توقف'}</span>
              </button>
              <button
                type="button"
                disabled={Boolean(backtestLiveStatus.stoppingMode)}
                onClick={backtestLiveStatus.onCancel}
                title="لغو اجرای بک‌تست عمیق"
                className={`fp-btn-danger flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                  backtestLiveStatus.stoppingMode ? 'opacity-60 cursor-wait' : 'cursor-pointer'
                }`}
              >
                <Square className="w-2.5 h-2.5" />
                <span>
                  {backtestLiveStatus.stoppingMode === 'cancelling'
                    ? 'لغو...'
                    : backtestLiveStatus.confirmCancelArmed
                      ? 'تایید لغو؟'
                      : 'لغو'}
                </span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onReloadFromDb}
            title="بارگذاری مجدد از دیتابیس SQLite"
            className="fp-btn-secondary p-1.5 rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Slim Active Filter Chips Bar */}
      {(analyzerFilter || enabledAntiSlFilters.size > 0) && (
        <div className="fp-callout-accent rounded-lg px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="fp-text-secondary font-semibold flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 fp-warn" />
              دیتای فعال: <strong className="fp-text fp-num">{activeSetupsCount}</strong> از{' '}
              <span className="fp-num">{rawPoolCount}</span>
            </span>
            {analyzerFilter && (
              <span className="fp-badge fp-badge-accent">
                فیلتر تحلیلگر: {analyzerFilter.allowedTfs.length} TF
                {analyzerFilter.selectedZoneKeys.length > 0 ? ` · ${analyzerFilter.selectedZoneKeys.length} ناحیه` : ''}
                {analyzerFilter.side !== 'ALL' ? ` · ${analyzerFilter.side}` : ''}
              </span>
            )}
            {basketOverrideNotice &&
              (basketOverrideNotice.ruleCount > 1 || basketOverrideNotice.overrideMode === 'global_override' ? (
                <span className="fp-badge fp-badge-violet">
                  {basketOverrideNotice.ruleCount > 1
                    ? `سبد ${basketOverrideNotice.ruleCount} قانون: `
                    : 'مدل دستی سراسری: '}
                  {basketOverrideNotice.overrideMode === 'per_rule'
                    ? 'مستقل هر ردیف'
                    : 'سراسری'}
                </span>
              ) : (basketOverrideNotice.singleRuleSlMode || basketOverrideNotice.singleRuleExitModel) ? (
                <span className="fp-badge fp-badge-violet">
                  اجرای استراتژی:{' '}
                  {SL_MODE_SHORT_LABELS_FA[basketOverrideNotice.singleRuleSlMode ?? slModeOverride]}
                  {' · '}
                  <bdi dir="ltr" className="fp-num">
                    {EXIT_MODEL_SHORT_LABELS[basketOverrideNotice.singleRuleExitModel ?? exitModel] ??
                      (basketOverrideNotice.singleRuleExitModel ?? exitModel)}
                  </bdi>
                </span>
              ) : null)}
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
                  className="fp-btn-secondary px-2 py-0.5 rounded text-[10.5px] font-bold fp-warn cursor-pointer"
                >
                  بازگشت به مدل مستقل هر ردیف
                </button>
              )}
            {analyzerFilter && (
              <button
                type="button"
                onClick={onClearAnalyzerFilter}
                className="fp-btn-danger flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-bold cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>پاک‌کردن فیلتر تحلیلگر</span>
              </button>
            )}
            {enabledAntiSlFilters.size > 0 && (
              <button
                type="button"
                onClick={onClearAntiSlFilters}
                className="fp-btn-secondary px-2 py-0.5 rounded text-[10.5px] font-bold cursor-pointer"
              >
                خاموش‌کردن فیلترهای ضد استاپ
              </button>
            )}
          </div>
        </div>
      )}

      {/* Compact Capital & Simulation Toolbar with Custom Stepper Fields */}
      <div className="fp-card px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1">
            <span className="fp-muted font-medium">بالانس ($):</span>
            <FpNumberField
              min={10}
              step={50}
              value={startingBalance}
              onChange={(raw) => onChangeStartingBalance(Math.max(10, Number(raw) || DEFAULT_STARTING_BALANCE))}
              widthClass="w-[74px]"
              ariaLabel="بالانس شروع"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="fp-muted font-medium">لات:</span>
            <FpNumberField
              min={0.01}
              step={0.01}
              value={lotSize}
              onChange={(raw) => onChangeLotSize(Math.max(0.01, Number(raw) || DEFAULT_LOT_SIZE))}
              widthClass="w-[68px]"
              inputClassName="fp-accent"
              ariaLabel="حجم معامله"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="fp-muted font-medium">کمیسیون ($):</span>
            <FpNumberField
              min={0}
              step={0.5}
              value={commissionPerLot}
              onChange={(raw) => onChangeCommissionPerLot(Math.max(0, Number(raw) || 0))}
              widthClass="w-[60px]"
              ariaLabel="کمیسیون"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="fp-muted font-medium">سواپ خرید ($/لات/شب):</span>
            <FpNumberField
              min={0}
              step={0.5}
              value={swapBuyPerLotPerNight}
              onChange={(raw) => onChangeSwapBuyPerLotPerNight(Math.max(0, Number(raw) || 0))}
              widthClass="w-[60px]"
              ariaLabel="سواپ خرید شبانه"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="fp-muted font-medium">سواپ فروش ($/لات/شب):</span>
            <FpNumberField
              min={0}
              step={0.5}
              value={swapSellPerLotPerNight}
              onChange={(raw) => onChangeSwapSellPerLotPerNight(Math.max(0, Number(raw) || 0))}
              widthClass="w-[60px]"
              ariaLabel="سواپ فروش شبانه"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="fp-muted font-medium">ارزش پیپ ($):</span>
            <FpNumberField
              min={0.1}
              step={0.5}
              value={pipValuePerStdLot}
              onChange={(raw) => onChangePipValuePerStdLot(Math.max(0.1, Number(raw) || 1))}
              widthClass="w-[60px]"
              ariaLabel="ارزش پیپ"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="fp-muted font-medium">استاپ:</span>
            <select
              value={slModeOverride}
              onChange={(e) => onChangeSlMode(e.target.value as StopLossMode)}
              className="fp-select px-1.5 py-1 fp-cyan font-semibold cursor-pointer"
            >
              <option value="atr_buffer">ATR + بافر</option>
              <option value="fixed_pips">پیپ ثابت</option>
              <option value="pure_atr">ATR خالص</option>
              <option value="box_percent">درصدی باکس</option>
            </select>
          </label>
          <label className="flex items-center gap-1">
            <span className="fp-muted font-medium">مدل خروج:</span>
            <select
              value={exitModel}
              onChange={(e) => onChangeExitModel(e.target.value as ExitStrategyModel)}
              className="fp-select px-1.5 py-1 fp-warn font-semibold cursor-pointer max-w-[185px]"
            >
              {EXIT_STRATEGY_MODELS.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.title}
                </option>
              ))}
            </select>
          </label>
          <label
            className="flex items-center gap-1"
            title="حداقل فاصله استاپ مجاز (پیپ) برای جلوگیری از خوردن سود توسط اسپرد و کمیسیون (پیش‌فرض ۲.۲؛ ۰ = خاموش)"
          >
            <span className="fp-warn font-semibold">حداقل SL (پیپ):</span>
            <FpNumberField
              min={0}
              step={0.1}
              value={minStopPips}
              onChange={(raw) => {
                const v = Number(raw);
                onChangeMinStopPips(Number.isFinite(v) ? Math.max(0, v) : 0);
              }}
              widthClass="w-[62px]"
              inputClassName="fp-warn"
              ariaLabel="حداقل فاصله استاپ"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={onExportCsv}
          className="fp-btn-secondary flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-bold text-[11px] cursor-pointer shrink-0"
        >
          <Download className="w-3.5 h-3.5 fp-profit" />
          <span>خروجی CSV</span>
        </button>
      </div>

      {/* 2-Tier KPI Hierarchy — Tier 1: 6 Elevated Hero KPI Tiles */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
        {/* Hero 1: Net Profit */}
        <div className="fp-kpi-tile px-3.5 py-2.5 flex flex-col justify-between min-w-0">
          <div
            className="fp-kpi-tile-strip"
            style={{ backgroundColor: isProfitable ? 'var(--fp-profit)' : 'var(--fp-loss)' }}
          />
          <div className="flex items-center justify-between text-[11px] fp-muted">
            <span className="font-semibold">سود خالص</span>
            <span
              style={{
                backgroundColor: isProfitable ? 'var(--fp-profit-soft)' : 'var(--fp-loss-soft)',
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
            >
              <TrendingUp className={`w-3.5 h-3.5 ${isProfitable ? 'fp-profit' : 'fp-loss'}`} />
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1.5">
            <span
              dir="ltr"
              className={`fp-num text-[18px] font-extrabold ${
                isProfitable ? 'fp-profit' : 'fp-loss'
              }`}
            >
              {formatWholeDollar(kpis.netProfit, { signed: true })}
            </span>
            <span
              dir="ltr"
              className={`inline-flex items-center gap-0.5 fp-num text-[10.5px] font-bold ${
                isProfitable ? 'fp-profit' : 'fp-loss'
              }`}
            >
              {isProfitable ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
              {kpis.netProfitPct >= 0 ? '+' : ''}{kpis.netProfitPct}%
            </span>
          </div>
          <div className="text-[10px] fp-soft mt-1">بازده خالص حساب</div>
        </div>

        {/* Hero 2: Trades Count & Total R (Promoted to Tier 1 Hero Tile) */}
        <div className="fp-kpi-tile px-3.5 py-2.5 flex flex-col justify-between min-w-0">
          <div
            className="fp-kpi-tile-strip"
            style={{ backgroundColor: isPositiveR ? 'var(--fp-accent)' : 'var(--fp-loss)' }}
          />
          <div className="flex items-center justify-between text-[11px] fp-muted">
            <span className="font-semibold">معاملات / مجموع R</span>
            <span
              style={{ backgroundColor: 'var(--fp-accent-soft)' }}
              className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
            >
              <BarChart3 className="w-3.5 h-3.5 fp-accent" />
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1.5">
            <span dir="ltr" className="fp-num text-[18px] font-extrabold fp-text">
              {kpis.totalTrades}
            </span>
            <span
              dir="ltr"
              className={`fp-badge fp-num font-extrabold ${
                isPositiveR ? 'fp-badge-profit' : 'fp-badge-loss'
              }`}
            >
              {kpis.totalNetR >= 0 ? '+' : ''}{kpis.totalNetR}R
            </span>
          </div>
          <div className="text-[10px] fp-soft mt-1">
            امید ریاضی: <span dir="ltr" className="fp-num fp-text-secondary font-semibold">{kpis.avgTradeR}R</span>
          </div>
        </div>

        {/* Hero 3: Final Balance */}
        <div className="fp-kpi-tile px-3.5 py-2.5 flex flex-col justify-between min-w-0">
          <div className="fp-kpi-tile-strip" style={{ backgroundColor: 'var(--fp-warn)' }} />
          <div className="flex items-center justify-between text-[11px] fp-muted">
            <span className="font-semibold">بالانس نهایی</span>
            <span
              style={{ backgroundColor: 'var(--fp-warn-soft)' }}
              className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
            >
              <Wallet className="w-3.5 h-3.5 fp-warn" />
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1.5">
            <span dir="ltr" className="fp-num text-[18px] font-extrabold fp-warn">
              {formatWholeDollar(kpis.finalBalance)}
            </span>
          </div>
          <div className="text-[10px] fp-soft mt-1">
            سقف: <span dir="ltr" className="fp-num fp-text-secondary font-semibold">{formatWholeDollar(kpis.peakBalance)}</span>
          </div>
        </div>

        {/* Hero 4: Max Drawdown */}
        <div className="fp-kpi-tile px-3.5 py-2.5 flex flex-col justify-between min-w-0">
          <div className="fp-kpi-tile-strip" style={{ backgroundColor: 'var(--fp-loss)' }} />
          <div className="flex items-center justify-between text-[11px] fp-muted">
            <span className="font-semibold">حداکثر افت (DD)</span>
            <span
              style={{ backgroundColor: 'var(--fp-loss-soft)' }}
              className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
            >
              <ShieldAlert className="w-3.5 h-3.5 fp-loss" />
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1.5">
            <span dir="ltr" className="fp-num text-[18px] font-extrabold fp-loss">
              {formatWholeDollar(kpis.maxDdMoney)}
            </span>
            <span dir="ltr" className="fp-num text-[10.5px] font-bold fp-muted">
              {kpis.maxDdPct}%
            </span>
          </div>
          <div className="text-[10px] fp-soft mt-1">
            شناور (Eq):{' '}
            <span dir="ltr" className="fp-num fp-text-secondary font-semibold">
              {formatWholeDollar(kpis.maxEquityDdMoney)} ({kpis.maxEquityDdPct}%)
            </span>
          </div>
        </div>

        {/* Hero 5: Profit Factor */}
        <div className="fp-kpi-tile px-3.5 py-2.5 flex flex-col justify-between min-w-0">
          <div className="fp-kpi-tile-strip" style={{ backgroundColor: 'var(--fp-primary)' }} />
          <div className="flex items-center justify-between text-[11px] fp-muted">
            <span className="font-semibold">پرافیت فاکتور</span>
            <span
              style={{ backgroundColor: 'var(--fp-primary-soft)' }}
              className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
            >
              <Scale className="w-3.5 h-3.5" style={{ color: 'var(--fp-primary)' }} />
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1.5">
            <span dir="ltr" className="fp-num text-[18px] font-extrabold fp-accent">
              {kpis.profitFactor}
            </span>
          </div>
          <div className="text-[10px] fp-soft mt-1">نسبت سود به ضرر</div>
        </div>

        {/* Hero 6: Win Rate */}
        <div className="fp-kpi-tile px-3.5 py-2.5 flex flex-col justify-between min-w-0">
          <div className="fp-kpi-tile-strip" style={{ backgroundColor: 'var(--fp-profit)' }} />
          <div className="flex items-center justify-between text-[11px] fp-muted">
            <span className="font-semibold">وین‌ریت</span>
            <span
              style={{ backgroundColor: 'var(--fp-profit-soft)' }}
              className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
            >
              <Target className="w-3.5 h-3.5 fp-profit" />
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 mt-1.5">
            <span dir="ltr" className="fp-num text-[18px] font-extrabold fp-profit">
              {kpis.winRate}%
            </span>
            <span dir="ltr" className="fp-num text-[10.5px] fp-muted font-semibold">
              {kpis.wins}W / {kpis.losses}L
            </span>
          </div>
          <div className="text-[10px] fp-soft mt-1 truncate">
            برد {kpis.wins} · باخت {kpis.losses} · سربه‌سر {kpis.breakevenTrades} · باز {kpis.openTrades}
          </div>
        </div>
      </div>

      {/* Tier 2: Balanced Compact Secondary Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
        <div className="fp-card px-3.5 py-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 fp-muted">
            <DollarSign className="w-3.5 h-3.5 fp-soft" />
            <span>بالانس شروع</span>
          </span>
          <span dir="ltr" className="fp-num font-bold fp-text">{formatWholeDollar(kpis.startingBalance)}</span>
        </div>

        <div className="fp-card px-3.5 py-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 fp-muted">
            <Activity className="w-3.5 h-3.5 fp-soft" />
            <span>امید ریاضی ترید</span>
          </span>
          <span dir="ltr" className="fp-num font-bold fp-violet">
            {formatWholeDollar(kpis.avgTradeMoney)} <span className="fp-muted">({kpis.avgTradeR}R)</span>
          </span>
        </div>

        <div className="fp-card px-3.5 py-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 fp-muted">
            <Layers className="w-3.5 h-3.5 fp-soft" />
            <span>باز همزمان (بیشینه/میانگین)</span>
          </span>
          <span dir="ltr" className="fp-num font-bold fp-cyan">
            {kpis.maxConcurrent} / {kpis.avgConcurrent}
          </span>
        </div>
      </div>
    </div>
  );
};
