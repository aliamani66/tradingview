import React from 'react';
import { formatWholeDollar } from '../dashboardFormat';
import type { ForwardDemoSummary } from './forward';

export interface ForwardPanelProps {
  readonly summary: ForwardDemoSummary;
}

export const ForwardPanel: React.FC<ForwardPanelProps> = ({ summary }) => {
  return (
    <section dir="rtl" className="fp-card p-4 space-y-2 text-[12px]">
      <h3 className="font-extrabold">رصد دمو پس از تثبیت نسخه ({summary.versionId})</h3>
      <div>مشاهدهٔ دمو {summary.trades.filter(t=>t.origin==='demo').length} · تاریخچهٔ افزوده {summary.trades.filter(t=>t.origin==='historical_append').length}</div>
      <div className="grid grid-cols-3 gap-2 text-[11px]">
        <div className="fp-subcard p-2">
          <div className="fp-muted">بسته</div>
          <div className="pl-num font-bold">{summary.closedCount}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">باز</div>
          <div className="pl-num font-bold">{summary.openCount}</div>
        </div>
        <div className="fp-subcard p-2">
          <div className="fp-muted">{summary.trades.some(t=>t.origin==='historical_append') ? 'خالص با احتساب تاریخچهٔ افزوده' : 'سود خالص دمو'}</div>
          <div className="pl-num font-bold">{formatWholeDollar(summary.closedNetMoney)}</div>
        </div>
      </div>
    </section>
  );
};
