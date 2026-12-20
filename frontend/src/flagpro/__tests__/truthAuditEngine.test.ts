import { describe, expect, it } from 'vitest';
import { SimulatedTradeSetup, StopLossMode } from '../types';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import {
  buildForensicDiagnostics,
  runFullTruthAudit,
  runPermutationNullCheck,
  scanAllModelsTruthMatrix,
  weeklyBlockBootstrapCi95,
} from '../dashboard/truthAuditEngine';

const DAY_MS = 86_400_000;
const BASE_MS = Date.UTC(2025, 0, 5, 10, 0, 0);

const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.1,
  pipValuePerStdLot: 10,
  commissionPerLot: 6,
  exitModel: 'scale_out_be',
};

function makeSetup(opts: {
  id: string;
  dayOffset: number;
  hourOffset?: number;
  tfTag?: string;
  conciseRole?: string;
  nodeTypeKey?: string;
  isBuy?: boolean;
  hitTP?: number;
  scaleOutHitTP?: number;
  scaleOutAvgR?: number;
  mfeR?: number;
  isClosed?: boolean;
  mtfAlignment?: 'aligned' | 'counter' | 'mixed' | 'standalone';
}): SimulatedTradeSetup {
  const entryTimeMs = BASE_MS + opts.dayOffset * DAY_MS + (opts.hourOffset ?? 0) * 3_600_000;
  const hitTP = opts.hitTP ?? 0;
  const scaleOutHitTP = opts.scaleOutHitTP ?? hitTP;
  const scaleOutAvgR =
    opts.scaleOutAvgR ??
    (scaleOutHitTP >= 2
      ? 1.25
      : scaleOutHitTP === 1
      ? 0.25
      : -1);
  const isClosed = opts.isClosed ?? true;
  const exitTimeMs = entryTimeMs + 3_600_000;
  const tpTimes = [1, 2, 3, 4, 5, 6].map((lv) => (hitTP >= lv ? entryTimeMs + lv * 600_000 : 0));

  const slModeOut = {
    slPrice: 1995,
    riskPrice: 5,
    riskPips: 50,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: hitTP > 0 ? 2005 : 1995,
    standardR: hitTP >= 2 ? 2 : hitTP === 1 ? 1 : -1,
    scaleOutHitTP,
    scaleOutAvgR,
    outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
    maeR: hitTP > 0 ? 0.2 : 1,
    mfeR: opts.mfeR ?? (hitTP >= 2 ? 2.5 : hitTP === 1 ? 1.2 : 0.2),
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: exitTimeMs,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: exitTimeMs,
    tpTimes,
  };

  const slModes = {
    fixed_pips: { ...slModeOut, mode: 'fixed_pips' as const },
    atr_buffer: { ...slModeOut, mode: 'atr_buffer' as const },
    pure_atr: { ...slModeOut, mode: 'pure_atr' as const },
    box_percent: { ...slModeOut, mode: 'box_percent' as const },
  } as Record<StopLossMode, typeof slModeOut & { mode: StopLossMode }>;

  const tfTag = opts.tfTag ?? 'M5';
  const conciseRole = opts.conciseRole ?? 'DP';
  const isBuy = opts.isBuy ?? false;
  const nodeTypeKey = opts.nodeTypeKey ?? `${tfTag} ${isBuy ? '▲' : '▼'} ${conciseRole}`;

  return {
    id: opts.id,
    boxId: `box-${opts.id}`,
    boxName: nodeTypeKey,
    roleTag: conciseRole,
    conciseRole,
    originSourceTfTag: 'H1',
    tf: tfTag === 'M15' ? '15m' : tfTag === 'H1' ? '1h' : tfTag === 'M1' ? '1m' : '5m',
    tfTag,
    isBuy,
    boxStartTimeMs: entryTimeMs - 300_000,
    confirmTimeMs: entryTimeMs - 60_000,
    entryTimeMs,
    waitBarsToEntry: 2,
    entryPrice: 2000,
    slPrice: 1995,
    risk: 5,
    riskPips: 50,
    spreadPips: 1,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp5: 2030,
    tp6: 2050,
    tp1TimeMs: tpTimes[0],
    tp2TimeMs: tpTimes[1],
    tp3TimeMs: tpTimes[2],
    tp4TimeMs: tpTimes[3],
    tp5TimeMs: tpTimes[4],
    tp6TimeMs: tpTimes[5],
    mfeR: slModeOut.mfeR,
    hitTP,
    isClosed,
    exitTimeMs,
    realizedR: scaleOutAvgR,
    scaleOutAvgR,
    smartScore: 50,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeName: nodeTypeKey,
    nodeTypeKey,
    slModes,
    passport: {
      boxTfTag: tfTag,
      primaryRole: conciseRole,
      shortChartTitle: nodeTypeKey,
      descriptionFa: nodeTypeKey,
      anchorIp: null,
      reactionCount: 0,
      reactions: [],
      evolutionChain: [],
      evolutionChainText: '',
      swapGeneration: 0,
      parentBoxId: null,
      causalChainNodes: [],
      causalChainText: nodeTypeKey,
      fractalParents: [],
      fractalChainText: nodeTypeKey,
      mtfAlignment: opts.mtfAlignment ?? 'aligned',
    },
    color: '#000',
  };
}

