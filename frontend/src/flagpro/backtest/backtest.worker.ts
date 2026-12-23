import {
  advanceExitBlock,
  finalizeSegmentsSync,
  unpackCandlesFromFloat64,
  walkSegmentWithStats,
  WorkerRequest,
  WorkerResponse,
} from './runner';

let cancelled = false;

type Walk = ReturnType<typeof walkSegmentWithStats>;
const ctx = self as unknown as {
  // Only the opt-in Node worker installs this. Browsers and calibration stay uncached.
  __walkCache?: {
    key: (request: Extract<WorkerRequest, { type: 'walk' }>) => string;
    get: (key: string) => Walk | null;
    set: (key: string, value: Walk) => number;
  };
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (msg: WorkerResponse) => void;
};

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === 'cancel') {
    cancelled = true;
    return;
  }

  if (msg.type === 'walk') {
    cancelled = false;
    try {
      const t0 = performance.now();
      const sample = msg.measureSteps ? { steps: [] as number[], boxes: 0 } : undefined;
      const store = msg.skipCache ? undefined : ctx.__walkCache;
      const cache = store ? { hit: false, readMs: 0, writeMs: 0, bytes: 0, error: false } : undefined;
      let key: string | undefined;
      let cached: Walk | null = null;
      if (store && cache) {
        try {
          key = store.key(msg);
          cached = store.get(key);
          cache.hit = cached !== null;
        } catch {
          cache.error = true;
        }
        cache.readMs = performance.now() - t0;
      }
      const walked = cached ?? walkSegmentWithStats({
        onStep: sample ? (ms, count) => {
          sample.steps.push(ms);
          sample.boxes += count;
        } : undefined,
        spec: msg.spec,
        m1: unpackCandlesFromFloat64(msg.m1),
        segFromMs: msg.segFromMs,
        segToMs: msg.segToMs,
        seedHtf: msg.seedHtf,
        seedLastClosed: msg.seedLastClosed,
        shouldCancel: () => cancelled,
        onProgress: (p) => {
          ctx.postMessage({
            type: 'progress',
            doneSteps: p.doneSteps,
            totalSteps: p.totalSteps,
          });
        },
      });
      if (!cached && store && key && cache && !cancelled) {
        const start = performance.now();
        try {
          cache.bytes = store.set(key, walked);
        } catch {
          cache.error = true;
        }
        cache.writeMs = performance.now() - start;
      }
      const elapsedMs = Math.max(0, performance.now() - t0);
      ctx.postMessage({ type: 'done', ...walked, elapsedMs,
        ...(cache ? { cache } : {}),
        ...(sample ? { sample } : {}) });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'cancelled') {
        ctx.postMessage({ type: 'cancelled' });
      } else {
        ctx.postMessage({ type: 'error', message });
      }
    }
    return;
  }

  if (msg.type === 'advance') {
    try {
      const block = advanceExitBlock(msg.spec, msg.block, unpackCandlesFromFloat64(msg.m1));
      ctx.postMessage({ type: 'advanced', block });
    } catch (err) {
      ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === 'finalize') {
    cancelled = false;
    try {
      const m1 = unpackCandlesFromFloat64(msg.m1);
      const { trades, nodeCount, timelines, warmupSpentNodeKeys, mergeMs, tradeSimMs } = finalizeSegmentsSync({
        spec: msg.spec,
        m1,
        segTimelines: msg.segTimelines,
        segStartsMs: msg.segStartsMs,
        onlyNodeKeys: msg.onlyNodeKeys ? new Set(msg.onlyNodeKeys) : undefined,
        skipNodeKeys: msg.skipNodeKeys ? new Set(msg.skipNodeKeys) : undefined,
        seedHtf: msg.seedHtf,
      });
      ctx.postMessage({
        type: 'finalized',
        trades,
        nodeCount,
        timelines: msg.omitTimelines ? undefined : timelines,
        warmupSpentNodeKeys,
        mergeMs,
        tradeSimMs,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'cancelled') {
        ctx.postMessage({ type: 'cancelled' });
      } else {
        ctx.postMessage({ type: 'error', message });
      }
    }
  }
};
