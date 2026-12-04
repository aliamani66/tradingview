import { describe, expect, it } from 'vitest';
import {
  computePortfolioSimulation,
  DashboardMoneyConfig,
  EvaluatedMoneyTrade,
  EXIT_STRATEGY_MODELS,
} from '../dashboard/analyticsEngine';
import {
  analyzeBacktestRun,
  countOptimizerCombinations,
  describeAppliedProfile,
  extractStrategyCategories,
  extractTopStrategies,
  MARKET_SESSION_PRESETS,
  OptimizerDebug,
  OptimizerProfile,
} from '../dashboard/backtestAnalyzer';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import {
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
} from '../types';

function makeSlMode(
  mode: StopLossMode,
  hitTP: number,
  isClosed: boolean,
  exitTimeMs: number,
  riskPips = 10,
  maeR = 0.2,
  overrides: Partial<SingleSlModeOutcome> = {}
): SingleSlModeOutcome {
  const scaleOutAvgR =
    hitTP >= 4 ? 2.5 : hitTP === 3 ? 2.0 : hitTP === 2 ? 1.25 : hitTP === 1 ? 0.25 : isClosed ? -1 : 0;
  return {
    mode,
    slPrice: 1990,
    riskPrice: riskPips * 0.1,
    riskPips,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: hitTP > 0 ? 2010 : 1990,
    standardR: isClosed && hitTP < 4 ? -1 : hitTP === 4 ? 4 : 0,
    scaleOutHitTP: hitTP,
    scaleOutAvgR,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : isClosed ? 'Loss_SL' : 'Open_Trade',
    maeR,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: exitTimeMs,
    scaleOutMaeR: maeR,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: exitTimeMs,
    beOnlyMaeR: maeR,
    tpTimes: [
      hitTP >= 1 ? exitTimeMs : 0,
      hitTP >= 2 ? exitTimeMs : 0,
      hitTP >= 3 ? exitTimeMs : 0,
      hitTP >= 4 ? exitTimeMs : 0,
    ],
    maeBeforeTp: [0, 0, 0, 0],
    stoppedOut: isClosed && hitTP < 4,
    ...overrides,
  };
}

function makeSetup(opts: {
  id: string;
  tfTag?: 'M1' | 'M5' | 'M15' | 'H1' | 'H4';
  nodeTypeKey?: string;
  isBuy?: boolean;
  entryTimeMs: number;
  slModes: Record<StopLossMode, SingleSlModeOutcome>;
}): SimulatedTradeSetup {
  const tfMap = { M1: '1m', M5: '5m', M15: '15m', H1: '1h', H4: '4h' } as const;
  const tfTag = opts.tfTag ?? 'M5';
  const tf = tfMap[tfTag];
  const active = opts.slModes.atr_buffer;
  return {
    id: opts.id,
    boxId: `box_${opts.id}`,
    boxName: `Box ${opts.id}`,
    roleTag: 'Origin-BU',
    conciseRole: 'Origin-BU',
    originSourceTfTag: 'H4',
    tf,
    tfTag,
    isBuy: opts.isBuy ?? true,
    boxStartTimeMs: opts.entryTimeMs - 600_000,
    confirmTimeMs: opts.entryTimeMs - 300_000,
    entryTimeMs: opts.entryTimeMs,
    waitBarsToEntry: 1,
    entryPrice: 2000,
    slPrice: active.slPrice,
    risk: active.riskPrice,
    riskPips: active.riskPips,
    spreadPips: 1,
    tp1: 2010,
    tp2: 2020,
    tp3: 2030,
    tp4: 2040,
    tp1TimeMs: active.tpTimes?.[0] ?? 0,
    tp2TimeMs: active.tpTimes?.[1] ?? 0,
    tp3TimeMs: active.tpTimes?.[2] ?? 0,
    tp4TimeMs: active.tpTimes?.[3] ?? 0,
    hitTP: active.hitTP,
    isClosed: active.isClosed,
    exitTimeMs: active.exitTimeMs,
    realizedR: active.standardR,
    scaleOutAvgR: active.scaleOutAvgR,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeTypeKey: opts.nodeTypeKey ?? `${tfTag} Origin(H4) BU`,
    slModes: opts.slModes,
    color: '#38bdf8',
  };
}

const BASE_MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 100,
  lotSize: 0.04,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

