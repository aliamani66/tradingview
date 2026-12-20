import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  Globe,
  History,
  Palette,
  Pause,
  RefreshCw,
  Scale,
  ShieldAlert,
  SlidersHorizontal,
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
  DEFAULT_LOT_SIZE,
  DEFAULT_RISK_PER_TRADE_USD,
  DEFAULT_STARTING_BALANCE,
  EXIT_STRATEGY_MODELS,
  ExitStrategyModel,
  PortfolioKpis,
  PositionSizingMode,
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
  // Simulation controls
  startingBalance: number;
  onChangeStartingBalance: (v: number) => void;
  lotSize: number;
  onChangeLotSize: (v: number) => void;
  sizingMode?: PositionSizingMode;
  onChangeSizingMode?: (next: PositionSizingMode) => void;
  riskPerTradeUsd?: number;
  onChangeRiskPerTradeUsd?: (v: number) => void;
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

export const LS_CAPITAL_DRAWER_OPEN_KEY = 'flagpro_dash_capital_open_v1';
export const LS_KPI_STRIP_OPEN_KEY = 'flagpro_dash_kpi_open_v1';

const SL_SHORT_TOOLBAR_LABELS: Record<StopLossMode, string> = {
  atr_buffer: 'ATR + بافر',
  fixed_pips: 'پیپ ثابت',
  pure_atr: 'ATR خالص',
  box_percent: 'درصدی باکس',
};

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {}
  return fallback;
}

function writeBoolPref(key: string, val: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, val ? 'true' : 'false');
    }
  } catch {}
}

