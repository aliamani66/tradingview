import { measureConcentration, type ConcentrationReport } from './concentration';
import { evaluateCostStress, type CostStressReport, type CostStressTradeInput } from './costStress';

export interface StressReport {
  readonly baseCount: number;
  readonly baseNetMoney: number;
  readonly drawdownKind: 'realized_settlement_only';
  readonly baseRealizedDdMoney: number;
  readonly concentration: ConcentrationReport;
  readonly costStress: CostStressReport;
  readonly regimeStatus: 'descriptive' | 'insufficient';
  readonly regimeCounts: Readonly<Record<string, number>>;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Independent fixed-ledger stress & fragility report reusing PL-19B and PL-19C (PL-29).
 * Never stacks commission and winner-removal scenarios, never mutates base trades,
 * and explicitly labels settlement-order drawdown as `realized_settlement_only` (not floating equity DD).
 */
export function buildStressReport(params: {
  trades: readonly CostStressTradeInput[];
  commissionPerLot: number;
  pipValuePerStdLot: number;
  regimeLabels?: readonly string[];
}): StressReport {
  const { trades, commissionPerLot, pipValuePerStdLot, regimeLabels = [] } = params;
  const closed = [...trades]
    .filter((t) => t.isClosed)
    .sort(
      (a, b) => a.exitTimeMs - b.exitTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey)
    );

  const baseNetMoney = closed.reduce((s, t) => s + t.netMoney, 0);
  let bal = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of closed) {
    bal += t.netMoney;
    if (bal > peak) peak = bal;
    const dd = peak - bal;
    if (dd > maxDd) maxDd = dd;
  }

  const concentration = measureConcentration(closed);
  const costStress = evaluateCostStress({
    trades: closed,
    commissionPerLot,
    pipValuePerStdLot,
    concentration,
  });

  const regimeCounts: Record<string, number> = {};
  for (const label of regimeLabels) {
    regimeCounts[label] = (regimeCounts[label] ?? 0) + 1;
  }
  const regimeStatus = regimeLabels.length >= 12 ? 'descriptive' : 'insufficient';

  return {
    baseCount: closed.length,
    baseNetMoney,
    drawdownKind: 'realized_settlement_only',
    baseRealizedDdMoney: maxDd,
    concentration,
    costStress,
    regimeStatus,
    regimeCounts,
  };
}
