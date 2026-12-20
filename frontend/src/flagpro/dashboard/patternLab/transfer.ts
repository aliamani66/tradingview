import { assignEventFamily, type NodeFamily } from '../../engine/patternEligibility';
import { bootstrapWeeklyMeanR } from './confidence';

export interface TransferTradeRecord {
  readonly opportunityKey: string;
  readonly ownerExecutionKey: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly riskMoney: number;
  readonly netMoney: number;
  readonly netR: number | null;
  readonly families: readonly string[];
}

export interface TransferFamilyRunInput {
  readonly excludedFamily: NodeFamily;
  readonly hasCandidate: boolean;
  readonly trades: readonly TransferTradeRecord[];
}

export interface TransferFamilyRow {
  readonly excludedFamily: NodeFamily;
  readonly status: 'not_testable' | 'insufficient' | 'positive' | 'non_positive';
  readonly uniqueAssignedCount: number;
  readonly netMoney: number;
  readonly meanNetR: number | null;
}

export interface FamilyTransferSummary {
  readonly familyRows: readonly TransferFamilyRow[];
  readonly sufficientFamiliesCount: number;
  readonly passedMinimumFamilies: boolean;
  readonly mixedConflict: boolean;
  readonly allSufficientNegative: boolean;
  readonly uniqueCount: number;
  readonly uniqueNetMoney: number;
  readonly uniqueMeanNetR: number | null;
  readonly uniqueActiveWeeks: number;
  readonly uniqueCi95Low: number | null;
}

/**
 * Evaluate out-of-family transfer across leave-one-family-out runs (PL-28).
 * - Multi-role nodes are assigned ONCE under spec §4 priority (`LS, RS, DP, Mouth, Origin, Swap, Flag`).
 * - Runs with no candidate are tagged `'not_testable'` (never counted as financial loss).
 * - Flags `mixedConflict` whenever >= 2 sufficient families exist and both positive and non-positive meanNetR appear.
 */
export function evaluateFamilyTransfer(params: {
  runs: readonly TransferFamilyRunInput[];
  seed?: number;
  minFamilyTrades?: number;
  minFamilies?: number;
  minWeeks?: number;
}): FamilyTransferSummary {
  const seed = params.seed ?? 7;
  const minFamilyTrades = params.minFamilyTrades ?? 10;
  const minFamilies = params.minFamilies ?? 2;
  const minWeeks = params.minWeeks ?? 8;

  const uniqueByOpp = new Map<string, TransferTradeRecord>();
  const familyRows: TransferFamilyRow[] = [];

  for (const run of params.runs) {
    if (!run.hasCandidate) {
      familyRows.push({
        excludedFamily: run.excludedFamily,
        status: 'not_testable',
        uniqueAssignedCount: 0,
        netMoney: 0,
        meanNetR: null,
      });
      continue;
    }

    // Filter strictly to closed trades assigned to this run's excludedFamily under §4 priority
    const seen = new Set<string>();
    const assigned: TransferTradeRecord[] = [];
    for (const tr of run.trades) {
      if (!tr.isClosed || seen.has(tr.opportunityKey)) continue;
      seen.add(tr.opportunityKey);
      const assignedFam = assignEventFamily(tr.families);
      if (assignedFam !== run.excludedFamily) continue;
      assigned.push(tr);
      if (!uniqueByOpp.has(tr.opportunityKey)) uniqueByOpp.set(tr.opportunityKey, tr);
    }

    const netMoney = assigned.reduce((s, t) => s + t.netMoney, 0);
    const rVals = assigned
      .map((t) => t.netR)
      .filter((r): r is number => r !== null && Number.isFinite(r));
    const meanNetR = rVals.length > 0 ? rVals.reduce((s, r) => s + r, 0) / rVals.length : null;

    let status: TransferFamilyRow['status'];
    if (assigned.length < minFamilyTrades || meanNetR === null) {
      status = 'insufficient';
    } else if (meanNetR > 0) {
      status = 'positive';
    } else {
      status = 'non_positive';
    }

    familyRows.push({
      excludedFamily: run.excludedFamily,
      status,
      uniqueAssignedCount: assigned.length,
      netMoney,
      meanNetR,
    });
  }

  const sufficient = familyRows.filter(
    (r) => r.status === 'positive' || r.status === 'non_positive'
  );
  const posCount = sufficient.filter((r) => r.status === 'positive').length;
  const nonPosCount = sufficient.filter((r) => r.status === 'non_positive').length;

  const uniqueTrades = Array.from(uniqueByOpp.values());
  const uniqueNetMoney = uniqueTrades.reduce((s, t) => s + t.netMoney, 0);
  const uniqueRVals = uniqueTrades
    .map((t) => t.netR)
    .filter((r): r is number => r !== null && Number.isFinite(r));
  const uniqueMeanNetR =
    uniqueRVals.length > 0 ? uniqueRVals.reduce((s, r) => s + r, 0) / uniqueRVals.length : null;

  const ci = bootstrapWeeklyMeanR(uniqueTrades, {
    seed,
    iterations: 2000,
    minWeeks,
  });

  return {
    familyRows,
    sufficientFamiliesCount: sufficient.length,
    passedMinimumFamilies: sufficient.length >= minFamilies && ci.activeWeeks >= minWeeks,
    mixedConflict: posCount > 0 && nonPosCount > 0,
    allSufficientNegative: sufficient.length >= minFamilies && posCount === 0,
    uniqueCount: uniqueTrades.length,
    uniqueNetMoney,
    uniqueMeanNetR,
    uniqueActiveWeeks: ci.activeWeeks,
    uniqueCi95Low: ci.ci95Low,
  };
}
