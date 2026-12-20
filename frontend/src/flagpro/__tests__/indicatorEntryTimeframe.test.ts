import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildHtfFromM1 } from '../backtest/htfBuilder';
import { runBacktestSync } from '../backtest/runner';
import { BacktestRunSpec, buildBacktestSettings } from '../backtest/runSettings';
import { BacktestPanel } from '../dashboard/BacktestPanel';
import { getMouthCandidateTimeframes } from '../engine/mouthEngine';
import { getRequiredTimeframes } from '../engine/mtfDataManager';
import { runFlagProPipeline } from '../engine/pipeline';
import { applyTradeLedger, createTradeLedger, tradeLedgerScopeKey } from '../engine/tradeLedger';
import { mergeLoadedSettings, useFlagProStore } from '../store/useFlagProStore';
import { DEFAULT_FLAGPRO_SETTINGS, FlagProSettings, SimulatedTradeSetup } from '../types';
import { FlagProSidebarPanel } from '../ui/FlagProSidebarPanel';
import { buildOriginScenario, scenarioSettings } from './fixtures/originScenario';

const M1_MS = 60_000;
const M5_MS = 5 * M1_MS;
const SPREAD_PIPS = 0.8;

const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;

afterEach(() => {
  if (origLocalStorage === undefined) {
    delete (globalThis as Record<string, unknown>).localStorage;
  } else {
    (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  }
  useFlagProStore.getState().resetToDefaults();
});

const tradeKey = (t: { nodeTypeKey?: string; entryTimeMs: number; isBuy: boolean }) =>
  `${t.nodeTypeKey ?? '∅'}|${t.entryTimeMs}|${t.isBuy ? 'B' : 'S'}`;

describe('unified entryTimeframe (1m vs 5m) across indicator and deep backtest', () => {
  it('defaults to 1m, persists 5m cleanly, and disables 1m toggles when switched to 5m in store', () => {
    expect((DEFAULT_FLAGPRO_SETTINGS as FlagProSettings & { entryTimeframe?: string }).entryTimeframe).toBe('1m');
    expect((mergeLoadedSettings({ entryTimeframe: '5m' }) as FlagProSettings & { entryTimeframe?: string }).entryTimeframe).toBe('5m');
    expect((mergeLoadedSettings({ entryTimeframe: 'bogus' }) as FlagProSettings & { entryTimeframe?: string }).entryTimeframe).toBe('1m');

    const store = useFlagProStore.getState();
    store.updateTimeframe('1m', { showBoxes: true, useAsIndepPivot: true, showMouth: true });
    store.updateTimeframe('5m', { originIpSource: '1m' });
    (store.updateSettings as (p: Record<string, unknown>) => void)({ entryTimeframe: '5m' });

    const s = useFlagProStore.getState().settings as FlagProSettings & { entryTimeframe?: string };
    expect(s.entryTimeframe).toBe('5m');
    expect(s.timeframes['1m'].showBoxes).toBe(false);
    expect(s.timeframes['1m'].useAsIndepPivot).toBe(false);
    expect(s.timeframes['1m'].showMouth).toBe(false);
    expect(s.timeframes['5m'].originIpSource).toBe('auto_htf');
  });

  it('excludes 1m and keeps 5m in getRequiredTimeframes and getMouthCandidateTimeframes when entryTimeframe is 5m', () => {
    const s = {
      ...structuredClone(DEFAULT_FLAGPRO_SETTINGS),
      entryTimeframe: '5m',
      enableTradeSimulation: true,
      enableReactionRadar: true,
      autoRevealM1Reactions: true,
      showIndepPivotSourceNodes: true,
    } as FlagProSettings;

    const req15 = getRequiredTimeframes(s, '15m');
    expect(req15).not.toContain('1m');
    expect(req15).toContain('5m');

    const req1h = getRequiredTimeframes(s, '1h');
    expect(req1h).not.toContain('1m');
    expect(req1h).toContain('5m');

    const mouthCands = getMouthCandidateTimeframes(s);
    expect(mouthCands).not.toContain('1m');
    expect(mouthCands).toContain('5m');
  });

  it('indicator with entryTimeframe = 5m ignores passed 1m candles, executes on 5m, and matches 5m backtest parity', () => {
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

    const base = {
      ...scenarioSettings(),
      entryTimeframe: '5m',
    } as FlagProSettings;
    base.timeframes['1m'].showBoxes = true;
    base.timeframes['1m'].useAsIndepPivot = true;
    base.timeframes['1m'].showMouth = true;

    const settings5m = buildBacktestSettings(base, {
      stepSec: 300,
      respectTimeframeToggles: true,
    });
    expect((settings5m as FlagProSettings & { entryTimeframe?: string }).entryTimeframe).toBe('5m');

    const spec: BacktestRunSpec = {
      id: 'parity_5m_ind',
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

    // Run Indicator pipeline WITH 1m still present in `mtfCandles` (simulating stale cache or 1m switch):
    // `entryTimeframe: '5m'` must completely ignore 1m for structure, entry, and exit!
    const ledger = createTradeLedger();
    const scopeKey = tradeLedgerScopeKey(spec.symbol, '5m', settings5m, true);
    const slicer = new AsOfMtfSlicer(candles, 'epoch');
    let lastSnap = applyTradeLedger({
      ledger,
      snapshot: runFlagProPipeline({
        symbol: spec.symbol,
        chartTf: '5m',
        chartCandles: [],
        mtfCandles: {},
        settings: settings5m,
        pointSize: spec.pointSize,
        digits: spec.digits,
      }),
      nowMs: 0,
      scopeKey,
      exitCandles: [],
      settings: settings5m,
      pointSize: spec.pointSize,
      pipSize: 0.1,
    });

    for (let T = spec.fromMs; T <= spec.toMs; T += M5_MS) {
      const view = slicer.advanceTo(T);
      const closedM5 = (view.mtfCandles['5m'] ?? []).filter((c) => c.timestamp + M5_MS <= T);
      const snap = runFlagProPipeline({
        symbol: spec.symbol,
        chartTf: '5m',
        chartCandles: closedM5,
        mtfCandles: view.mtfCandles, // includes '1m' intentionally!
        settings: settings5m,
        pointSize: spec.pointSize,
        digits: spec.digits,
        replayTimeMs: T,
      });
      expect(snap.boxes.every((b) => b.tf !== '1m')).toBe(true);
      lastSnap = applyTradeLedger({
        ledger,
        snapshot: snap,
        nowMs: T,
        scopeKey,
        exitCandles: closedM5,
        settings: settings5m,
        pointSize: spec.pointSize,
        pipSize: 0.1,
      });
    }

    const inWindow = (t: { entryTimeMs: number }) => t.entryTimeMs >= s.box1.confirm;
    const btTrades = bt.trades.filter(inWindow);
    const chTrades: SimulatedTradeSetup[] = lastSnap.allEvaluatedTrades.filter(inWindow);
    expect(chTrades.every((t) => t.tf !== '1m')).toBe(true);
    for (const c of chTrades) {
      expect(m5Timestamps.has(c.entryTimeMs)).toBe(true);
      if (c.isClosed && c.exitTimeMs > 0) expect(m5Timestamps.has(c.exitTimeMs)).toBe(true);
    }
    expect(btTrades.map(tradeKey).sort()).toEqual(chTrades.map(tradeKey).sort());

    // 15m chart with entryTimeframe = 5m still resolves entries on 5m candles (not 1m or 15m).
    const fullMtf = slicer.advanceTo(spec.toMs).mtfCandles;
    const snap15 = runFlagProPipeline({
      symbol: spec.symbol,
      chartTf: '15m',
      chartCandles: fullMtf['15m'] ?? [],
      mtfCandles: fullMtf,
      settings: settings5m,
      pointSize: spec.pointSize,
      digits: spec.digits,
    });
    expect(snap15.trades.length).toBeGreaterThan(0);
    for (const t of snap15.trades) {
      expect(t.tf).not.toBe('1m');
      expect(m5Timestamps.has(t.entryTimeMs)).toBe(true);
    }
  }, 180_000);

  it('renders entry timeframe control in both FlagProSidebarPanel and BacktestPanel', () => {
    const sidebarHtml = renderToStaticMarkup(React.createElement(FlagProSidebarPanel));
    expect(sidebarHtml).toContain('تایم ورود و اجرا');
    expect(sidebarHtml).toContain('۱ دقیقه (1m+)');
    expect(sidebarHtml).toContain('۵ دقیقه (5m+ بدون 1m)');

    const backtestHtml = renderToStaticMarkup(
      React.createElement(BacktestPanel, {
        defaultSymbol: 'EURUSD',
        storedRuns: [],
        activeRunId: null,
        onSelectRun: () => {},
        onRunsChanged: async () => {},
        onNotify: () => {},
      }),
    );
    expect(backtestHtml).not.toContain('تایم ورود و شبیه‌سازی');
    expect(backtestHtml).toContain('تایم ورود: ۱ دقیقه (1m+ کامل)');
  });
});
