import { describe, expect, it } from 'vitest';
import {
  computePortfolioSimulation,
  computeStagnationStats,
  DEFAULT_LOT_SIZE,
  DEFAULT_RISK_PER_TRADE_USD,
  DEFAULT_STARTING_BALANCE,
  DashboardMoneyConfig,
  EquityPoint,
} from '../dashboard/analyticsEngine';
import {
  computeRunAnalyzer,
  computeRunAnalyzerOptimize,
  computeRunAnalyzerUnify,
  computeRunCsv,
  computeRunInspectTrades,
  computeRunJournal,
  computeRunOverview,
  computeRunTab,
  RunSnapshotCache,
  slimEquityCurve,
  type RunOverviewParams,
} from '../server/runAnalyticsServerCore';
import {
  analyzeBacktestRun,
  unifyBasketWithBestModels,
} from '../dashboard/backtestAnalyzer';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import { runToSnapshot } from '../dashboard/dataSource';
import {
  evaluateBasketOnLockbox,
  partitionBacktestLockboxPool,
} from '../dashboard/validationLab';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';
import type { BacktestTrade } from '../backtest/tradePass';
import type { StoredRun } from '../backtest/backtestApi';

const DAY = 86_400_000;
const BASE_TS = Date.UTC(2025, 0, 1);

function makeTrade(idx: number, dayOffset: number, win: boolean, tfTag = 'M5'): BacktestTrade {
  const entryTimeMs = BASE_TS + dayOffset * DAY + 3_600_000;
  const exitTimeMs = entryTimeMs + 7_200_000;
  const entryPrice = 2000;
  const risk = 2; // 20 pips on XAUUSD (pipSize 0.1)
  const slPrice = entryPrice - risk;
  const hitTP = win ? 2 : 0;
  const realizedR = win ? 2 : -1;
  return {
    id: `t_${idx}`,
    boxId: `b_${idx}`,
    nodeKey: `nk_${idx}`,
    nodeName: `${tfTag} ▲ Flag`,
    nodeTypeKey: `${tfTag} ▲ Flag`,
    boxName: `${tfTag} ▲ Flag`,
    roleTag: 'Flag-BU',
    conciseRole: 'Flag-BU',
    originSourceTfTag: '',
    tf: tfTag === 'M1' ? '1m' : tfTag === 'H4' ? '4h' : '5m',
    tfTag,
    isBuy: true,
    boxStartTimeMs: entryTimeMs - 1_800_000,
    confirmTimeMs: entryTimeMs - 600_000,
    entryTimeMs,
    waitBarsToEntry: 3,
    entryPrice,
    slPrice,
    risk,
    riskPips: 20,
    spreadPips: 1,
    tp1: entryPrice + risk,
    tp2: entryPrice + risk * 2,
    tp3: entryPrice + risk * 3,
    tp4: entryPrice + risk * 4,
    tp5: entryPrice + risk * 6,
    tp6: entryPrice + risk * 10,
    tp1TimeMs: win ? entryTimeMs + 1_800_000 : 0,
    tp2TimeMs: win ? entryTimeMs + 3_600_000 : 0,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    tp5TimeMs: 0,
    tp6TimeMs: 0,
    hitTP,
    isClosed: true,
    isOpen: false,
    exitTimeMs,
    realizedR,
    scaleOutAvgR: realizedR,
    smartScore: 50,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    color: '#00e676',
    labelFirstSeenMs: entryTimeMs - 600_000,
    dpBreakDir: null,
    mouthBreakDir: null,
    mouthParentTfTag: '',
    boxGeometry: {
      t1Ms: entryTimeMs - 1_800_000,
      t2Ms: entryTimeMs - 600_000,
      top: entryPrice + 1,
      bottom: entryPrice - 1,
      confirmationTimeMs: entryTimeMs - 600_000,
    },
    slModes: (['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'] as const).reduce(
      (acc, mode) => {
        acc[mode] = {
          mode,
          slPrice,
          riskPrice: risk,
          riskPips: 20,
          hitTP,
          isClosed: true,
          exitTimeMs,
          exitPrice: win ? entryPrice + risk * 2 : slPrice,
          standardR: realizedR,
          scaleOutHitTP: hitTP,
          scaleOutAvgR: realizedR,
          outcomeLabel: win ? 'Win_1:2' : 'Loss_SL',
          maeR: win ? 0.3 : 1.0,
          mfeR: win ? 2.2 : 0.4,
          stoppedOut: !win,
        };
        return acc;
      },
      {} as NonNullable<BacktestTrade['slModes']>
    ),
  };
}

