import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { buildAlternatingPivots } from '../engine/zigzagEngine';
import { measureRegisteredPivotStability } from '../engine/pivotStability';
import { runFlagProPipeline } from '../engine/pipeline';
import { resampleCandles } from '../engine/mtfDataManager';
import { buildOriginScenario, runScenarioAt, scenarioSettings } from './fixtures/originScenario';
import {
  ALL_ROLES_VISIBLE,
  DEFAULT_FLAGPRO_SETTINGS,
  FlagProComputedSnapshot,
  FlagProSettings,
  ONLY_ORIGIN_VISIBLE,
} from '../types';

// High at index 5, low at index 10, then a rise. Indexes 11,12,13 are the 3 candles after the low.
function makeV(): Candle[] {
  const closes = [100, 102, 104, 106, 108, 110, 107, 105, 103, 101, 99, 101, 103, 105, 107, 109, 111];
  return closes.map((c, i) => ({
    timestamp: 1_700_000_000_000 + i * 900_000,
    open: c,
    high: c + 0.5,
    low: c - 0.5,
    close: c,
    volume: 100,
    spread: 15,
  }));
}

const modes = [
  { name: 'flagpro_swing', cfg: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing' as const, includeDevelopingLeg: false } },
  { name: 'tv_standard', cfg: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'tv_standard' as const, depth: 6, includeDevelopingLeg: false } },
];

describe.each(modes)('pivot timing ($name)', ({ cfg }) => {
  it('does not register a low while the 3rd candle after it is still open', () => {
    const pivots = buildAlternatingPivots(makeV().slice(0, 14), cfg, 0.01);
    expect(pivots.some((p) => !p.isHigh && p.barIndex === 10)).toBe(false);
  });

  it('registers the low once the 3rd candle after it has closed', () => {
    const pivots = buildAlternatingPivots(makeV().slice(0, 15), cfg, 0.01);
    expect(pivots.some((p) => !p.isHigh && p.barIndex === 10 && p.confirmed)).toBe(true);
  });

  it('lastBarClosed: true keeps the old behaviour', () => {
    const pivots = buildAlternatingPivots(makeV().slice(0, 14), cfg, 0.01, { lastBarClosed: true });
    expect(pivots.some((p) => !p.isHigh && p.barIndex === 10)).toBe(true);
  });
});

describe('pivot timing on short series', () => {
  it('a series shorter than swingBars*2+6 returns [] and does not throw', () => {
    expect(buildAlternatingPivots(makeV().slice(0, 9), DEFAULT_FLAGPRO_SETTINGS.zigzag, 0.01)).toEqual([]);
  });
});

function makeLegs(legs: Array<{ target: number; bars: number }>, startPrice: number, stepMs = 900_000): Candle[] {
  const out: Candle[] = [];
  let cur = startPrice;
  let ts = 1_700_000_000_000;
  for (const leg of legs) {
    const delta = (leg.target - cur) / leg.bars;
    for (let i = 0; i < leg.bars; i++) {
      const close = cur + delta;
      const wick = Math.abs(delta) * 0.25 + 0.2;
      out.push({
        timestamp: ts,
        open: Number(cur.toFixed(2)),
        high: Number((Math.max(cur, close) + wick).toFixed(2)),
        low: Number((Math.min(cur, close) - wick).toFixed(2)),
        close: Number(close.toFixed(2)),
        volume: 100,
        spread: 15,
      });
      cur = close;
      ts += stepMs;
    }
  }
  return out;
}

