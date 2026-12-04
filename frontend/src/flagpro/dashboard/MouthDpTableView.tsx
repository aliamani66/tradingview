import React, { useCallback } from 'react';
import { GitCommitHorizontal } from 'lucide-react';
import { MouthDpGroup, MouthDpRow } from './mouthDpTable';
import { formatWholeDollar } from './dashboardFormat';
import { useTableSort } from './tableSort';

export interface MouthDpTableViewProps {
  rows: MouthDpRow[];
  currencySymbol?: string;
}

const GROUP_LABELS_FA: Record<MouthDpGroup, string> = {
  mouth: 'دهانه (Mouth)',
  not_mouth: 'غیردهانه',
  mouth_with_break: 'دهانه هم‌جهت شکست',
  mouth_against_break: 'دهانه خلاف شکست',
  dp: 'گره شکست (DP)',
  not_dp: 'غیر DP',
};

function formatWinRate(v: number | null): string {
  return v === null ? '—' : `${v.toFixed(1)}%`;
}

function formatPf(v: number | null): string {
  return v === null ? '—' : v.toFixed(2);
}

export const MouthDpTableView: React.FC<MouthDpTableViewProps> = ({
  rows,
  currencySymbol = '$',
}) => {
  const getVal = useCallback((row: MouthDpRow, key: string) => {
    switch (key) {
      case 'group':
        return GROUP_LABELS_FA[row.group];
      case 'parentTfTag':
        return row.parentTfTag || 'همه تایم‌ها';
      case 'total':
        return row.total;
      case 'open':
        return row.open;
      case 'winRate':
        return row.winRate;
      case 'profitFactor':
        return row.profitFactor;
      case 'netMoney':
        return row.netMoney;
      default:
        return null;
    }
  }, []);

  const { sortedRows, toggleSort, arrow } = useTableSort(rows, getVal);

  return (
    <div className="fp-card p-4 space-y-3">
      <div>
        <h3 className="text-[14px] font-bold fp-warn flex items-center gap-2">
          <GitCommitHorizontal className="w-4 h-4 shrink-0" />
          <span>مقایسه دهانه (Mouth) و گره شکست (DP) به تفکیک تایم‌فریم والد</span>
        </h3>
        <p className="text-[11.5px] fp-muted mt-0.5">
          مقایسه مستقیم عملکرد گره‌های دهانه (هم‌جهت و خلاف جهت شکست) و گره‌های DP در برابر سایر گره‌ها. روی سرستون‌ها کلیک کنید تا مرتب شوند.
        </p>
      </div>

      <div className="fp-table-wrap">
        <table className="fp-table">
          <thead>
            <tr>
              <th onClick={() => toggleSort('group')} className="text-right cursor-pointer hover:text-[var(--fp-text)]">
                دسته ساختاری{arrow('group')}
              </th>
              <th onClick={() => toggleSort('parentTfTag')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                تایم‌فریم والد{arrow('parentTfTag')}
              </th>
              <th onClick={() => toggleSort('total')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                بسته{arrow('total')}
              </th>
              <th onClick={() => toggleSort('open')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                باز{arrow('open')}
              </th>
              <th onClick={() => toggleSort('winRate')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                وین‌ریت{arrow('winRate')}
              </th>
              <th onClick={() => toggleSort('profitFactor')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                فاکتور سود{arrow('profitFactor')}
              </th>
              <th onClick={() => toggleSort('netMoney')} className="text-center cursor-pointer hover:text-[var(--fp-text)]">
                سود خالص{arrow('netMoney')}
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => {
              const isSummary = row.parentTfTag === '';
              return (
                <tr
                  key={`${row.group}_${row.parentTfTag || 'ALL'}`}
                  style={isSummary ? { backgroundColor: 'var(--fp-surface-elevated)' } : undefined}
                  className={isSummary ? 'font-semibold' : ''}
                >
                  <td
                    className={`text-right ${
                      isSummary ? 'fp-text font-bold' : 'pr-5 fp-text-secondary'
                    }`}
                  >
                    {GROUP_LABELS_FA[row.group]}
                  </td>

                  <td className="text-center">
                    {isSummary ? (
                      <span className="text-[11px] fp-muted">همه تایم‌ها</span>
                    ) : (
                      <span dir="ltr" className="fp-badge fp-badge-accent fp-num">
                        {row.parentTfTag}
                      </span>
                    )}
                  </td>

                  <td dir="ltr" className="text-center fp-num fp-text">
                    {row.total}
                  </td>

                  <td dir="ltr" className="text-center fp-num fp-muted">
                    {row.open}
                  </td>

                  <td
                    dir="ltr"
                    className={`text-center fp-num font-bold ${
                      row.winRate === null ? 'fp-soft' : 'fp-profit'
                    }`}
                  >
                    {formatWinRate(row.winRate)}
                  </td>

                  <td
                    dir="ltr"
                    className={`text-center fp-num font-bold ${
                      row.profitFactor === null ? 'fp-soft' : 'fp-accent'
                    }`}
                  >
                    {formatPf(row.profitFactor)}
                  </td>

                  <td
                    dir="ltr"
                    className={`text-center fp-num font-extrabold ${
                      row.netMoney > 0
                        ? 'fp-profit'
                        : row.netMoney < 0
                        ? 'fp-loss'
                        : 'fp-text-secondary'
                    }`}
                  >
                    {formatWholeDollar(row.netMoney, { signed: true, symbol: currencySymbol })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default MouthDpTableView;