/**
 * Multi-theme dashboard compact top bar, collapsible capital drawer, and slim Hero KPI strip.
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
  startingBalance,
  onChangeStartingBalance,
  lotSize,
  onChangeLotSize,
  sizingMode = 'fixed_lot',
  onChangeSizingMode,
  riskPerTradeUsd = DEFAULT_RISK_PER_TRADE_USD,
  onChangeRiskPerTradeUsd,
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
  const [capitalOpen, setCapitalOpen] = useState<boolean>(() =>
    readBoolPref(LS_CAPITAL_DRAWER_OPEN_KEY, false),
  );
  const [kpiOpen, setKpiOpen] = useState<boolean>(() =>
    readBoolPref(LS_KPI_STRIP_OPEN_KEY, true),
  );

  const toggleCapitalDrawer = () => {
    setCapitalOpen((prev) => {
      const next = !prev;
      writeBoolPref(LS_CAPITAL_DRAWER_OPEN_KEY, next);
      return next;
    });
  };

  const toggleKpiStrip = () => {
    setKpiOpen((prev) => {
      const next = !prev;
      writeBoolPref(LS_KPI_STRIP_OPEN_KEY, next);
      return next;
    });
  };

  const isProfitable = kpis.netProfit >= 0;
  const isPositiveR = kpis.totalNetR >= 0;

  return (
    <div className="fp-top-deck p-2 space-y-1.5">
      {/* Compact Single-Row Top Utility Bar */}
      <header className="fp-card-elevated px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <h1 className="text-[13px] font-extrabold fp-text tracking-tight">
            FlagPro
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
              <span>زنده (Look-Ahead)</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Compact Theme Swatch Switcher */}
          <div
            title="انتخاب تم رنگی داشبورد"
            className="fp-pill-group px-1 py-0.5 text-[10px]"
          >
            <span className="px-1 fp-muted flex items-center" aria-hidden="true">
              <Palette className="w-3 h-3" />
            </span>
            {DASHBOARD_THEMES.map((t) => {
              const active = themeId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onChangeTheme(t.id)}
                  data-active={active}
                  title={`تم ${t.shortFa}`}
                  aria-label={`تم ${t.shortFa}`}
                  className="fp-pill-btn !px-1.5 !py-1 flex items-center gap-0.5"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full border"
                    style={{ backgroundColor: t.swatches[0], borderColor: 'var(--fp-border-strong)' }}
                  />
                  <span
                    className="w-2.5 h-2.5 rounded-full border"
                    style={{ backgroundColor: t.swatches[1], borderColor: 'var(--fp-border-strong)' }}
                  />
                </button>
              );
            })}
          </div>

          {/* Source Selector */}
          <div className="fp-well flex items-center gap-1 px-2 py-0.5 rounded-lg">
            <History className="w-3 h-3 fp-accent shrink-0" />
            <span className="text-[10px] fp-muted">منبع:</span>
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
              className="bg-transparent text-[11px] font-bold fp-warn outline-none cursor-pointer max-w-[230px]"
            >
              <option value="live">چارت زنده</option>
              {storedRuns.map((r) => (
                <option key={r.id} value={`run:${r.id}`}>
                  {describeRun(r)}
                  {r.stepSec === 300 ? ' — ۵m به بالا (بدون ۱m)' : ''}
                </option>
              ))}
            </select>
          </div>

          {/* DB Symbol Switcher (Live Only) */}
          {dataSource.kind === 'live' && (
            <div className="fp-well flex items-center gap-1 px-1.5 py-0.5 rounded-lg">
              <Database className="w-3 h-3 fp-accent shrink-0" />
              <select
                value={selectedSymbol}
                onChange={(e) => onSelectSymbol(e.target.value)}
                dir="ltr"
                className="bg-transparent text-[11px] font-bold fp-accent fp-num outline-none cursor-pointer"
              >
                {selectedSymbol &&
                  !storedSymbols.some((s) => s.symbol.toUpperCase() === selectedSymbol.toUpperCase()) && (
                    <option value={selectedSymbol}>{selectedSymbol}</option>
                  )}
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
            <div className="fp-pill-group text-[10px]">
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
                className={`fp-pill-btn !py-0.5 !px-1.5 flex items-center gap-1 ${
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
                className="fp-pill-btn !py-0.5 !px-1.5 flex items-center gap-1"
              >
                <Globe className="w-3 h-3" />
                <span>خام (<span className="fp-num">{rawPoolCount}</span>)</span>
              </button>
            </div>
          )}

          {backtestLiveStatus?.running && (
            <div className="fp-callout-profit flex items-center gap-1.5 px-2 py-0.5 rounded-lg text-[10.5px]">
              <button
                type="button"
                onClick={onJumpToBacktest}
                title={backtestLiveStatus.stageText}
                className="flex items-center gap-1 font-bold fp-profit cursor-pointer"
              >
                <span
                  className="w-2 h-2 rounded-full animate-pulse"
                  style={{ backgroundColor: 'var(--fp-profit)' }}
                />
                <span dir="ltr" className="fp-num">
                  بک‌تست {backtestLiveStatus.external ? 'پس‌زمینه ' : ''}{backtestLiveStatus.symbol} · {backtestLiveStatus.chunkText ? `${backtestLiveStatus.chunkText} · ` : ''}{backtestLiveStatus.pct.toFixed(0)}%
                </span>
              </button>
              {!backtestLiveStatus.external && (
                <>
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
                </>
              )}
            </div>
          )}

          {/* Collapsible Capital & Model Summary Button */}
          <button
            type="button"
            onClick={toggleCapitalDrawer}
            aria-expanded={capitalOpen}
            title="باز/بسته‌کردن تنظیمات حساب، لات، کمیسیون، سواپ، استاپ و خروج"
            className={`${capitalOpen ? 'fp-btn-primary' : 'fp-btn-secondary'} flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-bold cursor-pointer`}
          >
            <SlidersHorizontal className="w-3 h-3 shrink-0" />
            <span className="truncate max-w-[260px]">
              سرمایه و مدل:{' '}
              <bdi dir="ltr" className="fp-num">
                {`${formatWholeDollar(startingBalance)} · ${
                  sizingMode === 'fixed_risk_usd'
                    ? `ریسک ${formatWholeDollar(riskPerTradeUsd)}`
                    : `${lotSize}L`
                }`}
              </bdi>{' '}
              · {SL_SHORT_TOOLBAR_LABELS[slModeOverride]}
            </span>
            {capitalOpen ? <ChevronUp className="w-3 h-3 shrink-0" /> : <ChevronDown className="w-3 h-3 shrink-0" />}
          </button>

          <button
            type="button"
            data-testid="toggle-kpi-strip-btn"
            onClick={toggleKpiStrip}
            aria-expanded={kpiOpen}
            title="نمایش یا جمع‌کردن کارت‌های KPI"
            className="fp-btn-secondary flex items-center gap-0.5 px-1.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer"
          >
            {kpiOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            <span>KPI</span>
          </button>

          <button
            type="button"
            onClick={onExportCsv}
            title="خروجی CSV"
            className="fp-btn-secondary flex items-center gap-1 px-2 py-1 rounded-lg font-bold text-[10.5px] cursor-pointer shrink-0"
          >
            <Download className="w-3 h-3 fp-profit" />
            <span>خروجی CSV</span>
          </button>

          <button
            type="button"
            onClick={onReloadFromDb}
            title="بارگذاری مجدد از دیتابیس SQLite"
            className="fp-btn-secondary p-1 rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Slim Active Filter Chips Bar */}
      {analyzerFilter && (
        <div className="fp-callout-accent rounded-lg px-2.5 py-1 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="fp-text-secondary font-semibold flex items-center gap-1">
              <Sparkles className="w-3 h-3 fp-warn" />
              دیتای فعال: <strong className="fp-text fp-num">{activeSetupsCount}</strong> از{' '}
              <span className="fp-num">{rawPoolCount}</span>
            </span>
            <span className="fp-badge fp-badge-accent">
              فیلتر تحلیلگر: {analyzerFilter.allowedTfs.length} TF
              {analyzerFilter.selectedZoneKeys.length > 0 ? ` · ${analyzerFilter.selectedZoneKeys.length} ناحیه` : ''}
              {analyzerFilter.side !== 'ALL' ? ` · ${analyzerFilter.side}` : ''}
            </span>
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
          </div>
          <div className="flex items-center gap-1.5">
            {basketOverrideNotice &&
              basketOverrideNotice.ruleCount > 0 &&
              basketOverrideNotice.overrideMode === 'global_override' && (
                <button
                  type="button"
                  onClick={basketOverrideNotice.onRestorePerRule}
                  className="fp-btn-secondary px-2 py-0.5 rounded text-[10px] font-bold fp-warn cursor-pointer"
                >
                  بازگشت به مدل مستقل هر ردیف
                </button>
              )}
            <button
              type="button"
              onClick={onClearAnalyzerFilter}
              className="fp-btn-danger flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>پاک‌کردن فیلتر تحلیلگر</span>
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Capital & Simulation Drawer (Collapsed by default) */}
      {capitalOpen && (
        <div className="fp-card px-2.5 py-1.5 flex flex-wrap items-center gap-2 text-[10.5px]">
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
          <div className="flex items-center gap-0.5 rounded-lg p-0.5 fp-surface border border-[var(--fp-border)]">
            <button
              type="button"
              onClick={() => onChangeSizingMode?.('fixed_lot')}
              className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                sizingMode === 'fixed_lot' ? 'fp-btn-primary' : 'fp-muted'
              }`}
            >
              حجم لات ثابت
            </button>
            <button
              type="button"
              onClick={() => onChangeSizingMode?.('fixed_risk_usd')}
              className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                sizingMode === 'fixed_risk_usd' ? 'fp-btn-primary' : 'fp-muted'
              }`}
            >
              ریسک ثابت هر معامله ($)
            </button>
          </div>
          {sizingMode === 'fixed_risk_usd' ? (
            <label className="flex items-center gap-1">
              <span className="fp-muted font-medium">ریسک هر معامله ($):</span>
              <FpNumberField
                min={1}
                step={1}
                value={riskPerTradeUsd}
                onChange={(raw) =>
                  onChangeRiskPerTradeUsd?.(Math.max(1, Number(raw) || DEFAULT_RISK_PER_TRADE_USD))
                }
                widthClass="w-[68px]"
                inputClassName="fp-accent"
                ariaLabel="ریسک هر معامله"
              />
            </label>
          ) : (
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
          )}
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
      )}

      {/* Oversized fixed-risk stop warning when >=0.01 min lot exceeded target USD risk */}
      {sizingMode === 'fixed_risk_usd' && (kpis.oversizedTradesCount ?? 0) > 0 && (
        <div
          data-testid="oversized-risk-notice"
          className="fp-card px-2.5 py-1 flex flex-wrap items-center justify-between gap-2 text-[10.5px] fp-warn border border-amber-500/30 bg-amber-500/10"
        >
          <span>
            {`⚠️ ${kpis.oversizedTradesCount} معامله استاپی بزرگ‌تر از $${Math.round(riskPerTradeUsd)} داشتند (حداقل ۰.۰۱ لات؛ سهم از سود خالص: ${formatWholeDollar(kpis.oversizedTradesNetMoney ?? 0, { signed: true })}${
              (kpis.oversizedMaxRiskMoney ?? 0) > 0
                ? ` · بیشترین ریسک تک‌معامله: ${formatWholeDollar(kpis.oversizedMaxRiskMoney ?? 0)}`
                : ''
            })`}
          </span>
        </div>
      )}

      {/* Slim Single-Row KPI Strip (6 Compact Tiles — secondary metrics integrated into sub-lines) */}
      {kpiOpen && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
          {/* Tile 1: Net Profit */}
          <div className="fp-kpi-tile px-2.5 py-1 flex flex-col justify-between min-w-0">
            <div
              className="fp-kpi-tile-strip"
              style={{ backgroundColor: isProfitable ? 'var(--fp-profit)' : 'var(--fp-loss)' }}
            />
            <div className="flex items-center justify-between text-[10px] fp-muted gap-1">
              <span className="font-semibold flex items-center gap-1 truncate">
                <TrendingUp className={`w-3 h-3 shrink-0 ${isProfitable ? 'fp-profit' : 'fp-loss'}`} />
                <span>سود خالص</span>
              </span>
              <span
                dir="ltr"
                className={`inline-flex items-center gap-0.5 fp-num text-[10px] font-bold shrink-0 ${
                  isProfitable ? 'fp-profit' : 'fp-loss'
                }`}
              >
                {isProfitable ? <ArrowUpRight className="w-2.5 h-2.5" /> : <ArrowDownRight className="w-2.5 h-2.5" />}
                {kpis.netProfitPct >= 0 ? '+' : ''}{kpis.netProfitPct}%
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-1 mt-0.5">
              <span
                dir="ltr"
                className={`fp-num text-[14px] font-extrabold ${
                  isProfitable ? 'fp-profit' : 'fp-loss'
                }`}
              >
                {formatWholeDollar(kpis.netProfit, { signed: true })}
              </span>
              <span className="text-[9.5px] fp-soft truncate">بازده خالص</span>
            </div>
          </div>

          {/* Tile 2: Trades, Total R, Expectancy & Concurrent */}
          <div className="fp-kpi-tile px-2.5 py-1 flex flex-col justify-between min-w-0">
            <div
              className="fp-kpi-tile-strip"
              style={{ backgroundColor: isPositiveR ? 'var(--fp-accent)' : 'var(--fp-loss)' }}
            />
            <div className="flex items-center justify-between text-[10px] fp-muted gap-1">
              <span className="font-semibold flex items-center gap-1 truncate">
                <BarChart3 className="w-3 h-3 fp-accent shrink-0" />
                <span>معاملات / R</span>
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
            <div className="flex items-baseline justify-between gap-1 mt-0.5">
              <span dir="ltr" className="fp-num text-[14px] font-extrabold fp-text">
                {kpis.totalTrades}
              </span>
              <span
                className="text-[9.5px] fp-soft truncate"
                title={`امید ریاضی: ${formatWholeDollar(kpis.avgTradeMoney)} (${kpis.avgTradeR}R) · باز همزمان: ${kpis.maxConcurrent} / ${kpis.avgConcurrent}`}
              >
                امید <bdi dir="ltr" className="fp-num fp-text-secondary">{kpis.avgTradeR}R</bdi> · همزمان{' '}
                <bdi dir="ltr" className="fp-num fp-text-secondary">{kpis.maxConcurrent} / {kpis.avgConcurrent}</bdi>
              </span>
            </div>
          </div>

          {/* Tile 3: Final Balance (+ Start & Peak) */}
          <div className="fp-kpi-tile px-2.5 py-1 flex flex-col justify-between min-w-0">
            <div className="fp-kpi-tile-strip" style={{ backgroundColor: 'var(--fp-warn)' }} />
            <div className="flex items-center justify-between text-[10px] fp-muted gap-1">
              <span className="font-semibold flex items-center gap-1 truncate">
                <Wallet className="w-3 h-3 fp-warn shrink-0" />
                <span>بالانس نهایی</span>
              </span>
              <span dir="ltr" className="fp-num text-[9.5px] fp-soft truncate">
                شروع {formatWholeDollar(kpis.startingBalance)}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-1 mt-0.5">
              <span dir="ltr" className="fp-num text-[14px] font-extrabold fp-warn">
                {formatWholeDollar(kpis.finalBalance)}
              </span>
              <span className="text-[9.5px] fp-soft truncate">
                سقف <bdi dir="ltr" className="fp-num fp-text-secondary">{formatWholeDollar(kpis.peakBalance)}</bdi>
              </span>
            </div>
          </div>

          {/* Tile 4: Max Drawdown (+ Equity DD) */}
          <div className="fp-kpi-tile px-2.5 py-1 flex flex-col justify-between min-w-0">
            <div className="fp-kpi-tile-strip" style={{ backgroundColor: 'var(--fp-loss)' }} />
            <div className="flex items-center justify-between text-[10px] fp-muted gap-1">
              <span className="font-semibold flex items-center gap-1 truncate">
                <ShieldAlert className="w-3 h-3 fp-loss shrink-0" />
                <span>حداکثر افت (DD)</span>
              </span>
              <span dir="ltr" className="fp-num text-[10px] font-bold fp-muted shrink-0">
                {kpis.maxDdPct}%
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-1 mt-0.5">
              <span dir="ltr" className="fp-num text-[14px] font-extrabold fp-loss">
                {formatWholeDollar(kpis.maxDdMoney)}
              </span>
              <span className="text-[9.5px] fp-soft truncate">
                شناور (Eq):{' '}
                <span dir="ltr" className="fp-num fp-text-secondary font-semibold">
                  {formatWholeDollar(kpis.maxEquityDdMoney)} ({kpis.maxEquityDdPct}%)
                </span>
              </span>
            </div>
          </div>

          {/* Tile 5: Profit Factor */}
          <div className="fp-kpi-tile px-2.5 py-1 flex flex-col justify-between min-w-0">
            <div className="fp-kpi-tile-strip" style={{ backgroundColor: 'var(--fp-primary)' }} />
            <div className="flex items-center justify-between text-[10px] fp-muted gap-1">
              <span className="font-semibold flex items-center gap-1 truncate">
                <Scale className="w-3 h-3 shrink-0" style={{ color: 'var(--fp-primary)' }} />
                <span>پرافیت فاکتور</span>
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-1 mt-0.5">
              <span dir="ltr" className="fp-num text-[14px] font-extrabold fp-accent">
                {kpis.profitFactor}
              </span>
              <span className="text-[9.5px] fp-soft truncate">نسبت سود/ضرر</span>
            </div>
          </div>

          {/* Tile 6: Win Rate */}
          <div className="fp-kpi-tile px-2.5 py-1 flex flex-col justify-between min-w-0">
            <div className="fp-kpi-tile-strip" style={{ backgroundColor: 'var(--fp-profit)' }} />
            <div className="flex items-center justify-between text-[10px] fp-muted gap-1">
              <span className="font-semibold flex items-center gap-1 truncate">
                <Target className="w-3 h-3 fp-profit shrink-0" />
                <span>وین‌ریت</span>
              </span>
              <span dir="ltr" className="fp-num text-[10px] fp-muted font-semibold shrink-0">
                {kpis.wins}W / {kpis.losses}L
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-1 mt-0.5">
              <span dir="ltr" className="fp-num text-[14px] font-extrabold fp-profit">
                {kpis.winRate}%
              </span>
              <span className="text-[9.5px] fp-soft truncate">
                ب:{kpis.wins} ض:{kpis.losses} س:{kpis.breakevenTrades} باز:{kpis.openTrades}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
