import { describe, expect, it } from 'vitest';
import {
  requiredDataRange,
  runBacktestSync,
  splitSegments,
} from '../backtest/runner';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS } from '../types';
import { buildOriginScenario, OriginScenario } from './fixtures/originScenario';

const M1_MS = 60_000;

function makeSpecForScenario(
  s: OriginScenario,
  overrides: Partial<BacktestRunSpec> = {},
): BacktestRunSpec {
  const base = {
    ...DEFAULT_FLAGPRO_SETTINGS,
    timeframes: {
      ...DEFAULT_FLAGPRO_SETTINGS.timeframes,
      '4h': { ...DEFAULT_FLAGPRO_SETTINGS.timeframes['4h'], useAsIndepPivot: true },
    },
  };
  return {
    id: 'run_scenario',
    symbol: 'XAUUSD',
    fromMs: s.tB,
    toMs: s.tEnd,
    stepSec: 60,
    spreadPips: 0,
    htfAlignment: 'epoch',
    warmupMs: DEFAULT_WARMUP_MS,
    runoffMs: DEFAULT_RUNOFF_MS,
    pointSize: 0.01,
    digits: 2,
    settings: buildBacktestSettings(base),
    ...overrides,
  };
}

function findTradeNearBoxStart(
  trades: ReturnType<typeof runBacktestSync>['trades'],
  targetBoxT1Ms: number,
  tf = '5m',
) {
  const tol = 15 * M1_MS;
  return trades.find(
    (t) => t.tf === tf && Math.abs(t.boxGeometry.t1Ms - targetBoxT1Ms) <= tol,
  );
}

