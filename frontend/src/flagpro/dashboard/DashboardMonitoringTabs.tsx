import React, { useMemo } from 'react';
import {
  Calendar,
  Crosshair,
  Eye,
  FileText,
  Layers,
  Play,
} from 'lucide-react';
import { SimulatedTradeSetup, tpLevelToR } from '../types';
import { formatEntryContextSummaryFa } from '../engine/entryContextEngine';
import { SL_MODE_SHORT_LABELS_FA } from '../ui/zoneLockSummary';
import {
  computeWeeklyStats,
  EvaluatedMoneyTrade,
  PeriodBreakdownRow,
  WeeklyStats,
} from './analyticsEngine';
import { EXIT_MODEL_SHORT_LABELS } from './nodeTypeTable';
import { formatWholeDollar } from './dashboardFormat';
import { sortByKey, TableSortState } from './tableSort';

export interface DashboardMonitoringTabsProps {
  activeTab: 'weekly' | 'journal';
  byWeek: PeriodBreakdownRow[];
  weeklyTrades?: EvaluatedMoneyTrade[];
  minTimeMs?: number;
  maxTimeMs?: number;
  weeklySort?: TableSortState;
  onToggleSort: (tbl: string, key: string) => void;
  sortArrow: (tbl: string, key: string) => string;
  filteredJournal: EvaluatedMoneyTrade[];
  journalSearch: string;
  onChangeJournalSearch: (v: string) => void;
  journalTfFilter: string;
  onChangeJournalTfFilter: (v: string) => void;
  journalOutcomeFilter: string;
  onChangeJournalOutcomeFilter: (v: string) => void;
  journalRuleFilter?: string;
  onChangeJournalRuleFilter?: (v: string) => void;
  availableRuleLabels?: string[];
  journalSort?: TableSortState;
  digits: number;
  isRunSource: boolean;
  onFocusTrade: (item: EvaluatedMoneyTrade) => void;
  onInspectTrade: (item: EvaluatedMoneyTrade, mode?: 'replay' | 'normal') => void;
  onShowAllJournalTrades?: (items: EvaluatedMoneyTrade[]) => void;
  weeklyStatsOverride?: WeeklyStats | null;
  journalTotalsOverride?: { count: number; sumR: number; netMoney: number } | null;
  journalPage?: number;
  journalTotalPages?: number;
  journalPageSize?: number;
  onJournalPageChange?: (nextPage: number) => void;
}

export function resolveTradeDisplayTitle(setup: SimulatedTradeSetup): string {
  return (
    setup.nodeName ||
    setup.passport?.shortChartTitle ||
    setup.nodeTypeKey ||
    setup.conciseRole
  );
}

export function formatJournalOutcomeText(reasonText: string, rDisplay: number): string {
  if (/\([+-]?\d+(?:\.\d+)?R\)/.test(reasonText)) return reasonText;
  return `${reasonText} (${rDisplay >= 0 ? '+' : ''}${rDisplay}R)`;
}

/**
 * Monitoring & Reports tabs: Weekly Report and Full Journal.
 */
