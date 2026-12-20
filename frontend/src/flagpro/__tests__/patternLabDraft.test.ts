import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  createResearchDraft,
  editResearchDraft,
} from '../dashboard/patternLab/researchDraft';
import { BasketPanel } from '../dashboard/patternLab/BasketPanel';

describe('patternLab research draft & BasketPanel (PL-37)', () => {
  it('isolates draft edits from immutable source version and active manual basket', () => {
    const source = {
      signature: 'src_1',
      policy: 'balanced' as const,
      executionKeys: ['r1|atr_buffer|scale_25_tp1_75_tp2', 'r2|pure_atr|scale_out_be'],
      netMoney: 150,
      maxDdMoney: 20,
    };
    const draft = createResearchDraft(source);
    const edited = editResearchDraft(draft, {
      policy: 'conservative',
      executionKeys: ['r2|pure_atr|scale_out_be'],
    });

    expect(edited.isModifiedDraft).toBe(true);
    expect(edited.inheritsIndependentLabel).toBe(false);
    expect(edited.signature).not.toBe(source.signature);
    expect(source.executionKeys).toHaveLength(2);
    expect(source.policy).toBe('balanced');

    const html = renderToStaticMarkup(
      React.createElement(BasketPanel, {
        source,
        draft: edited,
        previewOnly: false,
      })
    );
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('متعادل');
    expect(html).toContain('پژوهشی');
  });
});