describe('smartOptimizer — deterministic multi-dimensional grid top-20 extractor', () => {
  it('is 100% deterministic and completely independent of UI exitModel & slModeOverride', () => {
    const baseMs = Date.UTC(2026, 5, 1, 8, 0, 0);
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 60; i++) {
      const entry = baseMs + i * 3_600_000;
      const win = i % 3 !== 0;
      const sl = (mode: StopLossMode) =>
        makeSlMode(mode, win ? 2 : 0, true, entry + 300_000, 10, win ? 0.1 : 1);
      setups.push(
        makeSetup({
          id: `det_${i}`,
          tfTag: i % 2 === 0 ? 'M5' : 'M15',
          nodeTypeKey: i % 2 === 0 ? 'M5 Origin(H4) BU' : 'M15 DP(H4) BE',
          isBuy: i % 2 === 0,
          entryTimeMs: entry,
          slModes: {
            fixed_pips: sl('fixed_pips'),
            atr_buffer: sl('atr_buffer'),
            pure_atr: sl('pure_atr'),
            box_percent: sl('box_percent'),
          },
        })
      );
    }

    const r1 = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: { ...BASE_MONEY_CFG, exitModel: 'scale_out_be', slModeOverride: 'atr_buffer' },
      excludeH4AndAbove: true,
      minSample: 3,
    });
    const r2 = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: { ...BASE_MONEY_CFG, exitModel: 'fixed_4r', slModeOverride: 'pure_atr' },
      excludeH4AndAbove: true,
      minSample: 3,
    });

    expect(r1.length).toBeGreaterThan(0);
    expect(r1.length).toBeLessThanOrEqual(20);
    expect(r1).toEqual(r2);
  });

  it('discovers fixed_pips + scale_50_tp1_50_tp2 + london_ny when only that combination is profitable', () => {
    const setups: SimulatedTradeSetup[] = [];
    // 30 days of trades:
    // - Inside london_ny (10:00 & 18:00 UTC): fixed_pips reaches TP2 (so scale_50_tp1_50_tp2 earns +1.5R and runner models reaching TP6 stop at BE on TP1 with +0.50R/+0.25R).
    // - Inside no_rollover but outside london_ny (05:00 UTC) and outside no_rollover (01:00 UTC): ALL SL modes lose (-1R).
    for (let day = 0; day < 30; day++) {
      for (const hr of [10, 18]) {
        const londonEntry = Date.UTC(2026, 6, 1 + day, hr, 0, 0);
        setups.push(
          makeSetup({
            id: `ldn_${hr}_${day}`,
            tfTag: 'M5',
            nodeTypeKey: 'M5 Origin(H4) BU',
            entryTimeMs: londonEntry,
            slModes: {
              fixed_pips: makeSlMode('fixed_pips', 2, true, londonEntry + 300_000, 20, 0.1, {
                standardR: -1,
                stoppedOut: true,
                scaleOutHitTP: 2,
                scaleOutAvgR: 0.75,
                beOnlyHitTP: 2,
                beOnlyClosed: true,
              }),
              atr_buffer: makeSlMode('atr_buffer', 0, true, londonEntry + 300_000, 20, 1),
              pure_atr: makeSlMode('pure_atr', 0, true, londonEntry + 300_000, 20, 1),
              box_percent: makeSlMode('box_percent', 0, true, londonEntry + 300_000, 20, 1),
            },
          })
        );
      }

      for (const hr of [1, 5]) {
        const offEntry = Date.UTC(2026, 6, 1 + day, hr, 0, 0);
        setups.push(
          makeSetup({
            id: `off_${hr}_${day}`,
            tfTag: 'M5',
            nodeTypeKey: 'M5 Origin(H4) BU',
            entryTimeMs: offEntry,
            slModes: {
              fixed_pips: makeSlMode('fixed_pips', 0, true, offEntry + 300_000, 20, 1),
              atr_buffer: makeSlMode('atr_buffer', 0, true, offEntry + 300_000, 20, 1),
              pure_atr: makeSlMode('pure_atr', 0, true, offEntry + 300_000, 20, 1),
              box_percent: makeSlMode('box_percent', 0, true, offEntry + 300_000, 20, 1),
            },
          })
        );
      }
    }

    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 5,
    });

    expect(top.length).toBeGreaterThan(0);
    expect(top[0].slMode).toBe('fixed_pips');
    expect(top[0].exitModel).toBe('scale_25_tp1_75_tp2');
    expect(top[0].sessionId).toBe('london_ny');
  });

  it('enforces maxEquityDdCapPct and executes 2,000 trades under 250 ms', () => {
    const baseMs = Date.UTC(2026, 4, 1, 0, 0, 0);
    const tfTags: Array<'M1' | 'M5' | 'M15' | 'H1'> = ['M1', 'M5', 'M15', 'H1'];
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 2_000; i++) {
      const entry = baseMs + i * 900_000;
      const tfTag = tfTags[i % 4];
      const isWin = i % 5 !== 0;
      const risk = tfTag === 'M1' ? 8 : 30;
      const mae = isWin ? (tfTag === 'M1' ? 0.1 : 0.7) : 1;
      const sl = (mode: StopLossMode) =>
        makeSlMode(mode, isWin ? 2 : 0, true, entry + 300_000, risk, mae);
      setups.push(
        makeSetup({
          id: `perf_${i}`,
          tfTag,
          nodeTypeKey: `${tfTag} Origin(H4) ${i % 2 === 0 ? 'BU' : 'BE'}`,
          isBuy: i % 2 === 0,
          entryTimeMs: entry,
          slModes: {
            fixed_pips: sl('fixed_pips'),
            atr_buffer: sl('atr_buffer'),
            pure_atr: sl('pure_atr'),
            box_percent: sl('box_percent'),
          },
        })
      );
    }

    // Warm up JIT once
    extractTopStrategies({
      rawSetups: setups.slice(0, 80),
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });

    const t0 = performance.now();
    const capped = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 5,
      maxEquityDdCapPct: 15,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(250);
    expect(capped.length).toBeGreaterThan(0);
    for (const row of capped) {
      expect(row.maxEquityDdPct).toBeLessThanOrEqual(15);
    }
  });

  it('computes dynamic grid combination count from SL, exit models, sessions, and active timeframes', () => {
    const entry = Date.UTC(2026, 5, 1, 8, 0, 0);
    const dummySlModes = {
      fixed_pips: makeSlMode('fixed_pips', 2, true, entry + 60_000),
      atr_buffer: makeSlMode('atr_buffer', 2, true, entry + 60_000),
      pure_atr: makeSlMode('pure_atr', 2, true, entry + 60_000),
      box_percent: makeSlMode('box_percent', 2, true, entry + 60_000),
    };
    const sample = (['M1', 'M5', 'M15', 'H1', 'H4'] as const).map((tf, idx) =>
      makeSetup({ id: `tf_${tf}_${idx}`, tfTag: tf, entryTimeMs: entry, slModes: dummySlModes })
    );
    const perTfMask =
      STOP_LOSS_MODES_ORDER.length *
      EXIT_STRATEGY_MODELS.length *
      MARKET_SESSION_PRESETS.length *
      4;

    expect(countOptimizerCombinations(sample, true)).toBe(perTfMask * ((1 << 4) - 1));
    expect(countOptimizerCombinations(sample, false)).toBe(perTfMask * ((1 << 5) - 1));
    expect(countOptimizerCombinations([], true)).toBe(0);
  });
});

