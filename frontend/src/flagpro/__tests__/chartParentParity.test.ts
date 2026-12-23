import { expect,it,vi } from 'vitest';
import { readReference } from './fixtures/chartReference';
import { buildBoxPassportsAndChains } from '../engine/chainEngine';

it.each([false,true])('preserves the first eligible parent in input order (reversed %s)',reverse=>{
  const {boxes,activeSettings}=readReference().steps[0].before;
  const base=boxes[0];
  const child={...base,id:'child',tf:'1m' as const,tfTag:'M1'};
  const parent={...base,id:'a',tf:'1h' as const,tfTag:'H1',isMitigated:false};
  const parents=[parent,{...parent,id:'b'}];
  if(reverse) parents.reverse();
  const pool=[
    {...parent,id:'broken',isMitigated:true,t2Ms:child.t1Ms-1},
    {...parent,id:'touch',bottom:child.top,top:child.top+1},
    ...parents,child,{...parent,id:'macro',tf:'4h' as const,tfTag:'H4'},
  ];
  const filter=vi.spyOn(pool,'filter');
  buildBoxPassportsAndChains({activeBoxes:[child],allComputedBoxes:pool,settings:activeSettings,digits:2});
  expect(child.passport!.fractalParents.map(p=>p.boxId)).toEqual(['macro',reverse?'b':'a']);
  expect(filter).not.toHaveBeenCalled();
});
