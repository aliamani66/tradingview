import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildMaskedPreviewRows,
  PatternDetails,
} from '../dashboard/patternLab/PatternDetails';

describe('patternLab PatternDetails & masked chart preview (PL-36)', () => {
  it('filters preview rows strictly before cutoffExclusiveMs and never leaks hidden post-cutoff exit/outcome', () => {
    const rows = [
      { setupId: 's1', entryTimeMs: 1000, exitTimeMs: 2000, netMoney: 25, slMode: 'atr_buffer' as const, exitModel: 'scale_25_tp1_75_tp2' as const },
      // Enters before cutoff 5000, exits AFTER cutoff -> exit/net MUST be stripped!
      { setupId: 's2', entryTimeMs: 3000, exitTimeMs: 9000, netMoney: 999, slMode: 'atr_buffer' as const, exitModel: 'scale_25_tp1_75_tp2' as const },
      // Enters after cutoff -> completely dropped!
      { setupId: 's3', entryTimeMs: 6000, exitTimeMs: 7000, netMoney: -50, slMode: 'atr_buffer' as const, exitModel: 'scale_25_tp1_75_tp2' as const },
    ];
    const masked = buildMaskedPreviewRows(rows, 5000);
    expect(masked).toHaveLength(2);
    expect(masked[0].isClosed).toBe(true);
    expect(masked[0].netMoney).toBe(25);
    expect(masked[1].isClosed).toBe(false);
    expect(masked[1].exitTimeMs).toBe(0);
    expect(masked[1].netMoney).toBe(0);

    const html = renderToStaticMarkup(
      React.createElement(PatternDetails, {
        label: 'DP → LS',
        chainSummary: 'DP روی 15m با والد LS روی 1h',
        coveredNames: ['DP|15m|B'],
        conditionDeltaLabel: '+0.25R',
        sampleWins: masked.slice(0, 1),
        sampleLosses: [],
        onPreviewOnChart: () => {},
      })
    );
    expect(html).toContain('DP → LS');
    expect(html).toContain('کشف');
    expect(html).toContain('مشاهده روی چارت');
    expect(html).not.toContain('999');
  });
});
