import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../types/chart';
import { advanceExitBlock, finalizeSegmentsSync, finalizeWithOpenTradeExtension } from '../backtest/runner';
import { NodeInterval, NodeTimeline } from '../backtest/nodeTimeline';
import {
  BacktestRunSpec,
  buildBacktestSettings,
  DEFAULT_RUNOFF_MS,
  DEFAULT_WARMUP_MS,
} from '../backtest/runSettings';
import { BacktestTrade } from '../backtest/tradePass';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem } from '../types';

// K-01 (2026-12-05 live-parity review): a trade still open where a chunk's own data ends used to be
// deleted and re-traded by the next chunk. It must instead be continued with later candles until it
// closes (or the run's data ends), and be kept even when it never closes.

const M1_MS = 60_000;
const BASE_TS = Date.UTC(2026, 2, 2, 8, 0, 0); // Monday 08:00 UTC

function makeBox(overrides: Partial<FlagBoxItem> = {}): FlagBoxItem {
  const b: FlagBoxItem = {
    id: 'box_m5',
    boxName: 'M5_Box',
    tf: '5m',
    tfTag: 'M5',
    swingIdx: 1,
    t1Ms: BASE_TS + 10 * M1_MS,
    t2Ms: BASE_TS + 30 * M1_MS,
    formationTimeMs: BASE_TS + 20 * M1_MS,
    confirmationTimeMs: BASE_TS + 25 * M1_MS,
    topPivotTimeMs: BASE_TS + 15 * M1_MS,
    bottomPivotTimeMs: BASE_TS + 20 * M1_MS,
    top: 2010,
    bottom: 2005,
    isMitigated: false,
    baseColor: '#00e676',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: true,
    isPreIP: false,
    isLSBull: false,
    lsSourceTfTag: '',
    targetIPTimeMs: 0,
    targetIPIsHigh: false,
    isBOFlag: false,
    isRSBull: false,
    rsTags: [],
    isOInner: false,
    isOInnerBull: false,
    originSourceTfTag: '',
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    conciseRoleTag: 'Flag-BU',
    fullChainRoleTag: 'Flag-BU',
    displayLabel: 'M5 BU',
    drawColor: '#00e676',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...overrides,
  };
  const identity = buildNodeIdentity(b, DEFAULT_FLAGPRO_SETTINGS);
  b.identity = overrides.identity ?? identity;
  b.nodeTypeKey = overrides.nodeTypeKey ?? formatNodeName(b.identity, { showRefTf: true });
  b.displayLabel = overrides.displayLabel ?? b.nodeTypeKey;
  return b;
}

function makeTimeline(key: string, fromMs: number): NodeTimeline {
  const box = makeBox({ id: `box_${key}` });
  const identity = box.identity!;
  return {
    key,
    tf: '5m',
    intervals: [
      {
        fromMs,
        toMs: null,
        signature: `${box.nodeTypeKey}|B`,
        nodeTypeKey: box.nodeTypeKey ?? '',
        nodeName: box.displayLabel,
        isBuy: true,
        identity,
        originAnchorPrice: 0,
        box,
        dpBreakDir: null,
        mouthBreakDir: null,
        mouthParentTfTag: '',
      } satisfies NodeInterval,
    ],
  };
}

function makeSpec(toMs: number): BacktestRunSpec {
  return {
    id: 'run_boundary',
    symbol: 'XAUUSD',
    fromMs: BASE_TS,
    toMs,
    stepSec: 60,
    spreadPips: 0,
    htfAlignment: 'ny_close',
    warmupMs: DEFAULT_WARMUP_MS,
    runoffMs: DEFAULT_RUNOFF_MS,
    pointSize: 0.01,
    digits: 2,
    settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS),
  };
}

const ENTRY_IDX = 30;
const FLAT_BARS = 8000;
const SL_IDX = ENTRY_IDX + FLAT_BARS; // the stop is hit on this bar
const TOTAL = SL_IDX + 20;
const CUT_IDX = ENTRY_IDX + 4000; // the chunk's own data ends here, trade still open

function flatBar(i: number, overrides: Partial<Candle> = {}): Candle {
  return {
    timestamp: BASE_TS + i * M1_MS,
    open: 2012,
    high: 2013,
    low: 2011,
    close: 2012,
    volume: 100,
    ...overrides,
  };
}

/** Price leaves the box upward, comes back to the entry (bar 30), then sits still until the stop (bar SL_IDX). */
function makeFullSeries(): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < TOTAL; i++) {
    if (i < 26) {
      out.push({ timestamp: BASE_TS + i * M1_MS, open: 2008, high: 2009, low: 2007, close: 2008, volume: 100 });
    } else if (i === ENTRY_IDX) {
      out.push(flatBar(i, { low: 2009.8 }));
    } else if (i === SL_IDX) {
      out.push(flatBar(i, { low: 1990, close: 1995 }));
    } else {
      out.push(flatBar(i));
    }
  }
  return out;
}

