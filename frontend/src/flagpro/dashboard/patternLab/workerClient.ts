import type { ResearchInput, ResearchTask } from './research';
export interface PatternLabWorkerPayloadEcho {
  readonly kind: 'echo_summary';
  readonly allowedMaxTimeMs: number;
  readonly hasVaultData: boolean;
  readonly items: readonly number[];
}

export type PatternLabWorkerPayload = PatternLabWorkerPayloadEcho | {
  kind: 'research';
  hasVaultData: false;
  allowedMaxTimeMs: number;
  input: ResearchInput;
  values: Float64Array;
  task: ResearchTask;
};

export interface PatternLabWorkerRequest {
  readonly type: 'start' | 'cancel';
  readonly jobId: string;
  readonly signature?: string;
  readonly payload?: PatternLabWorkerPayload | { kind: 'reuse'; task: ResearchTask; allowedMaxTimeMs: number };
}

export type PatternLabWorkerMessage =
  | { readonly type: 'progress'; readonly jobId: string; readonly pct: number; readonly stage: string }
  | { readonly type: 'result'; readonly jobId: string; readonly signature: string; readonly data: unknown }
  | { readonly type: 'error'; readonly jobId: string; readonly message: string };

/**
 * Pure worker task runner shared between Web Worker and direct deterministic tests (PL-32).
 * Explicitly rejects any payload claiming to include vault/holdout records.
 */
export function runPatternLabWorkerTask(
  payload: PatternLabWorkerPayloadEcho,
  onProgress: (pct: number, stage: string) => void
): { count: number; sum: number } {
  if (payload.hasVaultData) {
    throw new Error('Vault data is strictly forbidden inside Pattern Lab worker payloads');
  }
  onProgress(20, 'extract');
  let sum = 0;
  for (let i = 0; i < payload.items.length; i += 1) {
    sum += payload.items[i];
  }
  onProgress(100, 'done');
  return { count: payload.items.length, sum };
}

export interface PatternLabWorkerClient {
  start<T = unknown>(params: {
    jobId: string;
    signature: string;
    payload: PatternLabWorkerPayload;
    onProgress?: (pct: number, stage: string) => void;
  }): Promise<T>;
  cancel(jobId: string): void;
  dispose(): void;
}

/**
 * Lifecycle manager for Pattern Lab Web Worker calls (PL-32).
 * Ignores late/stale jobId messages, terminates worker immediately on cancel,
 * and refuses to run heavy tasks on the UI thread if no Worker is available.
 */
export function createPatternLabWorkerClient(
  workerFactory: () => Worker | null
): PatternLabWorkerClient {
  // A client belongs to one run. Reuse only the identical packet object within it.
  const idle: {worker: Worker; input: ResearchInput; signature: string}[] = [];
  const active = new Map<
    string,
    {
      worker: Worker;
      reject: (err: Error) => void;
    }
  >();

  const cleanup = (jobId: string, terminate: boolean) => {
    const entry = active.get(jobId);
    if (!entry) return;
    active.delete(jobId);
    if (terminate) {
      try {
        entry.worker.terminate();
      } catch {
        // ignore termination errors
      }
    }
  };

  return {
    start<T = unknown>(params: {
      jobId: string;
      signature: string;
      payload: PatternLabWorkerPayload;
      onProgress?: (pct: number, stage: string) => void;
    }): Promise<T> {
      const { jobId, signature, payload, onProgress } = params;
      if (payload.hasVaultData) {
        return Promise.reject(
          new Error('Vault data is strictly forbidden inside Pattern Lab worker payloads')
        );
      }
      const cached = payload.kind === 'research'
        ? idle.findIndex(slot => slot.input === payload.input && slot.signature === signature)
        : -1;
      const worker = cached < 0 ? workerFactory() : idle.splice(cached, 1)[0].worker;
      if (!worker) {
        return Promise.reject(
          new Error('Web Worker is unavailable; refusing heavy calculation on UI thread')
        );
      }

      return new Promise<T>((resolve, reject) => {
        active.set(jobId, { worker, reject });

        worker.onmessage = (ev: MessageEvent<PatternLabWorkerMessage>) => {
          const msg = ev.data;
          if (!msg || msg.jobId !== jobId || !active.has(jobId)) return;
          if (msg.type === 'progress') {
            onProgress?.(msg.pct, msg.stage);
            return;
          }
          if (msg.type === 'error') {
            cleanup(jobId, true);
            reject(new Error(msg.message));
            return;
          }
          if (msg.type === 'result') {
            if (msg.signature !== signature) return;
            cleanup(jobId, payload.kind !== 'research');
            if (payload.kind === 'research') idle.push({worker, input:payload.input, signature});
            resolve(msg.data as T);
          }
        };

        worker.onerror = (ev: ErrorEvent) => {
          if (!active.has(jobId)) return;
          cleanup(jobId, true);
          reject(new Error(ev?.message || 'Pattern Lab worker crashed'));
        };

        try {
          const message = payload.kind !== 'research' ? payload : cached >= 0
            ? {kind:'reuse' as const, task:payload.task, allowedMaxTimeMs:payload.allowedMaxTimeMs}
            : {...payload, values:payload.values.slice()};
          worker.postMessage({
            type: 'start',
            jobId,
            signature,
            payload: message,
          } satisfies PatternLabWorkerRequest, message.kind === 'research' ? [message.values.buffer as ArrayBuffer] : []);
        } catch (error) {
          cleanup(jobId, true);
          reject(error);
        }
      });
    },

    cancel(jobId: string) {
      const entry = active.get(jobId);
      if (!entry) return;
      cleanup(jobId, true);
      entry.reject(new Error(`Pattern Lab job cancelled: ${jobId}`));
    },

    dispose() {
      for (const slot of idle.splice(0)) slot.worker.terminate();
      for (const jobId of Array.from(active.keys())) {
        const entry = active.get(jobId);
        cleanup(jobId, true);
        entry?.reject(new Error(`Pattern Lab client disposed: ${jobId}`));
      }
    },
  };
}
