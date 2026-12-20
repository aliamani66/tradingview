import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {vi,afterEach} from 'vitest';
import {PatternLabWorkspace,type PatternLabLiveContext} from '../../dashboard/patternLab/PatternLabWorkspace';
import {createDefaultPatternLabConfig} from '../../dashboard/patternLab/config';
import {buildResearchProfile} from '../../dashboard/patternLab/profile';
import {buildFullSpanPatternLabFixture} from './patternLab';
import {patternLabApi} from '../../dashboard/patternLab/patternLabApi';
import * as runner from '../../dashboard/patternLab/runResearch';
import {research} from '../../dashboard/patternLab/research';
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
const f=buildFullSpanPatternLabFixture();
const config=createDefaultPatternLabConfig();
const profile=buildResearchProfile(config);
const rows=f.setups.filter(t=>t.entryTimeMs<f.researchEndMs);
const input={runId:'probe',originMs:f.originMs,cutoffMs:f.researchEndMs,symbol:'EURUSD',rows,profile};
export const saved={id:'saved',run_id:'probe',symbol:'EURUSD',status:'paused',units_done:2,units_total:5,
  config,profile_signature:profile.signature,algorithm_version:'pl-v1',created_at_ms:1,net_money:0,selected_count:0,preview_only:1};
export const result=()=>research(input);
export const vault=vi.fn(()=>[]);
const ctx={sourceCheck:{canStart:true},runId:'probe',runName:'sample',symbol:'EURUSD',isRunSource:true,
  minTimeMs:f.originMs,maxTimeMs:f.researchEndMs-1,vaultEndMs:f.researchEndMs+1,
  devTrades:rows,moneyCfg:config.money,readVaultTrades:vault,exposureStatus:'fresh'} as unknown as PatternLabLiveContext;
let root:ReturnType<typeof createRoot>;
export const button=(s:string)=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.includes(s))!;
export const click=async(s:string)=>{await act(async()=>button(s).click())};
export async function mount(node=<PatternLabWorkspace ctx={ctx}/>){
 document.body.innerHTML='<main></main>';
 root=createRoot(document.querySelector('main')!);
 await act(async()=>root.render(node));
}
export function mocks(status='paused'){
 vi.spyOn(patternLabApi,'listRuns').mockResolvedValue([{...saved,status}] as never);
 return vi.spyOn(runner,'runResearch').mockImplementation(async()=>result());
}
afterEach(()=>{if(root) act(()=>root.unmount());vi.restoreAllMocks();vault.mockClear()});
