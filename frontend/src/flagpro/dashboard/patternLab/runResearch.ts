import { packResearchAsync } from './researchTransport';
import { research, type ResearchInput, type ResearchOptions, type performTask } from './research';
import { computeWorkerPoolCapacity } from './workerPool';
import { createPatternLabWorkerClient } from './workerClient';

export async function runResearch(input: ResearchInput, jobId: string, signal: AbortSignal, progress: (pct: number) => void, options: ResearchOptions & {createWorker?:()=>Worker} = {}) {
  // Build once, clone only the numeric transfer buffer for concurrent jobs/retry.
  if (signal.aborted) throw new Error('لغو شد');
  const packet = await packResearchAsync(input, signal, fraction => progress(Math.ceil(fraction * 30) / 10));
  if (signal.aborted) throw new Error('لغو شد');
  const client = createPatternLabWorkerClient(options.createWorker ?? (() => new Worker(new URL('./patternLab.worker.ts', import.meta.url), { type: 'module' })));
  const cancel = () => client.dispose();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const capacity = computeWorkerPoolCapacity({ hardwareConcurrency: navigator.hardwareConcurrency });
    // Each concurrent job owns a structured clone and 36 outcome columns.
    const concurrency = Math.min(capacity, Math.max(1, Math.floor(40000 / Math.max(1, input.rows.length))), 4);
    return await research(input, {
      ...options, signal, concurrency: options.concurrency ?? concurrency,
      progress: pct => progress(Math.round(30 + 9.7 * pct) / 10),
      execute: (task, onProgress) => client.start<ReturnType<typeof performTask>>({
        onProgress,
        jobId: jobId + '_' + task, signature: input.profile.signature,
        payload: { kind: 'research', input: packet.input, values: packet.values, task, allowedMaxTimeMs: input.cutoffMs, hasVaultData: false }
      }),
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}