export const DashboardMonitoringTabs: React.FC<DashboardMonitoringTabsProps> = ({
  activeTab,
  byWeek,
  weeklyTrades,
  minTimeMs = 0,
  maxTimeMs = 0,
  weeklySort,
  onToggleSort,
  sortArrow,
  filteredJournal,
  journalSearch,
  onChangeJournalSearch,
  journalTfFilter,
  onChangeJournalTfFilter,
  journalOutcomeFilter,
  onChangeJournalOutcomeFilter,
  journalRuleFilter = 'ALL',
  onChangeJournalRuleFilter,
  availableRuleLabels = [],
  journalSort,
  digits,
  isRunSource,
  onFocusTrade,
  onInspectTrade,
  onShowAllJournalTrades,
  weeklyStatsOverride,
  journalTotalsOverride,
  journalPage,
  journalTotalPages,
  journalPageSize = 100,
  onJournalPageChange,
}) => {
  const weeklyStats = useMemo(() => {
    if (weeklyStatsOverride) return weeklyStatsOverride;
    const trades = weeklyTrades ?? [];
    let from = minTimeMs;
    let to = maxTimeMs;
    if (trades.length > 0 && (from <= 0 || to < from)) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const t of trades) {
        if (t.setup.entryTimeMs < lo) lo = t.setup.entryTimeMs;
        if (t.setup.entryTimeMs > hi) hi = t.setup.entryTimeMs;
      }
      from = lo;
      to = hi;
    }
    return computeWeeklyStats(trades, from, to);
  }, [weeklyStatsOverride, weeklyTrades, minTimeMs, maxTimeMs]);

  const bestWeekMoney = useMemo(() => {
    if (byWeek.length === 0) return 0;
    return Math.max(...byWeek.map((w) => w.netMoney));
  }, [byWeek]);

  const journalTotals = useMemo(() => {
    if (journalTotalsOverride) return journalTotalsOverride;
    let sumR = 0;
    let netMoney = 0;
    for (const row of filteredJournal) {
      sumR += row.resolvedR ?? row.effectiveR;
      netMoney += row.netMoney;
    }
    return {
      count: filteredJournal.length,
      sumR: Number(sumR.toFixed(2)),
      netMoney: Number(netMoney.toFixed(2)),
    };
  }, [journalTotalsOverride, filteredJournal]);

  if (activeTab === 'weekly') {
    return (
      <div className="fp-card p-4 space-y-3">
        <h2 className="text-[14.5px] font-bold fp-accent flex items-center gap-2">
          <Calendar className="w-4 h-4 shrink-0" />
          <span>کارنامه عملکرد هفته به هفته</span>
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
          <div className="fp-kpi-tile p-3">
            <div className="text-[10.5px] fp-muted">هفته‌های فعال</div>
            <div dir="ltr" className="fp-num text-[15px] font-extrabold fp-text mt-0.5">
              {weeklyStats.activeWeeks}
              {weeklyStats.totalWeeks > 0 ? ` / ${weeklyStats.totalWeeks}` : ''}
            </div>
          </div>
          <div className="fp-kpi-tile p-3">
            <div className="text-[10.5px] fp-muted">هفته‌های سودده</div>
            <div dir="ltr" className="fp-num text-[15px] font-extrabold fp-profit mt-0.5">
              {weeklyStats.profitableWeeks} ({weeklyStats.profitableWeeksPct ?? 0}%)
            </div>
          </div>
          <div className="fp-kpi-tile p-3">
            <div className="text-[10.5px] fp-muted">بهترین هفته</div>
            <div
              dir="ltr"
              className={`fp-num text-[15px] font-extrabold mt-0.5 ${
                bestWeekMoney >= 0 ? 'fp-profit' : 'fp-loss'
              }`}
            >
              {formatWholeDollar(bestWeekMoney, { signed: true })}
            </div>
          </div>
          <div className="fp-kpi-tile p-3">
            <div className="text-[10.5px] fp-muted">بدترین هفته</div>
            <div
              dir="ltr"
              className={`fp-num text-[15px] font-extrabold mt-0.5 ${
                weeklyStats.worstWeekMoney >= 0 ? 'fp-profit' : 'fp-loss'
              }`}
            >
              {formatWholeDollar(weeklyStats.worstWeekMoney, { signed: true })}
            </div>
          </div>
        </div>
        <div className="fp-table-wrap">
          <table className="fp-table">
            <thead>
              <tr>
                <th onClick={() => onToggleSort('weekly', 'periodKey')} className="text-right cursor-pointer hover:text-[var(--fp-text)]">
                  بازه هفتگی{sortArrow('weekly', 'periodKey')}
                </th>
                <th onClick={() => onToggleSort('weekly', 'trades')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  معاملات{sortArrow('weekly', 'trades')}
                </th>
                <th onClick={() => onToggleSort('weekly', 'wins')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  برد / باخت{sortArrow('weekly', 'wins')}
                </th>
                <th onClick={() => onToggleSort('weekly', 'winRate')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  وین‌ریت{sortArrow('weekly', 'winRate')}
                </th>
                <th onClick={() => onToggleSort('weekly', 'profitFactor')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  پرافیت فاکتور{sortArrow('weekly', 'profitFactor')}
                </th>
                <th onClick={() => onToggleSort('weekly', 'netR')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  مجموع R{sortArrow('weekly', 'netR')}
                </th>
                <th onClick={() => onToggleSort('weekly', 'netMoney')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                  سود هفتگی ($){sortArrow('weekly', 'netMoney')}
                </th>
              </tr>
            </thead>
            <tbody>
              {sortByKey(byWeek, weeklySort, (w, k) => (w as unknown as Record<string, string | number>)[k]).map((w) => (
                <tr key={w.periodKey}>
                  <td className="font-bold fp-text">{w.label}</td>
                  <td dir="ltr" className="text-center fp-num fp-text">
                    {w.trades}
                    {w.openTrades > 0 && (
                      <span className="fp-warn text-[10px] font-normal" title="معاملات باز؛ در تعداد و نسبت‌ها شمرده نمی‌شوند">
                        {' '}+{w.openTrades} باز
                      </span>
                    )}
                  </td>
                  <td dir="ltr" className="text-center fp-num fp-text-secondary">
                    {w.wins}W / {w.losses}L
                  </td>
                  <td dir="ltr" className="text-center fp-num font-bold fp-profit">
                    {w.winRate}%
                  </td>
                  <td dir="ltr" className="text-center fp-num fp-accent">
                    {w.profitFactor}
                  </td>
                  <td dir="ltr" className="text-center fp-num font-bold fp-warn">
                    {w.netR}R
                  </td>
                  <td
                    dir="ltr"
                    className={`text-center fp-num font-extrabold ${
                      w.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                    }`}
                  >
                    {formatWholeDollar(w.netMoney, { signed: true })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="fp-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[14.5px] font-bold fp-accent flex items-center gap-2">
          <FileText className="w-4 h-4 shrink-0" />
          <span>ژورنال جامع معاملات (<span className="fp-num">{journalTotals.count}</span> ردیف)</span>
        </h2>

        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          {onShowAllJournalTrades && (
            <button
              type="button"
              disabled={journalTotals.count === 0}
              onClick={() => onShowAllJournalTrades(filteredJournal)}
              title="انتقال به تب چارت و نمایش هم‌زمان همه معاملات فیلترشدهٔ ژورنال در حالت عادی (بدون ریپلی)"
              className="fp-btn-profit px-2.5 py-1 rounded inline-flex items-center gap-1.5 font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span>نمایش همه روی چارت (<span className="fp-num">{journalTotals.count}</span>)</span>
            </button>
          )}
          <input
            type="text"
            value={journalSearch}
            onChange={(e) => onChangeJournalSearch(e.target.value)}
            placeholder="جستجوی نام گره، زنجیره یا پیوت..."
            className="fp-input w-64 px-2.5 py-1"
          />
          <select
            value={journalTfFilter}
            onChange={(e) => onChangeJournalTfFilter(e.target.value)}
            className="fp-select px-2 py-1"
          >
            <option value="ALL">همه تایم‌فریم‌ها</option>
            <option value="M1">M1</option>
            <option value="M5">M5</option>
            <option value="M15">M15</option>
            <option value="H1">H1</option>
            <option value="H4">H4</option>
            <option value="D1">D1</option>
            <option value="W1">W1</option>
          </select>
          {onChangeJournalRuleFilter && availableRuleLabels.length > 0 && (
            <select
              value={journalRuleFilter}
              onChange={(e) => onChangeJournalRuleFilter(e.target.value)}
              className="fp-select px-2 py-1"
            >
              <option value="ALL">همه قوانین</option>
              {availableRuleLabels.map((lbl) => (
                <option key={lbl} value={lbl}>
                  {lbl}
                </option>
              ))}
            </select>
          )}
          <select
            value={journalOutcomeFilter}
            onChange={(e) => onChangeJournalOutcomeFilter(e.target.value)}
            className="fp-select px-2 py-1"
          >
            <option value="ALL">همه نتایج</option>
            <option value="WIN">فقط بردها (TP)</option>
            <option value="LOSS">فقط باخت‌ها (SL)</option>
            <option value="BIG_TP4">حرکت بزرگ (حداقل TP4 / 4R+)</option>
            <option value="BIG_TP5">حرکت خیلی بزرگ (حداقل TP5 / 6R+)</option>
            <option value="BIG_TP6">انفجاری (رسیده به TP6 / 10R+)</option>
          </select>
        </div>
      </div>

      <div className="fp-table-wrap max-h-[500px] overflow-y-auto">
        <table className="fp-table">
          <thead>
            <tr>
              <th className="text-center">#</th>
              <th onClick={() => onToggleSort('journal', 'entryTimeMs')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                زمان ورود (UTC){sortArrow('journal', 'entryTimeMs')}
              </th>
              <th onClick={() => onToggleSort('journal', 'tfTag')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                تایم{sortArrow('journal', 'tfTag')}
              </th>
              <th onClick={() => onToggleSort('journal', 'nodeName')} className="text-right cursor-pointer hover:text-[var(--fp-text)]">
                نام و شناسنامه / زنجیره گره{sortArrow('journal', 'nodeName')}
              </th>
              <th onClick={() => onToggleSort('journal', 'isBuy')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                جهت{sortArrow('journal', 'isBuy')}
              </th>
              <th onClick={() => onToggleSort('journal', 'entryPrice')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                ورود / SL{sortArrow('journal', 'entryPrice')}
              </th>
              <th onClick={() => onToggleSort('journal', 'riskPips')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                ریسک (پیپ){sortArrow('journal', 'riskPips')}
              </th>
              <th onClick={() => onToggleSort('journal', 'effectiveR')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                نتیجه{sortArrow('journal', 'effectiveR')}
              </th>
              <th onClick={() => onToggleSort('journal', 'mfeR')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                حداکثر حرکت (MFE / TP){sortArrow('journal', 'mfeR')}
              </th>
              <th onClick={() => onToggleSort('journal', 'netMoney')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                سود خالص{sortArrow('journal', 'netMoney')}
              </th>
              <th className="text-center">چارت</th>
            </tr>
          </thead>
          <tbody>
            {(journalTotalsOverride ? filteredJournal : sortByKey(filteredJournal, journalSort, (row, k) => {
              switch (k) {
                case 'entryTimeMs': return row.setup.entryTimeMs;
                case 'tfTag': return row.setup.tfTag;
                case 'nodeName': return row.setup.nodeTypeKey || row.setup.nodeName || row.setup.conciseRole;
                case 'isBuy': return row.setup.isBuy ? 1 : 0;
                case 'entryPrice': return row.setup.entryPrice;
                case 'riskPips': return row.riskPips;
                case 'effectiveR': return row.effectiveR;
                case 'mfeR': return row.mfeR ?? row.setup.mfeR ?? tpLevelToR(row.rawHitTP ?? row.hitTP);
                case 'netMoney': return row.netMoney;
                default: return null;
              }
            })).map((row, idx) => {
              const rawTp = row.rawHitTP ?? row.hitTP;
              const slModeMfe = row.appliedSlMode
                ? row.setup.slModes?.[row.appliedSlMode]?.mfeR
                : undefined;
              const mfe = row.mfeR ?? slModeMfe ?? row.setup.mfeR ?? tpLevelToR(rawTp);
              const slDisplayPrice = row.resolvedSlPrice ?? row.setup.slPrice;
              const rDisplay = row.resolvedR ?? row.effectiveR;
              return (
              <tr key={row.setup.id}>
                <td dir="ltr" className="text-center fp-num fp-muted">
                  {(journalPage ?? 0) * journalPageSize + idx + 1}
                </td>
                <td dir="ltr" className="text-center fp-num fp-text-secondary">
                  {new Date(row.setup.entryTimeMs).toISOString().replace('T', ' ').slice(0, 16)}
                </td>
                <td dir="ltr" className="text-center fp-num font-bold fp-accent">
                  {row.setup.tfTag}
                </td>
                <td className="text-right space-y-0.5 max-w-[360px]">
                  <div className="flex flex-wrap items-center gap-1">
                    <span dir="ltr" className="font-bold fp-text">
                      {resolveTradeDisplayTitle(row.setup)}
                    </span>
                    {row.matchedRuleLabel && (
                      <span className="fp-badge fp-badge-violet text-[10px]">
                        {row.matchedRuleLabel}
                      </span>
                    )}
                    {row.appliedSlMode && (
                      <span className="fp-badge fp-badge-warn text-[10px]">
                        {SL_MODE_SHORT_LABELS_FA[row.appliedSlMode]}
                      </span>
                    )}
                    {row.appliedExitModel && (
                      <span dir="ltr" className="fp-badge fp-badge-accent text-[10px] fp-num">
                        {EXIT_MODEL_SHORT_LABELS[row.appliedExitModel] ?? row.appliedExitModel}
                      </span>
                    )}
                  </div>
                  {row.setup.passport && (
                    <>
                      <div className="text-[10.5px] fp-text-secondary leading-snug">
                        {row.setup.passport.descriptionFa}
                      </div>
                      <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10px] fp-muted">
                        <span>
                          علّی:{' '}
                          <bdi dir="ltr" className="fp-num fp-cyan">
                            {row.setup.passport.causalChainText}
                          </bdi>
                        </span>
                        <span>
                          تودرتو:{' '}
                          <bdi dir="ltr" className="fp-num fp-profit">
                            {row.setup.passport.fractalChainText}
                          </bdi>
                        </span>
                      </div>
                    </>
                  )}
                  {(() => {
                    const journalCtxFa = formatEntryContextSummaryFa(
                      row.setup,
                      row.appliedSlMode ?? 'atr_buffer'
                    );
                    return journalCtxFa ? (
                      <div className="text-[10px] fp-cyan leading-snug">
                        🧭 زمینهٔ ورود: {journalCtxFa}
                      </div>
                    ) : null;
                  })()}
                </td>
                <td className="text-center">
                  <span className={`fp-badge ${row.setup.isBuy ? 'fp-badge-profit' : 'fp-badge-loss'}`}>
                    {row.setup.isBuy ? 'BUY' : 'SELL'}
                  </span>
                </td>
                <td dir="ltr" className="text-center fp-num text-[11px] fp-text">
                  {row.setup.entryPrice.toFixed(digits)} /{' '}
                  <span className="fp-warn">{slDisplayPrice.toFixed(digits)}</span>
                </td>
                <td dir="ltr" className="text-center fp-num fp-text">
                  <div>{row.riskPips}p</div>
                  {row.appliedLot != null && (
                    <div
                      className={`text-[10px] ${
                        row.isOversizedForRisk ? 'fp-warn font-bold' : 'fp-muted'
                      }`}
                    >
                      {row.appliedLot.toFixed(2)}L{row.isOversizedForRisk ? ' ⚠' : ''}
                    </div>
                  )}
                </td>
                <td dir="ltr" className="text-center fp-num font-bold">
                  <span
                    className={
                      rDisplay > 0
                        ? 'fp-profit'
                        : rDisplay < 0
                        ? 'fp-loss'
                        : 'fp-accent'
                    }
                  >
                    {formatJournalOutcomeText(row.resolvedExitReason || row.outcomeLabel, rDisplay)}
                  </span>
                </td>
                <td dir="ltr" className="text-center fp-num text-[11px] whitespace-nowrap">
                  <span
                    className={
                      rawTp >= 6
                        ? 'fp-fuchsia font-extrabold'
                        : rawTp >= 5
                        ? 'fp-violet font-bold'
                        : rawTp >= 4
                        ? 'fp-warn font-bold'
                        : 'fp-text-secondary'
                    }
                  >
                    {mfe.toFixed(2)}R
                  </span>
                  {rawTp > 0 && (
                    <span className="fp-muted mr-1">
                      {' '}(TP{rawTp})
                    </span>
                  )}
                </td>
                <td
                  dir="ltr"
                  className={`text-center fp-num font-extrabold ${
                    row.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                  }`}
                >
                  {formatWholeDollar(row.netMoney, { signed: true })}
                </td>
                <td className="text-center">
                  <div className="flex items-center justify-center gap-1.5">
                    {!isRunSource && (
                      <button
                        type="button"
                        onClick={() => onFocusTrade(row)}
                        title="پرش به این گره و نمایش خطوط معامله روی تب چارت"
                        className="fp-btn-secondary px-2 py-1 rounded inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Crosshair className="w-3 h-3" />
                        <span>فوکوس</span>
                      </button>
                    )}

                    {isRunSource && (
                      <>
                        <button
                          type="button"
                          onClick={() => onInspectTrade(row, 'normal')}
                          title="نمایش این معامله روی چارت در حالت عادی (بدون ریپلی)"
                          className="fp-btn-secondary px-2 py-1 rounded inline-flex items-center gap-1 font-semibold cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>چارت عادی</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onInspectTrade(row, 'replay')}
                          title="کپی پنجره ۱ دقیقه این معامله و باز کردن آن در حالت ریپلی روی چارت"
                          className="fp-btn-profit px-2 py-1 rounded inline-flex items-center gap-1 font-bold cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                          <span>ریپلی</span>
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr
              style={{
                backgroundColor: 'var(--fp-well)',
                borderColor: 'var(--fp-border-strong)',
              }}
              className="font-extrabold text-[11.5px] border-t"
            >
              <td colSpan={7} className="text-right fp-text-secondary px-3 py-2">
                جمع کل فیلترشده: <span className="fp-num fp-text">{journalTotals.count}</span> معامله
              </td>
              <td
                dir="ltr"
                className={`text-center fp-num ${
                  journalTotals.sumR >= 0 ? 'fp-profit' : 'fp-loss'
                }`}
              >
                {journalTotals.sumR >= 0 ? '+' : ''}{journalTotals.sumR}R
              </td>
              <td />
              <td
                dir="ltr"
                className={`text-center fp-num ${
                  journalTotals.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                }`}
              >
                {formatWholeDollar(journalTotals.netMoney, { signed: true })}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {onJournalPageChange && (journalTotalPages ?? 0) > 1 && (
        <div className="flex items-center justify-between gap-2 pt-1 text-[11.5px]">
          <span className="fp-text-secondary">
            صفحه <span className="fp-num font-bold fp-text">{(journalPage ?? 0) + 1}</span> از{' '}
            <span className="fp-num font-bold fp-text">{journalTotalPages}</span>
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={(journalPage ?? 0) <= 0}
              onClick={() => onJournalPageChange(Math.max(0, (journalPage ?? 0) - 1))}
              className="fp-btn-secondary px-2.5 py-1 rounded font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              صفحه قبل
            </button>
            <button
              type="button"
              disabled={(journalPage ?? 0) + 1 >= (journalTotalPages ?? 1)}
              onClick={() =>
                onJournalPageChange(Math.min((journalTotalPages ?? 1) - 1, (journalPage ?? 0) + 1))
              }
              className="fp-btn-secondary px-2.5 py-1 rounded font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              صفحه بعد
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
