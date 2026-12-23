import {it,expect,vi} from 'vitest';
import {createChartCache, runFlagProPipeline} from '../engine/pipeline';
import {sampleBars,chartInput} from './fixtures/chartReference';
import {STOP_LOSS_MODES_ORDER} from '../types';

it.each(['1m','5m'] as const)('rechecks all open paths and detects spread edits for %s',entry=>{
  vi.spyOn(Date,'now').mockReturnValue(123);
  try {
    const cache=createChartCache();
    const compare=(input:ReturnType<typeof chartInput>)=>{
      const expected=runFlagProPipeline(input);
      const actual=runFlagProPipeline({...input,chartCache:cache});
      expect(actual).toStrictEqual(expected);
      return actual;
    };
    const bars=sampleBars(540);
    const input=chartInput(bars,'5m',false,entry);
    const first=compare(input);
    expect(first.trades.length).toBeGreaterThan(0);
    compare(input);
    expect(cache.exits.hits).toBeGreaterThan(0);
    for(const closed of cache.exits.closed.values()){
      for(const mode of STOP_LOSS_MODES_ORDER){
        expect(closed.modes[mode]).toMatchObject({isClosed:true,beOnlyClosed:true,scaleOutClosed:true});
      }
    }
    const series=input.mtfCandles[entry]!;
    series[series.length-1].high+=30;
    series[series.length-1].low-=20;
    compare(input);
    series[2].spread=300;
    series[13].open+=2;
    compare(input);
    compare({...input,settings:{...input.settings,slAtrMultiplier:2,slFixedPips:8,zoneLockApplyMode:'keep'}});
    compare(chartInput(bars.slice(0,200),'5m',true,entry));
    compare(chartInput(sampleBars(1340),'5m',false,entry));
  } finally {vi.restoreAllMocks();}
});
