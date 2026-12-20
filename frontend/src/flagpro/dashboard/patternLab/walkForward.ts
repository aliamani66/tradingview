import type { ExecutedTradeRecord } from './execute';
import type { RiskCapSpec } from './risk';

export interface WalkForwardStepInput {
  readonly stepId: string;
  readonly testStartMs: number;
  readonly testEndMs: number;
  readonly isComplete: boolean;
}

export interface WalkForwardStepSelection {
  readonly signature: string;
  readonly executionKeys: readonly string[];
}

export interface WalkForwardStepReport {
  readonly stepId: string;
  readonly testStartMs: number;
  readonly testEndMs: number;
  readonly isComplete: boolean;
  readonly basketSignature: string;
  readonly selectedExecutionKeys: readonly string[];
  readonly enteredCount: number;
  readonly rejectedCount: number;
  readonly settledCount: number;
}

export interface WalkForwardLedgerSummary {
  readonly closedTrades: readonly ExecutedTradeRecord[];
  readonly openAtEnd: readonly ExecutedTradeRecord[];
  readonly rejectedOpportunityKeys: readonly string[];
  readonly startingBalance: number;
  readonly finalBalance: number;
  readonly netMoney: number;
  readonly maxRealizedDdMoney: number;
  readonly settledCountByStep: Readonly<Record<string, number>>;
}

export interface WalkForwardResult {
  readonly completeStepsCount: number;
  readonly stepReports: readonly WalkForwardStepReport[];
  readonly completeLedger: WalkForwardLedgerSummary;
  readonly incompleteTailTrades: readonly ExecutedTradeRecord[];
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isValidCap(cap: RiskCapSpec | null | undefined): cap is RiskCapSpec {
  return Boolean(
    cap &&
      Number.isFinite(cap.value) &&
      cap.value > 0 &&
      (cap.unit === 'USD' || (cap.unit === 'PCT' && cap.value <= 100))
  );
}

/**
 * Anchored expanding walk-forward evaluation across disjoint `[T, U)` future steps (PL-27).
 * - Never subtracts purge margin inside `[T, U)`.
 * - Carries balance AND open positions/risk continuously across complete steps (even basket-less steps).
 * - Settles each trade EXACTLY ONCE at exit time using its entry-time model.
 * - Isolates any trailing incomplete remainder so it never mutates the complete-steps ledger.
 */
export function runWalkForward(params: {
  steps: readonly WalkForwardStepInput[];
  startingBalance: number;
  maxOpenRisk?: RiskCapSpec | null;
  maxEquityDd?: RiskCapSpec | null;
  selectBasketForStep: (step: WalkForwardStepInput) => WalkForwardStepSelection;
  executeStepTrades: (
    step: WalkForwardStepInput,
    selection: WalkForwardStepSelection
  ) => readonly ExecutedTradeRecord[];
}): WalkForwardResult {
  const {
    steps,
    startingBalance,
    maxOpenRisk,
    maxEquityDd,
    selectBasketForStep,
    executeStepTrades,
  } = params;

  const validOpenRisk = isValidCap(maxOpenRisk);
  void maxEquityDd;

  let balance = startingBalance;
  let peakBalance = startingBalance;
  let maxRealizedDdMoney = 0;
  let openRisk = 0;
  let completeStepsCount = 0;

  const activeOpen: ExecutedTradeRecord[] = [];
  const closedTrades: ExecutedTradeRecord[] = [];
  const rejectedOpportunityKeys: string[] = [];
  const stepReports: WalkForwardStepReport[] = [];
  const settledCountByStep: Record<string, number> = {};
  const incompleteTailTrades: ExecutedTradeRecord[] = [];

  const settleDue = (ts: number, inclusive: boolean, stepId: string): number => {
    const due: ExecutedTradeRecord[] = [];
    let write = 0;
    for (let i = 0; i < activeOpen.length; i += 1) {
      const pos = activeOpen[i];
      const cond =
        pos.isClosed &&
        pos.exitTimeMs > 0 &&
        (inclusive ? pos.exitTimeMs <= ts : pos.exitTimeMs < ts);
      if (cond) due.push(pos);
      else activeOpen[write++] = pos;
    }
    activeOpen.length = write;
    due.sort(
      (a, b) => a.exitTimeMs - b.exitTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey)
    );
    for (const pos of due) {
      openRisk -= pos.riskMoney;
      balance += pos.netMoney;
      if (balance > peakBalance) peakBalance = balance;
      const dd = peakBalance - balance;
      if (dd > maxRealizedDdMoney) maxRealizedDdMoney = dd;
      closedTrades.push(pos);
      settledCountByStep[stepId] = (settledCountByStep[stepId] ?? 0) + 1;
    }
    if (openRisk < 1e-12) openRisk = 0;
    return due.length;
  };

