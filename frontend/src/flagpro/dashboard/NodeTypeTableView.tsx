import React, { useMemo, useState } from 'react';
import { BarChart3, Clock } from 'lucide-react';
import { StopLossMode } from '../types';
import { DashboardMoneyConfig, EvaluatedMoneyTrade } from './analyticsEngine';
import { formatWholeDollar } from './dashboardFormat';
import { FpNumberField } from './FpNumberField';
import {
  buildNodeTypeTable,
  buildTimeframeSummary,
  NodeGroupingMode,
  NodeTypeRow,
  TimeframeSummaryRow,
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
  /** Optional server-mode overrides for remote stored runs (`N-44`). */
  tfSummaryOverride?: TimeframeSummaryRow[];
  groupingOverride?: NodeGroupingMode;
  onGroupingChange?: (g: NodeGroupingMode) => void;
  tfFilterOverride?: string;
  onTfFilterChange?: (tf: string) => void;
  showGroupingControls?: boolean;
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
    return <span className="fp-soft">—</span>;
  }
  return (
    <span className="fp-text-secondary">
      {row.profitableWeeks.toLocaleString('fa-IR')} از {row.activeWeeks.toLocaleString('fa-IR')} (کل{' '}
      {row.totalWeeks.toLocaleString('fa-IR')})
    </span>
  );
}

function renderWorstWeekCell(row: NodeTypeRow, currencySymbol: string): React.ReactNode {
  if (row.activeWeeks === 0) {
    return <span className="fp-soft">—</span>;
  }
  const negative = row.worstWeekMoney < 0;
  return (
    <span className={`font-bold ${negative ? 'fp-loss' : 'fp-profit'}`}>
      {formatWholeDollar(row.worstWeekMoney, { signed: true, symbol: currencySymbol })}
    </span>
  );
}