describe('registered pivot stability', () => {
  const cfg = { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing' as const };

  it('reports zero moves on a clean alternating series', () => {
    // Up and down legs have different slopes so a turn is never a tie of two equal extremes.
    const cleanZigzagSeries = makeLegs(
      [
        { target: 120, bars: 10 },
        { target: 100, bars: 8 },
        { target: 120, bars: 10 },
        { target: 100, bars: 8 },
        { target: 120, bars: 10 },
        { target: 100, bars: 8 },
      ],
      100
    );
    const r = measureRegisteredPivotStability(cleanZigzagSeries, cfg, 0.01);
    expect(r.registered).toBeGreaterThanOrEqual(4);
    expect(r.moved + r.removed).toBe(0);
  });

  it('detects a same-polarity replacement', () => {
    // L1 (100) is registered, the 2% bounce does not pass the 5% deviation, then a lower low L2 (95)
    // arrives: the engine replaces L1 by L2 instead of inserting a bounce high.
    const doubleLowSeries = makeLegs(
      [
        { target: 110, bars: 8 },
        { target: 100, bars: 8 },
        { target: 102, bars: 5 },
        { target: 95, bars: 8 },
        { target: 105, bars: 8 },
      ],
      100
    );
    const r = measureRegisteredPivotStability(doubleLowSeries, { ...cfg, deviationPct: 5 }, 0.01);
    expect(r.moved + r.removed).toBeGreaterThanOrEqual(1);
    expect(r.samples[0].from.isHigh).toBe(false);
  });

  it('prints the count for the standard synthetic series', () => {
    const series = makeLegs(
      [
        { target: 2050, bars: 12 },
        { target: 2025, bars: 8 },
        { target: 2080, bars: 14 },
        { target: 2060, bars: 7 },
        { target: 2110, bars: 15 },
        { target: 2040, bars: 16 },
        { target: 2065, bars: 8 },
        { target: 2010, bars: 15 },
      ],
      2000
    );
    const r = measureRegisteredPivotStability(series, cfg, 0.01);
    console.info(`[pivot-stability] registered=${r.registered} moved=${r.moved} removed=${r.removed}`);
    expect(r.registered).toBeGreaterThan(0);
  });
});

// Final-state guard data: the synthetic series of flagProEngine tests 3 and 5, run at full length.
function finalStateRuns() {
  const m15 = makeLegs(
    [
      { target: 1950, bars: 96 },
      { target: 2060, bars: 128 },
      { target: 2010, bars: 96 },
      { target: 2120, bars: 144 },
      { target: 2090, bars: 80 },
    ],
    2000
  );
  const s3: FlagProSettings = {
    ...DEFAULT_FLAGPRO_SETTINGS,
    historyDaysBack: 0,
    zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'tv_standard', depth: 8, backstep: 2 },
    removeOverlapping: false,
    timeframes: {
      ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
      '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], showBoxes: false, useAsIndepPivot: true },
      '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true, useAsIndepPivot: false },
      '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: false, useAsIndepPivot: false },
    },
  };
  const run3 = runFlagProPipeline({
    symbol: 'XAUUSD',
    chartTf: '15m',
    chartCandles: m15,
    mtfCandles: { '4h': resampleCandles(m15, '4h'), '15m': m15 },
    settings: s3,
    pointSize: 0.01,
    digits: 2,
  });

  const m5 = makeLegs(
    [
      { target: 1960, bars: 60 },
      { target: 2050, bars: 84 },
      { target: 2010, bars: 60 },
      { target: 2100, bars: 96 },
      { target: 2080, bars: 12 },
      { target: 2060, bars: 16 },
      { target: 2070, bars: 10 },
      { target: 2040, bars: 18 },
    ],
    2000,
    300_000
  );
  const s5: FlagProSettings = {
    ...DEFAULT_FLAGPRO_SETTINGS,
    historyDaysBack: 0,
    zigzag: { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, depth: 6, backstep: 2 },
    timeframes: {
      ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
      '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: false, showBoxes: false },
      '1h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['1h'], useAsIndepPivot: true, showBoxes: false },
      '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true, visibleRoles: { ...ONLY_ORIGIN_VISIBLE }, originIpSource: '1h' },
      '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: true, visibleRoles: { ...ALL_ROLES_VISIBLE }, originIpSource: '1h' },
    },
  };
  const run5 = runFlagProPipeline({
    symbol: 'EURUSD',
    chartTf: '5m',
    chartCandles: m5,
    mtfCandles: { '1h': resampleCandles(m5, '1h'), '15m': resampleCandles(m5, '15m'), '5m': m5 },
    settings: s5,
    pointSize: 0.01,
    digits: 2,
  });
  return { run3, run5 };
}

