export interface ContrastRow {
  readonly opportunityKey: string;
  readonly tfTag: string;
  readonly isBuy: boolean;
  readonly entryTimeMs: number;
  readonly isClosed: boolean;
  readonly netMoney: number;
  readonly riskMoney: number;
  readonly netR: number | null;
  readonly axes: Readonly<Record<string, string | null | undefined>>;
}

export interface ConditionContrastResult {
  readonly testedAxis: string;
  readonly treatedValue: string;
  readonly status: 'descriptive' | 'unknown';
  readonly treatedCount: number;
  readonly controlCount: number;
  readonly sharedStrataCount: number;
  readonly unmatchedTreatedCount: number;
  readonly unmatchedTreatedShare: number;
  readonly meanNetRDiff: number | null;
  readonly treatedMeanNetR: number | null;
  readonly controlMeanNetR: number | null;
  readonly controlOpportunityKeys: readonly string[];
}

export interface LedgerSnapshot {
  readonly netMoney: number;
  readonly tradeCount: number;
  readonly maxDdMoney: number;
}

export interface LedgerDelta {
  readonly netMoneyDiff: number;
  readonly tradeCountDiff: number;
  readonly maxDdMoneyDiff: number;
}

function utcMonthKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function stratumKey(row: ContrastRow, testedAxis: string): string {
  const parts: string[] = [];
  if (testedAxis !== 'tfTag' && testedAxis !== 'tf') parts.push(`tf:${row.tfTag}`);
  if (testedAxis !== 'side' && testedAxis !== 'direction') parts.push(`side:${row.isBuy ? 'buy' : 'sell'}`);
  if (testedAxis !== 'month') parts.push(`m:${utcMonthKey(row.entryTimeMs)}`);
  return parts.join('|');
}

/**
 * Stratified descriptive contrast comparing opportunities satisfying `testedAxis === treatedValue`
 * against distinct control opportunities in matching (tfTag, side, UTC month) strata,
 * omitting the tested axis itself from stratification. Never includes treated members in control.
 */
export function buildConditionContrast(params: {
  rows: readonly ContrastRow[];
  testedAxis: string;
  treatedValue: string;
}): ConditionContrastResult {
  const { rows, testedAxis, treatedValue } = params;
  const strata = new Map<
    string,
    { treated: ContrastRow[]; control: ContrastRow[] }
  >();
  const seen = new Set<string>();
  const treatedKeys = new Set<string>();
  const controlKeys: string[] = [];

  for (const row of rows) {
    if (!row.isClosed) continue;
    if (seen.has(row.opportunityKey)) continue;
    if (row.netR === null || !Number.isFinite(row.netR)) continue;
    const axisVal = row.axes[testedAxis];
    // Missing/unknown data is NOT the same as lacking the condition
    if (axisVal === undefined || axisVal === null || axisVal === 'unknown') continue;

    seen.add(row.opportunityKey);
    const key = stratumKey(row, testedAxis);
    let bucket = strata.get(key);
    if (!bucket) {
      bucket = { treated: [], control: [] };
      strata.set(key, bucket);
    }
    if (axisVal === treatedValue) {
      bucket.treated.push(row);
      treatedKeys.add(row.opportunityKey);
    } else {
      bucket.control.push(row);
    }
  }

  let totalTreated = 0;
  let totalControl = 0;
  let matchedTreated = 0;
  let unmatchedTreated = 0;
  let sharedStrataCount = 0;
  let weightedDiffSum = 0;
  let weightedTreatedSum = 0;
  let weightedControlSum = 0;

  for (const bucket of strata.values()) {
    totalTreated += bucket.treated.length;
    if (bucket.treated.length === 0) continue;
    const cleanControl = bucket.control.filter((c) => !treatedKeys.has(c.opportunityKey));
    if (cleanControl.length === 0) {
      unmatchedTreated += bucket.treated.length;
      continue;
    }
    sharedStrataCount += 1;
    totalControl += cleanControl.length;
    for (const c of cleanControl) controlKeys.push(c.opportunityKey);

    const tMean = bucket.treated.reduce((s, r) => s + r.netR!, 0) / bucket.treated.length;
    const cMean = cleanControl.reduce((s, r) => s + r.netR!, 0) / cleanControl.length;
    const w = bucket.treated.length;
    matchedTreated += w;
    weightedDiffSum += w * (tMean - cMean);
    weightedTreatedSum += w * tMean;
    weightedControlSum += w * cMean;
  }

  controlKeys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (sharedStrataCount === 0 || matchedTreated === 0) {
    return {
      testedAxis,
      treatedValue,
      status: 'unknown',
      treatedCount: totalTreated,
      controlCount: 0,
      sharedStrataCount: 0,
      unmatchedTreatedCount: unmatchedTreated,
      unmatchedTreatedShare: totalTreated > 0 ? unmatchedTreated / totalTreated : 0,
      meanNetRDiff: null,
      treatedMeanNetR: null,
      controlMeanNetR: null,
      controlOpportunityKeys: [],
    };
  }

  return {
    testedAxis,
    treatedValue,
    status: 'descriptive',
    treatedCount: totalTreated,
    controlCount: totalControl,
    sharedStrataCount,
    unmatchedTreatedCount: unmatchedTreated,
    unmatchedTreatedShare: totalTreated > 0 ? unmatchedTreated / totalTreated : 0,
    meanNetRDiff: weightedDiffSum / matchedTreated,
    treatedMeanNetR: weightedTreatedSum / matchedTreated,
    controlMeanNetR: weightedControlSum / matchedTreated,
    controlOpportunityKeys: controlKeys,
  };
}

/**
 * Pure comparison helper between two independent portfolio ledgers (e.g. full rule vs rule with one condition removed).
 */
export function compareLedgerDeltas(
  withCondition: LedgerSnapshot,
  withoutCondition: LedgerSnapshot
): LedgerDelta {
  return {
    netMoneyDiff: withCondition.netMoney - withoutCondition.netMoney,
    tradeCountDiff: withCondition.tradeCount - withoutCondition.tradeCount,
    maxDdMoneyDiff: withCondition.maxDdMoney - withoutCondition.maxDdMoney,
  };
}
