import React, { useMemo, useState } from 'react';
import { BarChart3, Clock } from 'lucide-react';
import { StopLossMode } from '../types';
import { DashboardMoneyConfig, EvaluatedMoneyTrade } from './analyticsEngine';
import {
  buildNodeTypeTable,
  buildTimeframeSummary,
  NodeGroupingMode,
  NodeTypeRow,
  TypeSplitStats,
} from './nodeTypeTable';
import { RISK_CLASS_LABELS_FA, RiskThresholds } from './riskClasses';

export interface NodeTypeTableViewProps {
  rows: NodeTypeRow[];
  trades?: EvaluatedMoneyTrade[];
  splitAtMs?: number;
  minSample: number;
  onMinSampleChange: (n: number) => void;
  showSplits: boolean;
  currencySymbol?: string;
  slMode?: StopLossMode;
  /** The dashboard money config (`moneyCfg`): the zone drawdown is simulated with it. */
  moneyCfg: DashboardMoneyConfig;
  riskThresholds: RiskThresholds;
}

type SortKey =
  | 'key'
  | 'tfTag'
  | 'total'
  | 'open'
  | 'wins'
  | 'winRate'
  | 'profitFactor'
  | 'netMoney'
  | 'avgR'
  | 'tp1Pct'
  | 'tp2Pct'
  | 'tp3Pct'
  | 'tp4Pct'
  | 'tp5Pct'
  | 'tp6Pct'
  | 'avgMfeR'
  | 'maxMfeR'
  | 'bestExitShortLabel'
  | 'profitableWeeksPct'
  | 'worstWeekMoney'
  | 'first'
  | 'last';

// The value a column sorts by. A zone with no active week shows "—" in the weekly columns, so it sorts last there.
export function zoneSortValue(r: NodeTypeRow, sortKey: SortKey): string | number | null {
  if (sortKey === 'first') return r.first?.winRate ?? null;
  if (sortKey === 'last') return r.last?.winRate ?? null;
  if ((sortKey === 'profitableWeeksPct' || sortKey === 'worstWeekMoney') && r.activeWeeks === 0) return null;
  return r[sortKey] as string | number | null;
}

const RISK_BADGE_CLASS: Record<'low' | 'medium' | 'high', string> = {
  low: 'fp-badge-profit',
  medium: 'fp-badge-warn',
  high: 'fp-badge-loss',
};

const RISK_BADGE_TITLE =
  'بیشترین افت حساب اگر فقط همین ناحیه معامله شود، با ضرر شناور معامله‌های باز؛ همان عددی که بررسی هوشمند می‌سنجد';

function formatWinRate(v: number | null): string {
  return v === null ? '—' : `${v.toFixed(1)}%`;
}

function formatPf(v: number | null): string {
  return v === null ? '—' : v.toFixed(2);
}

