import { describe, expect, it, vi } from 'vitest';
import {
  assembleCpcvFromShards,
  countCpcvTotalSplits,
  DAY_MS,
  DEFAULT_VALIDATION_LAB_CONFIG,
  FixedMarketFilter,
  runCpcvSplitShard,
  runCpcvValidation,
  ValidationLabConfig,
} from '../dashboard/validationLab';
import {
  CheckupPayload,
  executeCheckupCore,
  handleValidationWorkerMessage,
  ValidationWorkerInbound,
  ValidationWorkerOutbound,
} from '../dashboard/validation.worker';
import {
  resolveCheckupWorkerPlan,
  runValidationCheckupTask,
  ValidationTaskCancelledError,
  ValidationWorkerLike,
} from '../dashboard/validationWorkerClient';
import { DashboardMoneyConfig } from '../dashboard/analyticsEngine';
import { DEFAULT_RISK_THRESHOLDS } from '../dashboard/riskClasses';
import { findMatchingZoneLockRule, resolveTradeExecutionSpec } from '../engine/zoneLock';
import { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode, ZoneFilterRule } from '../types';

function makeRichSetup(
  idx: number,
  dayOffset: number,
  opts: {
    tfTag?: string;
    role?: string;
    isBuy?: boolean;
    hitTP?: number;
    parentTf?: string;
    hourUtc?: number;
  } = {}
): SimulatedTradeSetup {
  const tfTag = opts.tfTag ?? (idx % 2 === 0 ? 'M5' : 'M15');
  const role = opts.role ?? (idx % 3 === 0 ? 'Origin' : idx % 3 === 1 ? 'Swap' : 'DP');
  const isBuy = opts.isBuy ?? idx % 2 === 0;
  const hitTP = opts.hitTP ?? (idx % 4 === 0 ? 0 : (idx % 3) + 1);
  const hourUtc = opts.hourUtc ?? (8 + (idx % 10));
  const entryTimeMs = Date.UTC(2024, 0, 1) + dayOffset * DAY_MS + hourUtc * 3_600_000;
  const exitTimeMs = entryTimeMs + 2 * 3_600_000;
  const modes: StopLossMode[] = ['fixed_pips', 'atr_buffer', 'pure_atr', 'box_percent'];
  const slModes = {} as SimulatedTradeSetup['slModes'];
  for (const m of modes) {
    const mult = m === 'atr_buffer' ? 1 : m === 'fixed_pips' ? 0.9 : 1.1;
    const rPips = Math.round(40 * mult);
    slModes[m] = {
      mode: m,
      slPrice: isBuy ? 1995 : 2005,
      riskPrice: 5,
      riskPips: rPips,
      hitTP,
      isClosed: true,
      exitTimeMs,
      exitPrice: hitTP > 0 ? (isBuy ? 2010 : 1990) : isBuy ? 1995 : 2005,
      standardR: hitTP > 0 ? hitTP : -1,
      scaleOutHitTP: hitTP,
      scaleOutAvgR: hitTP > 0 ? 0.8 + hitTP * 0.45 : -1,
      scaleOutClosed: true,
      scaleOutExitTimeMs: exitTimeMs,
      beOnlyHitTP: hitTP,
      beOnlyClosed: true,
      beOnlyExitTimeMs: exitTimeMs,
      outcomeLabel: hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL',
      tpTimes: [exitTimeMs, exitTimeMs, exitTimeMs, 0, 0, 0],
    } as SingleSlModeOutcome;
  }
  const arrow = isBuy ? '▲' : '▼';
  const nodeTypeKey = `${tfTag} ${arrow} ${role}(H4)`;
  return {
    id: `tr_${idx}`,
    boxId: `box_${idx}`,
    boxName: `Box ${idx}`,
    nodeName: `Node ${idx}`,
    roleTag: `${role}-${isBuy ? 'BU' : 'BE'}`,
    conciseRole: role,
    originSourceTfTag: 'H4',
    tf: tfTag === 'M15' ? '15m' : '5m',
    tfTag,
    isBuy,
    boxStartTimeMs: entryTimeMs - 900_000,
    confirmTimeMs: entryTimeMs - 300_000,
    entryTimeMs,
    waitBarsToEntry: 2,
    entryPrice: 2000,
    slPrice: isBuy ? 1995 : 2005,
    risk: 5,
    riskPips: 40,
    spreadPips: 0.5,
    tp1: 2005,
    tp2: 2010,
    tp3: 2015,
    tp4: 2020,
    tp1TimeMs: exitTimeMs,
    tp2TimeMs: exitTimeMs,
    tp3TimeMs: 0,
    tp4TimeMs: 0,
    hitTP,
    isClosed: true,
    exitTimeMs,
    realizedR: hitTP > 0 ? hitTP : -1,
    scaleOutAvgR: hitTP > 0 ? 1.25 : -1,
    smartScore: 80,
    isGoldenKing: false,
    rejectedByChartFilter: null,
    passesRoleFilter: true,
    color: '#26a69a',
    nodeTypeKey,
    identity: {
      tf: tfTag === 'M15' ? '15m' : '5m',
      tfTag,
      isBullish: isBuy,
      roles: [role as 'Origin'],
      lsRefTfTag: '',
      originRefTfTag: 'H4',
      dpRefTfTag: '',
      mouthParentTfTag: '',
      swapSourceRole: '',
      swapGeneration: role === 'Swap' ? 1 : 0,
    },
    passport: {
      boxTfTag: tfTag,
      primaryRole: role,
      shortChartTitle: nodeTypeKey,
      descriptionFa: 'توضیح تستی بلند برای بررسی حذف داده‌های اضافی در انتقال بین پروسس‌ها',
      anchorIp: {
        tfLabel: 'H4',
        isHigh: !isBuy,
        price: 2000,
        timestampMs: entryTimeMs - 3_600_000,
        relation: 'ORIGIN_AFTER_IP',
      },
      reactionCount: 0,
      reactions: [],
      evolutionChain: [],
      evolutionChainText: '',
      swapGeneration: role === 'Swap' ? 1 : 0,
      parentBoxId: '',
      causalChainNodes: [],
      causalChainText: '',
      fractalParents: [
        {
          tf: (opts.parentTf ?? (idx % 2 === 0 ? 'H1' : 'H4')) === 'H1' ? '1h' : '4h',
          tfTag: opts.parentTf ?? (idx % 2 === 0 ? 'H1' : 'H4'),
          role: 'Origin',
          isBullish: isBuy,
          aligned: true,
          boxId: `p_${idx}`,
        },
      ],
      fractalChainText: 'H1 > M5',
      mtfAlignment: 'aligned',
    },
    entryContext: {
      h1Trend: isBuy ? 'up' : 'down',
      m15Trend: isBuy ? 'up' : 'down',
      trendAlignment: 'aligned',
      launchedFromHtfTf: 'H1',
      launchedFromHtfRole: 'Origin',
      approachSpeed: 'normal',
      opposingWallTf: null,
      opposingWallRole: null,
      wallDistPrice: null,
      roomPips: null,
      roomR: null,
      roomBucket: 'open_3r_plus',
      summaryFa: 'هم‌جهت H1 | مسیر باز',
    },
    slModes,
  };
}

