import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  EntryMarketContext,
  FlagBoxItem,
  SimulatedTradeSetup,
  StopLossMode,
  ZoneLockSettings,
} from '../types';
import {
  boxAllowedByZoneLock,
  normalizeZoneLock,
  tradeMatchesZoneFilter,
} from '../engine/zoneLock';
import { buildReactionTable } from '../dashboard/reactionTable';

const BASE_MS = Date.UTC(2025, 3, 1, 10, 0, 0);

function makeTrade(opts: {
  id: string;
  entryContext?: EntryMarketContext;
  hitTP?: number;
  risk?: number;
}): SimulatedTradeSetup {
  const hitTP = opts.hitTP ?? 1;
  const risk = opts.risk ?? 5;
  const slOut = {
    mode: 'atr_buffer' as StopLossMode,
    slPrice: 1995,
    riskPrice: risk,
    riskPips: risk * 10,
    hitTP,
    isClosed: true,
    exitTimeMs: BASE_MS + 3_600_000,
    exitPrice: hitTP > 0 ? 2005 : 1995,
    standardR: hitTP > 0 ? 1 : -1,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: hitTP > 0 ? 0.25 : -1,
    outcomeLabel: hitTP > 0 ? 'Win_1:1' : 'Loss_SL',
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
    boxStartTimeMs: BASE_MS - 300_000,
    confirmTimeMs: BASE_MS - 60_000,
    entryTimeMs: BASE_MS,
    waitBarsToEntry: 2,
    entryPrice: 2000,
    slPrice: 1995,
    risk,
    riskPips: risk * 10,
    spreadPips: 1,
    tp1: 1995,
    tp2: 1990,
    tp3: 1985,
    tp4: 1980,
    tp1TimeMs: hitTP >= 1 ? BASE_MS + 600_000 : 0,
    tp2TimeMs: 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP,
    isClosed: true,
    exitTimeMs: BASE_MS + 3_600_000,
    realizedR: hitTP > 0 ? 0.25 : -1,
    scaleOutAvgR: hitTP > 0 ? 0.25 : -1,
    smartScore: 50,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    nodeName: 'M5 ▼ Mouth(H1)',
    nodeTypeKey: 'M5 ▼ Mouth(H1)',
    slModes: {
      fixed_pips: { ...slOut, mode: 'fixed_pips', riskPrice: risk * 2 },
      atr_buffer: { ...slOut, mode: 'atr_buffer', riskPrice: risk },
      pure_atr: { ...slOut, mode: 'pure_atr', riskPrice: risk },
      box_percent: { ...slOut, mode: 'box_percent', riskPrice: risk },
    },
    entryContext: opts.entryContext,
    color: '#000',
  };
}

const HEALTHY_CTX: EntryMarketContext = {
  h1Trend: 'down',
  m15Trend: 'down',
  trendAlignment: 'aligned',
  approachSpeed: 'gentle_pullback',
  launchedFromHtfTf: 'H1',
  launchedFromHtfRole: 'H1 ▼ Origin',
  opposingWallTf: 'H1',
  opposingWallRole: 'H1 ▲ Origin',
  wallDistPrice: 16, // 16 / 5 = 3.2R under atr_buffer
  roomPips: 160,
  roomR: 3.2,
  roomBucket: 'open_3r_plus',
  summaryFa: 'روند H1 نزولی (هم‌جهت)',
};

