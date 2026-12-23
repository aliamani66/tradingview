// @ts-expect-error Node test runner, project uses DOM typings
import {Worker as Thread} from 'node:worker_threads';
import {buildSync} from 'esbuild';
import type {ChartRequest, ChartResponse} from '../../overlay/chartWorkerClient';

// Execute the actual browser worker entry point in a separate JS realm, with a fixed clock.
export class TestChartWorker {
  static responses=0;
  thread: Thread;
  onmessage?: (e:{data:ChartResponse})=>void;
  onerror?: (e:Error)=>void;
  constructor(){
    const code=buildSync({entryPoints:['src/flagpro/overlay/flagProChart.worker.ts'],
      bundle:true,platform:'node',write:false,format:'cjs'}).outputFiles[0].text;
    this.thread=new Thread(`
      const port=require('node:worker_threads').parentPort;
      globalThis.self=globalThis;
      Date.now=()=>${Date.now()};
      self.postMessage=x=>port.postMessage(x);
      ${code}
      port.on('message', data=>self.onmessage({data}));
    `,{eval:true});
    this.thread.on('message',(data:ChartResponse)=>{
      if(data.snapshot) TestChartWorker.responses++;
      this.onmessage?.({data});
    });
    this.thread.on('error',(e:Error)=>{throw e;});
  }
  postMessage(req:ChartRequest){this.thread.postMessage(req);}
  terminate(){void this.thread.terminate();}
}
