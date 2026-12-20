import React from 'react';
import { formatWholeDollar } from '../dashboardFormat';
import type { ImmutableBasketVersion, ResearchDraftState } from './researchDraft';

export interface BasketPanelProps {
  readonly source: ImmutableBasketVersion;
  readonly draft?: ResearchDraftState | null;
  readonly previewOnly: boolean;
}

export const BasketPanel: React.FC<BasketPanelProps> = ({
  source,
  draft,
  previewOnly,
}) => {
  return (
    <section dir="rtl" className="fp-card p-4 space-y-2 text-[12px]">
      <header className="flex items-center justify-between gap-2">
        <h3 className="font-extrabold">سبد اصلی متعادل</h3>
        {previewOnly && (
          <span className="pl-badge fp-warn">پیش‌نمایش (سقف ریسک نامعلوم)</span>
        )}
      </header>

      <div className="fp-subcard border-r-4 border-violet-500/50 p-2.5 text-[11px] space-y-1">
        <div>
          سود خالص کشف: <span className={'pl-num font-bold text-base '+(source.netMoney>=0?'fp-profit':'fp-loss')}>{formatWholeDollar(source.netMoney,{signed:true})}</span> · افت:{' '}
          <span className="pl-num font-bold">{formatWholeDollar(source.maxDdMoney)}</span>
        </div>
        <div>
          تعداد قوانین ثابت: <span className="pl-num font-bold">{source.executionKeys.length}</span>
        </div>
      </div>

      {draft && draft.isModifiedDraft && (
        <details className="fp-subcard border-r-4 border-violet-500/50 p-2.5 text-[11px]" open>
          <summary className="font-bold cursor-pointer">
            کپی پژوهشی تغییرکرده (بدون برچسب مستقل نسخهٔ اصلی)
          </summary>
          <div className="mt-1 fp-muted">
            سیاست: {draft.policy} · تعداد قوانین: <span className="pl-num">{draft.executionKeys.length}</span> · امضا:{' '}
            <span className="pl-num">{draft.signature}</span>
          </div>
        </details>
      )}
    </section>
  );
};
