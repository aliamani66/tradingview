import { Candle } from '../../../types/chart';
import { isValidFlagLeg } from '../../engine/boxDetector';
import { resampleCandles } from '../../engine/mtfDataManager';
import { runFlagProPipeline } from '../../engine/pipeline';
import { buildAlternatingPivots } from '../../engine/zigzagEngine';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProComputedSnapshot,
  FlagProSettings,
  ZigZagPivot,
} from '../../types';

/**
 * Spec 6.1 diagram scenario on one continuous 1m series:
 *
 *       A . . . . . . . . . . . . . . ./ (3)
 *      / \                       [2]  /
 *     /   \                      /\  /
 *    /     \               [1]  /  \/
 *           \              /\  /
 *            \   ...      /  \/
 *             \/
 *             B
 *
 * `A`/`B` = H4 high/low, `[1]`/`[2]` = M5 nodes after `B`, `(3)` = first 1m candle above `A`.
 * Bearish mirrors every price around the start price.
 */
export interface OriginScenario {
  candles1m: Candle[]; // one continuous 1m series
  tA: number;
  priceA: number; // H4 high (low in the bearish mirror)
  tB: number;
  priceB: number; // H4 low (high in the bearish mirror)
  /** First slice end (`timestamp < tBRegistered`) at which the H4 zigzag holds `B` as a confirmed pivot. */
  tBRegistered: number;
  box1: { t1: number; confirm: number }; // M5 node [1]: t1 after tB, confirm before tBRegistered
  box2: { t1: number; confirm: number } | null; // M5 node [2] (null with `onlyOneNode`)
  tBreakA: number | null; // first 1m candle beyond priceA (null with `failBelowB`)
  tEnd: number;
  /** Set only with `mouthAtBreak`: a short 1m node straddles `priceA` at `tBreakA`, and `runScenarioAt` feeds the 1m series. */
  mouthAtBreak?: true;
}

const START_MS = 1_700_006_400_000; // 4h-aligned
const STEP_MS = 60_000;
const START_PRICE = 2000;

type LegName = 'lead' | 'rally1' | 'W' | 'A' | 'B' | 'h1' | 'l1' | 'h2' | 'l2' | 'tail';
interface Leg {
  name: LegName | string;
  target: number;
  bars: number;
}

// Leg table in 1m bars. Every adjacent pair of legs has a different slope, so a turn never
// produces two equal extremes on 1m, 5m or 4h.
const LEAD_IN: Leg[] = [
  { name: 'lead', target: 1950, bars: 1440 }, // 6 H4 bars down -> H4 low L0
  { name: 'rally1', target: 2005, bars: 900 },
  { name: 'W', target: 1998, bars: 35 }, // small M5 pullback: absorbs L0's self-Origin
  { name: 'A', target: 2060, bars: 1000 }, // ends at A
  { name: 'B', target: 2010, bars: 1200 }, // ends at B (> L0, so A->B is a valid H4 flag leg)
  { name: 'h1', target: 2030, bars: 60 },
  { name: 'l1', target: 2020, bars: 35 }, // [1] = h1 -> l1
];

const AFTER_ONE: Leg[] = [
  { name: 'h2', target: 2045, bars: 85 }, // breaks h1 -> [1] confirms
  { name: 'l2', target: 2035, bars: 40 }, // [2] = h2 -> l2
];

const TO_BREAK_A: Leg[] = [
  { name: 'up', target: 2055, bars: 220 }, // breaks h2 -> [2] confirms
  { name: 'plateau', target: 2058.5, bars: 900 }, // slow, strictly rising: no H4 pivot, keeps (3) after tBRegistered
  { name: 'break', target: 2080, bars: 300 }, // crosses A -> (3)
  { name: 'tail', target: 2090, bars: 120 },
];

// `mouthAtBreak`: the first part of `break` is replaced by a 1m pause across A. A short poke above A,
// a drop back below it and a resume form a corrective 1m flag whose edges straddle A at (3).
const MOUTH_PAUSE_AT_A: Leg[] = [
  { name: 'approach', target: 2059.5, bars: 20 }, // still below A
  { name: 'poke', target: 2061.2, bars: 2 }, // first candle beyond A = (3)
  { name: 'dip', target: 2058.8, bars: 5 }, // back below A
  { name: 'resume', target: 2075, bars: 30 }, // breaks the poke high -> the 1m node confirms
];

