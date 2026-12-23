// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect,it,vi } from 'vitest';
import { mountChart } from './fixtures/chartMount';
import { tradeLedgerScopeKey } from '../engine/tradeLedger';
import { useFlagProStore } from '../store/useFlagProStore';
import { FlagProSidebarPanel } from '../ui/FlagProSidebarPanel';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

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