describe('smartOptimizer — D leftovers (closed-trade counts, win/loss rule)', () => {
  it('OptimizerProfile.trades counts closed trades only (open trades are not samples)', () => {
    const baseMs = Date.UTC(2026, 5, 1, 8, 0, 0);
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 14; i++) {
      const entry = baseMs + i * 3_600_000;
      const closedWin = i < 6;
      const sl = (mode: StopLossMode) =>
        closedWin
          ? makeSlMode(mode, 2, true, entry + 300_000, 10, 0.1)
          : makeSlMode(mode, 0, false, 0, 10, 0.1);
      setups.push(
        makeSetup({
          id: `cl_${i}`,
          entryTimeMs: entry,
          slModes: {
            fixed_pips: sl('fixed_pips'),
            atr_buffer: sl('atr_buffer'),
            pure_atr: sl('pure_atr'),
            box_percent: sl('box_percent'),
          },
        })
      );
    }
    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(top.length).toBeGreaterThan(0);
    for (const row of top) expect(row.trades).toBe(6);
  });

  it('analyzeBacktestRun classifies win/loss by net money (commission-eaten +0.25R is a loss; 0R is break-even)', () => {
    const entry = Date.UTC(2026, 5, 1, 8, 0, 0);
    const slModes = {
      fixed_pips: makeSlMode('fixed_pips', 1, true, entry + 1000),
      atr_buffer: makeSlMode('atr_buffer', 1, true, entry + 1000),
      pure_atr: makeSlMode('pure_atr', 1, true, entry + 1000),
      box_percent: makeSlMode('box_percent', 1, true, entry + 1000),
    };
    const mk = (id: string, effectiveR: number, netMoney: number): EvaluatedMoneyTrade => ({
      setup: makeSetup({ id, entryTimeMs: entry, slModes }),
      effectiveR,
      riskPips: 10,
      riskMoney: 4,
      grossMoney: netMoney,
      commissionMoney: 0,
      netMoney,
      isWin: netMoney > 0,
      hitTP: 1,
      outcomeLabel: 'x',
      isClosed: true,
      exitTimeMs: entry + 1000,
    });
    const report = analyzeBacktestRun({
      trades: [
        mk('a', 0.25, -0.09),
        mk('b', 0.25, -0.09),
        mk('c', 1, 4),
        mk('d', -1, -4),
        mk('e', 0, -0.1),
      ],
    });
    expect(report.overallWinRate).toBe(25);
    expect(report.hourlySummary[0].wins).toBe(1);
    expect(report.hourlySummary[0].losses).toBe(3);
    expect(report.directionSummary[0].wins).toBe(1);
    expect(report.directionSummary[0].losses).toBe(3);
  });
});

