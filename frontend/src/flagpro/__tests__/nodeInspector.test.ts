import { describe, expect, it } from 'vitest';
import { SimulatedTradeSetup, StopLossMode } from '../types';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { inspectSingleZone } from '../dashboard/truthAuditEngine';

const DAY_MS = 86_400_000;
const BASE_MS = Date.UTC(2025, 0, 5, 0, 0, 0);

const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.1,
  pipValuePerStdLot: 10,
  commissionPerLot: 6,
  exitModel: 'scale_out_be',
};

function makeInspectorSetup(opts: {
  id: string;
  dayOffset: number;
  utcHour: number;
  riskPips: number;
  hitTP: number;
  mtfAlignment?: 'aligned' | 'counter' | 'standalone';
  parentTf?: 'H1' | 'H4' | 'D1' | null;
  zoneKey?: string;
}): SimulatedTradeSetup {
  const entryTimeMs = BASE_MS + opts.dayOffset * DAY_MS + opts.utcHour * 3_600_000;
  const exitTimeMs = entryTimeMs + 3_600_000;
  const scaleOutAvgR = opts.hitTP >= 2 ? 1.25 : opts.hitTP === 1 ? 0.25 : -1;
  const tpTimes = [1, 2, 3, 4, 5, 6].map((lv) => (opts.hitTP >= lv ? entryTimeMs + lv * 600_000 : 0));
  const slOut = {
    slPrice: 1995,
    riskPrice: opts.riskPips * 0.1,
    riskPips: opts.riskPips,
    hitTP: opts.hitTP,
    isClosed: true,
    exitTimeMs,
    exitPrice: opts.hitTP > 0 ? 2005 : 1995,
    standardR: opts.hitTP >= 2 ? 2 : -1,
    scaleOutHitTP: opts.hitTP,
    scaleOutAvgR,
    outcomeLabel: opts.hitTP > 0 ? `Win_1:${opts.hitTP}` : 'Loss_SL',
    maeR: opts.hitTP > 0 ? 0.2 : 1,
    mfeR: opts.hitTP >= 2 ? 2.5 : 0.2,
    scaleOutClosed: true,
    scaleOutExitTimeMs: exitTimeMs,
    beOnlyHitTP: opts.hitTP,
    beOnlyClosed: true,
    beOnlyExitTimeMs: exitTimeMs,
    tpTimes,
  };
  const zoneKey = opts.zoneKey ?? 'M5 ▼ Origin/RS';
  return {
    id: opts.id,
    boxId: `b-${opts.id}`,
    boxName: zoneKey,
    roleTag: 'Origin/RS',
    conciseRole: 'Origin/RS',
    originSourceTfTag: opts.parentTf ?? '',
    tf: '5m',
    tfTag: 'M5',
    isBuy: false,
    boxStartTimeMs: entryTimeMs - 300_000,
    confirmTimeMs: entryTimeMs - 60_000,
    entryTimeMs,
    waitBarsToEntry: 2,
    entryPrice: 2000,
    slPrice: 1995,
    risk: opts.riskPips * 0.1,
    riskPips: opts.riskPips,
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
    hitTP: opts.hitTP,
    isClosed: true,
    exitTimeMs,
    realizedR: scaleOutAvgR,
    scaleOutAvgR,
    smartScore: 50,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeName: zoneKey,
    nodeTypeKey: zoneKey,
    slModes: {
      fixed_pips: { ...slOut, mode: 'fixed_pips' },
      atr_buffer: { ...slOut, mode: 'atr_buffer' },
      pure_atr: { ...slOut, mode: 'pure_atr' },
      box_percent: { ...slOut, mode: 'box_percent' },
    } as Record<StopLossMode, typeof slOut & { mode: StopLossMode }>,
    passport: {
      boxTfTag: 'M5',
      primaryRole: 'Origin',
      shortChartTitle: zoneKey,
      descriptionFa: zoneKey,
      anchorIp: null,
      reactionCount: 0,
      reactions: [],
      evolutionChain: [],
      evolutionChainText: '',
      swapGeneration: 0,
      parentBoxId: null,
      causalChainNodes: [],
      causalChainText: zoneKey,
      fractalParents: opts.parentTf
        ? [
            {
              boxId: 'p1',
              tf: opts.parentTf === 'D1' ? '1D' : opts.parentTf === 'H4' ? '4h' : '1h',
              tfTag: opts.parentTf,
              role: 'Flag',
              isBullish: false,
              aligned: opts.mtfAlignment !== 'counter',
            },
          ]
        : [],
      fractalChainText: zoneKey,
      mtfAlignment: opts.mtfAlignment ?? 'aligned',
    },
    color: '#000',
  };
}

describe('V-11 inspectSingleZone', () => {
  it('accurately breaks down H1/H2, 4 UTC sessions, 3 SL tiers, parent TFs, months, and exit reasons', () => {
    const hours = [2, 10, 15, 20]; // Asia, London, NY, Night
    const pool: SimulatedTradeSetup[] = [];
    for (let i = 0; i < 24; i++) {
      pool.push(
        makeInspectorSetup({
          id: `z-${i}`,
          dayOffset: i * 10, // spans ~240 days (8 months)
          utcHour: hours[i % 4],
          riskPips: 10 + (i % 3) * 20, // 10, 30, 50 -> small / medium / large
          hitTP: i % 2 === 0 ? 2 : 0,
          mtfAlignment: i % 3 === 0 ? 'counter' : 'aligned',
          parentTf: i % 2 === 0 ? 'H1' : 'H4',
        })
      );
    }
    // Add unrelated zone that must be ignored
    pool.push(
      makeInspectorSetup({
        id: 'other',
        dayOffset: 5,
        utcHour: 10,
        riskPips: 15,
        hitTP: 2,
        zoneKey: 'M15 ▲ Flag',
      })
    );

    const report = inspectSingleZone({
      pool,
      zoneKey: 'M5 ▼ Origin/RS',
      grouping: 'exact',
      slMode: 'atr_buffer',
      exitModel: 'scale_out_be',
      moneyCfg: MONEY_CFG,
      minTimeMs: BASE_MS,
      maxTimeMs: BASE_MS + 240 * DAY_MS,
    });

    expect(report.overall.trades).toBe(24);
    expect(report.half1.trades + report.half2.trades).toBe(24);
    expect(report.sessions).toHaveLength(4);
    expect(report.sessions.reduce((s, r) => s + r.trades, 0)).toBe(24);
    expect(report.sessions.every((r) => r.trades === 6 && r.lowSample)).toBe(true);
    expect(report.slBuckets).toHaveLength(3);
    expect(report.slBuckets.reduce((s, r) => s + r.trades, 0)).toBe(24);
    expect(report.parentTfs.reduce((s, r) => s + r.trades, 0)).toBe(24);
    expect(report.alignments.reduce((s, r) => s + r.trades, 0)).toBe(24);
    expect(report.months.reduce((s, r) => s + r.trades, 0)).toBe(24);
    expect(report.exitReasons.reduce((s, r) => s + r.trades, 0)).toBe(24);
  });
});
