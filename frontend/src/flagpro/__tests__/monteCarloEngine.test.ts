import { describe, it, expect } from 'vitest';
import { runMonteCarloStressTest } from '../dashboard/monteCarloEngine';
import { EvaluatedMoneyTrade } from '../dashboard/analyticsEngine';
import { DAY_MS } from '../dashboard/validationLab';
import { SimulatedTradeSetup } from '../types';

const BASE_MS = Date.UTC(2024, 0, 1);

function makeTrade(id: string, dayOffset: number, netMoney: number, riskPips = 50, lot = 0.1): EvaluatedMoneyTrade {
  const entryTimeMs = BASE_MS + dayOffset * DAY_MS;
  return {
    setup: { id, entryTimeMs } as SimulatedTradeSetup,
    effectiveR: netMoney >= 0 ? 2 : -1,
    riskPips,
    appliedLot: lot,
    riskMoney: Math.abs(netMoney < 0 ? netMoney : netMoney / 2),
    grossMoney: netMoney,
    commissionMoney: 0,
    netMoney,
    isWin: netMoney > 0,
    hitTP: netMoney > 0 ? 2 : 0,
    outcomeLabel: netMoney > 0 ? 'Win_1:2' : 'Loss_SL',
    isClosed: true,
    exitTimeMs: entryTimeMs + 3_600_000,
  };
}

function buildWeeklySample(): EvaluatedMoneyTrade[] {
  // 8 weeks: each week has 2 winners (+$80) and 2 losers (-$50) -> positive net edge (+$60/wk at 0.10 lot)
  // Drawdowns happen inside/across weeks so P95 DD is well-defined and positive.
  const out: EvaluatedMoneyTrade[] = [];
  let seq = 1;
  for (let w = 0; w < 8; w++) {
    const d = w * 7;
    out.push(makeTrade(`t${seq++}`, d + 1, -50));
    out.push(makeTrade(`t${seq++}`, d + 2, -50));
    out.push(makeTrade(`t${seq++}`, d + 3, 90));
    out.push(makeTrade(`t${seq++}`, d + 4, 80));
  }
  return out;
}

