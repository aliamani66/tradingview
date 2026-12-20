import { it, expect, vi } from 'vitest';
import {addUtcMonthsClamped} from '../dashboard/patternLab/calendar';
import { asOfTrade, research,researchPlan } from '../dashboard/patternLab/research';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildFullSpanPatternLabFixture } from './fixtures/patternLab';
const f = buildFullSpanPatternLabFixture();
const input = {
  runId: 'probe', symbol: 'EURUSD', originMs: f.originMs, cutoffMs: f.researchEndMs,
  profile: buildResearchProfile(createDefaultPatternLabConfig()), rows: f.setups.filter(t => t.entryTimeMs < f.researchEndMs)
};
import * as outcomes from '../dashboard/patternLab/outcomes';
it('matches the pre-optimization multi-step ledger and transfer snapshot', async () => {
  const calls = vi.spyOn(outcomes,'buildModelOutcomes');
  const {today,selectedKeys,history,transfer} = await research(input);
  const snapshot = JSON.stringify([selectedKeys,today?.netMoney,today?.details.map(d=>d.cells.map(c=>c.ci95Low)),history,transfer]);
  let hash=0;
  for(let i=0;i<snapshot.length;i++) hash=(Math.imul(hash,31)+snapshot.charCodeAt(i))|0;
  expect([snapshot.length,hash]).toEqual([3729,763675112]);
  expect(calls).toHaveBeenCalledTimes(1);
},120000);

it('hides exits exactly at or beyond an inner boundary without changing cached trades',()=>{
 const t={isClosed:true,exitTimeMs:500,netMoney:200,netR:2} as const;
 for(const end of [499,500]) expect(asOfTrade(t as never,end)).toMatchObject({
   isClosed:false,exitTimeMs:0,netMoney:0,netR:null
 });
 expect(asOfTrade(t as never,501)).toBe(t);
});

it('schedules 28 separate test windows on the research portion of a ten-year calendar',()=>{
  const plan=researchPlan({...input,cutoffMs:addUtcMonthsClamped(input.originMs,96)});
  expect(plan.steps).toHaveLength(28);
  expect(plan.tasks).toHaveLength(1+28*(1+plan.families.length));
  expect(new Set(plan.tasks).size).toBe(plan.tasks.length);
});