function makeMoneyCfg(): DashboardMoneyConfig {
  return {
    startingBalance: DEFAULT_STARTING_BALANCE,
    lotSize: DEFAULT_LOT_SIZE,
    sizingMode: 'fixed_risk_usd',
    riskPerTradeUsd: DEFAULT_RISK_PER_TRADE_USD,
    pipValuePerStdLot: 10,
    commissionPerLot: 6,
    swapBuyPerLotPerNight: 0,
    swapSellPerLotPerNight: 0,
    exitModel: 'scale_out_be',
    slModeOverride: 'atr_buffer',
    minStopPips: 0,
  };
}

function makeSampleRun(): StoredRun {
  const trades: BacktestTrade[] = [];
  for (let i = 0; i < 40; i++) {
    trades.push(makeTrade(i, i * 2, i % 3 !== 0, i === 5 ? 'H4' : 'M5'));
  }
  return {
    id: 'run_test_1',
    symbol: 'XAUUSD',
    fromMs: BASE_TS,
    toMs: BASE_TS + 80 * DAY,
    stepSec: 60,
    spreadPips: 1,
    htfAlignment: 'ny_close',
    createdAtMs: BASE_TS + 81 * DAY,
    tradesCount: trades.length,
    status: 'completed',
    completedUntilMs: BASE_TS + 80 * DAY,
    meta: { digits: 2, pointSize: 0.01, pipSize: 0.1 },
    trades,
  };
}

describe('slimEquityCurve', () => {
  it('strips trade references and preserves endpoints and peak equityDdPct on 10,000 points', () => {
    const fakeTrade = { effectiveR: 1 } as EquityPoint['trade'];
    const curve: EquityPoint[] = [];
    for (let i = 0; i < 10_000; i++) {
      const isPeakDd = i === 6_321;
      curve.push({
        index: i,
        timestampMs: BASE_TS + i * 60_000,
        balance: 10_000 + i * 0.5,
        hwm: 10_000 + i * 0.5,
        ddMoney: isPeakDd ? 999 : 10,
        ddPct: isPeakDd ? 9.99 : 0.1,
        floatingEquity: isPeakDd ? 9_001 : 10_000 + i * 0.5,
        equityHwm: 10_000 + i * 0.5,
        equityDdMoney: isPeakDd ? 2500 : 12,
        equityDdPct: isPeakDd ? 23.45 : 0.12,
        tradeMaeMoney: 5,
        tradeMaeR: 0.1,
        netMoney: 1,
        effectiveR: 0.5,
        concurrentOpen: 1,
        trade: fakeTrade,
        event: i % 2 === 0 ? 'entry' : 'exit',
      });
    }

    const slim = slimEquityCurve(curve, 4000);
    expect(slim.length).toBeLessThanOrEqual(4000);
    expect(slim[0].index).toBe(0);
    expect(slim[slim.length - 1].index).toBe(9_999);
    expect(slim.every((p) => p.trade === null)).toBe(true);
    const maxDd = Math.max(...slim.map((p) => p.equityDdPct));
    expect(maxDd).toBe(23.45);
  });
});

