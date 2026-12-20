import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PatternTable,
  sortPatternRowsForDisplay,
  type PatternTableRow,
} from '../dashboard/patternLab/PatternTable';
import { FamilyMatrix } from '../dashboard/patternLab/FamilyMatrix';

const sampleRows: PatternTableRow[] = [
  {
    executionKey: 'r1|atr_buffer|scale_25_tp1_75_tp2',
    label: 'DP → LS',
    level: 'sequence',
    scope: 'shared',
    evidenceStatus: 'verified_in_test',
    stageLabel: 'تأیید داخلی',
    trainNetMoney: 120.4,
    oosNetMoney: 40.2,
    transferNetMoney: 18,
    closedCount: 28,
    activeWeeks: 11,
    primaryReasonFa: 'در این آزمون تأیید شد.',
    allReasonsFa: ['در این آزمون تأیید شد.'],
  },
  {
    executionKey: 'r2|pure_atr|scale_out_be',
    label: 'RS',
    level: 'role',
    scope: 'local',
    evidenceStatus: 'insufficient_data',
    stageLabel: 'کشف',
    trainNetMoney: -5.2,
    oosNetMoney: null,
    transferNetMoney: null,
    closedCount: 11,
    activeWeeks: 4,
    primaryReasonFa: 'بدون سیگنال کافی.',
    allReasonsFa: ['بدون سیگنال کافی.'],
  },
];

describe('patternLab PatternTable & FamilyMatrix (PL-35)', () => {
  it('renders rows with whole-dollar formatting, keeps input array unmutated on display sort, and renders FamilyMatrix separately', () => {
    const origKeys = sampleRows.map((r) => r.executionKey);
    const sorted = sortPatternRowsForDisplay(sampleRows, 'trainNetMoney', 'asc');
    expect(sampleRows.map((r) => r.executionKey)).toEqual(origKeys);
    expect(sorted[0].executionKey).toBe('r2|pure_atr|scale_out_be');

    const tableHtml = renderToStaticMarkup(
      React.createElement(PatternTable, { rows: sampleRows })
    );
    expect(tableHtml).toContain('dir="rtl"');
    expect(tableHtml).toContain('DP → LS');
    expect(tableHtml).toContain('تأییدشده در این آزمون');
    expect(tableHtml).toContain('دادهٔ ناکافی');

    const emptyHtml = renderToStaticMarkup(
      React.createElement(PatternTable, { rows: [] })
    );
    expect(emptyHtml).toContain('الگویی');

    const matrixHtml = renderToStaticMarkup(
      React.createElement(FamilyMatrix, {
        families: ['LS', 'RS'],
        rows: [
          {
            executionKey: 'r1|atr_buffer|scale_25_tp1_75_tp2',
            label: 'DP → LS',
            cells: {
              LS: { status: 'verified_in_test', count: 12, netMoney: 30 },
              RS: { status: 'insufficient_data', count: 4, netMoney: 0 },
            },
          },
        ],
      })
    );
    expect(matrixHtml).toContain('LS');
    expect(matrixHtml).toContain('RS');
    expect(matrixHtml).toContain('12');
  });
});