function buildSamplePayload(): CheckupPayload {
  const pool: SimulatedTradeSetup[] = [];
  for (let i = 0; i < 72; i++) {
    pool.push(makeRichSetup(i, Math.floor(i * 1.8)));
  }
  const minTimeMs = Date.UTC(2024, 0, 1);
  const maxTimeMs = minTimeMs + 135 * DAY_MS;
  const moneyCfg: DashboardMoneyConfig = {
    startingBalance: 1000,
    lotSize: 0.06,
    pipValuePerStdLot: 10,
    commissionPerLot: 6,
    exitModel: 'scale_out_be',
    slModeOverride: 'atr_buffer',
  };
  const market: FixedMarketFilter = {
    allowedTfs: ['M5', 'M15'],
    allowedHours: [],
    side: 'ALL',
    grouping: 'exact',
    slMode: 'atr_buffer',
    exitModel: 'scale_out_be',
  };
  const config: ValidationLabConfig = {
    ...DEFAULT_VALIDATION_LAB_CONFIG,
    evalTarget: 'discover_stable',
    trainDays: 40,
    stepDays: 20,
    kFolds: 6,
    embargoHours: 12,
    minTrainTrades: 3,
    minTrainPf: 1.05,
    stableMinOosTrades: 2,
    maxStagnationDays: 0,
    stableMinProfitableMonthsPct: 0,
  };
  return {
    pool,
    minTimeMs,
    maxTimeMs,
    market,
    moneyCfg,
    config,
    excludeH4Plus: true,
    riskThresholds: DEFAULT_RISK_THRESHOLDS,
    evalTarget: 'discover_stable',
    basketRules: [],
    maxAllowedDdPct: 10,
  };
}