describe('backtestRunner walk-forward guarantees', () => {
  it(
    'no look-ahead: scenario of spec 6.1 (Origin before/after reg, DP before/after break, failBelowB)',
    () => {
      // Variant A: price returns to [1] BEFORE B is registered -> plain 'M5 ▲ Flag'
      const sA = buildOriginScenario({
        prependWarmupBars: 480,
        onlyOneNode: true,
        pullbackBox1: 'before_reg',
      });
      const resA = runBacktestSync({
        spec: makeSpecForScenario(sA),
        m1: sA.candles1m,
      });
      const tr1A = findTradeNearBoxStart(resA.trades, sA.box1.t1);
      expect(tr1A, 'trade on [1] in variant A').toBeDefined();
      expect(tr1A!.nodeTypeKey).toBe('M5 ▲ Flag');

      // Variant B: price returns to [1] AFTER registration, before (3) -> 'M5 ▲ Origin(H4)'
      const sB = buildOriginScenario({
        prependWarmupBars: 480,
        onlyOneNode: true,
        pullbackBox1: 'after_reg',
      });
      const resB = runBacktestSync({
        spec: makeSpecForScenario(sB),
        m1: sB.candles1m,
      });
      const tr1B = findTradeNearBoxStart(resB.trades, sB.box1.t1);
      expect(tr1B, 'trade on [1] in variant B').toBeDefined();
      expect(tr1B!.nodeTypeKey).toBe('M5 ▲ Origin(H4)');

      // [2] entered BEFORE (3) -> 'M5 ▲ Flag'
      const sDpEarly = buildOriginScenario({
        prependWarmupBars: 600,
        pullbackBox2: 'before_break',
      });
      const resDpEarly = runBacktestSync({
        spec: makeSpecForScenario(sDpEarly),
        m1: sDpEarly.candles1m,
      });
      const tr2Early = findTradeNearBoxStart(resDpEarly.trades, sDpEarly.box2!.t1);
      expect(tr2Early, 'trade on [2] before (3)').toBeDefined();
      expect(tr2Early!.nodeTypeKey).toBe('M5 ▲ Flag');

      // [2] entered AFTER (3) -> 'M5 ▲ DP(H4)'
      const sDpLate = buildOriginScenario({
        prependWarmupBars: 600,
        pullbackBox2: 'after_break',
      });
      const resDpLate = runBacktestSync({
        spec: makeSpecForScenario(sDpLate),
        m1: sDpLate.candles1m,
      });
      const tr2Late = findTradeNearBoxStart(resDpLate.trades, sDpLate.box2!.t1);
      expect(tr2Late, 'trade on [2] after (3)').toBeDefined();
      expect(tr2Late!.nodeTypeKey).toBe('M5 ▲ DP(H4)');

      // failBelowB WITH entry before failure: keeps type Origin and its real SL outcome
      const sFailEntered = buildOriginScenario({
        prependWarmupBars: 600,
        failBelowB: true,
      });
      const resFailEntered = runBacktestSync({
        spec: makeSpecForScenario(sFailEntered),
        m1: sFailEntered.candles1m,
      });
      const trFailEntered = findTradeNearBoxStart(resFailEntered.trades, sFailEntered.box1.t1);
      expect(trFailEntered, 'trade on [1] entered before B fails').toBeDefined();
      expect(trFailEntered!.nodeTypeKey).toBe('M5 ▲ Origin(H4)');
      expect(trFailEntered!.isClosed).toBe(true);
      expect(trFailEntered!.realizedR).toBe(-1);

      // failBelowB WITH failure after limit expires (no entry before failure): no Origin trade
      const sFailNoEntry = buildOriginScenario({
        prependWarmupBars: 600,
        failBelowB: true,
        extraFailHoldBars: 600,
      });
      const resFailNoEntry = runBacktestSync({
        spec: makeSpecForScenario(sFailNoEntry),
        m1: sFailNoEntry.candles1m,
      });
      const anyOriginOn1 = resFailNoEntry.trades.find(
        (t) =>
          t.tf === '5m' &&
          Math.abs(t.boxGeometry.t1Ms - sFailNoEntry.box1.t1) <= 15 * M1_MS &&
          (t.nodeTypeKey ?? '').includes('Origin'),
      );
      expect(anyOriginOn1).toBeUndefined();
    },
    120_000,
  );

  it('past stability: moving toMs later does not change trades closed before the earlier toMs', () => {
    const s = buildOriginScenario({
      prependWarmupBars: 480,
      onlyOneNode: true,
      pullbackBox1: 'before_reg',
    });
    const last = s.candles1m[s.candles1m.length - 1];
    const extendedCandles = [...s.candles1m];
    for (let i = 1; i <= 200; i++) {
      const ts = last.timestamp + i * M1_MS;
      const px = i <= 40 ? last.close + i * 2 : last.close + 80;
      extendedCandles.push({
        timestamp: ts,
        open: px - 1,
        high: px + 2,
        low: px - 2,
        close: px,
        volume: 100,
        spread: 15,
      });
    }
    const earlyToMs = s.tEnd + 60 * M1_MS;
    const lateToMs = s.tEnd + 200 * M1_MS;
    const rEarly = runBacktestSync({
      spec: makeSpecForScenario(s, { toMs: earlyToMs }),
      m1: extendedCandles,
    });
    const rFull = runBacktestSync({
      spec: makeSpecForScenario(s, { toMs: lateToMs }),
      m1: extendedCandles,
    });

    const closedBeforeEarly = rEarly.trades.filter(
      (t) => t.isClosed && t.exitTimeMs < earlyToMs,
    );
    expect(closedBeforeEarly.length).toBeGreaterThan(0);

    const fullById = new Map(rFull.trades.map((t) => [t.id, t]));
    for (const ct of closedBeforeEarly) {
      expect(fullById.get(ct.id)).toEqual(ct);
    }
  });

  it('segment independence: 1 segment and 4 segments give deep-equal trades', () => {
    const s = buildOriginScenario({
      prependWarmupBars: 480,
      pullbackBox2: 'after_break',
    });
    const spec = makeSpecForScenario(s, { stepSec: 300 });
    const r1 = runBacktestSync({ spec, m1: s.candles1m, segments: 1 });
    const r4 = runBacktestSync({ spec, m1: s.candles1m, segments: 4 });
    expect(r4.trades).toEqual(r1.trades);
    expect({ ...r4.stats, elapsedMs: 0 }).toEqual({ ...r1.stats, elapsedMs: 0 });
  });

  it('reproducible: two runs deep-equal (ignoring stats.elapsedMs)', () => {
    const s = buildOriginScenario({
      prependWarmupBars: 480,
      onlyOneNode: true,
      pullbackBox1: 'before_reg',
    });
    const spec = makeSpecForScenario(s, { stepSec: 300 });
    const rA = runBacktestSync({ spec, m1: s.candles1m });
    const rB = runBacktestSync({ spec, m1: s.candles1m });
    expect({ ...rA, stats: { ...rA.stats, elapsedMs: 0 } }).toEqual({
      ...rB,
      stats: { ...rB.stats, elapsedMs: 0 },
    });
  });

  it('splitSegments covers the range exactly, on whole steps', () => {
    const fromMs = 1_700_000_000_000;
    const stepSec = 60 as const;
    const stepMs = stepSec * 1000;
    const toMs = fromMs + 103 * stepMs;
    const s = buildOriginScenario();
    const spec = makeSpecForScenario(s, { fromMs, toMs, stepSec });
    const segs = splitSegments(spec, 4);

    expect(segs).toHaveLength(4);
    expect(segs[0].fromMs).toBe(fromMs);
    expect(segs[segs.length - 1].toMs).toBe(toMs);
    for (let i = 0; i < segs.length; i++) {
      expect(segs[i].toMs).toBeGreaterThan(segs[i].fromMs);
      expect((segs[i].fromMs - fromMs) % stepMs).toBe(0);
      expect((segs[i].toMs - fromMs) % stepMs).toBe(0);
      if (i > 0) {
        expect(segs[i].fromMs).toBe(segs[i - 1].toMs);
      }
    }
  });

  it('weekend steps are skipped', () => {
    const s = buildOriginScenario();
    const first500 = s.candles1m.slice(0, 500);
    // Remove 120 middle 1m bars to simulate a market-closed weekend gap
    const gapped = [...first500.slice(0, 200), ...first500.slice(320)];
    const fromMs = first500[150].timestamp;
    const toMs = first500[400].timestamp;
    const spec = makeSpecForScenario(s, { fromMs, toMs, stepSec: 60 });

    const res = runBacktestSync({ spec, m1: gapped });
    const calendarSteps = (toMs - fromMs) / M1_MS;
    expect(res.stats.steps).toBeLessThan(calendarSteps);
    expect(res.stats.steps).toBe(calendarSteps - 120);
  });

  it('cancel stops the walk', () => {
    const s = buildOriginScenario();
    const spec = makeSpecForScenario(s, {
      fromMs: s.candles1m[100].timestamp,
      toMs: s.candles1m[2000].timestamp,
      stepSec: 60,
    });
    let checks = 0;
    expect(() =>
      runBacktestSync({
        spec,
        m1: s.candles1m,
        shouldCancel: () => {
          checks++;
          return checks >= 2;
        },
      }),
    ).toThrow('cancelled');
  });

  it('stepSec 300 never sees a label earlier than stepSec 60', () => {
    const s = buildOriginScenario({
      prependWarmupBars: 480,
      pullbackBox2: 'after_break',
    });
    // Align `fromMs` to a 5m boundary so step clocks overlap cleanly
    const alignedFrom = Math.ceil(s.tB / 300_000) * 300_000;
    const r60 = runBacktestSync({
      spec: makeSpecForScenario(s, { fromMs: alignedFrom, stepSec: 60 }),
      m1: s.candles1m,
    });
    const r300 = runBacktestSync({
      spec: makeSpecForScenario(s, { fromMs: alignedFrom, stepSec: 300 }),
      m1: s.candles1m,
    });

    const map60 = new Map(r60.trades.map((t) => [`${t.nodeKey}|${t.nodeTypeKey}`, t]));
    expect(r300.trades.length).toBeGreaterThan(0);
    for (const t300 of r300.trades) {
      const match = map60.get(`${t300.nodeKey}|${t300.nodeTypeKey}`);
      if (match) {
        expect(t300.labelFirstSeenMs).toBeGreaterThanOrEqual(match.labelFirstSeenMs);
      }
    }
  });

  it('requiredDataRange includes warm-up and run-off', () => {
    const s = buildOriginScenario();
    const spec = makeSpecForScenario(s, {
      fromMs: 1_700_000_000_000,
      toMs: 1_705_000_000_000,
      warmupMs: 1_000_000,
      runoffMs: 500_000,
    });
    expect(requiredDataRange(spec)).toEqual({
      fromMs: 1_699_999_000_000,
      toMs: 1_705_000_500_000,
    });
  });
});