describe('smartOptimizer — O-05 wiped account', () => {
  const baseMs = Date.UTC(2026, 5, 1, 13, 0, 0);
  const allModes = (f: (m: StopLossMode) => SingleSlModeOutcome) => ({
    fixed_pips: f('fixed_pips'),
    atr_buffer: f('atr_buffer'),
    pure_atr: f('pure_atr'),
    box_percent: f('box_percent'),
  });
  // 30 trades open at the same time, each 1R adverse at risk 4 USD -> 120 USD floating loss on a 100 USD account,
  // every one of them finally wins.
  const wipeSetups = (): SimulatedTradeSetup[] => {
    const out: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 30; i++) {
      const entry = baseMs + i * 60_000;
      out.push(
        makeSetup({
          id: `wipe_${i}`,
          tfTag: 'M5',
          nodeTypeKey: 'M5 Origin(H4) BU',
          entryTimeMs: entry,
          slModes: allModes((m) => makeSlMode(m, 2, true, baseMs + 20 * 86_400_000, 10, 1, { maeBeforeTp: [1, 1, 1, 1] })),
        })
      );
    }
    return out;
  };
  const safeSetups = (): SimulatedTradeSetup[] => {
    const out: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 10; i++) {
      const entry = baseMs + i * 2 * 86_400_000;
      out.push(
        makeSetup({
          id: `safe_${i}`,
          tfTag: 'M15',
          nodeTypeKey: 'M15 DP(H4) BE',
          isBuy: false,
          entryTimeMs: entry,
          slModes: allModes((m) => makeSlMode(m, 2, true, entry + 300_000, 10, 0.1)),
        })
      );
    }
    return out;
  };

  it('drops strategies whose floating drawdown reaches 100% when a safe alternative exists', () => {
    const top = extractTopStrategies({
      rawSetups: [...wipeSetups(), ...safeSetups()],
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(top.length).toBeGreaterThan(0);
    for (const row of top) {
      expect(row.maxEquityDdPct).toBeLessThan(100);
      expect(row.accountWiped).toBeFalsy();
      expect(row.selectedZoneKeys).not.toContain('M5 Origin(H4) BU');
    }
  });

  it('returns wiped strategies flagged accountWiped only when nothing else is left', () => {
    const top = extractTopStrategies({
      rawSetups: wipeSetups(),
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(top.length).toBeGreaterThan(0);
    for (const row of top) {
      expect(row.maxEquityDdPct).toBeGreaterThanOrEqual(100);
      expect(row.accountWiped).toBe(true);
    }
  });
});

describe('smartOptimizer — O-01 / O-06 stage-2 funnel', () => {
  // Varied synthetic data: 4 timeframes, mixed sides, per-zone win probability differs so that
  // the score / profit / PF / win-rate / low-loss lists really disagree.
  const richSetups = (): SimulatedTradeSetup[] => {
    const baseMs = Date.UTC(2026, 3, 1, 0, 0, 0);
    const tfTags: Array<'M1' | 'M5' | 'M15' | 'H1'> = ['M1', 'M5', 'M15', 'H1'];
    const out: SimulatedTradeSetup[] = [];
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < 400; i++) {
      const entry = baseMs + i * 5_400_000 + Math.floor(rnd() * 3_000_000);
      const tfTag = tfTags[i % 4];
      const zone = i % 7;
      const winProb = 0.3 + zone * 0.09;
      const hit = rnd() < winProb ? (rnd() < 0.5 ? 2 : 4) : 0;
      const risk = 6 + Math.floor(rnd() * 25);
      const mae = hit > 0 ? rnd() * 0.8 : 1;
      const sl = (mode: StopLossMode) =>
        makeSlMode(mode, hit, true, entry + 300_000, risk + (mode === 'pure_atr' ? 4 : 0), mae);
      out.push(
        makeSetup({
          id: `rich_${i}`,
          tfTag,
          nodeTypeKey: `${tfTag} Origin(H4) Z${zone}`,
          isBuy: i % 3 !== 0,
          entryTimeMs: entry,
          slModes: {
            fixed_pips: sl('fixed_pips'),
            atr_buffer: sl('atr_buffer'),
            pure_atr: sl('pure_atr'),
            box_percent: sl('box_percent'),
          },
        })
      );
    }
    return out;
  };
  const keyOf = (c: {
    slMode: string;
    exitModel: string;
    sessionId: string;
    side: string;
    selectedZoneKeys: string[];
  }) => `${c.slMode}|${c.exitModel}|${c.sessionId}|${c.side}|${c.selectedZoneKeys.join(',')}`;

  it('stage 2 receives candidates from all five top-k lists (round-robin), not only the first two', () => {
    const debug: OptimizerDebug = {};
    extractTopStrategies({
      rawSetups: richSetups(),
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: false,
      minSample: 3,
      topN: 20,
      debug,
    });
    const lists = debug.stage1Lists!;
    const stage2Keys = new Set(debug.stage2Candidates!.map(keyOf));
    for (const name of ['byScore', 'byProfit', 'byPf', 'byWr', 'byLowGl'] as const) {
      expect(lists[name].length).toBeGreaterThan(0);
      // the best row of EVERY list must reach stage 2
      expect(stage2Keys.has(keyOf(lists[name][0]))).toBe(true);
    }
    // lists are sorted by their own criterion
    for (let i = 1; i < lists.byWr.length; i++) {
      expect(lists.byWr[i - 1].winRate).toBeGreaterThanOrEqual(lists.byWr[i].winRate);
    }
    for (let i = 1; i < lists.byPf.length; i++) {
      expect(lists.byPf[i - 1].profitFactor).toBeGreaterThanOrEqual(lists.byPf[i].profitFactor);
    }
    for (let i = 1; i < lists.byLowGl.length; i++) {
      expect(lists.byLowGl[i - 1].gl).toBeLessThanOrEqual(lists.byLowGl[i].gl);
    }
    expect(debug.stage2Candidates!.length).toBeGreaterThan(45);
  });

  it('stage 1 does not let identical trade sets (sessions that share all hours) fill the top lists', () => {
    const baseMs = Date.UTC(2026, 5, 1, 13, 0, 0);
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 40; i++) {
      const entry = baseMs + i * 86_400_000; // always 13:00 UTC, inside all six sessions
      const win = i % 4 !== 0;
      const sl = (mode: StopLossMode) =>
        makeSlMode(mode, win ? 2 : 0, true, entry + 300_000, 10, win ? 0.1 : 1);
      setups.push(
        makeSetup({
          id: `same_${i}`,
          tfTag: i % 2 === 0 ? 'M5' : 'M15',
          nodeTypeKey: i % 2 === 0 ? 'M5 Origin(H4) BU' : 'M15 DP(H4) BE',
          isBuy: i % 2 === 0,
          entryTimeMs: entry,
          slModes: {
            fixed_pips: sl('fixed_pips'),
            atr_buffer: sl('atr_buffer'),
            pure_atr: sl('pure_atr'),
            box_percent: sl('box_percent'),
          },
        })
      );
    }
    const debug: OptimizerDebug = {};
    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
      topN: 20,
      debug,
    });
    const noSession = (c: { slMode: string; exitModel: string; side: string; selectedZoneKeys: string[] }) =>
      `${c.slMode}|${c.exitModel}|${c.side}|${c.selectedZoneKeys.join(',')}`;
    const cands = debug.stage2Candidates!;
    expect(new Set(cands.map(noSession)).size).toBe(cands.length);
    expect(new Set(top.map(noSession)).size).toBe(top.length);
    expect(top.length).toBeGreaterThanOrEqual(20);
  });
});

