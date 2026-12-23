import { describe, expect, it } from 'vitest';
import type { Candle } from '../../types/chart';
import { AsOfMtfSlicer } from '../backtest/asOfSlicer';
import { buildBacktestSettings } from '../backtest/runSettings';
import { createPipelineWalkCache, runFlagProPipeline } from '../engine/pipeline';
import { DEFAULT_FLAGPRO_SETTINGS, type FlagBoxItem, type FlagProTimeframe } from '../types';

const MINUTE = 60_000;
const nodeProc = (globalThis as unknown as {
  process: { env: Record<string, string | undefined> };
}).process;

function stripInternal(boxes: FlagBoxItem[]): Record<string, unknown>[] {
  return boxes.map((b) => {
    const { _keyNy: _kn, _keyEpoch: _ke, _numKey: _nk, _swapParentRef: _sp, ...rest } = b;
    return rest;
  });
}

function makeRichM1(count = 5300): Candle[] {
  const out: Candle[] = new Array(count);
  let price = 1.1000;
  for (let i = 0; i < count; i++) {
    const wave =
      Math.sin(i / 6) * 0.0007 +
      Math.cos(i / 29) * 0.0018 +
      Math.sin(i / 113) * 0.0032 +
      Math.cos(i / 317) * 0.0045;
    const open = +price.toFixed(5);
    const close = +(1.1000 + wave).toFixed(5);
    const wick = i % 17 === 0 ? 0.0008 : 0.00025;
    out[i] = {
      timestamp: Date.UTC(2026, 0, 5, 0, 0, 0) + i * MINUTE,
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

function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = nodeProc.env[k];
    if (v === undefined) delete nodeProc.env[k];
    else nodeProc.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete nodeProc.env[k];
      else nodeProc.env[k] = v;
    }
  }
}