describe('RunSnapshotCache', () => {
  it('reserves the trade budget before loading and keeps a giant run alone', async () => {
    const r = makeSampleRun();
    const n = r.trades.length;
    const cache = new RunSnapshotCache(3, 2*n);
    const key = (runId: string, tradesCount = n) => ({runId, tradesCount, updatedAtMs: 1, status:'completed'});
    for (const id of ['a','b']) cache.getOrLoad(key(id), () => ({...r, id}));
    cache.get(key('a'));
    cache.getOrLoad(key('c'), () => ({...r, id:'c'}));
    expect(cache.get(key('b'))).toBeNull();
    expect(cache.get(key('a'))).toBeTruthy();
    const giant = key('giant', 150001);
    await cache.getOrLoadAsync(giant, async () => {
      expect(cache.size).toBe(0);
      return {...r, id:giant.runId};
    });
    expect(cache.size).toBe(1);
    cache.getOrLoad(key('d'), () => ({...r, id:'d'}));
    expect(cache.get(giant)).toBeNull();
    expect(cache.size).toBe(1);
  });

  it('coalesces concurrent misses and never inserts an invalidated read', async () => {
    const cache = new RunSnapshotCache(2);
    const r = makeSampleRun();
    const key = {runId:r.id, updatedAtMs:1, tradesCount:r.trades.length, status:'completed'};
    let loads=0;
    const read=async()=>{loads++; return r;};
    const pending = [cache.getOrLoadAsync(key, read), cache.getOrLoadAsync(key, read)];
    cache.invalidate(r.id);
    const [one,two] = await Promise.all(pending);
    expect(one).toBe(two);
    expect(loads).toBe(1);
    expect(cache.size).toBe(0);
    await expect(cache.getOrLoadAsync(key, async () => { throw Error('failed'); })).rejects.toThrow('failed');
    await cache.getOrLoadAsync(key, read);
    expect(cache.size).toBe(1);
  });

  it('evicts least recently used entries and invalidates on updatedAtMs/tradesCount changes', () => {
    const cache = new RunSnapshotCache(2);
    const r1 = makeSampleRun();
    const r2 = { ...makeSampleRun(), id: 'run_2' };
    const r3 = { ...makeSampleRun(), id: 'run_3' };

    const s1 = cache.getOrLoad({ runId: r1.id, updatedAtMs: 1, tradesCount: r1.trades.length, status: 'completed' }, () => r1);
    expect(cache.get({ runId: r1.id, updatedAtMs: 1, tradesCount: r1.trades.length, status: 'completed' })).toBe(s1);
    cache.getOrLoad({ runId: r2.id, updatedAtMs: 1, tradesCount: r2.trades.length, status: 'completed' }, () => r2);
    // Touch r1 so r2 becomes LRU
    cache.get({ runId: r1.id, updatedAtMs: 1, tradesCount: r1.trades.length, status: 'completed' });
    cache.getOrLoad({ runId: r3.id, updatedAtMs: 1, tradesCount: r3.trades.length, status: 'completed' }, () => r3);

    expect(cache.get({ runId: r2.id, updatedAtMs: 1, tradesCount: r2.trades.length, status: 'completed' })).toBeNull();
    expect(cache.get({ runId: r1.id, updatedAtMs: 1, tradesCount: r1.trades.length, status: 'completed' })).toBe(s1);
    // Invalidated when updatedAtMs changes
    expect(cache.get({ runId: r1.id, updatedAtMs: 2, tradesCount: r1.trades.length, status: 'completed' })).toBeNull();
    cache.invalidate(r1.id);
    expect(cache.get({ runId: r1.id, updatedAtMs: 1, tradesCount: r1.trades.length, status: 'completed' })).toBeNull();
  });
});