// ---------------------------------------------------------------------------------------------
// O-03 / O-04 / O-02: last-30% stability test
// ---------------------------------------------------------------------------------------------
const DAY = 86_400_000;
const allModesOf = (f: (m: StopLossMode) => SingleSlModeOutcome) => ({
  fixed_pips: f('fixed_pips'),
  atr_buffer: f('atr_buffer'),
  pure_atr: f('pure_atr'),
  box_percent: f('box_percent'),
});
const dayTrade = (
  id: string,
  day: number,
  hitTP: number,
  opts: { tfTag?: 'M5' | 'M15'; isBuy?: boolean; nodeTypeKey?: string; hour?: number } = {}
): SimulatedTradeSetup => {
  const entry = Date.UTC(2026, 5, 1, opts.hour ?? 13, 0, 0) + day * DAY;
  return makeSetup({
    id,
    tfTag: opts.tfTag ?? 'M5',
    isBuy: opts.isBuy ?? true,
    nodeTypeKey: opts.nodeTypeKey,
    entryTimeMs: entry,
    slModes: allModesOf((m) => makeSlMode(m, hitTP, true, entry + 300_000, 10, hitTP > 0 ? 0.1 : 1)),
  });
};

describe('smartOptimizer — O-03 no trades in the last 30% is not "stable"', () => {
  it('a profitable strategy with no trades in the last 30% is untested: not consistent, last30Trades 0, no stability points', () => {
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 20; i++) setups.push(dayTrade(`a_${i}`, i, 2, { nodeTypeKey: 'M5 Origin(H4) BU' }));
    // one unrelated trade far in the future only stretches the time range (it belongs to another zone)
    setups.push(dayTrade('b_0', 40, 0, { tfTag: 'M15', isBuy: false, nodeTypeKey: 'M15 DP(H4) BE' }));
    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(top.length).toBeGreaterThan(0);
    const aOnly = top.filter((r) => r.selectedZoneKeys.join(',') === 'M5 Origin(H4) BU');
    expect(aOnly.length).toBeGreaterThan(0);
    for (const row of top) {
      expect(row.oosConsistent).toBe(false);
    }
    for (const row of aOnly) {
      expect(row.last30Trades).toBe(0);
      expect(row.last30Pf).toBeNull();
    }
    // 100% win rate, PF 99.9 and the best profit would reach 100 only with the 10 stability points
    expect(Math.max(...top.map((r) => r.compositeScore))).toBeLessThanOrEqual(90);
  });

  it('enough profitable trades in the last 30% still count as consistent (10 points)', () => {
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 50; i++) setups.push(dayTrade(`c_${i}`, i, 2, { nodeTypeKey: 'M5 Origin(H4) BU' }));
    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(top.length).toBeGreaterThan(0);
    expect(top[0].oosConsistent).toBe(true);
    expect(top[0].last30Trades).toBeGreaterThanOrEqual(3);
    expect(top[0].compositeScore).toBeGreaterThan(90);
  });

  it('data without a time range (all trades at one moment) keeps the full 10 points and consistent = true', () => {
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 5; i++) setups.push(dayTrade(`s_${i}`, 0, 2, { nodeTypeKey: 'M5 Origin(H4) BU' }));
    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(top.length).toBeGreaterThan(0);
    for (const row of top) expect(row.oosConsistent).toBe(true);
    expect(top[0].compositeScore).toBeGreaterThan(90);
  });
});