describe('N-83 tight HTF cascade validUntilChartFirstTs parity and hit rate', () => {
  it('increases HTF tfDetectByTf cache hit rate across cap shifts with 100% step-by-step parity', () => {
    const m1 = makeRichM1(5220);
    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    const trackedTfs: FlagProTimeframe[] = ['4h', '1h', '15m'];

    const measure = (tight: boolean, verifyExact: boolean) => {
      const slicer = new AsOfMtfSlicer(m1, 'ny_close');
      slicer.advanceTo(m1[4998].timestamp + MINUTE);
      let hits = 0;

      withEnv(
        {
          FLAGPRO_SLIDING_CAP: '1',
          FLAGPRO_GEOMETRY: '1',
          FLAGPRO_ROLES: '1',
          FLAGPRO_CASCADE_TIGHT: tight ? '1' : '0',
        },
        () => {
          const walkCache = createPipelineWalkCache();
          const prevEntry = new Map<FlagProTimeframe, unknown>();

          for (let i = 4999; i < 5180; i++) {
            const t = m1[i].timestamp + MINUTE;
            const view = slicer.advanceTo(t);
            const curM1 = view.mtfCandles['1m']!;

            const snap = runFlagProPipeline({
              symbol: 'EURUSD',
              chartTf: '1m',
              chartCandles: curM1,
              mtfCandles: view.mtfCandles,
              settings,
              pointSize: 0.00001,
              digits: 5,
              mode: 'labels_only',
              replayTimeMs: t,
              walkCache,
            });

            for (const tf of trackedTfs) {
              const cur = walkCache.tfDetectByTf.get(tf);
              if (cur && prevEntry.get(tf) === cur) {
                hits++;
              }
              prevEntry.set(tf, cur);
            }

            if (verifyExact) {
              const ref = runFlagProPipeline({
                symbol: 'EURUSD',
                chartTf: '1m',
                chartCandles: curM1,
                mtfCandles: view.mtfCandles,
                settings,
                pointSize: 0.00001,
                digits: 5,
                mode: 'labels_only',
                replayTimeMs: t,
              });
              expect(stripInternal(snap.boxes), `step ${i} boxes`).toStrictEqual(
                stripInternal(ref.boxes),
              );
              expect(snap.allIndepPivots, `step ${i} ips`).toStrictEqual(ref.allIndepPivots);
            }
          }
        },
      );
      return hits;
    };

    const baselineHits = measure(false, false);
    const tightHits = measure(true, true);

    expect(tightHits).toBeGreaterThan(baselineHits);
  });

  it('invalidates tfDetectByTf when chartCandles[0] scrolls past a legCache invalid HTF leg', () => {
    const t0 = Date.UTC(2026, 0, 5, 0, 0, 0);
    const H = 60 * MINUTE;
    // Build 18 hours of 1m bars (1080 bars) with a controlled 1h corrective leg (p1=H10 High, p2=H12 Low)
    // that breaks down first intra-bar at H13:10 on 1m, then breaks up at H13:40 (so 1m => invalid, 1h => valid).
    const m1: Candle[] = [];
    const hourlyPlan: Array<[number, number, number, number]> = [
      [1.12, 1.125, 1.095, 1.10], // H00: Low 1.095
      [1.10, 1.13, 1.10, 1.12],   // H01
      [1.12, 1.16, 1.11, 1.15],   // H02: High 1.16
      [1.15, 1.155, 1.13, 1.135], // H03
      [1.135, 1.14, 1.10, 1.105], // H04: Low 1.10 (prevL)
      [1.105, 1.13, 1.105, 1.125],// H05
      [1.125, 1.17, 1.12, 1.165], // H06
      [1.165, 1.18, 1.16, 1.175], // H07
      [1.175, 1.19, 1.17, 1.185], // H08
      [1.185, 1.195, 1.18, 1.19], // H09
      [1.19, 1.200, 1.185, 1.188], // H10: p1 High = 1.200 (> prevH 1.16)
      [1.188, 1.189, 1.165, 1.168],// H11: inside
      [1.168, 1.170, 1.150, 1.155],// H12: p2 Low = 1.150 (> prevL 1.10)
      [1.155, 1.178, 1.160, 1.175],// H13: inside
      [1.175, 1.190, 1.170, 1.182],// H14: p3 High = 1.190 (< 1.200, locks p2 bNext at H14!)
      [1.182, 1.184, 1.162, 1.168],// H15: inside pullback confirming H14 High
      [1.168, 1.210, 1.140, 1.205],// H16: outside bar — 1m breaks 1.140 at :10 BEFORE 1.210 at :40!
      [1.205, 1.230, 1.202, 1.226],// H17: High 1.230
      [1.226, 1.228, 1.218, 1.222],// H18: pullback confirming H17 High
      [1.222, 1.225, 1.219, 1.223],// H19: flat inside H18..H17
    ];
    for (let h = 0; h < hourlyPlan.length; h++) {
      const [ho, hh, hl, hc] = hourlyPlan[h];
      for (let m = 0; m < 60; m++) {
        let low = +(ho + ((hc - ho) * m) / 59 - 0.0002).toFixed(5);
        let high = +(ho + ((hc - ho) * m) / 59 + 0.0002).toFixed(5);
        low = Math.max(hl, low);
        high = Math.min(hh, high);
        if (h === 16 && m === 10) low = hl;  // 1.140 (< 1.150) first on 1m!
        if (h === 16 && m === 40) high = hh; // 1.210 (> 1.200) later on 1m!
        if (h !== 16 && m === 5) low = hl;
        if (h !== 16 && m === 10) high = hh;
        const open = +(Math.min(high, Math.max(low, ho))).toFixed(5);
        const close = +(Math.min(high, Math.max(low, hc))).toFixed(5);
        m1.push({
          timestamp: t0 + h * H + m * MINUTE,
          open,
          high: Math.max(high, open, close),
          low: Math.min(low, open, close),
          close,
          volume: 100,
        });
      }
    }

    const settings = buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, { stepSec: 60 });
    settings.backwardExtension = false;
    settings.zigzag = { ...settings.zigzag, mode: 'tv_standard', depth: 2, backstep: 1, deviationPoints: 0, deviationPct: 0 };
    settings.timeframes['1h'] = { ...settings.timeframes['1h'], showBoxes: true, useAsIndepPivot: false };

    const buildH1 = (untilExclusiveMs: number): Candle[] => {
      const buckets = new Map<number, Candle>();
      for (const c of m1) {
        if (c.timestamp + MINUTE > untilExclusiveMs) break;
        const b = Math.floor(c.timestamp / H) * H;
        const cur = buckets.get(b);
        if (!cur) buckets.set(b, { ...c, timestamp: b });
        else {
          if (c.high > cur.high) cur.high = c.high;
          if (c.low < cur.low) cur.low = c.low;
          cur.close = c.close;
        }
      }
      return Array.from(buckets.values());
    };

    const WIN = 510; // 8.5h sliding 1m window so H19:15..H19:45 scrolls c0 across H11:00 in <=20-bar steps!
    const sliceWin = (untilMs: number) => {
      const visible = m1.filter((c) => c.timestamp + MINUTE <= untilMs);
      return visible.slice(Math.max(0, visible.length - WIN));
    };

    withEnv(
      {
        FLAGPRO_SLIDING_CAP: '1',
        FLAGPRO_GEOMETRY: '1',
        FLAGPRO_ROLES: '1',
        FLAGPRO_CASCADE_TIGHT: '1',
      },
      () => {
        const walkCache = createPipelineWalkCache();

        // Step A (at H18:20, c0 = H09:50 <= H10:00): misses legCache, stores outcome='invalid' for (H10, H12)
        const tA = t0 + 18 * H + 20 * MINUTE;
        const chartA = sliceWin(tA);
        runFlagProPipeline({
          symbol: 'EURUSD',
          chartTf: '1m',
          chartCandles: chartA,
          mtfCandles: { '1m': chartA, '1h': buildH1(tA) },
          settings,
          pointSize: 0.00001,
          digits: 5,
          mode: 'labels_only',
          replayTimeMs: tA,
          walkCache,
        });

        // Step B (at H19:15, new H19 bar forces 1h detect rerun while c0 = H10:45 — wait: need c0 <= H10:00 for canUseLegCache!)
        // Use WIN2 = 560 so at H19:15 c0 = H09:55 (<= H10:00 -> hits legCache 'invalid'!), then slide 25 bars/step across H11:00!
        const sliceCap560 = (untilMs: number) => {
          const visible = m1.filter((c) => c.timestamp + MINUTE <= untilMs);
          return visible.slice(Math.max(0, visible.length - 560));
        };
        const tB = t0 + 19 * H + 15 * MINUTE; // c0 = H09:55 <= H10:00 -> legCache HIT ('invalid')!
        const chartB = sliceCap560(tB);
        runFlagProPipeline({
          symbol: 'EURUSD',
          chartTf: '1m',
          chartCandles: chartB,
          mtfCandles: { '1m': chartB, '1h': buildH1(tB) },
          settings,
          pointSize: 0.00001,
          digits: 5,
          mode: 'labels_only',
          replayTimeMs: tB,
          walkCache,
        });

        // When a weekend/holiday gap shifts off chartCandles[0] within <=32 new bars (walked = 10 <= 32),
        // c0 jumps past H10:00 + 1h (to H11:35), flipping useChartSeries from true to false!
        const tC = t0 + 19 * H + 25 * MINUTE;
        const chartC = sliceCap560(tC).slice(65); // c0 = H11:10 > H10:00 + 1h (< H12:00!), walked = 10 <= 32!
        const h1C = buildH1(tC);
        const cachedSnap = runFlagProPipeline({
          symbol: 'EURUSD',
          chartTf: '1m',
          chartCandles: chartC,
          mtfCandles: { '1m': chartC, '1h': h1C },
          settings,
          pointSize: 0.00001,
          digits: 5,
          mode: 'labels_only',
          replayTimeMs: tC,
          walkCache,
        });
        const uncachedSnap = runFlagProPipeline({
          symbol: 'EURUSD',
          chartTf: '1m',
          chartCandles: chartC,
          mtfCandles: { '1m': chartC, '1h': h1C },
          settings,
          pointSize: 0.00001,
          digits: 5,
          mode: 'labels_only',
          replayTimeMs: tC,
        });

        expect(stripInternal(cachedSnap.boxes)).toStrictEqual(stripInternal(uncachedSnap.boxes));
      },
    );
  });
});
