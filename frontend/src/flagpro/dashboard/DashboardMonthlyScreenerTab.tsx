import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Eye,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Unlock,
} from 'lucide-react';
import { DashboardLoadingOverlay, useDashboardBusy, yieldForPaint } from './DashboardLoadingOverlay';
import {
  runMonthlyScreenerWorkerTask,
  ValidationTaskCancelledError,
} from './validationWorkerClient';
import { runAnalyticsApi, type RunOverviewParams } from './runAnalyticsApi';
import { ExitStrategyModel, SimulatedTradeSetup, StopLossMode, ZoneFilterRule } from '../types';
import { upsertRuleSortedBySpecificity } from '../engine/subChainMotifEngine';
import { SL_MODE_SHORT_LABELS_FA } from '../ui/zoneLockSummary';
import { DashboardMoneyConfig, MonthlyCell } from './analyticsEngine';
import { formatWholeDollar } from './dashboardFormat';
import {
  buildAutoMonthlyScreenerConfig,
  evaluateMonthlyScreenerVault,
  MONTHLY_SCREENER_TRACK_LABELS_FA,
  MONTHLY_SCREENER_TRACKS_ORDER,
  MonthlyScreenerConfig,
  MonthlyScreenerExitScope,
  MonthlyScreenerFunnel,
  MonthlyScreenerGrouping,
  MonthlyScreenerResult,
  MonthlyScreenerRow,
  MonthlyScreenerTrack,
  MonthlyScreenerVaultReport,
  prepareMonthlyScreenerSplit,
  resolveMonthlyScreenerTracks,
} from './monthlyConsistentScreener';
import { EXIT_MODEL_SHORT_LABELS } from './nodeTypeTable';
import { checkVaultExposure, recordVaultExposure } from './patternLab/exposure';
import type { StorageLike } from './patternLab/session';
import { useTableSort } from './tableSort';

export interface DashboardMonthlyScreenerTabProps {
  rawPool: SimulatedTradeSetup[];
  minTimeMs?: number;
  maxTimeMs?: number;
  moneyCfg: DashboardMoneyConfig;
  excludeH4Plus: boolean;
  symbol: string;
  runId: string;
  sourceMarket: string;
  storage?: StorageLike | null;
  cachedResult?: MonthlyScreenerResult | null;
  onSaveResult?: (result: MonthlyScreenerResult | null) => void;
  cachedVaultReport?: MonthlyScreenerVaultReport | null;
  onSaveVaultReport?: (report: MonthlyScreenerVaultReport | null) => void;
  cachedSelectedIds?: string[];
  onSaveSelectedIds?: (ids: string[]) => void;
  cachedVaultRevealed?: boolean;
  onSaveVaultRevealed?: (revealed: boolean) => void;
  cachedModifiedAfterReveal?: boolean;
  onSaveModifiedAfterReveal?: (modified: boolean) => void;
  onAddRulesToBasket: (rules: ZoneFilterRule[]) => void;
  onPreviewTradesOnChart: (
    tradeIds: string[],
    sourceLabel?: string,
    slMode?: StopLossMode,
    exitModel?: ExitStrategyModel
  ) => void;
  onExposure?: () => void;
  remoteRunId?: string | null;
  remoteCommonParams?: RunOverviewParams | null;
}

type ReportViewFilter = 'all' | MonthlyScreenerTrack;
type RowKindFilter = 'all' | 'base_zone' | 'chain_setup';

const TRACK_CARD_META: Record<
  MonthlyScreenerTrack,
  {
    testId: string;
    title: (minWr: number) => string;
    subtitle: string;
    accentClass: string;
    isHighWr: boolean;
  }
> = {
  rr_1to2: {
    testId: 'ms-high-wr-card',
    title: (minWr) => `🎯 گزارش ۱:۲ — وین‌ریت بالا (WR ≥ ${minWr}٪)`,
    subtitle: 'ستاپ‌هایی که روی تارگت ۱:۲ (و پله‌ای‌های کوتاه در حالت ترکیبی) وین‌ریت بالای آستانه و سوددهی ماه‌به‌ماه دارند.',
    accentClass: 'text-emerald-300',
    isHighWr: true,
  },
  rr_1to3: {
    testId: 'ms-track-rr_1to3',
    title: () => '📈 گزارش ۱:۳ — تعادل ریوارد و تداوم',
    subtitle: 'ستاپ‌هایی که روی تارگت ۱:۳ بدون کف اجباری ۵۰٪ وین‌ریت، ماه‌به‌ماه سودده و مقاوم در برابر حذف بهترین معامله‌اند.',
    accentClass: 'text-teal-300',
    isHighWr: false,
  },
  rr_1to4: {
    testId: 'ms-track-rr_1to4',
    title: () => '⚡ گزارش ۱:۴ — ریوارد میانه رو به بالا',
    subtitle: 'ستاپ‌هایی که روی تارگت ۱:۴ ماه‌به‌ماه سودده و مقاوم در برابر تک‌شانس هستند.',
    accentClass: 'text-cyan-300',
    isHighWr: false,
  },
  rr_1to6: {
    testId: 'ms-high-rr-card',
    title: () => '🚀 گزارش ۱:۶ — پرتاب‌گر ریوارد بالا (حتی با WR زیر ۵۰٪)',
    subtitle: 'ستاپ‌هایی که حتی با وین‌ریت زیر ۵۰٪، به‌دلیل پرتاب موج‌های بزرگ، روی تارگت ۱:۶ ماه‌به‌ماه سود می‌دهند.',
    accentClass: 'text-sky-300',
    isHighWr: false,
  },
  rr_1to10: {
    testId: 'ms-track-rr_1to10',
    title: () => '🌌 گزارش ۱:۱۰ — شکار موج‌های فوق‌عمیق',
    subtitle: 'ستاپ‌هایی که روی تارگت ۱:۱۰ ماه‌به‌ماه سودده و بدون وابستگی به یک معاملهٔ شانس‌محور هستند.',
    accentClass: 'text-indigo-300',
    isHighWr: false,
  },
};

