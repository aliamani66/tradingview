import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildHtfFromM1 } from '../backtest/htfBuilder';
import { runBacktestSync } from '../backtest/runner';
import { BacktestRunSpec, buildBacktestSettings } from '../backtest/runSettings';
import { runFlagProPipeline } from '../engine/pipeline';
import { applyTradeLedger, createTradeLedger, tradeLedgerScopeKey } from '../engine/tradeLedger';
import { DEFAULT_FLAGPRO_SETTINGS, FlagProSettings, SimulatedTradeSetup, StopLossMode } from '../types';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;
const M5_MS = 5 * M1_MS;
const SPREAD_PIPS = 0.8;

const tradeKey = (t: { nodeTypeKey?: string; entryTimeMs: number; isBuy: boolean }) =>
  `${t.nodeTypeKey ?? '∅'}|${t.entryTimeMs}|${t.isBuy ? 'B' : 'S'}`;

function chartTradesForMode5m(
  candles1m: Candle[],
  spec: BacktestRunSpec,
  slMode: StopLossMode
): SimulatedTradeSetup[] {
  const settings: FlagProSettings = { ...structuredClone(spec.settings), slMode };
  const scopeKey = tradeLedgerScopeKey(spec.symbol, '5m', settings, true);
  const ledger = createTradeLedger();
  const slicer = new AsOfMtfSlicer(candles1m, spec.htfAlignment);

  const withoutM1 = (mtf: Record<string, Candle[]>) => {
    const out: Record<string, Candle[]> = {};
    for (const [k, v] of Object.entries(mtf)) {
      if (k !== '1m') out[k] = v;
    }
    return out;
  };

  let last = applyTradeLedger({
    ledger,
    snapshot: runFlagProPipeline({
      symbol: spec.symbol,
      chartTf: '5m',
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

  // Walk on 5m close boundaries (matches stepSec: 300 backtest walk).
  const start5m = Math.ceil(spec.fromMs / M5_MS) * M5_MS;
  for (let T = start5m; T <= spec.toMs; T += M5_MS) {
    const view = slicer.advanceTo(T);
    const m5 = view.mtfCandles['5m'] ?? [];
    const closedM5 = m5.filter((c) => c.timestamp + M5_MS <= T);
    const snap = runFlagProPipeline({
      symbol: spec.symbol,
      chartTf: '5m',
      chartCandles: closedM5,
      mtfCandles: withoutM1(view.mtfCandles),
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
      exitCandles: closedM5,
      settings,
      pointSize: spec.pointSize,
      pipSize: 0.1,
    });
  }
  return last.allEvaluatedTrades;
}

describe('5m+ pure backtest mode (stepSec = 300, zero 1m)', () => {
  it('buildBacktestSettings forces 1m OFF and sanitizes 1m originIpSource when stepSec is 300', () => {
    const base = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    base.timeframes['1m'].showBoxes = true;
    base.timeframes['1m'].useAsIndepPivot = true;
    base.timeframes['1m'].showMouth = true;
    base.timeframes['5m'].originIpSource = '1m';
    base.timeframes['4h'].showBoxes = false;

    const s5m = (buildBacktestSettings as (b: FlagProSettings, o?: unknown) => FlagProSettings)(
      base,
      { stepSec: 300, respectTimeframeToggles: true }
    );
    expect(s5m.timeframes['1m'].showBoxes).toBe(false);
    expect(s5m.timeframes['1m'].useAsIndepPivot).toBe(false);
    expect(s5m.timeframes['1m'].showMouth).toBe(false);
    expect(s5m.timeframes['5m'].originIpSource).toBe('auto_htf');
    expect(s5m.timeframes['4h'].showBoxes).toBe(false); // respectTimeframeToggles preserved 4h
  });

  it('stepSec = 300 excludes 1m structure, walks 5m bars with 0m delay, executes/exits strictly on 5m bars, and matches 5m chart parity', () => {
    const s = buildOriginScenario({
      prependWarmupBars: 480,
      pullbackBox1: 'before_reg',
      pullbackBox2: 'before_break',
    });
    const candles: Candle[] = s.candles1m.map((c) => {
      const { spread: _spread, ...rest } = c;
      return rest as Candle;
    });
    const m5Timestamps = new Set(buildHtfFromM1(candles, '5m', 'epoch').map((c) => c.timestamp));
    const base = scenarioSettings();
    base.timeframes['1m'].showBoxes = true;
    base.timeframes['1m'].useAsIndepPivot = true;
    base.timeframes['1m'].showMouth = true;

    const settings5m = (buildBacktestSettings as (b: FlagProSettings, o?: unknown) => FlagProSettings)(
      base,
      { stepSec: 300, respectTimeframeToggles: true }
    );
    const spec: BacktestRunSpec = {
      id: 'pure_5m_test',
      symbol: 'XAUUSD',
      fromMs: Math.ceil(candles[0].timestamp / M5_MS) * M5_MS,
      toMs: candles[candles.length - 1].timestamp,
      stepSec: 300,
      spreadPips: SPREAD_PIPS,
      htfAlignment: 'epoch',
      warmupMs: 0,
      runoffMs: 0,
      pointSize: 0.01,
      digits: 2,
      settings: settings5m,
    };

    const bt = runBacktestSync({ spec, m1: candles });
    expect(bt.trades.length).toBeGreaterThan(0);

    // Zero 1m nodes or 1m trades anywhere in timelines or trades.
    expect(bt.timelines?.every((tl) => tl.tf !== '1m')).toBe(true);
    expect(bt.trades.every((t) => t.tf !== '1m')).toBe(true);

    // Every entry and closed exit timestamp sits strictly on a 5m bar boundary (never intra-5m 1m timestamps).
    for (const t of bt.trades) {
      expect(m5Timestamps.has(t.entryTimeMs)).toBe(true);
      if (t.isClosed && t.exitTimeMs > 0) {
        expect(m5Timestamps.has(t.exitTimeMs)).toBe(true);
      }
      // Entry context still populates causal 5m/15m/1h context cleanly without 1m candles.
      expect(t.entryContext).toBeDefined();
      expect(t.entryContext?.approachSpeed).toBeDefined();
    }

    // Exact parity against a 5m live/replay chart with 1m off.
    const inWindow = (t: { entryTimeMs: number }) => t.entryTimeMs >= s.box1.confirm;
    const btTrades = bt.trades.filter(inWindow);
    const chTrades = chartTradesForMode5m(candles, spec, spec.settings.slMode).filter(inWindow);
    expect(btTrades.length).toBeGreaterThan(0);
    expect(btTrades.map(tradeKey).sort()).toEqual(chTrades.map(tradeKey).sort());
    for (const b of btTrades) {
      const c = chTrades.find((x) => tradeKey(x) === tradeKey(b))!;
      expect(b.entryTimeMs).toBe(c.entryTimeMs);
      expect(b.entryPrice).toBeCloseTo(c.entryPrice, 8);
      expect(b.slPrice).toBeCloseTo(c.slPrice, 8);
      expect(b.exitTimeMs).toBe(c.exitTimeMs);
      expect(b.realizedR).toBeCloseTo(c.realizedR, 6);
    }
  }, 180_000);
});