function renderSplitCell(split: TypeSplitStats | null): React.ReactNode {
  if (!split || split.total === 0) {
    return <span className="fp-soft">—</span>;
  }
  return (
    <span dir="ltr" className="text-[11px] fp-text-secondary font-mono">
      {split.total} ·{' '}
      <span className="fp-profit font-semibold">
        {formatWinRate(split.winRate)}
      </span>{' '}
      · <span className="fp-accent">{formatPf(split.profitFactor)}</span>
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
  tfSummaryOverride,
  groupingOverride,
  onGroupingChange,
  tfFilterOverride,
  onTfFilterChange,
  showGroupingControls,
}) => {
  const [localGrouping, setLocalGrouping] = useState<NodeGroupingMode>('tf_role_family');
  const [localTfFilter, setLocalTfFilter] = useState<string>('ALL');
  const grouping = groupingOverride ?? localGrouping;
  const tfFilter = tfFilterOverride ?? localTfFilter;
  const setGrouping = (next: NodeGroupingMode) => {
    setLocalGrouping(next);
    onGroupingChange?.(next);
  };
  const setTfFilter = (nextOrFn: string | ((cur: string) => string)) => {
    const next = typeof nextOrFn === 'function' ? nextOrFn(tfFilter) : nextOrFn;
    setLocalTfFilter(next);
    onTfFilterChange?.(next);
  };
  const [onlySufficient, setOnlySufficient] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortKey, setSortKey] = useState<SortKey>('total');
  const [sortDesc, setSortDesc] = useState<boolean>(true);

  const tfSummary = useMemo(() => {
    if (tfSummaryOverride) return tfSummaryOverride;
    return trades && trades.length > 0 ? buildTimeframeSummary(trades) : [];
  }, [trades, tfSummaryOverride]);

  const baseRows = useMemo(() => {
    if (tfSummaryOverride !== undefined || !trades || trades.length === 0) return rows;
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
  }, [trades, rows, minSample, splitAtMs, grouping, tfFilter, slMode, moneyCfg, riskThresholds, tfSummaryOverride]);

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
            <h3 className="text-[13px] font-bold fp-accent flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>خلاصه عملکرد بر اساس تایم‌فریم (برای فیلتر روی کارت کلیک کنید)</span>
            </h3>
            {tfFilter !== 'ALL' && (
              <button
                type="button"
                onClick={() => setTfFilter('ALL')}
                className="fp-btn-secondary px-2.5 py-1 rounded text-[11px] fp-accent font-semibold cursor-pointer"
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
                  className={`text-right rounded-lg p-2.5 transition-all cursor-pointer ${
                    selected ? 'fp-well-selected shadow-sm' : 'fp-well-interactive'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span dir="ltr" className="fp-num text-[12.5px] font-extrabold fp-accent">
                      {tf.tfTag}
                    </span>
                    <span dir="ltr" className="fp-num text-[10.5px] fp-muted">
                      {tf.total} ترید
                    </span>
                  </div>
                  <div className="flex items-center justify-between mt-1.5 text-[11px]">
                    <span dir="ltr" className="fp-num font-bold fp-profit">
                      {formatWinRate(tf.winRate)}
                    </span>
                    <span dir="ltr" className="fp-num fp-accent font-semibold">
                      PF {formatPf(tf.profitFactor)}
                    </span>
                  </div>
                  <div
                    dir="ltr"
                    className={`fp-num text-[11px] font-bold mt-1 ${
                      tf.sumR >= 0 ? 'fp-profit' : 'fp-loss'
                    }`}
                  >
                    {tf.sumR >= 0 ? '+' : ''}
                    {tf.sumR.toFixed(1)}R ({formatWholeDollar(tf.netMoney, { signed: true, symbol: currencySymbol })})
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
            <h2 className="text-[14.5px] font-bold fp-accent flex items-center gap-2">
              <BarChart3 className="w-4 h-4 shrink-0" />
              <span>آمار و دسته‌بندی ساختارهای گره‌ها (<span className="fp-num">{displayedRows.length}</span> از <span className="fp-num">{baseRows.length}</span>)</span>
            </h2>
            <p className="text-[11.5px] fp-muted mt-0.5">
              آمار خالص بدون قضاوت خودکار؛ معاملات باز در نسبت‌ها شمرده نمی‌شوند. روی سرستون‌ها کلیک کنید تا مرتب شوند.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            {(showGroupingControls || Boolean(trades)) && (
              <div className="fp-pill-group">
                <button
                  type="button"
                  onClick={() => setGrouping('pure_genus')}
                  data-active={grouping === 'pure_genus'}
                  className="fp-pill-btn"
                >
                  جنس خالص گره (بدون تایم‌فریم و اسکیل)
                </button>
                <button
                  type="button"
                  onClick={() => setGrouping('scale_genus')}
                  data-active={grouping === 'scale_genus'}
                  className="fp-pill-btn"
                >
                  جنس فراکتال گره (با حفظ اسکیل)
                </button>
                <button
                  type="button"
                  onClick={() => setGrouping('exact')}
                  data-active={grouping === 'exact'}
                  className="fp-pill-btn"
                >
                  با تایم‌فریم کامل
                </button>
                <button
                  type="button"
                  onClick={() => setGrouping('tf_role_family')}
                  data-active={grouping === 'tf_role_family'}
                  className="fp-pill-btn"
                >
                  تایم‌فریم + خانواده نقش
                </button>
                <button
                  type="button"
                  onClick={() => setGrouping('role_family')}
                  data-active={grouping === 'role_family'}
                  className="fp-pill-btn"
                >
                  خانواده نقش (خلاصه)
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

            <label className="fp-well flex items-center gap-1.5 px-2.5 py-1 rounded-lg cursor-pointer">
              <input
                type="checkbox"
                checked={onlySufficient}
                onChange={(e) => setOnlySufficient(e.target.checked)}
                style={{ accentColor: 'var(--fp-primary)' }}
              />
              <span className="fp-text-secondary">فقط نمونه کافی</span>
            </label>

            <label className="fp-well flex items-center gap-2 px-2.5 py-1 rounded-lg">
              <span className="fp-text-secondary font-semibold">حداقل نمونه:</span>
              <FpNumberField
                min={1}
                step={1}
                value={minSample}
                onChange={(raw) =>
                  onMinSampleChange(Math.max(1, Math.round(Number(raw) || 1)))
                }
                widthClass="w-[62px]"
                inputClassName="fp-warn"
                ariaLabel="حداقل نمونه"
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
                  className="text-right cursor-pointer hover:text-[var(--fp-text)]"
                >
                  دسته / نوع گره{sortArrow('key')}
                </th>
                <th
                  onClick={() => toggleSort('tfTag')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  تایم‌فریم{sortArrow('tfTag')}
                </th>
                <th
                  onClick={() => toggleSort('total')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  بسته{sortArrow('total')}
                </th>
                <th
                  onClick={() => toggleSort('open')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  باز{sortArrow('open')}
                </th>
                <th
                  onClick={() => toggleSort('wins')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  برد / باخت{sortArrow('wins')}
                </th>
                <th
                  onClick={() => toggleSort('winRate')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  وین‌ریت{sortArrow('winRate')}
                </th>
                <th
                  onClick={() => toggleSort('profitFactor')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  فاکتور سود{sortArrow('profitFactor')}
                </th>
                <th
                  onClick={() => toggleSort('netMoney')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  سود خالص{sortArrow('netMoney')}
                </th>
                <th
                  onClick={() => toggleSort('avgR')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  میانگین R{sortArrow('avgR')}
                </th>
                <th className="text-center">
                  <div className="flex items-center justify-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('tp1Pct')}
                      className="cursor-pointer hover:text-[var(--fp-profit)]"
                    >
                      TP1%{sortArrow('tp1Pct')}
                    </button>
                    <span className="fp-soft">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp2Pct')}
                      className="cursor-pointer hover:text-[var(--fp-cyan)]"
                    >
                      TP2%{sortArrow('tp2Pct')}
                    </button>
                    <span className="fp-soft">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp3Pct')}
                      className="cursor-pointer hover:text-[var(--fp-accent)]"
                    >
                      TP3%{sortArrow('tp3Pct')}
                    </button>
                    <span className="fp-soft">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp4Pct')}
                      className="cursor-pointer hover:text-[var(--fp-warn)]"
                    >
                      TP4%{sortArrow('tp4Pct')}
                    </button>
                    <span className="fp-soft">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp5Pct')}
                      className="cursor-pointer hover:text-[var(--fp-violet)]"
                    >
                      TP5%{sortArrow('tp5Pct')}
                    </button>
                    <span className="fp-soft">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('tp6Pct')}
                      className="cursor-pointer hover:text-[var(--fp-fuchsia)]"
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
                      className="cursor-pointer hover:text-[var(--fp-warn)]"
                    >
                      میانگین حرکت{sortArrow('avgMfeR')}
                    </button>
                    <span className="fp-soft">/</span>
                    <button
                      type="button"
                      onClick={() => toggleSort('maxMfeR')}
                      className="cursor-pointer hover:text-[var(--fp-fuchsia)]"
                    >
                      سقف MFE{sortArrow('maxMfeR')}
                    </button>
                  </div>
                </th>
                <th
                  onClick={() => toggleSort('bestExitShortLabel')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  بهترین خروج{sortArrow('bestExitShortLabel')}
                </th>
                <th
                  onClick={() => toggleSort('profitableWeeksPct')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  هفته‌های سودده{sortArrow('profitableWeeksPct')}
                </th>
                <th
                  onClick={() => toggleSort('worstWeekMoney')}
                  className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                >
                  بدترین هفته{sortArrow('worstWeekMoney')}
                </th>
                {showSplits && (
                  <>
                    <th
                      onClick={() => toggleSort('first')}
                      className="text-center cursor-pointer hover:text-[var(--fp-text)]"
                    >
                      ۷۰٪ اول (تعداد · WR · PF){sortArrow('first')}
                    </th>
                    <th
                      onClick={() => toggleSort('last')}
                      className="text-center cursor-pointer hover:text-[var(--fp-text)]"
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
                    className="p-6 text-center fp-soft"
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
                    <td className="text-right font-bold fp-text">
                      <div className="flex items-center justify-end gap-2 flex-wrap">
                        {row.lowSample && (
                          <span className="fp-badge fp-badge-neutral">نمونه کم</span>
                        )}
                        <bdi dir="ltr" className="fp-num text-[12px] fp-text">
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
                    <td dir="ltr" className="text-center fp-num font-semibold fp-text">
                      {row.total}
                    </td>
                    <td dir="ltr" className="text-center fp-num fp-warn">
                      {row.open}
                    </td>
                    <td dir="ltr" className="text-center fp-num fp-text-secondary text-[11px]">
                      <span className="fp-profit font-semibold">{row.wins}</span>
                      {' / '}
                      <span className="fp-loss font-semibold">{row.losses}</span>
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold fp-profit">
                      {formatWinRate(row.winRate)}
                    </td>
                    <td dir="ltr" className="text-center fp-num font-bold fp-accent">
                      {formatPf(row.profitFactor)}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-extrabold ${
                        row.netMoney > 0
                          ? 'fp-profit'
                          : row.netMoney < 0
                          ? 'fp-loss'
                          : 'fp-text-secondary'
                      }`}
                    >
                      {formatWholeDollar(row.netMoney, { signed: true, symbol: currencySymbol })}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-bold ${
                        row.avgR !== null && row.avgR > 0
                          ? 'fp-profit'
                          : row.avgR !== null && row.avgR < 0
                          ? 'fp-loss'
                          : 'fp-muted'
                      }`}
                    >
                      {formatAvgR(row.avgR)}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-[11px] whitespace-nowrap">
                      {row.total === 0 ? (
                        <span className="fp-soft">—</span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <span className="fp-profit font-semibold">{row.tp1Pct ?? 0}%</span>
                          <span className="fp-soft">/</span>
                          <span className="fp-cyan font-semibold">{row.tp2Pct ?? 0}%</span>
                          <span className="fp-soft">/</span>
                          <span className="fp-accent font-semibold">{row.tp3Pct ?? 0}%</span>
                          <span className="fp-soft">/</span>
                          <span className="fp-warn font-semibold">{row.tp4Pct ?? 0}%</span>
                          <span className="fp-soft">/</span>
                          <span className="fp-violet font-semibold">{row.tp5Pct ?? 0}%</span>
                          <span className="fp-soft">/</span>
                          <span className="fp-fuchsia font-bold">{row.tp6Pct ?? 0}%</span>
                        </span>
                      )}
                    </td>
                    <td dir="ltr" className="text-center fp-num text-[11px] whitespace-nowrap">
                      {row.total === 0 ? (
                        <span className="fp-soft">—</span>
                      ) : (
                        <span>
                          <span className="fp-warn font-semibold">
                            Ø {(row.avgMfeR ?? 0).toFixed(2)}R
                          </span>
                          <span className="fp-soft"> · </span>
                          <span className="fp-fuchsia font-bold">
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
                        <span className="fp-soft">—</span>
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