describe('4-pillar checkup parallel sharding & hot-path parity', () => {
  it('reassembles sharded CPCV splits across multiple workers with 100% mathematical parity', () => {
    const payload = buildSamplePayload();
    const totalSplits = countCpcvTotalSplits(payload.config);
    expect(totalSplits).toBe(15); // C(6, 2) = 15

    const single = runCpcvValidation({
      pool: payload.pool,
      minTimeMs: payload.minTimeMs,
      maxTimeMs: payload.maxTimeMs,
      market: payload.market,
      moneyCfg: payload.moneyCfg,
      config: payload.config,
      excludeH4Plus: payload.excludeH4Plus,
      riskThresholds: payload.riskThresholds,
      evalTarget: payload.evalTarget,
      basketRules: payload.basketRules,
    });

    const ranges: Array<[number, number]> = [
      [0, 5],
      [5, 10],
      [10, 15],
    ];
    const shards = ranges.map(([splitStartIdx, splitEndIdx]) =>
      runCpcvSplitShard({
        pool: payload.pool,
        minTimeMs: payload.minTimeMs,
        maxTimeMs: payload.maxTimeMs,
        market: payload.market,
        moneyCfg: payload.moneyCfg,
        config: payload.config,
        excludeH4Plus: payload.excludeH4Plus,
        riskThresholds: payload.riskThresholds,
        evalTarget: payload.evalTarget,
        basketRules: payload.basketRules,
        splitStartIdx,
        splitEndIdx,
      })
    );

    const assembled = assembleCpcvFromShards({
      shards,
      pool: payload.pool,
      minTimeMs: payload.minTimeMs,
      maxTimeMs: payload.maxTimeMs,
      market: payload.market,
      moneyCfg: payload.moneyCfg,
      config: payload.config,
      evalTarget: payload.evalTarget,
    });

    expect(assembled.status).toBe('ready');
    expect(assembled.pboPct).toBe(single.pboPct);
    expect(assembled.pboVerdict).toBe(single.pboVerdict);
    expect(assembled.totalPurged).toBe(single.totalPurged);
    expect(assembled.profitablePaths).toBe(single.profitablePaths);
    expect(assembled.stableZoneKeys).toEqual(single.stableZoneKeys);
    expect(assembled.stabilityRows).toEqual(single.stabilityRows);
    expect(assembled.baselineSim.kpis).toEqual(single.baselineSim.kpis);
    expect(assembled.paths.map((p) => p.sim.kpis)).toEqual(single.paths.map((p) => p.sim.kpis));
    expect(
      assembled.splits.map((s) => ({
        label: s.label,
        net: s.strategy.netMoney,
        med: s.oosMedianCandidateNet,
        overfit: s.isOverfitSplit,
      }))
    ).toEqual(
      single.splits.map((s) => ({
        label: s.label,
        net: s.strategy.netMoney,
        med: s.oosMedianCandidateNet,
        overfit: s.isOverfitSplit,
      }))
    );
  });

  it('spawns separate parallel workers for WF, CPCV shards, MC, and Regimes and matches executeCheckupCore', async () => {
    const payload = buildSamplePayload();
    const plan = resolveCheckupWorkerPlan(15, 8, 6);
    expect(plan.wfStepShards.length).toBeGreaterThanOrEqual(2);
    expect(plan.cpcvShards.length).toBeGreaterThanOrEqual(2);

    const expected = executeCheckupCore(payload);

    const spawnedMessageTypes: string[] = [];
    const activeWorkers = new Set<{ terminated: boolean }>();

    const workerFactory = (): ValidationWorkerLike => {
      const state = { terminated: false };
      activeWorkers.add(state);
      const w: ValidationWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(msg: unknown) {
          const inbound = structuredClone(msg) as ValidationWorkerInbound;
          spawnedMessageTypes.push(inbound.type);
          queueMicrotask(() => {
            if (state.terminated) return;
            handleValidationWorkerMessage(inbound, (out: ValidationWorkerOutbound) => {
              if (state.terminated) return;
              const wireCopy = structuredClone(out);
              w.onmessage?.({ data: wireCopy } as MessageEvent<ValidationWorkerOutbound>);
            });
          });
        },
        terminate() {
          state.terminated = true;
          activeWorkers.delete(state);
        },
      };
      return w;
    };

    const progressUpdates: Array<{ pct: number; detailFa: string }> = [];
    const parallelOut = await runValidationCheckupTask(payload, {
      workerFactory,
      hardwareConcurrency: 8,
      onProgress: (pct, detailFa) => progressUpdates.push({ pct, detailFa }),
    });

    // Separate worker processes must have been spawned for all 4 pillars concurrently
    expect(spawnedMessageTypes.filter((t) => t === 'pillar_wf').length).toBeGreaterThanOrEqual(2);
    expect(spawnedMessageTypes.filter((t) => t === 'pillar_cpcv_shard').length).toBeGreaterThanOrEqual(2);
    expect(spawnedMessageTypes).toContain('pillar_mc');
    expect(spawnedMessageTypes).toContain('pillar_regimes');
    // WF and CPCV shards must have been dispatched concurrently before MC/Regimes
    const firstMcIdx = spawnedMessageTypes.indexOf('pillar_mc');
    expect(spawnedMessageTypes.indexOf('pillar_wf')).toBeLessThan(firstMcIdx);
    expect(spawnedMessageTypes.indexOf('pillar_cpcv_shard')).toBeLessThan(firstMcIdx);
    expect(activeWorkers.size).toBe(0); // All workers cleanly terminated after completion

    // Exact KPI & statistical parity across all 4 pillars
    expect(parallelOut.wf.rolling.oosSim.kpis).toEqual(expected.wf.rolling.oosSim.kpis);
    expect(parallelOut.wf.anchored.oosSim.kpis).toEqual(expected.wf.anchored.oosSim.kpis);
    expect(parallelOut.wf.rolling.stabilityRows).toEqual(expected.wf.rolling.stabilityRows);
    expect(parallelOut.cpcv.pboPct).toBe(expected.cpcv.pboPct);
    expect(parallelOut.cpcv.paths.map((p) => p.sim.kpis)).toEqual(
      expected.cpcv.paths.map((p) => p.sim.kpis)
    );
    expect(parallelOut.mc).toEqual(expected.mc);
    expect(parallelOut.regimes).toEqual(expected.regimes);

    // Rehydration must restore exact original setup references from payload.pool (preserving tooltips & RAM)
    const poolById = new Map(payload.pool.map((s) => [s.id, s]));
    for (const et of parallelOut.wf.rolling.oosSim.evaluatedTrades) {
      expect(et.setup).toBe(poolById.get(et.setup.id));
    }
    for (const pt of parallelOut.wf.rolling.oosSim.curve) {
      if (pt.trade) {
        expect(pt.trade.setup).toBe(poolById.get(pt.trade.setup.id));
      }
    }
    expect(progressUpdates.length).toBeGreaterThanOrEqual(4);
  });

  it('terminates all active parallel workers immediately when cancelled', async () => {
    const payload = buildSamplePayload();
    const terminateSpies: Array<ReturnType<typeof vi.fn>> = [];
    let cancelFn: (() => void) | null = null;

    const workerFactory = (): ValidationWorkerLike => {
      const term = vi.fn();
      terminateSpies.push(term);
      return {
        onmessage: null,
        onerror: null,
        postMessage() {
          // Stay pending to simulate long-running computation
        },
        terminate: term,
      };
    };

    const promise = runValidationCheckupTask(payload, {
      workerFactory,
      hardwareConcurrency: 8,
      registerCancel: (fn) => {
        cancelFn = fn;
      },
    });

    expect(terminateSpies.length).toBeGreaterThanOrEqual(3);
    cancelFn!();

    await expect(promise).rejects.toBeInstanceOf(ValidationTaskCancelledError);
    for (const spy of terminateSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it('preserves strict First-Match-Wins priority with indexed multi-rule ZoneFilterFields', () => {
    const setups = Array.from({ length: 30 }, (_, i) => makeRichSetup(i, i));
    const rules: ZoneFilterRule[] = [];
    for (let r = 0; r < 24; r++) {
      const s = setups[r];
      rules.push({
        id: `rule_exact_${r}`,
        label: `Rule ${r}`,
        allowedTfs: [s.tfTag!],
        allowedHours: Array.from({ length: 24 }, (_, h) => h),
        side: s.isBuy ? 'BUY' : 'SELL',
        selectedZoneKeys: [s.nodeTypeKey!],
        grouping: 'exact',
        slMode: r % 2 === 0 ? 'fixed_pips' : 'atr_buffer',
        exitModel: 'scale_out_be',
      });
    }
    // Add a broader role_family catch-all rule at the end
    rules.push({
      id: 'rule_family_origin',
      label: 'Origin Family',
      allowedTfs: ['M5', 'M15'],
      allowedHours: Array.from({ length: 24 }, (_, h) => h),
      side: 'ALL',
      selectedZoneKeys: ['Origin'],
      grouping: 'role_family',
      slMode: 'box_percent',
      exitModel: 'fixed_2r',
    });

    const filter = {
      allowedTfs: ['M5', 'M15'],
      allowedHours: Array.from({ length: 24 }, (_, h) => h),
      side: 'ALL' as const,
      selectedZoneKeys: [],
      grouping: 'exact' as const,
      rules,
    };

    for (const s of setups) {
      // Brute-force single-rule scan reference
      let expectedRule: ZoneFilterRule | null = null;
      for (const r of rules) {
        const single = findMatchingZoneLockRule(s, {
          allowedTfs: r.allowedTfs,
          allowedHours: r.allowedHours,
          side: r.side,
          selectedZoneKeys: r.selectedZoneKeys,
          grouping: r.grouping,
          requiredMotif: r.requiredMotif,
        });
        if (single) {
          expectedRule = r;
          break;
        }
      }
      const matched = findMatchingZoneLockRule(s, filter);
      expect(matched?.id ?? null).toBe(expectedRule?.id ?? null);
      const spec = resolveTradeExecutionSpec(s, filter, 'atr_buffer', 'scale_out_be');
      expect(spec?.rule?.id ?? null).toBe(expectedRule?.id ?? null);
    }
  });
});
