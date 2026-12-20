import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import {
  VALIDATION_HELP_TOPICS,
  ValidationHelpModal,
  ValidationHelpTopicId,
} from '../dashboard/ValidationHelpModal';
import tabSource from '../dashboard/DashboardValidationTab.tsx?raw';

describe('validation help modal', () => {
  it('has all sixteen validation, truth-scan, monthly trend, and 4-pillar checkup topics in order', () => {
    const ids: ValidationHelpTopicId[] = [
      'rolling_oos',
      'anchored_oos',
      'rolling_vs_anchored',
      'baseline',
      'purged_kfold',
      'purge_embargo',
      'truth_verdict',
      'truth_forensics',
      'truth_survivors',
      'truth_subchains',
      'truth_setup_discovery',
      'cpcv_pbo',
      'monte_carlo_safe_lot',
      'market_regimes',
      'health_score_hero',
      'monthly_trend' as ValidationHelpTopicId,
    ];
    expect(VALIDATION_HELP_TOPICS.map((t) => t.id)).toEqual(ids);
    for (const t of VALIDATION_HELP_TOPICS) {
      expect(t.title.length).toBeGreaterThan(0);
      expect(t.body.length).toBeGreaterThan(0);
      expect(t.body).toMatch(/[؀-ۿ]/);
    }
  });

  it('is wired into DashboardValidationTab with all 4 pillar help triggers and monthly_trend', () => {
    expect(tabSource).toContain('ValidationInfoTrigger');
    expect(tabSource).toContain('ValidationHelpModal');
    expect(tabSource).toContain('health_score_hero');
    expect(tabSource).toContain('cpcv_pbo');
    expect(tabSource).toContain('monte_carlo_safe_lot');
    expect(tabSource).toContain('market_regimes');
    expect(tabSource).toContain('monthly_trend');
  });

  it('N-25: renders fixed-order categorized sidebar without removing active topic or using absolute close button', () => {
    const html = renderToStaticMarkup(
      React.createElement(ValidationHelpModal, {
        openTopic: 'rolling_oos',
        onClose: () => {},
      })
    );
    expect(html).toContain('راهنمای اعتبارسنجی و حقیقت‌سنج');
    expect(html).toContain('چکاپ ۴گانه (کارت ۱ تا ۴)');
    expect(html).toContain('آزمون‌های زمانی و مبنا');
    expect(html).toContain('اسکن حقیقت‌سنج');
    expect(html).toContain('data-active="true"');
    expect(html).not.toContain('absolute top-3 left-3');
    // Active topic stays in the list AND appears in the detail pane (title occurs >= 2 times)
    const rollingTopic = VALIDATION_HELP_TOPICS.find((t) => t.id === 'rolling_oos')!;
    expect(html.split(rollingTopic.title).length - 1).toBeGreaterThanOrEqual(2);
  });

  it('avoids forbidden data-map identifiers in help bodies', () => {
    for (const t of VALIDATION_HELP_TOPICS) {
      expect(t.body).not.toMatch(/win_rate|profit_factor|drawdown|streak|equity|profitable_months|max_stagnation/);
    }
  });
});
