import React from 'react';
import { formatWholeDollar } from '../dashboardFormat';
import type { EvidenceStatus } from './contracts';
import { EVIDENCE_STATUS_LABELS_FA } from './reasons';

export interface PatternTableRow {
  readonly executionKey: string;
  readonly label: string;
  readonly level: 'role' | 'sequence' | 'nesting' | 'combined';
  readonly scope: 'local' | 'shared';
  readonly evidenceStatus: EvidenceStatus | null;
  readonly stageLabel: string;
  readonly trainNetMoney: number;
  readonly oosNetMoney: number | null;
  readonly transferNetMoney: number | null;
  readonly closedCount: number;
  readonly activeWeeks: number;
  readonly primaryReasonFa: string;
  readonly allReasonsFa: readonly string[];
}

export type PatternSortKey = 'trainNetMoney' | 'oosNetMoney' | 'closedCount' | 'label';

/**
 * Pure display-only sort helper. Never mutates input arrays or changes basket/ranking decisions.
 */
export function sortPatternRowsForDisplay(
  rows: readonly PatternTableRow[],
  sortBy: PatternSortKey,
  dir: 'asc' | 'desc'
): PatternTableRow[] {
  const mult = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (sortBy === 'label') {
      return a.label < b.label ? -mult : a.label > b.label ? mult : 0;
    }
    const vA = a[sortBy] ?? Number.NEGATIVE_INFINITY;
    const vB = b[sortBy] ?? Number.NEGATIVE_INFINITY;
    return (vA - vB) * mult;
  });
}

export interface PatternTableProps {
  readonly rows: readonly PatternTableRow[];
  readonly selectedExecutionKey?:string|null;
  readonly onSelectRow?: (executionKey: string) => void;
}

function fmtMoneyOrDash(val: number | null): string {
  if (val === null) return '—';
  if (val < 0 && Math.abs(val) < 1) return 'زیان < ۱$';
  return formatWholeDollar(val);
}

export const PatternTable: React.FC<PatternTableProps> = ({ rows, onSelectRow,selectedExecutionKey }) => {
  const [sort,setSort]=React.useState<{key:PatternSortKey;dir:'asc'|'desc'}|null>(null);
  const [filter,setFilter]=React.useState('all');
  const filtered=filter==='all'?rows:rows.filter(r=>r.evidenceStatus===filter);
  const visible=sort?sortPatternRowsForDisplay(filtered,sort.key,sort.dir):filtered;
  const heading=(key:PatternSortKey,label:string)=><th className="p-2 text-right" aria-sort={sort?.key!==key?'none':sort.dir==='asc'?'ascending':'descending'}>
    <button className="fp-btn-secondary" onClick={()=>setSort({key,dir:sort?.key===key && sort.dir==='desc'?'asc':'desc'})}>
      {label} {sort?.key===key?(sort.dir==='asc'?'↑':'↓'):'↕'}</button></th>;

  if (rows.length === 0) {
    return (
      <div dir="rtl" className="fp-subcard p-4 text-[12px] fp-muted">
        هیچ الگویی برای نمایش ثبت نشده است.
      </div>
    );
  }

  return (
    <div dir="rtl" className="pl-grid-scroll fp-card p-3">
      <div className="flex flex-wrap gap-2 mb-3">
        {Object.entries({all:'همه',verified_in_test:'تأییدشده',promising:'امیدوارکننده',rejected:'ردشده'}).map(([key,label])=>
          <button key={key} aria-pressed={key===filter} className={key===filter?'fp-btn-primary':'fp-btn-secondary'} onClick={()=>setFilter(key)}>{label}</button>)}
      </div>
      <table className="w-full text-[11px] border-collapse">
        <thead>
          <tr className="fp-muted border-b border-white/10">
            {heading('label','الگو')}
            <th className="p-2 text-right">دامنه</th>
            <th className="p-2 text-right">وضعیت</th>
            {heading('trainNetMoney','کشف')}
            {heading('oosNetMoney','آینده')}
            <th className="p-2 text-right">انتقال</th>
            {heading('closedCount','معامله / هفته')}
            <th className="p-2 text-right">علت اصلی</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((r) => (
            <tr
              key={r.executionKey}
              onClick={() => onSelectRow?.(r.executionKey)}
              aria-selected={selectedExecutionKey===r.executionKey}
              tabIndex={0} onKeyDown={e=>{if(e.key==='Enter')onSelectRow?.(r.executionKey)}}
              className={'border-b border-white/5 hover:bg-white/5 cursor-pointer '+(r.executionKey===selectedExecutionKey?'border-r-2 border-violet-500 bg-violet-500/10':'')}
            >
              <td className="p-2 font-bold">{r.label}</td>
              <td className="p-2">{r.scope === 'local' ? 'محلی' : 'مشترک'}</td>
              <td className="p-2">
                <span className={'pl-badge '+(r.evidenceStatus==='verified_in_test'?'fp-profit':r.evidenceStatus==='promising'?'fp-warn':
                  r.evidenceStatus==='fragile'||r.evidenceStatus==='rejected'?'fp-loss':'fp-muted')}>
                  {r.evidenceStatus ? EVIDENCE_STATUS_LABELS_FA[r.evidenceStatus] : 'در حال پردازش'}
                </span>
                <div className="fp-muted">{r.stageLabel}</div>
              </td>
              <td className={'p-2 pl-num '+(r.trainNetMoney==null?'fp-muted':r.trainNetMoney>=0?'fp-profit':'fp-loss')}>{fmtMoneyOrDash(r.trainNetMoney)}</td>
              <td className={'p-2 pl-num '+(r.oosNetMoney==null?'fp-muted':r.oosNetMoney>=0?'fp-profit':'fp-loss')}>{fmtMoneyOrDash(r.oosNetMoney)}</td>
              <td className={'p-2 pl-num '+(r.transferNetMoney==null?'fp-muted':r.transferNetMoney>=0?'fp-profit':'fp-loss')}>{fmtMoneyOrDash(r.transferNetMoney)}</td>
              <td className="p-2 pl-num">
                {r.closedCount} / {r.activeWeeks}
              </td>
              <td className="p-2">{r.primaryReasonFa}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
