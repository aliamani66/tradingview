import React, { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import {
  ExitStrategyModel,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
} from '../types';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { DashboardMoneyConfig } from './analyticsEngine';
import { yieldForPaint } from './DashboardLoadingOverlay';
import { formatWholeDollar } from './dashboardFormat';
import { NodeGroupingMode } from './nodeTypeTable';
import { inspectSingleZone, ZoneInspectionBucketRow, ZoneInspectionReport } from './truthAuditEngine';
import { runAnalyticsApi, type RunOverviewParams } from './runAnalyticsApi';

const SL_LABELS: Record<StopLossMode, string> = {
  fixed_pips: 'پیپ ثابت',
  atr_buffer: 'ATR + بافر',
  pure_atr: 'ATR خالص',
  box_percent: 'درصد باکس',
};

export interface NodeInspectorModalProps {
  zoneKey: string;
  grouping: NodeGroupingMode;
  initialSlMode: StopLossMode;
  initialExitModel: ExitStrategyModel;
  pool: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  minTimeMs?: number;
  maxTimeMs?: number;
  excludeH4Plus: boolean;
  onClose: () => void;
  remoteRunId?: string | null;
  remoteCommonParams?: RunOverviewParams | null;
}

function BreakdownSection(props: { title: string; rows: ZoneInspectionBucketRow[] }) {
  return (
    <div className="fp-card p-3 space-y-1.5">
      <div className="text-[11.5px] font-bold fp-accent">{props.title}</div>
      <div className="fp-table-wrap overflow-x-auto">
        <table className="fp-table text-[11px]">
          <thead>
            <tr>
              <th className="text-right">بخش</th>
              <th className="text-center">تعداد</th>
              <th className="text-center">میانگین R</th>
              <th className="text-center">وین‌ریت</th>
              <th className="text-center">ضریب سود</th>
              <th className="text-center">سود دلاری</th>
            </tr>
          </thead>
          <tbody>
            {props.rows.map((r) => (
              <tr key={r.key}>
                <td className="text-right font-medium">
                  <span>{r.label}</span>
                  {r.lowSample && (
                    <span className="fp-warn text-[10px] mr-1.5" title="تعداد کمتر از ۱۵ معامله">
                      ⚠️ نمونه کم
                    </span>
                  )}
                </td>
                <td dir="ltr" className="text-center fp-num">{r.trades}</td>
                <td
                  dir="ltr"
                  className={`text-center fp-num font-bold ${
                    r.meanR > 0 ? 'fp-profit' : r.meanR < 0 ? 'fp-loss' : 'fp-muted'
                  }`}
                >
                  {r.meanR > 0 ? `+${r.meanR.toFixed(2)}R` : `${r.meanR.toFixed(2)}R`}
                </td>
                <td dir="ltr" className="text-center fp-num">{r.winRate.toFixed(1)}%</td>
                <td dir="ltr" className="text-center fp-num">
                  {Number.isFinite(r.profitFactor) ? r.profitFactor.toFixed(2) : '∞'}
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
  );
}

export const NodeInspectorModal: React.FC<NodeInspectorModalProps> = ({
  zoneKey,
  grouping,
  initialSlMode,
  initialExitModel,
  pool,
  moneyCfg,
  minTimeMs,
  maxTimeMs,
  excludeH4Plus,
  onClose,
  remoteRunId = null,
  remoteCommonParams = null,
}) => {
  const [slMode, setSlMode] = useState<StopLossMode>(initialSlMode);
  const [exitModel, setExitModel] = useState<ExitStrategyModel>(initialExitModel);
  const [report, setReport] = useState<ZoneInspectionReport | null>(null);
  const [isInspecting, setIsInspecting] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setIsInspecting(true);
    void (async () => {
      if (remoteRunId && remoteCommonParams) {
        try {
          const computed = await runAnalyticsApi.inspectNodeRemote(remoteRunId, {
            commonParams: { ...remoteCommonParams, moneyCfg, excludeH4Plus },
            zoneKey,
            grouping,
            slMode,
            exitModel,
          });
          if (!cancelled) setReport(computed);
        } catch {
          if (!cancelled) setReport(null);
        } finally {
          if (!cancelled) setIsInspecting(false);
        }
        return;
      }
      await yieldForPaint();
      if (cancelled) return;
      const computed = inspectSingleZone({
        pool,
        zoneKey,
        grouping,
        slMode,
        exitModel,
        moneyCfg,
        minTimeMs,
        maxTimeMs,
        excludeH4Plus,
      });
      if (!cancelled) {
        setReport(computed);
        setIsInspecting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pool, zoneKey, grouping, slMode, exitModel, moneyCfg, minTimeMs, maxTimeMs, excludeH4Plus]);

  const ciLow = report?.overall.ci95[0] ?? Number.NaN;
  const ciHigh = report?.overall.ci95[1] ?? Number.NaN;
  const hasCi = Number.isFinite(ciLow) && Number.isFinite(ciHigh);

  return (
    <div
      dir="rtl"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-[1px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="fp-card w-full max-w-4xl max-h-[90vh] overflow-y-auto p-4 space-y-3 border border-cyan-500/35 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[13px] font-bold fp-cyan">🔍 کالبدشکافی تک‌گره:</span>
            <span dir="ltr" className="fp-num text-[12.5px] font-bold fp-text">
              {zoneKey}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="بستن"
            className="fp-btn p-1 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick SL & Exit switcher */}
        <div className="flex flex-wrap items-center gap-3 fp-card p-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] fp-muted">مدل استاپ:</span>
            {STOP_LOSS_MODES_ORDER.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setSlMode(m)}
                data-active={slMode === m}
                className="fp-btn-secondary px-2 py-0.5 rounded-md text-[10.5px] font-bold cursor-pointer border"
              >
                {SL_LABELS[m]}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] fp-muted">مدل خروج:</span>
            <select
              value={exitModel}
              onChange={(e) => setExitModel(e.target.value as ExitStrategyModel)}
              className="fp-btn-secondary text-[11px] rounded-md cursor-pointer max-w-[260px]"
            >
              {EXIT_STRATEGY_MODELS.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Top overall + H1/H2 + CI95 summary */}
        {isInspecting || !report ? (
          <div className="fp-card p-8 flex flex-col items-center justify-center gap-2.5 text-center">
            <Loader2 className="w-7 h-7 animate-spin text-teal-400" />
            <div className="text-[12.5px] font-bold fp-text">
              در حال کالبدشکافی و محاسبهٔ پایداری دو نیمهٔ سال و بوت‌استرپ...
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {[report.overall, report.half1, report.half2].map((row) => (
                <div key={row.key} className="fp-card p-2.5 space-y-1 text-[11.5px]">
                  <div className="font-bold fp-accent flex items-center justify-between">
                    <span>{row.label}</span>
                    {row.lowSample && <span className="fp-warn text-[10px]">⚠️ نمونه کم</span>}
                  </div>
                  <div className="flex justify-between">
                    <span className="fp-muted">معامله / برد</span>
                    <span dir="ltr" className="fp-num fp-text">
                      {row.trades} ({row.winRate.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="fp-muted">میانگین R / ضریب سود</span>
                    <span dir="ltr" className="fp-num font-bold">
                      {row.meanR >= 0 ? `+${row.meanR.toFixed(2)}R` : `${row.meanR.toFixed(2)}R`} · PF{' '}
                      {Number.isFinite(row.profitFactor) ? row.profitFactor.toFixed(2) : '∞'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="fp-muted">سود خالص</span>
                    <span
                      dir="ltr"
                      className={`fp-num font-bold ${row.netMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}
                    >
                      {formatWholeDollar(row.netMoney, { signed: true })}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="fp-card px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span>
                بازهٔ اطمینان ۹۵٪ هفتگی (CI95):{' '}
                <bdi dir="ltr" className={`fp-num font-bold ${hasCi && ciLow > 0 ? 'fp-profit' : 'fp-warn'}`}>
                  {hasCi ? `[${ciLow.toFixed(2)}R .. ${ciHigh.toFixed(2)}R]` : 'نمونه ناکافی'}
                </bdi>
              </span>
              <span>
                حداکثر افت سرمایه:{' '}
                <bdi dir="ltr" className="fp-num fp-warn font-bold">
                  -{report.overall.maxDdPct.toFixed(1)}%
                </bdi>
              </span>
              {report.overall.openTrades > 0 && (
                <span className="fp-muted">
                  معاملهٔ باز: <bdi dir="ltr" className="fp-num">{report.overall.openTrades}</bdi>
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <BreakdownSection title="هم‌جهت با مادر در برابر خلاف جهت" rows={report.alignments} />
              <BreakdownSection title="تفکیک تایم‌فریم باکس مادر" rows={report.parentTfs} />
              <BreakdownSection title="۴ سشن زمانی UTC" rows={report.sessions} />
              <BreakdownSection title="تفکیک فاصلهٔ استاپ (۳ پله)" rows={report.slBuckets} />
            </div>

            <BreakdownSection title="جدول ماه‌به‌ماه (UTC)" rows={report.months} />

            {report.exitReasons.length > 0 && (
              <div className="fp-card p-3 space-y-1.5">
                <div className="text-[11.5px] font-bold fp-accent">دلایل خروج معاملات</div>
                <div className="flex flex-wrap gap-2">
                  {report.exitReasons.map((er) => (
                    <div key={er.reason} className="fp-btn px-2.5 py-1 rounded-md text-[11px] flex items-center gap-2">
                      <span dir="ltr" className="fp-num font-bold">{er.reason}</span>
                      <span dir="ltr" className="fp-num fp-muted">
                        {er.trades} ({er.pct.toFixed(0)}%)
                      </span>
                      <span
                        dir="ltr"
                        className={`fp-num font-bold ${er.netMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}
                      >
                        {formatWholeDollar(er.netMoney, { signed: true })}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
