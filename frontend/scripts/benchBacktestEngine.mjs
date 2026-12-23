// Run from frontend with Node 24. No network and no writes to the live stores.
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { gzipSync, gunzipSync } from 'node:zlib';
import { serialize, deserialize } from 'node:v8';
import { strict as assert } from 'node:assert';
import { parseArgs } from 'node:util';
import { bundleEngine, checkReference, digest, frontend, goldInput, reference, root, work } from './backtestReference.mjs';

const { values } = parseArgs({options:{
  suite:{type:'string',default:'baseline'}, workers:{type:'string',default:'2'},
  pairs:{type:'string',default:'3'}, sample:{type:'string',default:'all'},
}});
const { suite, sample } = values;
const workers = Number(values.workers), pairs = Number(values.pairs);
assert(Number.isInteger(workers) && workers >= 1 && workers <= 20);
assert(Number.isInteger(pairs) && pairs >= 1 && pairs <= 30);
assert(['baseline','replay','resume','sustained','warmup','pivots','geometry','roles','acceptance'].includes(suite));
const replay = ['replay','resume','warmup'].includes(suite);
assert(['all','gold','euro'].includes(sample));
const manifest = checkReference();
const dir = mkdtempSync(join(work,'bench-'));
const current = join(dir,'candidate');
await bundleEngine(current);
const helpers = join(dir,'helpers.mjs');
await build({absWorkingDir:frontend,stdin:{contents:`
  export * from './src/flagpro/__tests__/fixtures/backtestExact';
  export * from './src/flagpro/__tests__/fixtures/backtestMetrics';
  export { mapRunSummary } from './src/flagpro/backtest/backtestApi';
`,loader:'ts',resolveDir:frontend},platform:'node',bundle:true,format:'esm',outfile:helpers});
const { assertExactRows, summarizeWorkerTimings, mapRunSummary } = await import(pathToFileURL(helpers));
const load = path => import(pathToFileURL(join(path,'engine.mjs')));
const old = await load(reference), candidate = await load(current);
const now = () => performance.now();
const file = (name,data) => writeFileSync(join(dir,name),data,{flag:'wx'});
const writeRows = (name,data) => file(name,gzipSync(serialize(data),{level:1}));
const readRows = name => deserialize(gunzipSync(readFileSync(join(dir,name))));
const python = process.env.FLAGPRO_BENCH_PYTHON || join(root,'backend','.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

function openStore(folder) {
  const proc = spawn(python,['-B','-X','utf8',join(frontend,'scripts/backtestBenchStore.py'),
    join(folder,'backend/flagpro_service.py')],{stdio:['pipe','pipe','inherit'],windowsHide:true});
  const exit = once(proc,'exit');
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  return {
    async call(action,payload) {
      proc.stdin.write(JSON.stringify({action,payload})+'\n');
      const line = await lines.next();
      if (line.done) throw Error('SQLite probe stopped during '+action);
      return JSON.parse(line.value);
    },
    async close() {
      proc.stdin.end();
      const [code] = await exit;
      assert.equal(code,0,'SQLite probe failed');
    },
  };
}

function workerClass(folder, jobs, measure) {
  const entry = pathToFileURL(join(folder,'worker.mjs')).href;
  const structureCache = folder === current && replay
    ? {path:join(dir,'walk.sqlite'), build:digest(readFileSync(join(folder,'worker.mjs')))}
    : undefined;
  return class {
    thread = new Worker(new URL('./backtestBenchWorker.mjs',import.meta.url),{workerData:{entry,structureCache}});
    constructor() {
      this.thread.on('error', e => this.onerror?.(e));
      this.thread.on('message', data => {
        if (data.type !== 'progress') {
          const end = now();
          jobs.push({phase:this.phase,start:this.start,end,work:data.elapsedMs??0,
            steps:data.sample?.steps??[],boxes:data.sample?.boxes??0,...data.probe});
        }
        this.onmessage?.({data});
      });
    }
    postMessage(data,transfer) {
      this.phase = data.type;
      this.start = now();
      if (measure && data.type === 'walk') data.measureSteps = true;
      this.thread.postMessage(data,transfer);
    }
    terminate(){void this.thread.terminate()}
  };
}

async function run(input,name,isReference,measure=false,enabled=true) {
  // Each run creates fresh workers that inherit the CLI environment at startup.
  if (suite==='pivots') process.env.FLAGPRO_HTF_LOCK_HINTS = !isReference && enabled ? '1' : '0';
  if (suite==='geometry') process.env.FLAGPRO_GEOMETRY = !isReference && enabled ? '1' : '0';
  if (suite==='roles') process.env.FLAGPRO_ROLES = !isReference && enabled ? '1' : '0';
  if (suite==='acceptance') {
    const on = !isReference && enabled ? '1' : '0';
    process.env.FLAGPRO_GEOMETRY = on;
    process.env.FLAGPRO_ROLES = on;
    process.env.FLAGPRO_HTF_LOCK_HINTS = '0';
    process.env.FLAGPRO_SLIDING_CAP = on;
    process.env.FLAGPRO_CASCADE_TIGHT = on;
    process.env.FLAGPRO_PRUNE_SPENT = on;
    process.env.FLAGPRO_FAST_TRADEPASS = on;
    process.env.FLAGPRO_FAST_SATURATED = on;
  }
  const pause = suite==='resume';
  const controller = new AbortController();
  const folder = isReference ? reference : current;
  const engine = isReference ? old : candidate;
  const store = openStore(isReference ? reference : root);
  const jobs = [], chunks = [];
  globalThis.Worker = workerClass(folder,jobs,measure);
  const {m1,spec} = input;
  let pages = 0, trades = 0, rawCount = 0, proofMs = 0, dbMs = 0, readMs = 0, loadMs = 0;
  let rssPeak = process.memoryUsage.rss();
  const sampleRss = () => {rssPeak = Math.max(rssPeak,process.memoryUsage.rss())};
  const timer = setInterval(sampleRss,25);
  const persist = (key,rows) => {
    const t = now();
    writeRows(name+'-'+key+'.gz',rows);
    proofMs += now()-t;
  };
  const api = {
    async startRun(p) {
      await store.call('start',{id:'probe',symbol:p.symbol,from_ms:p.fromMs,to_ms:p.toMs,step_sec:p.stepSec,
        spread_pips:p.spreadPips,htf_alignment:p.htfAlignment,chunk_days:p.chunkDays,chunks_total:p.chunksTotal,meta:p.meta});
    },
    async saveRunChunk(_,p) {
      const index = p.chunkIdx;
      const {htfCarry,nodeCarry,windowFromMs} = p.metaPatch;
      persist('carry-'+index,[{htfCarry,nodeCarry,windowFromMs}]);
      const {ms,result:r} = await store.call('save',{chunk_idx:index,from_ms:p.fromMs,to_ms:p.toMs,
        trades:p.trades,meta_patch:p.metaPatch});
      dbMs += ms;
      if (pause && index===0) controller.abort();
      Object.assign(chunks[index],{saveMs:ms,loadMs,seedMs:p.metaPatch.stats.telemetry.htfSeedMs});
      loadMs = 0;
      return {chunksDone:r.chunks_done,completedUntilMs:r.completed_until_ms,tradesCount:r.trades_count};
    },
    async finalizeRun(_,p) {
      const {ms,result:r} = await store.call('finish',p.metaPatch);
      dbMs += ms;
      pages = r.pages;
      return {tradesCount:r.trades_count};
    },
    async setRunStatus(_,status,meta){ await store.call('status',{status,meta}) },
  };
  try {
    const begin = now();
    const options = {
      separateWarmup:suite==='warmup' && !isReference,
      spec:structuredClone(spec),coresOverride:workers,api,
      engineSettings:{...old.DEFAULT_ENGINE_SETTINGS,workerMode:'manual',manualWorkers:workers,
        chunkDays:1,interChunkCooldownMs:0},signal:controller.signal,onProgress:()=>{},getAbortReason:()=> 'pause',
      loadM1:async (_sym,from,to)=>{
        const t = now(), slice = m1.filter(c=>c.timestamp>=from && c.timestamp<to);
        loadMs += now()-t;
        return slice;
      },
      executeChunk:async p=>{
        const start = now(), index = chunks.length;
        const res = await engine.runBacktestInWorkers(p);
        const t = res.stats.telemetry;
        const walk = jobs.filter(j=>j.phase==='walk');
        const metrics = summarizeWorkerTimings(walk);
        const finalized = summarizeWorkerTimings(jobs.filter(j=>j.phase==='finalize'));
        chunks.push({index,activeSteps:res.stats.steps,wallMs:now()-start,walkMs:t?.walkWallMs,
          mergeMs:t?.mergeMs,tradeWorkerMs:t?.tradeSimMs,finalizeWallMs:finalized.wallMs,
          extendMs:t?.openExtendMs,workers:t?.workerElapsedMs,steps:t?.workerStepsRun,
          cache:t?.segmentCache,
          warmupWalkMs:t?.warmupWalkMs,
          dispatchAndWaitMs:Math.max(0,metrics.wallMs-Math.max(0,...walk.map(j=>j.work))),
          gcMs:jobs.reduce((s,j)=>s+j.gcMs,0),heapBytes:walk.map(j=>j.heapBytes),
          ...(measure?{sample:metrics}:{})});
        jobs.length = 0;
        persist('trades-'+index,res.trades);
        persist('timeline-'+index,res.timelines);
        persist('spent-'+index,res.warmupSpentNodeKeys);
        rawCount += res.trades.length;
        return res;
      },
    };
    let result = await engine.runChunkedBacktest(options);
    if (pause) {
      assert.equal(result.status,'paused');
      const state = mapRunSummary((await store.call('resume',null)).result);
      assert.equal(state.chunksDone,1);
      result = await engine.runChunkedBacktest({...options,signal:new AbortController().signal,resumeFromRun:state});
    }
    assert.equal(result.status,'completed');
    for (let i=0;i<pages;i++) {
      const {ms,result:rows} = await store.call('page',i);
      readMs += ms;
      trades += rows.length;
      persist('page-'+i,rows);
    }
    assert.equal(result.tradesCount,trades);
    assert(trades>0 && rawCount>0,'empty benchmark');
    const totalMs = now()-begin-proofMs;
    sampleRss();
    return {name,pages,trades,rawCount,chunks,rssPeak,dbMs,readMs,totalMs,proofMs};
  } finally {
    clearInterval(timer);
    await store.close();
  }
}

function compare(a,b) {
  for (const k of ['pages','trades','rawCount']) assert.equal(a[k],b[k],k);
  assert.equal(a.chunks.length,b.chunks.length);
  for (const stage of ['trades','timeline','spent','carry','page']) {
    for(let i=0;i<(stage==='page'?a.pages:a.chunks.length);i++){
      const rows = r => readRows(r.name+'-'+stage+'-'+i+'.gz');
      assertExactRows(rows(a),rows(b),stage,i);
    }
  }
}

// Repeat the very same segment across two production-length recycling cycles.
// The fixed prefix bounds the workload so a slower late run isn't just more data.
async function sustained(input,key) {
  const {m1,spec} = input;
  const first = spec.fromMs-spec.warmupMs;
  const seedHtf = old.buildSeedHtfFromM1(m1,first,spec.htfAlignment);
  const args = {spec,workers,seedHtf,m1:m1.filter(c=>c.timestamp>=first)};
  const jobs = [], idleWorkers = [], records = [];
  globalThis.Worker = workerClass(reference,jobs,false);
  const expected = await old.runBacktestInWorkers(args);
  jobs.length = 0;
  globalThis.Worker = workerClass(current,jobs,true);
  try {
    for(let i=0;i<17;i++) {
      if(i && i%8===0) for(const worker of idleWorkers.splice(0)) worker.terminate();
      const start = now();
      const actual = await candidate.runBacktestInWorkers({...args,idleWorkers});
      const wallMs = now()-start;
      for (const field of ['trades','timelines','warmupSpentNodeKeys']) {
        assertExactRows(expected[field],actual[field],field,i);
      }
      const walked = jobs.filter(j=>j.phase==='walk');
      const metrics = summarizeWorkerTimings(walked);
      assert.equal(metrics.steps,actual.stats.steps);
      records.push({pass:i+1,fresh:i%8===0,wallMs,walk:metrics,workers:actual.stats.telemetry.workerElapsedMs,
        rssBytes:Math.max(...jobs.map(j=>j.rssBytes)),gcMs:jobs.reduce((s,j)=>s+j.gcMs,0),
        heapBytes:walked.map(j=>j.heapBytes)});
      jobs.length = 0;
    }
  } finally {for(const worker of idleWorkers) worker.terminate()}
  file(key+'-sustained.json',JSON.stringify(records,null,2));
  console.log(key,'same input, ms',records.map(r=>Math.round(r.wallMs)));
}

const cases = [];
if(sample!=='euro' && suite!=='resume') {
  for (const step of [60,300]) {
    const input = goldInput(old,step);
    assert.equal(digest(JSON.stringify(input)),manifest.inputs[step===60?0:1]);
    cases.push(['gold-'+step,input]);
  }
}
const eurFile = join(work,'eurusd-20261014.json');
if (sample==='euro' || (sample==='all' && existsSync(eurFile))) {
  const bytes = readFileSync(eurFile);
  assert.equal(digest(bytes),'704c4226cee8792222341f82361cffa9b9d948f797761e7870bae910c563b8ed');
  const m1 = JSON.parse(bytes);
  const minute = 60000;
  const spec = {...goldInput(old,60).spec,symbol:'EURUSD',digits:5,pointSize:0.00001,
    fromMs:m1.at(suite==='resume'?-1630:-420).timestamp,toMs:m1.at(-20).timestamp,warmupMs:200*minute,runoffMs:20*minute};
  cases.push(['euro',{m1,spec}]);
}

assert(cases.length,'no compatible benchmark fixture');
console.log('Evidence',dir);
const summary = {};
for(const [key,input] of cases){
  if(suite==='sustained') await sustained(input,key);
  if (replay) {
    const coldReference = await run(input,key+'-populate-reference',true);
    const cold = await run(input,key+'-populate',false);
    compare(coldReference,cold);
    assert(cold.chunks.every(c=>c.cache?.length && c.cache.every(s=>!s.hit && !s.error && s.bytes>0)));
    file(key+'-cold.json',JSON.stringify({coldReference,cold},null,2));
    input.spec.spreadPips=1.8;
  }
  writeRows(key+'-input.gz',input);
  const control = suite==='geometry' ? 'withoutGeometry' : suite==='roles' ? 'withoutRoles' : suite==='acceptance' ? 'rollbackAllOff' : 'withoutHints';
  const timings = {reference:[],candidate:[],[control]:[]};
  const records = [];
  let anchor;
  for(let i=0;i<pairs;i++){
    const order = ['reference','candidate'];
    if (suite==='pivots' || suite==='geometry' || suite==='roles' || suite==='acceptance') order.splice(1,0,control);
    if (i%2) order.reverse();
    for (const variant of order) {
      const base = variant==='reference';
      const report = await run(input,key+'-'+variant+'-'+i,base,false,variant!==control);
      if(replay && !base) {
        assert(report.chunks.every(c=>c.cache?.length && c.cache.every(s=>s.hit && !s.error)),
          'A compatible segment was walked again');
      }
      if(!anchor) anchor=report;
      else compare(anchor,report);
      records.push(report);
      timings[variant].push(report.totalMs);
    }
  }
  const probe = await run(input,key+'-profile',false,true);
  if(replay) assert(probe.chunks.every(c=>c.sample.steps===0));
  compare(anchor,probe);
  records.push(probe);
  const stats = xs => {
    xs.sort((a,b)=>a-b);
    const mid = Math.floor(xs.length/2);
    return {min:xs[0],median:(xs[mid]+xs[xs.length-1-mid])/2,max:xs.at(-1)};
  };
  summary[key] = {pairs,workers,fixture:digest(JSON.stringify(input)),trades:anchor.trades,pages:anchor.pages,
    reference:stats(timings.reference),candidate:stats(timings.candidate),
    ...(timings[control].length?{[control]:stats(timings[control])}:{}),
    samples:probe.chunks.map(c=>c.sample),records};
  console.log(key,JSON.stringify({...summary[key],records:undefined}));
  if (suite==='pivots') {
    const {benchHtfLocks} = await import('./benchHtfLocks.mjs');
    const locks = await benchHtfLocks(dir,input,pairs);
    if (key==='euro') assert(locks.calls>0, 'No HTF lock calls captured');
    summary[key].htfLocks = locks;
    console.log(key,'HTF locks',JSON.stringify({...locks,times:undefined}));
  }
}
file('report.json',JSON.stringify({suite,node:process.version,summary},null,2));
console.log('Exact raw, timeline, spent, carry and persisted page comparisons passed');
