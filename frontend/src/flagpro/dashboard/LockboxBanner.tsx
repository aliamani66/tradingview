import React from 'react';
import { Eye, Lock, Unlock } from 'lucide-react';
import type { LockboxUiReport } from './validationLab';

interface LockboxBannerProps {
  testId: 'validation-lockbox-banner' | 'backtest-lockbox-card';
  activeRunSpanInfo: {
    minTimeMs: number;
    cutoffMs: number;
    maxTimeMs: number;
    devCount: number;
    vaultCount: number;
    purgedCount: number;
  };
  basketRuleCount: number;
  lockboxRevealed: boolean;
  basketModifiedAfterReveal: boolean;
  lockboxReport: LockboxUiReport | null;
  onRevealLockbox?: () => void;
  onPreviewTradesOnChart?: (ids: string[], title: string) => void;
}

export function LockboxBanner({
  testId, activeRunSpanInfo, basketRuleCount, lockboxRevealed, basketModifiedAfterReveal,
  lockboxReport, onRevealLockbox, onPreviewTradesOnChart,
}: LockboxBannerProps) {
  return (
    <div
      data-testid={testId}
      className="fp-card p-3 space-y-2.5 border border-amber-500/40"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <Lock className="w-4 h-4 fp-warn shrink-0" />
          <span className="font-bold fp-warn">
            🔒 ۲۰٪ پایانی بک‌تست قفل و از این تب مخفی است (ارزیابی فعلی فقط روی ۸۰٪ اول)
          </span>
          <span className="text-[11px] fp-muted fp-num">
            ۸۰٪: {new Date(activeRunSpanInfo.minTimeMs).toISOString().slice(0, 10)} →{' '}
            {new Date(Math.max(activeRunSpanInfo.minTimeMs, activeRunSpanInfo.cutoffMs - 1)).toISOString().slice(0, 10)}{' '}
            ({activeRunSpanInfo.devCount}) · ۲۰٪ قفل:{' '}
            {new Date(activeRunSpanInfo.cutoffMs).toISOString().slice(0, 10)} →{' '}
            {new Date(activeRunSpanInfo.maxTimeMs).toISOString().slice(0, 10)}{' '}
            ({activeRunSpanInfo.vaultCount}) · حذف مرزی: {activeRunSpanInfo.purgedCount}
          </span>
        </div>
        {!lockboxRevealed && (
          <button
            type="button"
            disabled={basketRuleCount === 0 || !onRevealLockbox}
            title={
              basketRuleCount === 0
                ? 'ابتدا حداقل یک قانون به سبد انتخاب اضافه کنید'
                : 'اجرای تست نهایی سبد فعلی روی ۲۰٪ پایانی دیده‌نشده'
            }
            onClick={() => onRevealLockbox?.()}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-bold ${
              basketRuleCount === 0
                ? 'fp-well fp-soft cursor-not-allowed opacity-55'
                : 'fp-btn-profit cursor-pointer shadow-sm'
            }`}
          >
            <Unlock className="w-3.5 h-3.5" />
            <span>🔓 باز کردن و تست نهایی سبد فعلی روی ۲۰٪ قفل‌شده</span>
          </button>
        )}
      </div>

      {lockboxRevealed && (
        <div className="space-y-2">
          {basketModifiedAfterReveal && (
            <div className="fp-callout-warn rounded-lg px-3 py-1.5 text-[11.5px] fp-warn font-bold">
              ⚠️ سبد پس از دیدن صندوق ۲۰٪ تغییر داده شده است — تغییر سبد بعد از دیدن نتیجهٔ نهایی دوباره سوگیری ایجاد می‌کند.
            </div>
          )}
          {lockboxReport && (
            <div className="fp-well rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-3 text-[11.5px]">
              <div className="flex flex-wrap items-center gap-4">
                <span>
                  نتیجهٔ ۲۰٪ قفل‌شده:{' '}
                  <b className="fp-num fp-text">{lockboxReport.evaluatedCount}</b> معامله{' '}
                  <span className="fp-muted fp-num">
                    ({lockboxReport.winsCount} برد / {lockboxReport.lossesCount} باخت)
                  </span>
                </span>
                <span>
                  درصد برد: <b className="fp-num fp-text">{lockboxReport.wrPctText}</b>
                </span>
                <span>
                  PF: <b dir="ltr" className="fp-num fp-accent">{lockboxReport.pfText}</b>
                </span>
                <span>
                  سود خالص:{' '}
                  <b dir="ltr" className={`fp-num ${lockboxReport.isPositive ? 'fp-profit' : 'fp-loss'}`}>
                    {lockboxReport.netDollarsText}
                  </b>
                </span>
                <span>
                  بیشینه افت شناور: <b className="fp-num fp-warn">{lockboxReport.maxDropPctText}</b>
                </span>
                {lockboxReport.monthlyBars.length > 0 && (
                  <div className="flex items-center gap-1">
                    {lockboxReport.monthlyBars.map((bar, idx) => (
                      <span
                        key={idx}
                        title={`${bar.ym}: ${bar.dollarsText} (${bar.count})`}
                        className={`inline-block w-2 h-3 rounded-sm ${
                          bar.state === 'idle'
                            ? 'bg-slate-700/50'
                            : bar.state === 'pos'
                            ? 'bg-emerald-500'
                            : 'bg-rose-500'
                        }`}
                      />
                    ))}
                  </div>
                )}
              </div>
              {onPreviewTradesOnChart && (
                <button
                  type="button"
                  disabled={lockboxReport.matchedIds.length === 0}
                  onClick={() => onPreviewTradesOnChart(lockboxReport.matchedIds, 'صندوق نهایی ۲۰٪')}
                  className="fp-btn-secondary px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer border inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>👁️ دیدن معاملات ۲۰٪ روی چارت</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
