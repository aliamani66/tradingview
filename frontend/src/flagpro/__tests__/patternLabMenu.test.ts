import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DashboardSidebar } from '../dashboard/DashboardSidebar';
import { initialDashboardTab } from '../dashboard/FlagProDashboardApp';
import { DashboardPatternLabTab } from '../dashboard/DashboardPatternLabTab';
import { mapRunSummary } from '../backtest/backtestApi';
import type { DashboardTabId } from '../dashboard/dashboardTypes';

it('shows available sources, short history and load errors before research starts', () => {
  const start = Date.UTC(2024,0,1);
  const runs = [365,730].map(days=>mapRunSummary({id:String(days),symbol:days===365?'XAUUSD':'EURUSD',
    from_ms:start,to_ms:start+days*86400000,status:'completed',spread_pips:1,trades_count:100}));
  const render = (loadError?:string)=>renderToStaticMarkup(React.createElement(DashboardPatternLabTab,
    {runs:loadError?[]:runs,loadError,onChooseRun:()=>{},onOpenBacktest:()=>{}}));
  const html=render();
  expect(html).toContain('انتخاب EURUSD');
  expect(html).toContain('کمتر از 12 ماه');
  expect(html).not.toContain('انتخاب XAUUSD');
  expect(render('خطای دریافت')).toContain('خطای دریافت');
});

const rawDashboardSources = import.meta.glob('../dashboard/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const patternLabTabModules = import.meta.glob('../dashboard/DashboardPatternLabTab.tsx', {
  eager: true,
}) as Record<string, { DashboardPatternLabTab?: React.ComponentType }>;

describe('PL-01: independent pattern_lab menu and protected legacy tabs', () => {
  it('adds exactly one pattern_lab tab right after truth_scan in Group 1 while preserving validation and truth_scan', () => {
    const typesSrc = rawDashboardSources['../dashboard/dashboardTypes.ts'] ?? '';
    expect(typesSrc).toMatch(/\|\s*'pattern_lab'/);

    const sidebarSrc = rawDashboardSources['../dashboard/DashboardSidebar.tsx'] ?? '';
    const patternMatches = sidebarSrc.match(/id:\s*'pattern_lab'/g) ?? [];
    expect(patternMatches).toHaveLength(1);

    const validationIdx = sidebarSrc.indexOf("id: 'validation'");
    const truthScanIdx = sidebarSrc.indexOf("id: 'truth_scan'");
    const patternLabIdx = sidebarSrc.indexOf("id: 'pattern_lab'");
    const group2Idx = sidebarSrc.indexOf("title: 'عملکرد و الگوها'");

    expect(validationIdx).toBeGreaterThan(-1);
    expect(truthScanIdx).toBeGreaterThan(validationIdx);
    expect(patternLabIdx).toBeGreaterThan(truthScanIdx);
    expect(patternLabIdx).toBeLessThan(group2Idx);

    const activeTab: DashboardTabId = 'pattern_lab' as DashboardTabId;
    const html = renderToStaticMarkup(
      React.createElement(DashboardSidebar, {
        activeTab,
        onSelectTab: () => {},
        sidebarOpen: true,
        onToggleSidebar: () => {},
        syncPulseAt: 1700000000000,
      })
    );

    expect(html).toContain('آزمون اعتبارسنجی');
    expect(html).toContain('اسکن حقیقت‌سنج و ستاپ‌یاب');
    expect(html).toContain('کشف الگو و ساخت سبد');
    expect(html.indexOf('آزمون اعتبارسنجی')).toBeLessThan(html.indexOf('اسکن حقیقت‌سنج و ستاپ‌یاب'));
    expect(html.indexOf('اسکن حقیقت‌سنج و ستاپ‌یاب')).toBeLessThan(html.indexOf('کشف الگو و ساخت سبد'));
  });

  it('keeps analyzer default and wires pattern_lab in FlagProDashboardApp without altering legacy routes', () => {
    const appSrc = rawDashboardSources['../dashboard/FlagProDashboardApp.tsx'] ?? '';
    expect(initialDashboardTab('')).toBe('analyzer');
    expect(initialDashboardTab('?tab=unknown')).toBe('analyzer');
    for (const tab of ['validation','truth_scan','pattern_lab']) {
      expect(initialDashboardTab('?tab='+tab)).toBe(tab);
    }
    expect(appSrc).toContain('initialDashboardTab(window.location.search)');
    expect(appSrc).toContain("activeTab === 'validation'");
    expect(appSrc).toContain("activeTab === 'truth_scan'");
    expect(appSrc).toContain("activeTab === 'pattern_lab'");
    expect(appSrc).toContain('<DashboardPatternLabTab');
  });

  it('renders DashboardPatternLabTab standalone in Persian RTL with initial status and zero non-functional buttons', () => {
    const mod = patternLabTabModules['../dashboard/DashboardPatternLabTab.tsx'];
    expect(mod?.DashboardPatternLabTab).toBeTypeOf('function');

    const html = renderToStaticMarkup(React.createElement(mod!.DashboardPatternLabTab!));
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('کشف الگو و ساخت سبد');
    expect(html).toContain('آماده');
    expect(html).not.toContain('<button');

    const tabSrc = rawDashboardSources['../dashboard/DashboardPatternLabTab.tsx'] ?? '';
    expect(tabSrc).not.toMatch(/\buseEffect\s*\(/);
  });
});