describe('smartOptimizer — O-04 no data leakage when the 70/30 split is switched off', () => {
  it('fewer than 15 trades in the first 70%: rows are untested, last-30% stats are not accumulated', () => {
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 10; i++) setups.push(dayTrade(`t_${i}`, i, 2, { nodeTypeKey: 'M5 Origin(H4) BU' }));
    for (let i = 0; i < 30; i++) setups.push(dayTrade(`l_${i}`, 70 + i, 2, { nodeTypeKey: 'M5 Origin(H4) BU' }));
    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(top.length).toBeGreaterThan(0);
    for (const row of top) {
      expect(row.oosConsistent).toBe(false);
      expect(row.last30Pf).toBeNull();
      expect(row.last30Trades).toBe(0);
      expect(row.trainSplitActive).toBe(false);
      expect(row.compositeScore).toBeLessThanOrEqual(90);
    }
  });

  it('with enough early trades the split is active', () => {
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 50; i++) setups.push(dayTrade(`e_${i}`, i, 2, { nodeTypeKey: 'M5 Origin(H4) BU' }));
    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
    });
    expect(top[0].trainSplitActive).toBe(true);
  });
});

describe('smartOptimizer — O-02 stability of the last 30% comes first in the ranking', () => {
  it('a lower-score strategy that stayed profitable in the last 30% ranks ahead of a higher-score one that lost there', () => {
    const setups: SimulatedTradeSetup[] = [];
    // Zone A (M5 BUY): big winners in the first 70%, losers in the last 30% (still net positive overall)
    for (let i = 0; i < 49; i++) setups.push(dayTrade(`A_${i}`, i, 4, { nodeTypeKey: 'M5 Origin(H4) BU', hour: 13 }));
    for (let i = 0; i < 7; i++) setups.push(dayTrade(`A_late_${i}`, 50 + i * 3, 0, { nodeTypeKey: 'M5 Origin(H4) BU', hour: 13 }));
    // Zone B (M15 SELL): a few modest winners spread over the whole range (still profitable in the last 30%)
    for (let i = 0; i < 14; i++) {
      setups.push(
        dayTrade(`B_${i}`, i * 5, i % 4 === 3 ? 0 : 2, { tfTag: 'M15', isBuy: false, nodeTypeKey: 'M15 DP(H4) BE', hour: 15 })
      );
    }
    const top = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
      topN: 60,
    });
    expect(top.length).toBeGreaterThan(1);
    expect(top.some((r) => !r.oosConsistent)).toBe(true);
    expect(top.some((r) => r.oosConsistent)).toBe(true);
    // the old order would have put a lost-in-last-30% row ahead of a stable one
    const byScoreOnly = [...top].sort((a, b) => b.compositeScore - a.compositeScore);
    expect(byScoreOnly[0].oosConsistent).toBe(false);
    expect(top[0].oosConsistent).toBe(true);
    let seenFalse = false;
    for (const row of top) {
      if (!row.oosConsistent) seenFalse = true;
      else expect(seenFalse).toBe(false);
    }
    top.forEach((r, i) => expect(r.rank).toBe(i + 1));
  });
});

