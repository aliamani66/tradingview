import {it,expect,vi} from 'vitest';
import {createChartCache, runFlagProPipeline} from '../engine/pipeline';
import {chartInput,sampleBars} from './fixtures/chartReference';

it('reuses raw pivots per chart, never locks or revisions',()=>{
  vi.spyOn(Date,'now').mockReturnValue(123);
  try {
    const cache=createChartCache();
    const check=(input:ReturnType<typeof chartInput>)=>{
      const expected=runFlagProPipeline(input);
      const actual=runFlagProPipeline({...input,chartCache:cache});
      expect(actual).toStrictEqual(expected);
      if(actual.chartZigZag.length) actual.chartZigZag[0].price = 0;
    };
    const bars=sampleBars(260);
    const input=chartInput(bars,'1m');
    check(input);
    bars[259].close+=.01;
    check(input);
    expect(cache.pivotHits).toBeGreaterThan(0);
    bars[127].low-=50;
    check(input);
    bars[259].high+=100;
    check(input);
    check(chartInput(sampleBars(261),'1m'));
    check(chartInput(bars.slice(50),'1m'));
    check(chartInput(bars,'5m',true));
    check(chartInput(bars.slice(0,200),'5m',true));
    check({...input,symbol:'B',settings:{...input.settings,zigzag:{...input.settings.zigzag,depth:5}}});
    const old=chartInput(bars.slice(0,240),'1m',true);
    check(old);
    bars[250].high+=500;
    check(old);
  } finally {vi.restoreAllMocks();}
});
