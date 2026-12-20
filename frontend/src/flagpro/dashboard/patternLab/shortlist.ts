import { compareRuleSimplicity, type PatternRuleScope, type PatternRuleV1 } from '../../engine/patternRule';
import type { SimulatedTradeSetup, StopLossMode } from '../../types';
import type { ModelOutcomeCell } from './outcomes';
import type { ResearchProfile } from './profile';
import {
  selectStableModel,
  type EvaluatedCellSummary,
  type StableModelSelectionResult,
} from './selectStableModel';

export interface SetupModelCandidateInput {
  readonly canonicalKey: string;
  readonly scope: PatternRuleScope;
  readonly rule: PatternRuleV1;
  readonly outcomes: readonly ModelOutcomeCell[];
  readonly windowStartMs: number;
  readonly effectiveEndMs: number;
  readonly allowedOpportunityKeysBySl?: ReadonlyMap<StopLossMode, ReadonlySet<string>>;
  readonly familiesByOpportunityKey?: ReadonlyMap<string, readonly string[]>;
  readonly eventKeyByOpportunityKey?: ReadonlyMap<string, string>;
  readonly setupsById?: ReadonlyMap<string, SimulatedTradeSetup>;
}

export interface ShortlistResult {
  readonly shortlist: readonly EvaluatedCellSummary[];
  readonly selections: readonly StableModelSelectionResult[];
  readonly droppedAfterLimit: readonly EvaluatedCellSummary[];
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Select at most ONE winning (SL x Exit) execution model per distinct `canonicalKey`,
 * then freeze up to `profile.shortlistLimit` (20) hypotheses ordered by CI95 low DESC,
 * weakest-half mean netR DESC, rule simplicity ASC, and `executionKey` ASC (spec §5.3).
 */
export function buildShortlist(params: {
  candidates: readonly SetupModelCandidateInput[];
  onProgress?: (fraction: number) => void;
  profile: ResearchProfile;
}): ShortlistResult {
  const { candidates, profile } = params;
  // Sort input candidates deterministically by canonicalKey so worker completion order has zero effect
  const sortedInputs = [...candidates].sort((a, b) =>
    codePointCompare(a.canonicalKey, b.canonicalKey)
  );
  const seenCanons = new Set<string>();
  const selections: StableModelSelectionResult[] = [];
  const winners: EvaluatedCellSummary[] = [];

  // Many rules share one discovery table. Index each distinct trade order once.
  // Keep the original iteration order for exact sums and retain duplicate rows.
  type Index = { reference: ModelOutcomeCell['trades']; positions: Map<string, number> | null };
  const indices = new Map<ModelOutcomeCell,Index>();
  const byStop = new Map<StopLossMode,Index>();
  function restrict(input: SetupModelCandidateInput) {
    const allowed = input.allowedOpportunityKeysBySl;
    if (!allowed) return input.outcomes;
    const slices = new Map<Index,number[]>();
    return input.outcomes.map(cell => {
      const keys = allowed.get(cell.slMode);
      if (!keys) return cell;
      const { trades } = cell;
      let index = indices.get(cell);
      if (!index) {
        const previous = byStop.get(cell.slMode);
        if (previous && previous.reference.length === trades.length &&
            trades.every((t,i) => t.opportunityKey === previous.reference[i].opportunityKey)) {
          index = previous;
        } else {
          const positions = new Map<string, number>();
          trades.forEach((t,i) => positions.set(t.opportunityKey,i));
          index = { reference: trades, positions: positions.size === trades.length ? positions : null };
          byStop.set(cell.slMode,index);
        }
        indices.set(cell,index);
      }
      if (!index.positions || keys.size > trades.length / 2)
        return {...cell,trades:trades.filter(t=>keys.has(t.opportunityKey))};
      let slice = slices.get(index);
      if (!slice) {
        slice = [];
        for (const key of keys) {
          const pos = index.positions.get(key);
          if (pos !== undefined) slice.push(pos);
        }
        slice.sort((a,b)=>a-b);
        slices.set(index,slice);
      }
      return {...cell,trades:slice.map(i=>trades[i])};
    });
  }
  for (const [i, input] of sortedInputs.entries()) {
    params.onProgress?.(i / sortedInputs.length);
    if (seenCanons.has(input.canonicalKey)) continue;
    seenCanons.add(input.canonicalKey);
    const sel = selectStableModel({ ...input, profile, outcomes: restrict(input), allowedOpportunityKeysBySl: undefined });
    selections.push(sel);
    if (sel.winner) winners.push(sel.winner);
  }

  winners.sort((a, b) => {
    if (a.ci95Low! !== b.ci95Low!) return b.ci95Low! - a.ci95Low!;
    if (a.weakHalfMeanNetR! !== b.weakHalfMeanNetR!) {
      return b.weakHalfMeanNetR! - a.weakHalfMeanNetR!;
    }
    const simp = compareRuleSimplicity(a.rule, b.rule);
    if (simp !== 0) return simp;
    return codePointCompare(a.executionKey, b.executionKey);
  });

  const limit = profile.shortlistLimit;
  return {
    shortlist: winners.slice(0, limit),
    selections,
    droppedAfterLimit: winners.slice(limit),
  };
}

export { selectStableModel, type EvaluatedCellSummary, type StableModelSelectionResult };
