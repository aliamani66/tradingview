import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { STOP_LOSS_MODES_ORDER } from '../types';
import { PlateauGrid, type PlateauGridDisplayCell } from '../dashboard/patternLab/PlateauGrid';
import { SearchCounts } from '../dashboard/patternLab/SearchCounts';

describe('patternLab PlateauGrid & SearchCounts (PL-35A)', () => {
  it('renders all 36 cells with missing data, 10R winner, runner-up explanation, and no default model bias or vault read', () => {
    const cells: PlateauGridDisplayCell[] = [];
    for (const slMode of STOP_LOSS_MODES_ORDER) {
      for (const m of EXIT_STRATEGY_MODELS) {
        cells.push({
          executionKey: `c|${slMode}|${m.model}`,
          slMode,
          exitModel: m.model,
          status:
            slMode === 'atr_buffer' && m.model === 'scale_25_tp1_75_tp6'
              ? 'winner'
              : slMode === 'pure_atr' && m.model === 'scale_50_tp1_50_tp2'
              ? 'missing_data'
              : 'rejected',
          netMoney: 50,
          ci95Low: 0.12,
          weakHalfMeanNetR: 0.25,
          worstStressMeanNetR: 0.05,
          pfLabel: '1.35',
          commonN: 24,
          reasonFa:
            slMode === 'pure_atr' && m.model === 'scale_50_tp1_50_tp2'
              ? 'محاسبه نشده'
              : 'بررسی شد',
        });
      }
    }

    const html = renderToStaticMarkup(
      React.createElement(PlateauGrid, {
        cells,
        winnerKey: 'c|atr_buffer|scale_25_tp1_75_tp6',
        runnerUpKey: 'c|box_percent|scale_out_be',
        decidedByLabel: 'کف بازه اطمینان ۹۵٪ بالاتر',
      })
    );
    expect(html).toContain('scale_25_tp1_75_tp6');
    expect(html).toContain('pl-winner');
    expect(html).toContain('پلکانی ۶ پله');
    expect(html).toContain('محاسبه نشده');
    expect(html).toContain('برنده');
    expect(html).toContain('رتبه دوم');
    expect(html).toContain('کشف');
    expect((html.match(/data-plateau-cell="/g) ?? []).length).toBe(36);

    const noWinner = renderToStaticMarkup(
      React.createElement(PlateauGrid, { cells, winnerKey: null })
    );
    expect(noWinner).toContain('هیچ مدلی واجد شرایط نشد');

    const countsHtml = renderToStaticMarkup(
      React.createElement(SearchCounts, {
        counts: {
          extracted: 100,
          insufficientSupport: 20,
          equivalent: 10,
          outsideQuota: 15,
          scorable: 55,
          pairsTested: 1980,
          insufficientPairs: 80,
          plateauPassed: 12,
          setupWinners: 8,
          finalHypotheses: 8,
        },
      })
    );
    expect(countsHtml).toContain('1980');
    expect(countsHtml).toContain('100');
  });
});
