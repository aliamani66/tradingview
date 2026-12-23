import { expect, it, vi } from 'vitest';
import { type LiveTick, type Candle } from '../../types/chart';
import { mergeLiveTickIntoTfCandles as merge } from '../engine/mtfDataManager';
import { runFlagProPipeline } from '../engine/pipeline';
import { chartInput, sampleBars } from './fixtures/chartReference';
import { ChartWorkerClient } from '../overlay/chartWorkerClient';
import { TestChartWorker } from './fixtures/threadWorker';

// Test-only candidate. A changed MFE is a trade result change, even if P/L hasn't moved.
function accumulate(base: Candle[], sequence: LiveTick[]) {
  let latest = -Infinity;
  return sequence.reduce((bars, tick) => {
    if (tick.symbol !== 'SYNTH' || tick.server_time_ms < latest) return bars;
    latest = tick.server_time_ms;
    return merge(bars, '1m', tick, 'SYNTH');
  }, base);
}

function ticks(bar: Candle, prices: number[]): LiveTick[] {
  return prices.map((bid,i)=>({symbol:'SYNTH',tf:'5m',bid,ask:bid+.1,
    spread_points:10,server_time_ms:bar.timestamp + 200*i}));
}

it('keeps intrabar extremes in the shadow stream without mutating raw or replay candles',()=>{
  const base=[{...sampleBars(1)[0],open:100,high:100,low:100,close:100}];
  const sequence=ticks(base[0],[100,104,97,101]);
  const out=accumulate(base,sequence);
  expect(out[0]).toMatchObject({open:100,high:104,low:97,close:101});
  expect(merge(base,'1m',sequence[3],'SYNTH')[0]).toMatchObject({high:101,low:100});
  expect(base[0]).toMatchObject({high:100,low:100});
  const next={...sequence[3],server_time_ms:base[0].timestamp+60000,bid:99};
  expect(accumulate(base,[...sequence,next,next,sequence[2],{...next,bid:42,symbol:'B'}]))
    .toMatchObject([out[0],{open:99,high:99,low:99,close:99}]);
});

it.each([true,false])('blocks restoring a missed excursion that changes the same trade (worker=%s)',async threaded=>{
  const raw=sampleBars(170), last=raw[169], input=chartInput(raw);
  const sequence=ticks(last,[2315.48,2307.89,2312.33]);
  const corrected=accumulate(raw,sequence);
  const bar=input.chartCandles[input.chartCandles.length-1];
  bar.high=Math.max(bar.high,2315.48);
  bar.low=Math.min(bar.low,2307.89);
  const withMinute=(minutes:Candle[])=>({...input,mtfCandles:{...input.mtfCandles,'1m':minutes}});
  vi.spyOn(Date,'now').mockReturnValue(last.timestamp+400);
  vi.stubGlobal('Worker',threaded ? TestChartWorker : undefined);
  const client=new ChartWorkerClient();
  try {
    const oldInput=withMinute(merge(raw,'1m',sequence[2],'SYNTH'));
    const current=runFlagProPipeline(oldInput);
    const shadow=runFlagProPipeline(withMinute(corrected));
    expect(await client.run(oldInput)).toStrictEqual(current);
    expect(await client.run(withMinute(corrected))).toStrictEqual(shadow);
    expect(shadow).toStrictEqual(runFlagProPipeline(withMinute([...raw.slice(0,-1),{...last,high:2315.48,low:2307.89}])));
    const id='tr_15m_1772792100_1772793000_1_1772795220000';
    const mfe=(s:typeof shadow)=>s.allEvaluatedTrades.find(t=>t.id===id)?.slModes.atr_buffer.mfeR;
    expect([mfe(current),mfe(shadow)]).toEqual([0.38,0.59]);
  } finally { client.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});
