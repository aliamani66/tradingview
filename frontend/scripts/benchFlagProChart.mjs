import { chartMarket } from './chartMarket.mjs';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

// No network, storage or market connection. Feed the live loader deterministic responses.
// For paired measurements only, substitute the five modified engine modules in memory.
// The remaining dependencies (including pre-existing local changes) stay identical.
const ref = process.env.CHART_ENGINE_REF;
if (ref && !/^[0-9a-f]{40}$/.test(ref)) throw Error('Expected a full engine commit ID');
const engine = await build({
  plugins: ref ? [{name:'reference',setup(b){
    b.onLoad({filter:/[\\/]engine[\\/](pipeline|chainEngine|tradeSimulator|reactionEngine|singleNodeSim)\.ts$/},args=>({
      contents:execFileSync('git',['show',ref+':frontend/src/flagpro/engine/'+basename(args.path)],{encoding:'utf8'}),
      loader:'ts',
    }));
  }}] : [],
  stdin: { contents: `
    export * from "./src/flagpro/types";
    export * from "./src/flagpro/engine/pipeline";
    export * from "./src/flagpro/engine/tradeLedger";
    export * from "./src/flagpro/engine/mtfDataManager";
    export {api} from "./src/services/api";`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node22'
});
const now = () => performance.now();
const quantile = (rows, q) => Object.fromEntries(Object.keys(rows[0]).map(k => {
  const values = rows.map(r => r[k]).sort((a,b) => a-b);
  return [k, +values[Math.ceil(q*values.length)-1].toFixed(2)];
}));
const code = engine.outputFiles[0].text;
const require = createRequire(import.meta.url);
const engineModule={exports:{}};
new Function('module','exports','require',code)(engineModule,engineModule.exports,require);
const {DEFAULT_FLAGPRO_SETTINGS:defaults,TF_TOP_DOWN_ORDER:tfs,FLAGPRO_TF_SECONDS:seconds,runFlagProPipeline:run,applyTradeLedger,createTradeLedger,tradeLedgerScopeKey,loadMtfCandleBundle:load,clearFlagProMtfCache:clear,resampleCandles,api}=engineModule.exports;
global.fetch=()=>{throw new Error('No requests allowed')};
const {tickMs, symbol, all}=chartMarket({api,resampleCandles,seconds});
async function bench(all,tf,settings,n=15,size=1500,save=true){
 clear();
 const ledger=createTradeLedger();
 if (all[tf].length < size) throw Error('Insufficient candles: '+tf+' '+size);
 const chartCache=ref || process.env.NO_CHART_CACHE ? undefined : engineModule.exports.createChartCache();
 const rows=[];
 let snap,compact,bundle,bytes=0;
 let first;
 for(let i=0;i<n+5;i++) {
   let candles=all[tf].slice(-size);
   let bar=candles.at(-1);
   const bid=Math.round((bar.close+[0.19,-0.32,0.27,-0.16,0.41][i%5])*100)/100;
   candles[candles.length-1]={...bar,high:Math.max(bar.high,bid),low:Math.min(bar.low,bid),close:bid};
   let input={symbol,chartTf:tf,chartCandles:candles,settings,pointSize:0.01,digits:2};
   const liveTick={symbol,bid,spread_points:16,server_time_ms:tickMs+i*1000};
   let t0=now();
   bundle=await load({...input,liveTick});
   let t1=now();
   const computed=run({...input,...bundle,chartCache});
   let t2=now();
   snap=applyTradeLedger({ledger,snapshot:computed,nowMs:computed.maxTimeMs,scopeKey:tradeLedgerScopeKey(symbol,tf,settings,false),exitCandles:bundle.mtfCandles[settings.entryTimeframe]||candles,settings,pointSize:computed.pointSize,pipSize:computed.pipSize});
   let t3=now();
   let jsonTime=0;
   if(save){
     compact={...snap,chartZigZag:[],boxes:[],visibleBoxes:[],independentPivots:[],rsLines:[]};
     let start=now();const a=JSON.stringify(compact);
     if(ref) JSON.stringify(compact);
     jsonTime=now()-start;
     if(i===n+4) bytes=Buffer.byteLength(a);
   }
   if(i===0)first=+(t3-t0).toFixed(1);
   if(i>=5) rows.push({load:t1-t0,pipeline:t2-t1,ledger:t3-t2,combined:t3-t0,json:jsonTime});
 }
 return {tf,size,n,first,boxes:snap.boxes.length,visible:snap.visibleBoxes.length,trades:snap.trades.length,bytes,
   pivotHits:chartCache?.pivotHits,exitHits:chartCache?.exits.hits,
   heapUsedMB:Math.round(process.memoryUsage().heapUsed/1048576),median:quantile(rows,.5),p95:quantile(rows,.95)};
}
console.log(JSON.stringify({node:process.version,cpu:os.cpus()[0].model,seed:431,warmup:5,engine:ref||'working-tree'}));
for (const size of [1500,6500]) {
  for (const tf of ['1m','5m','15m']) {
    if (process.argv[2] && process.argv[2]!==tf) continue;
    console.log(JSON.stringify(await bench(all,tf,defaults,Number(process.argv[3] || 30),size)));
  }
}
