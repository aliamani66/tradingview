import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunPanel, type RunPanelProps } from '../dashboard/patternLab/RunPanel';

const baseProps: RunPanelProps = {
  runName: 'EURUSD_2024',
  coverageLabel: '2024-01 تا 2025-06',
  qualityLabel: 'کامل',
  sourceKind: 'completed_backtest',
  exposureStatus: 'unknown',
  calendarSummary: 'گام‌های ۳ ماهه',
  costSummary: 'کمیسیون ۶ دلار/لات',
  hasValidRiskCaps: true,
  riskCapsLabel: 'ریسک باز ۵٪ | افت ۲۰٪',
  runState: 'idle',
  isStale: false,
  counts: { opportunities: 120, patterns: 48, tested: 36, passed: 5, rejected: 31 },
  onStart: () => {},
  onCancel: () => {},
};

describe('patternLab RunPanel (PL-34)', () => {
  it('renders ready, live-blocked, incomplete, stale, running, cancelled, and zero-result states with accessible Persian labels', () => {
    const ready = renderToStaticMarkup(React.createElement(RunPanel, baseProps));
    expect(ready).toContain('dir="rtl"');
    expect(ready).toContain('کشف و ساخت خودکار سبد');
    expect(ready).toContain('نامعلوم'); // unknown exposure before PL-38
    expect(ready).not.toContain('disabled=""');

    const live = renderToStaticMarkup(
      React.createElement(RunPanel, { ...baseProps, sourceKind: 'live' })
    );
    expect(live).toContain('disabled=""');
    expect(live).toContain('زنده');

    const incomplete = renderToStaticMarkup(
      React.createElement(RunPanel, { ...baseProps, qualityLabel: 'ناقص', sourceBlockedReason: 'بک‌تست ناقص است' })
    );
    expect(incomplete).toContain('بک‌تست ناقص است');

    const stale = renderToStaticMarkup(
      React.createElement(RunPanel, { ...baseProps, isStale: true })
    );
    expect(stale).toContain('قدیمی');

    const running = renderToStaticMarkup(
      React.createElement(RunPanel, { ...baseProps, runState: 'running', progressPct: 45 })
    );
    expect(running).toContain('لغو');
    expect(running).toContain('45');

    const cancelled = renderToStaticMarkup(
      React.createElement(RunPanel, { ...baseProps, runState: 'cancelled' })
    );
    expect(cancelled).toContain('لغوشده');

    const zero = renderToStaticMarkup(
      React.createElement(RunPanel, {
        ...baseProps,
        runState: 'completed',
        counts: { opportunities: 0, patterns: 0, tested: 0, passed: 0, rejected: 0 },
      })
    );
    expect(zero).toContain('نتیجه‌ای');
  });
});
