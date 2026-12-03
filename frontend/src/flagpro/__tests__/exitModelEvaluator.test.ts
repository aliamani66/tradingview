import { describe, expect, it } from 'vitest';
import {
  evaluateTradeWithExitModel,
  getActiveTpConfigForExitModel,
} from '../engine/exitModelEvaluator';
import {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
  STOP_LOSS_MODES_ORDER,
} from '../types';

function makeSlOutcome(
  mode: StopLossMode,
  overrides: Partial<SingleSlModeOutcome> = {},
): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 50,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: 200_000,
    exitPrice: 2010,
    standardR: 2,
    scaleOutHitTP: 2,
    scaleOutAvgR: 1.25,
    outcomeLabel: 'Win_1:2',
    maeR: 0.2,
    mfeR: 2.4,
    scaleOutClosed: true,
    scaleOutExitTimeMs: 200_000,
    scaleOutMaeR: 0.2,
    beOnlyHitTP: 2,
    beOnlyClosed: true,
    beOnlyExitTimeMs: 200_000,
    beOnlyMaeR: 0.2,
    tpTimes: [120_000, 200_000, 0, 0, 0, 0],
    maeBeforeTp: [0.1, 0.2, 0, 0, 0, 0],
    ...overrides,
  };
}

function makeSetup(overrides: Partial<SimulatedTradeSetup> = {}): SimulatedTradeSetup {
  return {
    id: 'tr_eval_1',
    boxId: 'box_1',
    boxName: 'M5 Origin',
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: 50_000,
    confirmTimeMs: 80_000,
    entryTimeMs: 100_000,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 0.8,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp5: 2030,
    tp6: 2050,
    tp1TimeMs: 120_000,
    tp2TimeMs: 200_000,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    tp5TimeMs: 0,
    tp6TimeMs: 0,
    mfeR: 2.4,
    mfeTimeMs: 200_000,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: 200_000,
    realizedR: 2,
    scaleOutAvgR: 1.25,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    slModes: {
      fixed_pips: makeSlOutcome('fixed_pips', { slPrice: 1997, riskPrice: 3, riskPips: 30, hitTP: 5, scaleOutHitTP: 5, scaleOutAvgR: 2.8, beOnlyHitTP: 5, tpTimes: [110_000, 130_000, 150_000, 170_000, 210_000, 0] }),
      atr_buffer: makeSlOutcome('atr_buffer', { slPrice: 1995, riskPrice: 5, riskPips: 50, hitTP: 2, scaleOutHitTP: 2, scaleOutAvgR: 1.25, beOnlyHitTP: 2 }),
      pure_atr: makeSlOutcome('pure_atr', { slPrice: 1994, riskPrice: 6, riskPips: 60, hitTP: 1, scaleOutHitTP: 1, scaleOutAvgR: 0.25, beOnlyHitTP: 1, outcomeLabel: 'Win_1:1' }),
      box_percent: makeSlOutcome('box_percent', { slPrice: 1992, riskPrice: 8, riskPips: 80, hitTP: 6, scaleOutHitTP: 6, scaleOutAvgR: 3.4, beOnlyHitTP: 6, outcomeLabel: 'Win_1:10', tpTimes: [110_000, 130_000, 150_000, 170_000, 210_000, 260_000] }),
    },
    color: '#00e676',
    ...overrides,
  };
}

