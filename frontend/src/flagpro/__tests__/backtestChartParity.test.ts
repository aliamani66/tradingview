import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { runBacktestSync } from '../backtest/runner';
import { BacktestRunSpec, buildBacktestSettings } from '../backtest/runSettings';
import { BacktestTrade } from '../backtest/tradePass';
import { runFlagProPipeline } from '../engine/pipeline';
import { applyTradeLedger, createTradeLedger, tradeLedgerScopeKey } from '../engine/tradeLedger';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagProSettings,
  SimulatedTradeSetup,
  StopLossMode,
} from '../types';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;
const CUT_MS = 5 * M1_MS; // replay cuts every 5m; coarse cuts miss entries whose box leaves the pending window between cuts
const SPREAD_PIPS = 0.8; // DEFAULT estimatedSpreadPips; fixture candles carry no spread field

const tradeKey = (t: { nodeTypeKey?: string; entryTimeMs: number; isBuy: boolean }) =>
  `${t.nodeTypeKey ?? '∅'}|${t.entryTimeMs}|${t.isBuy ? 'B' : 'S'}`;

function makeSpec(candles: Candle[]): BacktestRunSpec {
  return {
    id: 'parity',
    symbol: 'XAUUSD',
    fromMs: candles[0].timestamp,
    toMs: candles[candles.length - 1].timestamp,
    stepSec: 60,
    spreadPips: SPREAD_PIPS,
    htfAlignment: 'epoch',
    warmupMs: 0,
    runoffMs: 0,
    pointSize: 0.01,
    digits: 2,
    settings: buildBacktestSettings(scenarioSettings()),
  };
}

/** Replay/live path: forward asOf cuts (cutMs apart) through the full pipeline, trades kept in a ledger. */
function chartTradesForMode(
  candles: Candle[],
  spec: BacktestRunSpec,
  slMode: StopLossMode,
  cutMs: number = CUT_MS,
): SimulatedTradeSetup[] {
  const settings: FlagProSettings = { ...structuredClone(spec.settings), slMode };
  const scopeKey = tradeLedgerScopeKey(spec.symbol, '1m', settings, true);
  const ledger = createTradeLedger();
  const slicer = new AsOfMtfSlicer(candles, spec.htfAlignment);
  let last = applyTradeLedger({
    ledger,
    snapshot: runFlagProPipeline({
      symbol: spec.symbol,
      chartTf: '1m',
      chartCandles: [],
      mtfCandles: {},
      settings,
      pointSize: spec.pointSize,
      digits: spec.digits,
    }),
    nowMs: 0,
    scopeKey,
    exitCandles: [],
    settings,
    pointSize: spec.pointSize,
    pipSize: 0.1,
  });
  for (let T = spec.fromMs; T <= spec.toMs; T += cutMs) {
    const view = slicer.advanceTo(T);
    const m1 = view.mtfCandles['1m'] ?? [];
    const snap = runFlagProPipeline({
      symbol: spec.symbol,
      chartTf: '1m',
      chartCandles: m1,
      mtfCandles: view.mtfCandles,
      settings,
      pointSize: spec.pointSize,
      digits: spec.digits,
      replayTimeMs: T,
    });
    last = applyTradeLedger({
      ledger,
      snapshot: snap,
      nowMs: T,
      scopeKey,
      exitCandles: m1,
      settings,
      pointSize: spec.pointSize,
      pipSize: 0.1,
    });
  }
  return last.allEvaluatedTrades;
}

// The backtest timeline path forces `passesRoleFilter: true` (tradePass.ts) and never consults
// the chart trade filters (tradeSimulator.ts gates on `box.passesRoleFilter || hasMouth || ...`
// and `!rejectedByChartFilter`). The two backtest-only keys once listed here as a P-05 candidate
// (`M5 ▲ DP(H4)|1700380140000|B`, `M15 ▲ Origin(H4)/DP(H4)|1700380140000|B`) turned out to be
// rename-revived expired orders, not a filter gap: E-04 anchors all deadlines on the node's
// first sighting, so a rename no longer revives them and parity on this fixture is exact.
// The list is kept (empty) so a future residual flips the test loudly.
const KNOWN_BT_ONLY_KEYS: string[] = [];

