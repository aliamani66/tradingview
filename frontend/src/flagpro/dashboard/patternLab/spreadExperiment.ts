import type { BacktestRunSpec } from '../../backtest/runSettings';
import type { FrozenRuleEntry } from './execute';
import { replayRules, type ResearchInput } from './research';
import { resolveEligibleSlModesAtEntry } from '../../engine/patternEligibility';
import { sliceDatasetAsOf } from './split';
import { runSpreadReplayStress } from './spreadReplay';

export interface SpreadExperiment {
  input: ResearchInput;
  rules: readonly FrozenRuleEntry[];
  spec: BacktestRunSpec;
  candles: Float64Array;
}

export function compareSpread(input: ResearchInput, rules: readonly FrozenRuleEntry[],
  replay: (multiplier: number) => ResearchInput['rows'] | null) {
  function ledger(rows: ResearchInput['rows']) {
    const slice = sliceDatasetAsOf({
      rows, startMs: input.originMs, endMs: input.cutoffMs, purgeMs: 0, mode: 'discovery',
      eligibleSlMaskById: Object.fromEntries(rows.map(r => [r.id, resolveEligibleSlModesAtEntry(r, input.profile.money.minStopPips).eligibleSlModes]))
    });
    return replayRules({ ...input, rows: slice.rows }, rules).accepted.filter(t => t.isClosed);
  }
  const expectedBaseline = ledger(input.rows);
  return runSpreadReplayStress({
    expectedBaseline, replayFn(multiplier) {
      if (!expectedBaseline.length) return null;
      const rows = replay(multiplier);
      return rows ? ledger(rows) : null;
    }
  });
}
