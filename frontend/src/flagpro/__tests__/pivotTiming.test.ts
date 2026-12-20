import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { buildAlternatingPivots } from '../engine/zigzagEngine';
import { measureRegisteredPivotStability } from '../engine/pivotStability';
import { resolveExactPivotOnCandles } from '../engine/pivotTimeMapper';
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
    expect(
      buildAlternatingPivots(
        makeV().slice(0, 9),
        { ...DEFAULT_FLAGPRO_SETTINGS.zigzag, mode: 'flagpro_swing' },
        0.01
      )
    ).toEqual([]);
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
      '15m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['15m'], showBoxes: true, useAsIndepPivot: false, visibleRoles: { ...ONLY_ORIGIN_VISIBLE }, originIpSource: '1h' },
      '5m': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['5m'], showBoxes: true, useAsIndepPivot: false, visibleRoles: { ...ALL_ROLES_VISIBLE }, originIpSource: '1h' },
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

describe('HTF box extreme preservation on gapped/offset lower-TF charts', () => {
  it('resolveExactPivotOnCandles never shrinks a low/high pivot price when sub-candles miss the extreme', () => {
    const t4h = Date.UTC(2026, 11, 14, 22, 0);
    const sub15m: Candle[] = [
      { timestamp: t4h - 900_000, open: 3661.5, high: 3662.0, low: 3661.0, close: 3661.8, volume: 10 },
      { timestamp: t4h + 3_600_000, open: 3657.24, high: 3664.92, low: 3657.24, close: 3659.88, volume: 10 },
      { timestamp: t4h + 4_500_000, open: 3660.11, high: 3662.07, low: 3658.32, close: 3659.97, volume: 10 },
    ];
    const lowRes = resolveExactPivotOnCandles(t4h, '4h', 3652.72, false, sub15m, 0.01);
    expect(lowRes.barIndex).toBe(1);
    expect(lowRes.exactPrice).toBe(3652.72);

    const highRes = resolveExactPivotOnCandles(t4h, '4h', 3684.86, true, sub15m, 0.01);
    expect(highRes.barIndex).toBe(1);
    expect(highRes.exactPrice).toBe(3684.86);
  });

  it('keeps the H4 node bottom edge identical between 4h and 15m charts when 15m has missing sub-candles', () => {
    const h4Step = 4 * 3_600_000;
    const m15Step = 900_000;
    const tBase = Date.UTC(2026, 11, 13, 2, 0);
    // Clean H4 swing matching XAUUSD Dec 13-16: High 3747.74 -> Low 3652.72 (with 3654.27 earlier wick) -> High 3726.60 -> Drop 3613.58
    const h4Ohlc: Array<[number, number, number, number]> = [
      [3710, 3720, 3700, 3712],
      [3712, 3725, 3705, 3718],
      [3718, 3732, 3710, 3727],
      [3727, 3747.74, 3710.47, 3712.11], // HH pivot bar (idx 3)
      [3712.11, 3722.75, 3699.99, 3708.76],
      [3708.76, 3718.10, 3675.51, 3708.27],
      [3708.27, 3709.61, 3654.27, 3663.19], // idx 6: contains 17:15 L=3654.27 wick
      [3663.19, 3672.17, 3659.60, 3661.80],
      [3657.24, 3684.86, 3652.72, 3670.88], // idx 8: LL pivot bar 22:00 L=3652.72
      [3670.77, 3708.24, 3670.46, 3696.78],
      [3696.36, 3712.89, 3673.52, 3674.97],
      [3675.03, 3719.71, 3672.35, 3719.68],
      [3719.56, 3726.60, 3702.50, 3702.91], // idx 12: LH pivot bar H=3726.60
      [3702.91, 3705.74, 3677.30, 3687.14],
      [3687.14, 3694.54, 3670.48, 3684.64],
      [3684.64, 3686.86, 3648.22, 3663.87], // breaks below 3652.72
      [3663.87, 3669.62, 3625.36, 3641.85],
      [3642.31, 3649.92, 3613.58, 3622.34], // deeper break
      [3622.34, 3659.79, 3614.88, 3658.60],
      [3655.42, 3677.35, 3652.89, 3672.02],
    ];
    const c4h: Candle[] = h4Ohlc.map(([open, high, low, close], i) => ({
      timestamp: tBase + i * h4Step,
      open,
      high,
      low,
      close,
      volume: 1000,
    }));
    // Build 15m series: inside bar 6 (17:15) create L=3654.27; inside bar 8 skip 23:30..01:00 so 15m only shows 23:00 L=3657.24
    const c15m: Candle[] = [];
    for (let i = 0; i < c4h.length; i++) {
      const b = c4h[i];
      for (let s = 0; s < 16; s++) {
        const ts = b.timestamp + s * m15Step;
        if (i === 8 && s >= 6 && s <= 12) continue; // missing 15m bars around the 3652.72 wick
        const first = s === 0;
        const last = s === 15;
        let low = Math.max(b.low, Math.min(b.open, b.close) - 1);
        let high = Math.min(b.high, Math.max(b.open, b.close) + 1);
        if (i === 6 && s === 13) low = 3654.27; // lower-left wick below 3657.24
        else if (i === 8 && first) low = 3657.24; // shallowest low visible in 15m inside bar 8
        else if (i !== 8 && s === 8) low = b.low;
        if (s === 8 || (i === 8 && first)) high = b.high;
        c15m.push({
          timestamp: ts,
          open: first ? b.open : b.close,
          high: Math.max(high, b.open, b.close),
          low: Math.min(low, b.open, b.close),
          close: last ? b.close : b.open,
          volume: 60,
        });
      }
    }

    const base = scenarioSettings();
    const settings: FlagProSettings = {
      ...base,
      historyDaysBack: 0,
      zigzag: { ...base.zigzag, mode: 'flagpro_swing', depth: 2, swingBars: 3 },
      timeframes: {
        ...base.timeframes,
        '4h': { ...base.timeframes['4h'], showBoxes: true, useAsIndepPivot: true },
        '15m': { ...base.timeframes['15m'], showBoxes: false, useAsIndepPivot: false },
      },
    };
    const mtf = { '4h': c4h, '15m': c15m };
    const snap4h = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '4h',
      chartCandles: c4h,
      mtfCandles: mtf,
      settings,
      pointSize: 0.01,
      digits: 2,
    });
    const snap15m = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: c15m,
      mtfCandles: mtf,
      settings,
      pointSize: 0.01,
      digits: 2,
    });
    const box4h = snap4h.boxes.find((b) => b.tf === '4h' && Math.abs(b.top - 3726.6) < 0.1)!;
    const box15m = snap15m.boxes.find((b) => b.tf === '4h' && Math.abs(b.top - 3726.6) < 0.1)!;
    expect(box4h).toBeDefined();
    expect(box15m).toBeDefined();
    expect(box4h.bottom).toBe(3652.72);
    expect(box15m.bottom).toBe(3652.72);
    expect(box15m.bottom).toBeLessThanOrEqual(3654.27);
  });
});
