import { describe, expect, it } from 'vitest';
import { Candle } from '../../types/chart';
import { calculateHistoricalAtr } from '../engine/tradeStopLoss';
import { buildHtfFromM1 } from '../backtest/htfBuilder';
import { buildCausalAtrSeries } from '../backtest/tradePass';

const M1_MS = 60_000;
const BASE_TS = 1_700_367_360_000; // epoch-aligned minute

/** 1m series with normal ~1 dollar bars, plus configurable giant-range spikes. */
function buildM1(count: number, spikes: Record<number, Partial<Candle>> = {}): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const ov = spikes[i] ?? {};
    const base = 2000 + (i % 5) * 0.2;
    out.push({
      timestamp: BASE_TS + i * M1_MS,
      open: ov.open ?? base,
      high: ov.high ?? base + 1,
      low: ov.low ?? base - 1,
      close: ov.close ?? base,
      volume: 100,
    });
  }
  return out;
}

describe('chart-side ATR is causal at formation time (P-02)', () => {
  const atrPeriod = 14;

  it('excludes the forming HTF bucket, matching the backtest causal ATR series (5m box tf)', () => {
    // asOfMs sits inside the 5m bucket starting at index 55; a giant-range bar forms there.
    const m1 = buildM1(120, { 57: { high: 2200, low: 1800, open: 2000, close: 2100 } });
    const asOfMs = BASE_TS + 57 * M1_MS; // mid-bucket formation time

    const mtfFull = buildHtfFromM1(m1, '5m', 'epoch'); // what the chart path passes as atrSeries
    const causalSeries = buildCausalAtrSeries(m1, '5m', 'epoch', asOfMs, atrPeriod); // backtest reference

    const chartAtr = calculateHistoricalAtr(mtfFull, asOfMs, atrPeriod);
    const backtestAtr = calculateHistoricalAtr(causalSeries, asOfMs, atrPeriod);
    expect(chartAtr).toBeCloseTo(backtestAtr, 10);
  });

  it('includes 1m bars closing exactly at formation time, matching the backtest (1m box tf)', () => {
    // Data extends past asOfMs; the bar opening exactly at asOfMs is NOT closed yet.
    const m1 = buildM1(120, { 60: { high: 2200, low: 1800, open: 2000, close: 2100 } });
    const asOfMs = BASE_TS + 60 * M1_MS; // bar[60] opens at asOfMs, closes at asOfMs + 60s

    const causalSeries = buildCausalAtrSeries(m1, '1m', 'epoch', asOfMs, atrPeriod);
    expect(causalSeries[causalSeries.length - 1].timestamp).toBe(asOfMs - M1_MS);

    const chartAtr = calculateHistoricalAtr(m1, asOfMs, atrPeriod);
    const backtestAtr = calculateHistoricalAtr(causalSeries, asOfMs, atrPeriod);
    expect(chartAtr).toBeCloseTo(backtestAtr, 10);
  });
});
