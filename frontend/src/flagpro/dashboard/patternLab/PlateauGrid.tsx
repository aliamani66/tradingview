import {SL_MODE_LABELS_FA} from '../backtestAnalyzer';
import {EXIT_MODEL_SHORT_LABELS} from '../nodeTypeTable';
import React from 'react';
import { formatWholeDollar } from '../dashboardFormat';
import type { ExitStrategyModel } from '../analyticsEngine';
import type { StopLossMode } from '../../types';

export interface PlateauGridDisplayCell {
  readonly executionKey: string;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
  readonly status: 'winner' | 'qualified' | 'rejected' | 'missing_data';
  readonly netMoney: number;
  readonly ci95Low: number | null;
  readonly weakHalfMeanNetR: number | null;
  readonly worstStressMeanNetR: number | null;
  readonly pfLabel: string;
  readonly commonN: number;
  readonly reasonFa: string;
}

export interface PlateauGridProps {
  readonly cells: readonly PlateauGridDisplayCell[];
  readonly winnerKey: string | null;
  readonly runnerUpKey?: string | null;
  readonly decidedByLabel?: string | null;
  readonly onInspectCell?: (executionKey: string) => void;
}

/**
 * Discovery-only 36-cell (SL x Exit) plateau explanation matrix (PL-35A).
 * Clicking any cell inspects details ONLY — never alters the frozen basket or reads the vault.
 */
export const PlateauGrid: React.FC<PlateauGridProps> = ({
  cells,
  winnerKey,
  runnerUpKey,
  decidedByLabel,
  onInspectCell,
}) => {
  return (
    <section dir="rtl" className="fp-card p-3 space-y-2">
      <header className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="font-bold">نقشهٔ رقابت ۳۶ مدل (فقط بخش کشف)</div>
        {winnerKey ? (
          <div className="fp-muted text-[11px]">
            علت برتری: {decidedByLabel ?? '—'}
          </div>
        ) : (
          <div className="text-amber-500 text-[11px] font-bold">
            هیچ مدلی واجد شرایط نشد
          </div>
        )}
      </header>

      <div className="pl-grid-scroll grid grid-cols-2 md:grid-cols-4 gap-2 text-[10px]">
        {cells.map((c) => {
          const isWinner = winnerKey !== null && c.executionKey === winnerKey;
          const isRunner = runnerUpKey !== null && runnerUpKey !== undefined && c.executionKey === runnerUpKey;
          return (
            <div
              key={c.executionKey}
              data-plateau-cell={c.executionKey}
              onClick={() => onInspectCell?.(c.executionKey)}
              role="button" tabIndex={0} onKeyDown={e=>{if(e.key==='Enter')onInspectCell?.(c.executionKey)}}
              className={'fp-subcard p-2 space-y-0.5 cursor-pointer pl-cell pl-'+(isWinner?'winner':isRunner?'runnerUp':c.status)}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="pl-num font-bold">{SL_MODE_LABELS_FA[c.slMode]}</span>
                {isWinner && <span className="font-bold text-emerald-500">برنده</span>}
                {isRunner && <span className="font-bold text-amber-500">رتبه دوم</span>}
              </div>
              <div className="pl-num fp-muted">{EXIT_MODEL_SHORT_LABELS[c.exitModel]}</div>
              <div className={'pl-num '+(c.netMoney>=0?'fp-profit':'fp-loss')}>
                {c.status === 'missing_data' ? 'محاسبه نشده' : formatWholeDollar(c.netMoney)} · PF {c.pfLabel}
              </div>
              <div className="pl-num fp-muted">
                n={c.commonN} · CI95={c.ci95Low !== null ? c.ci95Low.toFixed(2) : '—'}
              </div>
              <div className="fp-muted">{c.reasonFa}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