function WeeklySummary({ row }: { row: MonthlyScreenerRow }) {
  if (!row.totalWeeks) return null;
  const loss = Math.max(0, row.activeWeeks - row.profitableWeeks);
  const none = Math.max(0, row.totalWeeks - row.activeWeeks);
  const pctTitle =
    row.activeWeeks > 0
      ? `هفتهٔ مثبت ${Math.round((row.profitableWeeks / row.activeWeeks) * 100)}٪ از هفته‌های فعال`
      : 'بدون هفتهٔ فعال';
  return (
    <div className="text-[10.5px] mt-1 whitespace-nowrap" aria-label="آمار هفتگی" title={pctTitle}>
      هفته‌ها: <span className="text-emerald-400 font-bold">{row.profitableWeeks}</span> مثبت ·{' '}
      <span className="text-rose-400 font-bold">{loss}</span> منفی ·{' '}
      <span className="text-slate-400 font-bold">{none}</span> بی‌معامله{' '}
      <span className="fp-text-muted">(از {row.totalWeeks} هفته)</span>
    </div>
  );
}

function formatDateFa(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  try {
    return new Date(ms).toISOString().slice(0, 10);
  } catch {
    return '—';
  }
}

function rowSortValue(r: MonthlyScreenerRow, key: string): number | string {
  switch (key) {
    case 'kind':
      return r.kind === 'chain_setup' ? 1 : 0;
    case 'titleFa':
      return r.titleFa;
    case 'trades':
      return r.trades;
    case 'winRate':
      return r.winRate;
    case 'profitFactor':
      return Number.isFinite(r.profitFactor) ? r.profitFactor : 999;
    case 'netMoney':
      return r.netMoney;
    case 'avgR':
      return r.avgR;
    case 'profitableMonthsPct':
      return r.profitableMonthsPct;
    case 'score':
    default:
      return r.score;
  }
}

function MonthlyStrip({ cells }: { cells: MonthlyCell[] }) {
  if (cells.length === 0) return <span className="text-[11px] fp-text-muted">—</span>;
  const visible = cells.length > 24 ? cells.slice(cells.length - 24) : cells;
  return (
    <div className="flex flex-wrap gap-1 max-w-[260px]" aria-label="نوار ماه‌به‌ماه">
      {visible.map((c) => {
        let intensity = 'empty';
        let cls = 'bg-slate-700/35 text-slate-400 border border-slate-600/40';
        if (c.state === 'profit') {
          if (c.trades >= 6) {
            intensity = 'profit-high';
            cls = 'bg-emerald-500 text-slate-950 border border-emerald-200 font-extrabold shadow-sm';
          } else if (c.trades >= 3) {
            intensity = 'profit-mid';
            cls = 'bg-emerald-500/55 text-white border border-emerald-300/70 font-bold';
          } else {
            intensity = 'profit-low';
            cls = 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 font-semibold';
          }
        } else if (c.state === 'loss_or_flat') {
          if (c.trades >= 6) {
            intensity = 'loss-high';
            cls = 'bg-rose-500 text-white border border-rose-200 font-extrabold shadow-sm';
          } else if (c.trades >= 3) {
            intensity = 'loss-mid';
            cls = 'bg-rose-500/55 text-white border border-rose-300/70 font-bold';
          } else {
            intensity = 'loss-low';
            cls = 'bg-rose-500/20 text-rose-200 border border-rose-400/35 font-semibold';
          }
        }
        const netText = c.trades === 0 ? 'بدون معامله' : formatWholeDollar(c.netMoney, { signed: true });
        const title =
          c.trades === 0
            ? `${c.monthKey}: بدون معامله`
            : `${c.monthKey}: ${netText} (${c.trades} معامله)`;
        return (
          <span
            key={c.monthKey}
            data-testid="ms-month-cell"
            data-month={c.monthKey}
            data-intensity={intensity}
            title={title}
            className={`min-w-[20px] h-[20px] px-1 rounded text-[10px] leading-none inline-flex items-center justify-center relative group select-none ${cls}`}
          >
            {c.trades === 0 ? '·' : c.trades}
            <span className="pointer-events-none hidden group-hover:flex flex-col items-center z-30 absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 whitespace-nowrap rounded-md bg-[#0f131d] border border-[#363c4e] px-2 py-1 text-[10.5px] text-white shadow-xl">
              <span className="font-semibold">{c.monthKey}</span>
              <span>{c.trades === 0 ? 'بدون معامله' : `${c.trades} معامله · ${netText}`}</span>
            </span>
          </span>
        );
      })}
    </div>
  );
}

function FunnelEmptyCard({
  title,
  funnel,
  minHighWrPct,
  isHighWr,
}: {
  title: string;
  funnel: MonthlyScreenerFunnel;
  minHighWrPct: number;
  isHighWr: boolean;
}) {
  return (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 space-y-2">
      <div className="text-sm font-bold text-amber-300">قیف حذف — {title} (۰ خروجی)</div>
      <div className="text-xs fp-text-secondary">
        از مجموع <span className="font-bold text-white">{funnel.totalCandidates}</span> کاندید (
        {funnel.baseCandidates} تک‌ناحیه + {funnel.chainCandidates} زنجیره/والد تودرتو)، هیچ موردی
        تمام شروط ماه‌به‌ماه را هم‌زمان پاس نکرد:
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs pt-1">
        <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
          <div className="fp-text-muted">حداقل معامله</div>
          <div className="font-bold text-white">{funnel.failedMinTrades}</div>
        </div>
        <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
          <div className="fp-text-muted">حداقل ماه فعال</div>
          <div className="font-bold text-white">{funnel.failedActiveMonths}</div>
        </div>
        <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
          <div className="fp-text-muted">درصد ماه مثبت</div>
          <div className="font-bold text-white">{funnel.failedMonthlyPct}</div>
        </div>
        {isHighWr && (
          <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
            <div className="fp-text-muted">شرط WR ≥ {minHighWrPct}٪</div>
            <div className="font-bold text-white">{funnel.failedWinRate}</div>
          </div>
        )}
        <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
          <div className="fp-text-muted">سپر ضدشانس / جهش</div>
          <div className="font-bold text-white">{funnel.failedAntiLuck}</div>
        </div>
      </div>
    </div>
  );
}

