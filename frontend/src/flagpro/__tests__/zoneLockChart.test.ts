import { describe, expect, it } from 'vitest';
import { runFlagProPipeline } from '../engine/pipeline';
import { LEDGER_LOCK_PART_SEPARATOR, tradeLedgerScopeKey } from '../engine/tradeLedger';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';
import { nodeTypeKeyOf } from '../dashboard/nodeTypeTable';
import { buildBacktestSettings } from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS, FlagProSettings, ZoneLockSettings } from '../types';
import { makeSyntheticTrendWithFlags } from './fixtures/legacyPipelines';

const d = DEFAULT_FLAGPRO_SETTINGS;
const ALL_HOURS = Array.from({ length: 24 }, (_, i) => i);

function makeLock(over: Partial<ZoneLockSettings>): ZoneLockSettings {
  return {
    allowedTfs: ['W1'],
    allowedHours: ALL_HOURS,
    side: 'ALL',
    selectedZoneKeys: [],
    grouping: 'exact',
    exitModel: 'scale_out_be',
    appliedAtMs: 1,
    ...over,
  };
}

// The origin fixture yields no entered trade, so this uses the synthetic gold M15 run that does.
function run(
  zoneLock: ZoneLockSettings | null,
  prepare: (s: FlagProSettings) => FlagProSettings = (s) => s
) {
  const goldM15 = makeSyntheticTrendWithFlags(1_700_000_000_000, 900_000, [
    { target: 1975, bars: 10 },
    { target: 2030, bars: 14 },
    { target: 2016, bars: 10 },
    { target: 2048, bars: 12 },
    { target: 2029, bars: 8 },
    { target: 2095, bars: 18 },
  ]);
  return runFlagProPipeline({
    symbol: 'XAUUSD',
    chartTf: '15m',
    chartCandles: goldM15,
    mtfCandles: { '15m': goldM15 },
    settings: prepare({
      ...d,
      historyDaysBack: 0,
      zoneLock,
      zigzag: { ...d.zigzag, depth: 8, backstep: 2 },
      timeframes: {
        ...d.timeframes,
        '4h': { ...d.timeframes['4h'], useAsIndepPivot: false },
        '15m': { ...d.timeframes['15m'], showBoxes: true },
        '5m': { ...d.timeframes['5m'], showBoxes: false },
      },
    }),
    pointSize: 0.01,
    digits: 2,
  });
}

describe('zone lock on the live chart', () => {
  it('baseline without a lock has active trades', () => {
    expect(run(null).trades.length).toBeGreaterThan(0);
  });

  it('a lock matching nothing empties trades but keeps boxes and evaluated trades', () => {
    const base = run(null);
    const snap = run(makeLock({ allowedTfs: ['W1'] }));
    expect(snap.trades).toEqual([]);
    expect(snap.allEvaluatedTrades.length).toBe(base.allEvaluatedTrades.length);
    expect(snap.boxes.length).toBe(base.boxes.length);
    // hasTradeEntered means "a trade entered on this box, lock ignored", so the lock does not change it
    const entered = (x: typeof snap) => x.boxes.filter((b) => b.hasTradeEntered).map((b) => b.id).sort();
    expect(entered(snap)).toEqual(entered(base));
    expect(entered(base).length).toBeGreaterThan(0);
  });

  it('smart display mode draws the same boxes with and without the lock', () => {
    const smart = (s: FlagProSettings): FlagProSettings => ({ ...s, smartDisplayMode: true });
    const base = run(null, smart);
    const locked = run(makeLock({ allowedTfs: ['W1'] }), smart);
    const ids = (bs: { id: string }[]) => bs.map((b) => b.id).sort();
    expect(ids(locked.visibleBoxes)).toEqual(ids(base.visibleBoxes));
    expect(ids(locked.boxes)).toEqual(ids(base.boxes));
  });

  it('a lock built from one trade keeps only trades of that zone, including that trade', () => {
    const t = run(null).trades[0];
    const lock = makeLock({
      allowedTfs: [t.tfTag],
      allowedHours: [new Date(t.entryTimeMs).getUTCHours()],
      side: t.isBuy ? 'BUY' : 'SELL',
      selectedZoneKeys: [nodeTypeKeyOf(t)],
    });
    const snap = run(lock);
    expect(snap.trades.length).toBeGreaterThan(0);
    expect(snap.trades.every((x) => tradeMatchesZoneFilter(x, lock))).toBe(true);
    expect(snap.trades.map((x) => x.id)).toContain(t.id);
  });

  it('backtest settings ignore the lock: same trades with a block-everything lock', () => {
    const lock = makeLock({ allowedTfs: ['W1'] });
    const free = run(null, buildBacktestSettings);
    const locked = run(lock, buildBacktestSettings);
    expect(free.trades.length).toBeGreaterThan(0);
    expect(locked.trades.length).toBe(free.trades.length);
    expect(locked.allEvaluatedTrades.length).toBe(free.allEvaluatedTrades.length);
  });

  it('ledger scope key changes with the lock', () => {
    const lockA = makeLock({ appliedAtMs: 1 });
    const lockB = makeLock({ appliedAtMs: 2 });
    const keyA = tradeLedgerScopeKey('XAUUSD', '5m', { ...d, zoneLock: lockA }, false);
    const keyNone = tradeLedgerScopeKey('XAUUSD', '5m', { ...d, zoneLock: null }, false);
    const keyB = tradeLedgerScopeKey('XAUUSD', '5m', { ...d, zoneLock: lockB }, false);
    expect(keyA).not.toBe(keyNone);
    expect(keyA).not.toBe(keyB);
  });

  it('keep mode: the lock changes only the lock part of the key, the trade scope stays (M-06)', () => {
    const keep = { ...d, zoneLockApplyMode: 'keep' as const };
    const keyA = tradeLedgerScopeKey('XAUUSD', '5m', { ...keep, zoneLock: makeLock({ appliedAtMs: 1 }) }, false);
    const keyNone = tradeLedgerScopeKey('XAUUSD', '5m', { ...keep, zoneLock: null }, false);
    const scope = (k: string) => k.split(LEDGER_LOCK_PART_SEPARATOR)[0];
    expect(scope(keyA)).toBe(scope(keyNone));
    // Any other trade setting still changes the trade scope
    const keyOther = tradeLedgerScopeKey('XAUUSD', '5m', { ...keep, limitExpirationBars: 30 }, false);
    expect(scope(keyOther)).not.toBe(scope(keyNone));
  });
});