/** Shared tuple comparison: same keys on both sides, identical prices/times. */
function expectTradeParity(backtestTrades: BacktestTrade[], chartTrades: SimulatedTradeSetup[]) {
  expect(backtestTrades.length, 'scenario yields backtest trades').toBeGreaterThan(0);
  expect(chartTrades.length, 'scenario yields chart trades').toBeGreaterThan(0);

  const btByKey = new Map(backtestTrades.map((t) => [tradeKey(t), t]));
  const chByKey = new Map(chartTrades.map((t) => [tradeKey(t), t]));

  const onlyBt = [...btByKey.keys()].filter((k) => !chByKey.has(k));
  const onlyCh = [...chByKey.keys()].filter((k) => !btByKey.has(k));
  expect(onlyCh, `chart-only keys:\n${onlyCh.join(', ')}`).toEqual([]);
  expect(
    [...onlyBt].sort(),
    `backtest-only keys (expected only documented residuals, currently none):\n${onlyBt.join(', ')}`,
  ).toEqual([...KNOWN_BT_ONLY_KEYS].sort());

  const diffs: string[] = [];
  for (const [key, b] of btByKey) {
    const c = chByKey.get(key);
    if (!c) continue; // documented residual key: presence asserted above, no tuple to compare
    const cmp = (label: string, a: number, v: number, digits: number, exact = false) => {
      const ok = exact ? a === v : Math.abs(a - v) < Math.pow(10, -digits);
      if (!ok) diffs.push(`${key} ${label}: backtest ${a} vs chart ${v}`);
    };
    cmp('entryPrice', b.entryPrice, c.entryPrice, 8);
    cmp('slPrice', b.slPrice, c.slPrice, 8);
    for (let i = 1; i <= 6; i++) {
      const bt = b[`tp${i}` as keyof BacktestTrade] as number | undefined;
      const ct = c[`tp${i}` as keyof SimulatedTradeSetup] as number | undefined;
      if (bt !== undefined || ct !== undefined) cmp(`tp${i}`, bt ?? NaN, ct ?? NaN, 8);
    }
    cmp('exitTimeMs', b.exitTimeMs, c.exitTimeMs, 0, true);
    cmp('realizedR', b.realizedR, c.realizedR, 6);
  }
  expect(diffs, `tuple mismatches:\n${diffs.join('\n')}`).toEqual([]);
}

describe('backtest == chart/replay parity (P-01)', () => {
  const s = buildOriginScenario({
    prependWarmupBars: 480,
    pullbackBox1: 'after_reg',
    pullbackBox2: 'after_break',
  });
  // Both paths must see identical history: run the whole series on both sides
  // (backtest walk from candles[0], chart replay cuts over the same range) so node
  // context matches exactly. Backtest forces its per-bar spread override; strip the
  // fixture's candle spread so both paths fall back to estimatedSpreadPips and use
  // identical spread math.
  const candles: Candle[] = s.candles1m.map((c) => {
    const { spread: _spread, ...rest } = c;
    return rest as Candle;
  });
  const spec = makeSpec(candles);

  it.each<StopLossMode>(['atr_buffer', 'fixed_pips'])(
    'produces identical closed trades in %s mode',
    (slMode) => {
      const btSettings: FlagProSettings = { ...structuredClone(spec.settings), slMode };
      const bt = runBacktestSync({ spec: { ...spec, settings: btSettings }, m1: candles });
      // Compare the active window only: both paths walk the whole series (identical
      // node context), but entries in the fixture's opening minutes sit at the data
      // edge where box state is still settling on both engines.
      const inWindow = (t: { entryTimeMs: number }) => t.entryTimeMs >= s.box1.confirm;
      const backtestTrades: BacktestTrade[] = bt.trades.filter(inWindow);
      const chartTrades = chartTradesForMode(candles, spec, slMode).filter(inWindow);
      expectTradeParity(backtestTrades, chartTrades);
    },
    240_000,
  );

  // F-02 item 1: the same parity at 1m replay granularity (cut every candle).
  it.each<StopLossMode>(['atr_buffer', 'fixed_pips'])(
    'produces identical closed trades in %s mode with 1m replay cuts',
    (slMode) => {
      const btSettings: FlagProSettings = { ...structuredClone(spec.settings), slMode };
      const bt = runBacktestSync({ spec: { ...spec, settings: btSettings }, m1: candles });
      const inWindow = (t: { entryTimeMs: number }) => t.entryTimeMs >= s.box1.confirm;
      const chartTrades = chartTradesForMode(candles, spec, slMode, M1_MS).filter(inWindow);
      expectTradeParity(bt.trades.filter(inWindow), chartTrades);
    },
    900_000,
  );
});

