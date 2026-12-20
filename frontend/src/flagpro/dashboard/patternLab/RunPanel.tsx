import React from 'react';
import type { ExposureStatus, RunState } from './contracts';

export interface RunPanelCounts {
  readonly opportunities: number;
  readonly patterns: number;
  readonly tested: number;
  readonly passed: number;
  readonly rejected: number;
}

export interface RunPanelProps {
  readonly filters?: React.ReactNode;
  readonly runName: string;
  readonly coverageLabel: string;
  readonly qualityLabel: string;
  readonly sourceKind: 'completed_backtest' | 'live' | 'invalid';
  readonly sourceBlockedReason?: string | null;
  readonly exposureStatus: ExposureStatus;
  readonly calendarSummary: string;
  readonly costSummary: string;
  readonly hasValidRiskCaps: boolean;
  readonly riskCapsLabel: string;
  readonly runState: RunState;
  readonly steps?:{done:number;total:number};
  readonly progressPct?: number;
  readonly isStale: boolean;
  readonly counts: RunPanelCounts;
  readonly onStart: () => void;
  readonly onCancel: () => void;
  readonly onSaveRiskCaps?: (caps: {
    maxOpenRiskPct: number;
    maxEquityDdPct: number;
  }) => void;
}

const EXPOSURE_LABEL_FA: Readonly<Record<ExposureStatus, string>> = {
  fresh: 'تا اینجا مشاهده‌ای ثبت نشده',
  previously_seen: 'دیده‌شده (بازبینی تاریخی)',
  unknown: 'نامعلوم',
};

const STATE_LABEL_FA: Readonly<Record<RunState, string>> = {
  idle: 'آماده',
  running: 'در حال اجرا',
  completed: 'تکمیل‌شده',
  cancelled: 'لغوشده',
  incomplete: 'ناقص',
  error: 'خطا',
};

export const RunPanel: React.FC<RunPanelProps> = (props) => {
  const {
    runName,
    coverageLabel,
    qualityLabel,
    sourceKind,
    sourceBlockedReason,
    exposureStatus,
    calendarSummary,
    costSummary,
    hasValidRiskCaps,
    riskCapsLabel,
    runState,
    progressPct,
    isStale,
    counts,
    onStart,
    onCancel,
  } = props;

  const disabledReason =
    sourceKind === 'live'
      ? 'در حالت زنده اجرا غیرفعال است؛ بک‌تست تکمیل‌شده انتخاب کنید.'
      : sourceBlockedReason
      ? sourceBlockedReason
      : null;

  const isRunning = runState === 'running';
  const resultCount = (value:number) => runState === 'completed' ? value : '—';
  const startDisabled = isRunning || disabledReason !== null;
  const zeroResult =
    runState === 'completed' &&
    counts.opportunities === 0 &&
    counts.patterns === 0 &&
    counts.passed === 0;

  return (
    <section
      dir="rtl"
      data-testid="pattern-lab-run-panel"
      className="pl-root fp-card p-4 space-y-3"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-extrabold fp-text">{runName}</h3>
          <p className="text-[11px] fp-muted mt-0.5">
            پوشش: <span className="pl-num">{coverageLabel}</span> · کیفیت: {qualityLabel}
          </p>
        </div>
        <div className="flex items-center gap-2 text-[11px]">
          <span className="fp-subcard px-2 py-1">{STATE_LABEL_FA[runState]}</span>
          {isStale && (
            <span className="fp-subcard px-2 py-1 text-amber-500 font-bold">
              قدیمی (نیاز به اجرای جدید)
            </span>
          )}
        </div>
      </header>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px]">
        <div className="fp-subcard p-2">
          <div className="fp-muted">وضعیت صندوق</div>
          <div className={'pl-badge mt-0.5 '+(exposureStatus==='fresh'?'fp-profit':'fp-warn')}>{EXPOSURE_LABEL_FA[exposureStatus]}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">تقویم</div>
          <div className="font-bold mt-0.5">{calendarSummary}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">هزینه</div>
          <div className="font-bold mt-0.5">{costSummary}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">سقف ریسک</div>
          <div className="font-bold mt-0.5">
            {hasValidRiskCaps ? riskCapsLabel : 'ثبت نشده (پیش‌نمایش)'}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-label="کشف و ساخت خودکار سبد"
          disabled={startDisabled}
          onClick={onStart}
          className="fp-btn-primary px-3 py-1.5 rounded text-[12px] font-bold bg-violet-600 text-white disabled:opacity-50"
        >
          کشف و ساخت خودکار سبد
        </button>

        {isRunning && (
          <div className="flex items-center gap-2">
            <progress
              aria-label="پیشرفت کشف و ساخت سبد"
              className="h-2 w-32 accent-violet-600"
              max={100}
              value={progressPct || undefined}
            />
            <span className="pl-num text-[12px]" dir="ltr">
              {props.steps?.total ? <bdi dir="rtl">{props.steps.done} از {props.steps.total} گام · </bdi> : null}
              {progressPct ? progressPct + '%' : 'در حال آماده‌سازی…'}
            </span>
            <button
              type="button"
              aria-label="لغو اجرای کشف الگو"
              onClick={onCancel}
              className="fp-btn-secondary px-3 py-1.5 rounded text-[12px] font-bold border border-red-400 text-red-500"
            >
              لغو
            </button>
          </div>
        )}

        {disabledReason && (
          <span role="alert" className="text-[11px] text-amber-500">
            {disabledReason}
          </span>
        )}
      </div>

      {zeroResult && (
        <div className="fp-subcard p-2.5 text-[12px] fp-muted">
          هیچ نتیجه‌ای در این بازه ثبت نشد.
        </div>
      )}

      <div className="grid grid-cols-5 gap-2 text-center text-[11px]">
        <div className="fp-subcard p-2">
          <div className="fp-muted">فرصت</div>
          <div className="pl-num font-bold">{counts.opportunities}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">الگو</div>
          <div className="pl-num font-bold">{resultCount(counts.patterns)}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">آزمون</div>
          <div className="pl-num font-bold">{resultCount(counts.tested)}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">عبور</div>
          <div className="pl-num font-bold">{resultCount(counts.passed)}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">رد</div>
          <div className="pl-num font-bold">{resultCount(counts.rejected)}</div>
        </div>
      </div>

      <details className="fp-subcard p-2 text-[11px]">
        <summary className="cursor-pointer font-bold">فیلترهای پیشرفته (بدون تغییر خودکار)</summary>
        <p className="fp-muted mt-1">
          با تغییر فیلتر، اجرای تازه لازم است. پیش از تغییر، گزارش فعلی را دانلود کنید.
        </p>
        {props.filters}
      </details>
    </section>
  );
};
