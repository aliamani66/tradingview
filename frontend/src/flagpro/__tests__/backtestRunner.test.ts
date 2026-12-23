import { describe, expect, it } from 'vitest';
import {
  BacktestRunResult,
  finalizeSegmentsSync,
  requiredDataRange,
  runBacktestInWorkers,
  runBacktestSync,
  sliceCandlesForSegment,
  splitSegments,
  walkSegmentWithStats,
  withWalkedWarmup,
  WorkerRequest,
  WorkerResponse,
} from '../backtest/runner';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { buildOriginScenario, OriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;

function makeSpecForScenario(
  s: OriginScenario,
  overrides: Partial<BacktestRunSpec> = {},
): BacktestRunSpec {
  const base = scenarioSettings();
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

      // Variant B: price returns to [1] long AFTER registration. E-04: the limit deadline counts
      // from the node's first sighting, so that late pullback lands after the order expired and
      // the mid-life rename no longer revives it -> no trade on [1].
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
      expect(tr1B, 'no revived trade on [1] in variant B (E-04)').toBeUndefined();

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

      // [2] entered AFTER (3): the break renames the node to DP(H4) ~+1361m, and the late pullback
      // lands ~+1654m. E-04: the limit deadline counts from the node's FIRST sighting (~+239m, so
      // it expired ~+539m); the rename used to re-anchor it and revive the order — it no longer does.
      const sDpLate = buildOriginScenario({
        prependWarmupBars: 600,
        pullbackBox2: 'after_break',
      });
      const resDpLate = runBacktestSync({
        spec: makeSpecForScenario(sDpLate),
        m1: sDpLate.candles1m,
      });
      const tr2Late = findTradeNearBoxStart(resDpLate.trades, sDpLate.box2!.t1);
      expect(tr2Late, 'no revived trade on [2] after (3) (E-04)').toBeUndefined();

      // failBelowB: the box1 pullback lands ~+1078m while the node's first sighting is ~+130m.
      // E-04: the limit deadline counts from that first sighting (expired ~+430m); the old code
      // re-anchored on the rename (+945m) and revived the order as an Origin trade — it no longer
      // does, so no Origin trade on [1] even in the "entry before failure" variant.
      const sFailEntered = buildOriginScenario({
        prependWarmupBars: 600,
        failBelowB: true,
      });
      const resFailEntered = runBacktestSync({
        spec: makeSpecForScenario(sFailEntered),
        m1: sFailEntered.candles1m,
      });
      const trFailEntered = findTradeNearBoxStart(resFailEntered.trades, sFailEntered.box1.t1);
      expect(trFailEntered, 'no revived Origin trade on [1] (E-04)').toBeUndefined();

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
    expect({ ...r4.stats, elapsedMs: 0, telemetry: undefined }).toEqual({
      ...r1.stats,
      elapsedMs: 0,
      telemetry: undefined,
    });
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
    expect({ ...rA, stats: { ...rA.stats, elapsedMs: 0, telemetry: undefined } }).toEqual({
      ...rB,
      stats: { ...rB.stats, elapsedMs: 0, telemetry: undefined },
    });
  });

  it('E-01: a node already alive at fromMs keeps its real first-seen time (warm-up is walked)', () => {
    // Trades of [A, end) must equal the trades of [A - x, end) whose entry is at or after A.
    // Before the fix a 1m node that live had already given up on was still "new" at A and got a trade.
    const s = buildOriginScenario({
      prependWarmupBars: 480,
      onlyOneNode: true,
      pullbackBox1: 'before_reg',
    });
    // Node is first seen at tB+134m and enters at tB+203m; the cut sits between the two so the
    // node is already alive at `a` and its real first-seen (pre-cut) time must be kept.
    const a = s.tB + 170 * M1_MS;
    const x = 600 * M1_MS;
    const longer = runBacktestSync({
      spec: makeSpecForScenario(s, { fromMs: a - x }),
      m1: s.candles1m,
    });
    const expected = longer.trades.filter((t) => t.entryTimeMs >= a);
    expect(expected.length).toBeGreaterThan(0);

    for (const segments of [1, 4]) {
      const short = runBacktestSync({
        spec: makeSpecForScenario(s, { fromMs: a }),
        m1: s.candles1m,
        segments,
      });
      expect(short.trades).toEqual(expected);
    }
  }, 60_000);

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
    // The warm-up is walked too, so the walk starts at the first candle: one step per closed candle,
    // and none for the 120 removed minutes.
    const closedBars = gapped.filter((c) => c.timestamp + M1_MS < toMs).length;
    expect(closedBars).toBeLessThan((toMs - gapped[0].timestamp) / M1_MS);
    expect(res.stats.steps).toBe(closedBars);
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

  it('sliceCandlesForSegment slices [fromMs, toMs) accurately via binary search', () => {
    const s = buildOriginScenario({ prependWarmupBars: 100 });
    const c = s.candles1m;
    const fromMs = c[25].timestamp;
    const toMs = c[75].timestamp;
    const sliced = sliceCandlesForSegment(c, fromMs, toMs);
    expect(sliced).toEqual(c.slice(25, 75));
    expect(sliceCandlesForSegment(c, c[c.length - 1].timestamp + M1_MS, toMs + 100_000_000)).toEqual([]);
  });

  it('walkSegmentWithStats, per-segment slicing with seedHtf, and finalizeSegmentsSync match 1-segment runBacktestSync', () => {
    const s = buildOriginScenario({
      prependWarmupBars: 5500,
      pullbackBox2: 'after_break',
    });
    // Use 5000m warmup (= DEFAULT_BAR_CAPS['1m']) with 5500m prepended so segments slice strictly past m1[0]
    // and exercise seedHtf while keeping full 1m/5m/15m chart mapping identical across segments.
    const warmupMs = 5000 * M1_MS;
    const spec = makeSpecForScenario(s, {
      stepSec: 300,
      warmupMs,
    });

    // The run walks from `fromMs - warmupMs`, so the manual segments must cover the same range.
    const segs = splitSegments(withWalkedWarmup(spec), 4);
    expect(segs[3].fromMs - warmupMs).toBeGreaterThan(s.candles1m[0].timestamp);

    const ref = runBacktestSync({ spec, m1: s.candles1m, segments: 1 });
    const seg4 = runBacktestSync({ spec, m1: s.candles1m, segments: 4 });
    expect(seg4.trades).toEqual(ref.trades);
    expect({ ...seg4.stats, elapsedMs: 0, telemetry: undefined }).toEqual({
      ...ref.stats,
      elapsedMs: 0,
      telemetry: undefined,
    });

    const walked = segs.map((seg) =>
      walkSegmentWithStats({
        spec,
        m1: s.candles1m,
        segFromMs: seg.fromMs,
        segToMs: seg.toMs,
      }),
    );
    const stepsSum = walked.reduce((acc, w) => acc + w.stepsRun, 0);
    expect(stepsSum).toBe(ref.stats.steps);

    const simM1 = sliceCandlesForSegment(
      s.candles1m,
      spec.fromMs - warmupMs,
      spec.toMs + spec.runoffMs,
    );
    const finalized = finalizeSegmentsSync({
      spec,
      m1: simM1,
      segTimelines: walked.map((w) => w.timelines),
      segStartsMs: segs.map((seg) => seg.fromMs),
    });
    expect(finalized.trades).toEqual(ref.trades);
    expect(finalized.nodeCount).toBe(ref.stats.nodes);
  });

  it('forwards warm-up entries from the finalizer worker to the next chunk', async () => {
    const s = buildOriginScenario({ prependWarmupBars: 200 });
    const spec = makeSpecForScenario(s);
    const original = globalThis.Worker;
    class FakeWorker {
      onmessage?: (e: { data: WorkerResponse }) => void;
      terminate() {}
      postMessage(req: WorkerRequest) {
        this.onmessage?.({ data: req.type === 'walk'
          ? { type: 'done', timelines: [], stepsRun: 1 }
          : { type: 'finalized', trades: [], timelines: [], nodeCount: 0, warmupSpentNodeKeys: ['spent'] } });
      }
    }
    try {
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const result = await runBacktestInWorkers({ spec, m1: s.candles1m, workers: 2 });
      expect(result.warmupSpentNodeKeys).toEqual(['spent']);
    } finally {
      globalThis.Worker = original;
    }
  });

  it('aborts runBacktestInWorkers immediately during walking and finalizing even when terminated Workers emit no events', async () => {
    const s = buildOriginScenario({ prependWarmupBars: 200 });
    const spec = makeSpecForScenario(s);
    const origWorker = (globalThis as Record<string, unknown>).Worker;

    interface MockWorkerInstance {
      terminated: boolean;
      posted: WorkerRequest[];
      onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null;
      onerror: ((ev: ErrorEvent) => void) | null;
      postMessage: (msg: WorkerRequest) => void;
      terminate: () => void;
    }

    const spawned: MockWorkerInstance[] = [];
    let autoFinishWalk = false;

    class SilentTerminateWorker implements MockWorkerInstance {
      terminated = false;
      posted: WorkerRequest[] = [];
      onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;

      constructor() {
        spawned.push(this);
      }

      postMessage(msg: WorkerRequest) {
        this.posted.push(msg);
        if (autoFinishWalk && msg.type === 'walk') {
          queueMicrotask(() => {
            if (!this.terminated) {
              this.onmessage?.({
                data: { type: 'done', timelines: [], stepsRun: 1 },
              } as unknown as MessageEvent<WorkerResponse>);
            }
          });
        }
      }

      terminate() {
        // Real browser Worker.terminate() kills the thread without firing onmessage or onerror.
        this.terminated = true;
      }
    }

    (globalThis as Record<string, unknown>).Worker = SilentTerminateWorker;
    try {
      // Case 1: Abort during walking
      const ac1 = new AbortController();
      const p1 = runBacktestInWorkers({
        spec,
        m1: s.candles1m,
        workers: 2,
        signal: ac1.signal,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(spawned.length).toBe(2);
      ac1.abort();

      const res1 = await Promise.race<'rejected' | 'resolved' | 'hung'>([
        p1.then(
          (): 'resolved' => 'resolved',
          (err: unknown): 'rejected' => {
            expect(err instanceof Error ? err.message : String(err)).toBe('cancelled');
            return 'rejected';
          },
        ),
        new Promise<'hung'>((r) => setTimeout(() => r('hung'), 250)),
      ]);
      expect(res1).toBe('rejected');
      expect(spawned.every((w) => w.terminated)).toBe(true);

      // Case 2: Abort during finalizing
      spawned.length = 0;
      autoFinishWalk = true;
      const ac2 = new AbortController();
      const stages: string[] = [];
      const p2: Promise<BacktestRunResult> = runBacktestInWorkers({
        spec,
        m1: s.candles1m,
        workers: 2,
        signal: ac2.signal,
        onStage: (st) => stages.push(st),
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(stages).toContain('finalizing');
      const finalizeWorker = spawned[spawned.length - 1];
      expect(finalizeWorker.posted[0]?.type).toBe('finalize');
      ac2.abort();

      const res2 = await Promise.race<'rejected' | 'resolved' | 'hung'>([
        p2.then(
          (): 'resolved' => 'resolved',
          (err: unknown): 'rejected' => {
            expect(err instanceof Error ? err.message : String(err)).toBe('cancelled');
            return 'rejected';
          },
        ),
        new Promise<'hung'>((r) => setTimeout(() => r('hung'), 250)),
      ]);
      expect(res2).toBe('rejected');
      expect(finalizeWorker.terminated).toBe(true);
    } finally {
      if (origWorker === undefined) {
        delete (globalThis as Record<string, unknown>).Worker;
      } else {
        (globalThis as Record<string, unknown>).Worker = origWorker;
      }
    }
  });
});
