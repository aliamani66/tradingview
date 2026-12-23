import { expect, it, vi } from 'vitest';
import { captureChartResults, readReference } from './fixtures/chartReference';
import { createChartCache, runFlagProPipeline } from '../engine/pipeline';

it.each([false, true])('matches every node, ledger, direct and chunked result (cache %s)', async cached => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 1) });
  try {
    const expected = readReference();
    const chartCache = cached ? createChartCache() : undefined;
    const actual = await captureChartResults(input => runFlagProPipeline({...input,chartCache}));
    for (const [i, step] of actual.steps.entries()) {
      expect(step, step.key).toStrictEqual(expected.steps[i]);
    }
    expect(actual.steps.length).toBe(expected.steps.length);
    expect(actual.runs).toStrictEqual(expected.runs);
    for (const run of actual.runs) {
      expect(run.direct.trades.length).toBeGreaterThan(0);
      expect(run.chunks.length).toBeGreaterThan(1);
      expect(run.chunked.tradesCount).toBeGreaterThan(0);
    }
    const snaps = actual.steps.map(s => s.after);
    expect(snaps.some(s => s.boxes.some(b => b.isSwap))).toBe(true);
    expect(snaps.some(s => s.boxes.some(b => b.hasReaction))).toBe(true);
    expect(snaps.some(s => s.boxes.some(b => b.isFrozenTradeBox))).toBe(true);
  } finally { vi.useRealTimers(); }
},120000);

it('rejects one price tick, timing, row order and inactive stop changes', () => {
  const { after } = readReference().steps.find(s => s.after.trades.length >= 2)!;
  for (const change of [
    (s: typeof after) => { s.boxes[0].top += s.pointSize; },
    (s: typeof after) => { s.boxes[0].confirmationTimeMs++; },
    (s: typeof after) => { [s.trades[1], s.trades[0]] = [s.trades[0], s.trades[1]]; },
    (s: typeof after) => { s.trades[0].slModes.fixed_pips.slPrice += s.pointSize; },
  ]) {
    const copy = structuredClone(after);
    expect(copy).toStrictEqual(after);
    change(copy);
    expect(copy).not.toStrictEqual(after);
  }
});
