import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error Node types are not in the browser project
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error Sidecar module
import { openStructureCache } from '../../../scripts/backtestStructureCache.mjs';
import { runBacktestInWorkers, runBacktestSync, type WorkerRequest, type WorkerResponse } from '../backtest/runner';
import { buildBacktestSettings } from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';
import { XAUUSD_1M_2026_11_20 } from './fixtures/xauusd1m20261120';

const input = (stepSec: 60 | 300) => {
  const m1 = structuredClone(XAUUSD_1M_2026_11_20);
  return { m1, workers: 3, spec: {
    id:'replay',symbol:'XAUUSD',fromMs:m1[20].timestamp,toMs:m1[125].timestamp,
    stepSec,spreadPips:0.8,htfAlignment:'ny_close' as const,warmupMs:20*60000,runoffMs:15*60000,
    pointSize:0.01,digits:2,settings:buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS,{stepSec}),
  }};
};

async function install(storage: unknown) {
  const scope = {
    __walkCache:storage,
    onmessage: (_e:{data:WorkerRequest})=>{},
    postMessage: (_msg:WorkerResponse)=>{},
  };
  vi.stubGlobal('self',scope);
  await import('../backtest/backtest.worker');
  const costs: number[] = [];
  vi.stubGlobal('Worker',class {
    onmessage?: (e:{data:WorkerResponse})=>void;
    terminate(){}
    postMessage(req:WorkerRequest) {
      scope.postMessage = msg=>{
        if (msg.type === 'done') costs.push(msg.sample!.steps.length);
        this.onmessage?.({data:structuredClone(msg)});
      };
      scope.onmessage({data:structuredClone(req.type==='walk'?{...req,measureSteps:true}:req)});
    }
  });
  return costs;
}

afterEach(()=>{ vi.unstubAllGlobals(); vi.resetModules(); });
describe('raw segment replay through the actual walk and finalize handlers',()=>{
  it.each([60,300] as const)('reuses parallel warmup at %i seconds when only the end changes',async step=>{
    const db=new DatabaseSync(':memory:');
    try {
      const costs = await install(openStructureCache(db,'worker'));
      const p = { ...input(step), separateWarmup: true, idleWorkers: [] as Worker[] };
      p.spec.warmupMs=60*60000;
      p.spec.fromMs=p.m1[60].timestamp;
      const check = async () => {
        costs.length=0;
        const expected = runBacktestSync({...p,segments:3});
        const result = await runBacktestInWorkers(p);
        expect(result.trades).toStrictEqual(expected.trades);
        expect(result.timelines).toStrictEqual(expected.timelines);
        expect(result.warmupSpentNodeKeys).toStrictEqual(expected.warmupSpentNodeKeys);
        expect(p.idleWorkers.length).toBeLessThanOrEqual(3);
      };
      await check();
      expect(costs.filter(n=>n>0)).toHaveLength(6);
      p.spec.toMs-=20*60000;
      p.spec.spreadPips=1.8;
      await check();
      expect(costs.slice(0,3)).toEqual([0,0,0]);
      expect(costs.slice(3).some(n=>n>0)).toBe(true);
      await check();
      expect(costs).toEqual([0,0,0,0,0,0]);
    } finally {db.close()}
  });
  it.each([60,300] as const)('recomputes all trade fields and skips valid %i second segments',async step=>{
    const db = new DatabaseSync(':memory:');
    try {
      const storage = openStructureCache(db,'worker');
      const costs = await install(storage);
      const params = input(step);
      const check = async () => {
        costs.length = 0;
        const expected = runBacktestSync({...params,segments:3});
        const actual = await runBacktestInWorkers(params);
        expect(actual.trades).toStrictEqual(expected.trades);
        expect(actual.timelines).toStrictEqual(expected.timelines);
        expect(actual.warmupSpentNodeKeys).toStrictEqual(expected.warmupSpentNodeKeys);
        return actual;
      };
      const first=await check();
      expect(first.trades.length).toBeGreaterThan(0);
      expect(costs.every(x=>x>0)).toBe(true);
      params.spec.spreadPips=1.8;
      await check();
      expect(costs).toEqual([0,0,0]);
      params.spec.settings.limitExpirationBars=1;
      await check();
      expect(costs).toEqual([0,0,0]);
      params.spec.settings.slFixedPips=14;
      await check();
      expect(costs).toEqual([0,0,0]);
      db.exec('DELETE FROM segments WHERE rowid=(SELECT min(rowid) FROM segments)');
      await check();
      expect(costs.filter(x=>x>0)).toHaveLength(1);
      params.spec.settings.enableSwap = !params.spec.settings.enableSwap;
      await check();
      expect(costs.filter(x=>x>0)).toHaveLength(3);
    } finally {db.close()}
  });
  it('keeps processing if the cache cannot be opened, read or written',async()=>{
    const fail=()=>{throw Error('cache unavailable')};
    const costs=await install({key:()=> 'key',get:fail,set:fail});
    const p=input(60);
    const actual=await runBacktestInWorkers(p);
    expect(actual.trades).toStrictEqual(runBacktestSync({...p,segments:3}).trades);
    expect(costs.filter(x=>x>0)).toHaveLength(3);
  });
});
