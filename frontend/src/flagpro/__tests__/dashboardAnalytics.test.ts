import { describe, expect, it } from 'vitest';
import {
  buildAntiSlFilterAudit,
  buildChainAnalytics,
  buildFourSlModeBattle,
  buildPatternKingsLeaderboard,
  buildPeriodBreakdowns,
  buildScaleOutComparison,
  classifyOutcome,
  computePortfolioSimulation,
  DashboardMoneyConfig,
  defaultPipValuePerStdLot,
  resolveEffectiveRForExitModel,
} from '../dashboard/analyticsEngine';
import { analyzeBacktestRun } from '../dashboard/backtestAnalyzer';
import { buildNodeTypeTable } from '../dashboard/nodeTypeTable';
import { simulateSingleNodeTrade } from '../engine/singleNodeSim';
import {
  formatPickedKingsCsv,
  isQualifiedGoldenKing,
} from '../engine/tradeFilters';
import { Candle } from '../../types/chart';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
} from '../types';
import {
  runPassportPipeline,
  runVisibleRolesPipeline,
} from './fixtures/legacyPipelines';

const BASE_CFG: DashboardMoneyConfig = {
  startingBalance: 100,
  lotSize: 0.04,
  pipValuePerStdLot: 10,
  commissionPerLot: 6,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

function makeSlOutcome(
  mode: StopLossMode,
  isClosed: boolean,
  exitTimeMs: number,
  hitTP: number,
  scaleOutAvgR: number
): SingleSlModeOutcome {
  return {
    mode,
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 5,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: isClosed ? (hitTP > 0 ? 2005 : 1995) : 0,
    standardR: isClosed ? (hitTP > 0 ? hitTP : -1) : 0,
    scaleOutHitTP: hitTP,
    scaleOutAvgR,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : isClosed ? 'Loss_SL' : 'Open_Trade',
  };
}

function makeSyntheticSetup(
  idx: number,
  entryTimeMs: number,
  exitTimeMs: number,
  hitTP: number,
  isClosed: boolean
): SimulatedTradeSetup {
  const scaleOutAvgR =
    hitTP >= 4 ? 2.5 : hitTP === 3 ? 2.0 : hitTP === 2 ? 1.25 : hitTP === 1 ? 0.25 : isClosed ? -1 : 0;
  return {
    id: `tr_${idx}`,
    boxId: `box_${idx}`,
    boxName: `Box ${idx}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H1',
    tf: '5m',
    tfTag: 'M5',
    isBuy: true,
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
    tp1TimeMs: hitTP >= 1 ? exitTimeMs : 0,
    tp2TimeMs: hitTP >= 2 ? exitTimeMs : 0,
    tp3TimeMs: hitTP >= 3 ? exitTimeMs : 0,
    tp4TimeMs: hitTP >= 4 ? exitTimeMs : 0,
    hitTP,
    isClosed,
    exitTimeMs,
    realizedR: isClosed ? (hitTP > 0 ? hitTP : -1) : 0,
    scaleOutAvgR,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    slModes: {
      fixed_pips: makeSlOutcome('fixed_pips', isClosed, exitTimeMs, hitTP, scaleOutAvgR),
      atr_buffer: makeSlOutcome('atr_buffer', isClosed, exitTimeMs, hitTP, scaleOutAvgR),
      pure_atr: makeSlOutcome('pure_atr', isClosed, exitTimeMs, hitTP, scaleOutAvgR),
      box_percent: makeSlOutcome('box_percent', isClosed, exitTimeMs, hitTP, scaleOutAvgR),
    },
    color: '#38bdf8',
  };
}

/** Exact O(n^2) concurrency loop captured before Task 1 optimization. */
function referenceConcurrency(sorted: SimulatedTradeSetup[]): {
  max: number;
  sum: number;
  perTrade: number[];
} {
  let sumConcurrent = 0;
  let maxConcurrent = 0;
  const perTrade: number[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    let concurrent = 1;
    for (let j = 0; j < i; j++) {
      const prev = sorted[j];
      const prevEnd =
        prev.exitTimeMs > prev.entryTimeMs
          ? prev.exitTimeMs
          : Number.MAX_SAFE_INTEGER;
      if (prev.entryTimeMs <= s.entryTimeMs && prevEnd > s.entryTimeMs) {
        concurrent++;
      }
    }
    sumConcurrent += concurrent;
    if (concurrent > maxConcurrent) maxConcurrent = concurrent;
    perTrade.push(concurrent);
  }

  return { max: maxConcurrent, sum: sumConcurrent, perTrade };
}

function makeSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function generateRandomTrades(count: number, seed = 42): SimulatedTradeSetup[] {
  const rng = makeSeededRng(seed);
  const baseMs = 1_700_000_000_000;
  const trades: SimulatedTradeSetup[] = [];

  for (let i = 0; i < count; i++) {
    // Include equal entry times by quantizing buckets and occasionally reusing previous entryTimeMs
    const reusePrev = i > 0 && rng() < 0.15;
    const entryTimeMs = reusePrev
      ? trades[i - 1].entryTimeMs
      : baseMs + Math.floor(rng() * 5_000) * 60_000;

    const r = rng();
    let exitTimeMs: number;
    let isClosed: boolean;
    if (r < 0.12) {
      // Never-closing / open trade (exit == 0 or exit < entry)
      exitTimeMs = r < 0.06 ? 0 : entryTimeMs - 60_000;
      isClosed = false;
    } else if (r < 0.22) {
      // exit == entry (counts as never closing per legacy rule)
      exitTimeMs = entryTimeMs;
      isClosed = false;
    } else {
      exitTimeMs = entryTimeMs + Math.floor(1 + rng() * 120) * 60_000;
      isClosed = true;
    }

    const hitTP = isClosed ? Math.floor(rng() * 5) : 0;
    trades.push(makeSyntheticSetup(i, entryTimeMs, exitTimeMs, hitTP, isClosed));
  }

  return trades;
}

describe('dashboardAnalytics — linear-time concurrency & backward-compatible guards', () => {
  it('gives the same max and average concurrency as the reference on 2 000 random trades', () => {
    const trades = generateRandomTrades(2_000, 20261201);
    const sorted = [...trades].sort((a, b) => a.entryTimeMs - b.entryTimeMs);
    const ref = referenceConcurrency(sorted);

    const sim = computePortfolioSimulation(trades, BASE_CFG);
    const expectedAvg = Number((ref.sum / sorted.length).toFixed(1));

    expect(sim.kpis.maxConcurrent).toBe(ref.max);
    expect(sim.kpis.avgConcurrent).toBe(expectedAvg);
    expect(sim.curve.filter((pt) => pt.event === 'entry').map((pt) => pt.concurrentOpen)).toEqual(ref.perTrade);
  });

  it('all other kpis are unchanged on the legacy fixtures', () => {
    const passportSnap = runPassportPipeline();
    const visibleSnap = runVisibleRolesPipeline();

    const simPassport = computePortfolioSimulation(passportSnap.allEvaluatedTrades, BASE_CFG);
    const sortedPassport = [...passportSnap.allEvaluatedTrades].sort(
      (a, b) => a.entryTimeMs - b.entryTimeMs
    );
    const refPassport = referenceConcurrency(sortedPassport);
    expect(simPassport.kpis.maxConcurrent).toBe(refPassport.max);
    expect(simPassport.kpis.avgConcurrent).toBe(
      sortedPassport.length > 0
        ? Number((refPassport.sum / sortedPassport.length).toFixed(1))
        : 0
    );

    expect(simPassport.kpis).toEqual({
      startingBalance: 100,
      finalBalance: 100,
      peakBalance: 100,
      netProfit: 0,
      netProfitPct: 0,
      grossProfit: 0,
      grossLoss: 0,
      profitFactor: 0,
      maxDdMoney: 0,
      maxDdPct: 0,
      maxEquityDdMoney: 0,
      maxEquityDdPct: 0,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      breakevenTrades: 0,
      closedTrades: 0,
      openTrades: 0,
      winRate: 0,
      avgTradeMoney: 0,
      avgTradeR: 0,
      totalNetR: 0,
      maxConcurrent: 0,
      avgConcurrent: 0,
      maxConsecLosses: 0,
      maxConsecWins: 0,
    });

    const simVisible = computePortfolioSimulation(visibleSnap.allEvaluatedTrades, BASE_CFG);
    const sortedVisible = [...visibleSnap.allEvaluatedTrades].sort(
      (a, b) => a.entryTimeMs - b.entryTimeMs
    );
    const refVisible = referenceConcurrency(sortedVisible);
    expect(simVisible.kpis.maxConcurrent).toBe(refVisible.max);
    expect(simVisible.curve.filter((p) => p.event === 'entry').map((p) => p.concurrentOpen)).toEqual(refVisible.perTrade);
  });

  it('20 000 trades finish in under 300 ms', () => {
    const trades = generateRandomTrades(20_000, 99);
    // Warm up JIT once on a tiny input
    computePortfolioSimulation(trades.slice(0, 50), BASE_CFG);

    const t0 = performance.now();
    const sim = computePortfolioSimulation(trades, BASE_CFG);
    const elapsedMs = performance.now() - t0;

    expect(sim.evaluatedTrades.length).toBe(20_000);
    expect(elapsedMs).toBeLessThan(300);
  });

  it('handles older stored trade records missing slModes and passport without throwing', () => {
    const rawOld = makeSyntheticSetup(1, 1_700_000_000_000, 1_700_000_600_000, 2, true);
    const legacyRecord = {
      ...rawOld,
      slModes: undefined as unknown as SimulatedTradeSetup['slModes'],
      passport: undefined,
    };

    const sim = computePortfolioSimulation([legacyRecord], BASE_CFG);
    expect(sim.evaluatedTrades).toHaveLength(1);

    const battle = buildFourSlModeBattle([legacyRecord], BASE_CFG);
    expect(battle).toHaveLength(4);
    expect(battle.every((b) => b.kpis.totalTrades === 0)).toBe(true);

    expect(() => buildScaleOutComparison([legacyRecord], BASE_CFG)).not.toThrow();
    expect(() => buildAntiSlFilterAudit([legacyRecord], BASE_CFG)).not.toThrow();
    expect(() => buildPeriodBreakdowns(sim.evaluatedTrades)).not.toThrow();
    expect(() => buildChainAnalytics(sim.evaluatedTrades)).not.toThrow();
    expect(() => buildPatternKingsLeaderboard(sim.evaluatedTrades)).not.toThrow();
  });

  it('computes accurate effective R across all common partial-TP & break-even exit models', () => {
    const tp2Trade = makeSyntheticSetup(1, 1_700_000_000_000, 1_700_000_600_000, 2, true);
    const tp3Trade = makeSyntheticSetup(2, 1_700_001_000_000, 1_700_001_600_000, 3, true);
    const tp1BeTrade = makeSyntheticSetup(3, 1_700_002_000_000, 1_700_002_600_000, 1, true);
    const lossTrade = makeSyntheticSetup(4, 1_700_003_000_000, 1_700_003_600_000, 0, true);

    const rows = buildScaleOutComparison(
      [tp2Trade, tp3Trade, tp1BeTrade, lossTrade],
      BASE_CFG
    );
    expect(rows.length).toBeGreaterThanOrEqual(10);

    const byModel = Object.fromEntries(rows.map((r) => [r.model, r.kpis.totalNetR]));
    // tp2Trade: 1.75, tp3Trade: 1.75, tp1BeTrade: 0.25, loss: -1 => 2.75
    expect(byModel.scale_25_tp1_75_tp2).toBeCloseTo(2.75, 2);
    // tp2Trade: 1.5, tp3Trade: 1.5, tp1BeTrade: 0.5, loss: -1 => 2.5
    expect(byModel.scale_50_tp1_50_tp2).toBeCloseTo(2.5, 2);
    // tp2Trade: 0.25, tp3Trade: 2.5, tp1BeTrade: 0.25, loss: -1 => 2.0
    expect(byModel.scale_25_tp1_75_tp3).toBeCloseTo(2.0, 2);
    // tp2Trade: 0.5, tp3Trade: 2.0, tp1BeTrade: 0.5, loss: -1 => 2.0
    expect(byModel.scale_50_tp1_50_tp3).toBeCloseTo(2.0, 2);
    // tp2Trade: 2.0, tp3Trade: 2.0, tp1BeTrade: 0, loss: -1 => 3.0
    expect(byModel.be_tp1_full_tp2).toBeCloseTo(3.0, 2);
  });

  it('captures MT5-style floating Equity Drawdown when winning trades dipped near SL', () => {
    const t = makeSyntheticSetup(1, 1_700_000_000_000, 1_700_000_600_000, 2, true);
    t.slModes.atr_buffer.maeR = 0.85;
    const sim = computePortfolioSimulation([t], BASE_CFG);

    // Balance DD is $0 because the single trade closed in profit
    expect(sim.kpis.maxDdMoney).toBe(0);
    // Equity DD must reflect the 0.85R floating dip (risk = 5 pips * $10 * 0.04 = $2 => $1.70)
    expect(sim.kpis.maxEquityDdMoney).toBeCloseTo(1.7, 2);
    expect(sim.kpis.maxEquityDdPct).toBeCloseTo(1.7, 1);

    // Curve points themselves must carry the floating equity dip & trade MAE for chart rendering
    expect(sim.curve[1].ddMoney).toBe(0);
    expect(sim.curve[1].floatingEquity).toBeCloseTo(98.3, 2);
    expect(sim.curve[1].equityHwm).toBe(100);
    expect(sim.curve[1].equityDdMoney).toBeCloseTo(1.7, 2);
    expect(sim.curve[1].equityDdPct).toBeCloseTo(1.7, 1);
    expect(sim.curve[1].tradeMaeMoney).toBeCloseTo(1.7, 2);
    expect(sim.curve[1].tradeMaeR).toBeCloseTo(0.85, 2);
  });

  it('stacks concurrent open winning trades MAE onto floatingEquity curve points', () => {
    const w1 = makeSyntheticSetup(1, 1_700_000_000_000, 1_700_000_600_000, 2, true);
    w1.slModes.atr_buffer.maeR = 0.8;
    const w2 = makeSyntheticSetup(2, 1_700_000_300_000, 1_700_000_900_000, 2, true);
    w2.slModes.atr_buffer.maeR = 0.9;
    const sim = computePortfolioSimulation([w1, w2], BASE_CFG);

    // Realized balance went straight up ($0 balance DD) while overlapping trades pulled floating equity down 1.7R ($3.40)
    expect(sim.kpis.maxDdMoney).toBe(0);
    expect(sim.kpis.maxEquityDdMoney).toBeCloseTo(3.4, 2);
    expect(sim.curve[2].floatingEquity).toBeCloseTo(96.6, 2);
    expect(sim.curve[2].equityDdMoney).toBeCloseTo(3.4, 2);
    expect(sim.curve[2].tradeMaeR).toBeCloseTo(0.9, 2);
    expect(sim.curve[2].tradeMaeMoney).toBeCloseTo(1.8, 2);
  });

  it('does not double-count realized SL losses in floating Equity DD when trades overlap', () => {
    const l1 = makeSyntheticSetup(1, 1_700_000_000_000, 1_700_000_600_000, 0, true);
    const l2 = makeSyntheticSetup(2, 1_700_000_300_000, 1_700_000_900_000, 0, true);
    const sim = computePortfolioSimulation([l1, l2], BASE_CFG);

    // Two losing trades of $2 risk + $0.24 commission each = $4.48 total loss, never $6.24!
    expect(sim.kpis.maxDdMoney).toBeCloseTo(4.48, 2);
    expect(sim.kpis.maxEquityDdMoney).toBeCloseTo(4.48, 2);
  });

  it('uses per-TP MAE (0) and per-mode tpTimes[0] under fixed_1r even if trade later hits SL and slModeOverride differs', () => {
    const baseTs = 1_700_000_000_000;
    const step = 300_000;
    const box: FlagBoxItem = {
      id: 'box_tp1_then_sl',
      tf: '5m',
      tfTag: 'M5',
      boxName: 'M5_Test',
      swingIdx: 1,
      isBullish: true,
      top: 2010,
      bottom: 2005,
      topPivotTimeMs: baseTs + step,
      bottomPivotTimeMs: baseTs + 2 * step,
      t1Ms: baseTs,
      t2Ms: baseTs + 10 * step,
      formationTimeMs: baseTs + 2 * step,
      confirmationTimeMs: baseTs + 3 * step,
      isMitigated: false,
      baseColor: '#00e676',
      baseWidth: 1,
      baseStyle: 'solid',
      isOInner: false,
      isOInnerBull: false,
      originSourceTfTag: '',
      isPreIP: false,
      isLSBull: false,
      lsSourceTfTag: '',
      targetIPTimeMs: 0,
      targetIPIsHigh: false,
      isBOFlag: false,
      isRSBull: false,
      rsTags: [],
      isSwap: false,
      isSwapBull: false,
      swapSourceRole: '',
      hasTradeEntered: false,
      passesRoleFilter: true,
      conciseRoleTag: 'Flag-BU',
      fullChainRoleTag: 'Flag-BU',
      displayLabel: 'M5 BU',
      nodeTypeKey: 'M5 BU',
      drawColor: '#00e676',
      drawWidth: 1,
      drawStyle: 'solid',
      isMacro: false,
    };

    const series: Candle[] = [];
    for (let i = 0; i < 11; i++) {
      const ts = baseTs + i * step;
      if (i === 4) {
        series.push({ timestamp: ts, open: 2010, high: 2016, low: 2009.5, close: 2015, volume: 100 });
      } else if (i === 5) {
        series.push({ timestamp: ts, open: 2015, high: 2016, low: 2012, close: 2014, volume: 100 });
      } else if (i === 6) {
        series.push({ timestamp: ts, open: 2014, high: 2014, low: 2010, close: 2012, volume: 100 });
      } else if (i === 7) {
        // Reaches TP1 cleanly without any adverse excursion below entry (2010)
        series.push({ timestamp: ts, open: 2012, high: 2016.5, low: 2011, close: 2016, volume: 100 });
      } else if (i === 8) {
        series.push({ timestamp: ts, open: 2016, high: 2016.5, low: 2011, close: 2012, volume: 100 });
      } else if (i >= 9) {
        // Drops below SL 2 candles after TP1
        series.push({ timestamp: ts, open: 2012, high: 2012, low: 1990, close: 1992, volume: 100 });
      } else {
        series.push({ timestamp: ts, open: 2008, high: 2009.5, low: 2006, close: 2008, volume: 100 });
      }
    }

    const trade = simulateSingleNodeTrade({
      box,
      isBuy: true,
      originAnchorPrice: 0,
      entrySeries: series,
      exitSeries: series,
      atrSeries: series,
      settings: { ...DEFAULT_FLAGPRO_SETTINGS, slMode: 'atr_buffer', slFixedPips: 10 },
      pointSize: 0.01,
      pipSize: 0.1,
      digits: 2,
      spreadPriceOverride: 0,
    });
    expect(trade).not.toBeNull();

    const resolved = resolveEffectiveRForExitModel(trade!, 'fixed_1r', 'fixed_pips');
    expect(resolved.effectiveR).toBe(1);
    expect(resolved.maeR).toBe(0);
    expect(resolved.effectiveExitTimeMs).toBe(baseTs + 7 * step);

    const sim = computePortfolioSimulation([trade!], {
      ...BASE_CFG,
      exitModel: 'fixed_1r',
      slModeOverride: 'fixed_pips',
    });
    expect(sim.evaluatedTrades[0].effectiveR).toBe(1);
    expect(sim.curve[1].tradeMaeR).toBe(0);
    expect(sim.kpis.maxEquityDdMoney).toBe(0);
  });

  it('treats scaleOutClosed trade (isOpen=true because TP4 not hit) as closed across sim, nodeTypeTable, and analyzer', () => {
    const t0 = 1_700_000_000_000;
    const setup = makeSyntheticSetup(1, t0, 0, 1, false) as SimulatedTradeSetup & { isOpen?: boolean };
    setup.isOpen = true;
    setup.nodeTypeKey = 'M5 Origin(H4) BU';
    setup.slModes.atr_buffer = {
      ...setup.slModes.atr_buffer,
      hitTP: 1,
      isClosed: false,
      exitTimeMs: 0,
      scaleOutHitTP: 1,
      scaleOutAvgR: 0.25,
      scaleOutClosed: true,
      scaleOutExitTimeMs: t0 + 600_000,
    };

    const sim = computePortfolioSimulation([setup], BASE_CFG);
    expect(sim.evaluatedTrades[0].isClosed).toBe(true);
    expect(sim.evaluatedTrades[0].exitTimeMs).toBe(t0 + 600_000);
    expect(sim.kpis.wins).toBe(1);

    const rows = buildNodeTypeTable(sim.evaluatedTrades, { minSample: 1 });
    expect(rows[0].total).toBe(1);
    expect(rows[0].open).toBe(0);

    const analysis = analyzeBacktestRun({
      trades: sim.evaluatedTrades,
      minTimeMs: t0,
      maxTimeMs: t0 + 1_200_000,
      minSample: 1,
      grouping: 'exact',
    });
    expect(analysis.totalClosed).toBe(1);
    expect(analysis.totalOpen).toBe(0);
  });

  it('does not deduct commission from closed balance or grossLoss for truly open trades', () => {
    const t0 = 1_700_000_000_000;
    const openSetup = makeSyntheticSetup(1, t0, 0, 0, false);
    const sim = computePortfolioSimulation([openSetup], BASE_CFG);

    expect(sim.evaluatedTrades[0].isClosed).toBe(false);
    expect(sim.kpis.finalBalance).toBe(100);
    expect(sim.kpis.grossLoss).toBe(0);
    expect(sim.kpis.netProfit).toBe(0);
  });

  it('uses resolved.effectiveExitTimeMs in openExitHeap for concurrent open trade count', () => {
    const t0 = 1_700_000_000_000;
    const tr1 = makeSyntheticSetup(1, t0, t0 + 6_000_000, 1, true);
    tr1.slModes.atr_buffer = {
      ...tr1.slModes.atr_buffer,
      scaleOutHitTP: 1,
      scaleOutAvgR: 0.25,
      scaleOutClosed: true,
      scaleOutExitTimeMs: t0 + 600_000, // Closed on scale_out_be at +10m, long before +100m
    };
    const tr2 = makeSyntheticSetup(2, t0 + 3_000_000, t0 + 4_000_000, 1, true);
    tr2.slModes.atr_buffer = {
      ...tr2.slModes.atr_buffer,
      scaleOutHitTP: 1,
      scaleOutAvgR: 0.25,
      scaleOutClosed: true,
      scaleOutExitTimeMs: t0 + 3_600_000,
    };

    const sim = computePortfolioSimulation([tr1, tr2], BASE_CFG);
    expect(sim.kpis.maxConcurrent).toBe(1);
    expect(sim.curve.filter((p) => p.event === 'entry')[1].concurrentOpen).toBe(1);
  });

  it('does not clamp riskPips at 60 and computes symbol-aware defaultPipValuePerStdLot', () => {
    const t0 = 1_700_000_000_000;
    const wideStop = makeSyntheticSetup(1, t0, t0 + 600_000, 0, true);
    wideStop.riskPips = 120;
    wideStop.slModes.atr_buffer.riskPips = 120;

    const sim = computePortfolioSimulation([wideStop], {
      ...BASE_CFG,
      lotSize: 0.04,
      pipValuePerStdLot: 10,
      commissionPerLot: 0,
    });

    expect(sim.evaluatedTrades[0].riskMoney).toBe(48);
    expect(sim.evaluatedTrades[0].netMoney).toBe(-48);

    expect(defaultPipValuePerStdLot('XAUUSD')).toBe(10);
    expect(defaultPipValuePerStdLot('EURUSD')).toBe(10);
    expect(defaultPipValuePerStdLot('USDJPY')).toBe(6.7);
    expect(defaultPipValuePerStdLot('BTCUSD')).toBe(1);
    expect(defaultPipValuePerStdLot('NAS100')).toBe(1);
    expect(defaultPipValuePerStdLot('US30')).toBe(1);
    expect(defaultPipValuePerStdLot('SPX500')).toBe(1);
  });

  it('matches new nodeTypeKey allowedKingsCsv exactly in isQualifiedGoldenKing and never produces undefined|...', () => {
    const csv = formatPickedKingsCsv(['M5 Origin(H4) BU', 'M15 S-Origin BE']);
    expect(csv).toBe('M5 Origin(H4) BU, M15 S-Origin BE');
    expect(csv).not.toContain('undefined|');
    expect(formatPickedKingsCsv(['M5 | Origin-BU'])).toBe('Origin-BU|M5');

    const settings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      onlyTradeKings: true,
      allowedKingsCsv: csv,
    };

    expect(
      isQualifiedGoldenKing('5m', 'Origin-BU', settings, 'M5 Origin(H4) BU')
    ).toBe(true);
    expect(
      isQualifiedGoldenKing('15m', 'S-Origin-BE', settings, 'M15 S-Origin BE')
    ).toBe(true);
    expect(
      isQualifiedGoldenKing('5m', 'Origin-BU', settings, 'M5 Origin(H1) BU')
    ).toBe(false);
    expect(
      isQualifiedGoldenKing('15m', 'Flag-BU', settings, 'M15 Flag BU')
    ).toBe(false);

    // Commas inside multi-TF parentheses must not split allowedKingsCsv entries
    const newCsv = formatPickedKingsCsv([
      'M5 ▲ Origin(H4,H1)/Swap1[Flag]',
      'M15 ▼ Swap2[Origin]',
    ]);
    const newSettings = {
      ...DEFAULT_FLAGPRO_SETTINGS,
      onlyTradeKings: true,
      allowedKingsCsv: newCsv,
    };
    expect(
      isQualifiedGoldenKing('5m', 'S-Origin-BU', newSettings, 'M5 ▲ Origin(H4,H1)/Swap1[Flag]')
    ).toBe(true);
    expect(
      isQualifiedGoldenKing('15m', 'S-Swap-G2-BE', newSettings, 'M15 ▼ Swap2[Origin]')
    ).toBe(true);
    expect(
      isQualifiedGoldenKing('5m', 'Origin-BU', newSettings, 'M5 ▲ Origin(H4)')
    ).toBe(false);
  });
});

describe('D-01 — runner win exit time', () => {
  function runnerSetup(beOnlyClosed: boolean, beOnlyExitTimeMs: number): SimulatedTradeSetup {
    const s = makeSyntheticSetup(1, 1_000, 90_000, 3, true);
    s.slModes!.atr_buffer = {
      ...s.slModes!.atr_buffer!,
      beOnlyHitTP: 3,
      beOnlyClosed,
      beOnlyExitTimeMs,
      beOnlyMaeR: 0.6,
      tpTimes: [2000, 5000, 7000, 0, 0, 0],
      maeBeforeTp: [0.2, 0.2, 0.3, 0, 0, 0],
    };
    return s;
  }

  it('uses the runner TP touch time, not the later BE-track exit', () => {
    const r = resolveEffectiveRForExitModel(runnerSetup(true, 90_000), 'scale_50_tp1_50_tp2', 'atr_buffer');
    expect(r.effectiveR).toBeCloseTo(1.5, 2);
    expect(r.effectiveExitTimeMs).toBe(5000);
    expect(r.maeR).toBe(0.2);
  });

  it('uses the runner TP touch time when the BE track never closed (exit 0)', () => {
    const r = resolveEffectiveRForExitModel(runnerSetup(false, 0), 'scale_50_tp1_50_tp2', 'atr_buffer');
    expect(r.effectiveExitTimeMs).toBe(5000);
  });
});

describe('D-05 — closed / open / break-even counts and averages', () => {
  const cfg: DashboardMoneyConfig = { ...BASE_CFG, commissionPerLot: 0 };

  function breakEven(idx: number, entry: number): SimulatedTradeSetup {
    const s = makeSyntheticSetup(idx, entry, entry + 5_000, 1, true);
    for (const m of Object.values(s.slModes!)) m.scaleOutAvgR = 0;
    s.scaleOutAvgR = 0;
    return s;
  }

  it('averages over closed trades only and reports the four counts', () => {
    const t0 = 1_700_000_000_000;
    const setups = [
      makeSyntheticSetup(1, t0, t0 + 1_000, 2, true),
      makeSyntheticSetup(2, t0 + 10_000, t0 + 11_000, 2, true),
      makeSyntheticSetup(3, t0 + 20_000, t0 + 21_000, 0, true),
      breakEven(4, t0 + 30_000),
      breakEven(5, t0 + 40_000),
      breakEven(6, t0 + 50_000),
      makeSyntheticSetup(7, t0 + 60_000, 0, 0, false),
      makeSyntheticSetup(8, t0 + 70_000, 0, 0, false),
    ];
    const { kpis } = computePortfolioSimulation(setups, cfg);
    expect(kpis.totalTrades).toBe(8);
    expect(kpis.closedTrades).toBe(6);
    expect(kpis.openTrades).toBe(2);
    expect(kpis.breakevenTrades).toBe(3);
    expect(kpis.wins).toBe(2);
    expect(kpis.losses).toBe(1);
    expect(kpis.winRate).toBe(66.7);
    // totalNetR = 2 * 1.25 - 1 = 1.5 over 6 closed trades
    expect(kpis.avgTradeR).toBe(0.25);
    expect(kpis.avgTradeMoney).toBeCloseTo(kpis.netProfit / 6, 2);
  });
});

describe('D-06 — win/loss classified by net money', () => {
  it('classifyOutcome: win > 0, loss < 0, break-even = 0', () => {
    expect(classifyOutcome(0.01)).toBe('win');
    expect(classifyOutcome(-0.01)).toBe('loss');
    expect(classifyOutcome(0)).toBe('breakeven');
    // Stopped at entry: commission makes the net negative, the trade is still break-even
    expect(classifyOutcome(-0.24, 0)).toBe('breakeven');
    expect(classifyOutcome(-0.09, 0.25)).toBe('loss');
  });

  it('a +0.25R trade eaten by commission is a loss, in kpis, evaluated trades, node table and pattern kings', () => {
    // risk 1.5 pips * 10 * 0.04 = 0.6 per R; +0.25R = 0.15; commission 0.24 -> net -0.09
    const t0 = 1_700_000_000_000;
    const s = makeSyntheticSetup(1, t0, t0 + 1_000, 1, true);
    for (const m of Object.values(s.slModes!)) m.riskPips = 1.5;
    const { kpis, evaluatedTrades } = computePortfolioSimulation([s], BASE_CFG);
    expect(evaluatedTrades[0].effectiveR).toBeCloseTo(0.25, 2);
    expect(evaluatedTrades[0].netMoney).toBeCloseTo(-0.09, 2);
    expect(evaluatedTrades[0].isWin).toBe(false);
    expect(kpis.wins).toBe(0);
    expect(kpis.losses).toBe(1);
    expect(kpis.grossLoss).toBeCloseTo(0.09, 2);
    expect(kpis.maxConsecLosses).toBe(1);
    const kings = buildPatternKingsLeaderboard(evaluatedTrades);
    expect(kings[0].wins).toBe(0);
    expect(kings[0].losses).toBe(1);
    const nodeRows = buildNodeTypeTable(evaluatedTrades, { minSample: 1 });
    expect(nodeRows[0].wins).toBe(0);
    expect(nodeRows[0].losses).toBe(1);
  });
});

describe('D-02 — equity curve follows the exit-time realised balance', () => {
  // risk 4 USD per trade: pips 4 -> 4 * 10 * 0.1 lot = 4; fixed_2r win = +8
  const cfg: DashboardMoneyConfig = {
    startingBalance: 100,
    lotSize: 0.1,
    pipValuePerStdLot: 10,
    commissionPerLot: 0,
    exitModel: 'fixed_2r',
    slModeOverride: 'atr_buffer',
  };

  function trade(idx: number, entry: number, exit: number, win: boolean): SimulatedTradeSetup {
    const s = makeSyntheticSetup(idx, entry, exit, win ? 2 : 0, true);
    s.riskPips = 4;
    for (const m of Object.values(s.slModes!)) {
      m.riskPips = 4;
      m.tpTimes = [exit, exit, 0, 0, 0, 0];
    }
    return s;
  }

  it('max curve drawdown equals kpis.maxDdMoney and peakBalance is the true realised peak', () => {
    const a = trade(1, 1, 1_000_000, false); // enters first, loses last-ish
    const b = trade(2, 10_000, 20_000, true);
    const c = trade(3, 30_000, 40_000, false);
    const { kpis, curve } = computePortfolioSimulation([a, b, c], cfg);

    // exit order: b +8 (108), c -4 (104), a -4 (100)
    expect(kpis.peakBalance).toBe(108);
    expect(kpis.maxDdMoney).toBe(8);
    expect(Math.max(...curve.map((p) => p.ddMoney))).toBe(kpis.maxDdMoney);
    expect(Math.max(...curve.map((p) => p.hwm))).toBe(kpis.peakBalance);
    expect(curve[curve.length - 1].balance).toBe(kpis.finalBalance);
    expect(kpis.finalBalance).toBe(100);
    expect(kpis.netProfit).toBe(0);
    // timestamps never go backwards
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i].timestampMs).toBeGreaterThanOrEqual(curve[i - 1].timestampMs);
    }
    // every trade has one entry and one exit point carrying it
    expect(curve.filter((p) => p.event === 'exit').map((p) => p.trade?.setup.id)).toEqual(['tr_2', 'tr_3', 'tr_1']);
  });
});

describe('D-04 — table pool with the active filter', () => {
  it('node-type table fed by the filtered simulation sums to kpis.totalTrades (closed + open)', () => {
    const t0 = 1_700_000_000_000;
    const setups = [
      makeSyntheticSetup(1, t0, t0 + 1_000, 2, true),
      makeSyntheticSetup(2, t0 + 10_000, t0 + 11_000, 0, true),
      makeSyntheticSetup(3, t0 + 20_000, 0, 0, false),
    ];
    const sim = computePortfolioSimulation(setups, BASE_CFG);
    const rows = buildNodeTypeTable(sim.evaluatedTrades, { minSample: 1 });
    const sum = rows.reduce((a, r) => a + r.total + r.open, 0);
    expect(sum).toBe(sim.kpis.totalTrades);
  });
});

describe('computePortfolioSimulation — collectTrades option', () => {
  it('returns per-trade results in kpisOnly mode without building the curve', () => {
    const base = 1_700_000_000_000;
    const min = 60_000;
    const setups = [
      makeSyntheticSetup(1, base, base + 10 * min, 2, true),
      makeSyntheticSetup(2, base + 20 * min, base + 30 * min, 0, true),
      makeSyntheticSetup(3, base + 40 * min, base + 55 * min, 4, true),
      makeSyntheticSetup(4, base + 50 * min, base + 70 * min, 0, true),
      makeSyntheticSetup(5, base + 80 * min, base + 90 * min, 1, true),
      makeSyntheticSetup(6, base + 100 * min, 0, 0, false),
    ];
    const a = computePortfolioSimulation(setups, BASE_CFG);
    const b = computePortfolioSimulation(setups, BASE_CFG, {
      kpisOnly: true,
      collectTrades: true,
    });
    const c = computePortfolioSimulation(setups, BASE_CFG, { kpisOnly: true });
    const pick = (r: typeof a) =>
      r.evaluatedTrades.map((t) => [t.setup.id, t.netMoney, t.isClosed]);

    expect(a.evaluatedTrades.length).toBe(6);
    expect(b.kpis).toEqual(a.kpis);
    expect(c.kpis).toEqual(a.kpis);
    expect(b.curve).toEqual([]);
    expect(pick(b)).toEqual(pick(a));
    expect(b.evaluatedTrades).toEqual(a.evaluatedTrades);
    expect(c.evaluatedTrades).toEqual([]);
  });
});

describe('M-03 — breakdown tables keep open trades out of the trade count', () => {
  const t0 = 1_700_000_000_000;
  const evaluate = (setups: SimulatedTradeSetup[]) =>
    computePortfolioSimulation(setups, BASE_CFG).evaluatedTrades;

  it('pattern kings: 2 closed + 1 open -> trades 2, openTrades 1; open trade adds no money/R/TP/MFE', () => {
    const closedOnly = evaluate([
      makeSyntheticSetup(1, t0, t0 + 1_000, 3, true),
      makeSyntheticSetup(2, t0 + 10_000, t0 + 11_000, 3, true),
    ]);
    const withOpen = evaluate([
      makeSyntheticSetup(1, t0, t0 + 1_000, 3, true),
      makeSyntheticSetup(2, t0 + 10_000, t0 + 11_000, 3, true),
      makeSyntheticSetup(3, t0 + 20_000, 0, 0, false),
    ]);
    const base = buildPatternKingsLeaderboard(closedOnly)[0];
    const row = buildPatternKingsLeaderboard(withOpen)[0];
    expect(row.trades).toBe(2);
    expect(row.openTrades).toBe(1);
    expect(row.verdict).toBe('king');
    expect({ ...row, openTrades: 0 }).toEqual({ ...base, openTrades: 0 });
  });

  it('pattern kings: 1 closed win + 1 open is no longer a king', () => {
    const rows = buildPatternKingsLeaderboard(
      evaluate([
        makeSyntheticSetup(1, t0, t0 + 1_000, 3, true),
        makeSyntheticSetup(2, t0 + 10_000, 0, 0, false),
      ])
    );
    expect(rows[0].trades).toBe(1);
    expect(rows[0].openTrades).toBe(1);
    expect(rows[0].verdict).not.toBe('king');
  });

  it('pattern kings: a group with only open trades keeps its row with trades 0', () => {
    const rows = buildPatternKingsLeaderboard(
      evaluate([makeSyntheticSetup(1, t0, 0, 0, false)])
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].trades).toBe(0);
    expect(rows[0].openTrades).toBe(1);
    expect(rows[0].netMoney).toBe(0);
    expect(rows[0].avgMfeR).toBe(0);
  });

  it('period breakdowns: 2 closed + 1 open -> trades 2, openTrades 1', () => {
    const p = buildPeriodBreakdowns(
      evaluate([
        makeSyntheticSetup(1, t0, t0 + 1_000, 3, true),
        makeSyntheticSetup(2, t0 + 10_000, t0 + 11_000, 0, true),
        makeSyntheticSetup(3, t0 + 20_000, 0, 0, false),
      ])
    );
    expect(p.byTimeframe).toHaveLength(1);
    expect(p.byTimeframe[0].trades).toBe(2);
    expect(p.byTimeframe[0].openTrades).toBe(1);
    expect(p.byTimeframe[0].wins).toBe(1);
    expect(p.byTimeframe[0].losses).toBe(1);
    expect(p.byWeek[0].trades).toBe(2);
    expect(p.byWeek[0].openTrades).toBe(1);
  });

  it('chain analytics: 2 closed + 1 open -> trades 2, openTrades 1', () => {
    const c = buildChainAnalytics(
      evaluate([
        makeSyntheticSetup(1, t0, t0 + 1_000, 3, true),
        makeSyntheticSetup(2, t0 + 10_000, t0 + 11_000, 0, true),
        makeSyntheticSetup(3, t0 + 20_000, 0, 0, false),
      ])
    );
    expect(c.byFractalAlignment[0].trades).toBe(2);
    expect(c.byFractalAlignment[0].openTrades).toBe(1);
    expect(c.byFractalChain[0].trades).toBe(2);
    expect(c.byFractalChain[0].openTrades).toBe(1);
  });
});

describe('Strategy Basket per-rule simulation, same-bar SL & nodeTypeTable sync', () => {
  it('executes each rule own slMode & exitModel with first-match-wins single entry per node and honors usePerRuleModels=false', () => {
    const t0 = Date.UTC(2026, 5, 8, 9, 0, 0);
    // Setup 1 matches BOTH rule1 (M5 Origin) and rule2 (all M5/M1) -> rule1 MUST win once
    const overlapSetup: SimulatedTradeSetup = {
      ...makeSyntheticSetup(101, t0, t0 + 300_000, 2, true),
      id: 'overlap_1',
      tf: '5m',
      tfTag: 'M5',
      nodeTypeKey: 'M5 Origin(H4) BU',
      conciseRole: 'Origin-BU',
      slModes: {
        fixed_pips: { ...makeSlOutcome('fixed_pips', true, t0 + 120_000, 3, 1.9), slPrice: 1998, riskPrice: 2, riskPips: 20, tpTimes: [t0 + 60_000, t0 + 120_000, t0 + 180_000, 0] },
        atr_buffer: { ...makeSlOutcome('atr_buffer', true, t0 + 300_000, 0, -1), slPrice: 1995, riskPrice: 5, riskPips: 50, outcomeLabel: 'Loss_SL' },
        pure_atr: makeSlOutcome('pure_atr', true, t0 + 300_000, 1, 0.25),
        box_percent: makeSlOutcome('box_percent', true, t0 + 300_000, 1, 0.25),
      },
    };
    // Setup 2 matches ONLY rule2 (M1 Flag) -> atr_buffer + fixed_1r -> +1R
    const m1Setup: SimulatedTradeSetup = {
      ...makeSyntheticSetup(102, t0 + 600_000, t0 + 900_000, 1, true),
      id: 'm1_only_2',
      tf: '1m',
      tfTag: 'M1',
      nodeTypeKey: 'M1 Flag-BU',
      conciseRole: 'Flag-BU',
      slModes: {
        fixed_pips: { ...makeSlOutcome('fixed_pips', true, t0 + 900_000, 0, -1), slPrice: 1998, riskPrice: 2, riskPips: 20, outcomeLabel: 'Loss_SL' },
        atr_buffer: { ...makeSlOutcome('atr_buffer', true, t0 + 700_000, 1, 0.25), slPrice: 1995, riskPrice: 5, riskPips: 50, tpTimes: [t0 + 700_000, 0, 0, 0] },
        pure_atr: makeSlOutcome('pure_atr', true, t0 + 900_000, 0, -1),
        box_percent: makeSlOutcome('box_percent', true, t0 + 900_000, 0, -1),
      },
    };
    // Setup 3 matches NO rule -> skipped when zoneFilter is active
    const excludedSetup: SimulatedTradeSetup = {
      ...makeSyntheticSetup(103, t0 + 1_200_000, t0 + 1_500_000, 2, true),
      id: 'excluded_3',
      tf: '15m',
      tfTag: 'M15',
      nodeTypeKey: 'M15 DP BU',
      conciseRole: 'DP-BU',
    };

    const filter = {
      allowedTfs: ['M1', 'M5'],
      allowedHours: [9],
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'exact' as const,
      rules: [
        {
          id: 'rule-1',
          label: 'M5 Origin',
          allowedTfs: ['M5'],
          allowedHours: [9],
          side: 'ALL' as const,
          selectedZoneKeys: ['M5 Origin(H4) BU'],
          grouping: 'exact' as const,
          slMode: 'fixed_pips' as const,
          exitModel: 'fixed_2r' as const,
        },
        {
          id: 'rule-2',
          label: 'M1+M5 CatchAll',
          allowedTfs: ['M1', 'M5'],
          allowedHours: [9],
          side: 'ALL' as const,
          selectedZoneKeys: [],
          grouping: 'exact' as const,
          slMode: 'atr_buffer' as const,
          exitModel: 'fixed_1r' as const,
        },
      ],
    };

    const perRuleSim = computePortfolioSimulation([overlapSetup, m1Setup, excludedSetup], {
      ...BASE_CFG,
      slModeOverride: 'pure_atr',
      exitModel: 'fixed_4r',
      zoneFilter: filter,
      usePerRuleModels: true,
    });

    expect(perRuleSim.kpis.totalTrades).toBe(2);
    expect(perRuleSim.evaluatedTrades).toHaveLength(2);
    expect(perRuleSim.evaluatedTrades[0].matchedRuleId).toBe('rule-1');
    expect(perRuleSim.evaluatedTrades[0].appliedSlMode).toBe('fixed_pips');
    expect(perRuleSim.evaluatedTrades[0].appliedExitModel).toBe('fixed_2r');
    expect(perRuleSim.evaluatedTrades[0].resolvedR).toBe(2);
    expect(perRuleSim.evaluatedTrades[0].riskPips).toBe(20);
    expect(perRuleSim.evaluatedTrades[0].resolvedSlPrice).toBe(1998);
    expect(perRuleSim.evaluatedTrades[0].resolvedExitPrice).toBe(2004);

    expect(perRuleSim.evaluatedTrades[1].matchedRuleId).toBe('rule-2');
    expect(perRuleSim.evaluatedTrades[1].appliedSlMode).toBe('atr_buffer');
    expect(perRuleSim.evaluatedTrades[1].appliedExitModel).toBe('fixed_1r');
    expect(perRuleSim.evaluatedTrades[1].resolvedR).toBe(1);
    expect(perRuleSim.evaluatedTrades[1].riskPips).toBe(50);

    // Global override mode forces pure_atr + fixed_4r onto both matched rules
    const globalSim = computePortfolioSimulation([overlapSetup, m1Setup, excludedSetup], {
      ...BASE_CFG,
      slModeOverride: 'pure_atr',
      exitModel: 'fixed_4r',
      zoneFilter: filter,
      usePerRuleModels: false,
    });
    expect(globalSim.evaluatedTrades).toHaveLength(2);
    expect(globalSim.evaluatedTrades[0].appliedSlMode).toBe('pure_atr');
    expect(globalSim.evaluatedTrades[0].appliedExitModel).toBe('fixed_4r');
    expect(globalSim.evaluatedTrades[1].appliedSlMode).toBe('pure_atr');
    expect(globalSim.evaluatedTrades[1].appliedExitModel).toBe('fixed_4r');

    // nodeTypeTable honors per-trade appliedSlMode/appliedExitModel in mixed pool & zoneDdPct
    const rows = buildNodeTypeTable(perRuleSim.evaluatedTrades, {
      minSample: 1,
      slMode: 'pure_atr',
      moneyCfg: {
        ...BASE_CFG,
        slModeOverride: 'pure_atr',
        exitModel: 'fixed_4r',
        zoneFilter: filter,
        usePerRuleModels: true,
      },
    });
    const m5Row = rows.find((r) => r.key === 'M5 Origin(H4) BU');
    const m1Row = rows.find((r) => r.key === 'M1 Flag-BU');
    expect(m5Row?.netMoney).toBe(perRuleSim.evaluatedTrades[0].netMoney);
    expect(m5Row?.tp3Pct).toBe(100); // fixed_pips hitTP=3 (whereas pure_atr had hitTP=1!)
    expect(m1Row?.netMoney).toBe(perRuleSim.evaluatedTrades[1].netMoney);
    expect(m1Row?.zoneDdPct).toBe(0);
  });

  it('closes same-bar stopouts (exitTimeMs === entryTimeMs) properly on equity curve and weekly breakdowns', () => {
    const entryMs = Date.UTC(2026, 5, 10, 12, 0, 0);
    const sameBarSl: SimulatedTradeSetup = {
      ...makeSyntheticSetup(201, entryMs, entryMs, 0, true),
      slModes: {
        fixed_pips: makeSlOutcome('fixed_pips', true, entryMs, 0, -1),
        atr_buffer: makeSlOutcome('atr_buffer', true, entryMs, 0, -1),
        pure_atr: makeSlOutcome('pure_atr', true, entryMs, 0, -1),
        box_percent: makeSlOutcome('box_percent', true, entryMs, 0, -1),
      },
    };
    const sim = computePortfolioSimulation([sameBarSl], {
      ...BASE_CFG,
      exitModel: 'fixed_2r',
    });
    expect(sim.kpis.closedTrades).toBe(1);
    expect(sim.kpis.losses).toBe(1);
    expect(sim.evaluatedTrades[0].isClosed).toBe(true);
    expect(sim.evaluatedTrades[0].exitTimeMs).toBe(entryMs);
    const exitPoint = sim.curve.find((p) => p.event === 'exit');
    expect(exitPoint?.timestampMs).toBe(entryMs);

    const breakdowns = buildPeriodBreakdowns(sim.evaluatedTrades);
    expect(breakdowns.byWeek).toHaveLength(1);
    expect(breakdowns.byWeek[0].trades).toBe(1);
    expect(breakdowns.byWeek[0].losses).toBe(1);
  });
});
