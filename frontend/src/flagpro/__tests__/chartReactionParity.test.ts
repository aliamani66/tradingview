import {it,expect} from 'vitest';
import { readReference } from './fixtures/chartReference';
import { indexReactionBoxes } from '../engine/reactionEngine';
import { getEffectiveBoxBullish } from '../engine/boxExtension';

it('keeps scan order, both edges of each lifetime and old pivots for each direction',()=>{
  const snap=readReference().steps.find(s=>s.before.chartZigZag.length>60)!.before;
  const {boxes,activeSettings}=snap;
  const eligible=indexReactionBoxes(boxes,activeSettings);
  let checked=0;
  for(const time of [...snap.chartZigZag.map(p=>p.timestampMs),
    ...boxes.flatMap(b=>[b.confirmationTimeMs,b.t2Ms,b.t2Ms+1])]){
    for(const high of [true,false]){
      const slow=boxes.filter(b=>getEffectiveBoxBullish(b,activeSettings)!==high &&
        time>Math.max(b.topPivotTimeMs,b.bottomPivotTimeMs,b.confirmationTimeMs) &&
        (!b.isMitigated || time<=(b.mitigationTimeMs||b.t2Ms)));
      const fast=eligible(high,time);
      expect(fast.map(b=>b.id)).toEqual(slow.map(b=>b.id));
      checked+=fast.length;
    }
  }
  expect(checked).toBeGreaterThan(0);
  expect(checked).toBeLessThan(boxes.length*(snap.chartZigZag.length+3*boxes.length));
});
