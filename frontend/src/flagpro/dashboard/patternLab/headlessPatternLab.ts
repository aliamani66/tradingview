import { backtestApi } from '../../backtest/backtestApi';
import { runToSnapshot } from '../dataSource';
import { runIssue } from './runIssue';
import { splitPatternLabDataset } from './split';
import { createDefaultPatternLabConfig } from './config';
import { buildResearchProfile } from './profile';
import { runResearch } from './runResearch';
import { beginCheckpoints, checkIdentity, identity, patternLabApi } from './patternLabApi';
import type { ResearchInput, ResearchResult, ResearchOptions } from './research';
import type { PatternLabRiskCap } from './contracts';

const flags = {
  run:'run-id latest symbol max-open-risk max-open-risk-unit max-dd max-dd-unit lot balance commission min-stop-pips concurrency no-save json resume',
  list:'run-id json',show:'id json'
};
export function parsePatternLabCliArgs([command,...args]:string[]) {
  if(command!=='run' && command!=='list' && command!=='show') throw Error('run | list | show');
  const values:Record<string,string>=Object.create(null);
  while(args.length) {
    const arg=args.shift()!;
    const key=arg.slice(2);
    if(!arg.startsWith('--') || !flags[command].split(' ').includes(key) || key in values) throw Error('گزینهٔ نامعتبر '+arg);
    const v=['json','latest','no-save'].includes(key)?'true':args.shift();
    if(!v || v.startsWith('--')) throw Error('مقدار لازم است '+arg);
    if(key.endsWith('-unit') && (!['pct','usd'].includes(v))) throw Error(arg);
    if(['lot','balance','commission','min-stop-pips','max-dd','max-open-risk','concurrency'].includes(key) &&
      (!Number.isFinite(+v) || +v<0 || (!+v && !['commission','min-stop-pips'].includes(key)) ||
        (key==='concurrency' && !Number.isSafeInteger(+v)))) throw Error(arg);
    values[key]=v;
  }
  if(command==='show' && !values.id) throw Error('--id');
  if(command==='run' && ((!values.resume && !values.latest && !values['run-id']) ||
    (values.latest && (values.resume || values['run-id'])) || (values.resume && values['no-save']) ||
    (values.symbol && !values.latest))) throw Error('--run-id | --latest | --resume');
  for(const key of ['max-dd','max-open-risk']) {
    if((values[key+'-unit'] && !values[key]) || (values[key+'-unit']!=='usd' && +values[key]>100)) throw Error(key);
  }
  return {command,values};
}

export async function runHeadlessPatternLabCli(argv:string[],deps:{
  stdout?:(s:string)=>void; createWorker?:()=>Worker;
  execute?:(input:ResearchInput,options:ResearchOptions)=>Promise<ResearchResult>;
}={}) {
  const {command,values:v}=parsePatternLabCliArgs(argv);
  const print=(obj:unknown)=>(deps.stdout??console.log)(JSON.stringify(obj,null,v.json?undefined:2));
  if(command==='list') return print(await patternLabApi.listRuns(v['run-id']));
  if(command==='show') return print(await patternLabApi.getRun(v.id));
  const saved=v.resume ? await patternLabApi.getRun(v.resume) : undefined;
  const id=v['run-id'] ?? saved?.run_id ?? (await backtestApi.listRuns(v.symbol))
    .filter(r=>!runIssue(r)).sort((a,b)=>b.createdAtMs-a.createdAtMs)[0]?.id;
  if(!id) throw Error('بک‌تست کامل پیدا نشد.');
  const run=await backtestApi.getRun(id,{includeCarry:false});
  const issue=runIssue(run);
  if(issue) throw Error(issue);
  const raw=runToSnapshot(run);
  const {devDataset,cutoffMs}=splitPatternLabDataset({pool:raw.allEvaluatedTrades?.length?raw.allEvaluatedTrades:raw.trades,
    minTimeMs:raw.minTimeMs,maxTimeMs:raw.maxTimeMs});
  const config=saved?.config ?? createDefaultPatternLabConfig();
  const cap=(key:string,previous:PatternLabRiskCap|null):PatternLabRiskCap|null=>v[key] ?
    {value:+v[key],unit:v[key+'-unit']==='usd'?'usd':'pct'}:previous;
  config.risk={maxOpenRisk:cap('max-open-risk',config.risk.maxOpenRisk),maxEquityDrawdown:cap('max-dd',config.risk.maxEquityDrawdown)};
  for(const [key,field] of Object.entries({lot:'lotSize',balance:'startingBalance',commission:'commissionPerLot','min-stop-pips':'minStopPips'} as const))
    if(v[key]) config.money={...config.money,[field]:+v[key]};
  const profile=buildResearchProfile(config);
  const rows=devDataset.rows.filter(r=>profile.allowedTimeframes.includes(r.tf) && profile.allowedDirections.includes(r.isBuy?'BUY':'SELL'));
  if(!rows.length) throw Error('فرصت پژوهشی وجود ندارد.');
  const input={runId:id,symbol:run.symbol,originMs:raw.minTimeMs,cutoffMs,profile,rows};
  if(saved) checkIdentity(saved,input);
  const save=!v['no-save'];
  const job=save ? await beginCheckpoints(input,config,v.resume) : undefined;
  let last=-1;
  const progress=(pct:number)=>{if(Math.floor(pct)>last) console.error((last=Math.floor(pct))+'%')};
  try {
    const options:ResearchOptions={
      concurrency:Number(v.concurrency)||undefined,initialUnits:job?.initialUnits,
      onUnitComplete:job?async(key,out)=>{await patternLabApi.saveUnit(job.id,key,out)}:undefined
    };
    const result=deps.execute ? await deps.execute(input,options) : await runResearch(input,'cli_'+Date.now(),
      new AbortController().signal,progress,{...options,createWorker:deps.createWorker});
    const stored=job ? await patternLabApi.saveRun({...identity(input,config),result},job.id) : null;
    print({plRunId:stored?.id??null,runId:id,symbol:input.symbol,selectedCount:result.selectedKeys.length,
      previewOnly:result.previewOnly,netMoney:result.today?.netMoney??0,maxDdMoney:result.today?.maxDdMoney??0,
      rules:result.today?.rules??[],stopReason:result.today?.stopReason??null});
  } catch(e) {
    if(job) await patternLabApi.updateStatus(job.id,'error').catch(()=>undefined);
    throw e;
  }
}
