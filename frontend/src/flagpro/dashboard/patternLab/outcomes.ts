import {
  computePortfolioSimulation,
  type DashboardMoneyConfig,
  type ExitStrategyModel,
} from '../analyticsEngine';
import { EXIT_STRATEGY_MODELS } from '../../engine/exitModelEvaluator';
import { buildOpportunityKey } from '../../engine/patternEligibility';
import { STOP_LOSS_MODES_ORDER, type SimulatedTradeSetup, type StopLossMode } from '../../types';
import type { PatternLabMoneyConfig } from './contracts';

export interface CompactOutcomeTrade {
  readonly setupId: string;
  readonly opportunityKey: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly appliedLot: number;
  readonly riskMoney: number;
  readonly netMoney: number;
  readonly netR: number | null;
  readonly invalidRisk: boolean;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
}

export interface ModelOutcomeCell {
  readonly key: string;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
  readonly trades: readonly CompactOutcomeTrade[];
  readonly missingModelCount: number;
  readonly exactMaxEquityDdMoney: number;
  readonly exactMaxEquityDdPct: number;
  readonly cutoffExclusiveMs: number;
}

export interface ModelOutcomeTable {
  readonly cutoffExclusiveMs: number;
  readonly cells: Map<string, ModelOutcomeCell>;
}

/**
 * Evaluate all STOP_LOSS_MODES_ORDER x EXIT_STRATEGY_MODELS (36 pairs) using the dashboard's
 * `computePortfolioSimulation` money engine with `zoneFilter: null`.
 * Never borrows results from `atr_buffer` or another SL mode when a track is missing.
 */
export function buildModelOutcomes(params: {
  setups: readonly SimulatedTradeSetup[];
  money: PatternLabMoneyConfig;
  symbol: string;
  cutoffExclusiveMs: number;
  allowedSlModes?: readonly StopLossMode[];
  allowedExitModels?: readonly ExitStrategyModel[];
}): ModelOutcomeTable {
  const { setups, money, symbol, cutoffExclusiveMs } = params;
  const slModes = params.allowedSlModes ?? STOP_LOSS_MODES_ORDER;
  const exitModels = params.allowedExitModels ?? EXIT_STRATEGY_MODELS.map((m) => m.model);
  const opportunityKeys = new Map<SimulatedTradeSetup,string>();
  const cells = new Map<string, ModelOutcomeCell>();

  for (const slMode of slModes) {
    // Filter strictly to setups that genuinely carry this SL mode track (never fall back!)
    const eligibleSetups: SimulatedTradeSetup[] = [];
    let missingModelCount = 0;
    for (const s of setups) {
      const tr = s.slModes?.[slMode];
      if (!tr || !(typeof tr.riskPrice === 'number' && Number.isFinite(tr.riskPrice) && tr.riskPrice > 0)) {
        missingModelCount += 1;
        continue;
      }
      eligibleSetups.push(s);
    }

    for (const exitModel of exitModels) {
      const key = `${slMode}::${exitModel}`;
      if (eligibleSetups.length === 0) {
        cells.set(key, {
          key,
          slMode,
          exitModel,
          trades: [],
          missingModelCount,
          exactMaxEquityDdMoney: 0,
          exactMaxEquityDdPct: 0,
          cutoffExclusiveMs,
        });
        continue;
      }

      const simCfg: DashboardMoneyConfig = {
        startingBalance: money.startingBalance,
        lotSize: money.lotSize,
        sizingMode: money.sizingMode,
        riskPerTradeUsd: money.riskPerTradeUsd,
        pipValuePerStdLot: money.pipValuePerStdLot,
        commissionPerLot: money.commissionPerLot,
        swapBuyPerLotPerNight: money.swapBuyPerLotPerNight,
        swapSellPerLotPerNight: money.swapSellPerLotPerNight,
        minStopPips: money.minStopPips,
        slModeOverride: slMode,
        exitModel,
        zoneFilter: null,
        usePerRuleModels: false,
      };

      const sim = computePortfolioSimulation(eligibleSetups, simCfg, {
        collectTrades: true,
        kpisOnly: true,
        includeRawDrawdown: true,
      });

      const trades: CompactOutcomeTrade[] = sim.evaluatedTrades.map((t) => {
        const oppKey = opportunityKeys.get(t.setup) ?? buildOpportunityKey({
          symbol,
          boxId: t.setup.boxId || '',
          tfTag: t.setup.tfTag || '',
          isBuy: Boolean(t.setup.isBuy),
          entryTimeMs: t.setup.entryTimeMs,
        });
        opportunityKeys.set(t.setup,oppKey);
        const validExit =
          Boolean(t.isClosed) &&
          typeof t.exitTimeMs === 'number' &&
          t.exitTimeMs > 0 &&
          t.exitTimeMs < cutoffExclusiveMs;
        const validRisk =
          typeof t.riskMoney === 'number' && Number.isFinite(t.riskMoney) && t.riskMoney > 0;
        const netMoney = validExit ? t.netMoney : 0;
        return {
          setupId: t.setup.id,
          opportunityKey: oppKey,
          entryTimeMs: t.setup.entryTimeMs,
          exitTimeMs: validExit ? t.exitTimeMs! : 0,
          isClosed: validExit,
          appliedLot: typeof t.appliedLot === 'number' ? t.appliedLot : money.lotSize,
          riskMoney: validRisk ? t.riskMoney : 0,
          netMoney,
          netR: validExit && validRisk ? netMoney / t.riskMoney : null,
          invalidRisk: !validRisk,
          slMode,
          exitModel,
        };
      });

      cells.set(key, {
        key,
        slMode,
        exitModel,
        trades,
        missingModelCount,
        exactMaxEquityDdMoney: sim.rawMaxEquityDdMoney ?? sim.kpis.maxEquityDdMoney,
        exactMaxEquityDdPct: sim.rawMaxEquityDdPct ?? sim.kpis.maxEquityDdPct,
        cutoffExclusiveMs,
      });
    }
  }

  return { cutoffExclusiveMs, cells };
}
