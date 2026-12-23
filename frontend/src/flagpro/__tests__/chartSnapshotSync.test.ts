// @vitest-environment jsdom
import {it,expect,vi} from 'vitest';
import {readReference} from './fixtures/chartReference';
import {publishFlagProSnapshot,subscribeFlagProSync} from '../sync/flagProSyncBus';
import type {FlagProComputedSnapshot} from '../types';

it('restores a lost version, duplicates, reordered/removed trades and fresh tabs without double encoding',()=>{
  vi.useFakeTimers();
  const channels=new Set<Channel>();
  const messages: any[]=[];
  class Channel {
    constructor(){channels.add(this);}
    onmessage?: (event: {data:unknown})=>void;
    postMessage(data:unknown) {
      messages.push(structuredClone(data));
      for(const ch of channels) if(ch!==this) ch.onmessage?.({data:structuredClone(data)});
    }
    close(){channels.delete(this);}
  }
  vi.stubGlobal('BroadcastChannel',Channel);
  const post=vi.fn(async()=>new Response('{}'));
  vi.stubGlobal('fetch',post);
  const storage=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw Error('quota');});
  const received:FlagProComputedSnapshot[]=[];
  const dashboard=()=>subscribeFlagProSync(m=>{if(m.type==='snapshot_updated') received.push(m.snapshot);});
  const closeChart=subscribeFlagProSync(()=>{},false);
  const closeDash=dashboard();
  const snap=readReference().steps[0].after;
  const compact={...snap,chartZigZag:[],boxes:[],visibleBoxes:[],independentPivots:[],rsLines:[]};
  const send=(s:typeof snap)=>{publishFlagProSnapshot(s);vi.advanceTimersByTime(350);};
  try {
    send(snap);
    const first=messages[messages.length-1];
    const [a,b,c,...rest]=snap.trades;
    const updated={...compact,trades:[c,a,{...a,slPrice:7},...rest],allEvaluatedTrades:[b,a]};
    send(updated);
    const patch=messages[messages.length-1];
    expect(patch.type).toBe('snapshot_patch');
    expect(JSON.stringify(patch).length).toBeLessThan(JSON.stringify(updated).length);
    expect(received[1]).toStrictEqual(updated);
    for(const ch of channels) ch.onmessage?.({data:first});
    expect(received).toHaveLength(2);
    for(const ch of channels) ch.onmessage?.({data:{...patch,version:patch.version+2,base:patch.version+1}});
    expect(messages.some(m=>m.type==='snapshot_request' && m.source===patch.source)).toBe(true);
    const closeNew=dashboard();
    expect(received[received.length-1]).toStrictEqual(updated);
    closeNew();
    const stringify=vi.spyOn(JSON,'stringify');
    vi.advanceTimersByTime(550);
    expect(stringify.mock.calls.filter(([s])=>s?.trades===updated.trades)).toHaveLength(1);
    expect(storage).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledOnce();
    send({...snap,symbol:'B'});
    expect(received[received.length-1].symbol).toBe('B');
  } finally {closeChart();closeDash();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();}
});
