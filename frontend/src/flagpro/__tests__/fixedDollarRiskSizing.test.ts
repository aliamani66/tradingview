import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  computePortfolioSimulation,
  DashboardMoneyConfig,
  PortfolioKpis,
} from '../dashboard/analyticsEngine';
import { DashboardHeaderKpis } from '../dashboard/DashboardHeaderKpis';
import { resolveHeaderActiveSetups } from '../dashboard/FlagProDashboardApp';
import { resolveAdaptiveSixStageR } from '../engine/exitModelEvaluator';
import { SimulatedTradeSetup, SingleSlModeOutcome, STOP_LOSS_MODES_ORDER, StopLossMode } from '../types';

function makeOutcome(
  mode: StopLossMode,
  riskPips: number,
  hitTP: number,
  isClosed = true
): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 2000 - riskPips * 0.1,
    riskPrice: riskPips * 0.1,
    riskPips,
    hitTP,
    isClosed,
    exitTimeMs: 1_700_000_600_000,
    exitPrice: hitTP > 0 ? 2000 + hitTP * riskPips * 0.1 : 2000 - riskPips * 0.1,
    standardR: hitTP > 0 ? hitTP : -1,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: hitTP >= 2 ? 1.17 : hitTP === 1 ? 0.17 : -1,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
    maeR: hitTP > 0 ? 0.1 : 1,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: 1_700_000_600_000,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: 1_700_000_600_000,
    tpTimes: [1_700_000_300_000, hitTP >= 2 ? 1_700_000_600_000 : 0, 0, 0],
    maeBeforeTp: [0.1, 0, 0, 0],
    stoppedOut: hitTP === 0,
  };
}

function makeSetup(
  id: string,
  tfTag: SimulatedTradeSetup['tfTag'],
  riskPips: number,
  hitTP: number,
  entryOffsetMs = 0
): SimulatedTradeSetup {
  const slModes = Object.fromEntries(
    STOP_LOSS_MODES_ORDER.map((m) => [m, makeOutcome(m, riskPips, hitTP)])
  ) as Record<StopLossMode, SingleSlModeOutcome>;
  const entry = 1_700_000_200_000 + entryOffsetMs;
  return {
    id,
    boxId: `box_${id}`,
    boxName: `${tfTag} ▲ Origin`,
    roleTag: 'Origin',
    conciseRole: 'Origin',
    originSourceTfTag: 'H4',
    tf: tfTag === 'H4' ? '4h' : tfTag === 'M15' ? '15m' : '5m',
    tfTag,
    isBuy: true,
    boxStartTimeMs: entry - 600_000,
    confirmTimeMs: entry - 300_000,
    entryTimeMs: entry,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 2000 - riskPips * 0.1,
    risk: riskPips * 0.1,
    riskPips,
    spreadPips: 1,
    tp1: 2000 + riskPips * 0.1,
    tp2: 2000 + 2 * riskPips * 0.1,
    tp3: 2000 + 3 * riskPips * 0.1,
    tp4: 2000 + 4 * riskPips * 0.1,
    tp1TimeMs: hitTP >= 1 ? entry + 60_000 : 0,
    tp2TimeMs: hitTP >= 2 ? entry + 120_000 : 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP,
    isClosed: true,
    exitTimeMs: entry + 180_000,
    realizedR: hitTP > 0 ? hitTP : -1,
    scaleOutAvgR: hitTP >= 2 ? 1.17 : -1,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: `${tfTag} ▲ Origin(H4)`,
    slModes,
    color: '#38bdf8',
  };
}

