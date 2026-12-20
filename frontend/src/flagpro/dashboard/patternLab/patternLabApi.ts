import type { PatternLabConfig } from './contracts';
import { PATTERN_LAB_ALGORITHM_VERSION } from './config';
import { researchPlan, type ResearchInput, type ResearchResult, type UnitOutput } from './research';

export interface LabIdentity {
  run_id:string; symbol:string; profile_signature:string; algorithm_version:string;
  config:PatternLabConfig;
}
export interface LabSummary extends Omit<LabIdentity,'config'> {
  id:string; status:'running'|'paused'|'completed'|'error'|'cancelled';
  created_at_ms:number; units_total:number; units_done:number; selected_count:number;
  net_money:number; max_dd_money:number; preview_only:number;
}
export type LabRun = LabSummary & {config:PatternLabConfig; result:ResearchResult};
const base = (globalThis as {process?:{env?:Record<string,string>}}).process?.env?.PROCHARTS_API_BASE || 'http://127.0.0.1:8000';
const root = base.replace(/\/$/,'')+'/api/backtest/pattern-lab/runs';
const path = (id:string)=>'/'+encodeURIComponent(id);

async function request<T>(suffix:string,body?:unknown,method=body?'POST':'GET'):Promise<T> {
  const response=await fetch(root+suffix,{method,...(body ? {
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  }: {})});
  if(!response.ok) throw new Error((await response.json().catch(()=>null))?.detail || 'خطای سرور '+response.status);
  return response.json();
}

export const patternLabApi={
  listRuns:(id?:string)=>request<LabSummary[]>(id?'?run_id='+encodeURIComponent(id):''),
  getRun:(id:string)=>request<LabRun>(path(id)),
  deleteRun:(id:string)=>request<{deleted:boolean}>(path(id),undefined,'DELETE'),
  saveRun(payload:LabIdentity & {result:ResearchResult},startedId?:string):Promise<LabSummary> {
    return startedId ? this.finalizeRun(startedId,payload.result) : request<LabSummary>('',payload);
  },
  startRun:(payload:LabIdentity & {units_total:number;resume_pl_run_id?:string})=>
    request<LabSummary & {checkpoints:Record<string,UnitOutput>}>('/start',payload),
  saveUnit:(id:string,unit_key:string,payload:UnitOutput)=>request<LabSummary>(path(id)+'/unit',{unit_key,payload}),
  finalizeRun:(id:string,result:ResearchResult)=>request<LabSummary>(path(id)+'/finalize',{result}),
  updateStatus:(id:string,status:'paused'|'error'|'cancelled')=>request<LabSummary>(path(id)+'/status',{status},'PATCH')
};

export function identity(input:ResearchInput,config:PatternLabConfig):LabIdentity {
  return {run_id:input.runId,symbol:input.symbol,profile_signature:input.profile.signature,
    algorithm_version:PATTERN_LAB_ALGORITHM_VERSION,config};
}

export function checkIdentity(run:LabSummary,input:ResearchInput) {
  if(run.run_id!==input.runId || run.symbol!==input.symbol || run.profile_signature!==input.profile.signature ||
    run.algorithm_version!==PATTERN_LAB_ALGORITHM_VERSION)
    throw new Error('بک‌تست، تنظیمات یا نسخهٔ موتور با اجرای ذخیره‌شده سازگار نیست.');
}

export async function beginCheckpoints(input:ResearchInput,config:PatternLabConfig,resume?:string) {
  const units_total=researchPlan(input).tasks.length;
  const row=await patternLabApi.startRun({...identity(input,config),units_total,resume_pl_run_id:resume});
  checkIdentity(row,input);
  const initialUnits=new Map(Object.entries(row.checkpoints));
  return {id:row.id,initialUnits,units_total};
}
