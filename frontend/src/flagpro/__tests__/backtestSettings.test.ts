import { describe, expect, it } from 'vitest';
import { resampleCandles } from '../engine/mtfDataManager';
import { runFlagProPipeline } from '../engine/pipeline';
import { buildBacktestSettings } from '../backtest/runSettings';
import { DEFAULT_FLAGPRO_SETTINGS, TF_TOP_DOWN_ORDER, ZoneLockSettings } from '../types';
import { buildOriginScenario } from './fixtures/originScenario';

const BLOCK_ALL_LOCK: ZoneLockSettings = {
  allowedTfs: ['W1'],
  allowedHours: [],
  side: 'ALL',
  selectedZoneKeys: [],
  grouping: 'exact',
  exitModel: 'scale_out_be',
  appliedAtMs: 1,
};

function runWith(extra: { mode?: 'full' | 'labels_only' }, zoneLock: ZoneLockSettings | null = null) {
  const s = buildOriginScenario({ mouthAtBreak: true });
  const c1 = s.candles1m.filter((c) => c.timestamp < s.tEnd);
  const m5 = resampleCandles(c1, '5m');
  const d = DEFAULT_FLAGPRO_SETTINGS;
  const base = {
    ...d,
    zoneLock,
    timeframes: {
      ...d.timeframes,
      '4h': { ...d.timeframes['4h'], useAsIndepPivot: true },
      '5m': { ...d.timeframes['5m'], showBoxes: true },
    },
  };
  return runFlagProPipeline({
    symbol: 'XAUUSD',
    chartTf: '5m',
    chartCandles: m5,
    mtfCandles: {
      '4h': resampleCandles(c1, '4h'),
      '1h': resampleCandles(c1, '1h'),
      '15m': resampleCandles(c1, '15m'),
      '5m': m5,
      '1m': c1,
    },
    settings: buildBacktestSettings(base),
    pointSize: 0.01,
    digits: 2,
    ...extra,
  });
}

describe('backtest settings and labels_only mode', () => {
  it('buildBacktestSettings turns every timeframe on and leaves structure alone', () => {
    const base = structuredClone(DEFAULT_FLAGPRO_SETTINGS);
    base.timeframes['1h'].useAsIndepPivot = true;
    base.zigzag.swingBars = 5;
    base.slMode = 'fixed_pips';
    const s = buildBacktestSettings(base);
    for (const tf of TF_TOP_DOWN_ORDER) {
      expect(s.timeframes[tf].showBoxes).toBe(true);
      expect(Object.values(s.timeframes[tf].visibleRoles).every(Boolean)).toBe(true);
    }
    expect(s.historyDaysBack).toBe(0);
    expect(s.smartDisplayMode).toBe(false);
    expect(s.showIndepPivotSourceNodes).toBe(false);
    expect(s.timeframes['1h'].useAsIndepPivot).toBe(true);
    expect(s.zigzag.swingBars).toBe(5);
    expect(s.slMode).toBe('fixed_pips');
    expect(base.timeframes['1m'].showBoxes).toBe(false); // input not mutated
  });

  it('buildBacktestSettings drops the zone lock, so backtest output ignores it', () => {
    const s = buildBacktestSettings({ ...DEFAULT_FLAGPRO_SETTINGS, zoneLock: BLOCK_ALL_LOCK });
    expect(s.zoneLock).toBeNull();
    const free = runWith({});
    const locked = runWith({}, BLOCK_ALL_LOCK);
    expect(locked.allEvaluatedTrades.length).toBe(free.allEvaluatedTrades.length);
    expect(locked.trades.length).toBe(free.trades.length);
  });

  it('labels_only gives the same names as full mode', () => {
    const full = runWith({ mode: 'full' });
    const labels = runWith({ mode: 'labels_only' });
    expect(full.boxes.length).toBeGreaterThan(0);
    const labelById = new Map(labels.boxes.map((b) => [b.id, b]));
    for (const b of full.boxes) {
      const l = labelById.get(b.id);
      expect(l, `box ${b.id} missing in labels_only`).toBeDefined();
      expect(l!.nodeTypeKey).toBe(b.nodeTypeKey);
    }
  });

  it('labels_only returns no trades and no visible selection', () => {
    const labels = runWith({ mode: 'labels_only' });
    expect(labels.trades).toEqual([]);
    expect(labels.allEvaluatedTrades).toEqual([]);
    expect(labels.visibleBoxes).toEqual([]);
    expect(labels.allIndepPivots!.length).toBeGreaterThan(0);
  });

  it('default mode is unchanged', () => {
    const a = runWith({});
    const b = runWith({ mode: 'full' });
    expect({ ...a, computedAtMs: 0 }).toEqual({ ...b, computedAtMs: 0 });
    expect(a.allIndepPivots).toBeUndefined();
  });
});
