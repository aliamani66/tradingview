import { describe, expect, it } from 'vitest';
import { EntryMarketContext, SimulatedTradeSetup, StopLossMode } from '../types';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';
import { discoverContextualSetups } from '../dashboard/setupDiscoveryEngine';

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
  hitTP: number;
  entryContext?: EntryMarketContext;
}): SimulatedTradeSetup {
  const entryTimeMs = BASE_MS + opts.dayOffset * DAY_MS;
  const exitTimeMs = entryTimeMs + 3_600_000;
  const scaleOutAvgR = opts.hitTP >= 2 ? 1.25 : -1;
  const tpTimes = [1, 2, 3, 4, 5, 6].map((lv) => (opts.hitTP >= lv ? entryTimeMs + lv * 600_000 : 0));
  const slOut = {
    mode: 'atr_buffer' as StopLossMode,
    slPrice: 2005,
    riskPrice: 5,
    riskPips: 50,
    hitTP: opts.hitTP,
    isClosed: true,
    exitTimeMs,
    exitPrice: opts.hitTP > 0 ? 1990 : 2005,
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
  return {
    id: opts.id,
    boxId: `b-${opts.id}`,
    boxName: 'M5 ▼ Mouth(H1)',
    roleTag: 'Mouth',
    conciseRole: 'Mouth',
    originSourceTfTag: 'H1',
    tf: '5m',
    tfTag: 'M5',
    isBuy: false,
    boxStartTimeMs: entryTimeMs - 300_000,
    confirmTimeMs: entryTimeMs - 60_000,
    entryTimeMs,
    waitBarsToEntry: 2,
    entryPrice: 2000,
    slPrice: 2005,
    risk: 5,
    riskPips: 50,
    spreadPips: 1,
    tp1: 1995,
    tp2: 1990,
    tp3: 1985,
    tp4: 1980,
    tp5: 1970,
    tp6: 1950,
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
    nodeName: 'M5 ▼ Mouth(H1)',
    nodeTypeKey: 'M5 ▼ Mouth(H1)',
    slModes: {
      fixed_pips: { ...slOut, mode: 'fixed_pips' },
      atr_buffer: { ...slOut, mode: 'atr_buffer' },
      pure_atr: { ...slOut, mode: 'pure_atr' },
      box_percent: { ...slOut, mode: 'box_percent' },
    },
    entryContext: opts.entryContext,
    color: '#000',
  };
}

describe('C-05 setupDiscoveryEngine', () => {
  it('returns missing_entry_context when trades do not carry entryContext', () => {
    const pool = Array.from({ length: 40 }, (_, i) =>
      makeSetup({ id: `old-${i}`, dayOffset: i * 5, hitTP: 2, entryContext: undefined })
    );
    const res = discoverContextualSetups({
      pool,
      moneyCfg: MONEY_CFG,
      minTimeMs: BASE_MS,
      maxTimeMs: BASE_MS + 200 * DAY_MS,
    });
    expect(res.status).toBe('missing_entry_context');
    expect(res.setups).toHaveLength(0);
    expect(res.messageFa).toContain('بک‌تست جدید');
  });

  it('discovers aligned + open room-to-wall recipe from an overall losing zone and returns an executable ZoneFilterRule', () => {
    const pool: SimulatedTradeSetup[] = [];
    // 200 trades evenly across 300 days:
    // - 80 healthy (aligned, roomR = 2.5 -> wallDistPrice = 12.5): 75% hit TP2 -> very profitable in H1 & H2
    // - 60 blocked wall (aligned, roomR = 0.4 -> wallDistPrice = 2.0): 90% stop out (-1R)
    // - 60 counter trend (counter, roomR = 3.0 -> wallDistPrice = 15.0): 90% stop out (-1R)
    // Overall PF across 200 trades < 0.9!
    for (let i = 0; i < 200; i++) {
      const dayOffset = Math.floor((i * 300) / 200);
      const bucket = i % 5; // 0,1 -> healthy (80); 2,3 -> 60% blocked/counter; 4 -> mixed bad
      if (bucket === 0 || bucket === 1) {
        const isWin = i % 8 !== 0; // ~87.5% win
        pool.push(
          makeSetup({
            id: `h-${i}`,
            dayOffset,
            hitTP: isWin ? 2 : 0,
            entryContext: {
              h1Trend: 'down',
              m15Trend: 'down',
              trendAlignment: 'aligned',
              approachSpeed: 'gentle_pullback',
              launchedFromHtfTf: null,
              launchedFromHtfRole: null,
              opposingWallTf: 'H1',
              opposingWallRole: 'H1 ▲ Origin',
              wallDistPrice: 12.5,
              roomPips: 125,
              roomR: 2.5,
              roomBucket: 'good_2_to_3r',
              summaryFa: 'هم‌جهت با فضای باز 2.5R',
            },
          })
        );
      } else if (bucket === 2 || (bucket === 4 && i % 2 === 0)) {
        // Blocked by opposing wall
        pool.push(
          makeSetup({
            id: `w-${i}`,
            dayOffset,
            hitTP: 0,
            entryContext: {
              h1Trend: 'down',
              m15Trend: 'down',
              trendAlignment: 'aligned',
              approachSpeed: 'normal',
              launchedFromHtfTf: null,
              launchedFromHtfRole: null,
              opposingWallTf: 'H1',
              opposingWallRole: 'H1 ▲ Origin',
              wallDistPrice: 2.0,
              roomPips: 20,
              roomR: 0.4,
              roomBucket: 'blocked_lt_1r',
              summaryFa: 'بسته جلوی دیوار 0.4R',
            },
          })
        );
      } else {
        // Counter trend
        pool.push(
          makeSetup({
            id: `c-${i}`,
            dayOffset,
            hitTP: 0,
            entryContext: {
              h1Trend: 'up',
              m15Trend: 'up',
              trendAlignment: 'counter',
              approachSpeed: 'normal',
              launchedFromHtfTf: null,
              launchedFromHtfRole: null,
              opposingWallTf: 'H1',
              opposingWallRole: 'H1 ▲ Origin',
              wallDistPrice: 15.0,
              roomPips: 150,
              roomR: 3.0,
              roomBucket: 'open_3r_plus',
              summaryFa: 'خلاف جهت موج',
            },
          })
        );
      }
    }

    const res = discoverContextualSetups({
      pool,
      moneyCfg: MONEY_CFG,
      minTimeMs: BASE_MS,
      maxTimeMs: BASE_MS + 300 * DAY_MS,
    });

    expect(res.status).toBe('ready');
    expect(res.setups.length).toBeGreaterThan(0);

    const top = res.setups[0];
    expect(top.rawBaseline.profitFactor).toBeLessThan(1.0);
    expect(top.profitFactor).toBeGreaterThan(1.6);
    expect(top.trendFilter).toBe('aligned_only');
    expect(top.minRoomToWallR).toBeGreaterThanOrEqual(2);
    expect(top.recipeFa).toContain('M5');
    expect(top.comparisonFa).toContain('بدون این شروط');

    const matched = pool.filter((s) => tradeMatchesZoneFilter(s, top.rule));
    expect(matched).toHaveLength(80);
    expect(matched.every((s) => s.entryContext?.trendAlignment === 'aligned' && (s.entryContext?.roomR ?? 0) >= 2)).toBe(true);
  });
});