const ONE_NODE_TO_BREAK_A: Leg[] = [
  { name: 'up', target: 2055, bars: 400 }, // breaks h1 -> [1] confirms, no second node
  { name: 'plateau', target: 2058.5, bars: 900 },
  { name: 'break', target: 2080, bars: 300 },
  { name: 'tail', target: 2090, bars: 120 },
];

const FAIL_BELOW_B: Leg[] = [
  { name: 'up', target: 2050, bars: 800 }, // breaks h2 -> [2] confirms, stays below A
  { name: 'fall', target: 2000, bars: 150 }, // crosses B well after tBRegistered
  { name: 'tail', target: 1995, bars: 60 },
];

function buildCandles(legs: Leg[], mirror: boolean): { candles: Candle[]; legEnds: Record<string, number> } {
  const m = (p: number) => (mirror ? 2 * START_PRICE - p : p);
  const out: Candle[] = [];
  const legEnds: Record<string, number> = {};
  let cur = START_PRICE;
  let ts = START_MS;
  for (const leg of legs) {
    const target = m(leg.target);
    const delta = (target - cur) / leg.bars;
    for (let i = 0; i < leg.bars; i++) {
      const close = cur + delta;
      const wick = Math.abs(delta) * 0.25 + 0.2;
      out.push({
        timestamp: ts,
        open: cur,
        high: Math.max(cur, close) + wick,
        low: Math.min(cur, close) - wick,
        close,
        volume: 100,
        spread: 15,
      });
      cur = close;
      ts += STEP_MS;
    }
    legEnds[leg.name] = out.length - 1;
  }
  return { candles: out, legEnds };
}

/** ZigZag config the synthetic scenario geometry in this fixture was tuned against. */
const SCENARIO_ZIGZAG = {
  mode: 'flagpro_swing' as const,
  depth: 6,
  swingBars: 3,
  deviationPct: 0,
  deviationPoints: 0,
  backstep: 2,
  includeDevelopingLeg: true,
};

/** Pipeline settings used by `runScenarioAt`. */
export function scenarioSettings(settingsPatch: Partial<FlagProSettings> = {}): FlagProSettings {
  const d = DEFAULT_FLAGPRO_SETTINGS;
  return {
    ...d,
    zigzag: { ...SCENARIO_ZIGZAG },
    smartDisplayMode: false,
    historyDaysBack: 0,
    timeframes: {
      ...d.timeframes,
      '1W': { ...d.timeframes['1W'], useAsIndepPivot: false },
      '1D': { ...d.timeframes['1D'], useAsIndepPivot: false },
      '4h': { ...d.timeframes['4h'], useAsIndepPivot: true },
      '1h': { ...d.timeframes['1h'], useAsIndepPivot: false },
      '15m': { ...d.timeframes['15m'], useAsIndepPivot: false },
      '5m': { ...d.timeframes['5m'], showBoxes: true, useAsIndepPivot: false },
    },
    ...settingsPatch,
  };
}

function sliceTo(candles: Candle[], tMs: number): Candle[] {
  let hi = candles.length;
  let lo = 0;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].timestamp < tMs) lo = mid + 1;
    else hi = mid;
  }
  return candles.slice(0, lo);
}

function h4PivotsAt(candles1m: Candle[], tMs: number): ZigZagPivot[] {
  return buildAlternatingPivots(
    resampleCandles(sliceTo(candles1m, tMs), '4h'),
    SCENARIO_ZIGZAG,
    0.01
  );
}

export function runScenarioAt(
  s: OriginScenario,
  tMs: number,
  settingsPatch?: Partial<FlagProSettings>
): FlagProComputedSnapshot {
  const c1 = sliceTo(s.candles1m, tMs);
  const m5 = resampleCandles(c1, '5m');
  return runFlagProPipeline({
    symbol: 'XAUUSD',
    chartTf: '5m',
    chartCandles: m5,
    mtfCandles: {
      '4h': resampleCandles(c1, '4h'),
      '1h': resampleCandles(c1, '1h'),
      '15m': resampleCandles(c1, '15m'),
      '5m': m5,
      ...(s.mouthAtBreak ? { '1m': c1 } : {}),
    },
    settings: scenarioSettings(settingsPatch),
    pointSize: 0.01,
    digits: 2,
  });
}

