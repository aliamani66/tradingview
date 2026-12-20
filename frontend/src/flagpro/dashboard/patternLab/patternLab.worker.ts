import { unpackResearch } from './researchTransport';
import { performTask } from './research';
import {
  runPatternLabWorkerTask,
  type PatternLabWorkerMessage,
  type PatternLabWorkerRequest,
} from './workerClient';

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<PatternLabWorkerRequest>) => void) | null;
  postMessage: (msg: PatternLabWorkerMessage) => void;
};

let cached: ReturnType<typeof unpackResearch> | undefined;
let cachedSignature: string | undefined;
let cancelledJobId: string | null = null;

workerScope.onmessage = (ev: MessageEvent<PatternLabWorkerRequest>) => {
  const req = ev.data;
  if (!req) return;
  if (req.type === 'cancel') {
    cancelledJobId = req.jobId;
    return;
  }
  if (req.type !== 'start' || !req.payload || !req.signature) return;

  cancelledJobId = null;
  let last = 0;
  const report = (pct: number) => {
    if (pct - last < 0.01) return;
    last = pct;
    workerScope.postMessage({ type: 'progress', jobId: req.jobId, pct, stage: 'research' });
  };
  try {
    if (req.payload.kind === 'reuse') {
      if (!cached || cachedSignature !== req.signature || cached.cutoffMs !== req.payload.allowedMaxTimeMs)
        throw new Error('نسخهٔ داده در پردازشگر معتبر نیست.');
      const data = performTask(cached, req.payload.task, report);
      workerScope.postMessage({type:'result',jobId:req.jobId,signature:req.signature,data});
      return;
    }
    if (req.payload.kind === 'research') {
      const { input, task, allowedMaxTimeMs } = req.payload;
      if (input.cutoffMs !== allowedMaxTimeMs || req.payload.hasVaultData) throw new Error('Invalid research boundary');
      cached = unpackResearch(req.payload);
      cachedSignature = req.signature;
      const data = performTask(cached, task, report);
      workerScope.postMessage({ type: 'result', jobId: req.jobId, signature: req.signature, data });
      return;
    }
    const data = runPatternLabWorkerTask(req.payload, (pct, stage) => {
      if (cancelledJobId === req.jobId) return;
      workerScope.postMessage({
        type: 'progress',
        jobId: req.jobId,
        pct,
        stage,
      });
    });
    if (cancelledJobId === req.jobId) return;
    workerScope.postMessage({
      type: 'result',
      jobId: req.jobId,
      signature: req.signature,
      data,
    });
  } catch (err) {
    workerScope.postMessage({
      type: 'error',
      jobId: req.jobId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
