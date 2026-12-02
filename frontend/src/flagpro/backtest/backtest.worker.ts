import {
  unpackCandlesFromFloat64,
  walkSegment,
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
      let stepsRun = 0;
      const stepMs = msg.spec.stepSec * 1000;
      // Count non-weekend steps accurately by wrapping walkSegment
      let prevM1Ts = -Infinity;
      for (let i = 0; i < m1.length; i++) {
        if (m1[i].timestamp + 60_000 <= msg.segFromMs - stepMs) {
          prevM1Ts = m1[i].timestamp;
        } else {
          break;
        }
      }
      let cursor = 0;
      while (cursor < m1.length && m1[cursor].timestamp + 60_000 <= msg.segFromMs - stepMs) {
        cursor++;
      }
      for (let T = msg.segFromMs; T < msg.segToMs; T += stepMs) {
        while (cursor < m1.length && m1[cursor].timestamp + 60_000 <= T) {
          prevM1Ts = m1[cursor].timestamp;
          cursor++;
          // Mark that at least one bar closed by T
        }
      }
      // Run walkSegment directly and compute stepsRun cleanly
      cursor = 0;
      let lastTs = -Infinity;
      while (cursor < m1.length && m1[cursor].timestamp + 60_000 <= msg.segFromMs - stepMs) {
        lastTs = m1[cursor].timestamp;
        cursor++;
      }
      for (let T = msg.segFromMs; T < msg.segToMs; T += stepMs) {
        let curTs = lastTs;
        while (cursor < m1.length && m1[cursor].timestamp + 60_000 <= T) {
          curTs = m1[cursor].timestamp;
          cursor++;
        }
        if (curTs !== lastTs) {
          stepsRun++;
          lastTs = curTs;
        }
      }
      void prevM1Ts;

      const timelines = walkSegment({
        spec: msg.spec,
        m1,
        segFromMs: msg.segFromMs,
        segToMs: msg.segToMs,
        shouldCancel: () => cancelled,
        onProgress: (p) => {
          ctx.postMessage({
            type: 'progress',
            doneSteps: p.doneSteps,
            totalSteps: p.totalSteps,
          });
        },
      });

      ctx.postMessage({ type: 'done', timelines, stepsRun });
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
