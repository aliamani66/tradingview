import React from 'react';
import { GitBranch } from 'lucide-react';
import { PeriodBreakdownRow } from './analyticsEngine';
import { formatWholeDollar } from './dashboardFormat';

export interface ChainAnalyticsData {
  byAnchorIpTf: PeriodBreakdownRow[];
  byFractalAlignment: PeriodBreakdownRow[];
  bySwapGeneration: PeriodBreakdownRow[];
  byFractalChain: PeriodBreakdownRow[];
  byCausalChain: PeriodBreakdownRow[];
}

export interface DashboardChainsTabProps {
  chainAnalytics: ChainAnalyticsData;
}

/**
 * 3D Structural Chains & Node Passports Lab tab.
 */
export const DashboardChainsTab: React.FC<DashboardChainsTabProps> = ({
  chainAnalytics,
}) => {
  const summaryCards = [
    {
      title: '۱. عملکرد بر اساس پیوت مستقل تایم بالا (Anchor IP)',
      rows: chainAnalytics.byAnchorIpTf,
    },
    {
      title: '۲. وضعیت هم‌جهتی تودرتو با گره تایم بالا (HTF ⊃ LTF)',
      rows: chainAnalytics.byFractalAlignment,
    },
    {
      title: '۳. عملکرد به تفکیک نسل سواپ (Swap Generation)',
      rows: chainAnalytics.bySwapGeneration,
    },
  ];

  const detailCards = [
    {
      title: 'جدول دقیق زنجیره‌های تودرتوی مولتی‌تایم‌فریم (Fractal MTF Chains)',
      rows: chainAnalytics.byFractalChain,
    },
    {
      title: 'جدول دقیق زنجیره‌های علّی و تبارشناسی سواپ (Causal & Swap Chains)',
      rows: chainAnalytics.byCausalChain,
    },
  ];

  return (
    <div className="space-y-4">
      <div
        style={{ borderRightColor: 'var(--fp-cyan)' }}
        className="fp-card p-4 space-y-1.5 border-r-2"
      >
        <h2 className="text-[14.5px] font-bold fp-cyan flex items-center gap-2">
          <GitBranch className="w-4 h-4 shrink-0" />
          <span>آزمایشگاه ۳ بُعدی زنجیره‌ها و شناسنامه گره‌ها (Node Passports)</span>
        </h2>
        <p className="text-[11.5px] fp-muted">
          عملکرد معاملات به تفکیک <b className="fp-text">۱. مرجع پیوت مستقل تایم بالا</b> (مانند{' '}
          <bdi dir="ltr" className="fp-num">LS ➔ H4</bdi> یا{' '}
          <bdi dir="ltr" className="fp-num">Origin ⬅ H1</bdi>)،{' '}
          <b className="fp-text">۲. زنجیره تودرتوی مولتی‌تایم‌فریم</b> (
          <bdi dir="ltr" className="fp-num">H4 ⊃ H1 ⊃ M5</bdi>) و{' '}
          <b className="fp-text">۳. زنجیره علّی و نسل سواپ</b> (
          <bdi dir="ltr" className="fp-num">G0 / G1 / G2</bdi>).
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {summaryCards.map((card) => (
          <div key={card.title} className="fp-card p-4 space-y-2.5">
            <h3 className="text-[13px] font-bold fp-accent">{card.title}</h3>
            <div className="fp-table-wrap max-h-[260px] overflow-y-auto">
              <table className="fp-table">
                <thead>
                  <tr>
                    <th className="text-right">دسته ساختاری</th>
                    <th className="text-center">تعداد</th>
                    <th className="text-center">وین‌ریت</th>
                    <th className="text-center">PF</th>
                    <th className="text-center">سود خالص</th>
                  </tr>
                </thead>
                <tbody>
                  {card.rows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-4 text-center fp-soft">
                        داده‌ای در این بازه ثبت نشده است
                      </td>
                    </tr>
                  ) : (
                    card.rows.map((r) => (
                      <tr key={r.periodKey}>
                        <td className="font-semibold fp-text">{r.label}</td>
                        <td dir="ltr" className="text-center fp-num fp-text">
                          {r.trades}
                          {r.openTrades > 0 && (
                            <span className="fp-warn text-[10px] font-normal" title="معاملات باز؛ در تعداد و نسبت‌ها شمرده نمی‌شوند">
                              {' '}+{r.openTrades} باز
                            </span>
                          )}
                        </td>
                        <td dir="ltr" className="text-center fp-num fp-profit font-bold">
                          {r.winRate}%
                        </td>
                        <td dir="ltr" className="text-center fp-num fp-accent">
                          {r.profitFactor}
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
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {detailCards.map((card) => (
          <div key={card.title} className="fp-card p-4 space-y-2.5">
            <h3 className="text-[13px] font-bold fp-warn">{card.title}</h3>
            <div className="fp-table-wrap max-h-[320px] overflow-y-auto">
              <table className="fp-table">
                <thead>
                  <tr>
                    <th className="text-right">مسیر زنجیره</th>
                    <th className="text-center">ترید</th>
                    <th className="text-center">وین‌ریت</th>
                    <th className="text-center">PF</th>
                    <th className="text-center">مجموع R</th>
                    <th className="text-center">سود ($)</th>
                  </tr>
                </thead>
                <tbody>
                  {card.rows.map((r) => (
                    <tr key={r.periodKey}>
                      <td dir="ltr" className="text-right fp-num text-[11px] fp-text">
                        {r.label}
                      </td>
                      <td dir="ltr" className="text-center fp-num fp-text">
                        {r.trades}
                        {r.openTrades > 0 && (
                          <span className="fp-warn text-[10px] font-normal" title="معاملات باز؛ در تعداد و نسبت‌ها شمرده نمی‌شوند">
                            {' '}+{r.openTrades} باز
                          </span>
                        )}
                      </td>
                      <td dir="ltr" className="text-center fp-num fp-profit font-bold">
                        {r.winRate}%
                      </td>
                      <td dir="ltr" className="text-center fp-num fp-accent">
                        {r.profitFactor}
                      </td>
                      <td
                        dir="ltr"
                        className={`text-center fp-num font-bold ${
                          r.netR >= 0 ? 'fp-profit' : 'fp-loss'
                        }`}
                      >
                        {r.netR >= 0 ? '+' : ''}{r.netR}R
                      </td>
                      <td
                        dir="ltr"
                        className={`text-center fp-num font-extrabold ${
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
        ))}
      </div>
    </div>
  );
};