describe('computeRunOverview', () => {
  it('matches direct FlagProDashboardApp calculation with lockbox disabled and enabled', () => {
    const run = makeSampleRun();
    const snapshot = runToSnapshot(run);
    const moneyCfg = makeMoneyCfg();

    // Case 1: lockbox disabled
    const paramsOff: RunOverviewParams = {
      lockboxEnabled: false,
      excludeSimpleFlags: false,
      excludeH4Plus: true,
      scopeMode: 'raw_unfiltered',
      moneyCfg,
      analyzerFilter: null,
      basketOverrideMode: 'per_rule',
      revealLockbox: false,
    };
    const overviewOff = computeRunOverview(snapshot, paramsOff);
    const directPool = snapshot.allEvaluatedTrades;
    const activeDirect = directPool.filter((t) => !['H4', 'D1', 'W1'].includes(t.tfTag));
    const directSim = computePortfolioSimulation(activeDirect, { ...moneyCfg, zoneFilter: null, usePerRuleModels: true });
    const directStag = computeStagnationStats(directSim.evaluatedTrades, snapshot.minTimeMs, snapshot.maxTimeMs);

    expect(overviewOff.kpis).toEqual(directSim.kpis);
    expect(overviewOff.stagnationStats).toEqual(directStag);
    expect(overviewOff.curve.every((p) => p.trade === null)).toBe(true);
    expect(overviewOff.activeRunSpanInfo).toBeNull();
    expect(overviewOff.lockboxReport).toBeNull();

    // Case 2: lockbox enabled, NOT revealed -> zero vault stats leaked
    const filter = {
      allowedTfs: ['M5'],
      allowedHours: [],
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'exact' as const,
      rules: [],
    };
    const paramsLocked: RunOverviewParams = {
      lockboxEnabled: true,
      excludeSimpleFlags: false,
      excludeH4Plus: false,
      scopeMode: 'raw_unfiltered',
      moneyCfg,
      analyzerFilter: filter,
      basketOverrideMode: 'per_rule',
      revealLockbox: false,
    };
    const overviewLocked = computeRunOverview(snapshot, paramsLocked);
    const partition = partitionBacktestLockboxPool({
      pool: snapshot.allEvaluatedTrades,
      minTimeMs: snapshot.minTimeMs,
      maxTimeMs: snapshot.maxTimeMs,
    });
    const devMatched = partition.devPool.filter((t) => tradeMatchesZoneFilter(t, filter));
    const devSim = computePortfolioSimulation(devMatched, { ...moneyCfg, zoneFilter: filter, usePerRuleModels: true });
    expect(overviewLocked.kpis).toEqual(devSim.kpis);
    expect(overviewLocked.lockboxReport).toBeNull();
    expect(overviewLocked.activeRunSpanInfo?.vaultCount).toBe(partition.vaultPool.length);
    expect(overviewLocked.activeRunSpanInfo?.purgedCount).toBe(partition.purgedBoundaryCount);

    // Case 3: lockbox enabled + explicit revealLockbox: true
    const overviewRevealed = computeRunOverview(snapshot, { ...paramsLocked, revealLockbox: true });
    const directLockbox = evaluateBasketOnLockbox({
      vaultPool: partition.vaultPool,
      cutoffMs: partition.cutoffMs,
      maxTimeMs: snapshot.maxTimeMs,
      moneyCfg,
      zoneFilter: filter,
      usePerRuleModels: true,
      visibleTradesCount: partition.devPool.length,
      purgedBoundaryCount: partition.purgedBoundaryCount,
    });
    expect(overviewRevealed.lockboxReport).toEqual(directLockbox);
    expect((overviewRevealed as unknown as Record<string, unknown>).trades).toBeUndefined();
  });
});

