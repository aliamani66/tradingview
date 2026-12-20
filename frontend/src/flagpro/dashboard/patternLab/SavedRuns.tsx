import React,{useEffect,useState} from 'react';
import {patternLabApi,type LabSummary,type LabRun} from './patternLabApi';
import {formatWholeDollar} from '../dashboardFormat';
import {RefreshCw} from 'lucide-react';

export function SavedRuns({runId,revision,busy,open}:{runId:string;revision:number;busy:boolean;open:(row:LabRun)=>void}) {
  const [rows,setRows]=useState<LabSummary[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    let current=true;
    setError('');
    patternLabApi.listRuns(runId).then(list=>{if(current)setRows(list)})
      .catch(()=>{if(current)setError('فهرست سرور در دسترس نیست. اجرای محلی ممکن است.')});
    return ()=>{current=false};
  },[runId,revision,refresh]);
  async function select(row:LabSummary,remove=false) {
    setLoading(true);setError('');
    try {
      if(remove) {
        await patternLabApi.deleteRun(row.id);
        setRows(list=>list.filter(r=>r.id!==row.id));
      } else open(await patternLabApi.getRun(row.id));
    } catch(e){setError(String(e))}
    finally{setLoading(false)}
  }
  return <fieldset disabled={busy||loading} className="fp-card p-3 text-xs space-y-2">
    <div className="flex items-center justify-between"><strong>نتایج ذخیره‌شده / اجرای از راه دور</strong>
      <button className="fp-btn-secondary" aria-label="تازه‌سازی فهرست" onClick={()=>setRefresh(refresh+1)}><RefreshCw size={14}/></button></div>
    {error && <p className="fp-muted">{error}</p>}
    <div className="max-h-60 overflow-auto space-y-2">{rows.filter(r=>r.status!=='cancelled').map(row=>{
      const done=row.status==='completed';
      return <div key={row.id} className={'flex flex-wrap gap-3 p-2 items-center fp-subcard '+(done?'':'border-r-4 border-amber-400')}>
        <time>{new Date(row.created_at_ms).toLocaleString('fa-IR')}</time>
        {done ? <><span>{row.selected_count} قانون</span>
          <bdi className={'pl-num '+(row.net_money>=0?'fp-profit':'fp-loss')}>{formatWholeDollar(row.net_money,{signed:true})}</bdi>
          <span className={row.preview_only?'fp-warn':'fp-profit'}>{row.preview_only?'پیش‌نمایش':'رسمی'}</span></> :
          <strong className="fp-warn">اجرای ناتمام پیدا شد · {row.units_done} از {row.units_total} گام ذخیره شده</strong>}
        <button className="fp-btn-secondary ms-auto" onClick={()=>select(row)}>{done?'بارگذاری':row.units_done===row.units_total?'تکمیل گزارش':'ادامه از گام '+(row.units_done+1)}</button>
        <button className="fp-btn-secondary fp-loss" onClick={()=>select(row,true)}>{done?'حذف':'حذف اجرای ناتمام'}</button>
      </div>
    })}</div>
  </fieldset>
}
