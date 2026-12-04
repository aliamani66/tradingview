import { describe, expect, it } from 'vitest';
import {
  buildPatternKingsLeaderboard,
  computePortfolioSimulation,
  DashboardMoneyConfig,
  EvaluatedMoneyTrade,
} from '../dashboard/analyticsEngine';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import {
  extractStrategyCategories,
  MARKET_SESSION_PRESETS,
  utcHourToIranLabel,
} from '../dashboard/backtestAnalyzer';
import {
  buildNodeTypeTable,
  buildTimeframeSummary,
  isTradeStillOpen,
  nodeTypeKeyOf,
  splitTimeMs,
} from '../dashboard/nodeTypeTable';
import {
  FlagProTimeframe,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
} from '../types';

function makeDummySlModes(): Record<StopLossMode, SingleSlModeOutcome> {
  const base: SingleSlModeOutcome = {
    mode: 'atr_buffer',
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 5,
    hitTP: 2,
    isClosed: true,
    exitTimeMs: 1_700_000_600_000,
    exitPrice: 2010,
    standardR: 2,
    scaleOutHitTP: 2,
    scaleOutAvgR: 1.25,
    outcomeLabel: 'Win_1:2',
  };
  return {
    fixed_pips: { ...base, mode: 'fixed_pips' },
    atr_buffer: base,
    pure_atr: { ...base, mode: 'pure_atr' },
    box_percent: { ...base, mode: 'box_percent' },
  };
}

interface TradeFixtureOpts {
  id?: string;
  tf?: FlagProTimeframe;
  tfTag?: string;
  conciseRole?: string;
  nodeTypeKey?: string;
  entryTimeMs?: number;
  effectiveR?: number;
  netMoney?: number;
  isOpen?: boolean;
}

function makeEvalTrade(opts: TradeFixtureOpts): EvaluatedMoneyTrade {
  const effectiveR = opts.effectiveR ?? 1;
  const netMoney = opts.netMoney ?? effectiveR * 2;
  const isOpen = opts.isOpen ?? false;
  const entryTimeMs = opts.entryTimeMs ?? 1_700_000_000_000;
  const setup: SimulatedTradeSetup & { isOpen?: boolean } = {
    id: opts.id ?? 'tr_1',
    boxId: 'box_1',
    boxName: 'Box 1',
    roleTag: opts.conciseRole ?? 'Origin-BU',
    conciseRole: opts.conciseRole ?? 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: opts.tf ?? '5m',
    tfTag: opts.tfTag ?? 'M5',
    isBuy: true,
    boxStartTimeMs: entryTimeMs - 600_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 2,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 5,
    spreadPips: 1,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: effectiveR > 0 ? entryTimeMs + 60_000 : 0,
    tp2TimeMs: effectiveR >= 1.25 ? entryTimeMs + 120_000 : 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: effectiveR > 0 ? 2 : 0,
    isClosed: !isOpen,
    exitTimeMs: isOpen ? 0 : entryTimeMs + 300_000,
    realizedR: effectiveR,
    scaleOutAvgR: effectiveR,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: opts.nodeTypeKey,
    slModes: makeDummySlModes(),
    color: '#38bdf8',
    isOpen: opts.isOpen,
  };

  return {
    setup,
    effectiveR,
    riskPips: 5,
    riskMoney: 2,
    grossMoney: netMoney + 0.24,
    commissionMoney: 0.24,
    netMoney,
    isWin: effectiveR > 0 || netMoney > 0,
    hitTP: effectiveR > 0 ? 2 : 0,
    outcomeLabel: isOpen ? 'Open_Trade' : effectiveR > 0 ? 'Win_1:2' : 'Loss_SL',
  };
}

const ZONE_MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 100,
  lotSize: 0.04,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

