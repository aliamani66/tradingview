import { describe, expect, it, vi } from 'vitest';
import {
  createPatternLabWorkerClient,
  runPatternLabWorkerTask,
  type PatternLabWorkerMessage,
  type PatternLabWorkerRequest,
} from '../dashboard/patternLab/workerClient';

class FakeWorker {
  onmessage: ((ev: { data: PatternLabWorkerMessage }) => void) | null = null;
  onerror: ((ev: { message?: string }) => void) | null = null;
  terminated = false;
  posted: PatternLabWorkerRequest[] = [];
  postMessage(msg: PatternLabWorkerRequest) {
    this.posted.push(msg);
  }
  terminate() {
    this.terminated = true;
  }
  emit(msg: PatternLabWorkerMessage) {
    this.onmessage?.({ data: msg });
  }
  emitError(message: string) {
    this.onerror?.({ message });
  }
}

describe('patternLab worker client (PL-32)', () => {
  it('matches direct task execution, rejects vault leakage, handles progress, cancel, stale late result, and worker error', async () => {
    const reqPayload = {
      kind: 'echo_summary' as const,
      allowedMaxTimeMs: 5000,
      hasVaultData: false,
      items: [1, 2, 3, 4],
    };
    const direct = runPatternLabWorkerTask(reqPayload, () => {});
    expect(direct).toEqual({ count: 4, sum: 10 });

    // Reject payload attempting to sneak vault records into worker
    expect(() =>
      runPatternLabWorkerTask({ ...reqPayload, hasVaultData: true }, () => {})
    ).toThrow(/vault/i);

    const workers: FakeWorker[] = [];
    const client = createPatternLabWorkerClient(() => {
      const w = new FakeWorker();
      workers.push(w);
      return w as unknown as Worker;
    });

    const progresses: number[] = [];
    const p1 = client.start({
      jobId: 'job_1',
      signature: 'sig_1',
      payload: reqPayload,
      onProgress: (pct) => progresses.push(pct),
    });
    workers[0].emit({ type: 'progress', jobId: 'job_1', pct: 40, stage: 'extract' });
    // Stale jobId must be ignored
    workers[0].emit({ type: 'result', jobId: 'job_OLD', signature: 'sig_old', data: { count: 0, sum: 0 } });
    workers[0].emit({ type: 'result', jobId: 'job_1', signature: 'sig_1', data: direct });

    await expect(p1).resolves.toEqual(direct);
    expect(progresses).toEqual([40]);

    // Cancel terminates active worker immediately
    const p2 = client.start({ jobId: 'job_2', signature: 'sig_2', payload: reqPayload });
    client.cancel('job_2');
    expect(workers[1].terminated).toBe(true);
    await expect(p2).rejects.toThrow(/cancel/i);

    // Worker error rejects cleanly
    const p3 = client.start({ jobId: 'job_3', signature: 'sig_3', payload: reqPayload });
    workers[2].emitError('oom');
    await expect(p3).rejects.toThrow(/oom/i);

    // Missing Worker constructor refuses heavy UI-thread fallback
    const noWorker = createPatternLabWorkerClient(() => null);
    await expect(
      noWorker.start({ jobId: 'job_4', signature: 'sig_4', payload: reqPayload })
    ).rejects.toThrow(/worker/i);
  });
});
