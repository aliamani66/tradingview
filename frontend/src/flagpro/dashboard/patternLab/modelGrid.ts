import type { ExitStrategyModel } from '../analyticsEngine';
import { EXIT_STRATEGY_MODELS, PARTIAL_EXIT_CONFIGS } from '../../engine/exitModelEvaluator';
import { STOP_LOSS_MODES_ORDER, type StopLossMode } from '../../types';
import { summarizeNet, type ProfitFactorKind } from './netQuality';
import type { ModelOutcomeCell } from './outcomes';

export type ExitPeerStatus = 'applicable' | 'not_applicable';

export interface ModelGridCell {
  readonly netSummary?: ReturnType<typeof summarizeNet>;
  readonly canonicalKey: string;
  readonly executionKey: string;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
  readonly runnerR: number | null;
  readonly tp1Frac: number | null;
  readonly memberOpportunityKeys: readonly string[];
  readonly closedCount: number;
  readonly netMoney: number;
  readonly meanNetR: number | null;
  readonly pfKind: ProfitFactorKind;
  readonly pfValue: number | null;
  readonly missingModelCount: number;
  readonly exactMaxEquityDdMoney: number;
  readonly exactMaxEquityDdPct: number;
  readonly stopPeers: readonly string[];
  readonly exitPeers: readonly string[];
  readonly exitPeerStatus: ExitPeerStatus;
}

export interface ModelGrid {
  readonly canonicalKey: string;
  readonly cells: readonly ModelGridCell[];
  readonly byExecutionKey: ReadonlyMap<string, ModelGridCell>;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function buildExecutionKey(
  canonicalKey: string,
  slMode: StopLossMode,
  exitModel: ExitStrategyModel
): string {
  // Legacy identifiers predate the versioned semantic key.
  if(canonicalKey.startsWith('pr1:')) return `${canonicalKey}@@${slMode}::${exitModel}`;
  return `${canonicalKey}|${slMode}|${exitModel}`;
}

/**
 * Build the order-independent 4 x 9 (36-cell) model competition grid for one canonical pattern rule (PL-18A).
 * Derives runner targets from `PARTIAL_EXIT_CONFIGS` so TP5=6R and TP6=10R are never hardcoded.
 */
export function buildModelGrid(params: {
  canonicalKey: string;
  outcomes: readonly ModelOutcomeCell[];
  midMs: number;
  minPfRatio?: readonly [number, number];
  /** Optional opportunity filter restricting this rule's members (must preserve per-SL independence). */
  allowedOpportunityKeysBySl?: ReadonlyMap<StopLossMode, ReadonlySet<string>>;
}): ModelGrid {
  const { canonicalKey, outcomes, midMs, minPfRatio, allowedOpportunityKeysBySl } = params;
  const requiredExits = EXIT_STRATEGY_MODELS.map((m) => m.model);
  const outcomeMap = new Map<string, ModelOutcomeCell>();

  for (const cell of outcomes) {
    const k = `${cell.slMode}::${cell.exitModel}`;
    if (outcomeMap.has(k)) {
      throw new Error(`Duplicate model outcome pair in grid input: ${k}`);
    }
    outcomeMap.set(k, cell);
  }

  // Strictly verify all 36 required STOP_LOSS_MODES_ORDER x EXIT_STRATEGY_MODELS pairs exist
  const expectedPairs: Array<{ slMode: StopLossMode; exitModel: ExitStrategyModel }> = [];
  for (const slMode of STOP_LOSS_MODES_ORDER) {
    for (const exitModel of requiredExits) {
      const k = `${slMode}::${exitModel}`;
      if (!outcomeMap.has(k)) {
        throw new Error(`Incompatible profile: missing required model cell ${k} (expected all 36 pairs)`);
      }
      expectedPairs.push({ slMode, exitModel });
    }
  }

  // Collect ordered unique runnerR values for partial 2-stage exit models from authoritative configs
  const partialModels = requiredExits.filter((m) => PARTIAL_EXIT_CONFIGS[m] !== undefined);
  const runnerLevels = Array.from(
    new Set(partialModels.map((m) => PARTIAL_EXIT_CONFIGS[m]!.runnerR))
  ).sort((a, b) => a - b);

  const cells: ModelGridCell[] = [];
  for (const { slMode, exitModel } of expectedPairs) {
    const executionKey = buildExecutionKey(canonicalKey, slMode, exitModel);
    const outCell = outcomeMap.get(`${slMode}::${exitModel}`)!;
    const allowedSet = allowedOpportunityKeysBySl?.get(slMode);
    const memberTrades = allowedSet
      ? outCell.trades.filter((t) => allowedSet.has(t.opportunityKey))
      : outCell.trades;

    const net = summarizeNet(memberTrades, { midMs, minPfRatio });
    const memberOpportunityKeys = Array.from(
      new Set(memberTrades.map((t) => t.opportunityKey))
    ).sort(codePointCompare);

    const stopPeers = STOP_LOSS_MODES_ORDER.filter((s) => s !== slMode)
      .map((s) => buildExecutionKey(canonicalKey, s, exitModel))
      .sort(codePointCompare);

    const partialCfg = PARTIAL_EXIT_CONFIGS[exitModel];
    let exitPeers: string[] = [];
    let exitPeerStatus: ExitPeerStatus = 'not_applicable';

    if (partialCfg) {
      exitPeerStatus = 'applicable';
      const idx = runnerLevels.indexOf(partialCfg.runnerR);
      const neighborRunners = new Set<number>();
      if (idx > 0) neighborRunners.add(runnerLevels[idx - 1]);
      if (idx >= 0 && idx < runnerLevels.length - 1) neighborRunners.add(runnerLevels[idx + 1]);

      const peerSet = new Set<string>();
      for (const candidate of partialModels) {
        if (candidate === exitModel) continue;
        const cCfg = PARTIAL_EXIT_CONFIGS[candidate]!;
        const sameRunnerDiffFrac =
          cCfg.runnerR === partialCfg.runnerR && cCfg.tp1Frac !== partialCfg.tp1Frac;
        const sameFracAdjRunner =
          cCfg.tp1Frac === partialCfg.tp1Frac && neighborRunners.has(cCfg.runnerR);
        if (sameRunnerDiffFrac || sameFracAdjRunner) {
          peerSet.add(buildExecutionKey(canonicalKey, slMode, candidate));
        }
      }
      exitPeers = Array.from(peerSet).sort(codePointCompare);
    }

    cells.push({
      netSummary: net,
      canonicalKey,
      executionKey,
      slMode,
      exitModel,
      runnerR: partialCfg ? partialCfg.runnerR : null,
      tp1Frac: partialCfg ? partialCfg.tp1Frac : null,
      memberOpportunityKeys,
      closedCount: net.closedCount,
      netMoney: net.netMoney,
      meanNetR: net.meanNetR,
      pfKind: net.pfKind,
      pfValue: net.pfValue,
      missingModelCount: outCell.missingModelCount,
      exactMaxEquityDdMoney: outCell.exactMaxEquityDdMoney,
      exactMaxEquityDdPct: outCell.exactMaxEquityDdPct,
      stopPeers,
      exitPeers,
      exitPeerStatus,
    });
  }

  cells.sort((a, b) => codePointCompare(a.executionKey, b.executionKey));
  const byExecutionKey = new Map<string, ModelGridCell>();
  for (const c of cells) byExecutionKey.set(c.executionKey, c);

  return { canonicalKey, cells, byExecutionKey };
}
