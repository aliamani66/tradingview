import { describe, expect, it } from 'vitest';
import {
  computeWorkerPoolCapacity,
  runAdaptiveWorkerPool,
} from '../dashboard/patternLab/workerPool';

describe('patternLab adaptive worker pool (PL-32B)', () => {
  it('reserves >=2 CPUs on large machines, uses min 1 on small/unknown capacity, and returns identical ordered results regardless of completion order', async () => {
    expect(computeWorkerPoolCapacity({ hardwareConcurrency: undefined })).toBe(1);
    expect(computeWorkerPoolCapacity({ hardwareConcurrency: 1 })).toBe(1);
    expect(computeWorkerPoolCapacity({ hardwareConcurrency: 4 })).toBe(2);
    expect(computeWorkerPoolCapacity({ hardwareConcurrency: 20 })).toBe(18);
    expect(computeWorkerPoolCapacity({ hardwareConcurrency: 20, memoryPressure: true })).toBeLessThan(18);

    const tasks = [
      { id: 't1', delayMs: 25, val: 10 },
      { id: 't2', delayMs: 5, val: 20 },
      { id: 't3', delayMs: 15, val: 30 },
      { id: 't4', delayMs: 1, val: 40 },
    ];

    const seq = await runAdaptiveWorkerPool({
      tasks,
      maxConcurrency: 1,
      executor: async (t) => t.val * 2,
    });
    const par = await runAdaptiveWorkerPool({
      tasks,
      maxConcurrency: 4,
      executor: async (t) => {
        await new Promise((r) => setTimeout(r, t.delayMs));
        return t.val * 2;
      },
    });
    expect(par.results).toEqual(seq.results);
    expect(par.results.map((r) => r.id)).toEqual(['t1', 't2', 't3', 't4']);

    // Retries transient failure once without double counting
    const attempts = new Map<string, number>();
    const retried = await runAdaptiveWorkerPool({
      tasks: [{ id: 'flaky', delayMs: 0, val: 7 }],
      maxConcurrency: 2,
      executor: async (t) => {
        const n = (attempts.get(t.id) ?? 0) + 1;
        attempts.set(t.id, n);
        if (n === 1) throw new Error('transient');
        return t.val;
      },
    });
    expect(retried.results).toEqual([{ id: 'flaky', value: 7 }]);
    expect(attempts.get('flaky')).toBe(2);

    // Abort/cancel prevents completion claims
    const ac = new AbortController();
    ac.abort();
    await expect(
      runAdaptiveWorkerPool({
        tasks,
        maxConcurrency: 2,
        signal: ac.signal,
        executor: async (t) => t.val,
      })
    ).rejects.toThrow(/cancel|abort/i);
  });
});