function fail(msg: string): never {
  throw new Error(`originScenario fixture: ${msg}`);
}

function findNodeBox(snap: FlagProComputedSnapshot, tTop: number, tBottom: number): FlagBoxItem | undefined {
  const tol = 10 * 60_000;
  return snap.boxes.find(
    (b) =>
      b.tf === '5m' &&
      Math.abs(b.topPivotTimeMs - tTop) <= tol &&
      Math.abs(b.bottomPivotTimeMs - tBottom) <= tol
  );
}

export interface OriginScenarioOptions {
  failBelowB?: boolean;
  onlyOneNode?: boolean;
  bearish?: boolean;
  mouthAtBreak?: boolean;
  /** Prepends flat 1m warm-up candles strictly before `START_MS` (default 0). */
  prependWarmupBars?: number;
  /** Places a pullback touch into `[1]` either before `tBRegistered` or after `tBRegistered` (before break). */
  pullbackBox1?: 'before_reg' | 'after_reg';
  /** Places a pullback touch into `[2]` either before `tBreakA` or after `tBreakA`. */
  pullbackBox2?: 'before_break' | 'after_break';
  /** Extra 1m bars added to `FAIL_BELOW_B`'s `up` leg so the limit expires and `B` fails without an Origin entry. */
  extraFailHoldBars?: number;
}

