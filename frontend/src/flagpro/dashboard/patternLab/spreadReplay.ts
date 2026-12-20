export interface SpreadReplayTradeRow {
  readonly opportunityKey: string;
  readonly entryTimeMs: number;
  readonly ownerExecutionKey: string;
  readonly netMoney: number;
  readonly riskMoney: number;
}

export interface SpreadReplayScenarioSummary {
  readonly multiplier: number;
  readonly tradeCount: number;
  readonly netMoney: number;
  readonly trades: readonly SpreadReplayTradeRow[];
}

export interface SpreadReplayStressResult {
  readonly status: 'ok' | 'invalid_baseline' | 'incomplete_data';
  readonly baselineMatched: boolean;
  readonly mismatchReason: string | null;
  readonly baseline: SpreadReplayScenarioSummary | null;
  readonly plus25: SpreadReplayScenarioSummary | null;
  readonly plus50: SpreadReplayScenarioSummary | null;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortRows(rows: readonly SpreadReplayTradeRow[]): SpreadReplayTradeRow[] {
  return [...rows].sort(
    (a, b) => a.entryTimeMs - b.entryTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey)
  );
}

function summarize(
  multiplier: number,
  rows: readonly SpreadReplayTradeRow[]
): SpreadReplayScenarioSummary {
  return {
    multiplier,
    tradeCount: rows.length,
    netMoney: rows.reduce((s, r) => s + r.netMoney, 0),
    trades: rows,
  };
}

/**
 * Ephemeral exact spread replay stress test (+25% and +50% spread) with mandatory baseline parity check (PL-30).
 * Never persists any run to backend storage. Aborts before running +25%/+50% if baseline does not match identically.
 */
export function runSpreadReplayStress(params: {
  expectedBaseline: readonly SpreadReplayTradeRow[];
  replayFn: (spreadMultiplier: number) => readonly SpreadReplayTradeRow[] | null;
}): SpreadReplayStressResult {
  const { expectedBaseline, replayFn } = params;
  const baseRun = replayFn(1);
  if (baseRun === null) {
    return {
      status: 'incomplete_data',
      baselineMatched: false,
      mismatchReason: 'baseline_replay_unavailable',
      baseline: null,
      plus25: null,
      plus50: null,
    };
  }

  const exp = sortRows(expectedBaseline);
  const act = sortRows(baseRun);
  if (exp.length !== act.length) {
    return {
      status: 'invalid_baseline',
      baselineMatched: false,
      mismatchReason: `count_mismatch:${exp.length}!=${act.length}`,
      baseline: summarize(1, act),
      plus25: null,
      plus50: null,
    };
  }
  for (let i = 0; i < exp.length; i += 1) {
    const e = exp[i];
    const a = act[i];
    if (
      e.opportunityKey !== a.opportunityKey ||
      e.entryTimeMs !== a.entryTimeMs ||
      e.ownerExecutionKey !== a.ownerExecutionKey ||
      Math.abs(e.netMoney - a.netMoney) > 1e-6 ||
      Math.abs(e.riskMoney - a.riskMoney) > 1e-6
    ) {
      return {
        status: 'invalid_baseline',
        baselineMatched: false,
        mismatchReason: `row_mismatch:${e.opportunityKey}`,
        baseline: summarize(1, act),
        plus25: null,
        plus50: null,
      };
    }
  }

  const r25 = replayFn(1.25);
  const r50 = replayFn(1.5);
  if (r25 === null || r50 === null) {
    return {
      status: 'incomplete_data',
      baselineMatched: true,
      mismatchReason: 'stress_replay_unavailable',
      baseline: summarize(1, act),
      plus25: r25 ? summarize(1.25, sortRows(r25)) : null,
      plus50: r50 ? summarize(1.5, sortRows(r50)) : null,
    };
  }

  return {
    status: 'ok',
    baselineMatched: true,
    mismatchReason: null,
    baseline: summarize(1, act),
    plus25: summarize(1.25, sortRows(r25)),
    plus50: summarize(1.5, sortRows(r50)),
  };
}
