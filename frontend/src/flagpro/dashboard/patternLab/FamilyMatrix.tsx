import React from 'react';
import { formatWholeDollar } from '../dashboardFormat';
import type { EvidenceStatus } from './contracts';
import { EVIDENCE_STATUS_LABELS_FA } from './reasons';

export interface FamilyMatrixCell {
  readonly status: EvidenceStatus | 'not_testable';
  readonly count: number;
  readonly netMoney: number;
}

export interface FamilyMatrixRow {
  readonly executionKey: string;
  readonly label: string;
  readonly cells: Readonly<Record<string, FamilyMatrixCell>>;
}

export interface FamilyMatrixProps {
  readonly families: readonly string[];
  readonly rows: readonly FamilyMatrixRow[];
}

export const FamilyMatrix: React.FC<FamilyMatrixProps> = ({ families, rows }) => {
  return (
    <div dir="rtl" className="pl-grid-scroll fp-card p-3">
      <h4 className="text-[12px] font-bold mb-2">ماتریس انتقال به خانواده‌های حذف‌شده (تجمیع نشود)</h4>
      <table className="w-full text-[11px] border-collapse">
        <thead>
          <tr className="fp-muted border-b border-white/10">
            <th className="p-2 text-right">قانون</th>
            {families.map((fam) => (
              <th key={fam} className="p-2 text-center pl-num">
                {fam}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.executionKey} className="border-b border-white/5">
              <td className="p-2 font-bold">{row.label}</td>
              {families.map((fam) => {
                const cell = row.cells[fam];
                if (!cell) {
                  return (
                    <td key={fam} className="p-2 text-center fp-muted">
                      —
                    </td>
                  );
                }
                return (
                  <td key={fam} className="p-2 text-center">
                    <div className="font-bold">
                      {cell.status === 'not_testable'
                        ? 'قابل آزمون نبود'
                        : EVIDENCE_STATUS_LABELS_FA[cell.status]}
                    </div>
                    <div className={'pl-num font-bold '+(cell.netMoney>=0?'fp-profit':'fp-loss')}>
                      {cell.count} | {formatWholeDollar(cell.netMoney)}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
