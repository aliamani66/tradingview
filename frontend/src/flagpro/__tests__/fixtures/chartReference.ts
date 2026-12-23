// Node builtins are only available in the test runner.
// @ts-expect-error no @types/node in the browser project
import { readFileSync } from 'node:fs';
// @ts-expect-error no @types/node in the browser project
import { gunzipSync } from 'node:zlib';
// @ts-expect-error no @types/node in the browser project
import { deserialize } from 'node:v8';
import { type Candle } from '../../../types/chart';
import { runBacktestSync } from '../../backtest/runner';
import { runChunkedBacktest, type ChunkedApiAdapter } from '../../backtest/chunkedRunner';
import { DEFAULT_ENGINE_SETTINGS } from '../../backtest/engineSettings';
import { buildBacktestSettings, type BacktestRunSpec } from '../../backtest/runSettings';
import { type BacktestTrade } from '../../backtest/tradePass';
import { resampleCandles } from '../../engine/mtfDataManager';
import { runFlagProPipeline } from '../../engine/pipeline';
import { createTradeLedger, tradeLedgerScopeKey, applyTradeLedger } from '../../engine/tradeLedger';
import { DEFAULT_FLAGPRO_SETTINGS, TF_TOP_DOWN_ORDER, type FlagProTimeframe, type MtfCandleMap } from '../../types';

export function sampleBars(n = 540, seed = 937): Candle[] {
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  let price = 2300;
  return Array.from({length: n}, (_, i) => {
    const open = price;
    price = Math.round((price + (rand() - .5) * 3) * 100) / 100;
    return { timestamp: Date.UTC(2026, 2, 6, 9) + 60000 * (i + (i >= 270 ? 1440 : 0)),
      open, high: Math.max(price, open) + rand(), low: Math.min(price, open) - rand(),
      close: price, spread: 10, volume: 60 };
  });
}

export function chartInput(bars: Candle[], chartTf: FlagProTimeframe = '5m', replay = false,
  entryTimeframe: '1m' | '5m' = '1m') {
  const mtfCandles: MtfCandleMap = {};
  for (const tf of TF_TOP_DOWN_ORDER) {
    mtfCandles[tf] = tf === '1m' ? bars : resampleCandles(bars, tf);
  }
  return { symbol: 'SYNTH', chartTf, chartCandles: mtfCandles[chartTf]!, mtfCandles,
    settings: {...DEFAULT_FLAGPRO_SETTINGS, entryTimeframe}, pointSize: .01, digits: 2,
    replayTimeMs: replay ? bars[bars.length - 1].timestamp + 60000 : undefined };
}

async function captureRuns(bars: Candle[], stepSec: 60 | 300) {
  const spec: BacktestRunSpec = {
    id: 'ref-' + stepSec, symbol: 'SYNTH', fromMs: bars[0].timestamp,
    toMs: bars[bars.length-1].timestamp + 60000, stepSec, spreadPips: 1,
    htfAlignment: 'ny_close', warmupMs: 0, runoffMs: 0, pointSize: .01, digits: 2,
    settings: buildBacktestSettings(DEFAULT_FLAGPRO_SETTINGS, {stepSec})
  };
  const direct = runBacktestSync({spec, m1: bars});
  // Wall clock, OS memory and throughput are the only non-market measurements.
  delete direct.stats.telemetry;
  const chunks: BacktestTrade[][] = [];
  let tradesCount = 0;
  const summary = async () => ({...spec, tradesCount, createdAtMs: Date.now(), meta: {}});
  const api: ChunkedApiAdapter = {
    startRun: summary, setRunStatus: summary,
    saveRunChunk: async (_id: string, p: {trades: BacktestTrade[], toMs: number}) => {
      chunks.push(p.trades);
      tradesCount += p.trades.length;
      return {saved: true, chunksDone: chunks.length, completedUntilMs: p.toMs, tradesCount};
    },
    finalizeRun: async () => ({finalized: true, tradesCount, toMs: spec.toMs})
  };
  const chunked = await runChunkedBacktest({
    spec, api, engineSettings: {...DEFAULT_ENGINE_SETTINGS, chunkDays: 1, interChunkCooldownMs: 0},
    signal: new AbortController().signal, onProgress: () => {}, coresOverride: 2,
    loadM1: async (_, a, b) => bars.filter(c => c.timestamp >= a && c.timestamp < b),
    executeChunk: async args => runBacktestSync(args)
  });
  return {direct, chunks, chunked};
}

export async function captureChartResults(compute = runFlagProPipeline) {
  const bars = sampleBars();
  const steps: {key:string, before:ReturnType<typeof compute>, after:ReturnType<typeof compute>}[] = [];
  for (const [tf, entry, replay] of [
    ['5m', '1m', false], ['1m', '1m', true], ['15m', '5m', true]
  ] as const) {
    const ledger = createTradeLedger();
    for (const n of [230, 270, 271, 400, 535, 539, 540, 540]) {
      const inp = chartInput(bars.slice(0,n), tf, replay, entry);
      const before = compute(inp);
      // Exercise disappearance of previously recorded active nodes without changing the engine.
      const drop = n === 540 && steps[steps.length - 1]?.key === tf + '/540';
      const snapshot = drop ? {...before, boxes: [], visibleBoxes: [], trades: [], allEvaluatedTrades: []} : before;
      const after = applyTradeLedger({ledger, snapshot, nowMs: before.maxTimeMs,
        scopeKey: tradeLedgerScopeKey(inp.symbol, tf, inp.settings, replay),
        exitCandles: inp.mtfCandles[entry]!, settings: inp.settings, pointSize: .01, pipSize: .1});
      steps.push(structuredClone({key: tf + '/' + n + (drop ? '/drop' : ''), before, after}));
    }
  }
  return {steps, runs: [await captureRuns(bars, 60), await captureRuns(bars, 300)]};
}

export function readReference(): Awaited<ReturnType<typeof captureChartResults>> {
  return deserialize(gunzipSync(readFileSync('src/flagpro/__tests__/fixtures/golden/chart/prechange.v8.gz')));
}

// applyTradeLedger memoizes stable keys on the input boxes. This second fixture records
// the original engine's raw result before those writes as well as the reference above.
export function readBeforeLedger(): ReturnType<typeof runFlagProPipeline>[] {
  return deserialize(gunzipSync(readFileSync('src/flagpro/__tests__/fixtures/golden/chart/beforeLedger.v8.gz')));
}
