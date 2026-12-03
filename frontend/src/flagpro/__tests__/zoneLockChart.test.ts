import { describe, expect, it } from 'vitest';
import { evaluateTradeWithExitModel } from '../engine/exitModelEvaluator';
import { selectSmartVisibleBoxes } from '../engine/smartProximityEngine';
import { getRequiredTimeframes } from '../engine/mtfDataManager';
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

  it('a lock matching nothing empties trades AND hides non-matching visibleBoxes while keeping allEvaluatedTrades', () => {
    const base = run(null);
    const snap = run(makeLock({ allowedTfs: ['W1'] }));
    expect(snap.trades).toEqual([]);
    expect(snap.visibleBoxes).toEqual([]);
    expect(snap.allEvaluatedTrades.length).toBe(base.allEvaluatedTrades.length);
    expect(snap.boxes.length).toBe(base.boxes.length);
  });

  it('smart display mode hides boxes outside the zone lock and restores them when unlocked', () => {
    const smart = (s: FlagProSettings): FlagProSettings => ({ ...s, smartDisplayMode: true });
    const base = run(null, smart);
    expect(base.visibleBoxes.length).toBeGreaterThan(0);

    // Non-matching lock clears all visibleBoxes
    const emptyLocked = run(makeLock({ allowedTfs: ['W1'] }), smart);
    expect(emptyLocked.visibleBoxes).toEqual([]);

    // Lock matching one specific box keeps only boxes matching that TF/side/zone
    const targetBox = base.visibleBoxes[0];
    const targetIsBull = targetBox.identity?.isBullish ?? targetBox.isBullish;
    const targetKey = targetBox.nodeTypeKey || `${targetBox.tfTag} | ${targetBox.conciseRoleTag}`;
    const locked = run(
      makeLock({
        allowedTfs: [targetBox.tfTag],
        side: targetIsBull ? 'BUY' : 'SELL',
        selectedZoneKeys: [targetKey],
        grouping: 'exact',
      }),
      smart
    );
    expect(locked.visibleBoxes.length).toBeGreaterThan(0);
    expect(locked.visibleBoxes.length).toBeLessThanOrEqual(base.visibleBoxes.length);
    for (const b of locked.visibleBoxes) {
      expect(b.tfTag).toBe(targetBox.tfTag);
      expect(b.identity?.isBullish ?? b.isBullish).toBe(targetIsBull);
      expect(b.nodeTypeKey || `${b.tfTag} | ${b.conciseRoleTag}`).toBe(targetKey);
    }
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

  it('unlocks showBoxes:false TFs (1m), bypasses tradeMacroTFs/role/night filters, and annotates cloned trades without mutating allEvaluatedTrades', () => {
    // Build a 1m trend series and a 15m chart series spanning the same time
    const tBase = Date.UTC(2026, 5, 1, 22, 0, 0); // 22:00 UTC -> night hours!
    const m1Candles = makeSyntheticTrendWithFlags(tBase, 60_000, [
      { target: 1975, bars: 10 },
      { target: 2030, bars: 14 },
      { target: 2016, bars: 10 },
      { target: 2048, bars: 12 },
      { target: 2029, bars: 8 },
      { target: 2095, bars: 18 },
    ]);
    const h1Candles = makeSyntheticTrendWithFlags(tBase - 120 * 3_600_000, 3_600_000, [
      { target: 1975, bars: 10 },
      { target: 2030, bars: 14 },
      { target: 2016, bars: 10 },
      { target: 2048, bars: 12 },
      { target: 2029, bars: 8 },
      { target: 2095, bars: 18 },
    ]);

    const lock: ZoneLockSettings = makeLock({
      allowedTfs: ['M1', 'H1'],
      allowedHours: ALL_HOURS,
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
      exitModel: 'fixed_2r',
      rules: [
        {
          id: 'rule-m1',
          label: 'M1 PerRule',
          allowedTfs: ['M1'],
          allowedHours: ALL_HOURS,
          side: 'ALL',
          selectedZoneKeys: [],
          grouping: 'exact',
          slMode: 'fixed_pips',
          exitModel: 'fixed_2r',
        },
        {
          id: 'rule-h1',
          label: 'H1 PerRule',
          allowedTfs: ['H1'],
          allowedHours: ALL_HOURS,
          side: 'ALL',
          selectedZoneKeys: [],
          grouping: 'exact',
          slMode: 'atr_buffer',
          exitModel: 'fixed_1r',
        },
      ],
    });

    const lockedSettings: FlagProSettings = {
      ...d,
      historyDaysBack: 0,
      tradeMacroTFs: false,
      filterNightHours: true,
      smartDisplayMode: true,
      zigzag: { ...d.zigzag, depth: 8, backstep: 2 },
      zoneLock: lock,
      timeframes: {
        ...d.timeframes,
        '4h': { ...d.timeframes['4h'], useAsIndepPivot: false },
        '1h': {
          ...d.timeframes['1h'],
          showBoxes: false,
          visibleRoles: { origin: false, ls: false, rs: false, dp: false, swap: false, flag: false },
        },
        '15m': { ...d.timeframes['15m'], showBoxes: false },
        '5m': { ...d.timeframes['5m'], showBoxes: false },
        '1m': {
          ...d.timeframes['1m'],
          showBoxes: false,
          visibleRoles: { origin: false, ls: false, rs: false, dp: false, swap: false, flag: false },
        },
      },
    };

    // mtfDataManager must require both 1m and 1h even when showBoxes is false
    const reqTfs = getRequiredTimeframes(lockedSettings, '15m');
    expect(reqTfs).toContain('1m');
    expect(reqTfs).toContain('1h');

    const snap = runFlagProPipeline({
      symbol: 'XAUUSD',
      chartTf: '15m',
      chartCandles: h1Candles,
      mtfCandles: { '1m': m1Candles, '1h': h1Candles },
      settings: lockedSettings,
      pointSize: 0.01,
      digits: 2,
    });

    // 1m and 1h boxes must appear in boxes, visibleBoxes, and trades despite showBoxes:false, tradeMacroTFs:false, passesRoleFilter:false, and filterNightHours:true!
    expect(snap.boxes.some((b) => b.tf === '1m')).toBe(true);
    expect(snap.visibleBoxes.some((b) => b.tf === '1m')).toBe(true);
    expect(snap.trades.some((t) => t.tf === '1m')).toBe(true);

    for (const tr of snap.trades) {
      const raw = snap.allEvaluatedTrades.find((r) => r.id === tr.id)!;
      expect(raw).toBeDefined();
      // Raw allEvaluatedTrades remains unmutated
      expect(raw.appliedSlMode).toBeUndefined();
      expect(raw.appliedExitModel).toBeUndefined();
      expect(raw.matchedRuleId).toBeUndefined();

      if (tr.tfTag === 'M1') {
        const expected = evaluateTradeWithExitModel(raw, 'fixed_pips', 'fixed_2r', lock.rules![0]);
        expect(tr.matchedRuleId).toBe('rule-m1');
        expect(tr.appliedSlMode).toBe('fixed_pips');
        expect(tr.appliedExitModel).toBe('fixed_2r');
        expect(tr.rResult).toBe(expected.rResult);
        expect(tr.outcome).toBe(expected.outcome);
        expect(tr.exitPrice).toBe(expected.exitPrice);
        expect(tr.exitReason).toBe(expected.exitReason);
      } else if (tr.tfTag === 'H1') {
        const expected = evaluateTradeWithExitModel(raw, 'atr_buffer', 'fixed_1r', lock.rules![1]);
        expect(tr.matchedRuleId).toBe('rule-h1');
        expect(tr.appliedSlMode).toBe('atr_buffer');
        expect(tr.appliedExitModel).toBe('fixed_1r');
        expect(tr.rResult).toBe(expected.rResult);
      }
    }
  });

  it('selectSmartVisibleBoxes preserves entered locked boxes even when they exceed recentBoxesPerTf', () => {
    const T0 = Date.UTC(2026, 5, 1, 8, 0, 0);
    const candles = makeSyntheticTrendWithFlags(T0, 300_000, [
      { target: 1990, bars: 5 },
      { target: 2020, bars: 10 },
    ]);
    const mk = (idx: number, entered: boolean) => ({
      id: `bx_${idx}`,
      boxName: `M5_${idx}`,
      tf: '5m' as const,
      tfTag: 'M5',
      swingIdx: idx,
      t1Ms: T0 + idx * 60_000,
      t2Ms: T0 + 10 * 60_000,
      formationTimeMs: T0 + idx * 60_000,
      confirmationTimeMs: T0 + idx * 60_000,
      topPivotTimeMs: T0 + idx * 60_000,
      bottomPivotTimeMs: T0 + idx * 60_000,
      top: 2010,
      bottom: 2005,
      isMitigated: false,
      baseColor: '#00e676',
      baseWidth: 1,
      baseStyle: 'solid' as const,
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
      displayLabel: 'M5 ▲ Flag',
      drawColor: '#00e676',
      drawWidth: 1,
      drawStyle: 'solid' as const,
      isMacro: false,
      hasTradeEntered: entered,
      passesRoleFilter: true,
    });
    const oldEntered = mk(0, true);
    const newer1 = mk(1, false);
    const newer2 = mk(2, false);
    const lock = {
      allowedTfs: ['M5'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'exact' as const,
      exitModel: 'scale_out_be' as const,
      appliedAtMs: 1,
    };
    const res = selectSmartVisibleBoxes({
      activeBoxes: [oldEntered, newer1, newer2],
      chartCandles: candles,
      chartTf: '5',
      settings: {
        ...DEFAULT_FLAGPRO_SETTINGS,
        smartDisplayMode: true,
        recentBoxesPerTf: 1,
        enableProximityRadar: false,
        enableReactionRadar: false,
        zoneLock: lock,
      },
      pointSize: 0.01,
      pipSize: 0.1,
      limitStartTimeMs: 0,
    });
    expect(res.visibleBoxes.some((b) => b.id === 'bx_0')).toBe(true);
  });
});