describe('exitModelEvaluator', () => {
  it('getActiveTpConfigForExitModel returns active levels and maxTargetR per model', () => {
    expect(getActiveTpConfigForExitModel('fixed_2r')).toEqual({
      activeTpLevels: [2],
      maxTargetR: 2,
    });
    expect(getActiveTpConfigForExitModel('scale_50_tp1_50_tp5')).toEqual({
      activeTpLevels: [1, 5],
      maxTargetR: 6,
    });
    expect(getActiveTpConfigForExitModel('be_tp1_full_tp2')).toEqual({
      activeTpLevels: [1, 2],
      maxTargetR: 2,
    });
    expect(getActiveTpConfigForExitModel('scale_out_be')).toEqual({
      activeTpLevels: [1, 2, 3, 4, 5, 6],
      maxTargetR: 10,
    });
  });

  it('evaluates all 4 slModes independently across fixed, partial, be-only, and scale-out models', () => {
    const setup = makeSetup();

    for (const slMode of STOP_LOSS_MODES_ORDER) {
      const fixed = evaluateTradeWithExitModel(setup, slMode, 'fixed_2r');
      const partial5 = evaluateTradeWithExitModel(setup, slMode, 'scale_50_tp1_50_tp5');
      const be2 = evaluateTradeWithExitModel(setup, slMode, 'be_tp1_full_tp2');
      const scale6 = evaluateTradeWithExitModel(setup, slMode, 'scale_out_be');

      expect(fixed.slMode).toBe(slMode);
      expect(fixed.effectiveSlPrice).toBe(setup.slModes[slMode].slPrice);
      expect(fixed.effectiveSlPips).toBe(setup.slModes[slMode].riskPips);
      expect(partial5.activeTpLevels).toEqual([1, 5]);
      expect(be2.activeTpLevels).toEqual([1, 2]);
      expect(scale6.activeTpLevels).toEqual([1, 2, 3, 4, 5, 6]);
    }

    // fixed_pips hitTP=5 with riskPrice=3 -> fixed_2r closes at TP2 = 2000 + 3*2 = 2006 (+2R)
    const fpFixed2 = evaluateTradeWithExitModel(setup, 'fixed_pips', 'fixed_2r', {
      id: 'r1',
      label: 'Rule 1',
      allowedTfs: ['M5'],
      allowedHours: [],
      side: 'ALL',
      selectedZoneKeys: [],
      grouping: 'exact',
      slMode: 'fixed_pips',
      exitModel: 'fixed_2r',
    });
    expect(fpFixed2.rResult).toBe(2);
    expect(fpFixed2.outcome).toBe('win');
    expect(fpFixed2.exitPrice).toBe(2006);
    expect(fpFixed2.exitTimeMs).toBe(130_000);
    expect(fpFixed2.matchedRuleId).toBe('r1');
    expect(fpFixed2.matchedRuleLabel).toBe('Rule 1');

    // fixed_pips hitTP=5 with riskPrice=3 -> scale_50_tp1_50_tp5 closes at TP5 = 2000 + 3*6 = 2018 (+3.5R)
    const fpPartial5 = evaluateTradeWithExitModel(setup, 'fixed_pips', 'scale_50_tp1_50_tp5');
    expect(fpPartial5.rResult).toBe(3.5);
    expect(fpPartial5.outcome).toBe('win');
    expect(fpPartial5.exitPrice).toBe(2018);

    // pure_atr hitTP=1 -> be_tp1_full_tp2 ends at BE (0R, outcome='be', exitPrice=entryPrice)
    const paBe2 = evaluateTradeWithExitModel(setup, 'pure_atr', 'be_tp1_full_tp2');
    expect(paBe2.rResult).toBe(0);
    expect(paBe2.outcome).toBe('be');
    expect(paBe2.isClosed).toBe(true);
    expect(paBe2.exitPrice).toBe(2000);
  });

  it('treats same-bar stopouts (entryBarHitSl: exitTimeMs === entryTimeMs) as closed loss', () => {
    const entryMs = 500_000;
    const setup = makeSetup({
      entryTimeMs: entryMs,
      hitTP: 0,
      isClosed: true,
      exitTimeMs: entryMs,
      realizedR: -1,
      scaleOutAvgR: -1,
      slModes: {
        fixed_pips: makeSlOutcome('fixed_pips', { slPrice: 1997, riskPrice: 3, riskPips: 30, hitTP: 0, isClosed: true, exitTimeMs: entryMs, exitPrice: 1997, standardR: -1, scaleOutHitTP: 0, scaleOutAvgR: -1, scaleOutClosed: true, scaleOutExitTimeMs: entryMs, beOnlyHitTP: 0, beOnlyClosed: true, beOnlyExitTimeMs: entryMs, outcomeLabel: 'Loss_SL' }),
        atr_buffer: makeSlOutcome('atr_buffer', { slPrice: 1995, riskPrice: 5, riskPips: 50, hitTP: 0, isClosed: true, exitTimeMs: entryMs, exitPrice: 1995, standardR: -1, scaleOutHitTP: 0, scaleOutAvgR: -1, scaleOutClosed: true, scaleOutExitTimeMs: entryMs, beOnlyHitTP: 0, beOnlyClosed: true, beOnlyExitTimeMs: entryMs, outcomeLabel: 'Loss_SL' }),
        pure_atr: makeSlOutcome('pure_atr', { slPrice: 1994, riskPrice: 6, riskPips: 60, hitTP: 0, isClosed: true, exitTimeMs: entryMs, exitPrice: 1994, standardR: -1, scaleOutHitTP: 0, scaleOutAvgR: -1, scaleOutClosed: true, scaleOutExitTimeMs: entryMs, beOnlyHitTP: 0, beOnlyClosed: true, beOnlyExitTimeMs: entryMs, outcomeLabel: 'Loss_SL' }),
        box_percent: makeSlOutcome('box_percent', { slPrice: 1992, riskPrice: 8, riskPips: 80, hitTP: 0, isClosed: true, exitTimeMs: entryMs, exitPrice: 1992, standardR: -1, scaleOutHitTP: 0, scaleOutAvgR: -1, scaleOutClosed: true, scaleOutExitTimeMs: entryMs, beOnlyHitTP: 0, beOnlyClosed: true, beOnlyExitTimeMs: entryMs, outcomeLabel: 'Loss_SL' }),
      },
    });

    const res = evaluateTradeWithExitModel(setup, 'atr_buffer', 'fixed_2r');
    expect(res.isClosed).toBe(true);
    expect(res.outcome).toBe('loss');
    expect(res.rResult).toBe(-1);
    expect(res.exitTimeMs).toBe(entryMs);
    expect(res.exitPrice).toBe(1995);
  });

  it('classifies closed 0R trades as breakeven (be)', () => {
    const setup = makeSetup({
      slModes: {
        ...makeSetup().slModes,
        atr_buffer: makeSlOutcome('atr_buffer', {
          hitTP: 1,
          scaleOutHitTP: 1,
          scaleOutAvgR: 0.25,
          beOnlyHitTP: 1,
          beOnlyClosed: true,
          beOnlyExitTimeMs: 250_000,
          outcomeLabel: 'Win_1:1',
        }),
      },
    });

    const ev = evaluateTradeWithExitModel(setup, 'atr_buffer', 'be_tp1_full_tp5');
    expect(ev.isClosed).toBe(true);
    expect(Math.abs(ev.rResult)).toBeLessThanOrEqual(1e-6);
    expect(ev.outcome).toBe('be');
    expect(ev.exitPrice).toBe(2000);
  });

  it('computes tp5/tp6 fallback target prices cleanly on legacy stored setups missing slModes and tp5/tp6', () => {
    const legacy = makeSetup({
      entryPrice: 2000,
      slPrice: 1990,
      risk: 10,
      riskPips: 100,
      isBuy: true,
      hitTP: 6,
      isClosed: true,
      exitTimeMs: 400_000,
      tp5: undefined,
      tp6: undefined,
      tp5TimeMs: undefined,
      tp6TimeMs: undefined,
      slModes: undefined as unknown as SimulatedTradeSetup['slModes'],
    });

    const ev6 = evaluateTradeWithExitModel(legacy, 'atr_buffer', 'fixed_6r');
    expect(ev6.rResult).toBe(6);
    expect(ev6.exitPrice).toBe(2060); // 2000 + 10 * 6

    const ev10 = evaluateTradeWithExitModel(legacy, 'atr_buffer', 'fixed_10r');
    expect(ev10.rResult).toBe(10);
    expect(ev10.exitPrice).toBe(2100); // 2000 + 10 * 10
  });
});
