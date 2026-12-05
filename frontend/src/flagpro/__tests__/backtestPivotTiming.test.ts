import { describe, expect, it } from 'vitest';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { nodeKeyOf } from '../backtest/nodeTimeline';
import { walkSegmentWithStats } from '../backtest/runner';
import { BacktestRunSpec, buildBacktestSettings } from '../backtest/runSettings';
import { runFlagProPipeline } from '../engine/pipeline';
import { FlagProSettings } from '../types';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;

function makeSpec(s: ReturnType<typeof buildOriginScenario>): BacktestRunSpec {
  const base = scenarioSettings();
  const settings: FlagProSettings = {
    ...base,
    timeframes: {
      ...base.timeframes,
      // expose the 1m chart-TF node so its registration timing is observable
      '1m': { ...base.timeframes['1m'], showBoxes: true },
    },
  };
  return {
    id: 'pivot_timing',
    symbol: 'XAUUSD',
    fromMs: s.tB,
    toMs: s.tEnd,
    stepSec: 60,
    spreadPips: 0,
    htfAlignment: 'epoch',
    warmupMs: 0,
    runoffMs: 0,
    pointSize: 0.01,
    digits: 2,
    settings: buildBacktestSettings(settings),
  };
}

describe('backtest pivot/box registration timing (E-05)', () => {
  it('registers every node at the same 1m step as a closed-candle replay', () => {
    const s = buildOriginScenario({
      prependWarmupBars: 480,
      onlyOneNode: true,
      mouthAtBreak: true, // builds a corrective 1m node straddling A
    });
    expect(s.tBreakA).not.toBeNull();
    const spec = makeSpec(s);
    const alignment = spec.htfAlignment;

    const segFromMs = s.tBreakA! - 120 * M1_MS;
    const segToMs = s.tBreakA! + 120 * M1_MS;

    // Reference: replay/live path — closed-candle rule via replayTimeMs at every 1m step.
    const slicer = new AsOfMtfSlicer(s.candles1m, alignment);
    const replayFirstSeen = new Map<string, { tf: string; atMs: number }>();
    for (let T = segFromMs; T <= segToMs; T += M1_MS) {
      const view = slicer.advanceTo(T);
      const snap = runFlagProPipeline({
        symbol: spec.symbol,
        chartTf: '1m',
        chartCandles: view.mtfCandles['1m'] ?? [],
        mtfCandles: view.mtfCandles,
        settings: spec.settings,
        pointSize: spec.pointSize,
        digits: spec.digits,
        mode: 'labels_only',
        replayTimeMs: T,
      });
      for (const box of snap.boxes) {
        const key = nodeKeyOf(box, alignment);
        if (!replayFirstSeen.has(key)) {
          replayFirstSeen.set(key, { tf: box.tf, atMs: T });
        }
      }
    }
    const m1Boxes = [...replayFirstSeen.values()].filter((v) => v.tf === '1m');
    expect(m1Boxes.length, 'scenario produces 1m boxes').toBeGreaterThan(0);

    // Backtest walk over the same window must see each node at the very same step.
    const seg = walkSegmentWithStats({
      spec,
      m1: s.candles1m,
      segFromMs,
      segToMs,
    });
    const diffs: string[] = [];
    let common = 0;
    for (const tl of seg.timelines) {
      const seen = replayFirstSeen.get(tl.key);
      if (!seen) continue;
      common++;
      const btAt = tl.intervals[0]?.fromMs ?? -1;
      if (btAt !== seen.atMs) {
        diffs.push(`${tl.key}: backtest ${btAt} vs replay ${seen.atMs}`);
      }
    }
    expect(common, 'walk and replay share nodes').toBeGreaterThan(0);
    expect(diffs, `first-seen mismatches:\n${diffs.join('\n')}`).toEqual([]);
  });
});