function ScreenerReportTableCard({
  testId,
  title,
  subtitle,
  rows,
  funnel,
  selectedSet,
  onToggleRow,
  onToggleAll,
  onPreviewRow,
  minHighWrPct,
  isHighWr,
  accentClass,
}: {
  testId: string;
  title: string;
  subtitle: string;
  rows: MonthlyScreenerRow[];
  funnel: MonthlyScreenerFunnel;
  selectedSet: Set<string>;
  onToggleRow: (id: string) => void;
  onToggleAll: (ids: string[], nextChecked: boolean) => void;
  onPreviewRow: (row: MonthlyScreenerRow) => void;
  minHighWrPct: number;
  isHighWr: boolean;
  accentClass: string;
}) {
  const { sortedRows, toggleSort, arrow } = useTableSort(
    rows,
    rowSortValue,
    'winRate',
    true
  );
  const allIds = rows.map((r) => r.id);
  const allSelected = allIds.length > 0 && allIds.every((id) => selectedSet.has(id));

  return (
    <div data-testid={testId} className="fp-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className={`text-sm font-bold ${accentClass}`}>{title}</h3>
          <p className="text-[11px] fp-text-muted mt-0.5">{subtitle}</p>
        </div>
        <span className="text-xs px-2 py-0.5 rounded bg-[#1e222d] border border-[#2a2e39] fp-text-secondary">
          {rows.length} نتیجه
        </span>
      </div>

      {rows.length === 0 ? (
        <FunnelEmptyCard
          title={title}
          funnel={funnel}
          minHighWrPct={minHighWrPct}
          isHighWr={isHighWr}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#2a2e39] fp-text-muted text-right">
                <th className="py-2 px-2 w-8">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={(e) => onToggleAll(allIds, e.target.checked)}
                    aria-label="انتخاب همهٔ ردیف‌های این جدول"
                  />
                </th>
                <th className="py-2 px-2 cursor-pointer" onClick={() => toggleSort('kind')}>
                  نوع{arrow('kind')}
                </th>
                <th className="py-2 px-2 cursor-pointer" onClick={() => toggleSort('titleFa')}>
                  عنوان و جهش نسبت به گره خام{arrow('titleFa')}
                </th>
                <th className="py-2 px-2">SL / Exit</th>
                <th className="py-2 px-2 cursor-pointer" onClick={() => toggleSort('trades')}>
                  معامله{arrow('trades')}
                </th>
                <th className="py-2 px-2 cursor-pointer" onClick={() => toggleSort('winRate')}>
                  WR{arrow('winRate')}
                </th>
                <th className="py-2 px-2 cursor-pointer" onClick={() => toggleSort('profitFactor')}>
                  PF{arrow('profitFactor')}
                </th>
                <th className="py-2 px-2 cursor-pointer" onClick={() => toggleSort('avgR')}>
                  میانگین R{arrow('avgR')}
                </th>
                <th className="py-2 px-2 cursor-pointer" onClick={() => toggleSort('netMoney')}>
                  سود خالص ۸۰٪{arrow('netMoney')}
                </th>
                <th
                  className="py-2 px-2 cursor-pointer"
                  onClick={() => toggleSort('profitableMonthsPct')}
                >
                  <div>ماه‌های مثبت{arrow('profitableMonthsPct')}</div>
                  <div className="text-[9.5px] font-normal fp-text-muted whitespace-nowrap">
                    شدت رنگ: ۱-۲ کم‌رنگ · ۳-۵ متوسط · ۶+ پررنگ
                  </div>
                </th>
                <th className="py-2 px-2">پیش‌نمایش</th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((row) => {
                const checked = selectedSet.has(row.id);
                return (
                  <tr
                    key={row.id}
                    className={`border-b border-[#2a2e39]/60 hover:bg-[#1e222d]/60 ${
                      checked ? 'bg-sky-500/10' : ''
                    }`}
                  >
                    <td className="py-2 px-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggleRow(row.id)}
                        aria-label={`انتخاب ${row.titleFa}`}
                      />
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      {row.kind === 'chain_setup' ? (
                        <span className="inline-block px-2 py-0.5 rounded bg-violet-500/20 border border-violet-500/40 text-violet-200 text-[10px] font-semibold">
                          زنجیره / والد تودرتو
                        </span>
                      ) : (
                        <span className="inline-block px-2 py-0.5 rounded bg-slate-500/20 border border-slate-500/40 text-slate-200 text-[10px]">
                          تک‌ناحیه
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-2">
                      <div className="font-semibold text-white">{row.titleFa}</div>
                      {row.kind === 'chain_setup' && row.upliftSummaryFa && (
                        <div className="text-[10.5px] text-emerald-300 mt-0.5">
                          {row.upliftSummaryFa}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      <div className="text-[10.5px] text-sky-200">
                        {SL_MODE_SHORT_LABELS_FA[row.slMode] ?? row.slMode}
                      </div>
                      <div className="text-[10.5px] fp-text-secondary">
                        {EXIT_MODEL_SHORT_LABELS[row.exitModel] ?? row.exitModel}
                      </div>
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap">{row.trades}</td>
                    <td
                      className={`py-2 px-2 whitespace-nowrap font-bold ${
                        isHighWr
                          ? 'text-emerald-300'
                          : row.winRate >= 50
                          ? 'text-emerald-300'
                          : 'text-amber-200'
                      }`}
                    >
                      {row.winRate.toFixed(1)}٪
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap font-semibold">
                      {Number.isFinite(row.profitFactor) ? row.profitFactor.toFixed(2) : '∞'}
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      {row.avgR >= 0 ? `+${row.avgR.toFixed(2)}R` : `${row.avgR.toFixed(2)}R`}
                    </td>
                    <td
                      className={`py-2 px-2 whitespace-nowrap font-bold ${
                        row.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                      }`}
                    >
                      {formatWholeDollar(row.netMoney, { signed: true })}
                    </td>
                    <td className="py-2 px-2">
                      <div className="text-[11px] font-semibold whitespace-nowrap mb-1">
                        {row.profitableMonths} از {row.activeMonths} ماه (
                        {Math.round(row.profitableMonthsPct)}٪)
                      </div>
                      <MonthlyStrip cells={row.monthlyCells} />
                      <WeeklySummary row={row} />
                    </td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onPreviewRow(row)}
                        className="fp-btn px-2 py-1 text-[10.5px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        روی چارت (۸۰٪)
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function DashboardMonthlyScreenerTab({
  rawPool,
  minTimeMs,
  maxTimeMs,
  moneyCfg,
  excludeH4Plus,
  symbol,
  runId,
  sourceMarket,
  storage,
  cachedResult = null,
  onSaveResult,
  cachedVaultReport = null,
  onSaveVaultReport,
  cachedSelectedIds,
  onSaveSelectedIds,
  cachedVaultRevealed = false,
  onSaveVaultRevealed,
  cachedModifiedAfterReveal = false,
  onSaveModifiedAfterReveal,
  onAddRulesToBasket,
  onPreviewTradesOnChart,
  onExposure,
  remoteRunId = null,
  remoteCommonParams = null,
}: DashboardMonthlyScreenerTabProps) {
  const effectiveStorage: StorageLike | null = useMemo(() => {
    if (storage !== undefined) return storage;
    try {
      return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
      return null;
    }
  }, [storage]);

  const effectiveMinMs = useMemo(() => {
    if (minTimeMs && minTimeMs > 0) return minTimeMs;
    if (rawPool.length === 0) return 0;
    return rawPool.reduce((acc, s) => Math.min(acc, s.entryTimeMs), rawPool[0].entryTimeMs);
  }, [minTimeMs, rawPool]);

  const effectiveMaxMs = useMemo(() => {
    if (maxTimeMs && maxTimeMs > 0) return maxTimeMs;
    if (rawPool.length === 0) return 0;
    return rawPool.reduce((acc, s) => Math.max(acc, s.entryTimeMs), rawPool[0].entryTimeMs);
  }, [maxTimeMs, rawPool]);

  const [vaultMonths, setVaultMonths] = useState<number>(2);

  const split = useMemo(
    () =>
      prepareMonthlyScreenerSplit({
        rawPool,
        minTimeMs: effectiveMinMs,
        maxTimeMs: effectiveMaxMs,
        excludeH4Plus,
        vaultMonths,
      }),
    [rawPool, effectiveMinMs, effectiveMaxMs, excludeH4Plus, vaultMonths]
  );

  const autoConfig = useMemo(
    () =>
      buildAutoMonthlyScreenerConfig({
        minTimeMs: effectiveMinMs,
        cutoffMs: split.cutoffMs,
      }),
    [effectiveMinMs, split.cutoffMs]
  );

  const busy = useDashboardBusy();
  const mountedRef = useRef(true);
  const cancelScanRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelScanRef.current?.();
      cancelScanRef.current = null;
    };
  }, []);

  const [config, setConfig] = useState<MonthlyScreenerConfig>(() => ({
    ...autoConfig,
    ...cachedResult?.config,
  }));
  const [hasUserEditedConfig, setHasUserEditedConfig] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [localResult, setLocalResult] = useState<MonthlyScreenerResult | null>(cachedResult);
  const [localVaultReport, setLocalVaultReport] = useState<MonthlyScreenerVaultReport | null>(
    cachedVaultReport
  );
  const [localSelectedIds, setLocalSelectedIds] = useState<string[]>(cachedSelectedIds ?? []);
  const [localVaultRevealed, setLocalVaultRevealed] = useState<boolean>(cachedVaultRevealed);
  const [localModifiedAfterReveal, setLocalModifiedAfterReveal] = useState<boolean>(
    cachedModifiedAfterReveal
  );
  const [viewFilter, setViewFilter] = useState<ReportViewFilter>('all');
  const [kindFilter, setKindFilter] = useState<RowKindFilter>('all');
  const [exposureBump, setExposureBump] = useState(0);

  const result = onSaveResult ? cachedResult : localResult;
  const vaultReport = onSaveVaultReport ? cachedVaultReport : localVaultReport;
  const selectedIds = onSaveSelectedIds ? (cachedSelectedIds ?? []) : localSelectedIds;
  const vaultRevealed = onSaveVaultRevealed ? cachedVaultRevealed : localVaultRevealed;
  const modifiedAfterReveal = onSaveModifiedAfterReveal
    ? cachedModifiedAfterReveal
    : localModifiedAfterReveal;

  const updateConfig = (updater: (prev: MonthlyScreenerConfig) => MonthlyScreenerConfig) => {
    setHasUserEditedConfig(true);
    setConfig(updater);
  };

  useEffect(() => {
    if (result || hasUserEditedConfig) return;
    setConfig((prev) =>
      prev.minProfitableMonthsPct === autoConfig.minProfitableMonthsPct &&
      prev.minActiveMonths === autoConfig.minActiveMonths &&
      (prev.minTradesPerMonth ?? 1) === (autoConfig.minTradesPerMonth ?? 1) &&
      prev.minTrainTrades === autoConfig.minTrainTrades &&
      prev.grouping === autoConfig.grouping &&
      prev.includeChains === autoConfig.includeChains &&
      prev.exitSearchScope === autoConfig.exitSearchScope &&
      prev.minHighWrPct === autoConfig.minHighWrPct &&
      prev.side === autoConfig.side
        ? prev
        : autoConfig
    );
  }, [autoConfig, result, hasUserEditedConfig]);

  const setResultSafe = (r: MonthlyScreenerResult | null) => {
    setLocalResult(r);
    onSaveResult?.(r);
  };
  const setVaultReportSafe = (r: MonthlyScreenerVaultReport | null) => {
    setLocalVaultReport(r);
    onSaveVaultReport?.(r);
  };
  const setSelectedIdsSafe = (ids: string[]) => {
    setLocalSelectedIds(ids);
    onSaveSelectedIds?.(ids);
  };
  const setVaultRevealedSafe = (v: boolean) => {
    setLocalVaultRevealed(v);
    onSaveVaultRevealed?.(v);
  };
  const setModifiedAfterRevealSafe = (v: boolean) => {
    setLocalModifiedAfterReveal(v);
    onSaveModifiedAfterReveal?.(v);
  };

  const exposureInfo = useMemo(
    () =>
      checkVaultExposure({
        storage: effectiveStorage,
        sourceMarket,
        symbol,
        rangeStartMs: split.cutoffMs,
        rangeEndMs: (effectiveMaxMs || split.cutoffMs) + 1,
      }),
    [effectiveStorage, sourceMarket, symbol, split.cutoffMs, effectiveMaxMs, exposureBump]
  );

  const resolvedTracks = useMemo(
    () => (result ? resolveMonthlyScreenerTracks(result) : null),
    [result]
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allResultRows = useMemo(
    () =>
      resolvedTracks
        ? MONTHLY_SCREENER_TRACKS_ORDER.flatMap((t) => resolvedTracks[t].rows)
        : [],
    [resolvedTracks]
  );
  const selectedRows = useMemo(
    () => allResultRows.filter((r) => selectedSet.has(r.id)),
    [allResultRows, selectedSet]
  );
  const selectedCountsByTrack = useMemo(() => {
    const counts = {} as Record<MonthlyScreenerTrack, number>;
    for (const t of MONTHLY_SCREENER_TRACKS_ORDER) {
      counts[t] = selectedRows.filter((r) => r.track === t).length;
    }
    return counts;
  }, [selectedRows]);

  const filteredRowsByTrack = useMemo(() => {
    const out = {} as Record<MonthlyScreenerTrack, MonthlyScreenerRow[]>;
    for (const t of MONTHLY_SCREENER_TRACKS_ORDER) {
      const rows = resolvedTracks?.[t].rows ?? [];
      out[t] = kindFilter === 'all' ? rows : rows.filter((r) => r.kind === kindFilter);
    }
    return out;
  }, [resolvedTracks, kindFilter]);

  const handleRunScan = async () => {
    if (isScanning || isUnlocking) return;
    const busyId = 'monthly_screener_scan';
    setScanError(null);
    setIsScanning(true);
    busy.beginBusy({
      id: busyId,
      titleFa: 'در حال اسکن ماه‌به‌ماه نواحی و زنجیره‌ها در ۸۰٪ اول...',
      detailFa: 'آماده‌سازی کاندیدها...',
      pct: 2,
      onCancel: () => {
        cancelScanRef.current?.();
      },
    });
    try {
      const nextRes =
        remoteRunId && remoteCommonParams
          ? (
              await runAnalyticsApi.runAndPollResearchJob<{
                kind: 'monthly_screener';
                result: MonthlyScreenerResult;
              }>(
                remoteRunId,
                {
                  kind: 'monthly_screener',
                  commonParams: { ...remoteCommonParams, moneyCfg, excludeH4Plus },
                  monthlyScreener: { config, vaultMonths },
                },
                {
                  onProgress: (pct, detailFa) => {
                    if (mountedRef.current) {
                      busy.updateBusy(busyId, { pct, detailFa });
                    }
                  },
                  registerCancel: (cancelFn) => {
                    cancelScanRef.current = cancelFn;
                  },
                }
              )
            ).result
          : await runMonthlyScreenerWorkerTask(
              {
                devPool: split.devPool,
                minTimeMs: effectiveMinMs,
                cutoffMs: split.cutoffMs,
                config,
                moneyCfg,
              },
              {
                onProgress: (pct, detailFa) => {
                  if (mountedRef.current) {
                    busy.updateBusy(busyId, { pct, detailFa });
                  }
                },
                registerCancel: (cancelFn) => {
                  cancelScanRef.current = cancelFn;
                },
              }
            );
      if (!mountedRef.current) return;
      setResultSafe(nextRes);
      setSelectedIdsSafe([]);
      if (vaultRevealed) {
        setModifiedAfterRevealSafe(true);
      }
    } catch (err) {
      const cancelled =
        err instanceof ValidationTaskCancelledError ||
        (err instanceof Error && err.message === 'JOB_CANCELLED');
      if (!cancelled && mountedRef.current) {
        setScanError(err instanceof Error ? err.message : 'خطای نامشخص در اسکن ماه‌به‌ماه');
      }
    } finally {
      cancelScanRef.current = null;
      busy.endBusy(busyId);
      if (mountedRef.current) {
        setIsScanning(false);
      }
    }
  };

  const handleToggleRow = (id: string) => {
    const next = selectedSet.has(id)
      ? selectedIds.filter((x) => x !== id)
      : [...selectedIds, id];
    setSelectedIdsSafe(next);
    if (vaultRevealed) {
      setModifiedAfterRevealSafe(true);
    }
  };

  const handleToggleAll = (ids: string[], nextChecked: boolean) => {
    const idSet = new Set(ids);
    const base = selectedIds.filter((x) => !idSet.has(x));
    const next = nextChecked ? [...base, ...ids] : base;
    setSelectedIdsSafe(next);
    if (vaultRevealed) {
      setModifiedAfterRevealSafe(true);
    }
  };

  const handleUnlockVault = async () => {
    if (selectedRows.length === 0 || isScanning || isUnlocking) return;
    const busyId = 'monthly_screener_vault';
    setIsUnlocking(true);
    busy.beginBusy({
      id: busyId,
      titleFa: 'در حال آزمون نهایی سبد انتخابی روی ۲۰٪ پایانی...',
      detailFa: 'ارزیابی قوانین و محاسبهٔ کارنامهٔ ماه‌به‌ماه...',
    });
    try {
      await yieldForPaint();
      if (!mountedRef.current) return;
      recordVaultExposure({
        storage: effectiveStorage,
        entry: {
          sourceMarket,
          symbol,
          runId,
          rangeStartMs: split.cutoffMs,
          rangeEndMs: (effectiveMaxMs || split.cutoffMs) + 1,
          reason: 'final_evaluation',
          recordedAtMs: Date.now(),
          versionId: null,
        },
      });
      setExposureBump((n) => n + 1);
      onExposure?.();

      const report =
        remoteRunId && remoteCommonParams
          ? await runAnalyticsApi.evaluateMonthlyScreenerVaultRemote(remoteRunId, {
              commonParams: { ...remoteCommonParams, moneyCfg, excludeH4Plus },
              selectedRows,
              vaultMonths,
            })
          : evaluateMonthlyScreenerVault({
              selectedRows,
              vaultPool: split.vaultPool,
              cutoffMs: split.cutoffMs,
              maxTimeMs: effectiveMaxMs || split.cutoffMs,
              moneyCfg,
              devTradesCount: split.devPool.length,
              purgedBoundaryCount: split.purgedBoundaryCount,
            });
      if (!mountedRef.current) return;
      setVaultReportSafe(report);
      setVaultRevealedSafe(true);
      setModifiedAfterRevealSafe(false);
    } finally {
      busy.endBusy(busyId);
      if (mountedRef.current) {
        setIsUnlocking(false);
      }
    }
  };

  const handleAddSelectedToBasket = () => {
    if (selectedRows.length === 0) return;
    const sorted = [...selectedRows].sort((a, b) => b.score - a.score);
    let ordered: ZoneFilterRule[] = [];
    for (const row of sorted) {
      ordered = upsertRuleSortedBySpecificity(ordered, row.rule);
    }
    onAddRulesToBasket(ordered);
  };

  return (
    <div dir="rtl" className="space-y-4">
      {!busy.hasProvider && <DashboardLoadingOverlay task={busy.standaloneTask} />}
      {scanError && (
        <div className="rounded-lg border border-rose-500/50 bg-rose-500/15 p-3 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>خطا در اسکن ماه‌به‌ماه: {scanError}</span>
        </div>
      )}
      {/* Status strip: 80% dev vs 20% hidden vault */}
      <div className="fp-card p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 font-bold text-white">
          <Calendar className="w-4 h-4 fp-profit" />
          <span>غربال‌گر ماهانه نواحی و زنجیره‌ها (۸۰/۲۰)</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 fp-text-secondary">
          <span>
            <strong className="text-sky-300">۸۰٪ اول (کشف):</strong>{' '}
            {formatDateFa(effectiveMinMs)} تا {formatDateFa(split.cutoffMs)} (
            <strong className="text-white">{split.devPool.length}</strong> معامله)
          </span>
          <span>
            <strong className="text-amber-300">۲۰٪ پایانی (مخفی):</strong>{' '}
            {formatDateFa(split.cutoffMs)} تا {formatDateFa(effectiveMaxMs)} (
            <strong className="text-white">{split.vaultPool.length}</strong> معامله)
          </span>
          <span>
            حذف مرزی ضدنشت: <strong className="text-white">{split.purgedBoundaryCount}</strong>
          </span>
        </div>
      </div>

      {/* Section 1: Compact control bar */}
      <div className="fp-card p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="fp-text-muted">دسته‌بندی گره‌ها:</span>
            {(
              [
                ['core_role', 'نقش اصلی ضدِ خردشدگی (پیشنهادی)'],
                ['tf_role_family', 'ترکیب نقش‌ها'],
                ['exact', 'نام دقیق'],
              ] as Array<[MonthlyScreenerGrouping, string]>
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => updateConfig((c) => ({ ...c, grouping: val }))}
                className={`px-2.5 py-1 rounded border text-[11px] cursor-pointer ${
                  config.grouping === val
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-bold'
                    : 'bg-[#131722] border-[#2a2e39] fp-text-secondary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.includeChains}
              onChange={(e) => updateConfig((c) => ({ ...c, includeChains: e.target.checked }))}
            />
            <span className="font-semibold text-violet-200">
              شامل زنجیره‌ها و والدهای تودرتو (HTF ⊃ LTF)
            </span>
          </label>

          <label className="inline-flex items-center gap-1.5">
            <span className="fp-text-muted">تست نهایی (چند ماه آخر):</span>
            <input
              type="number"
              min={0}
              max={24}
              value={vaultMonths}
              onChange={(e) => setVaultMonths(Math.max(0, Math.min(24, Number(e.target.value) || 0)))}
              className="w-14 px-1.5 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-white text-center"
            />
            <span className="fp-text-muted text-[11px]">
              {vaultMonths === 0 ? '(کل دیتا)' : 'ماه'}
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="fp-text-muted">ماه‌های مثبت:</span>
            {(
              [
                [100, '۱۰۰٪ ماه‌های فعال'],
                [80, '≥ ۸۰٪'],
                [70, '≥ ۷۰٪'],
                [60, '≥ ۶۰٪'],
              ] as Array<[number, string]>
            ).map(([pct, label]) => (
              <button
                key={pct}
                type="button"
                onClick={() => updateConfig((c) => ({ ...c, minProfitableMonthsPct: pct }))}
                className={`px-2 py-1 rounded border text-[11px] cursor-pointer ${
                  config.minProfitableMonthsPct === pct
                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 font-bold'
                    : 'bg-[#131722] border-[#2a2e39] fp-text-secondary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="fp-text-muted">دامنهٔ مدل خروج:</span>
            {(
              [
                ['pure_rr', 'خالص ۱:۲ و ۱:۶ (پیشنهادی)'],
                ['with_partials', 'شامل خروج‌های پله‌ای'],
                ['fixed_current', 'مدل ثابت فعلی داشبورد'],
              ] as Array<[MonthlyScreenerExitScope, string]>
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => updateConfig((c) => ({ ...c, exitSearchScope: val }))}
                className={`px-2 py-1 rounded border text-[11px] cursor-pointer ${
                  config.exitSearchScope === val
                    ? 'bg-violet-500/20 border-violet-400 text-violet-200 font-bold'
                    : 'bg-[#131722] border-[#2a2e39] fp-text-secondary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs pt-1 border-t border-[#2a2e39]/70">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5">
              <span className="fp-text-muted">کف وین‌ریت ۱:۲ (٪)</span>
              <input
                type="number"
                min={1}
                max={100}
                value={config.minHighWrPct}
                onChange={(e) =>
                  updateConfig((c) => ({
                    ...c,
                    minHighWrPct: Math.max(1, Math.min(100, Number(e.target.value) || 50)),
                  }))
                }
                className="w-14 px-1.5 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-white"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="fp-text-muted">حداقل ماه فعال</span>
              <input
                type="number"
                min={1}
                max={60}
                value={config.minActiveMonths}
                onChange={(e) =>
                  updateConfig((c) => ({
                    ...c,
                    minActiveMonths: Math.max(1, Number(e.target.value) || 1),
                  }))
                }
                className="w-14 px-1.5 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-white"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="fp-text-muted">حداقل معامله در ماه</span>
              <input
                type="number"
                min={1}
                max={100}
                value={config.minTradesPerMonth ?? 1}
                onChange={(e) =>
                  updateConfig((c) => ({
                    ...c,
                    minTradesPerMonth: Math.max(1, Number(e.target.value) || 1),
                  }))
                }
                className="w-14 px-1.5 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-white"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="fp-text-muted">حداقل معامله در ۸۰٪</span>
              <input
                type="number"
                min={1}
                max={500}
                value={config.minTrainTrades}
                onChange={(e) =>
                  updateConfig((c) => ({
                    ...c,
                    minTrainTrades: Math.max(1, Number(e.target.value) || 1),
                  }))
                }
                className="w-16 px-1.5 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-white"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="fp-text-muted">جهت</span>
              <select
                value={config.side}
                onChange={(e) =>
                  updateConfig((c) => ({ ...c, side: e.target.value as MonthlyScreenerConfig['side'] }))
                }
                className="px-2 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-white"
              >
                <option value="ALL">همه</option>
                <option value="BUY">خرید</option>
                <option value="SELL">فروش</option>
              </select>
            </label>
            <button
              type="button"
              disabled={isScanning || isUnlocking}
              onClick={() => {
                setHasUserEditedConfig(false);
                setConfig(autoConfig);
              }}
              className="fp-btn px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <RefreshCw className="w-3 h-3" />
              تنظیم خودکار
            </button>
          </div>

          <button
            type="button"
            disabled={isScanning || isUnlocking}
            onClick={() => void handleRunScan()}
            className="fp-btn-primary px-4 py-1.5 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isScanning ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                در حال اسکن...
              </>
            ) : (
              <>
                <Search className="w-3.5 h-3.5" />
                اسکن ماه‌به‌ماه نواحی و زنجیره‌ها در ۸۰٪ اول
              </>
            )}
          </button>
        </div>
      </div>

      {/* Section 2: Separated 5-target reports (1:2, 1:3, 1:4, 1:6, 1:10) */}
      {result && resolvedTracks && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', `همه (۵ گزارش) (${allResultRows.length})`],
                  [
                    'rr_1to2',
                    `۱:۲ (WR ≥ ${result.config.minHighWrPct}٪) (${resolvedTracks.rr_1to2.rows.length})`,
                  ],
                  ['rr_1to3', `۱:۳ (${resolvedTracks.rr_1to3.rows.length})`],
                  ['rr_1to4', `۱:۴ (${resolvedTracks.rr_1to4.rows.length})`],
                  ['rr_1to6', `۱:۶ (${resolvedTracks.rr_1to6.rows.length})`],
                  ['rr_1to10', `۱:۱۰ (${resolvedTracks.rr_1to10.rows.length})`],
                ] as Array<[ReportViewFilter, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setViewFilter(val)}
                  className={`px-2.5 py-1 rounded border text-[11px] cursor-pointer ${
                    viewFilter === val
                      ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-bold'
                      : 'bg-[#131722] border-[#2a2e39] fp-text-secondary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', 'همه (ناحیه + زنجیره)'],
                  ['base_zone', 'فقط تک‌ناحیه'],
                  ['chain_setup', 'فقط زنجیره‌ها'],
                ] as Array<[RowKindFilter, string]>
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setKindFilter(val)}
                  className={`px-2 py-1 rounded border text-[11px] cursor-pointer ${
                    kindFilter === val
                      ? 'bg-violet-500/20 border-violet-400 text-violet-200 font-bold'
                      : 'bg-[#131722] border-[#2a2e39] fp-text-secondary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {MONTHLY_SCREENER_TRACKS_ORDER.filter(
            (track) => viewFilter === 'all' || viewFilter === track
          ).map((track) => {
            const meta = TRACK_CARD_META[track];
            return (
              <ScreenerReportTableCard
                key={track}
                testId={meta.testId}
                title={meta.title(result.config.minHighWrPct)}
                subtitle={meta.subtitle}
                rows={filteredRowsByTrack[track]}
                funnel={resolvedTracks[track].funnel}
                selectedSet={selectedSet}
                onToggleRow={handleToggleRow}
                onToggleAll={handleToggleAll}
                onPreviewRow={(row) =>
                  onPreviewTradesOnChart(
                    row.matchedDevTradeIds,
                    row.titleFa,
                    row.slMode,
                    row.exitModel
                  )
                }
                minHighWrPct={result.config.minHighWrPct}
                isHighWr={meta.isHighWr}
                accentClass={meta.accentClass}
              />
            );
          })}
        </div>
      )}

      {/* Section 3: Unified 20% vault unlock & basket send */}
      <div className="fp-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
              {vaultRevealed ? (
                <Unlock className="w-4 h-4 text-amber-300" />
              ) : (
                <Lock className="w-4 h-4 text-emerald-300" />
              )}
              <span>آزمون نهایی ۲۰٪ قفل‌شده و ارسال به سبد استراتژی</span>
              <span
                className={`text-[10.5px] px-2 py-0.5 rounded border ${
                  exposureInfo.status === 'fresh'
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : exposureInfo.status === 'previously_seen'
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    : 'bg-slate-500/15 border-slate-500/40 text-slate-300'
                }`}
              >
                {exposureInfo.status === 'fresh'
                  ? 'مشاهده‌نشده و بکر'
                  : exposureInfo.status === 'previously_seen'
                  ? 'قبلاً مشاهده‌شده'
                  : 'وضعیت مشاهده نامشخص'}
              </span>
            </div>
            <div className="text-xs fp-text-secondary">
              {MONTHLY_SCREENER_TRACKS_ORDER.filter((t) => selectedCountsByTrack[t] > 0)
                .map((t) => `${selectedCountsByTrack[t]} مورد از ${MONTHLY_SCREENER_TRACK_LABELS_FA[t]}`)
                .join(' + ') || 'هیچ ردیفی انتخاب نشده'}{' '}
              (مجموع {selectedRows.length})
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={selectedRows.length === 0 || isScanning || isUnlocking}
              onClick={() => void handleUnlockVault()}
              className="fp-btn px-3 py-1.5 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed border border-amber-500/40 text-amber-200"
            >
              {isUnlocking ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  در حال آزمون ۲۰٪...
                </>
              ) : (
                <>
                  <Unlock className="w-3.5 h-3.5" />
                  قفل‌گشایی و تست سبد انتخابی روی ۲۰٪ پایانی (دیده‌نشده)
                </>
              )}
            </button>
            <button
              type="button"
              disabled={selectedRows.length === 0}
              onClick={handleAddSelectedToBasket}
              className="fp-btn-primary px-3 py-1.5 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Plus className="w-3.5 h-3.5" />
              افزودن انتخابی‌ها به سبد استراتژی و چارت زنده ({selectedRows.length})
            </button>
          </div>
        </div>

        {vaultRevealed && modifiedAfterReveal && (
          <div className="rounded-lg border border-amber-500/50 bg-amber-500/15 p-3 text-xs text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              ⚠️ نتیجهٔ ۲۰٪ پایانی قبلاً دیده شده است — تغییر انتخاب‌ها پس از دیدن آزمون نهایی باعث
              سوگیری انتخاب می‌شود.
            </span>
          </div>
        )}

        {vaultRevealed && vaultReport && vaultReport.summary && (
          <div className="space-y-3 pt-2 border-t border-[#2a2e39]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-bold text-white">کارنامهٔ نهایی در ۲۰٪ پایانی</div>
              <button
                type="button"
                onClick={() =>
                  onPreviewTradesOnChart(
                    vaultReport.summary!.matchedIds,
                    'صندوق نهایی ۲۰٪ (غربال‌گر ماهانه)'
                  )
                }
                className="fp-btn px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                دیدن معاملات ۲۰٪ روی چارت
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
              <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
                <div className="fp-text-muted">سود خالص ۲۰٪</div>
                <div
                  className={`text-sm font-bold ${
                    vaultReport.summary.isPositive ? 'fp-profit' : 'fp-loss'
                  }`}
                >
                  {vaultReport.summary.netDollarsText}
                </div>
              </div>
              <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
                <div className="fp-text-muted">تعداد معامله</div>
                <div className="text-sm font-bold text-white">
                  {vaultReport.summary.evaluatedCount}
                </div>
              </div>
              <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
                <div className="fp-text-muted">برد / باخت</div>
                <div className="text-sm font-bold text-white">
                  {vaultReport.summary.winsCount} / {vaultReport.summary.lossesCount}
                </div>
              </div>
              <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
                <div className="fp-text-muted">وین‌ریت</div>
                <div className="text-sm font-bold text-white">{vaultReport.summary.wrPctText}</div>
              </div>
              <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
                <div className="fp-text-muted">پروفیت فکتور</div>
                <div className="text-sm font-bold text-white">{vaultReport.summary.pfText}</div>
              </div>
              <div className="rounded bg-[#131722] border border-[#2a2e39] p-2">
                <div className="fp-text-muted">افت شناور</div>
                <div className="text-sm font-bold text-white">
                  {vaultReport.summary.maxDropPctText}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs fp-text-secondary">
              {MONTHLY_SCREENER_TRACKS_ORDER.map((track) => {
                const trackSum =
                  vaultReport.perTrackVaultSummary?.[track] ??
                  (track === 'rr_1to2'
                    ? vaultReport.highWrVaultSummary
                    : track === 'rr_1to6'
                    ? vaultReport.highRrVaultSummary
                    : null);
                if (!trackSum) return null;
                return (
                  <span key={track}>
                    سهم ردیف‌های {MONTHLY_SCREENER_TRACK_LABELS_FA[track]}:{' '}
                    <strong className="text-white">{trackSum.netDollarsText}</strong> (
                    {trackSum.evaluatedCount} معامله)
                  </span>
                );
              })}
            </div>

            <div className="flex flex-wrap gap-1" aria-label="نوار ماه‌به‌ماه ۲۰٪">
              {vaultReport.summary.monthlyBars.map((b) => (
                <span
                  key={b.ym}
                  title={`${b.ym}: ${b.dollarsText} (${b.count} معامله)`}
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                    b.state === 'pos'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : b.state === 'neg'
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      : 'bg-slate-600/20 text-slate-300 border border-slate-500/30'
                  }`}
                >
                  {b.ym}: {b.dollarsText} ({b.count})
                </span>
              ))}
            </div>

            {vaultReport.perRowVault.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#2a2e39] fp-text-muted text-right">
                      <th className="py-1.5 px-2">دسته</th>
                      <th className="py-1.5 px-2">عنوان</th>
                      <th className="py-1.5 px-2">SL / Exit</th>
                      <th className="py-1.5 px-2">معامله</th>
                      <th className="py-1.5 px-2">WR</th>
                      <th className="py-1.5 px-2">PF</th>
                      <th className="py-1.5 px-2">ماه‌های مثبت</th>
                      <th className="py-1.5 px-2">سود ۲۰٪</th>
                    </tr>
                  </thead>
                  <tbody>
                    {vaultReport.perRowVault.map((pr) => (
                      <tr key={pr.rowId} className="border-b border-[#2a2e39]/50">
                        <td className="py-1.5 px-2 whitespace-nowrap">
                          {MONTHLY_SCREENER_TRACK_LABELS_FA[pr.track] ?? pr.track}
                        </td>
                        <td className="py-1.5 px-2 font-semibold text-white">{pr.titleFa}</td>
                        <td className="py-1.5 px-2 whitespace-nowrap fp-text-secondary">
                          {SL_MODE_SHORT_LABELS_FA[pr.slMode] ?? pr.slMode} /{' '}
                          {EXIT_MODEL_SHORT_LABELS[pr.exitModel] ?? pr.exitModel}
                        </td>
                        <td className="py-1.5 px-2">{pr.trades}</td>
                        <td className="py-1.5 px-2">{pr.winRate.toFixed(1)}٪</td>
                        <td className="py-1.5 px-2">
                          {Number.isFinite(pr.profitFactor) ? pr.profitFactor.toFixed(2) : '∞'}
                        </td>
                        <td className="py-1.5 px-2">
                          <div className="whitespace-nowrap">{pr.monthlyText}</div>
                          {pr.monthlyCells && pr.monthlyCells.length > 0 && (
                            <div className="mt-1">
                              <MonthlyStrip cells={pr.monthlyCells} />
                            </div>
                          )}
                        </td>
                        <td
                          className={`py-1.5 px-2 font-bold whitespace-nowrap ${
                            pr.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                          }`}
                        >
                          {pr.netDollarsText}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
