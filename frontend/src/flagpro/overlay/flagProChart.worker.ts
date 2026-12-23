import { createChartCache, runFlagProPipeline } from '../engine/pipeline';
import type { ChartRequest, ChartResponse } from './chartWorkerClient';

const chartCache = createChartCache();

self.onmessage = ({data: {seq, input}}: MessageEvent<ChartRequest>) => {
  try {
    const snapshot = runFlagProPipeline({...input, chartCache});
    self.postMessage({seq, snapshot} satisfies ChartResponse);
  } catch {
    // The pane can replay this step once using the same immutable input.
    self.postMessage({seq, snapshot:null} satisfies ChartResponse);
  }
};