export function buildOriginScenario(
  opts: OriginScenarioOptions = {}
): OriginScenario {
  const {
    failBelowB = false,
    onlyOneNode = false,
    bearish = false,
    mouthAtBreak = false,
    prependWarmupBars = 0,
    pullbackBox1,
    pullbackBox2,
    extraFailHoldBars = 0,
  } = opts;
  if (failBelowB && onlyOneNode) fail('failBelowB and onlyOneNode cannot be combined');
  if (mouthAtBreak && failBelowB) fail('mouthAtBreak needs a series that breaks A');

  // Opt-in (default off): the 1m pause is spliced in before the `break` leg.
  const withPause = (legs: Leg[]): Leg[] => {
    if (!mouthAtBreak) return legs;
    const at = legs.findIndex((l) => l.name === 'break');
    return [...legs.slice(0, at), ...MOUTH_PAUSE_AT_A, ...legs.slice(at)];
  };

  let tailLegs: Leg[] = failBelowB
    ? extraFailHoldBars > 0
      ? [
          FAIL_BELOW_B[0],
          { name: 'hold_after_up', target: 2054, bars: extraFailHoldBars },
          ...FAIL_BELOW_B.slice(1),
        ]
      : [...FAIL_BELOW_B]
    : withPause(onlyOneNode ? ONE_NODE_TO_BREAK_A : TO_BREAK_A);

  if (pullbackBox1 === 'before_reg' && onlyOneNode && !failBelowB) {
    // `up` (400 bars to 2055) breaks `h1` (~2030) early -> dip to 2029.5 before `tBRegistered`, then continue up
    const uIdx = tailLegs.findIndex((l) => l.name === 'up');
    if (uIdx >= 0) {
      tailLegs = [
        ...tailLegs.slice(0, uIdx),
        { name: 'up_confirm_1', target: 2045, bars: 95 },
        { name: 'pb1_early_dn', target: 2029.2, bars: 15 },
        { name: 'up', target: 2055, bars: 290 },
        ...tailLegs.slice(uIdx + 1),
      ];
    }
  } else if (pullbackBox1 === 'after_reg' && onlyOneNode && !failBelowB) {
    // Brisk breakout above `h1` so confirmation wick does not immediately self-fill `[1]`,
    // then hold gently past `tBRegistered` (~945m after B) before dipping to `[1]` (~2030).
    const uIdx = tailLegs.findIndex((l) => l.name === 'up');
    if (uIdx >= 0) {
      tailLegs = [
        ...tailLegs.slice(0, uIdx),
        { name: 'up_brisk', target: 2052, bars: 50 },
        { name: 'up', target: 2055, bars: 350 },
        ...tailLegs.slice(uIdx + 1),
      ];
    }
    const pIdx = tailLegs.findIndex((l) => l.name === 'plateau');
    if (pIdx >= 0) {
      const plat = tailLegs[pIdx];
      const firstBars = 580;
      const restBars = Math.max(80, plat.bars - firstBars - 30);
      tailLegs = [
        ...tailLegs.slice(0, pIdx),
        { name: 'plateau_a', target: 2057.2, bars: firstBars },
        { name: 'pb1_late_dn', target: 2029.2, bars: 15 },
        { name: 'pb1_late_up', target: 2057.6, bars: 15 },
        { name: 'plateau', target: plat.target, bars: restBars },
        ...tailLegs.slice(pIdx + 1),
      ];
    }
  }

  if (pullbackBox2 === 'before_break' && !onlyOneNode && !failBelowB) {
    const uIdx = tailLegs.findIndex((l) => l.name === 'up');
    if (uIdx >= 0) {
      tailLegs = [
        ...tailLegs.slice(0, uIdx + 1),
        { name: 'pb2_early_dn', target: 2044.2, bars: 15 },
        { name: 'pb2_early_up', target: 2055.2, bars: 15 },
        ...tailLegs.slice(uIdx + 1),
      ];
    }
  } else if (pullbackBox2 === 'after_break' && !onlyOneNode && !failBelowB) {
    const uIdx = tailLegs.findIndex((l) => l.name === 'up');
    if (uIdx >= 0) {
      tailLegs = [
        ...tailLegs.slice(0, uIdx),
        { name: 'up_brisk2', target: 2053, bars: 35 },
        { name: 'up', target: 2055, bars: 185 },
        ...tailLegs.slice(uIdx + 1),
      ];
    }
    const tIdx = tailLegs.findIndex((l) => l.name === 'tail');
    if (tIdx >= 0) {
      tailLegs = [
        ...tailLegs.slice(0, tIdx),
        { name: 'pb2_late_dn', target: 2044.2, bars: 15 },
        { name: 'tail', target: 2092, bars: tailLegs[tIdx].bars },
      ];
    }
  }

  const legs: Leg[] = [
    ...LEAD_IN,
    ...(onlyOneNode ? tailLegs : [...AFTER_ONE, ...tailLegs]),
  ];
  const built = buildCandles(legs, bearish);
  let candles = built.candles;
  const legEnds = { ...built.legEnds };

  if (prependWarmupBars > 0) {
    const warmStartMs = START_MS - prependWarmupBars * STEP_MS;
    const warm: Candle[] = [];
    for (let i = 0; i < prependWarmupBars; i++) {
      const ts = warmStartMs + i * STEP_MS;
      const wave = Math.sin(i * 0.05) * 0.3;
      const open = START_PRICE + wave;
      const close = START_PRICE + Math.sin((i + 1) * 0.05) * 0.3;
      warm.push({
        timestamp: ts,
        open,
        high: Math.max(open, close) + 0.15,
        low: Math.min(open, close) - 0.15,
        close,
        volume: 80,
        spread: 15,
      });
    }
    candles = [...warm, ...candles];
    for (const k of Object.keys(legEnds)) {
      legEnds[k] += prependWarmupBars;
    }
  }
  const ts = (i: number) => candles[i].timestamp;
  // `beyond(x, y)`: x is further in the A direction (up for the bullish shape) than y.
  const beyond = (x: number, y: number) => (bearish ? x < y : x > y);
  const extremeA = (c: Candle) => (bearish ? c.low : c.high);
  const extremeB = (c: Candle) => (bearish ? c.high : c.low);

  // A and B: the true 1m extremes around the leg turns.
  let iA = legEnds.W + 1;
  for (let i = iA; i <= legEnds.B; i++) if (beyond(extremeA(candles[i]), extremeA(candles[iA]))) iA = i;
  let iB = iA;
  for (let i = iA; i <= legEnds.h1; i++) if (beyond(extremeB(candles[iB]), extremeB(candles[i]))) iB = i;
  const tA = ts(iA);
  const priceA = extremeA(candles[iA]);
  const tB = ts(iB);
  const priceB = extremeB(candles[iB]);

  let tBreakA = NaN;
  for (let i = iB; i < candles.length; i++) {
    if (beyond(extremeA(candles[i]), priceA)) {
      tBreakA = ts(i);
      break;
    }
  }
  let tBreakB = NaN;
  for (let i = iB + 1; i < candles.length; i++) {
    if (beyond(priceB, extremeB(candles[i]))) {
      tBreakB = ts(i);
      break;
    }
  }
  if (failBelowB) {
    if (!Number.isNaN(tBreakA)) fail('failBelowB series must never break A');
    if (Number.isNaN(tBreakB)) fail('failBelowB series must break B');
  } else {
    if (Number.isNaN(tBreakA)) fail('series never breaks A');
    if (!Number.isNaN(tBreakB) && tBreakB < tBreakA) fail('series breaks B before A');
  }

  // tBRegistered: probe the engine's H4 zigzag minute by minute after B.
  const isB = (p: ZigZagPivot) =>
    p.confirmed && p.isHigh === bearish && Math.abs(p.price - priceB) < 1e-6;
  let tBRegistered = NaN;
  for (let t = tB + STEP_MS; t <= ts(candles.length - 1); t += STEP_MS) {
    if (h4PivotsAt(candles, t).some(isB)) {
      tBRegistered = t;
      break;
    }
  }
  if (Number.isNaN(tBRegistered)) fail('H4 zigzag never registers B');
  if (h4PivotsAt(candles, tBRegistered - STEP_MS).some(isB)) fail('tBRegistered is not the first registration moment');

  // The H4 A -> B leg must be a valid flag leg with nothing confirmed after B while the node is pending.
  const pendingEnd = failBelowB ? tBreakB : tBreakA;
  if (!(tBRegistered < pendingEnd)) fail(`B registers (${tBRegistered}) only after the pending phase ends (${pendingEnd})`);
  const h4 = h4PivotsAt(candles, pendingEnd);
  const idxB = h4.findIndex(isB);
  if (idxB < 1) fail('B is not preceded by an H4 pivot');
  const pA = h4[idxB - 1];
  if (!(pA.confirmed && pA.isHigh === !bearish && Math.abs(pA.price - priceA) < 1e-6)) {
    fail(`H4 pivot before B is not A (got ${pA.price} at ${pA.timestampMs})`);
  }
  if (!isValidFlagLeg(idxB - 1, h4)) fail('H4 A -> B is not a valid flag leg');
  if (h4.slice(idxB + 1).some((p) => p.confirmed)) fail('an H4 pivot after B is confirmed during the pending phase');

  // [1] and [2]: the M5 boxes built on the leg-table turns, as the pipeline reports them.
  const nodePivotTimes = (topLeg: string, bottomLeg: string): [number, number] => {
    const top = bearish ? bottomLeg : topLeg;
    const bottom = bearish ? topLeg : bottomLeg;
    return [ts(legEnds[top]), ts(legEnds[bottom])];
  };
  const snapEarly = runScenarioAt(
    { candles1m: candles } as OriginScenario,
    tBRegistered - STEP_MS
  );
  const b1 = findNodeBox(snapEarly, ...nodePivotTimes('h1', 'l1'));
  if (!b1) fail('[1] is not a confirmed M5 box before tBRegistered');
  const box1 = { t1: b1.t1Ms, confirm: b1.confirmationTimeMs };
  if (!(box1.t1 > tB)) fail('[1] t1 is not after B');
  if (!(box1.confirm < tBRegistered)) fail('[1] is not confirmed before tBRegistered');

  let box2: OriginScenario['box2'] = null;
  if (!onlyOneNode) {
    const snapLate = runScenarioAt({ candles1m: candles } as OriginScenario, pendingEnd - STEP_MS);
    const b2 = findNodeBox(snapLate, ...nodePivotTimes('h2', 'l2'));
    if (!b2) fail('[2] is not a confirmed M5 box before the pending phase ends');
    box2 = { t1: b2.t1Ms, confirm: b2.confirmationTimeMs };
    if (!failBelowB && !(tBreakA > b2.confirmationTimeMs)) fail('tBreakA is not after [2] confirms');
  }

  // failBelowB stops shortly after the break of B, before any new H4 pivot after B can register.
  const tEnd = failBelowB ? tBreakB + 30 * STEP_MS : ts(candles.length - 1) + STEP_MS;
  if (failBelowB && h4PivotsAt(candles, tEnd).slice(idxB + 1).some((p) => p.confirmed)) {
    fail('a new H4 pivot after B registers before tEnd');
  }

  return {
    candles1m: candles,
    tA,
    priceA,
    tB,
    priceB,
    tBRegistered,
    box1,
    box2,
    tBreakA: Number.isNaN(tBreakA) ? null : tBreakA,
    tEnd,
    ...(mouthAtBreak ? { mouthAtBreak: true as const } : {}),
  };
}
