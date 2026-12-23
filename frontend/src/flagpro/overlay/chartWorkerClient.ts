import { createChartCache, runFlagProPipeline } from '../engine/pipeline';

type ChartInput = Omit<Parameters<typeof runFlagProPipeline>[0], 'walkCache' | 'chartCache' | 'mode'>;
type Result = ReturnType<typeof runFlagProPipeline>;
export type ChartRequest = { seq: number; input: ChartInput };
export type ChartResponse = { seq: number; snapshot: Result | null };

interface Pending extends ChartRequest {
  resolve: (snapshot: Result | null) => void;
  reject: (error: unknown) => void;
}

/** One client per pane and data generation. Only a complete, ordered result can reach the ledger. */
export class ChartWorkerClient {
  private worker: Worker | null = null;
  private readonly cache = createChartCache();
  private seq = 0;
  private readonly queue: Pending[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor() {
    try {
      const worker = new Worker(new URL('./flagProChart.worker.ts', import.meta.url), {type:'module'});
      this.worker = worker;
      worker.onmessage = ({ data }: MessageEvent<ChartResponse>) => {
        if (worker !== this.worker || !this.queue.length || data.seq !== this.queue[0].seq) return;
        if (!data.snapshot) { this.fallback(); return; }
        clearTimeout(this.timer);
        this.queue.shift()!.resolve(data.snapshot);
        this.dispatch();
      };
      worker.onerror = event => {
        event.preventDefault();
        if (worker === this.worker) this.fallback();
      };
      worker.onmessageerror = () => { if (worker === this.worker) this.fallback(); };
    } catch { this.fallback(); }
  }

  run(input: ChartInput): Promise<Result | null> {
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      // The feed may replace the latest bar before a pending step or retry starts.
      const fixed = this.worker ? structuredClone(input) : input;
      this.queue.push({seq: ++this.seq, input: fixed, resolve, reject});
      if (this.queue.length === 1) this.dispatch();
    });
  }

  private dispatch() {
    if (!this.queue.length || this.closed) return;
    if (this.worker) {
      const {seq, input} = this.queue[0];
      try {
        this.timer = setTimeout(() => this.fallback(), 30_000);
        this.worker.postMessage({seq, input} satisfies ChartRequest);
        return;
      } catch { this.fallback(); return; }
    }
    for (const job of this.queue.splice(0)) {
      try {
        job.resolve(runFlagProPipeline({...job.input, chartCache: this.cache}));
      } catch (error) { job.reject(error); }
    }
  }

  private fallback() {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
    this.dispatch();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
    for (const job of this.queue.splice(0)) job.resolve(null);
  }
}
