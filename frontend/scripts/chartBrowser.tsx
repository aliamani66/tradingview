import React from 'react';
import { createRoot } from 'react-dom/client';
import { init, dispose } from 'klinecharts';
import { chartMarket } from './chartMarket.mjs';
import { api } from '../src/services/api';
import { FLAGPRO_TF_SECONDS as seconds } from '../src/flagpro/types';
import { resampleCandles } from '../src/flagpro/engine/mtfDataManager';
import { useFlagProStore } from '../src/flagpro/store/useFlagProStore';
import { useFlagProChartMount } from '../src/flagpro/overlay/useFlagProChartMount';

const post = window.fetch.bind(window);
const report = result => post('/result',{method:'POST',body:JSON.stringify(result)});
window.fetch = async () => new Response('{}');
const mode = new URLSearchParams(location.search).get('mode');
let workers = 0;
const heapMB = () => performance.memory && Math.round(performance.memory.usedJSHeapSize / 1048576);
const bytes = data => data && new TextEncoder().encode(JSON.stringify(data)).length;
let full, patch, posted=0;
const channelPost = BroadcastChannel.prototype.postMessage;
BroadcastChannel.prototype.postMessage = function (data) {
  if(data.type==='snapshot_updated') full=data;
  if(data.type==='snapshot_patch') patch=data;
  return channelPost.call(this,data);
};
const NativeWorker = window.Worker;
window.Worker = class extends NativeWorker {
  constructor(url,opts) {
    if(mode === 'fallback') throw Error('simulate worker unavailable');
    super(url,opts);
    workers++;
  }
  postMessage(data, ...options) {
    posted++;
    return super.postMessage(data, ...options);
  }
};
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
function Pane(props) {
  useFlagProChartMount(props);
  return null;
}
async function run(){
  const {all,symbol,tickMs} = chartMarket({api,resampleCandles,seconds});
  const real = api.getCandles;
  api.getCandles = async (...args) => {await sleep(1150);return real(...args);};
  const root = createRoot(document.querySelector('#root'));
  const panes = [1,2].map(n => {
    const el = document.body.appendChild(document.createElement('div'));
    el.style.cssText = 'height:340px;width:900px';
    const chart = init(el);
    const candles = all['5m'].slice(-1500);
    chart.applyNewData(candles);
    return {paneId:'pane-'+n,chartRef:{current:chart},containerRef:{current:el},
      symbol,timeframe:'5m',candles,symbolInfo:{digits:2,point:.01}};
  });
  const state = useFlagProStore.getState;
  function paint(i) {
    root.render(panes.map(p => <Pane key={p.paneId} {...p} liveTick={{symbol,
      bid:p.candles.at(-1).close + (i%2 ? 3 : -3),server_time_ms:tickMs+1000*i}}/>));
  }
  const done = async predicate => {
    const end = performance.now() + 20000;
    while(!predicate()) {if(performance.now()>end) throw Error('timed out'); await frame();}
    await frame();
  };
  paint(0);
  await done(()=>panes.every(p=>state().isComputingByPane[p.paneId]));
  await sleep(1000);
  paint(1);
  await done(()=>panes.every(p=>state().snapshotsByPane[p.paneId]));
  const stuck = panes.map(p=>state().isComputingByPane[p.paneId]);
  let last = performance.now(), maxGap=0, slow=0, frameId;
  const onFrame = () => {
    const now=performance.now(), gap=now-last;
    last=now; maxGap=Math.max(maxGap,gap);
    if(gap>50) slow++;
    frameId=requestAnimationFrame(onFrame);
  };
  onFrame();
  const elapsed=[], draw=[], heap=[heapMB()];
  for(let i=2;i<8;i++){
    await sleep(1050);
    const before = state().snapshotsByPane;
    const t=performance.now();
    paint(i);
    panes.forEach((p,j)=>p.chartRef.current.scrollByDistance(j?8:-8,120));
    await done(()=>panes.every(p=>state().snapshotsByPane[p.paneId]!==before[p.paneId]));
    const out=performance.now();
    await frame();
    elapsed.push(Math.round(out-t)); draw.push(Math.round(performance.now()-out));
    heap.push(heapMB());
  }
  cancelAnimationFrame(frameId);
  const counts=panes.map(p=>state().snapshotsByPane[p.paneId].trades.length);
  await sleep(450);
  const fullBytes=bytes(full), patchBytes=bytes(patch);
  const prior=state().snapshotsByPane['pane-1'];
  const focus=prior.visibleBoxes[0].id;
  const requests=posted;
  state().setFocusedBoxId(focus);
  state().updateSettings({boxFillOpacity:.23});
  await done(()=>state().snapshotsByPane['pane-1'].activeSettings.boxFillOpacity===.23);
  const style={focus:state().focusedBoxId===focus, sameRows:state().snapshotsByPane['pane-1'].trades===prior.trades,
    extraRequests:posted-requests};
  root.unmount();
  panes.forEach(p=>dispose(p.containerRef.current));
  await report({mode,workers,stuck,counts,elapsed,draw,slow,maxGap:Math.round(maxGap),heap,fullBytes,patchBytes,style,browser:navigator.userAgent});
}
run().catch(e=>report({error:String(e),stack:e.stack}));
