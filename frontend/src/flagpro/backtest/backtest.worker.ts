import {
  advanceExitBlock,
  finalizeSegmentsSync,
  unpackCandlesFromFloat64,
  walkSegmentWithStats,
  WorkerRequest,
  WorkerResponse,
} from './runner';

let cancelled = false;

const ctx = self as unknown as {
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
      const m1 = unpackCandlesFromFloat64(msg.m1);
      const { timelines, stepsRun, firstObservedMs } = walkSegmentWithStats({
        spec: msg.spec,
        m1,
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

      ctx.postMessage({ type: 'done', timelines, stepsRun, firstObservedMs });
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
      const { trades, nodeCount, timelines, warmupSpentNodeKeys } = finalizeSegmentsSync({
        spec: msg.spec,
        m1,
        segTimelines: msg.segTimelines,
        segStartsMs: msg.segStartsMs,
        onlyNodeKeys: msg.onlyNodeKeys ? new Set(msg.onlyNodeKeys) : undefined,
        skipNodeKeys: msg.skipNodeKeys ? new Set(msg.skipNodeKeys) : undefined,
        seedHtf: msg.seedHtf,
      });
      ctx.postMessage({ type: 'finalized', trades, nodeCount, timelines, warmupSpentNodeKeys });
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
