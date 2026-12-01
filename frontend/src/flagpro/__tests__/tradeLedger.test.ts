import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { emptyFlagProSnapshot } from '../engine/pipeline';
import { applyTradeLedger, createTradeLedger, tradeLedgerScopeKey } from '../engine/tradeLedger';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProComputedSnapshot,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
} from '../types';

const T = 1_700_006_400_000;
const MIN = 60_000;
const settings = DEFAULT_FLAGPRO_SETTINGS;
const scopeKey = tradeLedgerScopeKey('XAUUSD', '1m', settings, true);

function box(id: string, extra: Partial<FlagBoxItem> = {}): FlagBoxItem {
  return {
    id,
    tf: '1m',
    tfTag: 'M1',
    t1Ms: T,
    t2Ms: T + 10 * MIN,
    topPivotTimeMs: T + 2 * MIN,
    bottomPivotTimeMs: T + 1 * MIN,
    top: 101,
    bottom: 100,
    isMitigated: false,
    isBullish: true,
    displayLabel: 'M1 Origin(M15) BU',
    rsTags: [],
    ...extra,
  } as FlagBoxItem;
}

/** A BUY entered at 101 with SL 100 (risk 1): TP1 = 102 .. TP4 = 105 */
function trade(boxId: string, extra: Partial<SimulatedTradeSetup> = {}): SimulatedTradeSetup {
  const open: SingleSlModeOutcome = {
    mode: settings.slMode,
    slPrice: 100,
    riskPrice: 1,
    riskPips: 10,
    hitTP: 0,
    isClosed: false,
    exitTimeMs: 0,
    exitPrice: 101,
    standardR: 0,
    scaleOutHitTP: 0,
    scaleOutAvgR: 0,
    outcomeLabel: 'Open_Trade',
  };
  return {
    id: `tr_${boxId}_${T + 5 * MIN}`,
    boxId,
    tf: '1m',
    tfTag: 'M1',
    isBuy: true,
    entryTimeMs: T + 5 * MIN,
    entryPrice: 101,
    slPrice: 100,
    risk: 1,
    riskPips: 10,
    tp1: 102,
    tp2: 103,
    tp3: 104,
    tp4: 105,
    tp1TimeMs: 0,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 0,
    isClosed: false,
    exitTimeMs: 0,
    realizedR: 0,
    scaleOutAvgR: 0,
    passesRoleFilter: true,
    rejectedByChartFilter: null,
    nodeName: 'M1 Origin(M15) BU',
    slModes: { [settings.slMode]: open },
    ...extra,
  } as SimulatedTradeSetup;
}

function snapshot(nowMs: number, boxes: FlagBoxItem[], trades: SimulatedTradeSetup[]): FlagProComputedSnapshot {
  return {
    ...emptyFlagProSnapshot('XAUUSD', '1m', settings),
    maxTimeMs: nowMs,
    boxes,
    visibleBoxes: boxes,
    trades,
    allEvaluatedTrades: trades,
  };
}

function flat(fromMin: number, toMin: number, price: number): Candle[] {
  const out: Candle[] = [];
  for (let m = fromMin; m <= toMin; m++) {
    out.push({ timestamp: T + m * MIN, open: price, high: price + 0.2, low: price - 0.2, close: price, volume: 1, spread: 0 });
  }
  return out;
}

const run = (ledger: ReturnType<typeof createTradeLedger>, snap: FlagProComputedSnapshot, exitCandles: Candle[], key = scopeKey) =>
  applyTradeLedger({ ledger, snapshot: snap, nowMs: snap.maxTimeMs, scopeKey: key, exitCandles, settings, pointSize: 0.01, pipSize: 0.1 });

