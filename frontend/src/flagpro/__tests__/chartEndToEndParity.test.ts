import { expect, it, vi } from 'vitest';
import { chartInput, readBeforeLedger, readReference, sampleBars } from './fixtures/chartReference';
import { ChartWorkerClient } from '../overlay/chartWorkerClient';
import { TestChartWorker } from './fixtures/threadWorker';
import { applyTradeLedger, createTradeLedger, tradeLedgerScopeKey } from '../engine/tradeLedger';
import { runFlagProPipeline } from '../engine/pipeline';

it.each([true,false])('matches every ordered step including transient nodes (worker=%s)', async threaded=>{
  const reference=readReference();
  const raw=readBeforeLedger();
  let index=0;
  const bars=sampleBars();
  vi.stubGlobal('Worker',threaded ? TestChartWorker : undefined);
  vi.spyOn(Date,'now').mockReturnValue(Date.UTC(2026,11,1));
  const history:string[]=[];
  const client=new ChartWorkerClient();
  try {
    for(const [tf,entry,replay] of [
      ['5m','1m',false],['1m','1m',true],['15m','5m',true]
    ] as const){
      const ledger=createTradeLedger();
      const jobs=reference.steps.filter(step=>step.key.startsWith(tf+'/')).map(step=>{
        const count=Number(step.key.split('/')[1]);
        const input=chartInput(bars.slice(0,count),tf,replay,entry);
        return {step,input,task:client.run(input).then(result=>{history.push(step.key);return result;})};
      });
      for(const {step,input,task} of jobs){
        const result=await task;
        if(!result) throw Error(step.key);
        expect(result,step.key).toStrictEqual(raw[index++]);
        const snapshot=step.key.endsWith('/drop') ?
          {...result,boxes:[],visibleBoxes:[],trades:[],allEvaluatedTrades:[]} : result;
        const actual=applyTradeLedger({ledger,snapshot,nowMs:result.maxTimeMs,
          scopeKey:tradeLedgerScopeKey(input.symbol,tf,input.settings,replay),
          exitCandles:input.mtfCandles[entry]!,settings:input.settings,pointSize:.01,pipSize:.1});
        expect(result,step.key).toStrictEqual(step.before);
        expect(actual,step.key).toStrictEqual(step.after);
      }
    }
    const keys=reference.steps.map(s=>s.key);
    expect(history).toStrictEqual(keys);
    expect(history.slice(1)).not.toStrictEqual(keys);
    expect([...history,history[0]]).not.toStrictEqual(keys);
    if(threaded) expect(TestChartWorker.responses).toBe(keys.length);
    for(const n of [450,451,452,250,450]){
      const input=chartInput(bars.slice(0,n),'5m',true);
      input.settings.zoneLock={allowedTfs:['M5','M15'],allowedHours:Array.from({length:24},(_,i)=>i),
        selectedZoneKeys:[],side:'ALL',grouping:'exact',exitModel:'scale_out_be',appliedAtMs:1};
      expect(await client.run(input)).toStrictEqual(runFlagProPipeline(input));
    }
  } finally { client.close();vi.restoreAllMocks();vi.unstubAllGlobals(); }
},120000);