/** A setup with consistent outcomes on every stop mode: hit 0 = stop loss (or open), hit 1/2 = TP1/TP2. */
function makeZoneSetup(o: {
  id: string;
  key: string;
  entryTimeMs: number;
  hit: number;
  open: boolean;
  maeR: number;
}): SimulatedTradeSetup {
  const closed = !o.open;
  const exitTimeMs = closed ? o.entryTimeMs + 300_000 : 0;
  const scaleOutAvgR = o.hit === 2 ? 1.25 : o.hit === 1 ? 0.25 : closed ? -1 : 0;
  const mode = (m: StopLossMode): SingleSlModeOutcome => ({
    mode: m,
    slPrice: 1990,
    riskPrice: 1,
    riskPips: 10,
    hitTP: o.hit,
    isClosed: closed,
    exitTimeMs,
    exitPrice: o.hit > 0 ? 2020 : 1990,
    standardR: closed && o.hit === 0 ? -1 : 0,
    scaleOutHitTP: o.hit,
    scaleOutAvgR,
    outcomeLabel: o.hit > 0 ? `Win_1:${o.hit}` : closed ? 'Loss_SL' : 'Open_Trade',
    maeR: o.maeR,
    scaleOutClosed: closed,
    scaleOutExitTimeMs: exitTimeMs,
    scaleOutMaeR: o.maeR,
    beOnlyHitTP: o.hit,
    beOnlyClosed: closed,
    beOnlyExitTimeMs: exitTimeMs,
    beOnlyMaeR: o.maeR,
    tpTimes: [o.hit >= 1 ? exitTimeMs : 0, o.hit >= 2 ? exitTimeMs : 0, 0, 0],
    maeBeforeTp: [0, 0, 0, 0],
    stoppedOut: closed && o.hit === 0,
  });
  return {
    id: o.id,
    boxId: `box_${o.id}`,
    boxName: `Box ${o.id}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
    boxStartTimeMs: o.entryTimeMs - 600_000,
    confirmTimeMs: o.entryTimeMs - 300_000,
    entryTimeMs: o.entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: 1990,
    risk: 1,
    riskPips: 10,
    spreadPips: 1,
    tp1: 2010,
    tp2: 2020,
    tp3: 2030,
    tp4: 2040,
    tp1TimeMs: o.hit >= 1 ? exitTimeMs : 0,
    tp2TimeMs: o.hit >= 2 ? exitTimeMs : 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP: o.hit,
    isClosed: closed,
    exitTimeMs,
    realizedR: closed && o.hit === 0 ? -1 : 0,
    scaleOutAvgR,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: o.key,
    slModes: {
      fixed_pips: mode('fixed_pips'),
      atr_buffer: mode('atr_buffer'),
      pure_atr: mode('pure_atr'),
      box_percent: mode('box_percent'),
    },
    color: '#38bdf8',
  };
}

describe('dashboardNodeTypes — nodeTypeTable & leaderboard key', () => {
  it('groups by nodeTypeKey and falls back to the old key', () => {
    const t1 = makeEvalTrade({
      id: '1',
      tfTag: 'M5',
      conciseRole: 'Origin-BU',
      nodeTypeKey: 'M5 Origin(H4) BU',
      effectiveR: 2,
      netMoney: 4,
    });
    const t2 = makeEvalTrade({
      id: '2',
      tfTag: 'M5',
      conciseRole: 'Origin-BU ⬅ H4',
      nodeTypeKey: 'M5 Origin(H4) BU',
      effectiveR: -1,
      netMoney: -2,
    });
    const tLegacy = makeEvalTrade({
      id: '3',
      tfTag: 'M15',
      conciseRole: 'LS-BE',
      nodeTypeKey: undefined,
      effectiveR: 1,
      netMoney: 2,
    });

    expect(nodeTypeKeyOf(t1.setup)).toBe('M5 Origin(H4) BU');
    expect(nodeTypeKeyOf(tLegacy.setup)).toBe('M15 | LS-BE');

    const rows = buildNodeTypeTable([t1, t2, tLegacy], { minSample: 30 });
    expect(rows).toHaveLength(2);
    expect(rows[0].key).toBe('M5 Origin(H4) BU');
    expect(rows[0].total).toBe(2);
    expect(rows[1].key).toBe('M15 | LS-BE');
    expect(rows[1].total).toBe(1);
  });

  it('excludes open trades from every ratio and counts them', () => {
    const trades = [
      makeEvalTrade({ id: '1', nodeTypeKey: 'M5 DP(H1) BU', effectiveR: 2, netMoney: 5, isOpen: false }),
      makeEvalTrade({ id: '2', nodeTypeKey: 'M5 DP(H1) BU', effectiveR: 1, netMoney: 3, isOpen: false }),
      makeEvalTrade({ id: '3', nodeTypeKey: 'M5 DP(H1) BU', effectiveR: -1, netMoney: -2, isOpen: false }),
      makeEvalTrade({ id: '4', nodeTypeKey: 'M5 DP(H1) BU', effectiveR: 4, netMoney: 20, isOpen: true }),
      makeEvalTrade({ id: '5', nodeTypeKey: 'M5 DP(H1) BU', effectiveR: -1, netMoney: -10, isOpen: true }),
    ];

    const [row] = buildNodeTypeTable(trades, { minSample: 30 });
    expect(row.total).toBe(3);
    expect(row.open).toBe(2);
    expect(row.wins).toBe(2);
    expect(row.losses).toBe(1);
    expect(row.winRate).toBe(66.7);
    expect(row.profitFactor).toBe(4);
    expect(row.netMoney).toBe(6);
    expect(row.avgR).toBe(0.67);
  });

  it('a type with only open trades has null ratios', () => {
    const trades = [
      makeEvalTrade({ id: '1', nodeTypeKey: 'M1 Mouth(H1) BU', effectiveR: 0, netMoney: -0.24, isOpen: true }),
      makeEvalTrade({ id: '2', nodeTypeKey: 'M1 Mouth(H1) BU', effectiveR: 1, netMoney: 2, isOpen: true }),
    ];

    const [row] = buildNodeTypeTable(trades, { minSample: 30 });
    expect(row.total).toBe(0);
    expect(row.open).toBe(2);
    expect(row.wins).toBe(0);
    expect(row.losses).toBe(0);
    expect(row.winRate).toBeNull();
    expect(row.profitFactor).toBeNull();
    expect(row.avgR).toBeNull();
    expect(row.netMoney).toBe(0);
  });

  it('lowSample follows minSample', () => {
    const k29 = Array.from({ length: 29 }, (_, i) =>
      makeEvalTrade({ id: `a_${i}`, nodeTypeKey: 'M5 LS(H4) BU', effectiveR: 1, netMoney: 2 })
    );
    const k30 = Array.from({ length: 30 }, (_, i) =>
      makeEvalTrade({ id: `b_${i}`, nodeTypeKey: 'M5 Origin(H4) BU', effectiveR: 1, netMoney: 2 })
    );

    const rows = buildNodeTypeTable([...k29, ...k30], { minSample: 30 });
    const row30 = rows.find((r) => r.key === 'M5 Origin(H4) BU')!;
    const row29 = rows.find((r) => r.key === 'M5 LS(H4) BU')!;

    expect(row30.total).toBe(30);
    expect(row30.lowSample).toBe(false);
    expect(row29.total).toBe(29);
    expect(row29.lowSample).toBe(true);
  });

  it('70/30 split assigns by entry time', () => {
    const fromMs = 1_000;
    const toMs = 11_000;
    const splitAt = splitTimeMs(fromMs, toMs); // 8_000
    expect(splitAt).toBe(8_000);

    const trades = [
      makeEvalTrade({ id: '1', nodeTypeKey: 'M5 RS BU', entryTimeMs: 2_000, effectiveR: 2, netMoney: 4 }),
      makeEvalTrade({ id: '2', nodeTypeKey: 'M5 RS BU', entryTimeMs: 7_999, effectiveR: -1, netMoney: -2 }),
      makeEvalTrade({ id: '3', nodeTypeKey: 'M5 RS BU', entryTimeMs: 8_000, effectiveR: 1.5, netMoney: 3 }),
      makeEvalTrade({ id: '4', nodeTypeKey: 'M5 RS BU', entryTimeMs: 10_000, effectiveR: 1, netMoney: 2 }),
      makeEvalTrade({ id: '5', nodeTypeKey: 'M5 RS BU', entryTimeMs: 5_000, effectiveR: 1, netMoney: 2, isOpen: true }),
    ];

    const [row] = buildNodeTypeTable(trades, { minSample: 10, splitAtMs: splitAt });
    expect(row.total).toBe(4);
    expect(row.first).not.toBeNull();
    expect(row.last).not.toBeNull();
    expect(row.first!.total + row.last!.total).toBe(row.total);
    expect(row.first).toEqual({ total: 2, winRate: 50, profitFactor: 2 });
    expect(row.last).toEqual({ total: 2, winRate: 100, profitFactor: 99.9 });
  });

  it('no split when splitAtMs is undefined', () => {
    const trades = [
      makeEvalTrade({ id: '1', nodeTypeKey: 'M5 RS BU', effectiveR: 1, netMoney: 2 }),
    ];
    const [row] = buildNodeTypeTable(trades, { minSample: 30 });
    expect(row.first).toBeNull();
    expect(row.last).toBeNull();
  });

  it('rows carry no verdict', () => {
    const trades = [
      makeEvalTrade({ id: '1', nodeTypeKey: 'M5 Origin(H4) BU', effectiveR: 2.5, netMoney: 8 }),
      makeEvalTrade({ id: '2', nodeTypeKey: 'M5 Origin(H4) BU', effectiveR: 2.5, netMoney: 8 }),
    ];
    const rows = buildNodeTypeTable(trades, { minSample: 30 });
    expect('verdict' in rows[0]).toBe(false);
  });

  it('legacy leaderboard now keys by nodeTypeKey', () => {
    const tWithKey = makeEvalTrade({
      id: '1',
      tfTag: 'M5',
      conciseRole: 'Origin-BU',
      nodeTypeKey: 'M5 Origin(H4) BU',
      effectiveR: 2,
      netMoney: 5,
    });
    const tWithoutKey = makeEvalTrade({
      id: '2',
      tfTag: 'M15',
      conciseRole: 'LS-BE',
      nodeTypeKey: undefined,
      effectiveR: 1,
      netMoney: 2,
    });

    const board = buildPatternKingsLeaderboard([tWithKey, tWithoutKey]);
    expect(board.map((r) => r.key)).toEqual(['M5 Origin(H4) BU', 'M15 | LS-BE']);
    expect('verdict' in board[0]).toBe(true);
  });

  it('20 000 trades under 200 ms', () => {
    const keys = [
      'M1 Mouth(H1) BU',
      'M1 Origin(M15)+Mouth(H1) BE',
      'M5 Origin(H4) BU',
      'M5 LS(H4) BE',
      'M5 DP(H1) BU',
      'M15 RS BU',
      'M15 S-Origin BE',
      'H1 Origin(H4) BU',
    ];
    const trades: EvaluatedMoneyTrade[] = new Array(20_000);
    for (let i = 0; i < 20_000; i++) {
      trades[i] = makeEvalTrade({
        id: `t_${i}`,
        nodeTypeKey: keys[i % keys.length],
        entryTimeMs: 1_700_000_000_000 + i * 60_000,
        effectiveR: i % 3 === 0 ? -1 : 1.5,
        netMoney: i % 3 === 0 ? -2 : 3,
        isOpen: i % 25 === 0,
      });
    }

    // Warm up JIT once
    buildNodeTypeTable(trades.slice(0, 40), {
      minSample: 30,
      splitAtMs: 1_700_000_500_000,
      moneyCfg: ZONE_MONEY_CFG,
    });

    const t0 = performance.now();
    // With the money config the zone drawdown (one simulator run per zone, M-05) is part of the time.
    const rows = buildNodeTypeTable(trades, {
      minSample: 30,
      splitAtMs: 1_700_800_000_000,
      moneyCfg: ZONE_MONEY_CFG,
    });
    const elapsedMs = performance.now() - t0;

    expect(rows).toHaveLength(keys.length);
    expect(elapsedMs, `measured ${elapsedMs.toFixed(1)} ms`).toBeLessThan(200);
  });

  it('groups by role_family and tf_role_family and filters by tf', () => {
    const trades = [
      makeEvalTrade({ id: '1', tfTag: 'M5', nodeTypeKey: 'M5 Origin(H4) BU', effectiveR: 2, netMoney: 4 }),
      makeEvalTrade({ id: '2', tfTag: 'M5', nodeTypeKey: 'M5 Origin(H1) BE', effectiveR: -1, netMoney: -2 }),
      makeEvalTrade({ id: '3', tfTag: 'M15', nodeTypeKey: 'M15 Origin(H4) BU', effectiveR: 1, netMoney: 2 }),
    ];

    const byRole = buildNodeTypeTable(trades, { minSample: 1, grouping: 'role_family' });
    expect(byRole).toHaveLength(1);
    expect(byRole[0].key).toBe('Origin');
    expect(byRole[0].total).toBe(3);

    const byTfRole = buildNodeTypeTable(trades, { minSample: 1, grouping: 'tf_role_family', tfFilter: 'M5' });
    expect(byTfRole).toHaveLength(1);
    expect(byTfRole[0].key).toBe('M5 · Origin');
    expect(byTfRole[0].total).toBe(2);
  });

  it('buildTimeframeSummary aggregates closed/open/WR/sumR per timeframe', () => {
    const trades = [
      makeEvalTrade({ id: '1', tfTag: 'M15', effectiveR: 2, netMoney: 4 }),
      makeEvalTrade({ id: '2', tfTag: 'M15', effectiveR: -1, netMoney: -2 }),
      makeEvalTrade({ id: '3', tfTag: 'M5', effectiveR: 1, netMoney: 2, isOpen: true }),
    ];
    const sum = buildTimeframeSummary(trades);
    expect(sum.map((s) => s.tfTag)).toEqual(['M15', 'M5']);
    expect(sum[0].total).toBe(2);
    expect(sum[0].winRate).toBe(50);
    expect(sum[1].total).toBe(0);
    expect(sum[1].open).toBe(1);
  });

  it('isTradeStillOpen returns true for live chart trade with isClosed=false and undefined isOpen', () => {
    const liveOpen = makeEvalTrade({ id: 'live_open', nodeTypeKey: 'M5 RS BU', effectiveR: 0, netMoney: 0 });
    delete (liveOpen.setup as { isOpen?: boolean }).isOpen;
    liveOpen.setup.isClosed = false;

    expect(isTradeStillOpen(liveOpen)).toBe(true);
    const [row] = buildNodeTypeTable([liveOpen], { minSample: 1 });
    expect(row.total).toBe(0);
    expect(row.open).toBe(1);
  });

  it('computes raw TP1..TP4 hit percentages independent of active exitModel', () => {
    const rawHits = [4, 2, 1, 0];
    const trades = rawHits.map((rawHit, idx) => {
      const tr = makeEvalTrade({
        id: `tp_${idx}`,
        nodeTypeKey: 'M5 Origin(H4) BU',
        effectiveR: rawHit >= 1 ? 1 : -1,
        netMoney: rawHit >= 1 ? 2 : -2,
      });
      // Simulate fixed_1r clamped EvaluatedMoneyTrade while slModes.atr_buffer keeps structural hitTP
      tr.hitTP = rawHit >= 1 ? 1 : 0;
      tr.setup.slModes.atr_buffer = {
        ...tr.setup.slModes.atr_buffer,
        hitTP: rawHit,
        isClosed: true,
        scaleOutHitTP: rawHit,
        scaleOutAvgR: rawHit >= 4 ? 2.5 : rawHit === 2 ? 1.25 : rawHit === 1 ? 0.25 : -1,
      };
      return tr;
    });

    const [row] = buildNodeTypeTable(trades, { minSample: 1, slMode: 'atr_buffer' });
    expect(row.tp1Pct).toBe(75);
    expect(row.tp2Pct).toBe(50);
    expect(row.tp3Pct).toBe(25);
    expect(row.tp4Pct).toBe(25);
  });

  it('suggests scale_50_tp1_50_tp2 as bestExitModel when all trades only reach TP1 and reverse before TP2', () => {
    const trades = [0, 1, 2].map((idx) => {
      const tr = makeEvalTrade({
        id: `tp1_only_${idx}`,
        nodeTypeKey: 'M5 DP(H1) BU',
        effectiveR: 0.25,
        netMoney: 0.5,
      });
      tr.setup.hitTP = 1;
      tr.setup.slModes.atr_buffer = {
        ...tr.setup.slModes.atr_buffer,
        hitTP: 1,
        isClosed: true,
        stoppedOut: true,
        standardR: -1,
        scaleOutHitTP: 1,
        scaleOutAvgR: 0.25,
        scaleOutClosed: true,
        beOnlyHitTP: 1,
        beOnlyClosed: true,
      };
      return tr;
    });

    const [row] = buildNodeTypeTable(trades, { minSample: 1, slMode: 'atr_buffer' });
    expect(row.bestExitModel).toBe('scale_50_tp1_50_tp2');
    expect(row.bestExitShortLabel).toBe('50/50 TP2');
  });

  it('converts UTC hours to Iran (UTC+03:30) and defines all 6 market session presets', () => {
    expect(utcHourToIranLabel(0)).toBe('03:30');
    expect(utcHourToIranLabel(7)).toBe('10:30');
    expect(utcHourToIranLabel(20)).toBe('23:30');
    expect(utcHourToIranLabel(21)).toBe('00:30');

    expect(MARKET_SESSION_PRESETS).toHaveLength(6);
    const byId = Object.fromEntries(MARKET_SESSION_PRESETS.map((s) => [s.id, s]));
    expect(byId.all_24h.hoursUtc).toHaveLength(24);
    expect(byId.no_rollover.hoursUtc).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
    expect(byId.london_ny.hoursUtc).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(byId.london_overlap.hoursUtc).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(byId.overlap_ny.hoursUtc).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(byId.peak_overlap.hoursUtc).toEqual([12, 13, 14, 15]);
  });

  it('computes tp5Pct, tp6Pct, avgMfeR, maxMfeR and picks scale_25_tp1_75_tp5 when trades reach TP5/TP6', () => {
    const rawHits = [6, 5, 2, 0];
    const mfeValues = [11.2, 6.8, 2.4, 0.4];
    const trades = rawHits.map((rawHit, idx) => {
      const tr = makeEvalTrade({
        id: `tp6_${idx}`,
        nodeTypeKey: 'M15 Origin(H4) BU',
        effectiveR: rawHit === 6 ? 3.4 : rawHit === 5 ? 2.8 : rawHit === 2 ? 1.25 : -1,
        netMoney: rawHit > 0 ? 5 : -2,
      });
      tr.rawHitTP = rawHit;
      tr.mfeR = mfeValues[idx];
      tr.setup.hitTP = rawHit;
      tr.setup.mfeR = mfeValues[idx];
      tr.setup.slModes.atr_buffer = {
        ...tr.setup.slModes.atr_buffer,
        hitTP: rawHit,
        isClosed: true,
        stoppedOut: rawHit < 6,
        standardR: rawHit === 6 ? 10 : -1,
        scaleOutHitTP: rawHit,
        scaleOutAvgR: rawHit === 6 ? 3.4 : rawHit === 5 ? 2.8 : rawHit === 2 ? 1.25 : -1,
        scaleOutClosed: true,
        beOnlyHitTP: rawHit,
        beOnlyClosed: true,
        mfeR: mfeValues[idx],
      };
      return tr;
    });

    const [row] = buildNodeTypeTable(trades, { minSample: 1, slMode: 'atr_buffer' });
    expect(row.tp4Pct).toBe(50);
    expect(row.tp5Pct).toBe(50);
    expect(row.tp6Pct).toBe(25);
    expect(row.avgMfeR).toBe(5.2);
    expect(row.maxMfeR).toBe(11.2);
    expect(row.bestExitModel).toBe('scale_25_tp1_75_tp5');
  });
});

describe('dashboardNodeTypes — weekly fields, zone drawdown and risk class', () => {
  const WEEK0 = Date.UTC(2024, 0, 1); // a Monday
  const WEEK_MS = 7 * 24 * 3_600_000;
  const inWeek = (w: number, hours = 10) => WEEK0 + (w - 1) * WEEK_MS + hours * 3_600_000;
  const mk = (id: string, key: string, week: number, net: number, extra: Partial<TradeFixtureOpts> = {}) =>
    makeEvalTrade({
      id,
      nodeTypeKey: key,
      entryTimeMs: inWeek(week),
      effectiveR: net > 0 ? 1 : -1,
      netMoney: net,
      ...extra,
    });
  const rowOf = (rows: ReturnType<typeof buildNodeTypeTable>, key: string) =>
    rows.find((r) => r.key === key)!;

  it('weekly fields per zone', () => {
    const trades = [
      mk('x1', 'X', 1, 4),
      mk('x2', 'X', 1, 4),
      mk('x3', 'X', 2, -4),
      mk('x4', 'X', 4, 4),
      mk('y1', 'Y', 6, 4, { tfTag: 'M15' }),
    ];
    const rows = buildNodeTypeTable(trades, { minSample: 30 });
    const x = rowOf(rows, 'X');
    expect([x.activeWeeks, x.profitableWeeks, x.totalWeeks, x.worstWeekMoney]).toEqual([3, 2, 6, -4]);
    const y = rowOf(rows, 'Y');
    expect([y.activeWeeks, y.totalWeeks]).toEqual([1, 6]);
  });

  // Real setups evaluated by the simulator: riskPips 10 x pip value 10 x lot 0.04 = 4 money per R.
  // Under scale_out_be a TP2 win is +1.25R = +5 (MAE 0.2R = 0.8), a TP1 win +0.25R = +1, a loss -1R = -4 (MAE 1R).
  const zoneSetup = (id: string, key: string, week: number, hit: number, open = false, maeR = 0.2, hours = 10) =>
    makeZoneSetup({ id, key, entryTimeMs: inWeek(week, hours), hit, open, maeR });
  const evalWith = (setups: SimulatedTradeSetup[]) =>
    computePortfolioSimulation(setups, ZONE_MONEY_CFG).evaluatedTrades;

  it('zone drawdown is the floating drawdown of the zone alone', () => {
    // Zone B by hand: loss entry 100-4=96 (4%), loss entry 96-4=92 (8%), win entry 92-0.8=91.2 -> 8.8%.
    const a = [2, 0, 0, 2, 0].map((h, i) => zoneSetup(`a${i}`, 'A', i + 1, h));
    const b = [0, 0, 2].map((h, i) => zoneSetup(`b${i}`, 'B', i + 1, h));
    const rows = buildNodeTypeTable(evalWith([...a, ...b]), { minSample: 30, moneyCfg: ZONE_MONEY_CFG });
    expect(rowOf(rows, 'B').zoneDdPct).toBe(8.8);
    expect(rowOf(rows, 'A').zoneDdPct).toBe(computePortfolioSimulation(a, ZONE_MONEY_CFG).kpis.maxEquityDdPct);
  });

  // 8 weeks, 6 wins and 2 losses (win rate 75). Worst floating fall: win entry after a loss, 105 -> 100.2 = 4.6%.
  const lowRiskZone = () =>
    evalWith([2, 0, 2, 2, 0, 2, 2, 2].map((h, i) => zoneSetup(`z${i}`, 'Z', i + 1, h)));

  it('risk class of a zone', () => {
    const [low] = buildNodeTypeTable(lowRiskZone(), { minSample: 30, moneyCfg: ZONE_MONEY_CFG });
    expect([low.activeWeeks, low.winRate, low.zoneDdPct, low.riskClass]).toEqual([8, 75, 4.6, 'low']);
    const [med] = buildNodeTypeTable(lowRiskZone(), {
      minSample: 30,
      moneyCfg: ZONE_MONEY_CFG,
      riskThresholds: { ...DEFAULT_RISK_THRESHOLDS, lowMaxEquityDdPct: 3 },
    });
    expect(med.riskClass).toBe('medium');
  });

  it('a zone that lost money overall gets no risk class', () => {
    // 6 TP1 wins (+1), 2 losses (-4): win rate 75%, 8 active weeks, net -2
    const trades = evalWith([1, 1, 0, 1, 1, 0, 1, 1].map((h, i) => zoneSetup(`l${i}`, 'L', i + 1, h)));
    const [row] = buildNodeTypeTable(trades, { minSample: 30, moneyCfg: ZONE_MONEY_CFG });
    expect([row.winRate, row.activeWeeks, row.netMoney]).toEqual([75, 8, -2]);
    expect(row.zoneDdPct).not.toBeNull();
    expect(row.riskClass).toBeNull();
  });

  it('no money config', () => {
    const [row] = buildNodeTypeTable(lowRiskZone(), { minSample: 30 });
    expect(row.zoneDdPct).toBeNull();
    expect(row.riskClass).toBeNull();
    expect(row.activeWeeks).toBe(8);
    expect(row.profitableWeeks).toBe(6);
  });

  it('M-05: an open trade deep in loss counts in the zone drawdown, as in the simulator', () => {
    // The open trade (MAE 0.95R = 3.8) stays open to the end, so every later loss stacks on it.
    const setups = [
      zoneSetup('o', 'Z', 1, 0, true, 0.95),
      ...[2, 0, 2, 2, 2, 0, 2, 2].map((h, i) => zoneSetup(`z${i}`, 'Z', i + 1, h)),
    ];
    const sim = computePortfolioSimulation(setups, ZONE_MONEY_CFG);
    const [row] = buildNodeTypeTable(sim.evaluatedTrades, { minSample: 1, moneyCfg: ZONE_MONEY_CFG });
    expect(row.open).toBe(1);
    expect(sim.kpis.maxEquityDdPct).toBeGreaterThan(5); // closed trades alone fall only 4%
    expect(row.zoneDdPct).toBe(sim.kpis.maxEquityDdPct);
  });

  it('M-05: the zone risk badge equals the smart analyzer badge for the same single-zone strategy', () => {
    const setups = [
      zoneSetup('o', 'M5 Origin(H4) BU', 1, 0, true, 0.95, 9),
      // 6 weeks of win, win, loss, win at 10..13 UTC
      ...Array.from({ length: 24 }, (_, i) =>
        zoneSetup(`z${i}`, 'M5 Origin(H4) BU', Math.floor(i / 4) + 1, i % 4 === 2 ? 0 : 2, false, 0.2, 10 + (i % 4))
      ),
    ];
    const cats = extractStrategyCategories({
      rawSetups: setups,
      moneyCfg: ZONE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      topNPerCategory: 1000,
    });
    // The scale-out strategy that keeps every trade of the zone (its session covers all entry hours 9..13).
    // The search keeps only its best candidates, so take whichever stop mode it kept; the table then uses that one.
    const profile = [...cats.low, ...cats.medium, ...cats.high].find(
      (p) => [9, 10, 11, 12, 13].every((h) => p.allowedHours.includes(h))
    );
    expect(profile).toBeDefined();
    const cfg: DashboardMoneyConfig = {
      ...ZONE_MONEY_CFG,
      slModeOverride: profile!.slMode,
      exitModel: profile!.exitModel,
    };
    const trades = computePortfolioSimulation(setups, cfg).evaluatedTrades;
    const [row] = buildNodeTypeTable(trades, {
      minSample: 1,
      slMode: profile!.slMode,
      moneyCfg: cfg,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(row.zoneDdPct).toBe(profile!.maxEquityDdPct);
    expect(row.riskClass).toBe(profile!.riskClass);
    expect(row.riskClass).toBe('medium'); // closed trades alone would say low
  });

  it('gives riskClass null when a zone fails high-risk limits and matches analyzer when ddUnit is usd', () => {
    const trades = lowRiskZone(); // 8 weeks, 75% win rate, 4.6% DD ($4.60 on $100)
    const [rejectedByHigh] = buildNodeTypeTable(trades, {
      minSample: 30,
      moneyCfg: ZONE_MONEY_CFG,
      riskThresholds: {
        ...DEFAULT_RISK_THRESHOLDS,
        lowMinWinRate: 90,
        medMinWinRate: 85,
        highMinWinRate: 80,
      },
    });
    expect(rejectedByHigh.riskClass).toBeNull();

    const [acceptedByUsd] = buildNodeTypeTable(trades, {
      minSample: 30,
      moneyCfg: ZONE_MONEY_CFG,
      riskThresholds: {
        ...DEFAULT_RISK_THRESHOLDS,
        lowDdUnit: 'usd',
        lowMaxEquityDdPct: 0.1,
        lowMaxEquityDdMoney: 5,
      },
    });
    expect(acceptedByUsd.riskClass).toBe('low');

    const [rejectedByUsd] = buildNodeTypeTable(trades, {
      minSample: 30,
      moneyCfg: ZONE_MONEY_CFG,
      riskThresholds: {
        ...DEFAULT_RISK_THRESHOLDS,
        lowDdUnit: 'usd',
        lowMaxEquityDdPct: 100,
        lowMaxEquityDdMoney: 3,
        medDdUnit: 'usd',
        medMaxEquityDdMoney: 3,
        highDdUnit: 'usd',
        highMaxEquityDdMoney: 3,
      },
    });
    expect(rejectedByUsd.riskClass).toBeNull();
  });

  it('only open trades', () => {
    const [row] = buildNodeTypeTable(
      [mk('o1', 'O', 1, 4, { isOpen: true }), mk('o2', 'O', 2, -4, { isOpen: true })],
      { minSample: 30, moneyCfg: ZONE_MONEY_CFG }
    );
    expect(row.activeWeeks).toBe(0);
    expect(row.profitableWeeksPct).toBeNull();
    expect(row.zoneDdPct).toBeNull();
    expect(row.riskClass).toBeNull();
  });

  it('total weeks ignore tfFilter', () => {
    const trades = [
      mk('x1', 'X', 1, 4, { tfTag: 'M5' }),
      mk('y1', 'Y', 6, 4, { tfTag: 'M15' }),
    ];
    const rows = buildNodeTypeTable(trades, { minSample: 30, tfFilter: 'M5' });
    expect(rows).toHaveLength(1);
    expect(rows[0].totalWeeks).toBe(6);
  });
});
