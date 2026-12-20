import { createDefaultPatternLabConfig } from '../src/flagpro/dashboard/patternLab/config';
import { buildResearchProfile, canonicalJson } from '../src/flagpro/dashboard/patternLab/profile';
import { buildFullSpanPatternLabFixture } from '../src/flagpro/__tests__/fixtures/patternLab';
import { packResearch } from '../src/flagpro/dashboard/patternLab/researchTransport';
import { createPatternLabWorkerClient } from '../src/flagpro/dashboard/patternLab/workerClient';
import { research, type performTask } from '../src/flagpro/dashboard/patternLab/research';
import { computeWorkerPoolCapacity } from '../src/flagpro/dashboard/patternLab/workerPool';

export async function measureWorkers(output: HTMLElement) {
  const f=buildFullSpanPatternLabFixture();
  const input={runId:'probe',symbol:'EURUSD',originMs:f.originMs,cutoffMs:f.researchEndMs,
    rows:f.setups.filter(t=>t.entryTimeMs<f.researchEndMs),profile:buildResearchProfile(createDefaultPatternLabConfig())};
  const packet=packResearch(input);
  const capacity=computeWorkerPoolCapacity({hardwareConcurrency:navigator.hardwareConcurrency});
  let reference='';
  output.innerText='Rows '+input.rows.length+' / available '+capacity+' / buffer '+packet.values.byteLength+' bytes';
  const median=(xs:number[])=>xs.sort((a,b)=>a-b)[1].toFixed(1);
  for (const requested of [1,4,8,12,16]) {
    const times:number[]=[],lags:number[]=[],cancels:number[]=[];
    let peak=0, pairs=0, rules=0, calls=0;
    for (let i=0;i<3;i++) {
      const client=createPatternLabWorkerClient(()=>new Worker(new URL('../src/flagpro/dashboard/patternLab/patternLab.worker.ts',import.meta.url),{type:'module'}));
      const start=performance.now();
      let last=start,lag=0;
      const tick=()=>{const now=performance.now();lag=Math.max(lag,now-last-20);last=now};
      const timer=setInterval(tick,20);
      try {
        const {peakConcurrency,...report}=await research(input,{concurrency:Math.min(capacity,requested),execute:task=>{
          calls++;
          return client.start<ReturnType<typeof performTask>>({jobId:'test_'+task,signature:input.profile.signature,
            payload:{kind:'research',...packet,task,allowedMaxTimeMs:input.cutoffMs,hasVaultData:false}});
        }});
        tick();
        times.push(performance.now()-start);
        lags.push(lag);
        peak=Math.max(peak,peakConcurrency);
        const serialized=canonicalJson(report);
        reference ||= serialized;
        if(reference!==serialized) throw new Error('Divergent report at '+requested);
        pairs=report.counts?.pairsTested??0;
        rules=report.counts?.scorable??0;
        const pending=client.start({jobId:'cancel',signature:input.profile.signature,
          payload:{kind:'research',...packet,task:'today',allowedMaxTimeMs:input.cutoffMs,hasVaultData:false}});
        const t=performance.now();
        client.cancel('cancel');
        await pending.then(()=>{throw new Error('cancel failed')},e=>{if(!String(e).includes('cancelled'))throw e});
        cancels.push(performance.now()-t);
      } finally {clearInterval(timer); client.dispose()}
    }
    output.innerText+='\nlimit '+requested+' peak '+peak+' median ms '+median(times)+' lag '+median(lags)+' cancel '+median(cancels)+' rules '+rules+' pairs '+pairs+' calls '+calls+' parity OK';
  }
  output.innerText+='\nDONE';
}
