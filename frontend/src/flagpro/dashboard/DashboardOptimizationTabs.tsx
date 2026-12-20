import React from 'react';
import { CheckCircle2, Clock, Layers, Swords } from 'lucide-react';
import { StopLossMode } from '../types';
import {
  EquityPoint,
  ExitStrategyModel,
  PeriodBreakdownRow,
  PortfolioKpis,
} from './analyticsEngine';
import { EquityCurveCanvas } from './EquityCurveCanvas';
import { formatWholeDollar } from './dashboardFormat';
import { DashboardThemeId, getDashboardTheme } from './dashboardThemes';
import { SL_BATTLE_COLORS } from './dashboardTypes';
import { sortByKey, TableSortState } from './tableSort';

export interface ScaleOutRow {
  model: ExitStrategyModel;
  title: string;
  shortDesc: string;
  infeasible?: boolean;
  kpis: PortfolioKpis;
}

export interface SlBattleRow {
  mode: StopLossMode;
  title: string;
  avgSlPips: number;
  kpis: PortfolioKpis;
  curve: EquityPoint[];
}

export interface DashboardOptimizationTabsProps {
  activeTab: 'scaleout' | 'sl_battle' | 'timeframes';
  lotSize: number;
  startingBalance: number;
  curve: EquityPoint[];
  exitModel: ExitStrategyModel;
  themeId?: DashboardThemeId;
  onSelectExitModel: (model: ExitStrategyModel) => void;
  scaleOutRows: ScaleOutRow[];
  slBattle: SlBattleRow[];
  onApplySlModeToChart: (mode: StopLossMode, title: string) => void;
  slSortState?: TableSortState;
  onToggleSlSort: (key: string) => void;
  slSortArrow: (key: string) => string;
  breakdowns: {
    byTimeframe: PeriodBreakdownRow[];
    bySession: PeriodBreakdownRow[];
    byWaitBucket: PeriodBreakdownRow[];
    byHour: PeriodBreakdownRow[];
  };
  basketSummaryInfo?: {
    ruleCount: number;
    overrideMode: 'per_rule' | 'global_override';
    onRestorePerRule: () => void;
  };
}

function resolveBattleModeColor(mode: StopLossMode, themeId?: DashboardThemeId): string {
  const palette = getDashboardTheme(themeId).canvas.seriesPalette;
  switch (mode) {
    case 'fixed_pips': return palette[0];
    case 'atr_buffer': return palette[1];
    case 'pure_atr': return palette[2];
    case 'box_percent': return palette[3];
    default: return SL_BATTLE_COLORS[mode];
  }
}

/**
 * Risk & Optimization tabs: Scale-Out Models, 4-SL Battle Lab, and Timeframe/Session Breakdowns.
 */
