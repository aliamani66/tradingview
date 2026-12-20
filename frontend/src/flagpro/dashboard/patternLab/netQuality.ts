export type ProfitFactorKind = 'finite' | 'no_loss' | 'flat' | 'no_trades';

export interface NetTradeInput {
  netMoney: number;
  riskMoney: number;
  isClosed: boolean;
  entryTimeMs: number;
}

export interface NetQualitySummary {
  closedCount: number;
  invalidRiskCount: number;
  grossProfit: number;
  grossLossAbs: number;
  netMoney: number;
  h1NetMoney: number;
  h2NetMoney: number;
  h1MeanNetR: number | null;
  h2MeanNetR: number | null;
  meanNetR: number | null;
  pfKind: ProfitFactorKind;
  /** Exact finite PF ratio (null for no_loss, flat, or no_trades — never Infinity/NaN). */
  pfValue: number | null;
  passesPf: boolean;
  passesNetPositive: boolean;
  passesBothHalves: boolean;
  reasonCode:
    | 'ok'
    | 'no_trades'
    | 'invalid_risk'
    | 'non_positive_net'
    | 'non_positive_mean_r'
    | 'pf_below_min'
    | 'negative_half';
}

function toCents(amount: number): bigint {
  return BigInt(Math.round(amount * 100));
}

/**
 * Exact cent-integer profit-factor and net-R summary per spec §5.1 (PL-17A).
 * Compares `den * grossProfitCents >= num * grossLossAbsCents` with BigInt cross-multiplication
 * so rounded KPIs (e.g. 1.096 rounded to 1.10) NEVER sneak past the threshold.
 */
export function summarizeNet(
  trades: readonly NetTradeInput[],
  opts: {
    midMs: number;
    minPfRatio?: readonly [number, number];
  }
): NetQualitySummary {
  const [num, den] = opts.minPfRatio ?? [11, 10];
  const closed = trades.filter((t) => t.isClosed);
  if (closed.length === 0) {
    return {
      closedCount: 0,
      invalidRiskCount: 0,
      grossProfit: 0,
      grossLossAbs: 0,
      netMoney: 0,
      h1NetMoney: 0,
      h2NetMoney: 0,
      h1MeanNetR: null,
      h2MeanNetR: null,
      meanNetR: null,
      pfKind: 'no_trades',
      pfValue: null,
      passesPf: false,
      passesNetPositive: false,
      passesBothHalves: false,
      reasonCode: 'no_trades',
    };
  }

  let grossProfitCents = 0n;
  let grossLossAbsCents = 0n;
  let h1NetCents = 0n;
  let h2NetCents = 0n;
  let rSum = 0;
  let rCount = 0;
  let h1RSum = 0;
  let h1RCount = 0;
  let h2RSum = 0;
  let h2RCount = 0;
  let invalidRiskCount = 0;

  for (const t of closed) {
    if (!Number.isFinite(t.netMoney)) continue;
    const cents = toCents(t.netMoney);
    if (cents > 0n) grossProfitCents += cents;
    else if (cents < 0n) grossLossAbsCents += -cents;

    if (t.entryTimeMs < opts.midMs) h1NetCents += cents;
    else h2NetCents += cents;

    if (typeof t.riskMoney === 'number' && Number.isFinite(t.riskMoney) && t.riskMoney > 0) {
      const nr = t.netMoney / t.riskMoney;
      if (Number.isFinite(nr)) {
        rSum += nr;
        rCount += 1;
        if (t.entryTimeMs < opts.midMs) {
          h1RSum += nr;
          h1RCount += 1;
        } else {
          h2RSum += nr;
          h2RCount += 1;
        }
      } else {
        invalidRiskCount += 1;
      }
    } else {
      invalidRiskCount += 1;
    }
  }

  const netCents = grossProfitCents - grossLossAbsCents;
  const grossProfit = Number(grossProfitCents) / 100;
  const grossLossAbs = Number(grossLossAbsCents) / 100;
  const netMoney = Number(netCents) / 100;
  const h1NetMoney = Number(h1NetCents) / 100;
  const h2NetMoney = Number(h2NetCents) / 100;
  const meanNetR = rCount > 0 ? rSum / rCount : null;
  const h1MeanNetR = h1RCount > 0 ? h1RSum / h1RCount : null;
  const h2MeanNetR = h2RCount > 0 ? h2RSum / h2RCount : null;

  let pfKind: ProfitFactorKind;
  let pfValue: number | null;
  let passesPf: boolean;

  if (grossProfitCents === 0n && grossLossAbsCents === 0n) {
    pfKind = 'flat';
    pfValue = null;
    passesPf = false;
  } else if (grossLossAbsCents === 0n && grossProfitCents > 0n) {
    pfKind = 'no_loss';
    pfValue = null;
    passesPf = true;
  } else {
    pfKind = 'finite';
    pfValue = grossProfit / grossLossAbs;
    passesPf =
      BigInt(den) * grossProfitCents >= BigInt(num) * grossLossAbsCents;
  }

  const passesNetPositive = netCents > 0n;
  const passesBothHalves =
    h1NetCents > 0n &&
    h2NetCents > 0n &&
    h1MeanNetR !== null &&
    h1MeanNetR > 0 &&
    h2MeanNetR !== null &&
    h2MeanNetR > 0;

  let reasonCode: NetQualitySummary['reasonCode'] = 'ok';
  if (invalidRiskCount > 0 || meanNetR === null) reasonCode = 'invalid_risk';
  else if (!passesNetPositive) reasonCode = 'non_positive_net';
  else if (!(meanNetR > 0)) reasonCode = 'non_positive_mean_r';
  else if (!passesPf) reasonCode = 'pf_below_min';
  else if (!passesBothHalves) reasonCode = 'negative_half';

  return {
    closedCount: closed.length,
    invalidRiskCount,
    grossProfit,
    grossLossAbs,
    netMoney,
    h1NetMoney,
    h2NetMoney,
    h1MeanNetR,
    h2MeanNetR,
    meanNetR,
    pfKind,
    pfValue,
    passesPf,
    passesNetPositive,
    passesBothHalves,
    reasonCode,
  };
}
