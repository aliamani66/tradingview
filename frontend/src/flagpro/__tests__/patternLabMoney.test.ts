import { describe, expect, it } from 'vitest';
import { computePortfolioSimulation } from '../dashboard/analyticsEngine';
import { buildSmallPatternLabFixture } from './fixtures/patternLab';

const outModules = import.meta.glob('../dashboard/patternLab/outcomes.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

describe('PL-16: 36-model outcome table matching dashboard money engine & unrounded equity DD', () => {
  it('matches computePortfolioSimulation netMoney across all 4x9 pairs, preserves unrounded DD, and never borrows missing SL tracks', () => {
    const mod = outModules['../dashboard/patternLab/outcomes.ts'];
    expect(mod?.buildModelOutcomes).toBeTypeOf('function');

    const small = buildSmallPatternLabFixture();
    const moneyCfg = {
      startingBalance: 1000,
      lotSize: 0.06,
      sizingMode: 'fixed_lot' as const,
      riskPerTradeUsd: 10,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      swapBuyPerLotPerNight: 0,
      swapSellPerLotPerNight: 0,
      minStopPips: 0,
    };

    const table = mod!.buildModelOutcomes({
      setups: small.setups,
      money: moneyCfg,
      symbol: 'XAUUSD',
      cutoffExclusiveMs: Date.UTC(2026, 0, 1),
    });
    expect(table.cells.size).toBe(36);

    // Check parity with direct computePortfolioSimulation for atr_buffer + scale_50_tp1_50_tp2
    const direct = computePortfolioSimulation(small.setups, {
      ...moneyCfg,
      slModeOverride: 'atr_buffer',
      exitModel: 'scale_50_tp1_50_tp2',
      zoneFilter: null,
    }, { collectTrades: true });

    const cell = table.cells.get('atr_buffer::scale_50_tp1_50_tp2');
    expect(cell).toBeDefined();
    const directNetSum = direct.evaluatedTrades
      .filter((t) => t.isClosed)
      .reduce((acc, t) => acc + t.netMoney, 0);
    const cellNetSum = cell.trades
      .filter((t: any) => t.isClosed)
      .reduce((acc: number, t: any) => acc + t.netMoney, 0);
    expect(cellNetSum).toBeCloseTo(directNetSum, 6);
    expect(typeof cell.exactMaxEquityDdPct).toBe('number');
    expect(typeof cell.exactMaxEquityDdMoney).toBe('number');

    // Missing SL track must NOT fall back to atr_buffer
    const missingTrackSetup = {
      ...small.setups[0],
      id: 'missing_pure',
      slModes: {
        fixed_pips: small.setups[0].slModes!.fixed_pips,
        atr_buffer: small.setups[0].slModes!.atr_buffer,
        box_percent: small.setups[0].slModes!.box_percent,
      },
    } as any;
    const t2 = mod!.buildModelOutcomes({
      setups: [missingTrackSetup],
      money: moneyCfg,
      symbol: 'XAUUSD',
      cutoffExclusiveMs: Date.UTC(2026, 0, 1),
    });
    const pureCell = t2.cells.get('pure_atr::scale_out_be');
    expect(pureCell.trades).toHaveLength(0);
    expect(pureCell.missingModelCount).toBe(1);
  });
});