describe('runMonteCarloStressTest', () => {
  it('is 100% deterministic for identical seed and configuration', () => {
    const trades = buildWeeklySample();
    const a = runMonteCarloStressTest({
      trades,
      startingBalance: 1000,
      baseLotSize: 0.1,
      pipValuePerStdLot: 10,
      seed: 42,
      iterations: 300,
      mode: 'block_weekly',
      extraSlippagePips: 0.5,
      missedTradeProb: 0.05,
      maxAllowedDdPct: 10,
    });
    const b = runMonteCarloStressTest({
      trades,
      startingBalance: 1000,
      baseLotSize: 0.1,
      pipValuePerStdLot: 10,
      seed: 42,
      iterations: 300,
      mode: 'block_weekly',
      extraSlippagePips: 0.5,
      missedTradeProb: 0.05,
      maxAllowedDdPct: 10,
    });
    expect(a.status).toBe('ready');
    expect(a.p50DdPct).toBe(b.p50DdPct);
    expect(a.p95DdPct).toBe(b.p95DdPct);
    expect(a.riskOfRuinPct).toBe(b.riskOfRuinPct);
    expect(a.recommendedSafeLot).toBe(b.recommendedSafeLot);
    expect(a.sampleCurves).toHaveLength(5);
  });

  it('degrades drawdown and net profit under higher slippage', () => {
    const trades = buildWeeklySample();
    const noSlip = runMonteCarloStressTest({
      trades,
      startingBalance: 1000,
      baseLotSize: 0.1,
      pipValuePerStdLot: 10,
      seed: 7,
      iterations: 400,
      extraSlippagePips: 0,
      missedTradeProb: 0,
      maxAllowedDdPct: 10,
    });
    const heavySlip = runMonteCarloStressTest({
      trades,
      startingBalance: 1000,
      baseLotSize: 0.1,
      pipValuePerStdLot: 10,
      seed: 7,
      iterations: 400,
      extraSlippagePips: 5,
      missedTradeProb: 0,
      maxAllowedDdPct: 10,
    });
    expect(heavySlip.p50NetMoney).toBeLessThan(noSlip.p50NetMoney);
    expect(heavySlip.p95DdPct).toBeGreaterThan(noSlip.p95DdPct);
  });

  it('computes recommendedSafeLot stepped to 0.01 that keeps P95 DD at or below maxAllowedDdPct', () => {
    // At baseLotSize = 0.20, each loss is -$150 on $1000 (3 consecutive possible across weeks -> >30% P95 DD).
    const trades: EvaluatedMoneyTrade[] = [];
    for (let w = 0; w < 6; w++) {
      const d = w * 7;
      trades.push(makeTrade(`l1_${w}`, d + 1, -150, 75, 0.2));
      trades.push(makeTrade(`l2_${w}`, d + 2, -150, 75, 0.2));
      trades.push(makeTrade(`w1_${w}`, d + 3, 240, 75, 0.2));
      trades.push(makeTrade(`w2_${w}`, d + 4, 240, 75, 0.2));
    }
    const maxAllowedDdPct = 10;
    const res = runMonteCarloStressTest({
      trades,
      startingBalance: 1000,
      baseLotSize: 0.2,
      pipValuePerStdLot: 10,
      seed: 42,
      iterations: 500,
      extraSlippagePips: 0.5,
      missedTradeProb: 0.05,
      maxAllowedDdPct,
    });

    expect(res.p95DdPct).toBeGreaterThan(maxAllowedDdPct);
    expect(res.recommendedSafeLot).toBeGreaterThan(0);
    expect(res.recommendedSafeLot).toBeLessThan(0.2);
    // Must be an exact 0.01 increment
    expect(Math.round(res.recommendedSafeLot * 100)).toBeCloseTo(res.recommendedSafeLot * 100, 6);

    // Re-evaluating at recommendedSafeLot must achieve p95DdPct <= maxAllowedDdPct
    const scale = res.recommendedSafeLot / 0.2;
    const scaledTrades = trades.map((t) => ({
      ...t,
      appliedLot: res.recommendedSafeLot,
      netMoney: t.netMoney * scale,
      riskMoney: t.riskMoney * scale,
      grossMoney: t.grossMoney * scale,
    }));
    const atSafe = runMonteCarloStressTest({
      trades: scaledTrades,
      startingBalance: 1000,
      baseLotSize: res.recommendedSafeLot,
      pipValuePerStdLot: 10,
      seed: 42,
      iterations: 500,
      extraSlippagePips: 0.5,
      missedTradeProb: 0.05,
      maxAllowedDdPct,
    });
    expect(atSafe.p95DdPct).toBeLessThanOrEqual(maxAllowedDdPct + 1e-6);

    // While stepping 0.01 above recommendedSafeLot must exceed maxAllowedDdPct
    const aboveLot = Math.round((res.recommendedSafeLot + 0.01) * 100) / 100;
    const aboveScale = aboveLot / 0.2;
    const atAbove = runMonteCarloStressTest({
      trades: trades.map((t) => ({
        ...t,
        appliedLot: aboveLot,
        netMoney: t.netMoney * aboveScale,
        riskMoney: t.riskMoney * aboveScale,
        grossMoney: t.grossMoney * aboveScale,
      })),
      startingBalance: 1000,
      baseLotSize: aboveLot,
      pipValuePerStdLot: 10,
      seed: 42,
      iterations: 500,
      extraSlippagePips: 0.5,
      missedTradeProb: 0.05,
      maxAllowedDdPct,
    });
    expect(atAbove.p95DdPct).toBeGreaterThan(maxAllowedDdPct);
  });
});
