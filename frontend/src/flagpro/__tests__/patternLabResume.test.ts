import { it, expect, vi } from 'vitest';
import { research,researchPlan } from '../dashboard/patternLab/research';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildFullSpanPatternLabFixture } from './fixtures/patternLab';
const f = buildFullSpanPatternLabFixture();
const input = {
  runId: 'probe', symbol: 'EURUSD', originMs: f.originMs, cutoffMs: f.researchEndMs,
  profile: buildResearchProfile(createDefaultPatternLabConfig()), rows: f.setups.filter(t => t.entryTimeMs < f.researchEndMs)
};
import type { UnitOutput } from '../dashboard/patternLab/research';
it('resumes saved windows in deterministic order',async()=>{
 const saved=new Map<string,UnitOutput>();
 const full=await research(input);
 const abort=new AbortController();
 const keys=researchPlan(input).tasks;
 await expect(research(input,{signal:abort.signal,onUnitComplete:(key,value)=>{
   saved.set(key,JSON.parse(JSON.stringify(value)));
   if(saved.size===Math.floor(keys.length/2)) abort.abort();
 }})).rejects.toThrow();
 expect(saved.size).toBeGreaterThan(0);
 const done=vi.fn();
 const resumed=await research(input,{initialUnits:saved,onUnitComplete:done});
 expect(done.mock.calls.map(c=>c[0])).toEqual(keys.slice(saved.size));
 expect(resumed).toEqual(full);
},120000);