function roleDigest(snap: FlagProComputedSnapshot) {
  return {
    locked: snap.stats.lockedIndepPivots,
    ips: snap.independentPivots
      .map((p) => `${p.isHigh ? 'H' : 'L'}@${p.timestampMs}:${p.price.toFixed(2)}:${p.fromBoxEdgeLock ? 'lock' : 'ip'}`)
      .sort(),
    boxes: snap.boxes
      .filter((b) => b.tf === '5m' || b.tf === '15m')
      .map((b) => `${b.tf}@${b.t1Ms}:${+b.isOInner}${+b.isPreIP}${+b.isBOFlag}${+b.isSwap}`)
      .sort(),
  };
}

// Recorded from the engine before the pending-node change (Task 4), on complete data.
const FINAL_STATE_BASELINE = {
  run3: {
    locked: 2,
    ips: ['H@1700200700000:2060.41:lock', 'L@1700288000000:2009.61:lock'],
    boxes: [] as string[],
  },
  run5: {
    locked: 2,
    ips: ['H@1700042900000:2050.47:lock', 'L@1700061200000:2009.57:lock'],
    boxes: ['15m@1700095700000:1000', '5m@1700095700000:1000'],
  },
  bull: {
    locked: 2,
    ips: ['H@1700208600000:2060.22:lock', 'L@1700280900000:2009.72:lock'],
    boxes: [
      '15m@1700139600000:0100',
      '15m@1700289600000:1000',
      '5m@1700139600000:0100',
      '5m@1700160300000:0000',
      '5m@1700230800000:0000',
      '5m@1700252400000:0000',
      '5m@1700282700000:1000',
      '5m@1700289600000:0000',
    ],
  },
  bear: {
    locked: 2,
    ips: ['H@1700280900000:1990.28:lock', 'L@1700208600000:1939.78:lock'],
    boxes: [
      '15m@1700139600000:0100',
      '15m@1700289600000:1000',
      '5m@1700139600000:0100',
      '5m@1700160300000:0000',
      '5m@1700230800000:0000',
      '5m@1700252400000:0000',
      '5m@1700282700000:1000',
      '5m@1700289600000:0000',
    ],
  },
};

const originOf = (snap: FlagProComputedSnapshot, t1: number) =>
  snap.boxes.find((b) => b.tf === '5m' && Math.abs(b.t1Ms - t1) <= 300_000);

