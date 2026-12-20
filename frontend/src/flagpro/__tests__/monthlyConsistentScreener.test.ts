import { describe, expect, it } from 'vitest';
import type { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import {
  buildAutoMonthlyScreenerConfig,
  evaluateMonthlyScreenerVault,
  prepareMonthlyScreenerSplit,
  screenMonthlyZonesAndChains,
} from '../dashboard/monthlyConsistentScreener';
import { boxAllowedByZoneLock, tradeAllowedByZoneLock } from '../engine/zoneLock';
import type {
  FlagBoxItem,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  StopLossMode,
} from '../types';
import { STOP_LOSS_MODES_ORDER } from '../types';

const DAY_MS = 86_400_000;

const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.06,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

function makeOutcome(
  mode: StopLossMode,
  hitTP: number,
  entryTimeMs: number,
  exitTimeMs: number,
  isClosed = true
): SingleSlModeOutcome {
  const tpR = hitTP === 0 ? -1 : [1, 2, 3, 4, 6, 10][hitTP - 1] ?? 0;
  return {
    mode,
    slPrice: 1998,
    riskPrice: 2,
    riskPips: 20,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: hitTP === 0 ? 1998 : 2000 + tpR * 2,
    standardR: tpR,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: tpR > 0 ? Math.min(tpR, 4.33) : -1,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: exitTimeMs,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: exitTimeMs,
    outcomeLabel: hitTP === 0 ? 'Loss_SL' : `Win_1:${tpR}`,
    tpTimes: [1, 2, 3, 4, 5, 6].map((lvl) => (lvl <= hitTP ? exitTimeMs : 0)),
    maeR: hitTP === 0 ? 1 : 0.25,
    mfeR: hitTP === 0 ? 0.3 : tpR,
  };
}

function makeTrade(params: {
  id: string;
  entryTimeMs: number;
  tfTag?: string;
  nodeTypeKey: string;
  conciseRole: string;
  hitTPByMode: Record<StopLossMode, number>;
  exitTimeMsByMode?: Partial<Record<StopLossMode, number>>;
  isBuy?: boolean;
  parents?: Array<{ tf: '1h' | '4h' | '15m'; tfTag: string; role: string; aligned: boolean }>;
  wallDistPrice?: number | null;
  scaleOutExitMs?: number;
  fixedExitMs?: number;
}): SimulatedTradeSetup {
  const isBuy = params.isBuy ?? true;
  const tfTag = params.tfTag ?? 'M5';
  const defaultExit = params.entryTimeMs + 3_600_000;
  const slModes = {} as Record<StopLossMode, SingleSlModeOutcome>;
  for (const mode of STOP_LOSS_MODES_ORDER) {
    const exitMs = params.exitTimeMsByMode?.[mode] ?? params.fixedExitMs ?? defaultExit;
    const out = makeOutcome(mode, params.hitTPByMode[mode], params.entryTimeMs, exitMs, true);
    if (params.scaleOutExitMs !== undefined) {
      out.scaleOutExitTimeMs = params.scaleOutExitMs;
      out.beOnlyExitTimeMs = params.scaleOutExitMs;
    }
    slModes[mode] = out;
  }
  const primary = slModes.atr_buffer;
  return {
    id: params.id,
    boxId: `box_${params.id}`,
    tf: tfTag === 'M1' ? '1m' : tfTag === 'M15' ? '15m' : tfTag === 'H1' ? '1h' : '5m',
    tfTag,
    isBuy,
    direction: isBuy ? 'BUY' : 'SELL',
    nodeTypeKey: params.nodeTypeKey,
    conciseRole: params.conciseRole,
    entryTimeMs: params.entryTimeMs,
    entryPrice: 2000,
    slPrice: 1998,
    risk: 2,
    riskPips: 20,
    hitTP: primary.hitTP,
    isClosed: true,
    exitTimeMs: primary.exitTimeMs,
    exitPrice: primary.exitPrice,
    realizedR: primary.standardR,
    scaleOutAvgR: primary.scaleOutAvgR,
    tp1TimeMs: primary.tpTimes?.[0] ?? 0,
    tp2TimeMs: primary.tpTimes?.[1] ?? 0,
    tp3TimeMs: primary.tpTimes?.[2] ?? 0,
    tp4TimeMs: primary.tpTimes?.[3] ?? 0,
    tp5TimeMs: primary.tpTimes?.[4] ?? 0,
    tp6TimeMs: primary.tpTimes?.[5] ?? 0,
    slModes,
    passport: {
      fractalParents: params.parents ?? [],
      causalChainNodes: [],
    },
    ...(params.wallDistPrice !== undefined
      ? {
          entryContext: {
            h1Trend: 'up',
            m15Trend: 'up',
            trendAlignment: 'aligned',
            approachSpeed: 'normal',
            wallDistPrice: params.wallDistPrice,
            roomR: params.wallDistPrice === null ? null : params.wallDistPrice / 2,
            roomBucket: 'open_3r_plus',
            launchedFromHtfTf: null,
            launchedFromHtfRole: null,
            summaryFa: '',
          },
        }
      : {}),
  } as unknown as SimulatedTradeSetup;
}

function allModes(hitTP: number): Record<StopLossMode, number> {
  return {
    fixed_pips: hitTP,
    atr_buffer: hitTP,
    pure_atr: hitTP,
    box_percent: hitTP,
  };
}

function makeBoxFromTrade(t: SimulatedTradeSetup): FlagBoxItem {
  const name = t.nodeTypeKey || t.conciseRole;
  return {
    id: t.boxId,
    boxName: name,
    tf: t.tf,
    tfTag: t.tfTag,
    swingIdx: 0,
    t1Ms: t.entryTimeMs,
    t2Ms: t.entryTimeMs + 60_000,
    formationTimeMs: t.entryTimeMs,
    confirmationTimeMs: t.entryTimeMs + 60_000,
    topPivotTimeMs: t.entryTimeMs,
    bottomPivotTimeMs: t.entryTimeMs + 60_000,
    top: 2004,
    bottom: 2000,
    isMitigated: false,
    baseColor: '#38bdf8',
    baseWidth: 1,
    baseStyle: 'solid',
    isBullish: t.isBuy,
    isPreIP: false,
    isLSBull: false,
    lsSourceTfTag: '',
    targetIPTimeMs: 0,
    targetIPIsHigh: false,
    isBOFlag: false,
    isRSBull: false,
    isOInner: false,
    isOInnerBull: false,
    originSourceTfTag: '',
    isSwap: false,
    isSwapBull: false,
    swapSourceRole: '',
    rsTags: [],
    conciseRoleTag: t.conciseRole,
    fullChainRoleTag: t.conciseRole,
    displayLabel: name,
    nodeTypeKey: name,
    drawColor: '#38bdf8',
    drawWidth: 1,
    drawStyle: 'solid',
    isMacro: false,
    hasTradeEntered: false,
    passesRoleFilter: true,
    passport: t.passport,
  };
}

describe('N-38: monthlyConsistentScreener', () => {
  it('purges boundary trades leaking under fixed_6r even when scale_out_be closed early, and keeps 80% screening invariant to vault mutations', () => {
    const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const maxTimeMs = Date.UTC(2026, 9, 31, 0, 0, 0);
    const expectedCutoff = minTimeMs + Math.round((maxTimeMs - minTimeMs) * 0.8);

    const leakyBoundaryTrade = makeTrade({
      id: 'leaky_fixed6r',
      entryTimeMs: expectedCutoff - 2 * DAY_MS,
      nodeTypeKey: 'M5 ▲ Origin(H4)',
      conciseRole: 'Origin(H4)',
      hitTPByMode: allModes(5),
      scaleOutExitMs: expectedCutoff - DAY_MS, // closed BEFORE cutoff in scale_out_be
      fixedExitMs: expectedCutoff + DAY_MS, // closes AFTER cutoff in fixed_6r!
    });

    const devTrades: SimulatedTradeSetup[] = [];
    for (let m = 0; m < 6; m++) {
      for (let k = 0; k < 2; k++) {
        devTrades.push(
          makeTrade({
            id: `dev_${m}_${k}`,
            entryTimeMs: Date.UTC(2026, m, 10 + k * 5, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(2),
          })
        );
      }
    }

    const vaultNormal = [
      makeTrade({
        id: 'vault_1',
        entryTimeMs: expectedCutoff + 5 * DAY_MS,
        nodeTypeKey: 'M5 ▲ Origin(H4)',
        conciseRole: 'Origin(H4)',
        hitTPByMode: allModes(0),
      }),
    ];
    const vaultExtreme = [
      {
        ...makeTrade({
          id: 'vault_1',
          entryTimeMs: expectedCutoff + 5 * DAY_MS,
          nodeTypeKey: 'M5 ▲ Origin(H4)',
          conciseRole: 'Origin(H4)',
          hitTPByMode: allModes(6),
        }),
        risk: 1000,
        riskPips: 10000,
      },
    ];

    const splitA = prepareMonthlyScreenerSplit({
      rawPool: [...devTrades, leakyBoundaryTrade, ...vaultNormal],
      minTimeMs,
      maxTimeMs,
      excludeH4Plus: true,
    });
    const splitB = prepareMonthlyScreenerSplit({
      rawPool: [...devTrades, leakyBoundaryTrade, ...vaultExtreme],
      minTimeMs,
      maxTimeMs,
      excludeH4Plus: true,
    });

    expect(splitA.cutoffMs).toBe(expectedCutoff);
    expect(splitA.purgedBoundaryCount).toBe(1);
    expect(splitA.devPool.some((t) => t.id === 'leaky_fixed6r')).toBe(false);
    expect(splitA.vaultPool.map((t) => t.id)).toEqual(['vault_1']);

    const config = {
      ...buildAutoMonthlyScreenerConfig({ minTimeMs, cutoffMs: splitA.cutoffMs }),
      minProfitableMonthsPct: 80,
    };
    const resA = screenMonthlyZonesAndChains({
      devPool: splitA.devPool,
      minTimeMs,
      cutoffMs: splitA.cutoffMs,
      config,
      moneyCfg: MONEY_CFG,
    });
    const resB = screenMonthlyZonesAndChains({
      devPool: splitB.devPool,
      minTimeMs,
      cutoffMs: splitB.cutoffMs,
      config,
      moneyCfg: MONEY_CFG,
    });
    expect(resA).toEqual(resB);
  });

  it('aggregates fragmented Origin names under core_role and revives a losing raw node via aligned H1 fractal parent', () => {
    const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const cutoffMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const names = [
      { key: 'M5 ▲ LS(H1)/Origin(H4)', role: 'LS(H1)/Origin(H4)' },
      { key: 'M5 ▲ Origin(H1)/Mouth(M15)', role: 'Origin(H1)/Mouth(M15)' },
      { key: 'M5 ▲ Origin(H4)', role: 'Origin(H4)' },
    ];
    const devPool: SimulatedTradeSetup[] = [];
    // 6 months: per month 3 winners WITH H1 aligned (different fragmented names) + 2 losers WITHOUT H1 aligned
    // Raw M5 ▲ Origin: 18/30 = 60%? Wait: make 2 winners (TP2) and 3 losers (SL) -> 12/30 = 40% WR (<50%, negative net? 12*2 - 18 = +6 so make 2 win TP2 + 4 lose SL -> 12/36 = 33% WR, 12*2 - 24 = 0, make 3 win + 5 lose -> 3*2-5=+1? Better: 1 win? No, 2 win (TP2 = +4R) + 5 lose (SL = -5R) = -1R per month -> WR 28.6%, net negative!)
    // Actually to have H1 aligned = 60% WR (3 win TP2, 2 lose SL -> +4R/month) AND raw overall losing (add 5 non-H1 losers per month -> 3 win, 7 lose -> 30% WR, -1R/month!)
    for (let m = 0; m < 6; m++) {
      for (let i = 0; i < 5; i++) {
        const n = names[i % names.length];
        const isWin = i < 3; // 3/5 = 60% WR on fixed_2r (+6 - 2 = +4R/mo)
        devPool.push(
          makeTrade({
            id: `h1_ok_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 3 + i * 2, 10, 0, 0),
            nodeTypeKey: n.key,
            conciseRole: n.role,
            hitTPByMode: allModes(isWin ? 2 : 0),
            parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▲ Flag', aligned: true }],
          })
        );
      }
      for (let i = 0; i < 5; i++) {
        const n = names[(i + 1) % names.length];
        devPool.push(
          makeTrade({
            id: `no_h1_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 15 + i * 2, 10, 0, 0),
            nodeTypeKey: n.key,
            conciseRole: n.role,
            hitTPByMode: allModes(0),
            parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▼ Flag', aligned: false }],
          })
        );
      }
    }

    const config = {
      ...buildAutoMonthlyScreenerConfig({ minTimeMs, cutoffMs }),
      grouping: 'core_role' as const,
      includeChains: true,
      exitSearchScope: 'pure_rr' as const,
      minHighWrPct: 50,
      minProfitableMonthsPct: 100,
    };
    const result = screenMonthlyZonesAndChains({
      devPool,
      minTimeMs,
      cutoffMs,
      config,
      moneyCfg: MONEY_CFG,
    });

    const baseRow = result.highWrRows.find(
      (r) => r.kind === 'base_zone' && r.baseZoneKey === 'M5 ▲ Origin'
    );
    expect(baseRow).toBeUndefined();

    const revived = result.highWrRows.find(
      (r) =>
        r.kind === 'chain_setup' &&
        r.baseZoneKey === 'M5 ▲ Origin' &&
        r.rule.requiredMotif?.parentConstraints?.some((c) => c.tfTag === 'H1' && c.aligned === true)
    );
    expect(revived).toBeDefined();
    expect(revived!.winRate).toBe(60);
    expect(revived!.profitableMonthsPct).toBe(100);
    expect(revived!.exitModel).toBe('fixed_2r');
    expect(revived!.upliftSummaryFa).toContain('WR');

    const lock = {
      allowedTfs: ['M5'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'tf_role_family' as const,
      exitModel: 'fixed_2r' as const,
      appliedAtMs: minTimeMs,
      rules: [revived!.rule],
    };
    const goodT = devPool.find((t) => t.id === 'h1_ok_0_0')!;
    const badT = devPool.find((t) => t.id === 'no_h1_0_0')!;
    expect(tradeAllowedByZoneLock(goodT, lock)).toBe(true);
    expect(tradeAllowedByZoneLock(badT, lock)).toBe(false);
    expect(boxAllowedByZoneLock(makeBoxFromTrade(goodT), lock)).toBe(true);
    expect(boxAllowedByZoneLock(makeBoxFromTrade(badT), lock)).toBe(false);
  });

  it('separates high-WR 1:2 (WR >= 50%) from high-RR 1:6 (even with WR < 50%) monthly', () => {
    const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const cutoffMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const devPool: SimulatedTradeSetup[] = [];

    // Runner zone: 40% WR (2 wins at 6R = +12R, 3 losses = -3R -> +9R/month), NEVER hits 1:2 >= 50%
    // Wait: 2 wins TP5 (6R) + 3 losses = 40% WR -> passes fixed_6r monthly, fails WR >= 50% on high_wr_1to2!
    for (let m = 0; m < 6; m++) {
      for (let i = 0; i < 5; i++) {
        devPool.push(
          makeTrade({
            id: `runner_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 2 + i * 3, 10, 0, 0),
            tfTag: 'M15',
            nodeTypeKey: 'M15 ▲ DP(H1)',
            conciseRole: 'DP(H1)',
            hitTPByMode: allModes(i < 2 ? 5 : 0),
          })
        );
      }
    }

    // High-WR zone: 60% WR (3 wins capped at TP2 = 2R, 2 losses = -2R -> +4R/month), fails 1:6 because never reaches 4R/6R/10R!
    for (let m = 0; m < 6; m++) {
      for (let i = 0; i < 5; i++) {
        devPool.push(
          makeTrade({
            id: `scalp_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 4 + i * 3, 11, 0, 0),
            nodeTypeKey: 'M5 ▲ LS(H1)',
            conciseRole: 'LS(H1)',
            hitTPByMode: allModes(i < 3 ? 2 : 0),
          })
        );
      }
    }

    const config = {
      ...buildAutoMonthlyScreenerConfig({ minTimeMs, cutoffMs }),
      grouping: 'core_role' as const,
      includeChains: false,
      exitSearchScope: 'pure_rr' as const,
      minHighWrPct: 50,
      minProfitableMonthsPct: 100,
    };
    const res = screenMonthlyZonesAndChains({
      devPool,
      minTimeMs,
      cutoffMs,
      config,
      moneyCfg: MONEY_CFG,
    });

    const runnerInWr = res.highWrRows.find((r) => r.baseZoneKey === 'M15 ▲ DP');
    const runnerInRr = res.highRrRows.find((r) => r.baseZoneKey === 'M15 ▲ DP');
    expect(runnerInWr).toBeUndefined();
    expect(runnerInRr).toBeDefined();
    expect(runnerInRr!.winRate).toBe(40);
    expect(runnerInRr!.exitModel).toBe('fixed_6r');

    const scalpInWr = res.highWrRows.find((r) => r.baseZoneKey === 'M5 ▲ LS');
    const scalpInRr = res.highRrRows.find((r) => r.baseZoneKey === 'M5 ▲ LS');
    expect(scalpInWr).toBeDefined();
    expect(scalpInWr!.winRate).toBe(60);
    expect(scalpInWr!.exitModel).toBe('fixed_2r');
    expect(scalpInRr).toBeUndefined();
  });

  it('maintains exact funnel sums and prioritizes specific chain rules over base rules on the 20% vault', () => {
    const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const cutoffMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const maxTimeMs = Date.UTC(2026, 7, 15, 0, 0, 0);
    const devPool: SimulatedTradeSetup[] = [];
    for (let m = 0; m < 6; m++) {
      for (let i = 0; i < 4; i++) {
        devPool.push(
          makeTrade({
            id: `f_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 3 + i * 4, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(i < 2 ? 2 : 5),
            parents:
              i < 2
                ? [{ tf: '1h', tfTag: 'H1', role: 'H1 ▲ Origin', aligned: true }]
                : [],
          })
        );
      }
    }

    const config = {
      ...buildAutoMonthlyScreenerConfig({ minTimeMs, cutoffMs }),
      grouping: 'core_role' as const,
      includeChains: true,
      exitSearchScope: 'pure_rr' as const,
      minHighWrPct: 50,
      minProfitableMonthsPct: 80,
    };
    const res = screenMonthlyZonesAndChains({
      devPool,
      minTimeMs,
      cutoffMs,
      config,
      moneyCfg: MONEY_CFG,
    });

    for (const [funnel, rows] of [
      [res.highWrFunnel, res.highWrRows],
      [res.highRrFunnel, res.highRrRows],
    ] as const) {
      expect(funnel.baseCandidates + funnel.chainCandidates).toBe(funnel.totalCandidates);
      expect(
        funnel.passedCount +
          funnel.failedMinTrades +
          funnel.failedActiveMonths +
          funnel.failedMonthlyPct +
          funnel.failedWinRate +
          funnel.failedAntiLuck
      ).toBe(funnel.totalCandidates);
      expect(funnel.passedCount).toBe(rows.length);
    }

    // Build a vault trade that matches BOTH the base rule (fixed_2r) and specific chain rule (fixed_6r)
    const baseRow = res.highWrRows.find((r) => r.kind === 'base_zone')!;
    expect(baseRow).toBeDefined();
    const specificRow = {
      ...baseRow,
      id: 'chain_override',
      kind: 'chain_setup' as const,
      exitModel: 'fixed_6r' as const,
      rule: {
        ...baseRow.rule,
        id: 'rule_chain_specific',
        exitModel: 'fixed_6r' as const,
        requiredMotif: {
          ...baseRow.rule.requiredMotif!,
          parentConstraints: [{ tfTag: 'H1', aligned: true }],
        },
      },
    };
    const vaultTrade = makeTrade({
      id: 'vault_dual',
      entryTimeMs: cutoffMs + 2 * DAY_MS,
      nodeTypeKey: 'M5 ▲ Origin(H4)',
      conciseRole: 'Origin(H4)',
      hitTPByMode: allModes(5), // hits TP5 (6R)!
      parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▲ Origin', aligned: true }],
    });
    const vaultReport = evaluateMonthlyScreenerVault({
      selectedRows: [baseRow, specificRow],
      vaultPool: [vaultTrade],
      cutoffMs,
      maxTimeMs,
      moneyCfg: MONEY_CFG,
      devTradesCount: devPool.length,
      purgedBoundaryCount: 0,
    });

    expect(vaultReport.orderedRules[0].id).toBe('rule_chain_specific');
    expect(vaultReport.summary).not.toBeNull();
    // 0.06 lot * $10/pip * 20 pips = $12 risk; 6R = +$72 (vs 2R = +$24)
    expect(vaultReport.summary!.netDollarsText).toBe('+$72');
    expect(vaultReport.perRowVault).toHaveLength(2);
  });

  it('drops trades without entryContext under minRoomToWallR to match zoneLock parity', () => {
    const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const cutoffMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const devPool: SimulatedTradeSetup[] = [];

    // 6 months: 2 winners WITH entryContext & wide wallDistPrice (roomR = 10/2 = 5 >= 2),
    // 2 winners WITHOUT entryContext, and 2 losers WITH narrow wallDistPrice (roomR = 1/2 = 0.5 < 2).
    // Note: base zone has 4W/2L = 66.7% WR. With room>=2 filter:
    // - Correctly matching zoneLock: ONLY the 2 wide-room trades pass (12 trades, 100% WR).
    // - Buggy old behavior: also keeps the 2 missing-entryContext trades (24 trades).
    for (let m = 0; m < 6; m++) {
      for (let i = 0; i < 2; i++) {
        devPool.push(
          makeTrade({
            id: `ec_wide_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 2 + i * 3, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(2),
            wallDistPrice: 10,
          })
        );
        devPool.push(
          makeTrade({
            id: `ec_missing_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 10 + i * 3, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(2),
          })
        );
        devPool.push(
          makeTrade({
            id: `ec_tight_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 18 + i * 3, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(0),
            wallDistPrice: 1,
          })
        );
      }
    }

    const res = screenMonthlyZonesAndChains({
      devPool,
      minTimeMs,
      cutoffMs,
      config: {
        ...buildAutoMonthlyScreenerConfig({ minTimeMs, cutoffMs }),
        grouping: 'core_role',
        includeChains: true,
        exitSearchScope: 'pure_rr',
        minHighWrPct: 50,
        minProfitableMonthsPct: 100,
        minTrainTrades: 10,
      },
      moneyCfg: MONEY_CFG,
    });

    const roomRow = res.highWrRows.find((r) => r.rule.minRoomToWallR === 2);
    expect(roomRow).toBeDefined();
    expect(roomRow!.trades).toBe(12);
    const lock = {
      allowedTfs: ['M5'],
      allowedHours: Array.from({ length: 24 }, (_, i) => i),
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'tf_role_family' as const,
      exitModel: 'fixed_2r' as const,
      appliedAtMs: minTimeMs,
      rules: [roomRow!.rule],
    };
    const matchedByZoneLock = devPool.filter((t) => tradeAllowedByZoneLock(t, lock)).length;
    expect(roomRow!.trades).toBe(matchedByZoneLock);
  });

  it('weights score by sample size so larger proven samples outrank tiny identical-WR samples', () => {
    const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const cutoffMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const devPool: SimulatedTradeSetup[] = [];

    // Both zones have identical 66.7% WR and 100% positive months and similar DD ratio?
    // Small: 12 trades (8W, 4L -> 66.7% WR), Big: 60 trades (40W, 20L -> 66.7% WR)
    // Wait: both start winning/losing in alternating pattern so maxEquityDdMoney stays proportional/low.
    for (let m = 0; m < 6; m++) {
      // Small zone: 2 trades/month (alternating) — wait make 1W+1L? No, 2W/1L per month = 18 trades?
      // Better: 6 months × (2W + 1L) = 18 trades for M5 ▲ LS, vs 6 months × (10W + 5L) = 90 trades for M5 ▲ Origin
      // Even cleaner: keep exact 100% WR (0 DD) for both so DD denominator = 25 is identical!
      // Small: 12 trades (2W/mo), Big: 60 trades (10W/mo), netMoney Big is 5x -> already bigger.
      // To specifically test sample weight independently of netMoney, give Small HUGE riskPips (5x) so netMoney & PF & WR & monthlyPct are ALL identical!
      for (let i = 0; i < 2; i++) {
        devPool.push({
          ...makeTrade({
            id: `small_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 2 + i * 5, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ LS(H1)',
            conciseRole: 'LS(H1)',
            hitTPByMode: allModes(2),
          }),
          slModes: Object.fromEntries(
            STOP_LOSS_MODES_ORDER.map((mode) => [
              mode,
              {
                ...makeOutcome(mode, 2, Date.UTC(2026, m, 2 + i * 5, 10, 0, 0), Date.UTC(2026, m, 2 + i * 5, 11, 0, 0)),
                riskPips: 100, // 5x risk -> same total profit & DD ratio as 5x more trades at 20 pips!
              },
            ])
          ) as Record<StopLossMode, SingleSlModeOutcome>,
        });
      }
      for (let i = 0; i < 10; i++) {
        devPool.push(
          makeTrade({
            id: `big_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 2 + i * 2, 11, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(2),
          })
        );
      }
    }

    const res = screenMonthlyZonesAndChains({
      devPool,
      minTimeMs,
      cutoffMs,
      config: {
        ...buildAutoMonthlyScreenerConfig({ minTimeMs, cutoffMs }),
        grouping: 'core_role',
        includeChains: false,
        exitSearchScope: 'pure_rr',
        minHighWrPct: 50,
        minProfitableMonthsPct: 100,
      },
      moneyCfg: MONEY_CFG,
    });

    const smallRow = res.highWrRows.find((r) => r.baseZoneKey === 'M5 ▲ LS')!;
    const bigRow = res.highWrRows.find((r) => r.baseZoneKey === 'M5 ▲ Origin')!;
    expect(smallRow).toBeDefined();
    expect(bigRow).toBeDefined();
    expect(smallRow.netMoney).toBeCloseTo(bigRow.netMoney, 2);
    expect(bigRow.score).toBeGreaterThan(smallRow.score);
  });

  it('prunes 2-piece chains that do not beat their accepted 1-piece parent by the uplift threshold, and emits monotonic progress', () => {
    const minTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const cutoffMs = Date.UTC(2026, 6, 1, 0, 0, 0);
    const devPool: SimulatedTradeSetup[] = [];

    // Raw M5 ▲ Origin: loses badly (all 20 extra trades lose) so H1 aligned 1-piece chain is revived!
    // Inside H1 aligned (30 trades total -> 60% WR? No, give 29 with H4+H1 and 1 loser with only H1 so H4+H1 has tiny ~+1.5% WR edge < +4%!).
    // Specifically: 6 months × (4W + 2L) with H4+H1 aligned = 36 trades (24W/12L = 66.67% WR).
    // Plus 2 extra losers with ONLY H1 aligned = 38 trades (24W/14L = 63.16% WR). Difference = +3.51% (< +4% uplift!).
    // Plus 30 raw losers with NO H1/H4 parent so raw base fails completely.
    for (let m = 0; m < 6; m++) {
      for (let i = 0; i < 6; i++) {
        devPool.push(
          makeTrade({
            id: `h4_h1_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 2 + i * 2, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(i < 4 ? 2 : 0),
            parents: [
              { tf: '4h', tfTag: 'H4', role: 'H4 ▲ Flag', aligned: true },
              { tf: '1h', tfTag: 'H1', role: 'H1 ▲ Flag', aligned: true },
            ],
          })
        );
      }
      if (m < 2) {
        devPool.push(
          makeTrade({
            id: `h1_only_loss_${m}`,
            entryTimeMs: Date.UTC(2026, m, 20, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(0),
            parents: [{ tf: '1h', tfTag: 'H1', role: 'H1 ▲ Flag', aligned: true }],
          })
        );
        devPool.push(
          makeTrade({
            id: `h4_only_loss_${m}`,
            entryTimeMs: Date.UTC(2026, m, 21, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(0),
            parents: [{ tf: '4h', tfTag: 'H4', role: 'H4 ▲ Flag', aligned: true }],
          })
        );
      }
      for (let i = 0; i < 5; i++) {
        devPool.push(
          makeTrade({
            id: `raw_loss_${m}_${i}`,
            entryTimeMs: Date.UTC(2026, m, 22 + i, 10, 0, 0),
            nodeTypeKey: 'M5 ▲ Origin(H4)',
            conciseRole: 'Origin(H4)',
            hitTPByMode: allModes(0),
          })
        );
      }
    }

    const progressMarks: number[] = [];
    const res = screenMonthlyZonesAndChains({
      devPool,
      minTimeMs,
      cutoffMs,
      config: {
        ...buildAutoMonthlyScreenerConfig({ minTimeMs, cutoffMs }),
        grouping: 'core_role',
        includeChains: true,
        exitSearchScope: 'pure_rr',
        minHighWrPct: 50,
        minProfitableMonthsPct: 100,
      },
      moneyCfg: MONEY_CFG,
      onProgress: (pct) => progressMarks.push(pct),
    });

    const twoPiece = res.highWrRows.find(
      (r) => (r.rule.requiredMotif?.parentConstraints?.length ?? 0) === 2
    );
    expect(twoPiece).toBeUndefined();
    expect(progressMarks.length).toBeGreaterThanOrEqual(2);
    expect(progressMarks[progressMarks.length - 1]).toBe(100);
    for (let i = 1; i < progressMarks.length; i++) {
      expect(progressMarks[i]).toBeGreaterThanOrEqual(progressMarks[i - 1]);
    }
  });
});
