import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DashboardSidebar } from '../dashboard/DashboardSidebar';
import { upsertRuleSortedBySpecificity } from '../engine/subChainMotifEngine';
import type { ZoneFilterRule } from '../types';

const rawDashboardSources = import.meta.glob('../dashboard/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

describe('A-02: standalone truth_scan tab & removal of chains tab', () => {
  it('replaces chains tab with truth_scan (اسکن حقیقت‌سنج و ستاپ‌یاب) in DashboardSidebar Group 1', () => {
    const sidebarSrc = rawDashboardSources['../dashboard/DashboardSidebar.tsx'] ?? '';
    expect(sidebarSrc).not.toContain("id: 'chains'");
    expect(sidebarSrc).toContain("id: 'truth_scan'");
    expect(sidebarSrc).toContain('اسکن حقیقت‌سنج و ستاپ‌یاب');

    const html = renderToStaticMarkup(
      React.createElement(DashboardSidebar, {
        activeTab: 'truth_scan' as never,
        onSelectTab: () => {},
        sidebarOpen: true,
        onToggleSidebar: () => {},
        syncPulseAt: Date.now(),
      })
    );
    expect(html).toContain('اسکن حقیقت‌سنج و ستاپ‌یاب');
    expect(html).not.toContain('زنجیره‌ها و شناسنامه گره‌ها');
  });

  it('DashboardTruthScanTab wires all 3 engines manually, onPreviewTradesOnChart, formatWholeDollar, and 5 help triggers without auto-run', () => {
    const truthTabSrc = rawDashboardSources['../dashboard/DashboardTruthScanTab.tsx'] ?? '';
    expect(truthTabSrc.length).toBeGreaterThan(200);
    expect(truthTabSrc).toContain('runFullTruthAudit');
    expect(truthTabSrc).toContain('mineRecurringSubChains');
    expect(truthTabSrc).toContain('discoverContextualSetups');
    expect(truthTabSrc).toContain('onPreviewTradesOnChart');
    expect(truthTabSrc).toContain('formatWholeDollar');
    expect(truthTabSrc).not.toMatch(/\$\$\{[^}]*\.toFixed\(/);

    for (const topic of [
      'truth_verdict',
      'truth_forensics',
      'truth_survivors',
      'truth_subchains',
      'truth_setup_discovery',
    ]) {
      expect(truthTabSrc).toContain(topic);
    }

    expect(truthTabSrc).not.toMatch(
      /useEffect\([\s\S]{0,160}(runFullTruthAudit|mineRecurringSubChains|discoverContextualSetups)/
    );
  });

  it('N-26: wires bulk sub-chain selection checkboxes and batch add button in DashboardTruthScanTab and FlagProDashboardApp', () => {
    const truthTabSrc = rawDashboardSources['../dashboard/DashboardTruthScanTab.tsx'] ?? '';
    const appSrc = rawDashboardSources['../dashboard/FlagProDashboardApp.tsx'] ?? '';
    expect(truthTabSrc).toContain('checkedSubChains');
    expect(truthTabSrc).toContain('onAddRulesToBasket');
    expect(truthTabSrc).toContain('افزودن انتخابی‌ها به سبد و چارت');
    expect(appSrc).toContain('handleAddRulesToBasketWithPriority');
    expect(appSrc).toContain('onAddRulesToBasket={handleAddRulesToBasketWithPriority}');
  });

  it('N-26: sequential upsertRuleSortedBySpecificity keeps prior basket rules and sorts 3 added sub-chain rules by specificity', () => {
    const baseRule: ZoneFilterRule = {
      id: 'existing-zone-rule',
      label: 'قانون قبلی سبد',
      allowedTfs: ['M5'],
      allowedHours: [8, 9, 10],
      side: 'ALL',
      selectedZoneKeys: ['M5 ▲ Flag'],
      grouping: 'exact',
    };
    const sub1: ZoneFilterRule = {
      id: 'subchain-1',
      label: 'زیرزنجیره ۱',
      allowedTfs: ['M5'],
      allowedHours: [],
      side: 'BUY',
      selectedZoneKeys: ['M5 ▲ Origin(H4)'],
      grouping: 'exact',
      requiredMotif: {
        id: 'motif-1',
        labelFa: 'موتیف ۱',
        parentConstraints: [{ tfTag: 'H4', aligned: true }],
      },
    };
    const sub2: ZoneFilterRule = {
      id: 'subchain-2',
      label: 'زیرزنجیره ۲',
      allowedTfs: ['M15'],
      allowedHours: [],
      side: 'SELL',
      selectedZoneKeys: ['M15 ▼ DP'],
      grouping: 'exact',
      requiredMotif: {
        id: 'motif-2',
        labelFa: 'موتیف ۲',
        parentConstraints: [
          { tfTag: 'H4', aligned: true },
          { tfTag: 'H1', aligned: true },
        ],
        anchorIpTfTag: 'H4',
      },
    };
    const sub3: ZoneFilterRule = {
      id: 'subchain-3',
      label: 'زیرزنجیره ۳',
      allowedTfs: ['M5'],
      allowedHours: [],
      side: 'ALL',
      selectedZoneKeys: ['M5 ▲ Swap1[Flag]'],
      grouping: 'exact',
      requiredMotif: {
        id: 'motif-3',
        labelFa: 'موتیف ۳',
        exactSwapGen: 1,
      },
    };

    let next: ZoneFilterRule[] = [baseRule];
    for (const r of [sub1, sub2, sub3]) {
      next = upsertRuleSortedBySpecificity(next, r);
    }

    expect(next.map((r) => r.id)).toContain('existing-zone-rule');
    expect(next.map((r) => r.id)).toContain('subchain-1');
    expect(next.map((r) => r.id)).toContain('subchain-2');
    expect(next.map((r) => r.id)).toContain('subchain-3');
    expect(next).toHaveLength(4);
    // Most specific (sub2 with 2 parent constraints + anchorIp) comes before less specific rules
    expect(next[0].id).toBe('subchain-2');
  });
});
