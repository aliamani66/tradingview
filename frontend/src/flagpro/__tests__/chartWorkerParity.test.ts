import {it,expect,vi,afterEach} from 'vitest';
import {ChartWorkerClient, type ChartRequest} from '../overlay/chartWorkerClient';
import {runFlagProPipeline} from '../engine/pipeline';
import {chartInput,sampleBars} from './fixtures/chartReference';

export class FakeWorker {
  static created:FakeWorker[]=[];
  sent:ChartRequest[]=[];
  onmessage?: (e:{data:unknown})=>void;
  onerror?: (e:{preventDefault:()=>void})=>void;
  constructor(){FakeWorker.created.push(this);}
  postMessage(req:ChartRequest){this.sent.push(structuredClone(req));}
  respond(i=0,offset=0){
    const req=this.sent[i];
    this.onmessage?.({data:{seq:req.seq+offset,snapshot:runFlagProPipeline(req.input)}});
  }
  terminate=vi.fn();
}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();FakeWorker.created=[];});
it('serializes immutable inputs, ignores unrelated replies and retries once on a worker failure',async()=>{
  vi.stubGlobal('Worker',FakeWorker);
  vi.spyOn(Date,'now').mockReturnValue(123);
  const c=new ChartWorkerClient();
  const a=chartInput(sampleBars(140)),b=chartInput(sampleBars(200));
  const old=runFlagProPipeline(b);
  const one=c.run(a),two=c.run(b);
  b.chartCandles.length=0;
  const w=FakeWorker.created[0];
  expect(w.sent.length).toBe(1);
  w.respond(0,1);
  expect(w.sent.length).toBe(1);
  w.respond();
  expect(await one).toStrictEqual(runFlagProPipeline(a));
  w.respond();
  w.onerror!({preventDefault:()=>{}});
  expect(await two).toStrictEqual(old);
  expect(w.terminate).toHaveBeenCalledOnce();
  c.close();
});
it('cancels a backlog on unmount and isolates panes',async()=>{
  vi.stubGlobal('Worker',FakeWorker);
  const a=new ChartWorkerClient(), b=new ChartWorkerClient();
  const input=chartInput(sampleBars(100));
  const cancelled=[a.run(input),a.run(input)];
  const kept=b.run(input);
  a.close();
  expect(await Promise.all(cancelled)).toEqual([null,null]);
  FakeWorker.created[1].respond();
  expect((await kept)?.symbol).toEqual(input.symbol);
  b.close();
});
it('computes on the main thread if construction is unavailable',async()=>{
  vi.stubGlobal('Worker',class { constructor(){throw Error('disabled');} });
  vi.spyOn(Date,'now').mockReturnValue(123);
  const c=new ChartWorkerClient(), input=chartInput(sampleBars(120));
  expect(await c.run(input)).toStrictEqual(runFlagProPipeline(input));
  c.close();
});
