import { describe, it, expect } from 'vitest';

// Source verification: load the real dashboard sources as raw text (Vite ?raw).
const rawSources = import.meta.glob('../dashboard/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const readSource = (fileName: string): string => {
  const src = rawSources[`../dashboard/${fileName}`];
  if (!src) throw new Error(`source not found for ${fileName}`);
  return src;
};

describe('validation lab UI (source verification)', () => {
  it('dashboardTypes.ts includes validation in DashboardTabId', () => {
    const src = readSource('dashboardTypes.ts');
    expect(src).toMatch(/export type DashboardTabId\s*=[\s\S]*?'validation'/);
  });

  it('DashboardSidebar.tsx includes the آزمون اعتبارسنجی nav item', () => {
    const src = readSource('DashboardSidebar.tsx');
    expect(src).toMatch(/id:\s*'validation'/);
    expect(src).toContain('آزمون اعتبارسنجی');
  });

  it('DashboardValidationTab.tsx uses formatWholeDollar and required controls', () => {
    const src = readSource('DashboardValidationTab.tsx');
    expect(src).toContain("from './dashboardFormat'");
    expect(src).toMatch(/formatWholeDollar/);
    // No raw .toFixed on dollar values
    expect(src).not.toMatch(/\$\$\{[^}]*\.toFixed\(/);
    expect(src).toContain('Walk-Forward');
    expect(src).toContain('Purged K-Fold');
    for (const field of [
      'trainDays',
      'stepDays',
      'kFolds',
      'minTrainTrades',
      'minTrainPf',
    ]) {
      expect(src).toContain(field);
    }
    expect(src).toMatch(/'rolling'/);
    expect(src).toMatch(/'anchored'/);
    expect(src).toContain('ساخت سبد از نواحی پایدار');
    expect(src).toContain('onApplyStableBasket');
    expect(src).toContain('saveValidationConfig');
    expect(src).toContain('loadValidationConfig');
    expect(src).toContain('summaryLinesFa');
    expect(src).toContain('EquityCurveCanvas');
  });

  it('FlagProDashboardApp.tsx renders DashboardValidationTab when activeTab === validation', () => {
    const src = readSource('FlagProDashboardApp.tsx');
    expect(src).toMatch(/activeTab === 'validation'/);
    expect(src).toMatch(/<DashboardValidationTab/);
    expect(src).toContain('baseValidationPool');
    expect(src).toContain('onApplyStableBasket');
  });
});
