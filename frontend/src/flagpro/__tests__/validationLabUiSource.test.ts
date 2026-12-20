import { describe, it, expect } from 'vitest';
import { resolveActivePillar } from '../dashboard/DashboardValidationTab';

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

  it('DashboardValidationTab.tsx uses formatWholeDollar, 4-pillar architecture, and config persistence', () => {
    const src = readSource('DashboardValidationTab.tsx');
    expect(src).toContain("from './dashboardFormat'");
    expect(src).toMatch(/formatWholeDollar/);
    expect(src).not.toMatch(/\$\$\{[^}]*\.toFixed\(/);
    for (const field of [
      'trainDays',
      'stepDays',
      'kFolds',
      'embargoHours',
      'extraSlippagePips',
      'minTrainTrades',
      'minTrainPf',
    ]) {
      expect(src).toContain(field);
    }
    expect(src).toMatch(/'rolling'/);
    expect(src).toMatch(/'anchored'/);
    expect(src).toContain('اعمال نواحی و زیرزنجیره‌های پایدار روی سبد و چارت');
    expect(src).toContain('انتخاب فقط پایدارها');
    expect(src).toContain('saveValidationConfig');
    expect(src).toContain('loadValidationConfig');
    expect(src).toContain('summaryLinesFa');
    expect(src).toContain('EquityCurveCanvas');
  });

  it('DashboardValidationTab.tsx uses 4 clickable pillars + hidden technical drawer instead of legacy subtabs', () => {
    const src = readSource('DashboardValidationTab.tsx');
    for (const pillar of ['wf', 'cpcv', 'mc', 'regime']) {
      expect(src).toContain(`'${pillar}'`);
    }
    expect(src).not.toContain("'truth_scan'");
    expect(src).toContain('resolveActivePillar');
  });

  it('A-02: standalone DashboardTruthScanTab wires truthAuditEngine and NodeInspectorModal manually without auto-run', () => {
    const src = readSource('DashboardTruthScanTab.tsx');
    expect(src).toContain("from './truthAuditEngine'");
    expect(src).toContain("from './NodeInspectorModal'");
    expect(src).toContain('runFullTruthAudit');
    expect(src).toContain('اجرای اسکن حقیقت‌سنج');
    expect(src).toContain('ساخت سبد از بازماندگان انتخابی');
    expect(src).not.toMatch(/useEffect\([\s\S]{0,160}runFullTruthAudit/);
  });

  it('resolveActivePillar: defaults cleanly to wf when omitted or invalid', () => {
    expect(resolveActivePillar(undefined)).toBe('wf');
    expect(resolveActivePillar('cpcv')).toBe('cpcv');
    expect(resolveActivePillar('mc')).toBe('mc');
    expect(resolveActivePillar('regime')).toBe('regime');
  });

  it('FlagProDashboardApp.tsx renders DashboardValidationTab when activeTab === validation', () => {
    const src = readSource('FlagProDashboardApp.tsx');
    expect(src).toMatch(/activeTab === 'validation'/);
    expect(src).toMatch(/<DashboardValidationTab/);
    expect(src).toContain('baseValidationPool');
    expect(src).toContain('onApplyStableBasketRules');
    expect(src).toContain('onPreviewTradesOnChart={handlePreviewTradeIdsOnChart}');
  });
});
