import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, vi } from 'vitest';
import type { Chart } from 'klinecharts';
import { DEFAULT_FLAGPRO_SETTINGS, type FlagProSettings } from '../../types';
import { useFlagProStore as store } from '../../store/useFlagProStore';
import { useFlagProChartMount } from '../../overlay/useFlagProChartMount';
import { loadMtfCandleBundle, type LoadedMtfBundleResult } from '../../engine/mtfDataManager';
import { publishFlagProSnapshot } from '../../sync/flagProSyncBus';

vi.mock('../../engine/mtfDataManager', async importOriginal => ({
  ...await importOriginal<typeof import('../../engine/mtfDataManager')>(), loadMtfCandleBundle:vi.fn()
}));
vi.mock('../../sync/flagProSyncBus', async importOriginal => ({
  ...await importOriginal<typeof import('../../sync/flagProSyncBus')>(),
  publishFlagProSnapshot:vi.fn(), subscribeFlagProSync:()=>()=>{}
}));
vi.mock('../../overlay/flagProCanvasLayer', () => ({
  ensureFlagProIndicatorRegistered:vi.fn(), FLAGPRO_INDICATOR_NAME:'FP',
  setFlagProPaneRenderPayload:vi.fn(),getFlagProHitBoxAtPoint:vi.fn()
}));

const cleanups: (()=>void)[] = [];
afterEach(()=>{
  cleanups.splice(0).forEach(f=>f());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

export function mountChart() {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  store.setState({settings:structuredClone(DEFAULT_FLAGPRO_SETTINGS), snapshotsByPane:{}, isComputingByPane:{}});
  const requests: {ok:()=>void,fail:()=>void}[]=[];
  vi.mocked(loadMtfCandleBundle).mockImplementation(()=>new Promise<LoadedMtfBundleResult>((resolve,reject)=>{
    requests.push({ok:()=>resolve({mtfCandles:{},historicalSegments:{}}),fail:()=>reject(Error('offline'))});
  }));
  const chart = {createIndicator:vi.fn(),overrideIndicator:vi.fn()};
  const chartRef = {current: chart as unknown as Chart};
  const candles = Array.from({length:10},(_,i)=>({timestamp:60000*(i+1),open:100,high:101,low:99,close:100,volume:1}));
  function Pane({bid,symbol}:{bid:number,symbol:string}){
    useFlagProChartMount({paneId:'pane-1',chartRef,containerRef:{current:null},symbol,timeframe:'1m',candles,
      liveTick:{symbol,tf:'1m',bid,ask:bid+.1,server_time_ms:605000,spread_points:10}});
    return null;
  }
  const root=createRoot(document.createElement('div'));
  let open=true;
  const close=()=>{if(open) act(()=>{root.unmount();open=false;});};
  cleanups.push(close);
  const render=(bid=100,symbol='A')=>act(()=>{root.render(<Pane bid={bid} symbol={symbol}/>);});
  render();
  return {render,close,requests,chart,published:vi.mocked(publishFlagProSnapshot),
    settings:(patch:Partial<FlagProSettings>)=>act(()=>{store.getState().updateSettings(patch);}),
    busy:()=>store.getState().isComputingByPane['pane-1'],
    snap:()=>store.getState().snapshotsByPane['pane-1'],
    finish:(i:number,fail=false)=>act(async()=>{fail?requests[i].fail():requests[i].ok();})};
}
