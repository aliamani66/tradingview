export interface PoolCapacityInput {
  readonly hardwareConcurrency?: number;
  readonly memoryPressure?: boolean;
  readonly slowdownDetected?: boolean;
}

export interface PoolTask<T> {
  readonly id: string;
  readonly payload?: T;
}

export interface PoolResultEntry<R> {
  readonly id: string;
  readonly value: R;
}

export interface AdaptivePoolOutput<R> {
  readonly results: readonly PoolResultEntry<R>[];
  readonly peakConcurrency: number;
  readonly retriesCount: number;
}

/**
 * Compute safe worker concurrency reserving at least 2 logical CPUs for UI/OS on >=4-core machines (PL-32B).
 * Never returns < 1. Steps down automatically under memory pressure or slowdown.
 */
export function computeWorkerPoolCapacity(input: PoolCapacityInput): number {
  const hw = input.hardwareConcurrency;
  if (typeof hw !== 'number' || !Number.isFinite(hw) || hw <= 1) return 1;
  let cap = hw >= 4 ? hw - 2 : Math.max(1, hw - 1);
  if (input.memoryPressure) cap = Math.max(1, Math.floor(cap / 2));
  if (input.slowdownDetected) cap = Math.max(1, cap - 1);
  return cap;
}

/**
 * Bounded adaptive queue producing results strictly in input task order regardless of completion order (PL-32B).
 * Retries transient task failures once with reduced concurrency, never double-counts completed tasks,
 * and aborts immediately when `signal` is triggered.
 */
export async function runAdaptiveWorkerPool<T extends { readonly id: string }, R>(params: {
  tasks: readonly T[];
  maxConcurrency: number;
  executor: (task: T) => Promise<R>;
  signal?: AbortSignal;
}): Promise<AdaptivePoolOutput<R>> {
  const { tasks, executor, signal } = params;
  if (signal?.aborted) {
    throw new Error('Adaptive worker pool cancelled before start');
  }
  if (tasks.length === 0) {
    return { results: [], peakConcurrency: 0, retriesCount: 0 };
  }

  let effectiveCap = Math.max(1, Math.floor(params.maxConcurrency));
  const completed = new Map<string, R>();
  const retried = new Set<string>();
  let retriesCount = 0;
  let inFlight = 0;
  let peakConcurrency = 0;
  let nextIdx = 0;
  let firstError: Error | null = null;

  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      firstError = new Error('Adaptive worker pool aborted');
      reject(firstError);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const pump = () => {
      if (firstError) return;
      if (completed.size === tasks.length) {
        signal?.removeEventListener('abort', onAbort);
        resolve();
        return;
      }
      while (inFlight < effectiveCap && nextIdx < tasks.length && !firstError) {
        const task = tasks[nextIdx++];
        inFlight += 1;
        if (inFlight > peakConcurrency) peakConcurrency = inFlight;

        Promise.resolve()
          .then(() => executor(task))
          .then((val) => {
            inFlight -= 1;
            if (firstError) return;
            // Never double-count duplicate completion
            if (!completed.has(task.id)) completed.set(task.id, val);
            pump();
          })
          .catch((err) => {
            inFlight -= 1;
            if (firstError) return;
            if (!retried.has(task.id)) {
              retried.add(task.id);
              retriesCount += 1;
              effectiveCap = Math.max(1, effectiveCap - 1);
              // Re-run missing task directly once
              inFlight += 1;
              Promise.resolve()
                .then(() => executor(task))
                .then((val) => {
                  inFlight -= 1;
                  if (firstError) return;
                  if (!completed.has(task.id)) completed.set(task.id, val);
                  pump();
                })
                .catch((retryErr) => {
                  inFlight -= 1;
                  if (firstError) return;
                  firstError = retryErr instanceof Error ? retryErr : new Error(String(retryErr));
                  signal?.removeEventListener('abort', onAbort);
                  reject(firstError);
                });
              return;
            }
            firstError = err instanceof Error ? err : new Error(String(err));
            signal?.removeEventListener('abort', onAbort);
            reject(firstError);
          });
      }
    };

    pump();
  });

  return {
    results: tasks.map((t) => ({ id: t.id, value: completed.get(t.id)! })),
    peakConcurrency,
    retriesCount,
  };
}
