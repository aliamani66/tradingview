import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { applyForwardExtensionAndSwaps } from '../engine/boxExtension';
import { simulateTimelineTrades } from '../backtest/tradePass';
import { DEFAULT_FLAGPRO_SETTINGS, FlagBoxItem } from '../types';
import { BacktestRunSpec, buildBacktestSettings, DEFAULT_RUNOFF_MS, DEFAULT_WARMUP_MS } from '../backtest/runSettings';
import type { NodeInterval, NodeTimeline } from '../backtest/nodeTimeline';
import { buildNodeIdentity, formatNodeName } from '../engine/nodeIdentity';

const M1_MS = 60_000;
// H1 bullish box confirmed at 09:00 UTC
const CONFIRM_TS = Date.UTC(2026, 2, 2, 9, 0, 0);
const H1_10 = Date.UTC(2026, 2, 2, 10, 0, 0);
const ENTRY_TS = Date.UTC(2026, 2, 2, 10, 20, 0); // backtest fills limit here
const FINE_BREAK_TS = Date.UTC(2026, 2, 2, 10, 50, 0); // first 1m bar poking box.bottom

function makeBox(overrides: Partial<FlagBoxItem> = {}): FlagBoxItem {
  const b: FlagBoxItem = {
    id: 'box_h1',
    boxName: 'H1_Box',
    tf: '1h',
    tfTag: 'H1',
    swingIdx: 1,
    t1Ms: CONFIRM_TS - 30 * M1_MS,
    t2Ms: CONFIRM_TS,
    formationTimeMs: CONFIRM_TS - 30 * M1_MS,
    confirmationTimeMs: CONFIRM_TS,
    topPivotTimeMs: CONFIRM_TS - 20 * M1_MS,
    bottomPivotTimeMs: CONFIRM_TS - 10 * M1_MS,
    top: 2010,
    bottom: 2000,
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
    displayLabel: 'H1 BU',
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

function m1Series(): Candle[] {
  const out: Candle[] = [];
  const end = Date.UTC(2026, 2, 2, 11, 30, 0);
  for (let ts = CONFIRM_TS; ts < end; ts += M1_MS) {
    // default: drift inside the box above the bottom
    out.push({ timestamp: ts, open: 2005, high: 2006, low: 2004, close: 2005, volume: 0 });
  }
  const idx = (t: number) => (t - CONFIRM_TS) / M1_MS;
  // departure above top by 15% of height (2011.5), staying above entry (box.top = 2010)
  for (let i = idx(CONFIRM_TS) + 35; i < idx(ENTRY_TS); i++) {
    out[i] = { ...out[i], open: 2012, high: 2014, low: 2012, close: 2013, volume: 0 };
  }
  // return to the entry edge, fill limit at 10:20
  out[idx(ENTRY_TS)] = { ...out[idx(ENTRY_TS)], open: 2011, high: 2011, low: 2009.5, close: 2010, volume: 0 };
  // drift down, fine break of box.bottom at 10:50
  for (let i = idx(ENTRY_TS) + 1; i < idx(FINE_BREAK_TS); i++) {
    out[i] = { ...out[i], open: 2005, high: 2006, low: 2004, close: 2005, volume: 0 };
  }
  out[idx(FINE_BREAK_TS)] = { ...out[idx(FINE_BREAK_TS)], open: 2001, high: 2002, low: 1999.5, close: 2001, volume: 0 };
  return out;
}

const spec: BacktestRunSpec = {
  id: 'run_p05',
  symbol: 'XAUUSD',
  fromMs: CONFIRM_TS,
  toMs: Date.UTC(2026, 2, 2, 12, 0, 0),
  stepSec: 60,
  spreadPips: 0,
  htfAlignment: 'ny_close',
  warmupMs: DEFAULT_WARMUP_MS,
  runoffMs: DEFAULT_RUNOFF_MS,
  pointSize: 0.01,
  digits: 2,
  settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS),
};

function intervalOf(box: FlagBoxItem): NodeTimeline {
  const identity = box.identity ?? buildNodeIdentity(box, DEFAULT_FLAGPRO_SETTINGS);
  const nodeTypeKey = box.nodeTypeKey ?? formatNodeName(identity, { showRefTf: true });
  const iv: NodeInterval = {
    fromMs: CONFIRM_TS,
    toMs: null,
    signature: `${nodeTypeKey}|B`,
    nodeTypeKey,
    nodeName: nodeTypeKey,
    isBuy: true,
    identity,
    originAnchorPrice: 0,
    box,
    dpBreakDir: null,
    mouthBreakDir: null,
    mouthParentTfTag: '',
  };
  return { key: `${nodeTypeKey}|B`, tf: box.tf, intervals: [iv] };
}

describe('P-05 node break time parity (chart vs backtest)', () => {
  it('chart mitigation uses coarse candle open while 1m truth breaks later mid-candle', () => {
    const box = makeBox();
    // Chart state: only coarse H1 candles cover the break region; 1m chart candles start later.
    const chartCandles: Candle[] = [
      { timestamp: Date.UTC(2026, 2, 2, 12, 0, 0), open: 2002, high: 2004, low: 2001, close: 2003, volume: 0 },
    ];
    const h1Agg: Candle[] = [
      // aggregate of 10:00-11:00: pokes box.bottom mid-candle at 10:50
      { timestamp: H1_10, open: 2005, high: 2014, low: 1999, close: 2001.5, volume: 0 },
    ];
    applyForwardExtensionAndSwaps({
      boxes: [box],
      chartCandles,
      chartTf: '1m',
      mtfCandles: { '1h': h1Agg },
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pipSize: 0.1,
    });
    expect(box.isMitigated).toBe(true);
    // Coarse chart break time = H1 candle open, not the true 1m break at 10:50
    expect(box.mitigationTimeMs).toBe(H1_10);
    expect(box.mitigationTimeMs).not.toBe(FINE_BREAK_TS);
  });

  it('chart mitigation is fine (== backtest 1m break) when 1m chart candles cover the break', () => {
    const box = makeBox();
    const chartCandles: Candle[] = m1Series();
    const h1Agg: Candle[] = [
      { timestamp: H1_10, open: 2005, high: 2014, low: 1999, close: 2001.5, volume: 0 },
    ];
    applyForwardExtensionAndSwaps({
      boxes: [box],
      chartCandles,
      chartTf: '1m',
      mtfCandles: { '1h': h1Agg },
      settings: DEFAULT_FLAGPRO_SETTINGS,
      pipSize: 0.1,
    });
    expect(box.isMitigated).toBe(true);
    // Handoff to the 1m chart series resolves the exact intrabar break, not the H1 open
    expect(box.mitigationTimeMs).toBe(FINE_BREAK_TS);
  });

  it('same 1m data: backtest takes the 10:20 entry; a coarse-mitigated box would reject it', () => {
    const m1 = m1Series();

    // Backtest state: box not mitigated -> fine 1m loop cuts only at the real break (10:50)
    const backtestBox = makeBox();
    const backtestTrade = simulateTimelineTrades({
      timelines: [intervalOf(backtestBox)],
      m1,
      spec,
    });
    expect(backtestTrade).toHaveLength(1);
    expect(backtestTrade[0].entryTimeMs).toBe(ENTRY_TS);

    // Chart state is unreachable in production (coarse mitigation only exists where 1m data
    // does not), but documents the data-coverage boundary: a coarse mitigationTimeMs (H1 open
    // 10:00) cuts the entry scan before the 10:20 fill the backtest takes.
    const chartBox = makeBox({ isMitigated: true, mitigationTimeMs: H1_10 });
    const chartTrade = simulateTimelineTrades({
      timelines: [intervalOf(chartBox)],
      m1,
      spec,
    });
    expect(chartTrade).toHaveLength(0);
  });
});