describe('smartOptimizer — O-08 what-if uses the shared group key', () => {
  it('whatIfRecommended counts the trades of the recommended multi-role families', () => {
    const entry = Date.UTC(2026, 5, 1, 8, 0, 0);
    const slModes = allModesOf((m) => makeSlMode(m, 2, true, entry + 1000));
    const trades: EvaluatedMoneyTrade[] = [];
    for (let i = 0; i < 6; i++) {
      const setup = makeSetup({ id: `w_${i}`, entryTimeMs: entry + i * 60_000, slModes });
      (setup as unknown as { identity: { roles: string[] } }).identity = { roles: ['Origin', 'DP'] };
      trades.push({
        setup,
        effectiveR: 1,
        riskPips: 10,
        riskMoney: 4,
        grossMoney: 4,
        commissionMoney: 0,
        netMoney: 4,
        isWin: true,
        hitTP: 2,
        outcomeLabel: 'x',
        isClosed: true,
        exitTimeMs: entry + 1000,
      });
    }
    const report = analyzeBacktestRun({ trades, grouping: 'tf_role_family', minSample: 3 });
    expect(report.recommendedZones.length).toBe(1);
    const expected = report.recommendedZones.reduce((acc, z) => acc + z.row.total, 0);
    expect(expected).toBe(6);
    expect(report.whatIfRecommended.trades).toBe(expected);
  });
});

describe('smartOptimizer — O-07 applied-profile text', () => {
  const profile = {
    rank: 1,
    slModeTitleFa: 'ATR + بافر (ATR Buffer)',
    exitModelTitleFa: 'نیمه TP1 نیمه TP2',
    sessionTitleFa: 'لندن و نیویورک',
    side: 'BUY',
    selectedZoneKeys: ['M5 Origin(H4) BU', 'M5 DP(H4) BE'],
    netProfit: 120.5,
  } as unknown as OptimizerProfile;

  it('describes the applied profile: kept zones of all zones, models, session, side and net profit before -> after', () => {
    const text = describeAppliedProfile({ profile, applied: true, totalZones: 9, netBefore: 80.25 });
    expect(text).toContain('رتبهٔ ۱ اعمال شد');
    expect(text).toContain('2 ناحیه نگه داشته شد از 9 ناحیه');
    expect(text).toContain('ATR + بافر (ATR Buffer)');
    expect(text).toContain('نیمه TP1 نیمه TP2');
    expect(text).toContain('لندن و نیویورک');
    expect(text).toContain('BUY');
    expect(text).toContain('سود خالص قبل: $80');
    expect(text).toContain('بعد: $121');
    expect(text).not.toContain('جلوگیری');
  });

  it('says the profile was only proposed when it was not applied', () => {
    const text = describeAppliedProfile({ profile, applied: false, totalZones: 9, netBefore: 80.25 });
    expect(text).toContain('اعمال نشد');
    expect(text).not.toContain('اعمال شد');
  });
});

describe('minStopPips — dashboard portfolio simulation & grid optimizer filter', () => {
  it('filters setups with riskPips below minStopPips in computePortfolioSimulation and extractTopStrategies', () => {
    const baseMs = Date.UTC(2026, 6, 1, 9, 0, 0);
    const makeAllSl = (riskPips: number, hitTP: number, entryMs: number): Record<StopLossMode, SingleSlModeOutcome> => ({
      fixed_pips: makeSlMode('fixed_pips', hitTP, true, entryMs + 120_000, riskPips, 0.1),
      atr_buffer: makeSlMode('atr_buffer', hitTP, true, entryMs + 120_000, riskPips, 0.1),
      pure_atr: makeSlMode('pure_atr', hitTP, true, entryMs + 120_000, riskPips, 0.1),
      box_percent: makeSlMode('box_percent', hitTP, true, entryMs + 120_000, riskPips, 0.1),
    });

    // 4 tiny-SL setups (< 2.2 pips) + 4 normal-SL setups (>= 2.2 pips) across consecutive weeks
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 4; i++) {
      const entryMs = baseMs + i * 7 * 86_400_000;
      setups.push(
        makeSetup({
          id: `tiny_${i}`,
          entryTimeMs: entryMs,
          slModes: makeAllSl(1.4, 3, entryMs),
        })
      );
      setups.push(
        makeSetup({
          id: `valid_${i}`,
          entryTimeMs: entryMs + 3_600_000,
          slModes: makeAllSl(5.0, 2, entryMs + 3_600_000),
        })
      );
    }

    const unfiltered = computePortfolioSimulation(setups, { ...BASE_MONEY_CFG, minStopPips: 0 });
    expect(unfiltered.evaluatedTrades).toHaveLength(8);

    const filtered = computePortfolioSimulation(setups, { ...BASE_MONEY_CFG, minStopPips: 2.2 });
    expect(filtered.evaluatedTrades).toHaveLength(4);
    expect(filtered.evaluatedTrades.every((t) => t.setup.id.startsWith('valid_'))).toBe(true);

    const profiles = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: { ...BASE_MONEY_CFG, minStopPips: 2.2 },
      excludeH4AndAbove: true,
      minSample: 2,
      topN: 5,
    });
    expect(profiles.length).toBeGreaterThan(0);
    expect(profiles.every((p) => p.trades <= 4)).toBe(true);
  });
});