  const orderedSteps = [...steps].sort((a, b) => a.testStartMs - b.testStartMs);

  for (const step of orderedSteps) {
    if (!step.isComplete) {
      // Keep incomplete trailing remainder isolated from complete-steps ledger & stats
      const sel = selectBasketForStep(step);
      const tail = executeStepTrades(step, sel);
      for (const tr of tail) incompleteTailTrades.push(tr);
      stepReports.push({
        stepId: step.stepId,
        testStartMs: step.testStartMs,
        testEndMs: step.testEndMs,
        isComplete: false,
        basketSignature: sel.signature,
        selectedExecutionKeys: sel.executionKeys,
        enteredCount: 0,
        rejectedCount: 0,
        settledCount: 0,
      });
      continue;
    }

    completeStepsCount += 1;
    settledCountByStep[step.stepId] = 0;

    // 1. Settle any carried-over trades that exited before this step begins
    let stepSettled = settleDue(step.testStartMs, false, step.stepId);

    // 2. Select frozen basket for this step from past-only data
    const selection = selectBasketForStep(step);
    const candidates =
      selection.executionKeys.length > 0
        ? [...executeStepTrades(step, selection)]
            .filter((t) => t.entryTimeMs >= step.testStartMs && t.entryTimeMs < step.testEndMs)
            .sort(
              (a, b) =>
                a.entryTimeMs - b.entryTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey)
            )
        : [];

    let enteredCount = 0;
    let rejectedCount = 0;
    let idx = 0;
    while (idx < candidates.length) {
      const groupTime = candidates[idx].entryTimeMs;
      stepSettled += settleDue(groupTime, false, step.stepId);
      const limit = validOpenRisk
        ? maxOpenRisk!.unit === 'USD'
          ? maxOpenRisk!.value
          : (balance * maxOpenRisk!.value) / 100
        : Number.POSITIVE_INFINITY;

      let end = idx;
      while (end < candidates.length && candidates[end].entryTimeMs === groupTime) end += 1;

      for (let j = idx; j < end; j += 1) {
        const tr = candidates[j];
        if (balance <= 0 || openRisk + tr.riskMoney > limit + 1e-12) {
          rejectedOpportunityKeys.push(tr.opportunityKey);
          rejectedCount += 1;
          continue;
        }
        activeOpen.push(tr);
        openRisk += tr.riskMoney;
        enteredCount += 1;
      }

      stepSettled += settleDue(groupTime, true, step.stepId);
      idx = end;
    }

    // 3. Settle trades exiting strictly before step.testEndMs (carried positions remain open otherwise!)
    stepSettled += settleDue(step.testEndMs, false, step.stepId);

    stepReports.push({
      stepId: step.stepId,
      testStartMs: step.testStartMs,
      testEndMs: step.testEndMs,
      isComplete: true,
      basketSignature: selection.signature,
      selectedExecutionKeys: selection.executionKeys,
      enteredCount,
      rejectedCount,
      settledCount: stepSettled,
    });
  }

  return {
    completeStepsCount,
    stepReports,
    completeLedger: {
      closedTrades,
      openAtEnd: [...activeOpen],
      rejectedOpportunityKeys,
      startingBalance,
      finalBalance: balance,
      netMoney: balance - startingBalance,
      maxRealizedDdMoney,
      settledCountByStep,
    },
    incompleteTailTrades,
  };
}
