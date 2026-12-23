import { describe, expect, it } from 'vitest';
// @ts-expect-error Node backend library tested outside the browser build
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error Node sidecar module
import { openStructureCache, structureKey } from '../../../scripts/backtestStructureCache.mjs';
import { buildBacktestSettings } from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';

const request = () => ({
  type:'walk', spec:{id:'a', symbol:'EURUSD', digits:5, pointSize:1e-5, stepSec:60,
    warmupMs:60000, htfAlignment:'ny_close', spreadPips:0.8, settings:buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS)},
  segFromMs:60000, segToMs:240000, seedLastClosed:false,
  seedHtf:{'1h':[{timestamp:-3600000,open:1,high:2,low:0,close:1,volume:2}]},
  m1:new Float64Array([0,1,2,0,1,3,60000,1,2,0,1,3,120000,1,2,0,1,3]),
});
type Req = ReturnType<typeof request>;
describe('F-15 immutable walk-segment cache', () => {
  it('uses the entire walk input and the actual worker build', () => {
    const key = structureKey(request(),'build');
    const changes: ((r:Req)=>void)[] = [
      r=>r.m1[8]++, r=>r.m1[11]++, r=>r.seedHtf['1h'][0].high++, r=>r.seedLastClosed=true,
      r=>r.segFromMs++,r=>r.segToMs++,r=>r.spec.stepSec=300,r=>r.spec.digits++,r=>r.spec.pointSize*=2,
      r=>r.spec.symbol='XAUUSD',r=>r.spec.htfAlignment='epoch',r=>r.spec.settings.zigzag.depth++,
      r=>r.spec.settings.enableRS=!r.spec.settings.enableRS, r=>r.spec.settings.enableDP=!r.spec.settings.enableDP,
      r=>r.spec.settings.enableSwap=!r.spec.settings.enableSwap,
      r=>r.spec.settings.timeframes['1h'].showBoxes=!r.spec.settings.timeframes['1h'].showBoxes,
    ];
    for (const change of changes) {
      const r=request(); change(r);
      expect(structureKey(r,'build')).not.toBe(key);
    }
    const r=request();
    r.spec.id='new'; r.spec.spreadPips=1.8;
    r.spec.settings.slFixedPips++; r.spec.settings.limitExpirationBars++;
    expect(structureKey(r,'build')).toBe(key);
    expect(structureKey(r,'v2')).not.toBe(key);
  });

  it('isolates copies, rejects corrupt data and stores only the raw walk result', () => {
    const db = new DatabaseSync(':memory:');
    const store = openStructureCache(db,'worker');
    const value = {stepsRun:3,firstObservedMs:60000,timelines:[{key:'a',intervals:[{t:-0,x:undefined}]}]};
    const id = store.key(request());
    expect(store.get(id)).toBeNull();
    store.set(id,{...value,spentNodeKeys:['x'],trades:[{}]});
    const read=store.get(id);
    expect(read).toStrictEqual(value);
    read.timelines.length=0;
    expect(store.get(id)).toStrictEqual(value);
    db.exec("UPDATE segments SET payload=x'ffffffff'");
    expect(store.get(id)).toBeNull();
    store.set(id,value);
    expect(store.get(id)).toStrictEqual(value);
    db.close();
  });

  it('rolls back interrupted writes and bounds total compressed bytes', () => {
    const db = new DatabaseSync(':memory:');
    const store = openStructureCache(db,'worker',190);
    const value = {stepsRun:0,firstObservedMs:undefined,timelines:[]};
    store.set('first',value);
    db.exec("CREATE TRIGGER stop BEFORE INSERT ON segments BEGIN SELECT RAISE(ABORT,'pause'); END");
    expect(()=>store.set('second',value)).toThrow('pause');
    expect(store.get('first')).toStrictEqual(value);
    expect(store.get('second')).toBeNull();
    db.exec('DROP TRIGGER stop');
    for(let i=0;i<8;i++) store.set(String(i),value);
    expect(store.get('first')).toBeNull();
    expect(store.get('7')).toStrictEqual(value);
    expect(db.prepare('SELECT sum(length(payload)) AS size FROM segments').get().size).toBeLessThanOrEqual(190);
    db.close();
  });
});