describe('C-04 zoneLock & reactionTable with entryContext', () => {
  it('filters trades by minRoomToWallR, trendFilter, requireLaunchedFromHtf, forbidSharpSpike while keeping box visible', () => {
    const ruleLock: ZoneLockSettings = {
      allowedTfs: ['M5'],
      allowedHours: [10],
      side: 'ALL',
      selectedZoneKeys: ['M5 ▼ Mouth(H1)'],
      grouping: 'exact',
      exitModel: DEFAULT_FLAGPRO_SETTINGS.exitModel,
      appliedAtMs: BASE_MS,
      minRoomToWallR: 2,
      trendFilter: 'aligned_only',
      requireLaunchedFromHtf: true,
      forbidSharpSpike: true,
    };

    const goodTrade = makeTrade({ id: 'good', entryContext: HEALTHY_CTX });
    const blockedWallTrade = makeTrade({
      id: 'wall',
      entryContext: { ...HEALTHY_CTX, wallDistPrice: 4, roomR: 0.8, roomBucket: 'blocked_lt_1r' },
    });
    const counterTrade = makeTrade({
      id: 'counter',
      entryContext: { ...HEALTHY_CTX, trendAlignment: 'counter' },
    });
    const noLaunchTrade = makeTrade({
      id: 'nolaunch',
      entryContext: { ...HEALTHY_CTX, launchedFromHtfTf: null, launchedFromHtfRole: null },
    });
    const spikeTrade = makeTrade({
      id: 'spike',
      entryContext: { ...HEALTHY_CTX, approachSpeed: 'sharp_spike' },
    });

    expect(tradeMatchesZoneFilter(goodTrade, ruleLock)).toBe(true);
    expect(tradeMatchesZoneFilter(blockedWallTrade, ruleLock)).toBe(false);
    expect(tradeMatchesZoneFilter(counterTrade, ruleLock)).toBe(false);
    expect(tradeMatchesZoneFilter(noLaunchTrade, ruleLock)).toBe(false);
    expect(tradeMatchesZoneFilter(spikeTrade, ruleLock)).toBe(false);

    // Rescaling roomR under fixed_pips (riskPrice = 10 -> 16/10 = 1.6R < 2) must reject when rule uses fixed_pips
    expect(
      tradeMatchesZoneFilter(goodTrade, {
        ...ruleLock,
        rules: [
          {
            id: 'r1',
            allowedTfs: ['M5'],
            allowedHours: [10],
            side: 'ALL',
            selectedZoneKeys: ['M5 ▼ Mouth(H1)'],
            grouping: 'exact',
            slMode: 'fixed_pips',
            minRoomToWallR: 2,
          },
        ],
      })
    ).toBe(false);

    // Chart box visibility is unaffected (boxes stay drawn before entry)
    const boxStub = {
      tfTag: 'M5',
      isBullish: false,
      nodeTypeKey: 'M5 ▼ Mouth(H1)',
      conciseRoleTag: 'Mouth',
    } as unknown as FlagBoxItem;
    expect(boxAllowedByZoneLock(boxStub, ruleLock)).toBe(true);
  });

  it('normalizeZoneLock preserves entry-context filter fields at top-level and inside rules[]', () => {
    const raw: ZoneLockSettings = {
      allowedTfs: ['M5'],
      allowedHours: [10, 11],
      side: 'ALL',
      selectedZoneKeys: ['M5 ▼ Mouth(H1)'],
      grouping: 'exact',
      exitModel: 'scale_out_be',
      appliedAtMs: BASE_MS,
      minRoomToWallR: 2.5,
      trendFilter: 'no_counter',
      requireLaunchedFromHtf: true,
      forbidSharpSpike: true,
      rules: [
        {
          id: 'ctx-rule',
          allowedTfs: ['M5'],
          allowedHours: [10],
          side: 'SELL',
          selectedZoneKeys: ['M5 ▼ Mouth(H1)'],
          grouping: 'exact',
          minRoomToWallR: 1.5,
          trendFilter: 'aligned_only',
          requireLaunchedFromHtf: false,
          forbidSharpSpike: true,
        },
      ],
    };

    const norm = normalizeZoneLock(raw);
    expect(norm).not.toBeNull();
    expect(norm!.minRoomToWallR).toBe(2.5);
    expect(norm!.trendFilter).toBe('no_counter');
    expect(norm!.requireLaunchedFromHtf).toBe(true);
    expect(norm!.forbidSharpSpike).toBe(true);
    expect(norm!.rules![0].minRoomToWallR).toBe(1.5);
    expect(norm!.rules![0].trendFilter).toBe('aligned_only');
    expect(norm!.rules![0].forbidSharpSpike).toBe(true);
  });

  it('buildReactionTable groups new entryContext features and handles missing entryContext', () => {
    const trades = [
      makeTrade({ id: 't1', hitTP: 1, entryContext: HEALTHY_CTX }),
      makeTrade({
        id: 't2',
        hitTP: 0,
        entryContext: {
          ...HEALTHY_CTX,
          roomBucket: 'blocked_lt_1r',
          trendAlignment: 'counter',
          launchedFromHtfTf: null,
          approachSpeed: 'sharp_spike',
        },
      }),
      makeTrade({ id: 't3', hitTP: 1, entryContext: undefined }),
    ];

    const table = buildReactionTable(trades, 'atr_buffer');
    const roomRows = table.rows.filter((r) => r.featureId === 'roomToWall');
    const trendRows = table.rows.filter((r) => r.featureId === 'liveTrend');
    const launchRows = table.rows.filter((r) => r.featureId === 'launchHtf');
    const speedRows = table.rows.filter((r) => r.featureId === 'approachSpeed');

    expect(roomRows.length).toBeGreaterThan(0);
    expect(trendRows.length).toBeGreaterThan(0);
    expect(launchRows.length).toBeGreaterThan(0);
    expect(speedRows.length).toBeGreaterThan(0);
    expect(roomRows.some((r) => r.valueLabel.includes('بدون داده زمینه'))).toBe(true);
    expect(roomRows.some((r) => r.valueLabel.includes('مسیر باز'))).toBe(true);
    expect(trendRows.some((r) => r.valueLabel.includes('هم‌جهت موج'))).toBe(true);
  });
});
