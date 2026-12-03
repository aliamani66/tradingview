import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { emptyFlagProSnapshot, runFlagProPipeline } from '../engine/pipeline';
import {
  applyTradeLedger,
  createTradeLedger,
  LEDGER_LOCK_PART_SEPARATOR,
  tradeLedgerScopeKey,
} from '../engine/tradeLedger';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProComputedSnapshot,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  ZoneLockSettings,
} from '../types';
import { makeSyntheticTrendWithFlags } from './fixtures/legacyPipelines';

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
  it('leaves a recorded active trade out of the output when it does not match the zone lock', () => {
    const lock = {
      allowedTfs: ['W1'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'exact' as const,
      exitModel: 'scale_out_be' as const,
      appliedAtMs: 1,
    };
    const snap = snapshot(T + 6 * MIN, [box('a')], [trade('a')]);
    const locked = applyTradeLedger({
      ledger: createTradeLedger(), snapshot: snap, nowMs: snap.maxTimeMs, scopeKey,
      exitCandles: flat(0, 6, 101.5), settings: { ...settings, zoneLock: lock }, pointSize: 0.01, pipSize: 0.1,
    });
    expect(locked.trades).toHaveLength(0);
    expect(locked.stats.totalTrades).toBe(0);
    expect(locked.allEvaluatedTrades).toHaveLength(1);
    const free = run(createTradeLedger(), snap, flat(0, 6, 101.5));
    expect(free.trades).toHaveLength(1);
  });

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

  describe('removed-node label (C-01)', () => {
    it('a broken node that leaves the snapshot is not marked as removed', () => {
      const ledger = createTradeLedger();
      run(ledger, snapshot(T + 6 * MIN, [box('a', { isMitigated: true })], [trade('a')]), flat(0, 6, 101.5));

      const out = run(ledger, snapshot(T + 7 * MIN, [], []), flat(0, 7, 101.5));

      expect(out.boxes.some((b) => b.isFrozenTradeBox)).toBe(false);
      expect(out.visibleBoxes.some((b) => b.isFrozenTradeBox)).toBe(false);
      expect(out.allEvaluatedTrades).toHaveLength(1);
      expect(out.allEvaluatedTrades[0].nodeRemovedAtMs).toBeUndefined();
    });

    it('an unbroken node inside the window that disappears is frozen with its removal time', () => {
      const ledger = createTradeLedger();
      run(ledger, snapshot(T + 6 * MIN, [box('a')], [trade('a')]), flat(0, 6, 101.5));

      const out = run(ledger, snapshot(T + 7 * MIN, [], []), flat(0, 7, 101.5));

      const frozen = out.boxes.find((b) => b.isFrozenTradeBox);
      expect(frozen?.removedAtMs).toBe(T + 7 * MIN);
      expect(out.allEvaluatedTrades[0].nodeRemovedAtMs).toBe(T + 7 * MIN);
    });

    it('a node that fell out of the pipeline window is not marked as removed', () => {
      const ledger = createTradeLedger();
      run(ledger, snapshot(T + 6 * MIN, [box('a')], [trade('a')]), flat(0, 6, 101.5));

      const later = { ...snapshot(T + 7 * MIN, [], []), minTimeMs: T + 3 * MIN };
      const out = run(ledger, later, flat(0, 7, 101.5));

      expect(out.boxes.some((b) => b.isFrozenTradeBox)).toBe(false);
      expect(out.allEvaluatedTrades[0].nodeRemovedAtMs).toBeUndefined();
    });

    it('the frozen node is no longer drawn once its trade has closed, the trade stays in the stats', () => {
      const ledger = createTradeLedger();
      run(ledger, snapshot(T + 6 * MIN, [box('a')], [trade('a')]), flat(0, 6, 101.5));
      const gone = run(ledger, snapshot(T + 7 * MIN, [], []), flat(0, 7, 101.5));
      expect(gone.visibleBoxes.some((b) => b.isFrozenTradeBox)).toBe(true);

      const candles = [...flat(0, 8, 101.5), ...flat(9, 9, 99.5)];
      const out = run(ledger, snapshot(T + 9 * MIN, [], []), candles);

      expect(out.trades[0].isClosed).toBe(true);
      expect(out.boxes.some((b) => b.isFrozenTradeBox)).toBe(false);
      expect(out.visibleBoxes.some((b) => b.isFrozenTradeBox)).toBe(false);
      expect(out.stats.totalTrades).toBe(1);
    });

    it('the same node with rounded pivot times is the same node: no frozen box, no second trade', () => {
      const ledger = createTradeLedger();
      const tf5 = { tf: '5m', tfTag: 'M5' } as Partial<FlagBoxItem>;
      const exact = box('a', { ...tf5, topPivotTimeMs: T + 7 * MIN, bottomPivotTimeMs: T + 2 * MIN });
      run(ledger, snapshot(T + 6 * MIN, [exact], [trade('a', { tf: '5m', tfTag: 'M5' })]), flat(0, 6, 101.5));

      // Pivot times moved to the 5m bar open (T+5, T+0) once the 1m window no longer covers them
      const rounded = box('b', { ...tf5, topPivotTimeMs: T + 5 * MIN, bottomPivotTimeMs: T });
      const out = run(ledger, snapshot(T + 7 * MIN, [rounded], []), flat(0, 7, 101.5));

      expect(out.boxes.some((b) => b.isFrozenTradeBox)).toBe(false);
      expect(out.allEvaluatedTrades).toHaveLength(1);
      expect(out.trades[0].boxId).toBe('b');
    });
  });

  it('wins need a closed trade; an open trade in profit is not a win', () => {
    const ledger = createTradeLedger();
    const profitable = trade('a', { realizedR: 1.5, scaleOutAvgR: 1.2, hitTP: 1, tp1TimeMs: T + 6 * MIN });
    const out = run(ledger, snapshot(T + 6 * MIN, [box('a')], [profitable]), flat(0, 6, 101.5));

    expect(out.stats.wins).toBe(0);
    expect(out.stats.winRate).toBe(0);
    expect(out.stats.openTrades).toBe(1);
  });

  it('M-01/M-02: win, loss, break-even and an open trade in profit; netR is the closed scale-out R', () => {
    const ids = ['w', 'l', 'be', 'op'];
    const closed = (id: string, scaleOutAvgR: number, realizedR: number) =>
      trade(id, { entryTimeMs: T + 5 * MIN + ids.indexOf(id) * 1000, isClosed: true, exitTimeMs: T + 6 * MIN, scaleOutAvgR, realizedR, hitTP: scaleOutAvgR > 0 ? 1 : 0 });
    const trades = [
      closed('w', 2.5, 10),
      closed('l', -1, -1),
      closed('be', 0, 1),
      trade('op', { entryTimeMs: T + 5 * MIN + 3000, scaleOutAvgR: 1.2, realizedR: 1, hitTP: 1, tp1TimeMs: T + 6 * MIN }),
    ];
    const boxes = ['w', 'l', 'be', 'op'].map((id, i) => box(id, { topPivotTimeMs: T + 2 * MIN + i * 1000 }));
    const out = run(createTradeLedger(), snapshot(T + 6 * MIN, boxes, trades), flat(0, 6, 101.5));

    expect(out.stats.wins).toBe(1);
    expect(out.stats.losses).toBe(1);
    expect(out.stats.openTrades).toBe(1);
    expect(out.stats.totalTrades).toBe(4);
    expect(out.stats.winRate).toBe(50);
    expect(out.stats.netR).toBe(1.5);
  });

  describe('zone lock apply mode (M-06)', () => {
    // Only M5 zones are allowed; the M1 trades of these tests lie outside the lock
    const lockM5 = {
      allowedTfs: ['M5'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'exact' as const,
      exitModel: 'scale_out_be' as const,
      appliedAtMs: 1,
    };
    const m5 = { tf: '5m', tfTag: 'M5' } as const;

    const runWith = (
      ledger: ReturnType<typeof createTradeLedger>,
      snap: FlagProComputedSnapshot,
      s: typeof settings,
      exitCandles: Candle[] = flat(0, Math.round((snap.maxTimeMs - T) / MIN), 101.5)
    ) =>
      applyTradeLedger({
        ledger, snapshot: snap, nowMs: snap.maxTimeMs, scopeKey: tradeLedgerScopeKey('XAUUSD', '1m', s, false),
        exitCandles, settings: s, pointSize: 0.01, pipSize: 0.1,
      });

    /** What the pipeline returns while the lock is on: the lock drops outside trades from `trades` only */
    const lockedSnapshot = (nowMs: number, boxes: FlagBoxItem[], evaluated: SimulatedTradeSetup[], lock: ZoneLockSettings | null) => ({
      ...snapshot(nowMs, boxes, evaluated),
      trades: evaluated.filter((t) => !lock || lock.allowedTfs.includes(t.tfTag)),
    });

    // a: entered outside the zone before the lock; b: a new setup outside; c: a new setup inside
    const a = () => trade('a');
    const b = () => trade('b', { entryTimeMs: T + 6 * MIN, id: `tr_b_${T + 6 * MIN}` });
    const c = () => trade('c', { ...m5, entryTimeMs: T + 6 * MIN + 1000, id: `tr_c_${T + 6 * MIN}` });
    const boxes = () => [box('a'), box('b', { topPivotTimeMs: T + 3 * MIN }), box('c', { ...m5, topPivotTimeMs: T + 4 * MIN })];

    it('defaults to reset', () => {
      expect(settings.zoneLockApplyMode).toBe('reset');
    });

    it('keep: a trade entered before the lock stays; a new setup outside is not traded, one inside is', () => {
      const keep = { ...settings, zoneLockApplyMode: 'keep' as const };
      const ledger = createTradeLedger();
      runWith(ledger, snapshot(T + 6 * MIN, [box('a')], [a()]), keep);

      const locked = { ...keep, zoneLock: lockM5 };
      const out = runWith(ledger, lockedSnapshot(T + 7 * MIN, boxes(), [a(), b(), c()], lockM5), locked);
      expect(out.trades.map((t) => t.boxId).sort()).toEqual(['a', 'c']);

      // The node of the kept trade disappears: its frozen box is still drawn beside it
      const gone = runWith(ledger, lockedSnapshot(T + 8 * MIN, boxes().slice(1), [b(), c()], lockM5), locked);
      const frozen = gone.visibleBoxes.find((x) => x.isFrozenTradeBox);
      expect(frozen).toBeDefined();
      expect(gone.trades.find((t) => t.entryTimeMs === T + 5 * MIN)?.boxId).toBe(frozen!.id);
      expect(gone.trades.some((t) => t.boxId === 'b')).toBe(false);
    });

    it('keep: removing the lock keeps earlier trades; a setup the lock blocked stays untraded, new ones trade again', () => {
      const keep = { ...settings, zoneLockApplyMode: 'keep' as const };
      const ledger = createTradeLedger();
      runWith(ledger, snapshot(T + 6 * MIN, [box('a')], [a()]), keep);
      runWith(ledger, lockedSnapshot(T + 7 * MIN, boxes(), [a(), b(), c()], lockM5), { ...keep, zoneLock: lockM5 });

      const d = trade('d', { entryTimeMs: T + 8 * MIN, id: `tr_d_${T + 8 * MIN}` });
      const free = runWith(ledger, lockedSnapshot(T + 9 * MIN, [...boxes(), box('d', { topPivotTimeMs: T + 7 * MIN })], [a(), b(), c(), d], null), keep);
      expect(free.trades.map((t) => t.boxId).sort()).toEqual(['a', 'c', 'd']);
    });

    it('reset: applying the lock clears earlier trades; only trades inside the zones remain (current behaviour)', () => {
      const ledger = createTradeLedger();
      runWith(ledger, snapshot(T + 6 * MIN, [box('a')], [a()]), settings);

      const out = runWith(ledger, lockedSnapshot(T + 7 * MIN, boxes(), [a(), b(), c()], lockM5), { ...settings, zoneLock: lockM5 });
      expect(out.trades.map((t) => t.boxId)).toEqual(['c']);
    });

    it('the mode itself does not change the scope key', () => {
      const keep = { ...settings, zoneLockApplyMode: 'keep' as const };
      expect(tradeLedgerScopeKey('XAUUSD', '1m', keep, false)).toBe(tradeLedgerScopeKey('XAUUSD', '1m', settings, false));
      const lockedReset = { ...settings, zoneLock: lockM5 };
      expect(tradeLedgerScopeKey('XAUUSD', '1m', { ...lockedReset, zoneLockApplyMode: 'keep' }, false)).toBe(
        tradeLedgerScopeKey('XAUUSD', '1m', lockedReset, false)
      );
    });

    it('switching the mode does not clear the ledger', () => {
      const ledger = createTradeLedger();
      runWith(ledger, snapshot(T + 6 * MIN, [box('a')], [a()]), settings);
      // The node is gone; only the ledger still knows the trade
      const out = runWith(ledger, snapshot(T + 7 * MIN, [], []), { ...settings, zoneLockApplyMode: 'keep' });
      expect(out.trades).toHaveLength(1);
    });

    it('keep: the SL mode sent with the lock does not clear earlier trades; they keep the stop they entered with', () => {
      const keep = { ...settings, zoneLockApplyMode: 'keep' as const };
      expect(keep.slMode).toBe('atr_buffer');
      const ledger = createTradeLedger();
      runWith(ledger, snapshot(T + 6 * MIN, [box('a')], [a()]), keep);

      // The dashboard applies the lock together with pure_atr; under pure_atr (SL 100.6) the same setup is already stopped out
      const atrOpen = a().slModes.atr_buffer;
      const pureLoss: SingleSlModeOutcome = {
        ...atrOpen, mode: 'pure_atr', slPrice: 100.6, riskPrice: 0.4, riskPips: 4,
        isClosed: true, exitTimeMs: T + 6 * MIN, exitPrice: 100.6, standardR: -1, scaleOutAvgR: -1, outcomeLabel: 'Loss_SL',
      };
      const freshA = trade('a', {
        slPrice: 100.6, risk: 0.4, riskPips: 4, isClosed: true, exitTimeMs: T + 6 * MIN, realizedR: -1, scaleOutAvgR: -1,
        slModes: { atr_buffer: atrOpen, pure_atr: pureLoss } as SimulatedTradeSetup['slModes'],
      });
      const applied = { ...keep, zoneLock: lockM5, slMode: 'pure_atr' as const };
      expect(tradeLedgerScopeKey('XAUUSD', '1m', applied, false)).not.toBe(tradeLedgerScopeKey('XAUUSD', '1m', keep, false));

      const out = runWith(ledger, lockedSnapshot(T + 7 * MIN, [box('a')], [freshA], lockM5), applied);
      expect(out.trades).toHaveLength(1);
      expect(out.trades[0].slPrice).toBe(100);
      expect(out.trades[0].isClosed).toBe(false);
      expect(out.trades[0].realizedR).toBe(0);
    });

    it('reset: the SL mode sent with the lock starts a new ledger as before', () => {
      const ledger = createTradeLedger();
      runWith(ledger, snapshot(T + 6 * MIN, [box('a')], [a()]), settings);
      const out = runWith(ledger, snapshot(T + 7 * MIN, [], []), { ...settings, slMode: 'pure_atr' });
      expect(out.trades).toHaveLength(0);
    });

    it('keep: recorded trades keep their entered slMode even when a newly applied lock rule specifies rule.slMode', () => {
      const keep = { ...settings, zoneLockApplyMode: 'keep' as const };
      const ledger = createTradeLedger();
      runWith(ledger, snapshot(T + 6 * MIN, [box('a')], [a()]), keep);

      const ruleWithPureAtr: ZoneLockSettings = {
        ...lockM5,
        allowedTfs: ['M5', 'M1'],
        rules: [
          {
            id: 'r-new',
            allowedTfs: ['M5', 'M1'],
            allowedHours: Array.from({ length: 24 }, (_, i) => i),
            side: 'ALL',
            selectedZoneKeys: [],
            grouping: 'exact',
            slMode: 'pure_atr',
            exitModel: 'fixed_2r',
          },
        ],
      };
      const atrOpen = a().slModes.atr_buffer;
      const pureLoss: SingleSlModeOutcome = {
        ...atrOpen, mode: 'pure_atr', slPrice: 100.6, riskPrice: 0.4, riskPips: 4,
        isClosed: true, exitTimeMs: T + 6 * MIN, exitPrice: 100.6, standardR: -1, scaleOutAvgR: -1, outcomeLabel: 'Loss_SL',
      };
      const freshA = trade('a', {
        slPrice: 100.6, risk: 0.4, riskPips: 4, isClosed: true, exitTimeMs: T + 6 * MIN, realizedR: -1, scaleOutAvgR: -1,
        slModes: { atr_buffer: atrOpen, pure_atr: pureLoss } as SimulatedTradeSetup['slModes'],
      });
      const out = runWith(ledger, lockedSnapshot(T + 7 * MIN, [box('a')], [freshA], ruleWithPureAtr), {
        ...keep,
        zoneLock: ruleWithPureAtr,
        slMode: 'pure_atr',
      });
      expect(out.trades[0].slPrice).toBe(100);
      expect(out.trades[0].appliedSlMode).toBe('atr_buffer');
    });
  });

  it('display-only settings exclude enableProximityRadar and include pure chart colors/markers', () => {
    const a = tradeLedgerScopeKey('XAUUSD', '1m', settings, false);
    const b = tradeLedgerScopeKey('XAUUSD', '1m', { ...settings, autoDrawTrades: !settings.autoDrawTrades, boxFillOpacity: 0.5, indepHighColor: '#123456', enableOriginLines: !settings.enableOriginLines }, false);
    const c = tradeLedgerScopeKey('XAUUSD', '1m', { ...settings, slMode: settings.slMode === 'fixed_pips' ? 'pure_atr' : 'fixed_pips' }, false);
    const d = tradeLedgerScopeKey('XAUUSD', '1m', { ...settings, enableProximityRadar: !settings.enableProximityRadar }, false);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
  });

  it('rebuilds per-rule execution fields on runFlagProPipeline snapshots and re-evaluates maintained trades when exitModel changes in keep mode', () => {
    const candles = makeSyntheticTrendWithFlags(T, 900_000, [
      { target: 1975, bars: 10 },
      { target: 2030, bars: 14 },
      { target: 2016, bars: 10 },
      { target: 2048, bars: 12 },
      { target: 2029, bars: 8 },
      { target: 2095, bars: 18 },
    ]);
    const lock = {
      allowedTfs: ['M15'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'exact' as const,
      exitModel: 'fixed_1r' as const,
      appliedAtMs: 1,
      rules: [
        {
          id: 'r-m15',
          label: 'M15 Rule',
          allowedTfs: ['M15'],
          allowedHours: Array.from({ length: 24 }, (_, i) => i),
          side: 'ALL' as const,
          selectedZoneKeys: [],
          grouping: 'exact' as const,
          slMode: 'fixed_pips' as const,
          exitModel: 'fixed_1r' as const,
        },
      ],
    };
    const s1 = {
      ...settings,
      historyDaysBack: 0,
      zoneLockApplyMode: 'keep' as const,
      zoneLock: lock,
      zigzag: { ...settings.zigzag, depth: 8, backstep: 2 },
      timeframes: {
        ...settings.timeframes,
        '4h': { ...settings.timeframes['4h'], useAsIndepPivot: false },
        '15m': { ...settings.timeframes['15m'], showBoxes: true },
      },
    };
    const snap1 = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: candles,
      mtfCandles: { '15m': candles },
      settings: s1,
      pointSize: 0.01,
      digits: 2,
    });
    expect(snap1.trades.length).toBeGreaterThan(0);

    const ledger = createTradeLedger();
    const out1 = applyTradeLedger({
      ledger,
      snapshot: snap1,
      nowMs: snap1.maxTimeMs,
      scopeKey: tradeLedgerScopeKey('XAUUSD', '15m', s1, false),
      exitCandles: candles,
      settings: s1,
      pointSize: 0.01,
      pipSize: 0.1,
    });
    expect(out1.trades[0].matchedRuleLabel).toBe('M15 Rule');
    expect(out1.trades[0].appliedSlMode).toBe('fixed_pips');
    expect(out1.trades[0].appliedExitModel).toBe('fixed_1r');
    expect(out1.trades[0].exitPrice).toBeGreaterThan(0);

    // exitModel sits in the lock-part of the scope key: reset clears ledger on exitModel change, keep preserves & re-evaluates!
    const scope1 = tradeLedgerScopeKey('XAUUSD', '15m', { ...s1, zoneLock: null, exitModel: 'fixed_1r' }, false);
    const scope2 = tradeLedgerScopeKey('XAUUSD', '15m', { ...s1, zoneLock: null, exitModel: 'fixed_2r' }, false);
    expect(scope1.split(LEDGER_LOCK_PART_SEPARATOR)[0]).toBe(scope2.split(LEDGER_LOCK_PART_SEPARATOR)[0]);
    expect(scope1).not.toBe(scope2);

    // Keep mode with unlocked exitModel change from fixed_1r to fixed_2r re-evaluates maintained trades
    const sFree1 = { ...s1, zoneLock: null, exitModel: 'fixed_1r' as const };
    const sFree2 = { ...s1, zoneLock: null, exitModel: 'fixed_2r' as const };
    const snapFree = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: candles,
      mtfCandles: { '15m': candles },
      settings: sFree1,
      pointSize: 0.01,
      digits: 2,
    });
    const keepLedger = createTradeLedger();
    const k1 = applyTradeLedger({
      ledger: keepLedger,
      snapshot: snapFree,
      nowMs: snapFree.maxTimeMs,
      scopeKey: tradeLedgerScopeKey('XAUUSD', '15m', sFree1, false),
      exitCandles: candles,
      settings: sFree1,
      pointSize: 0.01,
      pipSize: 0.1,
    });
    const k2 = applyTradeLedger({
      ledger: keepLedger,
      snapshot: snapFree,
      nowMs: snapFree.maxTimeMs,
      scopeKey: tradeLedgerScopeKey('XAUUSD', '15m', sFree2, false),
      exitCandles: candles,
      settings: sFree2,
      pointSize: 0.01,
      pipSize: 0.1,
    });
    expect(k2.trades).toHaveLength(k1.trades.length);
    expect(k2.trades[0].appliedExitModel).toBe('fixed_2r');
  });
});
