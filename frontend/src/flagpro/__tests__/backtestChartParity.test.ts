import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { runBacktestSync } from '../backtest/runner';
import { BacktestRunSpec, buildBacktestSettings } from '../backtest/runSettings';
import { BacktestTrade } from '../backtest/tradePass';
import { runFlagProPipeline } from '../engine/pipeline';
import { applyTradeLedger, createTradeLedger, tradeLedgerScopeKey } from '../engine/tradeLedger';
import { FlagProSettings, SimulatedTradeSetup, StopLossMode } from '../types';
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
    stepSec: 300,
    spreadPips: SPREAD_PIPS,
    htfAlignment: 'epoch',
    warmupMs: 0,
    runoffMs: 0,
    pointSize: 0.01,
    digits: 2,
    settings: buildBacktestSettings(scenarioSettings()),
  };
}

/** Replay/live path: forward 5m cuts through the full pipeline, trades kept in a ledger. */
function chartTradesForMode(
  candles: Candle[],
  spec: BacktestRunSpec,
  slMode: StopLossMode,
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
  for (let T = spec.fromMs; T <= spec.toMs; T += CUT_MS) {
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

// P-05 candidate (known gap, do NOT fix in engine here): the backtest timeline path
// forces `passesRoleFilter: true` (tradePass.ts) and never consults the chart trade
// filters (tradeSimulator.ts gates on `box.passesRoleFilter || hasMouth || ...` and
// `!rejectedByChartFilter`), so the backtest enters a box the chart filter rejects.
// Exact residual tuple on this fixture (both slModes, comparison windowed to
// entryTimeMs >= box1.confirm):
//   M5 ▲ DP(H4)|1700380140000|B                       (backtest only)
//   M15 ▲ Origin(H4)/DP(H4)|1700380140000|B           (backtest only)
// The test asserts this residual EXACTLY, so a future engine fix flips it loudly.
const KNOWN_BT_ONLY_KEYS = [
  'M5 ▲ DP(H4)|1700380140000|B',
  'M15 ▲ Origin(H4)/DP(H4)|1700380140000|B',
];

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

      expect(backtestTrades.length, 'scenario yields backtest trades').toBeGreaterThan(0);
      expect(chartTrades.length, 'scenario yields chart trades').toBeGreaterThan(0);

      const btByKey = new Map(backtestTrades.map((t) => [tradeKey(t), t]));
      const chByKey = new Map(chartTrades.map((t) => [tradeKey(t), t]));

      const onlyBt = [...btByKey.keys()].filter((k) => !chByKey.has(k));
      const onlyCh = [...chByKey.keys()].filter((k) => !btByKey.has(k));
      expect(onlyCh, `chart-only keys:\n${onlyCh.join(', ')}`).toEqual([]);
      expect(
        [...onlyBt].sort(),
        `backtest-only keys (expected only the documented P-05 gap):\n${onlyBt.join(', ')}`,
      ).toEqual([...KNOWN_BT_ONLY_KEYS].sort());

      const diffs: string[] = [];
      for (const [key, b] of btByKey) {
        const c = chByKey.get(key);
        if (!c) continue; // documented P-05 gap key: presence asserted above, no tuple to compare
        const cmp = (
          label: string,
          a: number,
          v: number,
          digits: number,
          exact = false,
        ) => {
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
    },
    240_000,
  );
});
