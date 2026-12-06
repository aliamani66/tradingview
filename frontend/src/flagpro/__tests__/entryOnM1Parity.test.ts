import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { resampleCandles } from '../engine/mtfDataManager';
import { simulateFlagProTrades } from '../engine/tradeSimulator';
import { simulateSingleNodeTrade } from '../engine/singleNodeSim';
import { FlagBoxItem } from '../types';
import { scenarioSettings } from './fixtures/originScenario';

// P-03: a 15m node on a 15m chart where ONE 15m candle both departs by 15% and returns to the
// edge. Backtest sees the entry on 1m (entrySeries: m1); the chart must too when 1m is loaded.
const M1_MS = 60_000;
const T0 = 1_700_006_400_000; // 15m-aligned
const TOP = 2000;
const BOTTOM = 1990;

function flat(ts: number, price = 1995): Candle {
  return { timestamp: ts, open: price, high: price + 0.3, low: price - 0.3, close: price, volume: 100 };
}

function bar(ts: number, o: number, h: number, l: number, c: number): Candle {
  return { timestamp: ts, open: o, high: h, low: l, close: c, volume: 100 };
}

function buildM1(): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < 31; i++) out.push(flat(T0 + i * M1_MS)); // bars 0..30 inside the box
  // bar 31: departs above TOP + 15% of height (2001.5)
  out.push(bar(T0 + 31 * M1_MS, 1995, 2003.2, 1994.7, 2002));
  // bar 32: returns to the edge -> limit fills
  out.push(bar(T0 + 32 * M1_MS, 2001, 2001.2, 1998, 1999.5));
  // then price runs away and never comes back within the limit window
  let cur = 1999.5;
  for (let i = 33; i < 100; i++) {
    const c = Math.min(2012, cur + 0.25);
    out.push(bar(T0 + i * M1_MS, cur, c + 0.3, cur - 0.2, c));
    cur = c;
  }
  return out;
}

function makeBox(t2Ms: number): FlagBoxItem {
  return {
    id: 'test-m15-box',
    boxName: 'Flag',
    tf: '15m',
    tfTag: 'M15',
    swingIdx: 0,
    t1Ms: T0,
    t2Ms,
    formationTimeMs: t2Ms,
    confirmationTimeMs: t2Ms,
    topPivotTimeMs: T0,
    bottomPivotTimeMs: T0 + 10 * M1_MS,
    top: TOP,
    bottom: BOTTOM,
    isMitigated: false,
    baseColor: '#000',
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
    isOInner: false,
    isOInnerBull: false,
    originSourceTfTag: '',
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    rsTags: [],
    conciseRoleTag: 'Flag',
    fullChainRoleTag: 'Flag',
    displayLabel: 'M15 ▲ Flag',
    nodeTypeKey: 'M15 ▲ Flag',
    drawColor: '#000',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
  };
}

describe('P-03 chart entry detection on loaded 1m candles', () => {
  const m1 = buildM1();
  const c15 = resampleCandles(m1, '15m');
  const t2Ms = T0 + 31 * M1_MS; // box completes just before the departure bar
  const box = makeBox(t2Ms);
  const settings = scenarioSettings();
  const pointSize = 0.01;
  const pipSize = 0.1;

  it('chart path finds the same entry as the backtest-style m1 simulation', () => {
    const reference = simulateSingleNodeTrade({
      box,
      isBuy: true,
      originAnchorPrice: 0,
      entrySeries: m1,
      exitSeries: m1,
      atrSeries: c15,
      settings,
      pointSize,
      pipSize,
      digits: 2,
    });
    expect(reference, 'm1 series must produce a trade (backtest reference)').not.toBeNull();

    const { allEvaluatedTrades } = simulateFlagProTrades({
      boxes: [box],
      indepPivots: [],
      chartCandles: c15, // 15m chart TF
      mtfCandles: { '15m': c15, '1m': m1 }, // 1m loaded (mouth setting path)
      settings,
      pointSize,
      pipSize,
      digits: 2,
    });

    expect(allEvaluatedTrades.length, 'chart must trade the node now that entry runs on 1m').toBeGreaterThan(0);
    const chart = allEvaluatedTrades[0];
    expect(chart.nodeTypeKey).toBe(reference!.nodeTypeKey ?? 'M15 ▲ Flag');
    expect(chart.entryTimeMs).toBe(reference!.entryTimeMs);
    expect(chart.entryPrice).toBeCloseTo(reference!.entryPrice, 8);
    expect(chart.slPrice).toBeCloseTo(reference!.slPrice, 8);
    for (let i = 1; i <= 6; i++) {
      expect(chart[`tp${i}` as 'tp1']).toBeCloseTo(reference![`tp${i}` as 'tp1'] as number, 8);
    }
    expect(chart.exitTimeMs).toBe(reference!.exitTimeMs);
    expect(chart.realizedR).toBeCloseTo(reference!.realizedR, 6);
  });
});
