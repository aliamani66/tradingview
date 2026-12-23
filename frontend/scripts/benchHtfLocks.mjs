import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { frontend, reference } from './backtestReference.mjs';

// Use the checked N-68 sources for both the walk and the expected lock order.
// The benchmark owns this module instance. Production workers are never instrumented.
export async function benchHtfLocks(dir, {m1, spec}, pairs) {
  const file = join(dir, `locks-${spec.symbol}-${spec.stepSec}.mjs`);
  const pinned = join(reference, 'frontend/src/flagpro').replaceAll('\\', '/');
  await build({stdin:{resolveDir:frontend, contents:`
    export {walkSegmentWithStats} from '${pinned}/backtest/runner';
    export {IndependentPivotRegistry as Original} from '${pinned}/engine/independentPivots';
    export {IndependentPivotRegistry as Candidate} from './src/flagpro/engine/independentPivots';
  `}, platform:'node', format:'esm', bundle:true, outfile:file});
  const {Original, Candidate, walkSegmentWithStats} = await import(pathToFileURL(file));
  const apply = Original.prototype.applyHtfLocksToLowerTimeframePivots;
  const calls = [];
  Original.prototype.applyHtfLocksToLowerTimeframePivots = function(pivots,tf,bars) {
    if (pivots.length && this.lockedItems.length) {
      // Registration order can differ from getAll() when a pivot acquires a lock later.
      calls.push(structuredClone({pivots, tf, items:this.lockedItems}));
    }
    return apply.call(this,pivots,tf,bars);
  };
  try {
    walkSegmentWithStats({spec, m1, segFromMs:spec.fromMs,
      segToMs:Math.min(spec.toMs, spec.fromMs + 64 * spec.stepSec * 1000)});
  } finally {
    Original.prototype.applyHtfLocksToLowerTimeframePivots = apply;
  }
  if (!calls.length) return {calls:0};

  function prepare(Registry) {
    const hints = new Map();
    return calls.map(({tf,pivots,items}) => {
      const registry = new Registry(spec.settings, spec.pointSize, true, hints);
      registry.restoreSnapshot({items});
      return {registry,tf,pivots:structuredClone(pivots)};
    });
  }
  const baseline = prepare(Original), candidate = prepare(Candidate);
  const bars = []; // The lock matcher reads pivots and registered items only.
  function measure(batch) {
    const start = performance.now();
    for (const {registry,pivots,tf} of batch) registry.applyHtfLocksToLowerTimeframePivots(pivots,tf,bars);
    return performance.now() - start;
  }
  measure(baseline);
  measure(candidate);
  for (let i=0; i<calls.length; i++) {
    assert.deepStrictEqual(candidate[i].pivots, baseline[i].pivots, 'HTF pivots at call '+i);
    assert.deepStrictEqual(candidate[i].registry.getAll(), baseline[i].registry.getAll(), 'HTF tags at call '+i);
  }
  // Restore both side effects outside the timed interval. No sorting or deduplication.
  function reset(batch) {
    for (let i=0; i<batch.length; i++) {
      const {pivots,registry} = batch[i];
      const items = registry.getAll();
      for (let p=0; p<pivots.length; p++) pivots[p].lockedByHTF = calls[i].pivots[p].lockedByHTF;
      for (let j=0; j<items.length; j++) items[j].tfTags.length = calls[i].items[j].tfTags.length;
    }
  }
  const times = [[],[]];
  for (let i=-6; i<Math.max(21,pairs); i++) {
    for (const k of (i%2===0 ? [0,1] : [1,0])) {
      const batch = k ? candidate : baseline;
      reset(batch);
      const ms = measure(batch);
      if (i>=0) times[k].push(ms);
    }
  }
  const median = xs => {
    const sorted = xs.slice().sort((a,b)=>a-b);
    const mid = Math.floor(xs.length/2);
    return (sorted[mid]+sorted[xs.length-1-mid])/2;
  };
  return {calls:calls.length, locks:calls.reduce((n,c)=>n+c.items.length,0),
    referenceMs:median(times[0]), candidateMs:median(times[1]), times};
}
