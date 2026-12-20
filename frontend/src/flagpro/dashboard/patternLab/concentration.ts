export interface ConcentrationTradeInput {
  readonly opportunityKey: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly netMoney: number;
  readonly riskMoney: number;
}

export type ConcentrationScenarioStatus = 'pass' | 'fragile' | 'unknown';

export interface ConcentrationScenarioResult {
  readonly id: 'drop_top_1' | 'drop_top_3' | 'drop_best_month';
  readonly status: ConcentrationScenarioStatus;
  readonly baseNetMoney: number;
  readonly remainingNetMoney: number | null;
  readonly remainingMeanNetR: number | null;
  readonly remainingCount: number;
  readonly removedIds: readonly string[];
  readonly bestMonthKey?: string | null;
  readonly reasonCode:
    | 'ok'
    | 'no_base_trades'
    | 'empty_after_removal'
    | 'non_positive_after_removal'
    | 'less_than_two_active_months'
    | 'no_positive_month';
}

export interface ConcentrationReport {
  readonly baseCount: number;
  readonly baseNetMoney: number;
  readonly dropTop1: ConcentrationScenarioResult;
  readonly dropTop3: ConcentrationScenarioResult;
  readonly dropBestMonth: ConcentrationScenarioResult;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function utcExitMonthKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function summarizeRemaining(
  remaining: readonly ConcentrationTradeInput[]
): { netMoney: number; meanNetR: number | null } {
  let net = 0;
  let rSum = 0;
  let rCount = 0;
  for (const t of remaining) {
    net += t.netMoney;
    if (Number.isFinite(t.riskMoney) && t.riskMoney > 0) {
      const nr = t.netMoney / t.riskMoney;
      if (Number.isFinite(nr)) {
        rSum += nr;
        rCount += 1;
      }
    }
  }
  return { netMoney: net, meanNetR: rCount > 0 ? rSum / rCount : null };
}

function evalDropTopK(
  id: 'drop_top_1' | 'drop_top_3',
  base: readonly ConcentrationTradeInput[],
  baseNetMoney: number,
  k: number
): ConcentrationScenarioResult {
  if (base.length === 0) {
    return {
      id,
      status: 'unknown',
      baseNetMoney: 0,
      remainingNetMoney: null,
      remainingMeanNetR: null,
      remainingCount: 0,
      removedIds: [],
      reasonCode: 'no_base_trades',
    };
  }

  // Only positive winners are candidates; tie-break by entryTimeMs ASC then opportunityKey ASC
  const positiveSorted = base
    .filter((t) => t.netMoney > 0)
    .sort(
      (a, b) =>
        b.netMoney - a.netMoney ||
        a.entryTimeMs - b.entryTimeMs ||
        codePointCompare(a.opportunityKey, b.opportunityKey)
    );
  const removed = positiveSorted.slice(0, k);
  const removedSet = new Set(removed.map((t) => t.opportunityKey));
  const remaining = base.filter((t) => !removedSet.has(t.opportunityKey));

  if (remaining.length === 0) {
    return {
      id,
      status: 'fragile',
      baseNetMoney,
      remainingNetMoney: 0,
      remainingMeanNetR: null,
      remainingCount: 0,
      removedIds: removed.map((t) => t.opportunityKey),
      reasonCode: 'empty_after_removal',
    };
  }

  const stats = summarizeRemaining(remaining);
  const passed = stats.netMoney > 0 && (stats.meanNetR === null || stats.meanNetR > 0);
  return {
    id,
    status: passed ? 'pass' : 'fragile',
    baseNetMoney,
    remainingNetMoney: stats.netMoney,
    remainingMeanNetR: stats.meanNetR,
    remainingCount: remaining.length,
    removedIds: removed.map((t) => t.opportunityKey),
    reasonCode: passed ? 'ok' : 'non_positive_after_removal',
  };
}

/**
 * Measure profit concentration across three independent views from one closed unique base ledger (PL-19B):
 * drop top 1 win, drop top 3 positive wins, and drop best positive UTC exit month. Never mutates input.
 */
export function measureConcentration(
  trades: readonly ConcentrationTradeInput[]
): ConcentrationReport {
  const seen = new Set<string>();
  const base: ConcentrationTradeInput[] = [];
  let baseNetMoney = 0;

  for (const t of trades) {
    if (!t.isClosed) continue;
    if (!Number.isFinite(t.netMoney)) continue;
    if (seen.has(t.opportunityKey)) continue;
    seen.add(t.opportunityKey);
    base.push(t);
    baseNetMoney += t.netMoney;
  }

  const dropTop1 = evalDropTopK('drop_top_1', base, baseNetMoney, 1);
  const dropTop3 = evalDropTopK('drop_top_3', base, baseNetMoney, 3);

  // Group strictly by UTC exit month
  const byMonth = new Map<string, { net: number; items: ConcentrationTradeInput[] }>();
  for (const t of base) {
    const mk = utcExitMonthKey(t.exitTimeMs);
    let bucket = byMonth.get(mk);
    if (!bucket) {
      bucket = { net: 0, items: [] };
      byMonth.set(mk, bucket);
    }
    bucket.net += t.netMoney;
    bucket.items.push(t);
  }

  let dropBestMonth: ConcentrationScenarioResult;
  if (base.length === 0) {
    dropBestMonth = {
      id: 'drop_best_month',
      status: 'unknown',
      baseNetMoney: 0,
      remainingNetMoney: null,
      remainingMeanNetR: null,
      remainingCount: 0,
      removedIds: [],
      bestMonthKey: null,
      reasonCode: 'no_base_trades',
    };
  } else if (byMonth.size < 2) {
    dropBestMonth = {
      id: 'drop_best_month',
      status: 'unknown',
      baseNetMoney,
      remainingNetMoney: null,
      remainingMeanNetR: null,
      remainingCount: base.length,
      removedIds: [],
      bestMonthKey: null,
      reasonCode: 'less_than_two_active_months',
    };
  } else {
    const positiveMonths = Array.from(byMonth.entries())
      .filter(([, v]) => v.net > 0)
      .sort((a, b) => b[1].net - a[1].net || codePointCompare(a[0], b[0]));

    if (positiveMonths.length === 0) {
      dropBestMonth = {
        id: 'drop_best_month',
        status: 'fragile',
        baseNetMoney,
        remainingNetMoney: baseNetMoney,
        remainingMeanNetR: summarizeRemaining(base).meanNetR,
        remainingCount: base.length,
        removedIds: [],
        bestMonthKey: null,
        reasonCode: 'no_positive_month',
      };
    } else {
      const [bestKey, bestBucket] = positiveMonths[0];
      const removedIds = bestBucket.items
        .map((t) => t.opportunityKey)
        .sort(codePointCompare);
      const removedSet = new Set(removedIds);
      const remaining = base.filter((t) => !removedSet.has(t.opportunityKey));
      const stats = summarizeRemaining(remaining);
      const passed =
        remaining.length > 0 &&
        stats.netMoney > 0 &&
        (stats.meanNetR === null || stats.meanNetR > 0);
      dropBestMonth = {
        id: 'drop_best_month',
        status: passed ? 'pass' : 'fragile',
        baseNetMoney,
        remainingNetMoney: stats.netMoney,
        remainingMeanNetR: stats.meanNetR,
        remainingCount: remaining.length,
        removedIds,
        bestMonthKey: bestKey,
        reasonCode:
          remaining.length === 0
            ? 'empty_after_removal'
            : passed
            ? 'ok'
            : 'non_positive_after_removal',
      };
    }
  }

  return {
    baseCount: base.length,
    baseNetMoney,
    dropTop1,
    dropTop3,
    dropBestMonth,
  };
}
