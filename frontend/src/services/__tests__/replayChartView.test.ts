import { describe, expect, it } from 'vitest';
import { applyNewDataKeepingView, ViewKeepingChart } from '../replayChartView';

interface Bar {
  timestamp: number;
}

const MIN = 60_000;
const bars = (n: number): Bar[] => Array.from({ length: n }, (_, i) => ({ timestamp: i * MIN }));

/** Minimal stand-in for klinecharts: `applyNewData` jumps to the newest bar, like the real chart. */
function fakeChart(initial: Bar[], visibleBars: number) {
  let list = initial;
  let rightIdx = initial.length - 1;
  const chart: ViewKeepingChart<Bar> & { rightEdgeTs(): number } = {
    getVisibleRange: () => ({ from: Math.max(0, rightIdx + 1 - visibleBars), to: rightIdx + 1 }),
    getDataList: () => list,
    applyNewData: (data) => {
      list = data;
      rightIdx = data.length - 1;
    },
    scrollToTimestamp: (ts) => {
      rightIdx = list.findIndex((b) => b.timestamp === ts);
    },
    rightEdgeTs: () => list[rightIdx].timestamp,
  };
  return chart;
}

describe('applyNewDataKeepingView', () => {
  it('Select bar: restoring candles after the replay point keeps the view on the replay point', () => {
    // Replay is cut at bar 499; 1,500 more bars are loaded after it for stepping forward
    const all = bars(2000);
    const chart = fakeChart(all.slice(0, 500), 120);

    applyNewDataKeepingView(chart, all, true);

    expect(chart.getDataList().length).toBe(2000);
    expect(chart.rightEdgeTs()).toBe(499 * MIN);
  });

  it('keeps a view the user had scrolled back', () => {
    const all = bars(2000);
    const chart = fakeChart(all.slice(0, 500), 120);
    chart.scrollToTimestamp(300 * MIN);

    applyNewDataKeepingView(chart, all, true);

    expect(chart.rightEdgeTs()).toBe(300 * MIN);
  });

  it('stays on the newest bar when the new list does not reach past the view', () => {
    const chart = fakeChart(bars(500), 120);

    applyNewDataKeepingView(chart, bars(400), false);

    expect(chart.rightEdgeTs()).toBe(399 * MIN);
  });
});
