import { describe, expect, it } from 'vitest';
import type { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../types';
import {
  computePortfolioSimulation,
  type DashboardMoneyConfig,
} from '../dashboard/analyticsEngine';

const DAY = 86_400_000;
// 2026-12-01 is a Tuesday (UTC)
const TUE_10 = Date.UTC(2026, 11, 1, 10, 0, 0);
const WED_08 = Date.UTC(2026, 11, 2, 8, 0, 0);
const WED_10 = WED_08 + 2 * 3600_000;
const THU_08 = Date.UTC(2026, 11, 3, 8, 0, 0);
const FRI_10 = Date.UTC(2026, 11, 4, 10, 0, 0);
const MON_08 = Date.UTC(2026, 11, 7, 8, 0, 0);

function makeSetup(idx: number, entryTimeMs: number, exitTimeMs: number, isBuy = true): SimulatedTradeSetup {
  const outcome: SingleSlModeOutcome = {
    mode: 'atr_buffer',
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 5,
    hitTP: 1,
    isClosed: true,
    exitTimeMs,
    exitPrice: 2005,
    standardR: 1,
    scaleOutHitTP: 1,
    scaleOutAvgR: 1,
    scaleOutClosed: true,
    scaleOutExitTimeMs: exitTimeMs,
    outcomeLabel: 'Win_1:1',
  };
  return {
    id: `tr_${idx}`,
    boxId: `box_${idx}`,
    boxName: `Box ${idx}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H1',
    tf: '5m',
    tfTag: 'M5',
    isBuy,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 2,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 5,
    spreadPips: 1.5,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: exitTimeMs,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: 1,
    isClosed: true,
    exitTimeMs,
    realizedR: 1,
    scaleOutAvgR: 1,
    slModes: { atr_buffer: outcome } as Record<StopLossMode, SingleSlModeOutcome>,
  } as SimulatedTradeSetup;
}

// lot 0.1, pip value $10, risk 5 pips -> riskMoney $5, fixed_1r win -> effR 1 -> gross $5
const baseCfg: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.1,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'fixed_1r',
  slModeOverride: 'atr_buffer',
};

const netOf = (setups: SimulatedTradeSetup[], cfg: DashboardMoneyConfig) =>
  computePortfolioSimulation(setups, cfg).evaluatedTrades.map((t) => t.netMoney);

describe('overnight swap money (E-11)', () => {
  it('default 0 swap keeps money unchanged', () => {
    const nets = netOf([makeSetup(1, TUE_10, WED_08)], baseCfg);
    expect(nets).toEqual([5]);
  });

  it('one regular night (Tue->Wed) charges swap once per lot', () => {
    const nets = netOf([makeSetup(1, TUE_10, WED_08)], { ...baseCfg, swapBuyPerLotPerNight: 5 });
    // 1 night x $5/lot x 0.1 lot = $0.5 -> 5 - 0.5
    expect(nets).toEqual([4.5]);
  });

  it('Wednesday night crossing counts triple', () => {
    const nets = netOf([makeSetup(1, WED_10, THU_08)], { ...baseCfg, swapBuyPerLotPerNight: 5 });
    // Wed->Thu rollover x3: 3 x $0.5 = $1.5
    expect(nets).toEqual([3.5]);
  });

  it('same-day close has no swap', () => {
    const nets = netOf([makeSetup(1, TUE_10, TUE_10 + 2 * 3600_000)], {
      ...baseCfg,
      swapBuyPerLotPerNight: 5,
    });
    expect(nets).toEqual([5]);
  });

  it('weekend midnights charge nothing (Fri->Mon = 1 night)', () => {
    const nets = netOf([makeSetup(1, FRI_10, MON_08)], { ...baseCfg, swapBuyPerLotPerNight: 5 });
    expect(nets).toEqual([4.5]);
  });

  it('sell trades use swapSellPerLotPerNight', () => {
    const nets = netOf(
      [makeSetup(1, TUE_10, WED_08, false)],
      { ...baseCfg, swapBuyPerLotPerNight: 5, swapSellPerLotPerNight: 2 }
    );
    expect(nets).toEqual([4.8]);
  });

  it('multiple trades each pay their own nights', () => {
    const nets = netOf(
      [makeSetup(1, TUE_10, WED_08), makeSetup(2, WED_10, THU_08)],
      { ...baseCfg, swapBuyPerLotPerNight: 5 }
    );
    expect(nets).toEqual([4.5, 3.5]);
  });
});