describe('N-21: fixed dollar risk sizing & dashboard header excludeH4Plus', () => {
  it('sizes normal trades to target $10 risk, clamps giant stops to 0.01 lot without deleting any trade, and reports oversized metrics', () => {
    // Trade 1: 15 pips stop => $1.5 per 0.01 lot => target $10 => floor(10/15, 0.01) = 0.06 lot ($9 risk)
    // Trade 2: 250 pips stop => $25 per 0.01 lot => clamped to 0.01 lot ($25 risk > $12.50 => oversized)
    const tNormal = makeSetup('s_norm', 'M5', 15, 2, 0);
    const tGiant = makeSetup('s_giant', 'M15', 250, 0, 600_000);

    const fixedCfg: DashboardMoneyConfig = {
      startingBalance: 200,
      lotSize: 0.06,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'fixed_2r',
      slModeOverride: 'atr_buffer',
      sizingMode: 'fixed_lot',
    };
    const riskCfg: DashboardMoneyConfig = {
      ...fixedCfg,
      sizingMode: 'fixed_risk_usd',
      riskPerTradeUsd: 10,
    };

    const fixedSim = computePortfolioSimulation([tNormal, tGiant], fixedCfg);
    const riskSim = computePortfolioSimulation([tNormal, tGiant], riskCfg);

    expect(riskSim.kpis.totalTrades).toBe(2);
    expect(riskSim.kpis.closedTrades).toBe(2);
    expect(riskSim.kpis.winRate).toBe(fixedSim.kpis.winRate);

    const evNormal = riskSim.evaluatedTrades.find((t) => t.setup.id === 's_norm')!;
    const evGiant = riskSim.evaluatedTrades.find((t) => t.setup.id === 's_giant')!;
    expect(evNormal.appliedLot).toBe(0.06);
    expect(evNormal.riskMoney).toBe(9);
    expect(evNormal.isOversizedForRisk).toBe(false);

    expect(evGiant.appliedLot).toBe(0.01);
    expect(evGiant.riskMoney).toBe(25);
    expect(evGiant.isOversizedForRisk).toBe(true);
    expect(evGiant.netMoney).toBe(-25);

    expect(riskSim.kpis.oversizedTradesCount).toBe(1);
    expect(riskSim.kpis.oversizedTradesNetMoney).toBe(-25);
    expect(riskSim.kpis.oversizedMaxRiskMoney).toBe(25);
  });

  it('prevents $300 inflated profit on a 250-pip +2R winner under $10 fixed risk mode vs 0.06 fixed lot', () => {
    const tGiantWin = makeSetup('s_giant_win', 'M15', 250, 2, 0);

    const fixedLotSim = computePortfolioSimulation([tGiantWin], {
      startingBalance: 200,
      lotSize: 0.06,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'fixed_2r',
      slModeOverride: 'atr_buffer',
      sizingMode: 'fixed_lot',
    });
    const fixedRiskSim = computePortfolioSimulation([tGiantWin], {
      startingBalance: 200,
      lotSize: 0.06,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
      exitModel: 'fixed_2r',
      slModeOverride: 'atr_buffer',
      sizingMode: 'fixed_risk_usd',
      riskPerTradeUsd: 10,
    });

    // 250 pips * $10 * 0.06 lot * 2R = $300 in fixed 0.06 lot
    expect(fixedLotSim.kpis.netProfit).toBe(300);
    // 250 pips * $10 * 0.01 lot * 2R = $50 in fixed $10 risk (min 0.01 lot)
    expect(fixedRiskSim.kpis.netProfit).toBe(50);
    expect(fixedRiskSim.kpis.oversizedTradesCount).toBe(1);
    expect(fixedRiskSim.kpis.oversizedTradesNetMoney).toBe(50);
  });

  it('filters out H4+ setups from dashboard header activeSetups when excludeH4Plus is true and no macro basket filter is active', () => {
    const m5 = makeSetup('m5_1', 'M5', 15, 2, 0);
    const h4 = makeSetup('h4_1', 'H4', 1000, 2, 600_000);

    const outExcluded = resolveHeaderActiveSetups({
      pool: [m5, h4],
      analyzerFilter: null,
      excludeH4Plus: true,
    });
    expect(outExcluded.map((t) => t.id)).toEqual(['m5_1']);

    const outAllowed = resolveHeaderActiveSetups({
      pool: [m5, h4],
      analyzerFilter: null,
      excludeH4Plus: false,
    });
    expect(outAllowed.map((t) => t.id)).toEqual(['m5_1', 'h4_1']);
  });

  it('resolveAdaptiveSixStageR distributes sub-0.06 lots honestly and matches scaleOutAvgR at 0.06', () => {
    const setupTp3 = makeSetup('s_tp3', 'M5', 20, 3, 0);
    setupTp3.slModes.atr_buffer.scaleOutHitTP = 3;
    setupTp3.slModes.atr_buffer.scaleOutAvgR = 1.9;
    expect(resolveAdaptiveSixStageR(setupTp3.slModes.atr_buffer, setupTp3, 0.06)).toBe(1.9);
    // 0.01 lot -> 1 tranche trails: at TP3 hit, trail SL is TP2 (+2R)
    expect(resolveAdaptiveSixStageR(setupTp3.slModes.atr_buffer, setupTp3, 0.01)).toBe(2);
    // 0.02 lot -> half closes at TP1 (1R), half trails at TP2 (2R) => 1.5R
    expect(resolveAdaptiveSixStageR(setupTp3.slModes.atr_buffer, setupTp3, 0.02)).toBe(1.5);
  });

  it('DashboardHeaderKpis displays clear Persian oversized warning with formatWholeDollar (+$1450)', () => {
    const kpis: PortfolioKpis = {
      startingBalance: 200,
      finalBalance: 1650,
      peakBalance: 1650,
      netProfit: 1450,
      netProfitPct: 725,
      grossProfit: 1450,
      grossLoss: 0,
      profitFactor: 99.9,
      maxDdMoney: 0,
      maxDdPct: 0,
      maxEquityDdMoney: 0,
      maxEquityDdPct: 0,
      totalTrades: 5,
      wins: 5,
      losses: 0,
      breakevenTrades: 0,
      closedTrades: 5,
      openTrades: 0,
      winRate: 100,
      avgTradeMoney: 290,
      avgTradeR: 2,
      totalNetR: 10,
      maxConcurrent: 1,
      avgConcurrent: 1,
      maxConsecLosses: 0,
      maxConsecWins: 5,
      oversizedTradesCount: 2,
      oversizedTradesNetMoney: 1450,
      oversizedMaxRiskMoney: 40,
    };

    const html = renderToStaticMarkup(
      React.createElement(DashboardHeaderKpis, {
        snapshot: null,
        dataSource: { kind: 'live' },
        onChangeDataSource: () => {},
        storedRuns: [],
        storedSymbols: [],
        selectedSymbol: 'XAUUSD',
        onSelectSymbol: () => {},
        isRunSource: false,
        scopeMode: 'chart_filtered',
        onChangeScopeMode: () => {},
        rawPoolCount: 5,
        activeSetupsCount: 5,
        onReloadFromDb: () => {},
        analyzerFilter: null,
        onClearAnalyzerFilter: () => {},
        startingBalance: 200,
        onChangeStartingBalance: () => {},
        lotSize: 0.06,
        onChangeLotSize: () => {},
        sizingMode: 'fixed_risk_usd',
        onChangeSizingMode: () => {},
        riskPerTradeUsd: 10,
        onChangeRiskPerTradeUsd: () => {},
        commissionPerLot: 6,
        onChangeCommissionPerLot: () => {},
        swapBuyPerLotPerNight: 0,
        onChangeSwapBuyPerLotPerNight: () => {},
        swapSellPerLotPerNight: 0,
        onChangeSwapSellPerLotPerNight: () => {},
        pipValuePerStdLot: 10,
        onChangePipValuePerStdLot: () => {},
        minStopPips: 2.2,
        onChangeMinStopPips: () => {},
        slModeOverride: 'atr_buffer',
        onChangeSlMode: () => {},
        exitModel: 'fixed_2r',
        onChangeExitModel: () => {},
        onExportCsv: () => {},
        kpis,
        themeId: 'dashdark_x',
        onChangeTheme: () => {},
      })
    );

    expect(html).toContain('ریسک $10');
    expect(html).toContain('2 معامله استاپی بزرگ‌تر از $10 داشتند');
    expect(html).toContain('+$1450');
  });
});