describe('N-43 server tab, journal, csv, inspect-trades', () => {
  function makeLargeRun(count: number): StoredRun {
    const trades: BacktestTrade[] = [];
    for (let i = 0; i < count; i++) {
      const t = makeTrade(i, Math.floor(i / 3), i % 2 === 0, i % 5 === 0 ? 'M15' : 'M5');
      t.nodeName = i % 4 === 0 ? `${t.tfTag} ▲ Origin(H1)` : `${t.tfTag} ▲ Flag`;
      t.nodeTypeKey = t.nodeName;
      trades.push(t);
    }
    return {
      id: 'run_n43',
      symbol: 'XAUUSD',
      fromMs: BASE_TS,
      toMs: BASE_TS + Math.ceil(count / 3) * DAY + DAY,
      stepSec: 60,
      spreadPips: 1,
      htfAlignment: 'ny_close',
      createdAtMs: BASE_TS + 120 * DAY,
      tradesCount: trades.length,
      status: 'completed',
      completedUntilMs: BASE_TS + Math.ceil(count / 3) * DAY + DAY,
      meta: { digits: 2, pointSize: 0.01, pipSize: 0.1 },
      trades,
    };
  }

  it('computes kings tab with grouping and tablesUseActiveFilter options plus other tabs', () => {
    const snapshot = runToSnapshot(makeLargeRun(30));
    const commonParams: RunOverviewParams = {
      lockboxEnabled: false,
      excludeSimpleFlags: false,
      excludeH4Plus: true,
      scopeMode: 'raw_unfiltered',
      moneyCfg: makeMoneyCfg(),
      analyzerFilter: {
        allowedTfs: ['M5'],
        allowedHours: Array.from({ length: 24 }, (_, h) => h),
        side: 'ALL',
        selectedZoneKeys: [],
        grouping: 'exact',
        rules: [],
      },
      basketOverrideMode: 'per_rule',
    };

    const exactFiltered = computeRunTab(snapshot, {
      tab: 'kings',
      commonParams,
      kingsOpts: { grouping: 'exact', tfFilter: 'ALL', minSample: 1, tablesUseActiveFilter: true },
    });
    const familyUnfiltered = computeRunTab(snapshot, {
      tab: 'kings',
      commonParams,
      kingsOpts: { grouping: 'tf_role_family', tfFilter: 'ALL', minSample: 1, tablesUseActiveFilter: false },
    });
    expect(exactFiltered.tab).toBe('kings');
    if (exactFiltered.tab === 'kings' && familyUnfiltered.tab === 'kings') {
      expect(exactFiltered.tfSummary.map((r) => r.tfTag)).toEqual(['M5']);
      expect(familyUnfiltered.tfSummary.map((r) => r.tfTag)).toContain('M15');
      expect(familyUnfiltered.nodeTypeRows.length).toBeGreaterThan(0);
    }

    const slBattle = computeRunTab(snapshot, { tab: 'sl_battle', commonParams });
    expect(slBattle.tab).toBe('sl_battle');
    if (slBattle.tab === 'sl_battle') {
      expect(slBattle.slBattle.length).toBe(4);
      expect(slBattle.slBattle.every((b) => b.curve.length <= 1500 && b.curve.every((p) => p.trade === null))).toBe(true);
    }

    const reaction = computeRunTab(snapshot, { tab: 'reaction', commonParams, reactionSlMode: 'fixed_pips' });
    expect(reaction.tab).toBe('reaction');
    const scaleout = computeRunTab(snapshot, { tab: 'scaleout', commonParams });
    expect(scaleout.tab).toBe('scaleout');
    const tfs = computeRunTab(snapshot, { tab: 'timeframes', commonParams });
    expect(tfs.tab).toBe('timeframes');
    const weekly = computeRunTab(snapshot, { tab: 'weekly', commonParams });
    expect(weekly.tab).toBe('weekly');
    if (weekly.tab === 'weekly') {
      expect(weekly.weeklyStats.totalWeeks).toBeGreaterThan(0);
    }
  });

  it('paginates 250 journal rows with full-filter totals and generates csv', () => {
    const snapshot = runToSnapshot(makeLargeRun(250));
    const commonParams: RunOverviewParams = {
      lockboxEnabled: false,
      excludeSimpleFlags: false,
      excludeH4Plus: true,
      scopeMode: 'raw_unfiltered',
      moneyCfg: makeMoneyCfg(),
      analyzerFilter: null,
      basketOverrideMode: 'per_rule',
    };

    const p0 = computeRunJournal(snapshot, { commonParams, page: 0, pageSize: 100 });
    const p1 = computeRunJournal(snapshot, { commonParams, page: 1, pageSize: 100 });
    const p2 = computeRunJournal(snapshot, { commonParams, page: 2, pageSize: 100 });
    expect(p0.rows.length).toBe(100);
    expect(p1.rows.length).toBe(100);
    expect(p2.rows.length).toBe(50);
    expect(p0.totalPages).toBe(3);
    expect(p0.totals.count).toBe(250);
    expect(p2.totals).toEqual(p0.totals);

    const csv = computeRunCsv(snapshot, commonParams);
    expect(csv.split('\n').length).toBe(251);
    expect(csv.startsWith('Symbol,Timeframe,NodeName,')).toBe(true);
  });

  it('blocks vault trade IDs in inspect-trades unless includeRevealedVault is true', () => {
    const run = makeLargeRun(40);
    const snapshot = runToSnapshot(run);
    const partition = partitionBacktestLockboxPool({
      pool: snapshot.allEvaluatedTrades,
      minTimeMs: snapshot.minTimeMs,
      maxTimeMs: snapshot.maxTimeMs,
    });
    const devId = partition.devPool[0].id;
    const vaultId = partition.vaultPool[0].id;
    const commonParams: RunOverviewParams = {
      lockboxEnabled: true,
      excludeSimpleFlags: false,
      excludeH4Plus: false,
      scopeMode: 'raw_unfiltered',
      moneyCfg: makeMoneyCfg(),
      analyzerFilter: null,
      basketOverrideMode: 'per_rule',
    };

    const masked = computeRunInspectTrades(snapshot, {
      commonParams,
      mode: 'by_ids',
      tradeIds: [devId, vaultId],
      includeRevealedVault: false,
    });
    expect(masked.trades.map((t) => t.id)).toEqual([devId]);

    const revealed = computeRunInspectTrades(snapshot, {
      commonParams,
      mode: 'by_ids',
      tradeIds: [devId, vaultId],
      includeRevealedVault: true,
    });
    expect(revealed.trades.map((t) => t.id).sort()).toEqual([devId, vaultId].sort());
  });
});