function formatAvgR(v: number | null): string {
  if (v === null) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}R`;
}

function renderWeeklyCell(row: NodeTypeRow): React.ReactNode {
  if (row.activeWeeks === 0) {
    return <span className="text-slate-500">—</span>;
  }
  return (
    <span className="text-slate-200">
      {row.profitableWeeks.toLocaleString('fa-IR')} از {row.activeWeeks.toLocaleString('fa-IR')} (کل{' '}
      {row.totalWeeks.toLocaleString('fa-IR')})
    </span>
  );
}

function renderWorstWeekCell(row: NodeTypeRow, currencySymbol: string): React.ReactNode {
  if (row.activeWeeks === 0) {
    return <span className="text-slate-500">—</span>;
  }
  const negative = row.worstWeekMoney < 0;
  return (
    <span className={`font-bold ${negative ? 'text-rose-400' : 'text-emerald-400'}`}>
      {negative ? '−' : '+'}
      {currencySymbol}
      {Math.abs(row.worstWeekMoney).toFixed(2)}
    </span>
  );
}

function renderSplitCell(split: TypeSplitStats | null): React.ReactNode {
  if (!split || split.total === 0) {
    return <span className="text-slate-500">—</span>;
  }
  return (
    <span dir="ltr" className="text-[11px] text-slate-200 font-mono">
      {split.total} ·{' '}
      <span className="text-emerald-400 font-semibold">
        {formatWinRate(split.winRate)}
      </span>{' '}
      · <span className="text-sky-400">{formatPf(split.profitFactor)}</span>
    </span>
  );
}

export const NodeTypeTableView: React.FC<NodeTypeTableViewProps> = ({
  rows,
  trades,
  splitAtMs,
  minSample,
  onMinSampleChange,
  showSplits,
  currencySymbol = '$',
  slMode = 'atr_buffer',
  moneyCfg,
  riskThresholds,
}) => {
  const [grouping, setGrouping] = useState<NodeGroupingMode>('tf_role_family');
  const [tfFilter, setTfFilter] = useState<string>('ALL');
  const [onlySufficient, setOnlySufficient] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortKey, setSortKey] = useState<SortKey>('total');
  const [sortDesc, setSortDesc] = useState<boolean>(true);

  const tfSummary = useMemo(
    () => (trades && trades.length > 0 ? buildTimeframeSummary(trades) : []),
    [trades]
  );

  const baseRows = useMemo(() => {
    if (!trades) return rows;
    return buildNodeTypeTable(trades, {
      minSample,
      splitAtMs,
      grouping,
      tfFilter,
      slMode,
      moneyCfg,
      riskThresholds,
      evaluatedTrades: trades,
    });
  }, [trades, rows, minSample, splitAtMs, grouping, tfFilter, slMode, moneyCfg, riskThresholds]);

  const displayedRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = baseRows.filter((r) => {
      if (onlySufficient && r.lowSample) return false;
      if (q && !r.key.toLowerCase().includes(q) && !r.tfTag.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      const av = zoneSortValue(a, sortKey);
      const bv = zoneSortValue(b, sortKey);
      if (av === bv) return b.total - a.total || a.key.localeCompare(b.key);
      if (av === null) return 1;
      if (bv === null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDesc ? bv - av : av - bv;
      }
      const cmp = String(av).localeCompare(String(bv));
      return sortDesc ? -cmp : cmp;
    });
  }, [baseRows, onlySufficient, searchQuery, sortKey, sortDesc]);

  const toggleSort = (k: SortKey) => {
    if (sortKey === k) {
      setSortDesc((d) => !d);
    } else {
      setSortKey(k);
      setSortDesc(true);
    }
  };

  const sortArrow = (k: SortKey) =>
    sortKey === k ? (sortDesc ? ' ↓' : ' ↑') : '';

  return (
    <div className="space-y-4">
      {/* 1. Timeframe Summary Cards (clickable filter) */}
      {tfSummary.length > 0 && (
        <div className="fp-card p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-bold text-[#38bdf8] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>خلاصه عملکرد بر اساس تایم‌فریم (برای فیلتر روی کارت کلیک کنید)</span>
            </h3>
            {tfFilter !== 'ALL' && (
              <button
                type="button"
                onClick={() => setTfFilter('ALL')}
                className="px-2.5 py-1 rounded bg-[#111a2e] hover:bg-slate-800 text-[11px] text-[#38bdf8] font-semibold cursor-pointer"
              >
                نمایش همه تایم‌فریم‌ها
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            {tfSummary.map((tf) => {
              const selected = tfFilter === tf.tfTag;
              return (
                <button
                  key={tf.tfTag}
                  type="button"
                  onClick={() =>
                    setTfFilter((cur) => (cur === tf.tfTag ? 'ALL' : tf.tfTag))
                  }
                  className={`text-right rounded-lg p-2.5 border transition-all cursor-pointer ${
                    selected
                      ? 'bg-[#0c4a6e]/50 border-[#38bdf8] shadow-md'
                      : 'bg-[#060911] border-[rgba(148,163,184,0.14)] hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span dir="ltr" className="fp-num text-[12.5px] font-extrabold text-[#38bdf8]">
                      {tf.tfTag}
                    </span>
                    <span dir="ltr" className="fp-num text-[10.5px] text-slate-400">
                      {tf.total} ترید
                    </span>
                  </div>
                  <div className="flex items-center justify-between mt-1.5 text-[11px]">
                    <span dir="ltr" className="fp-num font-bold text-emerald-400">
                      {formatWinRate(tf.winRate)}
                    </span>
                    <span dir="ltr" className="fp-num text-sky-400 font-semibold">
                      PF {formatPf(tf.profitFactor)}
                    </span>
                  </div>
                  <div
                    dir="ltr"
                    className={`fp-num text-[11px] font-bold mt-1 ${
                      tf.sumR >= 0 ? 'text-emerald-300' : 'text-rose-400'
                    }`}
                  >
                    {tf.sumR >= 0 ? '+' : ''}
                    {tf.sumR.toFixed(1)}R ({tf.netMoney >= 0 ? '+' : ''}
                    {currencySymbol}
                    {tf.netMoney.toFixed(0)})
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 2. Main Grouped & Sortable Node Table */}
      <div className="fp-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2 className="text-[14.5px] font-bold text-[#38bdf8] flex items-center gap-2">
              <BarChart3 className="w-4 h-4 shrink-0" />
              <span>آمار و دسته‌بندی ساختارهای گره‌ها (<span className="fp-num">{displayedRows.length}</span> از <span className="fp-num">{baseRows.length}</span>)</span>
            </h2>
            <p className="text-[11.5px] text-slate-400 mt-0.5">
              آمار خالص بدون قضاوت خودکار؛ معاملات باز در نسبت‌ها شمرده نمی‌شوند. روی سرستون‌ها کلیک کنید تا مرتب شوند.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            {trades && (
              <div className="flex items-center gap-1 rounded-lg bg-[#060911] border border-slate-700/70 p-0.5">
                <button
                  type="button"
                  onClick={() => setGrouping('tf_role_family')}
                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                    grouping === 'tf_role_family'
                      ? 'bg-[#0284c7] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  تایم‌فریم + خانواده نقش
                </button>
                <button
                  type="button"
                  onClick={() => setGrouping('role_family')}
                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                    grouping === 'role_family'
                      ? 'bg-[#0284c7] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  خانواده نقش (خلاصه)
                </button>
                <button
                  type="button"
                  onClick={() => setGrouping('exact')}
                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                    grouping === 'exact'
                      ? 'bg-[#0284c7] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  جزئیات کامل
                </button>
              </div>
            )}

            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجوی گره (Origin, DP, M15)..."
              className="fp-input px-2.5 py-1 text-[11.5px] w-44"
            />

            <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#060911] border border-slate-700/70 cursor-pointer">
              <input
                type="checkbox"
                checked={onlySufficient}
                onChange={(e) => setOnlySufficient(e.target.checked)}
                className="accent-[#38bdf8]"
              />
              <span className="text-slate-300">فقط نمونه کافی</span>
            </label>

            <label className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#060911] border border-slate-700/70">
              <span className="text-slate-300 font-semibold">حداقل نمونه:</span>
              <input
                type="number"
                min={1}
                step={1}
                value={minSample}
                onChange={(e) =>
                  onMinSampleChange(Math.max(1, Math.round(Number(e.target.value) || 1)))
                }
                dir="ltr"
                className="fp-input fp-num w-14 px-1.5 py-0.5 text-center font-bold text-amber-300"
              />
            </label>
          </div>
        </div>

        <div className="fp-table-wrap">
          <table className="fp-table">
            <thead>
              <tr>
                <th
                  onClick={() => toggleSort('key')}
                  className="text-right cursor-pointer hover:text-white"
                >
                  دسته / نوع گره{sortArrow('key')}
                </th>
                <th
                  onClick={() => toggleSort('tfTag')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  تایم‌فریم{sortArrow('tfTag')}
                </th>
                <th
                  onClick={() => toggleSort('total')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  بسته{sortArrow('total')}
                </th>
                <th
                  onClick={() => toggleSort('open')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  باز{sortArrow('open')}
                </th>
                <th
                  onClick={() => toggleSort('wins')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  برد / باخت{sortArrow('wins')}
                </th>
                <th
                  onClick={() => toggleSort('winRate')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  وین‌ریت{sortArrow('winRate')}
                </th>
                <th
                  onClick={() => toggleSort('profitFactor')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  فاکتور سود{sortArrow('profitFactor')}
                </th>
                <th
                  onClick={() => toggleSort('netMoney')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  سود خالص{sortArrow('netMoney')}
                </th>
                <th
                  onClick={() => toggleSort('avgR')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  میانگین R{sortArrow('avgR')}
                </th>
                <th className="text-center">
                  <div className="flex items-center justify-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('tp1Pct')}
                      className="cursor-pointer hover:text-emerald-300"
                    >
                      TP1%{sortArrow('tp1Pct')}
                    </button>
                    <span className="text-slate-600">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp2Pct')}
                      className="cursor-pointer hover:text-cyan-300"
                    >
                      TP2%{sortArrow('tp2Pct')}
                    </button>
                    <span className="text-slate-600">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp3Pct')}
                      className="cursor-pointer hover:text-sky-300"
                    >
                      TP3%{sortArrow('tp3Pct')}
                    </button>
                    <span className="text-slate-600">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp4Pct')}
                      className="cursor-pointer hover:text-amber-300"
                    >
                      TP4%{sortArrow('tp4Pct')}
                    </button>
                    <span className="text-slate-600">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp5Pct')}
                      className="cursor-pointer hover:text-violet-300"
                    >
                      TP5%{sortArrow('tp5Pct')}
                    </button>
                    <span className="text-slate-600">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp6Pct')}
                      className="cursor-pointer hover:text-fuchsia-300"
                    >
                      TP6%{sortArrow('tp6Pct')}
                    </button>
                  </div>
                </th>
                <th className="text-center">
                  <div className="flex items-center justify-center gap-1">
                    <button
                      type="button"
                      onClick={() => toggleSort('avgMfeR')}
                      className="cursor-pointer hover:text-amber-300"
                    >
                      میانگین حرکت{sortArrow('avgMfeR')}
                    </button>
                    <span className="text-slate-600">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('maxMfeR')}
                      className="cursor-pointer hover:text-fuchsia-300"
                    >
                      سقف MFE{sortArrow('maxMfeR')}
                    </button>
                  </div>
                </th>
                <th
                  onClick={() => toggleSort('bestExitShortLabel')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  بهترین خروج{sortArrow('bestExitShortLabel')}
                </th>
                <th
                  onClick={() => toggleSort('profitableWeeksPct')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  هفته‌های سودده{sortArrow('profitableWeeksPct')}
                </th>
                <th
                  onClick={() => toggleSort('worstWeekMoney')}
                  className="text-center cursor-pointer hover:text-white"
                >
                  بدترین هفته{sortArrow('worstWeekMoney')}
                </th>
                {showSplits && (
                  <>
                    <th
                      onClick={() => toggleSort('first')}
                      className="text-center cursor-pointer hover:text-white"
                    >
                      ۷۰٪ اول (تعداد · WR · PF){sortArrow('first')}
                    </th>
                    <th
                      onClick={() => toggleSort('last')}
                      className="text-center cursor-pointer hover:text-white"
                    >
                      ۳۰٪ آخر (تعداد · WR · PF){sortArrow('last')}
                    </th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {displayedRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={showSplits ? 16 : 14}
                    className="p-6 text-center text-slate-500"
                  >
                    هیچ نوع گره‌ای با این فیلتر یافت نشد.
                  </td>
                </tr>
              ) : (
                displayedRows.map((row) => (
                  <tr
                    key={row.key}
                    className={row.lowSample ? 'opacity-55' : ''}
                  >
                    <td className="text-right font-bold text-white">
                      <div className="flex items-center justify-end gap-2 flex-wrap">
                        {row.lowSample && (
                          <span className="fp-badge fp-badge-neutral">نمونه کم</span>
                        )}
                        <bdi dir="ltr" className="fp-num text-[12px] text-slate-100">
                          {row.key}
                        </bdi>
                        {row.riskClass && (
                          <span
                            title={RISK_BADGE_TITLE}
                            className={`fp-badge ${RISK_BADGE_CLASS[row.riskClass]}`}
                          >
                            {RISK_CLASS_LABELS_FA[row.riskClass]}
                          </span>
                        )}
                      </div>
                    </td>
                    <td dir="ltr" className="text-center">
                      <span className="fp-badge fp-badge-accent fp-num">{row.tfTag}</span>
                    </td>
                    <td dir="ltr" className="text-center fp-num font-semibold text-white">
                      {row.total}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-amber-300">
                      {row.open}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-slate-300 text-[11px]">
                      <span className="text-emerald-400 font-semibold">{row.wins}</span>
                      {' / '}
                      <span className="text-rose-400 font-semibold">{row.losses}</span>
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold text-emerald-400">
                      {formatWinRate(row.winRate)}
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold text-sky-400">
                      {formatPf(row.profitFactor)}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-extrabold ${
                        row.netMoney > 0
                          ? 'text-emerald-400'
                          : row.netMoney < 0
                          ? 'text-rose-400'
                          : 'text-slate-300'
                      }`}
                    >
                      {row.netMoney >= 0 ? '+' : '-'}
                      {currencySymbol}
                      {Math.abs(row.netMoney).toFixed(2)}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-bold ${
                        row.avgR !== null && row.avgR > 0
                          ? 'text-emerald-400'
                          : row.avgR !== null && row.avgR < 0
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {formatAvgR(row.avgR)}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-[11px] whitespace-nowrap">
                      {row.total === 0 ? (
                        <span className="text-slate-500">—</span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <span className="text-emerald-300 font-semibold">{row.tp1Pct ?? 0}%</span>
                          <span className="text-slate-600">/</span>
                          <span className="text-cyan-300 font-semibold">{row.tp2Pct ?? 0}%</span>
                          <span className="text-slate-600">/</span>
                          <span className="text-sky-300 font-semibold">{row.tp3Pct ?? 0}%</span>
                          <span className="text-slate-600">/</span>
                          <span className="text-amber-300 font-semibold">{row.tp4Pct ?? 0}%</span>
                          <span className="text-slate-600">/</span>
                          <span className="text-violet-300 font-semibold">{row.tp5Pct ?? 0}%</span>
                          <span className="text-slate-600">/</span>
                          <span className="text-fuchsia-300 font-bold">{row.tp6Pct ?? 0}%</span>
                        </span>
                      )}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-[11px] whitespace-nowrap">
                      {row.total === 0 ? (
                        <span className="text-slate-500">—</span>
                      ) : (
                        <span>
                          <span className="text-amber-300 font-semibold">
                            Ø {(row.avgMfeR ?? 0).toFixed(2)}R
                          </span>
                          <span className="text-slate-600"> · </span>
                          <span className="text-fuchsia-300 font-bold">
                            Max {(row.maxMfeR ?? 0).toFixed(1)}R
                          </span>
                        </span>
                      )}
                    </td>
                    <td dir="ltr" className="text-center">
                      {row.bestExitModel ? (
                        <span className="fp-badge fp-badge-warn fp-num whitespace-nowrap">
                          {row.bestExitShortLabel}
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                    <td className="text-center fp-num text-[11px] whitespace-nowrap">
                      {renderWeeklyCell(row)}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-[11px] whitespace-nowrap">
                      {renderWorstWeekCell(row, currencySymbol)}
                    </td>
                    {showSplits && (
                      <>
                        <td className="text-center">{renderSplitCell(row.first)}</td>
                        <td className="text-center">{renderSplitCell(row.last)}</td>
                      </>
                    )}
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
