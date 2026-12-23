// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect,it,vi } from 'vitest';
import { mountChart } from './fixtures/chartMount';
import { tradeLedgerScopeKey } from '../engine/tradeLedger';
import { useFlagProStore } from '../store/useFlagProStore';
import { FlagProSidebarPanel } from '../ui/FlagProSidebarPanel';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';
import { emptyFlagProSnapshot } from '../engine/pipeline';
import { makeBox, makeCandles, makeFakeCtx, MIN, T0 } from './fixtures/flagCanvas';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps nested boxes pale and stable across selection while retaining labels, reactions and chain contrast', async () => {
  let indicator: any;
  vi.doMock('klinecharts', () => ({ registerIndicator: (def: any) => { indicator = def; } }));
  const layer = await vi.importActual<typeof import('../overlay/flagProCanvasLayer')>('../overlay/flagProCanvasLayer');
  layer.ensureFlagProIndicatorRegistered();
  vi.doUnmock('klinecharts');
  const candles = makeCandles();
  const boxes = [
    makeBox({ id: 'outer', top: 2020, bottom: 2006, drawColor: '#22c55e' }),
    makeBox({ id: 'middle', top: 2018, bottom: 2008, t1Ms: T0 + 5 * MIN, drawColor: '#cc7733' }),
    makeBox({ id: 'inner', top: 2016, bottom: 2010, t1Ms: T0 + 10 * MIN, drawColor: '#6688ff',
      hasReaction: true, lastReactionTimeMs: T0 + 20 * MIN, lastReactionPrice: 2016 }),
  ];
  const snapshot = { ...emptyFlagProSnapshot('EX', '5m'), boxes, visibleBoxes: boxes, maxTimeMs: candles[59].timestamp };
  function draw(focusedBoxId: string | null, isolated = false, opacity = DEFAULT_FLAGPRO_SETTINGS.boxFillOpacity) {
    layer.setFlagProPaneRenderPayload('nested', {
      snapshot, focusedBoxId, digits: 2, isolatedChainBoxIds: isolated ? ['outer', 'middle'] : null,
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, showMiddleLine: true, showBoxLabels: true, boxFillOpacity: opacity },
    });
    const { ctx, filledTexts } = makeFakeCtx();
    const borders: string[] = [], fills: string[] = [], lines: string[] = [];
    ctx.strokeRect = (_x: number, _y: number, _w: number, h: number) => { if (h > 20) borders.push(ctx.strokeStyle); };
    ctx.fillRect = (_x: number, _y: number, _w: number, h: number) => { if (h > 20) fills.push(ctx.fillStyle); };
    ctx.stroke = () => lines.push(ctx.strokeStyle);
    indicator.draw({ ctx, kLineDataList: candles, indicator: { calcParams: ['nested', 1] },
      bounding: { left: 0, top: 0, width: 800, height: 400 },
      xAxis: { convertToPixel: (i: number) => i * 20 },
      yAxis: { convertToPixel: (p: number) => (2025 - p) * 20 }, visibleRange: { from: 0, to: 40 } });
    return { borders, fills, lines, filledTexts, arcs: ctx.arc.mock.calls.length };
  }
  const alpha = (color: string) => color.startsWith('rgba(') ? Number(color.slice(5, -1).split(',')[3]) : 1;
  const before = draw(null);
  expect(before.borders).toHaveLength(3);
  expect(before.fills).toHaveLength(3);
  expect(before.borders[0]).toMatch(/^rgba\(34, 197, 94,/);
  for (const color of before.borders) expect(Math.abs(alpha(color) - .22)).toBeLessThan(.045);
  for (const color of before.fills) expect(Math.abs(alpha(color) - .02)).toBeLessThan(.005);
  expect(new Set(before.borders.map(alpha)).size).toBeGreaterThan(1);
  expect(new Set(before.fills.map(alpha)).size).toBeGreaterThan(1);
  expect(before.lines.filter(line => alpha(line) === .65)).toHaveLength(3);
  expect(before.filledTexts.length).toBeGreaterThanOrEqual(3);
  expect(before.arcs).toBeGreaterThan(0);
  const focused = draw('middle');
  expect(focused.borders).toEqual([before.borders[0], '#ffd700', before.borders[2]]);
  expect(focused.fills[0]).toBe(before.fills[0]);
  expect(focused.fills[2]).toBe(before.fills[2]);
  expect(alpha(focused.fills[1])).toBeGreaterThanOrEqual(.18);
  expect(draw(null)).toEqual(before);
  expect(draw('middle', true).borders).toEqual(['#22c55e', '#ffd700']);
  expect(draw(null, false, 0).fills).toEqual([]);
  expect(draw(null, false, .16).fills.map(alpha)).toEqual(before.fills.map(c => alpha(c) * 2));
});