describe('N-45 server analyzer, optimize, unify', () => {
  it('matches direct analyzeBacktestRun, unifyBasketWithBestModels, and isolates lockbox 80% devPool', () => {
    const trades: BacktestTrade[] = [];
    for (let i = 0; i < 40; i++) {
      trades.push(makeTrade(i, i * 2, i % 3 !== 0, i % 4 === 0 ? 'M15' : 'M5'));
    }
    const run: StoredRun = {
      id: 'run_n45',
      symbol: 'XAUUSD',
      fromMs: BASE_TS,
      toMs: BASE_TS + 80 * DAY,
      stepSec: 60,
      spreadPips: 1,
      htfAlignment: 'ny_close',
      createdAtMs: BASE_TS + 81 * DAY,
      tradesCount: trades.length,
      status: 'completed',
      completedUntilMs: BASE_TS + 80 * DAY,
      meta: { digits: 2, pointSize: 0.01, pipSize: 0.1 },
      trades,
    };
    const snapshot = runToSnapshot(run);
    const commonParams: RunOverviewParams = {
      lockboxEnabled: true,
      excludeSimpleFlags: false,
      excludeH4Plus: true,
      scopeMode: 'raw_unfiltered',
      moneyCfg: makeMoneyCfg(),
      analyzerFilter: null,
      basketOverrideMode: 'per_rule',
    };

    const res = computeRunAnalyzer(snapshot, {
      commonParams,
      grouping: 'exact',
      minSample: 2,
      activePreviewFilter: null,
    });
    const partition = partitionBacktestLockboxPool({
      pool: snapshot.allEvaluatedTrades,
      minTimeMs: snapshot.minTimeMs,
      maxTimeMs: snapshot.maxTimeMs,
    });
    const directSim = computePortfolioSimulation(partition.devPool, commonParams.moneyCfg);
    const directReport = analyzeBacktestRun({
      trades: directSim.evaluatedTrades,
      minTimeMs: snapshot.minTimeMs,
      maxTimeMs: Math.max(snapshot.minTimeMs, partition.cutoffMs - 1),
      grouping: 'exact',
      minSample: 2,
    });
    expect(res.baseKpis).toEqual(directSim.kpis);
    expect(res.baseReport.totalClosed).toBe(directReport.totalClosed);
    expect(res.baseCurve.every((p) => p.trade === null)).toBe(true);
    expect(res.filteredCurve.every((p) => p.trade === null)).toBe(true);

    const optRes = computeRunAnalyzerOptimize(snapshot, {
      commonParams,
      minSample: 2,
      riskThresholds: DEFAULT_RISK_THRESHOLDS,
    });
    expect(optRes).toHaveProperty('low');
    expect(optRes).toHaveProperty('topProfit');

    const rules = [
      {
        id: 'r1',
        label: 'M5',
        allowedTfs: ['M5'],
        allowedHours: Array.from({ length: 24 }, (_, h) => h),
        side: 'ALL' as const,
        selectedZoneKeys: [],
        grouping: 'exact' as const,
      },
      {
        id: 'r2',
        label: 'M15',
        allowedTfs: ['M15'],
        allowedHours: Array.from({ length: 24 }, (_, h) => h),
        side: 'ALL' as const,
        selectedZoneKeys: [],
        grouping: 'exact' as const,
      },
    ];
    const unifyServer = computeRunAnalyzerUnify(snapshot, {
      commonParams,
      basketRules: rules,
    });
    const unifyDirect = unifyBasketWithBestModels({
      basketRules: rules,
      rawSetups: partition.devPool,
      moneyCfg: commonParams.moneyCfg,
      usePerRulePrev: true,
    });
    expect(unifyServer).not.toBeNull();
    expect(unifyDirect).not.toBeNull();
    expect({ ...unifyServer!, rule: { ...unifyServer!.rule, id: 'norm' } }).toEqual({
      ...unifyDirect!,
      rule: { ...unifyDirect!.rule, id: 'norm' },
    });
  });
});
