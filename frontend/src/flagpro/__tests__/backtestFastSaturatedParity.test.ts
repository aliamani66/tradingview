import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildBacktestSettings } from '../backtest/runSettings';
import { applyForwardExtensionAndSwaps, SwapWorkspace } from '../engine/boxExtension';
import { processRSLinesAndTags, RoleWorkspace } from '../engine/flagNamingEngine';
import { IndependentPivotRegistry } from '../engine/independentPivots';
import { createPipelineWalkCache, runFlagProPipeline } from '../engine/pipeline';
import { DEFAULT_FLAGPRO_SETTINGS, type FlagBoxItem, type ZigZagPivot } from '../types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const nodeProc = (globalThis as unknown as {
  process: { env: Record<string, string | undefined> };
}).process;

function stripInternal(boxes: FlagBoxItem[]): Record<string, unknown>[] {
  return boxes.map((b) => {
    const { _keyNy: _kn, _keyEpoch: _ke, _numKey: _nk, _swapParentRef: _sp, ...rest } = b;
    return rest;
  });
}

function makeBox(over: Partial<FlagBoxItem> & Pick<FlagBoxItem, 'id' | 'tf' | 'tfTag' | 't1Ms' | 't2Ms' | 'top' | 'bottom' | 'isBullish'>): FlagBoxItem {
  return {
    boxName: over.id,
    swingIdx: 0,
    shapeStartMs: over.t1Ms,
    formationTimeMs: over.t1Ms,
    confirmationTimeMs: over.t1Ms + MINUTE,
    topPivotTimeMs: over.t1Ms,
    bottomPivotTimeMs: over.t1Ms + MINUTE,
    isMitigated: false,
    baseColor: '#000',
    baseWidth: 1,
    baseStyle: 'solid',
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
    conciseRoleTag: '',
    fullChainRoleTag: '',
    displayLabel: '',
    drawColor: '#000',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    ...over,
  };
}

function makeRichM1(count = 1600): Candle[] {
  const out: Candle[] = new Array(count);
  let price = 1.1000;
  for (let i = 0; i < count; i++) {
    const wave =
      Math.sin(i / 5) * 0.0008 +
      Math.cos(i / 19) * 0.0017 +
      Math.sin(i / 73) * 0.0031 +
      Math.cos(i / 211) * 0.0044;
    const open = +price.toFixed(5);
    const close = +(1.1000 + wave).toFixed(5);
    const wick = i % 13 === 0 ? 0.001 : 0.0003;
    out[i] = {
      timestamp: Date.UTC(2026, 2, 1, 0, 0, 0) + i * MINUTE,
      open,
      high: +(Math.max(open, close) + wick).toFixed(5),
      low: +(Math.min(open, close) - wick).toFixed(5),
      close,
      volume: 100,
    };
    price = close;
  }
  return out;
}