it('keeps normalized five-minute entry settings stable during a cosmetic update',async()=>{
  const c=mountChart();
  c.settings({entryTimeframe:'5m'});
  await c.finish(1);
  const before=c.snap();
  c.settings({boxFillOpacity:.37});
  expect(c.requests).toHaveLength(2);
  expect(c.snap().activeSettings.boxFillOpacity).toBe(.37);
  expect(c.snap().boxes).toBe(before.boxes);
});

it('repaints opacity with the existing nodes, trades and latest settings',async()=>{
  const c=mountChart();
  await c.finish(0);
  const old=c.snap();
  const draws=c.chart.overrideIndicator.mock.calls.length;
  c.settings({boxFillOpacity:.23,showMiddleLine:true});
  expect(c.requests).toHaveLength(1);
  expect(c.chart.overrideIndicator).toHaveBeenCalledTimes(draws+1);
  expect(c.snap().boxes).toBe(old.boxes);
  expect(c.snap().trades).toBe(old.trades);
  expect(c.published.mock.calls[c.published.mock.calls.length-1]?.[0].activeSettings.boxFillOpacity).toBe(.23);
  expect(c.busy()).toBe(false);
  c.settings({boxFillOpacity:.15,enableDP:false});
  expect(c.requests).toHaveLength(2);
  await c.finish(1);
  expect(c.snap().activeSettings.enableDP).toBe(false);
});

it('applies the newest style to an in-flight refresh and skips disabled ticks',async()=>{
  const c=mountChart();
  c.settings({boxFillOpacity:.22});
  expect(c.requests).toHaveLength(1);
  await c.finish(0);
  expect(c.snap().activeSettings.boxFillOpacity).toBe(.22);
  c.settings({enabled:false});
  const old=c.snap();
  vi.advanceTimersByTime(1200);
  c.render(105);
  expect(c.snap()).toBe(old);
  c.settings({enabled:true});
  expect(c.requests).toHaveLength(2);
});

it('toggles showRtpLines and showEngulfLabels without recompute or ledger reset (N-89)',async()=>{
  const c=mountChart();
  await c.finish(0);
  const old=c.snap();
  const draws=c.chart.overrideIndicator.mock.calls.length;
  const scopeBefore=tradeLedgerScopeKey('XAUUSD','5m',useFlagProStore.getState().settings,false);

  c.settings({showRtpLines:false,showEngulfLabels:false});
  expect(c.requests).toHaveLength(1);
  expect(c.chart.overrideIndicator).toHaveBeenCalledTimes(draws+1);
  expect(c.snap().boxes).toBe(old.boxes);
  expect(c.snap().trades).toBe(old.trades);
  expect(c.snap().activeSettings.showRtpLines).toBe(false);
  expect(c.snap().activeSettings.showEngulfLabels).toBe(false);

  const scopeAfter=tradeLedgerScopeKey('XAUUSD','5m',useFlagProStore.getState().settings,false);
  expect(scopeAfter).toBe(scopeBefore);

  const container=document.createElement('div');
  document.body.appendChild(container);
  const root=createRoot(container);
  act(()=>{ root.render(React.createElement(FlagProSidebarPanel)); });

  const rtpQuickBtn=Array.from(container.querySelectorAll('button')).find((b)=>b.textContent?.includes('نمایش RTP'));
  const engQuickBtn=Array.from(container.querySelectorAll('button')).find((b)=>b.textContent?.includes('نمایش ENG'));
  expect(rtpQuickBtn).toBeTruthy();
  expect(engQuickBtn).toBeTruthy();

  act(()=>{ rtpQuickBtn!.click(); });
  expect(useFlagProStore.getState().settings.showRtpLines).toBe(true);
  act(()=>{ engQuickBtn!.click(); });
  expect(useFlagProStore.getState().settings.showEngulfLabels).toBe(true);

  // Open bottom accordion to verify explicit display checkboxes alongside detection toggles
  const bottomAccordion=Array.from(container.querySelectorAll('button')).find((b)=>
    b.textContent?.includes('امتداد باکس‌ها، DP و نام‌گذاری')
  );
  expect(bottomAccordion).toBeTruthy();
  act(()=>{ bottomAccordion!.click(); });
  expect(container.textContent).toContain('نمایش خطوط RTP روی چارت');
  expect(container.textContent).toContain('نمایش برچسب‌های ENG روی چارت');

  act(()=>{ root.unmount(); });
  container.remove();
});