describe('backtest == chart/replay parity under TV Standard ZigZag (depth=2, deviation=0, backstep=1)', () => {
  const s = buildOriginScenario({
    prependWarmupBars: 480,
    pullbackBox1: 'after_reg',
    pullbackBox2: 'after_break',
    mouthAtBreak: true,
  });
  const candles: Candle[] = s.candles1m.map((c) => {
    const { spread: _spread, ...rest } = c;
    return rest as Candle;
  });

  const tvBaseSettings: FlagProSettings = {
    ...scenarioSettings(),
    zigzag: {
      ...DEFAULT_FLAGPRO_SETTINGS.zigzag,
      mode: 'tv_standard',
      depth: 2,
      deviationPct: 0,
      deviationPoints: 0,
      backstep: 1,
      includeDevelopingLeg: true,
    },
  };

  const tvSpec: BacktestRunSpec = {
    ...makeSpec(candles),
    settings: buildBacktestSettings(tvBaseSettings),
  };

  it('DEFAULT_FLAGPRO_SETTINGS uses exact TV Standard (depth=2, deviation=0, backstep=1)', () => {
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.mode).toBe('tv_standard');
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.depth).toBe(2);
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.deviationPct).toBe(0);
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.deviationPoints).toBe(0);
    expect(DEFAULT_FLAGPRO_SETTINGS.zigzag.backstep).toBe(1);
    expect(tvSpec.settings.zigzag).toMatchObject({
      mode: 'tv_standard',
      depth: 2,
      deviationPct: 0,
      deviationPoints: 0,
      backstep: 1,
    });
  });

  it('matches 1m candle-by-candle chart/replay tuple-for-tuple under TV Standard (2, 0, 1) including micro M1/M5 nodes', () => {
    const btSettings: FlagProSettings = { ...structuredClone(tvSpec.settings), slMode: 'atr_buffer' };
    const bt = runBacktestSync({ spec: { ...tvSpec, settings: btSettings }, m1: candles });
    const inWindow = (t: { entryTimeMs: number }) => t.entryTimeMs >= s.box1.confirm;
    const chartTrades = chartTradesForMode(candles, tvSpec, 'atr_buffer', M1_MS).filter(inWindow);
    expectTradeParity(bt.trades.filter(inWindow), chartTrades);
  }, 900_000);

  it('produces identical trades under TV Standard (2, 0, 1) regardless of hidden swingBars value (1 vs 3 vs 6)', () => {
    const runWithHiddenSwing = (swingBars: number) => {
      const cfg: FlagProSettings = {
        ...structuredClone(tvSpec.settings),
        slMode: 'atr_buffer',
        zigzag: { ...tvSpec.settings.zigzag, swingBars },
      };
      return runBacktestSync({ spec: { ...tvSpec, settings: cfg }, m1: candles }).trades.map(tradeKey);
    };
    const keys1 = runWithHiddenSwing(1);
    const keys3 = runWithHiddenSwing(3);
    const keys6 = runWithHiddenSwing(6);
    expect(keys3).toEqual(keys1);
    expect(keys6).toEqual(keys1);
  }, 240_000);
});
