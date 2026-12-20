import { describe, it, expect } from 'vitest';
import {
  computeCheckupHealthScore,
  resolveDefaultEvalTarget,
} from '../dashboard/DashboardValidationTab';

const rawSources = import.meta.glob('../dashboard/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const tabSrc = rawSources['../dashboard/DashboardValidationTab.tsx'];
const appSrc = rawSources['../dashboard/FlagProDashboardApp.tsx'];

describe('A-04: 4-pillar 1-click validation checkup UI', () => {
  it('renders 4 clickable health pillars, hero safe-lot callout, collapsed technical drawer by default, and single 1-click checkup CTA', () => {
    expect(tabSrc).toContain('پیشروی در آینده');
    expect(tabSrc).toContain('ریسک شانسی بودن');
    expect(tabSrc).toContain('بدترین بدشانسی و لات');
    expect(tabSrc).toContain('وضعیت در روند و رنج');
    expect(tabSrc).toContain('حجم لات امن پیشنهادی');
    expect(tabSrc).toContain('تنظیمات فنی');
    expect(tabSrc).toContain('اجرای چکاپ ۴گانه');
    // Technical drawer defaults to closed
    expect(tabSrc).toMatch(/useState\s*\(\s*false\s*\)/);
    // Max drawdown preset choices (5 / 8 / 10 / 20%)
    for (const dd of ['5', '8', '10', '20']) {
      expect(tabSrc).toContain(dd);
    }
  });

  it('wires ⓘ help triggers for all 4 new topics plus 👁️ chart preview and per-row best SL/TP apply button', () => {
    for (const topic of [
      'health_score_hero',
      'cpcv_pbo',
      'monte_carlo_safe_lot',
      'market_regimes',
    ]) {
      expect(tabSrc).toContain(topic);
    }
    expect(tabSrc).toContain('ValidationInfoTrigger');
    expect(tabSrc).toContain('onPreviewTradesOnChart');
    expect(tabSrc).toContain('👁️');
    expect(tabSrc).toContain('recommendedSlMode');
    expect(tabSrc).toContain('recommendedExitModel');
    expect(tabSrc).toContain('onApplyStableBasketRules');
  });

  it('never runs checkup automatically in useEffect and rounds all USD outputs with formatWholeDollar', () => {
    expect(tabSrc).toContain('formatWholeDollar');
    expect(tabSrc).not.toMatch(/\$\$\{[^}]*\.toFixed\(/);
    expect(tabSrc).not.toMatch(/useEffect\([\s\S]{0,200}runWalkForwardValidation/);
    expect(tabSrc).not.toMatch(/useEffect\([\s\S]{0,200}runCpcvValidation/);
    expect(tabSrc).not.toMatch(/useEffect\([\s\S]{0,200}runMonteCarloStressTest/);
    expect(appSrc).toContain('onPreviewTradesOnChart={handlePreviewTradeIdsOnChart}');
    expect(appSrc).toContain('basketRules={basketRules}');
  });

  it('computes 0..100 health score & smart default evalTarget accurately', () => {
    expect(resolveDefaultEvalTarget(3)).toBe('active_basket');
    expect(resolveDefaultEvalTarget(0)).toBe('discover_stable');

    const strong = computeCheckupHealthScore({
      wfRollingNet: 500,
      wfAnchoredNet: 400,
      wfProfitableSteps: 5,
      wfTotalSteps: 6,
      pboPct: 10,
      pboVerdict: 'low_risk',
      cpcvProfitablePaths: 5,
      cpcvTotalPaths: 5,
      mcP95DdPct: 6,
      mcMaxAllowedDdPct: 10,
      mcRiskOfRuinPct: 2,
      mcP50NetMoney: 300,
      regimeVerdict: 'all_weather',
      weakRegimeCount: 0,
    });
    expect(strong.score).toBeGreaterThanOrEqual(75);
    expect(strong.verdict).toBe('approved');

    const weak = computeCheckupHealthScore({
      wfRollingNet: -200,
      wfAnchoredNet: -150,
      wfProfitableSteps: 1,
      wfTotalSteps: 6,
      pboPct: 75,
      pboVerdict: 'high_risk',
      cpcvProfitablePaths: 1,
      cpcvTotalPaths: 5,
      mcP95DdPct: 35,
      mcMaxAllowedDdPct: 10,
      mcRiskOfRuinPct: 80,
      mcP50NetMoney: -100,
      regimeVerdict: 'regime_vulnerable',
      weakRegimeCount: 2,
    });
    expect(weak.score).toBeLessThan(35);
    expect(weak.verdict).toBe('rejected');
  });
});
