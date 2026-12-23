export function summarizeWorkerTimings(workers: {
  start: number; end: number; work: number; steps: number[]; boxes: number;
}[]) {
  const values = workers.flatMap(w => w.steps).sort((a, b) => a - b);
  const wallMs = workers.length
    ? Math.max(...workers.map(w => w.end)) - Math.min(...workers.map(w => w.start)) : 0;
  return {
    wallMs, workerMs: workers.reduce((s,w) => s + w.work, 0),
    steps: values.length,
    p95Ms: values.length ? values[Math.ceil(values.length * 0.95) - 1] : null,
    boxes: workers.reduce((s,w) => s + w.boxes, 0),
  };
}