describe('Wave 3 FLAGPRO_FAST_SATURATED parity', () => {
  it('matches unbucketed Swap Pass 2 including ties and >16-bucket span fallback', () => {
    const t0 = Date.UTC(2026, 2, 1, 0, 0, 0);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    const candles: Candle[] = Array.from({ length: 60 }, (_, i) => ({
      timestamp: t0 + i * 2 * HOUR,
      open: 1.1,
      high: i === 50 ? 1.15 : 1.105,
      low: i === 50 ? 1.05 : 1.095,
      close: 1.1,
      volume: 100,
    }));
    const buildSet = () => [
      // Bearish broken box spanning > 16 buckets (4h * 16 = 64h)
      makeBox({ id: 'src_long', tf: '1D', tfTag: 'D1', t1Ms: t0, t2Ms: t0 + 100 * HOUR, top: 1.12, bottom: 1.08, isBullish: false, confirmationTimeMs: t0 + 2 * HOUR }),
      // Bearish broken box spanning <= 2 buckets (hits the time-bucket fast path)
      makeBox({ id: 'src_short', tf: '1h', tfTag: 'H1', t1Ms: t0 + 94 * HOUR, t2Ms: t0 + 100 * HOUR, top: 1.12, bottom: 1.08, isBullish: false, confirmationTimeMs: t0 + 96 * HOUR }),
      // Two overlapping bullish targets at the same bucket (confirmed at 97h -> mitigated at 100h, maxEnd=105h >= 100h) — lowest origIdx MUST win
      makeBox({ id: 'tgt_first', tf: '1h', tfTag: 'H1', t1Ms: t0 + 96 * HOUR, t2Ms: t0 + 120 * HOUR, top: 1.13, bottom: 1.11, isBullish: true, confirmationTimeMs: t0 + 97 * HOUR }),
      makeBox({ id: 'tgt_second', tf: '1h', tfTag: 'H1', t1Ms: t0 + 96 * HOUR, t2Ms: t0 + 120 * HOUR, top: 1.13, bottom: 1.11, isBullish: true, confirmationTimeMs: t0 + 97 * HOUR }),
    ];

    const ref = buildSet();
    const fast = buildSet();
    applyForwardExtensionAndSwaps({
      boxes: ref, chartCandles: candles, chartTf: '1m', mtfCandles: { '1m': candles }, settings, pipSize: 0.0001, fastSaturated: false,
    });
    const ws: SwapWorkspace = {};
    applyForwardExtensionAndSwaps({
      boxes: fast, chartCandles: candles, chartTf: '1m', mtfCandles: { '1m': candles }, settings, pipSize: 0.0001, swapWorkspace: ws, fastSaturated: true,
    });
    expect(stripInternal(fast)).toStrictEqual(stripInternal(ref));
    expect(fast[2].isSwap).toBe(true);
    expect(fast[3].isSwap).toBe(false);
  });

  it('matches findRsTarget Loop 1 & Loop 2 tie-breaks (sameTf beats later anyTf)', () => {
    const t0 = Date.UTC(2026, 2, 1, 0, 0, 0);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    const candles: Candle[] = Array.from({ length: 40 }, (_, i) => ({
      timestamp: t0 + i * MINUTE,
      open: 1.1,
      high: i === 10 ? 1.15 : 1.102,
      low: 1.098,
      close: 1.1,
      volume: 100,
    }));
    const buildSet = () => [
      // Broken LS box targeting high=false -> breaks upward above 1.11 at i=10
      makeBox({
        id: 'ls_1', tf: '5m', tfTag: 'M5', t1Ms: t0, t2Ms: t0 + 5 * MINUTE,
        top: 1.11, bottom: 1.09, isBullish: false, isPreIP: true, isLSBull: false,
        targetIPTimeMs: t0 + 2 * MINUTE, targetIPIsHigh: false, rsTags: ['LS'],
      }),
      // Earlier shapeStartMs on DIFFERENT tf (15m) — must LOSE to later same-tf (5m)
      makeBox({
        id: 'later_other_tf', tf: '15m', tfTag: 'M15', t1Ms: t0 + 15 * MINUTE, t2Ms: t0 + 25 * MINUTE,
        top: 1.20, bottom: 1.18, isBullish: true,
      }),
      // Later shapeStartMs on SAME tf (5m) — must WIN Loop 2!
      makeBox({
        id: 'later_same_tf', tf: '5m', tfTag: 'M5', t1Ms: t0 + 20 * MINUTE, t2Ms: t0 + 30 * MINUTE,
        top: 1.20, bottom: 1.18, isBullish: true,
      }),
    ];

    const ref = buildSet();
    const fast = buildSet();
    processRSLinesAndTags({ boxes: ref, chartCandles: candles, mtfCandles: { '1m': candles }, settings, skipOriginLines: true, fastSaturated: false });
    processRSLinesAndTags({ boxes: fast, chartCandles: candles, mtfCandles: { '1m': candles }, settings, skipOriginLines: true, roleWorkspace: new RoleWorkspace(), fastSaturated: true });
    expect(stripInternal(fast)).toStrictEqual(stripInternal(ref));
    expect(fast[2].isBOFlag).toBe(true);
    expect(fast[1].isBOFlag).toBe(false);
  });

  it('preserves NaN safety in applyHtfLocksToLowerTimeframePivots and exact pipeline parity across 80 rich steps', () => {
    const t0 = Date.UTC(2026, 2, 1, 0, 0, 0);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    const makePivots = (): ZigZagPivot[] => [
      { barIndex: 0, timestampMs: t0, price: 1.1, isHigh: true, label: 'H', confirmed: true },
      { barIndex: 1, timestampMs: Number.NaN, price: 1.09, isHigh: false, label: 'L', confirmed: true },
      { barIndex: 2, timestampMs: t0 + 5 * MINUTE, price: 1.11, isHigh: true, label: 'H', confirmed: true },
    ];
    const runIp = (fastSat: boolean) => {
      const reg = new IndependentPivotRegistry(settings, 0.00001, true, undefined, fastSat);
      reg.upsertPivot({ timestampMs: t0 + 5 * MINUTE, price: 1.11, isHigh: true, tf: '4h', hasIP: true, fromBoxEdgeLock: true });
      const piv = makePivots();
      reg.applyHtfLocksToLowerTimeframePivots(piv, '5m', []);
      return piv;
    };
    expect(runIp(true)).toStrictEqual(runIp(false));

    const m1 = makeRichM1(1200);
    const prevSat = nodeProc.env.FLAGPRO_FAST_SATURATED;
    const prevGeo = nodeProc.env.FLAGPRO_GEOMETRY;
    const prevRoles = nodeProc.env.FLAGPRO_ROLES;
    try {
      const runWalk = (sat: boolean) => {
        nodeProc.env.FLAGPRO_GEOMETRY = '1';
        nodeProc.env.FLAGPRO_ROLES = '1';
        nodeProc.env.FLAGPRO_FAST_SATURATED = sat ? '1' : '0';
        const slicer = new AsOfMtfSlicer(m1, 'ny_close');
        const wc = createPipelineWalkCache();
        let last: FlagBoxItem[] = [];
        for (let i = 1100; i < 1180; i++) {
          const T = m1[i].timestamp + MINUTE;
          const view = slicer.advanceTo(T);
          const snap = runFlagProPipeline({
            symbol: 'EURUSD', chartTf: '1m', chartCandles: view.mtfCandles['1m']!, mtfCandles: view.mtfCandles,
            settings, pointSize: 0.00001, digits: 5, mode: 'labels_only', replayTimeMs: T, walkCache: wc,
          });
          last = snap.boxes;
        }
        return stripInternal(last);
      };
      expect(runWalk(true)).toStrictEqual(runWalk(false));
    } finally {
      if (prevSat === undefined) delete nodeProc.env.FLAGPRO_FAST_SATURATED; else nodeProc.env.FLAGPRO_FAST_SATURATED = prevSat;
      if (prevGeo === undefined) delete nodeProc.env.FLAGPRO_GEOMETRY; else nodeProc.env.FLAGPRO_GEOMETRY = prevGeo;
      if (prevRoles === undefined) delete nodeProc.env.FLAGPRO_ROLES; else nodeProc.env.FLAGPRO_ROLES = prevRoles;
    }
  });
});
