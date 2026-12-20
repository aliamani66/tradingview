import React from 'react';
import { Save, Send, Trash2, TrendingUp } from 'lucide-react';
import { SavedDashboardScenario } from '../types';
import { EquityPoint, StagnationMonthlyStats } from './analyticsEngine';
import { formatWholeDollar } from './dashboardFormat';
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
  stagnationStats?: StagnationMonthlyStats;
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
  stagnationStats,
}) => {
  return (
    <div className="space-y-4">
      <div className="fp-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-bold fp-accent flex items-center gap-2">
              <TrendingUp className="w-4 h-4 shrink-0" />
              <span>منحنی تعاملی رشد سرمایه و افت حساب (Drawdown)</span>
            </h2>
            <p className="text-[11px] fp-muted mt-0.5">
              موس را روی نقاط نمودار ببرید تا تاریخ، ساعت و جزئیات معامله به معامله نمایش داده شود.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {basketSummaryInfo && basketSummaryInfo.ruleCount > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="fp-badge fp-badge-violet">
                  سبد فعال: {basketSummaryInfo.ruleCount} قانون ·{' '}
                  {basketSummaryInfo.overrideMode === 'per_rule' ? 'مستقل هر ردیف' : 'حالت سراسری'}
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
                {basketSummaryInfo.onApplyBasketToChart && (
                  <button
                    type="button"
                    onClick={basketSummaryInfo.onApplyBasketToChart}
                    className="fp-btn-primary px-2.5 py-0.5 rounded font-bold cursor-pointer"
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
            <label className="flex items-center gap-1.5 text-[11.5px] cursor-pointer fp-text-secondary">
              <input
                type="checkbox"
                checked={showDrawdown}
                onChange={(e) => onToggleShowDrawdown(e.target.checked)}
                style={{ accentColor: 'var(--fp-primary)' }}
              />
              <span>نمایش سقف سرمایه، افت شناور و نوار دراوداون</span>
            </label>
          </div>
        </div>

        {stagnationStats && stagnationStats.monthlyCells.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="fp-badge fp-badge-accent">
              طولانی‌ترین درجا زدن اکوئیتی: {stagnationStats.maxStagnationDays.toLocaleString('fa-IR')} روز · ماه‌های
              سودده: {stagnationStats.profitableMonths.toLocaleString('fa-IR')} از{' '}
              {stagnationStats.totalMonths.toLocaleString('fa-IR')}
            </span>
            <span className="flex items-center gap-1">
              {stagnationStats.monthlyCells.map((cell) => (
                <span
                  key={cell.monthKey}
                  title={`${cell.monthKey}: ${formatWholeDollar(cell.netMoney, { signed: true })}`}
                  className={`inline-block w-4 h-4 rounded-sm ${cell.state === 'profit' ? 'bg-[var(--fp-profit)]' : 'bg-[var(--fp-loss)]'}`}
                  style={{ opacity: cell.state === 'profit' ? 0.9 : 0.55 }}
                />
              ))}
            </span>
          </div>
        )}

        <EquityCurveCanvas
          curve={curve}
          showDrawdown={showDrawdown}
          startingBalance={startingBalance}
          height={410}
        />
      </div>

      <div className="fp-card p-4 space-y-3">
        <div
          style={{ borderColor: 'var(--fp-border)' }}
          className="flex flex-wrap items-center justify-between gap-3 border-b pb-2.5"
        >
          <div>
            <h2 className="text-[13.5px] font-bold fp-warn flex items-center gap-2">
              <Save className="w-4 h-4 shrink-0" />
              <span>سناریوها و چیدمان‌های ذخیره‌شده در دیتابیس</span>
            </h2>
            <p className="text-[11px] fp-muted mt-0.5">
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
              className="fp-btn-profit flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer shrink-0"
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
                  <td colSpan={6} className="p-6 text-center fp-soft">
                    هنوز سناریویی ذخیره نکرده‌اید. چیدمان دلخواه را بسازید و دکمه «ذخیره در دیتابیس» را بزنید.
                  </td>
                </tr>
              ) : (
                savedScenarios.map((sc) => (
                  <tr key={sc.id}>
                    <td>
                      <div className="font-bold fp-text">{sc.name}</div>
                      <div className="text-[10.5px] fp-muted">{sc.description}</div>
                    </td>
                    <td dir="ltr" className="text-center fp-num fp-text">
                      {sc.metricsSummary?.trades ?? 0}
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold fp-profit">
                      {sc.metricsSummary?.winRate ?? 0}%
                    </td>
                    <td dir="ltr" className="text-center fp-num font-semibold fp-accent">
                      {sc.metricsSummary?.profitFactor ?? 0}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-bold ${
                        (sc.metricsSummary?.netMoney ?? 0) >= 0 ? 'fp-profit' : 'fp-loss'
                      }`}
                    >
                      {formatWholeDollar(sc.metricsSummary?.netMoney ?? 0, { signed: true })}
                    </td>
                    <td>
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onApplyScenario(sc)}
                          title="اعمال مستقیم این سناریو روی چارت زنده"
                          className="fp-btn-primary px-2.5 py-1 rounded text-[10.5px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Send className="w-3 h-3" />
                          <span>اعمال</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteScenario(sc.id)}
                          title="حذف سناریو"
                          className="p-1 rounded fp-muted hover:text-[var(--fp-loss)] cursor-pointer"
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