const T0 = BASE_TS + 26 * M1_MS;
const SPEC = makeSpec(BASE_TS + TOTAL * M1_MS);

/** Serves candles of `series` inside `[fromMs, toMs)` the way the candle API does. */
function loaderFor(series: Candle[]) {
  return vi.fn(async (fromMs: number, toMs: number) =>
    series.filter((c) => c.timestamp >= fromMs && c.timestamp < toMs),
  );
}

describe('K-01 — open trades at a chunk border are continued, not deleted', () => {
  it('a trade still open where the chunk data ends is continued until it closes and equals the full-data trade', async () => {
    const full = makeFullSeries();
    const timelines = [makeTimeline('5m|open|1', T0)];

    const reference = finalizeSegmentsSync({ spec: SPEC, m1: full, segTimelines: [timelines], segStartsMs: [T0] });
    expect(reference.trades).toHaveLength(1);
    expect(reference.trades[0].isOpen).toBe(false);
    expect(reference.trades[0].exitTimeMs).toBe(BASE_TS + SL_IDX * M1_MS);

    // What the chunk sees on its own: the same trade is still open when its data ends.
    const chunkM1 = full.slice(0, CUT_IDX);
    const withoutMore = finalizeSegmentsSync({ spec: SPEC, m1: chunkM1, segTimelines: [timelines], segStartsMs: [T0] });
    expect(withoutMore.trades).toHaveLength(1);
    expect(withoutMore.trades[0].isOpen).toBe(true);

    const loadMore = loaderFor(full);
    const res = await finalizeWithOpenTradeExtension({
      spec: SPEC,
      m1: chunkM1,
      segTimelines: [timelines],
      segStartsMs: [T0],
      extend: { loadMore, untilMs: BASE_TS + TOTAL * M1_MS },
    });

    expect(res.trades).toHaveLength(1);
    expect(res.trades[0].isOpen).toBe(false);
    expect(res.trades[0].exitTimeMs).toBe(BASE_TS + SL_IDX * M1_MS);
    expect(res.trades[0]).toEqual(reference.trades[0]);
    expect(res.trades[0].boundaryTruncated).toBeUndefined();
    expect(res.boundaryOpenTrades).toBe(1);
    expect(res.boundaryStillOpenTrades).toBe(0);
    // Only candles after what the chunk already had are fetched.
    expect(loadMore).toHaveBeenCalledTimes(1);
    expect(loadMore.mock.calls[0][0]).toBe(chunkM1[chunkM1.length - 1].timestamp + M1_MS);
  });

  it('a trade still open when the run data ends is kept as open and counted, never dropped', async () => {
    const full = makeFullSeries();
    const timelines = [makeTimeline('5m|open|1', T0)];
    const chunkM1 = full.slice(0, CUT_IDX);

    // Nothing after the chunk's data (the run ends here).
    const atEnd = await finalizeWithOpenTradeExtension({
      spec: SPEC,
      m1: chunkM1,
      segTimelines: [timelines],
      segStartsMs: [T0],
      extend: { loadMore: loaderFor(full), untilMs: chunkM1[chunkM1.length - 1].timestamp + M1_MS },
    });
    expect(atEnd.trades).toHaveLength(1);
    expect(atEnd.trades[0].isOpen).toBe(true);
    expect(atEnd.trades[0].boundaryTruncated).toBeUndefined();
    expect(atEnd.boundaryOpenTrades).toBe(1);
    expect(atEnd.boundaryStillOpenTrades).toBe(1);

    // The allowed horizon stops before the trade closes.
    const horizonMs = BASE_TS + (SL_IDX - 100) * M1_MS;
    const capped = await finalizeWithOpenTradeExtension({
      spec: SPEC,
      m1: chunkM1,
      segTimelines: [timelines],
      segStartsMs: [T0],
      extend: { loadMore: loaderFor(full), untilMs: horizonMs, blockMs: 1000 * M1_MS },
    });
    expect(capped.trades).toHaveLength(1);
    expect(capped.trades[0].isOpen).toBe(true);
    expect(capped.boundaryOpenTrades).toBe(1);
    expect(capped.boundaryStillOpenTrades).toBe(1);
  });

  it('only the still-open nodes are simulated again; closed trades are left untouched', async () => {
    const full = makeFullSeries();
    const openTl = makeTimeline('5m|open|1', T0);
    const chunkM1 = full.slice(0, CUT_IDX);

    // A second node of the same chunk that already closed inside the chunk's own data.
    // It is added by the first pass only, the way a closed trade of the chunk would be.
    const seenKeys: string[][] = [];
    let closedNeighbour: BacktestTrade | null = null;
    const res = await finalizeWithOpenTradeExtension({
      spec: SPEC,
      m1: chunkM1,
      segTimelines: [[openTl]],
      segStartsMs: [T0],
      extend: { loadMore: loaderFor(full), untilMs: BASE_TS + TOTAL * M1_MS },
      advance: async (block, bars) => {
        seenKeys.push(block.trades.map(t => t.nodeKey));
        return advanceExitBlock(SPEC, block, bars);
      },
      runFinalize: (m1) => {
        const r = finalizeSegmentsSync({ spec: SPEC, m1, segTimelines: [[openTl]], segStartsMs: [T0] });
        closedNeighbour = { ...r.trades[0], id: 'bt_closed_neighbour', nodeKey: '5m|closed|2',
          isOpen: false, isClosed: true, slModes: {} as BacktestTrade['slModes'] };
        return { ...r, trades: [...r.trades, closedNeighbour] };
      },
    });

    expect(seenKeys).toEqual([['5m|open|1']]);
    const byKey = new Map(res.trades.map((t) => [t.nodeKey, t]));
    expect(Array.from(byKey.keys()).sort()).toEqual(['5m|closed|2', '5m|open|1']);
    expect(byKey.get('5m|closed|2')).toEqual(closedNeighbour);
    expect(byKey.get('5m|open|1')!.isOpen).toBe(false);
    expect(byKey.get('5m|open|1')!.exitTimeMs).toBe(BASE_TS + SL_IDX * M1_MS);
    expect(res.boundaryOpenTrades).toBe(1);
    expect(res.boundaryStillOpenTrades).toBe(0);
  });

  it('an empty block (weekend) does not stop the search for the exit', async () => {
    const full = makeFullSeries();
    const timelines = [makeTimeline('5m|open|1', T0)];
    const chunkM1 = full.slice(0, CUT_IDX);
    const calls: Array<[number, number]> = [];
    const base = loaderFor(full);

    const res = await finalizeWithOpenTradeExtension({
      spec: SPEC,
      m1: chunkM1,
      segTimelines: [timelines],
      segStartsMs: [T0],
      extend: {
        loadMore: async (fromMs: number, toMs: number) => {
          calls.push([fromMs, toMs]);
          // The first block comes back empty, as a holiday week would.
          return calls.length === 1 ? [] : base(fromMs, toMs);
        },
        untilMs: BASE_TS + TOTAL * M1_MS,
        blockMs: 500 * M1_MS,
      },
    });

    expect(calls.length).toBeGreaterThan(1);
    expect(res.trades).toHaveLength(1);
    expect(res.trades[0].isOpen).toBe(false);
    expect(res.trades[0].exitTimeMs).toBe(BASE_TS + SL_IDX * M1_MS);
    expect(res.boundaryStillOpenTrades).toBe(0);
  });

  it.each([60, 300] as const)('continues exact exit tracks across many small blocks (%is)', async stepSec => {
    const full = makeFullSeries();
    const spec = { ...SPEC, stepSec, spreadPips: 0.1 };
    const timelines = [makeTimeline('5m|open|1', T0)];
    if (stepSec === 300) {
      full[ENTRY_IDX] = flatBar(ENTRY_IDX);
      full[ENTRY_IDX + 5] = flatBar(ENTRY_IDX + 5, { low: 2009.8 });
    }
    // Give trailing and fixed tracks different outcomes before the final stop.
    full[CUT_IDX + 15] = flatBar(CUT_IDX + 15, { high: 2027 });
    full[CUT_IDX + 205] = flatBar(CUT_IDX + 205, { low: 2008 });
    const args = { spec, segTimelines: [timelines], segStartsMs: [T0] };
    const reference = finalizeSegmentsSync({ ...args, m1: full });
    expect(reference.trades).toHaveLength(1);
    const res = await finalizeWithOpenTradeExtension({
      ...args, m1: full.slice(0, CUT_IDX),
      extend: { loadMore: loaderFor(full), untilMs: BASE_TS + TOTAL * M1_MS, blockMs: 171 * M1_MS },
    });
    expect(res.trades).toEqual(reference.trades);
  });

  it('without an extension the result is the plain finalize', async () => {
    const full = makeFullSeries();
    const timelines = [makeTimeline('5m|open|1', T0)];
    const chunkM1 = full.slice(0, CUT_IDX);

    const res = await finalizeWithOpenTradeExtension({
      spec: SPEC,
      m1: chunkM1,
      segTimelines: [timelines],
      segStartsMs: [T0],
    });

    expect(res.trades).toHaveLength(1);
    expect(res.trades[0].isOpen).toBe(true);
    expect(res.boundaryOpenTrades).toBe(0);
    expect(res.boundaryStillOpenTrades).toBe(0);
    const plain: BacktestTrade[] = finalizeSegmentsSync({ spec: SPEC, m1: chunkM1, segTimelines: [timelines], segStartsMs: [T0] }).trades;
    expect(res.trades).toEqual(plain);
  });
});
