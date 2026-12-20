import type { ConcentrationReport } from './concentration';

export interface CostStressTradeInput {
  readonly opportunityKey: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly appliedLot: number;
  readonly netMoney: number;
  readonly riskMoney: number;
}

export type CostStressStatus = 'pass' | 'fragile' | 'unknown';

export interface CostStressScenarioResult {
  readonly id: 'comm_plus_1' | 'comm_plus_25pct' | 'comm_plus_50pct' | 'slippage_0_5_pip';
  readonly unit: 'USD_PER_LOT' | 'PCT_COMMISSION' | 'PIPS_ROUND_TRIP';
  readonly delta: number;
  readonly status: CostStressStatus;
  readonly tradeCount: number;
  readonly netMoney: number | null;
  readonly meanNetR: number | null;
  readonly maxRealizedDdMoney: number | null;
  readonly reasonCode:
    | 'ok'
    | 'no_base_trades'
    | 'invalid_lot'
    | 'invalid_cost_input'
    | 'invalid_risk'
    | 'non_positive_after_stress';
}

export interface CostStressReport {
  readonly commPlus1: CostStressScenarioResult;
  readonly commPlus25Pct: CostStressScenarioResult;
  readonly commPlus50Pct: CostStressScenarioResult;
  readonly slippageHalfPip: CostStressScenarioResult;
  /** Minimum meanNetR across applicable concentration (PL-19B) and cost stress (PL-19C) scenarios. */
  readonly worstStressMeanNetR: number | null;
  readonly allApplicablePass: boolean;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function runIndependentCostScenario(params: {
  id: CostStressScenarioResult['id'];
  unit: CostStressScenarioResult['unit'];
  delta: number;
  base: readonly CostStressTradeInput[];
  extraCostFn: (trade: CostStressTradeInput) => number | null;
}): CostStressScenarioResult {
  const { id, unit, delta, base, extraCostFn } = params;
  if (base.length === 0) {
    return {
      id,
      unit,
      delta,
      status: 'unknown',
      tradeCount: 0,
      netMoney: null,
      meanNetR: null,
      maxRealizedDdMoney: null,
      reasonCode: 'no_base_trades',
    };
  }

  let totalNet = 0;
  let rSum = 0;
  let rCount = 0;
  let invalidRisk = false;

  const adjusted: Array<{ exitTimeMs: number; opportunityKey: string; net: number }> = [];

  for (const t of base) {
    if (!Number.isFinite(t.appliedLot) || t.appliedLot <= 0) {
      return {
        id,
        unit,
        delta,
        status: 'unknown',
        tradeCount: base.length,
        netMoney: null,
        meanNetR: null,
        maxRealizedDdMoney: null,
        reasonCode: 'invalid_lot',
      };
    }
    const extra = extraCostFn(t);
    if (extra === null || !Number.isFinite(extra) || extra < 0) {
      return {
        id,
        unit,
        delta,
        status: 'unknown',
        tradeCount: base.length,
        netMoney: null,
        meanNetR: null,
        maxRealizedDdMoney: null,
        reasonCode: 'invalid_cost_input',
      };
    }
    const adjNet = t.netMoney - extra;
    totalNet += adjNet;
    adjusted.push({ exitTimeMs: t.exitTimeMs, opportunityKey: t.opportunityKey, net: adjNet });

    if (Number.isFinite(t.riskMoney) && t.riskMoney > 0) {
      const nr = adjNet / t.riskMoney;
      if (Number.isFinite(nr)) {
        rSum += nr;
        rCount += 1;
      } else {
        invalidRisk = true;
      }
    } else {
      invalidRisk = true;
    }
  }

  // Realized-sequence drawdown from chronological settlements
  adjusted.sort(
    (a, b) => a.exitTimeMs - b.exitTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey)
  );
  let bal = 0;
  let peak = 0;
  let maxDd = 0;
  for (const row of adjusted) {
    bal += row.net;
    if (bal > peak) peak = bal;
    const dd = peak - bal;
    if (dd > maxDd) maxDd = dd;
  }