describe('trade ledger', () => {
  it('a trade that has entered stays on the chart after its node disappears, with the node frozen beside it', () => {
    const ledger = createTradeLedger();
    run(ledger, snapshot(T + 6 * MIN, [box('a')], [trade('a')]), flat(0, 6, 101.5));

    // Next candle: the node was absorbed by another node, so the engine no longer reports the trade
    const out = run(ledger, snapshot(T + 7 * MIN, [box('other', { topPivotTimeMs: T + 6 * MIN })], []), flat(0, 7, 101.5));

    expect(out.trades).toHaveLength(1);
    expect(out.allEvaluatedTrades).toHaveLength(1);
    expect(out.stats.totalTrades).toBe(1);
    const frozen = out.visibleBoxes.find((b) => b.isFrozenTradeBox);
    expect(frozen).toBeDefined();
    expect(out.trades[0].boxId).toBe(frozen!.id);
    expect(frozen!.top).toBe(101);
    // Both the node and its trade say when the node was removed
    expect(frozen!.removedAtMs).toBe(T + 7 * MIN);
    expect(out.trades[0].nodeRemovedAtMs).toBe(T + 7 * MIN);
    // The removal time does not move on later candles
    const later = run(ledger, snapshot(T + 8 * MIN, [], []), flat(0, 8, 101.5));
    expect(later.trades[0].nodeRemovedAtMs).toBe(T + 7 * MIN);
    // The frozen node ends where it was last seen; it does not keep extending to the live candle
    expect(frozen!.isMitigated).toBe(true);
    expect(frozen!.t2Ms).toBe(T + 10 * MIN);
    expect(out.boxes.some((b) => b.id === 'other')).toBe(true);
  });

  it('keeps the name the node had at entry when the node is renamed later', () => {
    const ledger = createTradeLedger();
    run(ledger, snapshot(T + 6 * MIN, [box('a')], [trade('a')]), flat(0, 6, 101.5));

    const renamed = trade('a', { nodeName: 'M1 Origin(M15)+RS BU', hitTP: 1, tp1TimeMs: T + 7 * MIN, realizedR: 1 });
    const out = run(ledger, snapshot(T + 7 * MIN, [box('a')], [renamed]), flat(0, 7, 102.1));

    expect(out.trades[0].nodeName).toBe('M1 Origin(M15) BU');
    // The outcome still follows the market
    expect(out.trades[0].hitTP).toBe(1);
    expect(out.visibleBoxes.some((b) => b.isFrozenTradeBox)).toBe(false);
  });

  it('a trade whose node is gone still runs to its stop loss', () => {
    const ledger = createTradeLedger();
    run(ledger, snapshot(T + 6 * MIN, [box('a')], [trade('a')]), flat(0, 6, 101.5));

    const candles = [...flat(0, 8, 101.5), ...flat(9, 9, 99.5)];
    const out = run(ledger, snapshot(T + 9 * MIN, [], []), candles);

    expect(out.trades[0].isClosed).toBe(true);
    expect(out.trades[0].hitTP).toBe(0);
    expect(out.trades[0].exitTimeMs).toBe(T + 9 * MIN);
    expect(out.stats.losses).toBe(1);
  });

  it('starts over when replay time moves backward or the scope changes', () => {
    const ledger = createTradeLedger();
    run(ledger, snapshot(T + 6 * MIN, [box('a')], [trade('a')]), flat(0, 6, 101.5));

    expect(run(ledger, snapshot(T + 3 * MIN, [], []), flat(0, 3, 101.5)).trades).toHaveLength(0);

    run(ledger, snapshot(T + 6 * MIN, [box('a')], [trade('a')]), flat(0, 6, 101.5));
    const otherScope = tradeLedgerScopeKey('XAUUSD', '5m', settings, true);
    expect(run(ledger, snapshot(T + 7 * MIN, [], []), flat(0, 7, 101.5), otherScope).trades).toHaveLength(0);
  });

  it('display-only settings do not change the scope', () => {
    const a = tradeLedgerScopeKey('XAUUSD', '1m', settings, false);
    const b = tradeLedgerScopeKey('XAUUSD', '1m', { ...settings, autoDrawTrades: !settings.autoDrawTrades, boxFillOpacity: 0.5 }, false);
    const c = tradeLedgerScopeKey('XAUUSD', '1m', { ...settings, slMode: settings.slMode === 'fixed_pips' ? 'pure_atr' : 'fixed_pips' }, false);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
