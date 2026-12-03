import React from 'react';
import { Save, Send, Trash2, TrendingUp } from 'lucide-react';
import { SavedDashboardScenario } from '../types';
import { EquityPoint } from './analyticsEngine';
import { EquityCurveCanvas } from './EquityCurveCanvas';

export interface DashboardEquityTabProps {
  curve: EquityPoint[];
  startingBalance: number;
  showDrawdown: boolean;
  onToggleShowDrawdown: (v: boolean) => void;
  equityDateSpan: { start: string; end: string };
  savedScenarios: SavedDashboardScenario[];
  newScenarioName: string;
  onChangeNewScenarioName: (v: string) => void;
  onSaveScenario: () => void;
  onApplyScenario: (sc: SavedDashboardScenario) => void;
  onDeleteScenario: (id: string) => void;
  basketSummaryInfo?: {
    ruleCount: number;
    overrideMode: 'per_rule' | 'global_override';
    onRestorePerRule: () => void;
    onApplyBasketToChart?: () => void;
  };
}

/**
 * Interactive Equity Curve & Saved Scenarios (SQLite) tab.
 */
export const DashboardEquityTab: React.FC<DashboardEquityTabProps> = ({
  curve,
  startingBalance,
  showDrawdown,
  onToggleShowDrawdown,
  equityDateSpan,
  savedScenarios,
  newScenarioName,
  onChangeNewScenarioName,
  onSaveScenario,
  onApplyScenario,
  onDeleteScenario,
  basketSummaryInfo,
}) => {
  return (
    <div className="space-y-4">
      <div className="fp-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-bold text-[#38bdf8] flex items-center gap-2">
              <TrendingUp className="w-4 h-4 shrink-0" />
              <span>منحنی تعاملی رشد سرمایه و افت حساب (Drawdown)</span>
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              موس را روی نقاط نمودار ببرید تا تاریخ، ساعت و جزئیات معامله به معامله نمایش داده شود.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {basketSummaryInfo && basketSummaryInfo.ruleCount > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="px-2 py-0.5 rounded bg-violet-500/20 border border-violet-400/40 text-violet-200 font-bold">
                  سبد فعال: {basketSummaryInfo.ruleCount} قانون ·{' '}
                  {basketSummaryInfo.overrideMode === 'per_rule' ? 'مستقل هر ردیف' : 'حالت سراسری'}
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
                {basketSummaryInfo.onApplyBasketToChart && (
                  <button
                    type="button"
                    onClick={basketSummaryInfo.onApplyBasketToChart}
                    className="px-2 py-0.5 rounded bg-violet-600 hover:bg-violet-500 text-white font-bold cursor-pointer"
                  >
                    اعمال سبد روی چارت
                  </button>
                )}
              </div>
            )}
            {equityDateSpan.start && equityDateSpan.end && (
              <span dir="ltr" className="fp-badge fp-badge-accent fp-num">
                {equityDateSpan.start} → {equityDateSpan.end}
              </span>
            )}
            <label className="flex items-center gap-1.5 text-[11.5px] cursor-pointer text-slate-300">
              <input
                type="checkbox"
                checked={showDrawdown}
                onChange={(e) => onToggleShowDrawdown(e.target.checked)}
                className="accent-[#38bdf8]"
              />
              <span>نمایش سقف سرمایه، افت شناور و میله‌های دراوداون</span>
            </label>
          </div>
        </div>

        <EquityCurveCanvas
          curve={curve}
          showDrawdown={showDrawdown}
          startingBalance={startingBalance}
          height={410}
        />
      </div>

      <div className="fp-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(148,163,184,0.14)] pb-2.5">
          <div>
            <h2 className="text-[13.5px] font-bold text-amber-300 flex items-center gap-2">
              <Save className="w-4 h-4 shrink-0" />
              <span>سناریوها و چیدمان‌های ذخیره‌شده در دیتابیس</span>
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              هر ترکیب از باکس‌ها، تایم‌فریم‌ها و فیلترها را ذخیره و با یک کلیک روی چارت اعمال کنید.
            </p>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto sm:min-w-[360px]">
            <input
              type="text"
              value={newScenarioName}
              onChange={(e) => onChangeNewScenarioName(e.target.value)}
              placeholder="نام سناریو (مثلاً Origin 5m/1m روی IP یک‌ساعته)..."
              className="fp-input flex-1 px-3 py-1.5 text-[12px]"
            />
            <button
              type="button"
              onClick={onSaveScenario}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11.5px] font-bold cursor-pointer shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              <span>ذخیره در دیتابیس</span>
            </button>
          </div>
        </div>

        <div className="fp-table-wrap max-h-[260px] overflow-y-auto">
          <table className="fp-table">
            <thead>
              <tr>
                <th className="text-right">نام سناریو</th>
                <th className="text-center">تعداد</th>
                <th className="text-center">وین‌ریت</th>
                <th className="text-center">PF</th>
                <th className="text-center">سود خالص</th>
                <th className="text-center">عملیات</th>
              </tr>
            </thead>
            <tbody>
              {savedScenarios.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-slate-500">
                    هنوز سناریویی ذخیره نکرده‌اید. چیدمان دلخواه را بسازید و دکمه «ذخیره در دیتابیس» را بزنید.
                  </td>
                </tr>
              ) : (
                savedScenarios.map((sc) => (
                  <tr key={sc.id}>
                    <td>
                      <div className="font-bold text-white">{sc.name}</div>
                      <div className="text-[10.5px] text-slate-400">{sc.description}</div>
                    </td>
                    <td dir="ltr" className="text-center fp-num">
                      {sc.metricsSummary?.trades ?? 0}
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold text-emerald-400">
                      {sc.metricsSummary?.winRate ?? 0}%
                    </td>
                    <td dir="ltr" className="text-center fp-num font-semibold text-sky-400">
                      {sc.metricsSummary?.profitFactor ?? 0}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-bold ${
                        (sc.metricsSummary?.netMoney ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      ${sc.metricsSummary?.netMoney ?? 0}
                    </td>
                    <td>
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onApplyScenario(sc)}
                          title="اعمال مستقیم این سناریو روی چارت زنده"
                          className="px-2 py-1 rounded bg-[#0284c7] hover:bg-[#0369a1] text-white text-[10.5px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Send className="w-3 h-3" />
                          <span>اعمال</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteScenario(sc.id)}
                          title="حذف سناریو"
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
  );
};
