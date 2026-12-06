import React from 'react';
import { Crosshair } from 'lucide-react';
import { StopLossMode } from '../types';
import { ReactionTableResult } from './reactionTable';

export interface DashboardReactionTabProps {
  result: ReactionTableResult;
  slMode: StopLossMode;
  onChangeSlMode: (m: StopLossMode) => void;
}

const SL_MODE_LABELS: Record<StopLossMode, string> = {
  fixed_pips: 'پیپ ثابت',
  atr_buffer: 'ATR + بافر',
  pure_atr: 'ATR خالص',
  box_percent: 'درصد باکس',
};

const SL_MODE_COLORS: Record<StopLossMode, string> = {
  fixed_pips: '#f59e0b',
  atr_buffer: '#38bdf8',
  pure_atr: '#a855f4',
  box_percent: '#10b981',
};

/**
 * W-01 — Node reaction-probability table (reach +1R before the stop), independent
 * of exit models. Baseline ≈ 50%; a bucket is only serious if it stays high in the
 * last-30% column. Low-sample buckets are marked, never removed.
 */
export const DashboardReactionTab: React.FC<DashboardReactionTabProps> = ({
  result,
  slMode,
  onChangeSlMode,
}) => {
  const featureIds: string[] = [];
  for (const r of result.rows) if (!featureIds.includes(r.featureId)) featureIds.push(r.featureId);

  return (
    <div className="space-y-4">
      <div
        style={{ borderRightColor: 'var(--fp-cyan)' }}
        className="fp-card p-4 space-y-2 border-r-2"
      >
        <h2 className="text-[14.5px] font-bold fp-cyan flex items-center gap-2">
          <Crosshair className="w-4 h-4 shrink-0" />
          <span>جدول احتمال واکنش گره‌ها (رسیدن به 1R قبل از استاپ)</span>
        </h2>
        <p className="text-[11.5px] fp-muted leading-5">
          مبنا حدود <b className="fp-text">۵۰٪</b> است: رسیدن به 1R قبل از استاپ حتی برای ورود تصادفی
          نزدیک ۵۰٪ است و با اسپرد کمی کمتر (مبنای این اجرا:{' '}
          <bdi dir="ltr" className="fp-num fp-text">{result.overallPct}٪</bdi> از{' '}
          <bdi dir="ltr" className="fp-num">{result.totalSamples}</bdi> معاملهٔ بسته).
          دسته فقط وقتی جدی است که در ستون «٪ در ۳۰٪ آخرِ زمان» هم بالا بماند.
          دسته‌های کم‌نمونه با ⚠️ علامت می‌خورند ولی حذف نمی‌شوند.
        </p>
        <div className="flex flex-wrap gap-1.5 pt-1">
          {(Object.keys(SL_MODE_LABELS) as StopLossMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onChangeSlMode(m)}
              data-active={m === slMode}
              style={
                m === slMode
                  ? { borderColor: SL_MODE_COLORS[m], color: SL_MODE_COLORS[m] }
                  : undefined
              }
              className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer border"
            >
              {SL_MODE_LABELS[m]}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {featureIds.map((fid) => {
          const rows = result.rows.filter((r) => r.featureId === fid);
          const featureLabel = rows[0]?.featureLabel ?? fid;
          return (
            <div key={fid} className="fp-card p-4 space-y-2.5">
              <h3 className="text-[13px] font-bold fp-accent">{featureLabel}</h3>
              <div className="fp-table-wrap max-h-[300px] overflow-y-auto">
                <table className="fp-table">
                  <thead>
                    <tr>
                      <th className="text-right">مقدار</th>
                      <th className="text-center">نمونه</th>
                      <th className="text-center">واکنش</th>
                      <th className="text-center">٪ واکنش</th>
                      <th className="text-center">فاصله از میانگین</th>
                      <th className="text-center">٪ در ۳۰٪ آخر</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.valueKey}>
                        <td className="font-semibold fp-text">
                          {r.valueLabel}
                          {r.lowSample && (
                            <span
                              className="fp-warn text-[10px] font-normal mr-1"
                              title={`نمونهٔ کم (${r.samples} عدد)؛ نتایج این دسته ممکن است شانسی باشد`}
                            >
                              ⚠️
                            </span>
                          )}
                        </td>
                        <td dir="ltr" className="text-center fp-num fp-text">
                          {r.samples}
                        </td>
                        <td dir="ltr" className="text-center fp-num fp-text">
                          {r.reactions}
                        </td>
                        <td dir="ltr" className="text-center fp-num font-bold fp-text">
                          {r.reactionPct}%
                        </td>
                        <td
                          dir="ltr"
                          className={`text-center fp-num font-bold ${
                            r.deltaFromMeanPct >= 0 ? 'fp-profit' : 'fp-loss'
                          }`}
                        >
                          {r.deltaFromMeanPct >= 0 ? '+' : ''}
                          {r.deltaFromMeanPct}
                        </td>
                        <td dir="ltr" className="text-center fp-num fp-accent">
                          {r.recentPct}%
                          <span className="fp-soft text-[10px]"> ({r.recentSamples})</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