describe('pending node -> independent pivots (spec 6.1 rule 2)', () => {
  it('before B is registered, [1] has no H4 role', () => {
    const s = buildOriginScenario();
    const b = originOf(runScenarioAt(s, s.tBRegistered - 60_000), s.box1.t1)!;
    expect(b).toBeDefined();
    expect(b.isOInner).toBe(false);
  });

  it('after B is registered and before (3), [1] is Origin(H4) and B is a pending pivot', () => {
    const s = buildOriginScenario();
    const snap = runScenarioAt(s, s.tBreakA! - 60_000);
    const b = originOf(snap, s.box1.t1)!;
    expect(b.isOInner).toBe(true);
    expect(b.isOInnerBull).toBe(true);
    expect(b.originSourceTfTag).toBe('H4');
    const ipB = snap.independentPivots.find((p) => !p.isHigh && Math.abs(p.price - s.priceB) < 0.5)!;
    expect(ipB).toBeDefined();
    expect(ipB.pending).toBe(true);
  });

  it('after (3) the pivot is confirmed and [1] is still Origin', () => {
    const s = buildOriginScenario();
    const snap = runScenarioAt(s, s.tEnd);
    const b = originOf(snap, s.box1.t1)!;
    expect(b.isOInner).toBe(true);
    expect(b.originSourceTfTag).toBe('H4');
    const ipB = snap.independentPivots.find((p) => !p.isHigh && Math.abs(p.price - s.priceB) < 0.5)!;
    expect(ipB).toBeDefined();
    expect(ipB.pending).toBeFalsy();
  });

  it('if price goes below B before (3), the bullish A->B node is gone and the broken B->bounce node is drawn at once', () => {
    const s = buildOriginScenario({ failBelowB: true });
    // While still pending, B was an independent pivot ...
    const before = runScenarioAt(s, s.tBRegistered);
    expect(before.independentPivots.some((p) => Math.abs(p.price - s.priceB) < 0.5 && p.fromBoxEdgeLock)).toBe(true);
    // ... once B is broken the bullish A->B node never confirms ...
    const snap = runScenarioAt(s, s.tEnd);
    expect(
      snap.boxes.some((b) => b.tf === '4h' && b.isBullish && Math.abs(b.bottom - s.priceB) < 0.5)
    ).toBe(false);
    // ... and the bearish B->bounce node whose floor just broke is drawn immediately (no waiting for the next leg)
    const bearNode = [...snap.boxes].find(
      (b) => b.tf === '4h' && !b.isBullish && Math.abs(b.bottom - s.priceB) < 0.5
    );
    const bgHas = snap.independentPivots.some(
      (p) => !p.isHigh && Math.abs(p.price - s.priceB) < 0.5 && p.fromBoxEdgeLock && !p.pending
    );
    expect(Boolean(bearNode) || bgHas).toBe(true);
  });

  it('with only one node, [1] is Origin(H4) from the pending moment', () => {
    const s = buildOriginScenario({ onlyOneNode: true });
    const b = originOf(runScenarioAt(s, s.tBreakA! - 60_000), s.box1.t1)!;
    expect(b.isOInner).toBe(true);
    expect(b.originSourceTfTag).toBe('H4');
  });

  it('the HTF lock applies from the pending moment', () => {
    // at tBreakA - 60s no 5m box may have B's 5m pivot as one of its two building pivots
    const s = buildOriginScenario();
    const snap = runScenarioAt(s, s.tBreakA! - 60_000);
    expect(
      snap.boxes.some(
        (b) => b.tf === '5m' && Math.abs(b.bottomPivotTimeMs - s.tB) <= 4 * 3600_000 && Math.abs(b.bottom - s.priceB) < 0.5
      )
    ).toBe(false);

    // isValidFlagLeg lets no 5m leg ending at B (the lowest point since A) confirm before (3), so the
    // box check above holds even without the lock. The lock itself is visible on B's 5m pivot
    // (chartZigZag = the 5m pivots after Step 0): absent before B is registered, present while
    // pending, absent when 4h is not an independent-pivot source.
    const b5m = (x: FlagProComputedSnapshot) =>
      x.chartZigZag.find(
        (p) => !p.isHigh && p.confirmed && Math.abs(p.timestampMs - s.tB) <= 4 * 3600_000 && Math.abs(p.price - s.priceB) < 0.5
      );
    const d = scenarioSettings();
    const lockOff = runScenarioAt(s, s.tBreakA! - 60_000, {
      timeframes: { ...d.timeframes, '4h': { ...d.timeframes['4h'], useAsIndepPivot: false } },
    });
    expect(b5m(runScenarioAt(s, s.tBRegistered - 60_000))!.lockedByHTF ?? []).not.toContain('4h');
    expect(b5m(lockOff)!.lockedByHTF ?? []).not.toContain('4h');
    expect(b5m(snap)!.lockedByHTF).toContain('4h');
  });

  it('bearish mirror: after the H4 high is registered the first 5m node is Origin(H4) bearish', () => {
    const s = buildOriginScenario({ bearish: true });
    expect(originOf(runScenarioAt(s, s.tBRegistered - 60_000), s.box1.t1)!.isOInner).toBe(false);
    const snap = runScenarioAt(s, s.tBreakA! - 60_000);
    const b = originOf(snap, s.box1.t1)!;
    expect(b.isOInner).toBe(true);
    expect(b.isOInnerBull).toBe(false);
    expect(b.originSourceTfTag).toBe('H4');
    const ipB = snap.independentPivots.find((p) => p.isHigh && Math.abs(p.price - s.priceB) < 0.5)!;
    expect(ipB.pending).toBe(true);
  });

  it('final state is unchanged: on complete data the confirmed IP list equals the pre-change list', () => {
    const { run3, run5 } = finalStateRuns();
    const bull = buildOriginScenario();
    const bear = buildOriginScenario({ bearish: true });
    const runs = {
      run3,
      run5,
      bull: runScenarioAt(bull, bull.tEnd),
      bear: runScenarioAt(bear, bear.tEnd),
    };
    for (const [name, snap] of Object.entries(runs)) {
      expect(snap.independentPivots.some((p) => p.pending), name).toBe(false);
      expect(roleDigest(snap), name).toEqual(FINAL_STATE_BASELINE[name as keyof typeof FINAL_STATE_BASELINE]);
    }
  });
});