describe('V-10 truthAuditEngine', () => {
  it('computes deterministic weeklyBlockBootstrapCi95 and handles small samples', () => {
    expect(weeklyBlockBootstrapCi95([{ entryTimeMs: BASE_MS, rVal: 1 }])).toEqual([NaN, NaN]);

    const items = Array.from({ length: 40 }, (_, i) => ({
      entryTimeMs: BASE_MS + i * 3 * DAY_MS,
      rVal: i % 4 === 0 ? -1 : 1.5,
    }));
    const a = weeklyBlockBootstrapCi95(items);
    const b = weeklyBlockBootstrapCi95(items);
    expect(a).toEqual(b);
    expect(a[0]).toBeGreaterThan(0);
    expect(a[1]).toBeGreaterThan(a[0]);
  });

  it('Scenario 1: rejects 600 random negative-expectancy trades as no_stat_edge with Permutation Null', () => {
    // 6 zones x 100 trades across 300 days, deterministic negative expectancy (-0.1R avg)
    const zones = ['M5 ▼ DP', 'M5 ▲ Origin', 'M5 ▼ Flag', 'M15 ▲ LS', 'M15 ▼ RS', 'M5 ▼ Mouth'];
    const pool: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 600; i++) {
      const z = zones[i % zones.length];
      const isWin = i % 5 === 0; // 20% win rate -> negative expectancy
      pool.push(
        makeSetup({
          id: `noise-${i}`,
          dayOffset: Math.floor(i / 2),
          tfTag: z.startsWith('M15') ? 'M15' : 'M5',
          nodeTypeKey: z,
          conciseRole: z.split(' ')[2],
          isBuy: z.includes('▲'),
          hitTP: isWin ? 2 : 0,
          scaleOutHitTP: isWin ? 1 : 0,
          scaleOutAvgR: isWin ? 1.25 : -1,
          mfeR: isWin ? 2.1 : 0.2,
        })
      );
    }

    const audit = runFullTruthAudit({
      pool,
      moneyCfg: MONEY_CFG,
      minTimeMs: BASE_MS,
      maxTimeMs: BASE_MS + 300 * DAY_MS,
      excludeH4Plus: true,
    });

    expect(audit.verdict).toBe('no_stat_edge');
    expect(audit.matrix.survivors).toHaveLength(0);
    expect(audit.permCheck.realBothHalvesCount).toBe(0);

    const permOnly = runPermutationNullCheck(
      pool.map((s) => ({
        tfTag: s.tfTag,
        zoneKey: s.nodeTypeKey!,
        rVal: s.scaleOutAvgR,
        isSecondHalf: s.entryTimeMs >= BASE_MS + 150 * DAY_MS,
      }))
    );
    expect(permOnly.signalConfirmed).toBe(false);
  });

  it('Scenario 2: discovers hidden edge in exit model when scale_out_be chokes profits at +0.25R', () => {
    // 200 trades across 300 days for M5 ▼ DP:
    // scale_out_be only captures +0.25R (30% win, 70% loss -> -0.625R avg -> losing!),
    // while TP2 is actually hit on 70% of trades (hitTP = 2, mfeR = 2.5) so scale_25_tp1_75_tp2 / fixed_2r wins in both halves!
    const pool: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 200; i++) {
      const reachesTp2 = i % 10 < 7; // 70% hit TP2 then return to entry after TP1 in scale_out_be
      pool.push(
        makeSetup({
          id: `dp-${i}`,
          dayOffset: Math.floor((i * 300) / 200),
          hourOffset: (i % 3) + 1,
          tfTag: 'M5',
          conciseRole: 'DP',
          nodeTypeKey: 'M5 ▼ DP',
          isBuy: false,
          hitTP: reachesTp2 ? 2 : 0,
          // Simulate scale_out_be lagging behind (e.g. only 0.25R even when TP2 hit under fixed/2-step)
          scaleOutHitTP: reachesTp2 ? 1 : 0,
          scaleOutAvgR: reachesTp2 ? 0.25 : -1,
          mfeR: reachesTp2 ? 2.5 : 0.2,
          mtfAlignment: 'aligned',
        })
      );
    }

    // Standard 36-model scan discovers scale_25_tp1_75_tp2 (1.75R on TP2)
    const audit36 = runFullTruthAudit({
      pool,
      moneyCfg: MONEY_CFG,
      minTimeMs: BASE_MS,
      maxTimeMs: BASE_MS + 300 * DAY_MS,
      excludeH4Plus: true,
    });
    expect(audit36.verdict).toBe('confirmed_edge');
    expect(audit36.matrix.survivors.length).toBeGreaterThan(0);
    expect(audit36.matrix.survivors[0].h1MeanR).toBeGreaterThan(0);
    expect(audit36.matrix.survivors[0].h2MeanR).toBeGreaterThan(0);
    expect(audit36.matrix.survivors[0].ci95[0]).toBeGreaterThan(0);

    // Explicit scan including fixed_2r also discovers fixed_2r with full +2R edge
    const matrixWithFixed = scanAllModelsTruthMatrix({
      pool,
      moneyCfg: MONEY_CFG,
      minTimeMs: BASE_MS,
      maxTimeMs: BASE_MS + 300 * DAY_MS,
      exitModels: ['scale_out_be', 'fixed_2r'],
    });
    const fixedSurvivor = matrixWithFixed.survivors.find((s) => s.exitModel === 'fixed_2r');
    expect(fixedSurvivor).toBeDefined();
    expect(fixedSurvivor!.h1MeanR).toBeGreaterThan(0.5);
    expect(fixedSurvivor!.h2MeanR).toBeGreaterThan(0.5);
    expect(fixedSurvivor!.ci95[0]).toBeGreaterThan(0);
  });

  it('Scenario 3: detects re-entry decay after a same-day stop-loss in buildForensicDiagnostics', () => {
    const pool: SimulatedTradeSetup[] = [];
    for (let day = 0; day < 30; day++) {
      const firstIsLoss = day % 2 === 0;
      pool.push(
        makeSetup({
          id: `first-${day}`,
          dayOffset: day * 2,
          hourOffset: 1,
          nodeTypeKey: 'M5 ▼ Origin',
          hitTP: firstIsLoss ? 0 : 2,
          scaleOutHitTP: firstIsLoss ? 0 : 2,
          scaleOutAvgR: firstIsLoss ? -1 : 1.25,
          mfeR: firstIsLoss ? 0.6 : 2.4, // choked/visited +0.5R before SL on losses!
        })
      );
      if (firstIsLoss) {
        // Re-entry later the same UTC day always hits SL (-1R)
        pool.push(
          makeSetup({
            id: `reentry-${day}`,
            dayOffset: day * 2,
            hourOffset: 4,
            nodeTypeKey: 'M5 ▼ Origin',
            hitTP: 0,
            scaleOutHitTP: 0,
            scaleOutAvgR: -1,
            mfeR: 0.1,
          })
        );
      }
    }

    const diag = buildForensicDiagnostics({
      pool,
      slMode: 'atr_buffer',
      exitModel: 'scale_out_be',
    });

    expect(diag.reEntryDecay.firstTouch.trades).toBe(30);
    expect(diag.reEntryDecay.reEntryAfterLoss.trades).toBe(15);
    expect(diag.reEntryDecay.reEntryAfterLoss.meanR).toBe(-1);
    expect(diag.reEntryDecay.reEntryAfterLoss.winRate).toBe(0);
    expect(diag.mfeGiveback.losersVisitedHalfRCount).toBe(15);
  });
});
