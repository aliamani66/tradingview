import React from 'react';
import { FlaskConical } from 'lucide-react';
import type { StoredRunSummary } from '../backtest/backtestApi';
import { runIssue } from './patternLab/runIssue';
import { RunPanel, type RunPanelProps } from './patternLab/RunPanel';
import {
  PatternLabWorkspace,
  type PatternLabLiveContext,
} from './patternLab/PatternLabWorkspace';

export interface DashboardPatternLabTabProps {
  readonly runs?: readonly StoredRunSummary[];
  readonly loading?: boolean;
  readonly loadError?: string;
  readonly onChooseRun?: (id: string) => void;
  readonly onOpenBacktest?: () => void;
  readonly runPanelProps?: RunPanelProps;
  readonly liveContext?: PatternLabLiveContext;
}

export const DashboardPatternLabTab: React.FC<DashboardPatternLabTabProps> = ({
  runPanelProps,
  liveContext,
  runs, loading, loadError, onChooseRun, onOpenBacktest,
}) => {
  const choices = (runs ?? []).map(run => ({run,issue:runIssue(run)}))
    .sort((a,b)=>Number(!!a.issue)-Number(!!b.issue) || b.run.createdAtMs-a.run.createdAtMs);
  return (
    <section
      dir="rtl"
      data-testid="pattern-lab-tab"
      className="fp-card p-5 space-y-3"
    >
      <div className="flex items-center gap-2.5">
        <FlaskConical className="w-5 h-5 fp-violet shrink-0" />
        <div className="min-w-0">
          <h2 className="text-[15px] font-extrabold fp-text">
            کشف الگو و ساخت سبد
          </h2>
          <p className="text-[12px] fp-muted mt-0.5">
            {liveContext ? '۸۰٪ نخست برای پژوهش است. ۲۰٪ پایانی فقط با درخواست ارزیابی خوانده می‌شود.' : 'وضعیت اولیه: آمادهٔ اتصال منبع بک‌تست تکمیل‌شده و پروفایل پژوهش.'}
          </p>
        </div>
      </div>

      {runs && onChooseRun ? <section className="fp-subcard p-3 space-y-2 text-xs">
        <h3 className="font-bold">انتخاب بک‌تست برای کشف الگو</h3>
        {loading && <p role="status">در حال بارگذاری داده‌ها…</p>}
        {loadError && <p role="alert" className="text-amber-500">{loadError}</p>}
        {!loading && !choices.length && !loadError && <p>هنوز بک‌تستی ذخیره نشده است.</p>}
        {choices.length > 0 && <p className="fp-muted">
          {liveContext?.isRunSource ? 'برای دیدن الگوها «کشف و ساخت خودکار سبد» را بزنید.' :
            'یک اجرا را انتخاب کنید. منبع دادهٔ داشبورد هم به همین بک‌تست تغییر می‌کند.'}
        </p>}
        <div className="max-h-52 overflow-auto space-y-1">
          {choices.map(({run,issue})=>{
            const active=run.id===liveContext?.runId;
            return <div key={run.id} className="flex flex-wrap items-center gap-3 p-2 fp-card">
              <strong dir="ltr">{run.symbol}</strong>
              <bdi dir="ltr">{fmtDate(run.fromMs)} → {fmtDate(run.toMs)}</bdi>
              <span>{run.tradesCount.toLocaleString('fa-IR')} فرصت</span>
              <span className="fp-muted">{Math.round((run.toMs-run.fromMs)/86400000)} روز</span>
              <span className="ms-auto">{issue || (active ? 'انتخاب شده' : 'سابقهٔ کافی')}</span>
              {!issue && !active && <button type="button" disabled={loading}
                className="px-3 py-1.5 rounded bg-violet-600 text-white font-bold"
                onClick={()=>onChooseRun(run.id)}>انتخاب {run.symbol}</button>}
            </div>;
          })}
        </div>
        {!loading && !choices.some(c=>!c.issue) && onOpenBacktest &&
          <button type="button" className="fp-btn-secondary" onClick={onOpenBacktest}>رفتن به بک‌تست عمیق</button>}
      </section> : <div className="fp-subcard p-3.5 text-[12px] fp-text-secondary leading-7">
        این بخش مستقل از «آزمون اعتبارسنجی»، «اسکن حقیقت‌سنج و ستاپ‌یاب» و «سبد استراتژی و فیلتر دستی» است و در ورود هیچ تحلیلی را به‌صورت خودکار اجرا نمی‌کند.
      </div>}

      {runPanelProps ? <RunPanel {...runPanelProps} /> : null}
      {liveContext && (!runs || liveContext.isRunSource) ? <PatternLabWorkspace key={liveContext.runId} ctx={liveContext} /> : null}
    </section>
  );
};

function fmtDate(ms:number) {
  return Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString().slice(0,10) : '—';
}
