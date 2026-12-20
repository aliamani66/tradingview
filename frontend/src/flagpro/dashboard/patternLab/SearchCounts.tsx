import React from 'react';
import type { SearchStageCounts } from './trialRegistry';

export interface SearchCountsProps {
  readonly counts: SearchStageCounts;
}

export const SearchCounts: React.FC<SearchCountsProps> = ({ counts }) => {
  const items: Array<[string, number]> = [
    ['استخراج‌شده', counts.extracted],
    ['کم‌نمونه', counts.insufficientSupport],
    ['معادل', counts.equivalent],
    ['خارج سهمیه', counts.outsideQuota],
    ['قابل امتیاز', counts.scorable],
    ['جفت آزموده', counts.pairsTested],
    ['جفت ناکافی', counts.insufficientPairs],
    ['عبور فلات', counts.plateauPassed],
    ['برندهٔ ستاپ', counts.setupWinners],
    ['فرضیهٔ نهایی', counts.finalHypotheses],
  ];

  return (
    <div dir="rtl" className="fp-card p-3">
      <div className="text-[12px] font-bold mb-2">گزارش کاهش نامزدها</div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-[11px]">
        {items.map(([label, val]) => (
          <div key={label} className="fp-subcard p-2">
            <div className="fp-muted">{label}</div>
            <div className="pl-num font-bold">{val}</div>
          </div>
        ))}
      </div>
    </div>
  );
};