describe('lockedSlMode & lockedExitModel optimizer constraints', () => {
  it('restricts extractStrategyCategories and countOptimizerCombinations when user locks SL/Exit model', () => {
    const baseMs = Date.UTC(2026, 6, 1, 9, 0, 0);
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 16; i++) {
      const entry = baseMs + i * 7 * 86_400_000;
      const win = i % 4 !== 0;
      const slModes: Record<StopLossMode, SingleSlModeOutcome> = {
        fixed_pips: makeSlMode('fixed_pips', win ? 4 : 0, true, entry + 120_000, 10, 0.1),
        atr_buffer: makeSlMode('atr_buffer', win ? 3 : 0, true, entry + 120_000, 10, 0.1),
        pure_atr: makeSlMode('pure_atr', win ? 2 : 0, true, entry + 120_000, 10, 0.1),
        box_percent: makeSlMode('box_percent', win ? 2 : 0, true, entry + 120_000, 10, 0.1),
      };
      setups.push(makeSetup({ id: `lk_${i}`, entryTimeMs: entry, slModes }));
    }

    const freeCount = countOptimizerCombinations(setups, true);
    const lockedCount = countOptimizerCombinations(setups, true, {
      lockedSlMode: 'pure_atr',
      lockedExitModel: 'scale_50_tp1_50_tp2',
    });
    expect(lockedCount).toBeLessThan(freeCount);
    expect(lockedCount * STOP_LOSS_MODES_ORDER.length * EXIT_STRATEGY_MODELS.length).toBe(freeCount);

    const cats = extractStrategyCategories({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
      lockedSlMode: 'pure_atr',
      lockedExitModel: 'scale_50_tp1_50_tp2',
    });
    const allProfiles = [...cats.low, ...cats.medium, ...cats.high, ...cats.topProfit];
    expect(allProfiles.length).toBeGreaterThan(0);
    expect(allProfiles.every((p) => p.slMode === 'pure_atr' && p.exitModel === 'scale_50_tp1_50_tp2')).toBe(true);
  });

  it('prunes fixed & BE-only exit models from EXIT_STRATEGY_MODELS and disables BUY/SELL-only optimizer splits', () => {
    expect(EXIT_STRATEGY_MODELS).toHaveLength(9);
    for (const m of EXIT_STRATEGY_MODELS) {
      expect(m.model.startsWith('fixed_')).toBe(false);
      expect(m.model.startsWith('be_tp1_full_')).toBe(false);
    }

    const baseMs = Date.UTC(2026, 6, 1, 9, 0, 0);
    const setups: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 20; i++) {
      const entry = baseMs + i * 7 * 86_400_000;
      const isBuy = i % 2 === 0;
      const slModes: Record<StopLossMode, SingleSlModeOutcome> = {
        fixed_pips: makeSlMode('fixed_pips', isBuy ? 2 : 0, true, entry + 120_000, 10, 0.1),
        atr_buffer: makeSlMode('atr_buffer', isBuy ? 2 : 0, true, entry + 120_000, 10, 0.1),
        pure_atr: makeSlMode('pure_atr', isBuy ? 2 : 0, true, entry + 120_000, 10, 0.1),
        box_percent: makeSlMode('box_percent', isBuy ? 2 : 0, true, entry + 120_000, 10, 0.1),
      };
      // Identical nodeTypeKey across both sides so only a side split could isolate BUY vs SELL
      setups.push(
        makeSetup({
          id: `noside_${i}`,
          nodeTypeKey: 'M5 Flag',
          isBuy,
          entryTimeMs: entry,
          slModes,
        })
      );
    }

    const debug: OptimizerDebug = {};
    const profiles = extractTopStrategies({
      rawSetups: setups,
      moneyCfg: BASE_MONEY_CFG,
      excludeH4AndAbove: true,
      minSample: 3,
      debug,
    });
    expect(profiles.every((p) => p.side === 'ALL')).toBe(true);
    expect(profiles.every((p) => !p.exitModel.startsWith('fixed_') && !p.exitModel.startsWith('be_tp1_full_'))).toBe(true);
    expect(debug.stage2Candidates?.every((c) => c.side === 'ALL')).toBe(true);
  });
});
