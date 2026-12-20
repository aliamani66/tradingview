import React from 'react';
import { formatWholeDollar } from '../dashboardFormat';
import type { FinalVaultEvaluationResult } from './finalEvaluation';
import { EVIDENCE_STATUS_LABELS_FA } from './reasons';

export interface FinalPanelProps {
  readonly result: FinalVaultEvaluationResult;
}

/**
 * Displays separate train vs final 20% vault outcomes so vault losses are never hidden by train gains (PL-39).
 */
export const FinalPanel: React.FC<FinalPanelProps> = ({ result }) => {
  return (
    <section dir="rtl" className="fp-card p-4 space-y-2 text-[12px]">
      <header className="flex items-center justify-between gap-2">
        <h3 className="font-extrabold">ارزیابی جداگانهٔ ۲۰٪ پایانی (صندوق)</h3>
        <span className="text-[11px] font-bold">
          {result.evidenceStatus
            ? EVIDENCE_STATUS_LABELS_FA[result.evidenceStatus]
            : 'نامشخص'}
        </span>
      </header>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px]">
        <div className="fp-subcard border-r-4 border-violet-500/50 p-2">
          <div className="fp-muted">سود آموزش (مجزا)</div>
          <div className={'pl-num font-bold text-base '+(result.trainNetMoney>=0?'fp-profit':'fp-loss')}>{formatWholeDollar(result.trainNetMoney,{signed:true})}</div>
        </div>
        <div className="fp-subcard border-r-4 border-violet-500/50 p-2">
          <div className="fp-muted">سود صندوق (۲۰٪ پایانی)</div>
          <div className={'pl-num font-bold text-base '+(result.vaultNetMoney>=0?'fp-profit':'fp-loss')}>{formatWholeDollar(result.vaultNetMoney,{signed:true})}</div>
        </div>
        <div className="fp-subcard border-r-4 border-violet-500/50 p-2">
          <div className="fp-muted">معامله / هفته</div>
          <div className="pl-num font-bold">
            {result.closedCount} / {result.activeWeeks}
          </div>
        </div>
        <div className="fp-subcard border-r-4 border-violet-500/50 p-2">
          <div className="fp-muted">سابقهٔ قبل از درخواست</div>
          <div className={'pl-badge '+(result.exposurePriorToRequest==='fresh'?'fp-profit':'fp-warn')}>
            {result.exposurePriorToRequest === 'fresh'
              ? 'مشاهده نشده'
              : result.exposurePriorToRequest === 'previously_seen'
              ? 'بازبینی تاریخی'
              : 'نامعلوم'}
          </div>
        </div>
      </div>
    </section>
  );
};
