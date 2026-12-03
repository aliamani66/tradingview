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
import { SL_BATTLE_COLORS } from './dashboardTypes';
import { sortByKey, TableSortState } from './tableSort';

export interface ScaleOutRow {
  model: ExitStrategyModel;
  title: string;
  shortDesc: string;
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

/**
 * Risk & Optimization tabs: Scale-Out Models, 4-SL Battle Lab, and Timeframe/Session Breakdowns.
 */
export const DashboardOptimizationTabs: React.FC<DashboardOptimizationTabsProps> = ({
  activeTab,
  lotSize,
  startingBalance,
  curve,
  exitModel,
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
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-violet-950/35 border border-violet-500/40 text-[11px]">
        <span className="text-violet-200 font-bold">
          سبد فعال: {basketSummaryInfo.ruleCount} قانون · حالت فعلی:{' '}
          {basketSummaryInfo.overrideMode === 'per_rule' ? 'مستقل هر ردیف' : 'سراسری'} (این جدول برای مقایسهٔ یک مدل سراسری روی معاملات سبد است)
        </span>
        {basketSummaryInfo.overrideMode === 'global_override' && (
          <button
            type="button"
            onClick={basketSummaryInfo.onRestorePerRule}
            className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-bold cursor-pointer"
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
          <h2 className="text-[14.5px] font-bold text-cyan-300 flex items-center gap-2">
            <Layers className="w-4 h-4 shrink-0" />
            <span>مقایسه مدل‌های مدیریت خروج و سیو سود (<span dir="ltr" className="fp-num">{lotSize}</span> لات)</span>
          </h2>
          <p className="text-[11.5px] text-slate-400 mt-0.5">
            مقایسه خروج پلکانی ۶ پله (۲۵/۲۵/۱۵/۱۵/۱۰/۱۰ تا TP6)، رانرهای TP3/TP5/TP6 با ریسک‌فری و خروج یکجا روی TP1..TP6؛ با یک کلیک روی داشبورد و نمودار اکوئیتی فعال می‌شود.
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
                  <tr key={row.model} className={isActive ? 'bg-sky-900/20' : ''}>
                    <td>
                      <div className="font-bold text-white">{row.title}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{row.shortDesc}</div>
                    </td>
                    <td dir="ltr" className="text-center fp-num">
                      {row.kpis.totalTrades}
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold text-emerald-400">
                      {row.kpis.winRate}%
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold text-sky-400">
                      {row.kpis.profitFactor}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-rose-400">
                      <div className="font-bold">${row.kpis.maxEquityDdMoney} ({row.kpis.maxEquityDdPct}%)</div>
                      <div className="text-[10px] text-slate-400">Bal: ${row.kpis.maxDdMoney} ({row.kpis.maxDdPct}%)</div>
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold text-amber-300">
                      {row.kpis.totalNetR}R
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-extrabold ${
                        row.kpis.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {row.kpis.netProfit >= 0 ? '+' : ''}${row.kpis.netProfit}
                    </td>
                    <td className="text-center">
                      <button
                        type="button"
                        onClick={() => onSelectExitModel(row.model)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                          isActive
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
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
        <h2 className="text-[14.5px] font-bold text-purple-300 flex items-center gap-2">
          <Swords className="w-4 h-4 shrink-0" />
          <span>نبرد هم‌زمان ۴ مدل استاپ‌لاس روی معاملات یکسان</span>
        </h2>

        <EquityCurveCanvas
          curve={curve}
          startingBalance={startingBalance}
          height={320}
          comparisonSeries={slBattle.map((b) => ({
            label: b.title,
            color: SL_BATTLE_COLORS[b.mode],
            points: b.curve,
          }))}
        />

        <div className="fp-table-wrap pt-1">
          <table className="fp-table">
            <thead>
              <tr>
                <th onClick={() => onToggleSlSort('title')} className="text-right cursor-pointer hover:text-white">
                  مدل محاسبه حد ضرر{slSortArrow('title')}
                </th>
                <th onClick={() => onToggleSlSort('avgSlPips')} className="text-center cursor-pointer hover:text-white">
                  متوسط فاصله SL{slSortArrow('avgSlPips')}
                </th>
                <th onClick={() => onToggleSlSort('winRate')} className="text-center cursor-pointer hover:text-white">
                  وین‌ریت{slSortArrow('winRate')}
                </th>
                <th onClick={() => onToggleSlSort('profitFactor')} className="text-center cursor-pointer hover:text-white">
                  پرافیت فاکتور{slSortArrow('profitFactor')}
                </th>
                <th onClick={() => onToggleSlSort('maxDdPct')} className="text-center cursor-pointer hover:text-white">
                  حداکثر افت (DD){slSortArrow('maxDdPct')}
                </th>
                <th onClick={() => onToggleSlSort('netProfit')} className="text-center cursor-pointer hover:text-white">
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
                  <td className="font-bold flex items-center gap-2 text-white">
                    <span
                      className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                      style={{ backgroundColor: SL_BATTLE_COLORS[b.mode] }}
                    />
                    <span>{b.title}</span>
                  </td>
                  <td dir="ltr" className="text-center fp-num text-slate-300">
                    {b.avgSlPips} pips
                  </td>
                  <td dir="ltr" className="text-center fp-num font-bold text-emerald-400">
                    {b.kpis.winRate}%
                  </td>
                  <td dir="ltr" className="text-center fp-num font-bold text-sky-400">
                    {b.kpis.profitFactor}
                  </td>
                  <td dir="ltr" className="text-center fp-num text-rose-400">
                    ${b.kpis.maxDdMoney} ({b.kpis.maxDdPct}%)
                  </td>
                  <td
                    dir="ltr"
                    className={`text-center fp-num font-extrabold ${
                      b.kpis.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {b.kpis.netProfit >= 0 ? '+' : ''}${b.kpis.netProfit}
                  </td>
                  <td className="text-center">
                    <button
                      type="button"
                      onClick={() => onApplySlModeToChart(b.mode, b.title)}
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
          <h3 className="text-[13.5px] font-bold text-[#38bdf8] flex items-center gap-2">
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
                    <td className="font-semibold text-white">{r.label}</td>
                    <td dir="ltr" className="text-center fp-num">
                      {r.trades}
                      {r.openTrades > 0 && (
                        <span className="text-amber-300 text-[10px] font-normal" title="معاملات باز؛ در تعداد و نسبت‌ها شمرده نمی‌شوند">
                          {' '}+{r.openTrades} باز
                        </span>
                      )}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-emerald-400 font-bold">
                      {r.winRate}%
                    </td>
                    <td dir="ltr" className="text-center fp-num text-sky-400">
                      {r.profitFactor}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-bold ${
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
  );
};