  const meanNetR = !invalidRisk && rCount > 0 ? rSum / rCount : null;
  const passed = totalNet > 0 && (meanNetR === null ? false : meanNetR > 0);
  return {
    id,
    unit,
    delta,
    status: invalidRisk ? 'unknown' : passed ? 'pass' : 'fragile',
    tradeCount: base.length,
    netMoney: totalNet,
    meanNetR,
    maxRealizedDdMoney: maxDd,
    reasonCode: invalidRisk
      ? 'invalid_risk'
      : passed
      ? 'ok'
      : 'non_positive_after_stress',
  };
}

/**
 * Evaluate independent fixed-ledger commission & slippage stress scenarios per spec §5.4 (PL-19C).
 * Always starts from the base ledger (scenarios are never stacked on top of each other).
 */
export function evaluateCostStress(params: {
  trades: readonly CostStressTradeInput[];
  commissionPerLot: number;
  pipValuePerStdLot: number;
  concentration?: ConcentrationReport;
}): CostStressReport {
  const { trades, commissionPerLot, pipValuePerStdLot, concentration } = params;
  const seen = new Set<string>();
  const base: CostStressTradeInput[] = [];
  for (const t of trades) {
    if (!t.isClosed || !Number.isFinite(t.netMoney)) continue;
    if (seen.has(t.opportunityKey)) continue;
    seen.add(t.opportunityKey);
    base.push(t);
  }

  const validComm = Number.isFinite(commissionPerLot) && commissionPerLot >= 0;
  const validPip = Number.isFinite(pipValuePerStdLot) && pipValuePerStdLot > 0;

  const commPlus1 = runIndependentCostScenario({
    id: 'comm_plus_1',
    unit: 'USD_PER_LOT',
    delta: 1,
    base,
    extraCostFn: (t) => 1 * t.appliedLot,
  });
  const commPlus25Pct = runIndependentCostScenario({
    id: 'comm_plus_25pct',
    unit: 'PCT_COMMISSION',
    delta: 25,
    base,
    extraCostFn: (t) => (validComm ? commissionPerLot * 0.25 * t.appliedLot : null),
  });
  const commPlus50Pct = runIndependentCostScenario({
    id: 'comm_plus_50pct',
    unit: 'PCT_COMMISSION',
    delta: 50,
    base,
    extraCostFn: (t) => (validComm ? commissionPerLot * 0.5 * t.appliedLot : null),
  });
  const slippageHalfPip = runIndependentCostScenario({
    id: 'slippage_0_5_pip',
    unit: 'PIPS_ROUND_TRIP',
    delta: 0.5,
    base,
    extraCostFn: (t) => (validPip ? 0.5 * pipValuePerStdLot * t.appliedLot : null),
  });

  const stressRs: number[] = [];
  for (const sc of [commPlus1, commPlus25Pct, commPlus50Pct, slippageHalfPip]) {
    if (sc.meanNetR !== null && Number.isFinite(sc.meanNetR)) stressRs.push(sc.meanNetR);
  }
  if (concentration) {
    for (const cSc of [
      concentration.dropTop1,
      concentration.dropTop3,
      concentration.dropBestMonth,
    ]) {
      if (cSc.remainingMeanNetR !== null && Number.isFinite(cSc.remainingMeanNetR)) {
        stressRs.push(cSc.remainingMeanNetR);
      }
    }
  }

  const worstStressMeanNetR = stressRs.length > 0 ? Math.min(...stressRs) : null;
  const costPass = [commPlus1, commPlus25Pct, commPlus50Pct, slippageHalfPip].every(
    (s) => s.status === 'pass'
  );
  const concPass = concentration
    ? concentration.dropTop1.status === 'pass' &&
      concentration.dropTop3.status === 'pass' &&
      concentration.dropBestMonth.status === 'pass'
    : true;

  return {
    commPlus1,
    commPlus25Pct,
    commPlus50Pct,
    slippageHalfPip,
    worstStressMeanNetR,
    allApplicablePass: costPass && concPass,
  };
}
