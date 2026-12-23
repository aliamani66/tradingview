// This entry point is used only by the benchmark. Delay completion until the
// asynchronous GC observer has had an opportunity to flush.
import { workerData } from 'node:worker_threads';
import { PerformanceObserver } from 'node:perf_hooks';
import { connectStructureCache } from './backtestStructureCache.mjs';

if (workerData.structureCache) {
  try { globalThis.__walkCache = connectStructureCache(workerData.structureCache); }
  catch { /* the benchmark remains valid without a shared optional cache */ }
}

let gcMs = 0;
const observe = entries => {
  for (const entry of entries) gcMs += entry.duration;
};
const gc = new PerformanceObserver(list => observe(list.getEntries()));
gc.observe({ entryTypes: ['gc'] });
await import(workerData.entry);
const send = globalThis.postMessage;
globalThis.postMessage = data => {
  if (data.type === 'progress') return send(data);
  setImmediate(() => {
    observe(gc.takeRecords());
    const memory = process.memoryUsage();
    send({ ...data, probe: { gcMs, heapBytes: memory.heapUsed, rssBytes: memory.rss } });
    gcMs = 0;
  });
};
