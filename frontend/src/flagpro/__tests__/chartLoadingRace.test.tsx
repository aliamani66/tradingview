// @vitest-environment jsdom
import { expect,it,vi } from 'vitest';
import { mountChart } from './fixtures/chartMount';

it.each([true,false])('transfers loading to a tick, old finishes first %s',async oldFirst=>{
  const c=mountChart();
  expect(c.busy()).toBe(true);
  vi.advanceTimersByTime(1010);
  c.render(100.65);
  expect(c.requests).toHaveLength(2);
  if(oldFirst){await c.finish(0);expect(c.busy()).toBe(true);}
  await c.finish(1);
  if(!oldFirst) await c.finish(0);
  expect(c.published).toHaveBeenCalledTimes(1);
  expect(c.busy()).toBe(false);
});
it('ignores stale errors and closes on current error',async()=>{
  const c=mountChart();
  c.render(100,'B');
  await c.finish(0,true);
  expect(c.busy()).toBe(true);
  await c.finish(1,true);
  expect(c.busy()).toBe(false);
});
it.each(['off','close'])('invalidates pending data on %s',async action=>{
  const c=mountChart();
  action==='off'?c.settings({enabled:false}):c.close();
  expect(c.busy()).toBe(false);
  await c.finish(0);
  expect(c.published).not.toHaveBeenCalled();
});