export const DashboardOptimizationTabs: React.FC<DashboardOptimizationTabsProps> = ({
  activeTab,
  lotSize,
  startingBalance,
  curve,
  exitModel,
  themeId,
  onSelectExitModel,
  scaleOutRows,
  slBattle,
  onApplySlModeToChart,
  slSortState,
  onToggleSlSort,
  slSortArrow,
  breakdowns,
  basketSummaryInfo,
}) => {
  const basketPill =
    basketSummaryInfo && basketSummaryInfo.ruleCount > 0 ? (
      <div
        style={{
          backgroundColor: 'var(--fp-violet-soft)',
          borderColor: 'var(--fp-violet-border)',
        }}
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg border text-[11px]"
      >
        <span className="fp-violet font-bold">
          سبد فعال: {basketSummaryInfo.ruleCount} قانون · حالت فعلی:{' '}
          {basketSummaryInfo.overrideMode === 'per_rule' ? 'مستقل هر ردیف' : 'سراسری'} (این جدول برای مقایسهٔ یک مدل سراسری روی معاملات سبد است)
        </span>
        {basketSummaryInfo.overrideMode === 'global_override' && (
          <button
            type="button"
            onClick={basketSummaryInfo.onRestorePerRule}
            className="fp-btn-secondary px-2 py-0.5 rounded fp-warn font-bold cursor-pointer"
          >
            بازگشت به مدل مستقل هر ردیف
          </button>
        )}
      </div>
    ) : null;

  if (activeTab === 'scaleout') {
    return (
      <div className="fp-card p-4 space-y-3">
        {basketPill}
        <div>
          <h2 className="text-[14.5px] font-bold fp-cyan flex items-center gap-2">
            <Layers className="w-4 h-4 shrink-0" />
            <span>مقایسه مدل‌های مدیریت خروج و سیو سود (<span dir="ltr" className="fp-num">{lotSize}</span> لات)</span>
          </h2>
          <p className="text-[11.5px] fp-muted mt-0.5">
            مقایسه مدل‌های خروج پلکانی ۶ پله مساوی (۱/۶ در هر پله TP1..TP6؛ استاندارد ۰٫۰۶ لات) و دوپله‌ای با ریسک‌فری روی TP1 و رانرهای TP2/TP3/TP5/TP6؛ با یک کلیک روی داشبورد و نمودار اکوئیتی فعال می‌شود.
          </p>
        </div>

        <div className="fp-table-wrap">
          <table className="fp-table">
            <thead>
              <tr>
                <th className="text-right">استراتژی مدیریت خروج</th>
                <th className="text-center">تعداد ترید</th>
                <th className="text-center">وین‌ریت</th>
                <th className="text-center">پرافیت فاکتور</th>
                <th className="text-center">حداکثر افت (DD)</th>
                <th className="text-center">مجموع R</th>
                <th className="text-center">سود خالص ($)</th>
                <th className="text-center">انتخاب</th>
              </tr>
            </thead>
            <tbody>
              {scaleOutRows.map((row) => {
                const isActive = exitModel === row.model;
                return (
                  <tr
                    key={row.model}
                    style={isActive ? { backgroundColor: 'var(--fp-table-selected)' } : undefined}
                  >
                    <td>
                      <div className="font-bold fp-text">{row.title}</div>
                      {row.infeasible && (
                        <div className="text-[11px] fp-loss font-bold mt-0.5">
                          {row.model === 'scale_out_be'
                            ? <>⚠ با <span dir="ltr" className="fp-num">{lotSize}</span> لات همهٔ ۶ پله تقسیم‌پذیر نیستند (حداقل حجم استاندارد ۰٫۰۶ لات با گام ۰٫۰۱)</>
                            : <>⚠ با <span dir="ltr" className="fp-num">{lotSize}</span> لات، پلهٔ حجم بسته‌شدنی نیست — گردشدن به پلهٔ ۰٫۰۱ لات</>}
                        </div>
                      )}
                      <div className="text-[11px] fp-muted mt-0.5">{row.shortDesc}</div>
                    </td>
                    <td dir="ltr" className="text-center fp-num fp-text">
                      {row.kpis.totalTrades}
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold fp-profit">
                      {row.kpis.winRate}%
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold fp-accent">
                      {row.kpis.profitFactor}
                    </td>
                    <td dir="ltr" className="text-center fp-num fp-loss">
                      <div className="font-bold">{formatWholeDollar(row.kpis.maxEquityDdMoney)} ({row.kpis.maxEquityDdPct}%)</div>
                      <div className="text-[10px] fp-muted">Bal: {formatWholeDollar(row.kpis.maxDdMoney)} ({row.kpis.maxDdPct}%)</div>
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold fp-warn">
                      {row.kpis.totalNetR}R
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-extrabold ${
                        row.kpis.netProfit >= 0 ? 'fp-profit' : 'fp-loss'
                      }`}
                    >
                      {formatWholeDollar(row.kpis.netProfit, { signed: true })}
                    </td>
                    <td className="text-center">
                      <button
                        type="button"
                        onClick={() => onSelectExitModel(row.model)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                          isActive ? 'fp-btn-profit' : 'fp-btn-secondary'
                        }`}
                      >
                        {isActive && <CheckCircle2 className="w-3 h-3" />}
                        <span>{isActive ? 'فعال' : 'فعال‌سازی'}</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (activeTab === 'sl_battle') {
    return (
      <div className="fp-card p-4 space-y-3">
        {basketPill}
        <h2 className="text-[14.5px] font-bold fp-violet flex items-center gap-2">
          <Swords className="w-4 h-4 shrink-0" />
          <span>نبرد هم‌زمان ۴ مدل استاپ‌لاس روی معاملات یکسان</span>
        </h2>

        <EquityCurveCanvas
          curve={curve}
          startingBalance={startingBalance}
          height={320}
          themeId={themeId}
          comparisonSeries={slBattle.map((b) => ({
            label: b.title,
            color: resolveBattleModeColor(b.mode, themeId),
            points: b.curve,
          }))}
        />

        <div className="fp-table-wrap pt-1">
          <table className="fp-table">
            <thead>
              <tr>
                <th onClick={() => onToggleSlSort('title')} className="text-right cursor-pointer hover:text-[var(--fp-text)]">
                  مدل محاسبه حد ضرر{slSortArrow('title')}
                </th>
                <th onClick={() => onToggleSlSort('avgSlPips')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  متوسط فاصله SL{slSortArrow('avgSlPips')}
                </th>
                <th onClick={() => onToggleSlSort('winRate')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  وین‌ریت{slSortArrow('winRate')}
                </th>
                <th onClick={() => onToggleSlSort('profitFactor')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  پرافیت فاکتور{slSortArrow('profitFactor')}
                </th>
                <th onClick={() => onToggleSlSort('maxDdPct')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  حداکثر افت (DD){slSortArrow('maxDdPct')}
                </th>
                <th onClick={() => onToggleSlSort('netProfit')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  سود خالص ($){slSortArrow('netProfit')}
                </th>
                <th className="text-center">ارسال به چارت</th>
              </tr>
            </thead>
            <tbody>
              {sortByKey(slBattle, slSortState, (b, k) =>
                k === 'title' ? b.title : k === 'avgSlPips' ? b.avgSlPips : (b.kpis as unknown as Record<string, number>)[k]
              ).map((b) => (
                <tr key={b.mode}>
                  <td className="font-bold flex items-center gap-2 fp-text">
                    <span
                      className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                      style={{ backgroundColor: resolveBattleModeColor(b.mode, themeId) }}
                    />
                    <span>{b.title}</span>
                  </td>
                  <td dir="ltr" className="text-center fp-num fp-text-secondary">
                    {b.avgSlPips} pips
                  </td>
                  <td dir="ltr" className="text-center fp-num font-bold fp-profit">
                    {b.kpis.winRate}%
                  </td>
                  <td dir="ltr" className="text-center fp-num font-bold fp-accent">
                    {b.kpis.profitFactor}
                  </td>
                  <td dir="ltr" className="text-center fp-num fp-loss">
                    {formatWholeDollar(b.kpis.maxDdMoney)} ({b.kpis.maxDdPct}%)
                  </td>
                  <td
                    dir="ltr"
                    className={`text-center fp-num font-extrabold ${
                      b.kpis.netProfit >= 0 ? 'fp-profit' : 'fp-loss'
                    }`}
                  >
                    {formatWholeDollar(b.kpis.netProfit, { signed: true })}
                  </td>
                  <td className="text-center">
                    <button
                      type="button"
                      onClick={() => onApplySlModeToChart(b.mode, b.title)}
                      className="fp-btn-primary px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer"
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
    );
  }

  const tfCards = [
    { title: 'عملکرد به تفکیک تایم‌فریم', rows: breakdowns.byTimeframe },
    { title: 'عملکرد به تفکیک سشن معاملاتی', rows: breakdowns.bySession },
    { title: 'تحلیل زمان انتظار پولبک تا ورود', rows: breakdowns.byWaitBucket },
    { title: 'تفکیک ساعت‌به‌ساعت (UTC)', rows: breakdowns.byHour },
  ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {tfCards.map((card) => (
        <div key={card.title} className="fp-card p-4 space-y-2.5">
          <h3 className="text-[13.5px] font-bold fp-accent flex items-center gap-2">
            <Clock className="w-4 h-4 shrink-0" />
            <span>{card.title}</span>
          </h3>
          <div className="fp-table-wrap max-h-[280px] overflow-y-auto">
            <table className="fp-table">
              <thead>
                <tr>
                  <th className="text-right">بخش</th>
                  <th className="text-center">تعداد</th>
                  <th className="text-center">وین‌ریت</th>
                  <th className="text-center">PF</th>
                  <th className="text-center">سود خالص</th>
                </tr>
              </thead>
              <tbody>
                {card.rows.map((r) => (
                  <tr key={r.periodKey}>
                    <td className="font-semibold fp-text">{r.label}</td>
                    <td dir="ltr" className="text-center fp-num fp-text">
                      {r.trades}
                      {r.openTrades > 0 && (
                        <span className="fp-warn text-[10px] font-normal" title="معاملات باز؛ در تعداد و نسبت‌ها شمرده نمی‌شوند">
                          {' '}+{r.openTrades} باز
                        </span>
                      )}
                    </td>
                    <td dir="ltr" className="text-center fp-num fp-profit font-bold">
                      {r.winRate}%
                    </td>
                    <td dir="ltr" className="text-center fp-num fp-accent">
                      {r.profitFactor}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-bold ${
                        r.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                      }`}
                    >
                      {formatWholeDollar(r.netMoney, { signed: true })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
};
