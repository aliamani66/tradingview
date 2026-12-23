import {
  assembleCpcvFromShards,
  assembleWalkForwardFromShards,
  CpcvShardOutput,
  CpcvValidationResult,
  FixedMarketFilter,
  PortfolioSimulationResult,
  runCpcvSplitShard,
  runCpcvValidation,
  runWalkForwardStepShard,
  runWalkForwardValidation,
  SliceEvalSummary,
  ValidationEvalTarget,
  ValidationLabConfig,
  ValidationSliceRow,
  WalkForwardResult,
  WalkForwardShardOutput,
} from './validationLab';
import { DashboardMoneyConfig, EvaluatedMoneyTrade } from './analyticsEngine';
import { SimulatedTradeSetup, ZoneFilterRule } from '../types';
import { RiskThresholds } from './riskClasses';
import { MonteCarloStressResult, runMonteCarloStressTest } from './monteCarloEngine';
import {
  analyzeMarketRegimePerformance,
  MarketRegimeAnalysisResult,
} from './regimeValidationEngine';
import { FullTruthAuditResult, runFullTruthAudit } from './truthAuditEngine';
import { mineRecurringSubChains, RecurringSubChainHit } from '../engine/subChainMotifEngine';
import { discoverContextualSetups, SetupDiscoveryResult } from './setupDiscoveryEngine';
import {
  MonthlyScreenerConfig,
  MonthlyScreenerResult,
  screenMonthlyZonesAndChains,
} from './monthlyConsistentScreener';

export interface MonthlyScreenerWorkerRequest {
  devPool: SimulatedTradeSetup[];
  minTimeMs: number;
  cutoffMs: number;
  config: MonthlyScreenerConfig;
  moneyCfg: DashboardMoneyConfig;
}

export interface CheckupPayload {
  pool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  evalTarget: ValidationEvalTarget;
  basketRules: ZoneFilterRule[];
  maxAllowedDdPct: number;
}

export interface CheckupOutput {
  wf: WalkForwardResult;
  cpcv: CpcvValidationResult;
  mc: MonteCarloStressResult;
  regimes: MarketRegimeAnalysisResult;
}

export interface CheckupPillarCommonWire {
  pool?: SimulatedTradeSetup[];
  poolBytes?: ArrayBuffer;
  minTimeMs: number;
  maxTimeMs: number;
  market: FixedMarketFilter;
  moneyCfg: DashboardMoneyConfig;
  config: ValidationLabConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  evalTarget: ValidationEvalTarget;
  basketRules: ZoneFilterRule[];
}

export interface CheckupWfWire extends CheckupPillarCommonWire {
  stepIndices?: number[];
}

export interface CheckupCpcvShardWire extends CheckupPillarCommonWire {
  splitStartIdx: number;
  splitEndIdx: number;
}

export interface CheckupMcWire {
  trades: EvaluatedMoneyTrade[];
  moneyCfg: DashboardMoneyConfig;
  extraSlippagePips: number;
  maxAllowedDdPct: number;
}

export interface CheckupRegimesWire {
  trades: EvaluatedMoneyTrade[];
}

export type TruthScanWorkerRequest =
  | {
      kind: 'truth_audit';
      pool: SimulatedTradeSetup[];
      moneyCfg: DashboardMoneyConfig;
      minTimeMs?: number;
      maxTimeMs?: number;
      excludeH4Plus: boolean;
    }
  | {
      kind: 'subchain_mine';
      pool: SimulatedTradeSetup[];
      moneyCfg: DashboardMoneyConfig;
      minTimeMs?: number;
      maxTimeMs?: number;
    }
  | {
      kind: 'contextual_discovery';
      pool: SimulatedTradeSetup[];
      moneyCfg: DashboardMoneyConfig;
      minTimeMs?: number;
      maxTimeMs?: number;
      excludeH4Plus: boolean;
    };

export type TruthScanWorkerResult =
  | { kind: 'truth_audit'; result: FullTruthAuditResult }
  | { kind: 'subchain_mine'; result: RecurringSubChainHit[] }
  | { kind: 'contextual_discovery'; result: SetupDiscoveryResult };

export type ValidationWorkerInbound =
  | { type: 'checkup'; jobId: number; payload: CheckupPayload }
  | { type: 'pillar_wf'; jobId: number; payload: CheckupWfWire }
  | { type: 'pillar_cpcv_shard'; jobId: number; payload: CheckupCpcvShardWire }
  | { type: 'pillar_mc'; jobId: number; payload: CheckupMcWire }
  | { type: 'pillar_regimes'; jobId: number; payload: CheckupRegimesWire }
  | { type: 'truth_task'; jobId: number; payload: TruthScanWorkerRequest }
  | { type: 'monthly_screener'; jobId: number; payload: MonthlyScreenerWorkerRequest; reuseDevPool?: boolean };

export type ValidationWorkerOutbound =
  | { type: 'progress'; jobId: number; pct: number; detailFa: string; done?: number; total?: number }
  | { type: 'checkup_done'; jobId: number; result: CheckupOutput }
  | { type: 'pillar_wf_done'; jobId: number; result: WalkForwardResult }
  | { type: 'pillar_wf_shard_done'; jobId: number; result: WalkForwardShardOutput }
  | { type: 'pillar_cpcv_shard_done'; jobId: number; result: CpcvShardOutput }
  | { type: 'pillar_mc_done'; jobId: number; result: MonteCarloStressResult }
  | { type: 'pillar_regimes_done'; jobId: number; result: MarketRegimeAnalysisResult }
  | { type: 'truth_done'; jobId: number; result: TruthScanWorkerResult }
  | { type: 'monthly_screener_done'; jobId: number; result: MonthlyScreenerResult }
  | { type: 'error'; jobId: number; message: string };

const slimPoolBytesCache = new WeakMap<readonly SimulatedTradeSetup[], Uint8Array>();

/**
 * Strips chart-only tooltip/geometry prose before encoding a setup pool to UTF-8 bytes once,
 * allowing zero-copy `ArrayBuffer` transfer to N parallel workers without N main-thread clones.
 */
export function encodeSlimPoolBytes(pool: readonly SimulatedTradeSetup[]): Uint8Array {
  const cached = slimPoolBytesCache.get(pool);
  if (cached) return cached;

  const slim = new Array(pool.length);
  for (let i = 0; i < pool.length; i++) {
    const s = pool[i];
    const p = s.passport;
    slim[i] = {
      ...s,
      boxGeometry: undefined,
      passport: p
        ? {
            ...p,
            descriptionFa: '',
            reactions: [],
            evolutionChain: [],
            evolutionChainText: '',
            causalChainNodes: [],
            causalChainText: '',
            fractalChainText: '',
          }
        : undefined,
    };
  }

  const encoded = new TextEncoder().encode(JSON.stringify(slim));
  slimPoolBytesCache.set(pool, encoded);
  return encoded;
}

export function decodeSlimPoolBytes(buf: ArrayBuffer): SimulatedTradeSetup[] {
  const json = new TextDecoder().decode(new Uint8Array(buf));
  return JSON.parse(json) as SimulatedTradeSetup[];
}

function resolveWirePool(wire: CheckupPillarCommonWire): SimulatedTradeSetup[] {
  if (wire.poolBytes) return decodeSlimPoolBytes(wire.poolBytes);
  return wire.pool ?? [];
}

function stubSetupRef(s: SimulatedTradeSetup): SimulatedTradeSetup {
  return { id: s.id, entryTimeMs: s.entryTimeMs } as SimulatedTradeSetup;
}

function dehydrateSimForWire(sim: PortfolioSimulationResult): PortfolioSimulationResult {
  const tradeMap = new Map<EvaluatedMoneyTrade, EvaluatedMoneyTrade>();
  const evaluatedTrades = sim.evaluatedTrades.map((et) => {
    const slim: EvaluatedMoneyTrade = { ...et, setup: stubSetupRef(et.setup) };
    tradeMap.set(et, slim);
    return slim;
  });
  const curve = sim.curve.map((pt) =>
    pt.trade
      ? {
          ...pt,
          trade: tradeMap.get(pt.trade) ?? { ...pt.trade, setup: stubSetupRef(pt.trade.setup) },
        }
      : pt
  );
  return { kpis: sim.kpis, evaluatedTrades, curve };
}

function dehydrateSliceSummary(sum: SliceEvalSummary, dropEvaluatedTrades: boolean): SliceEvalSummary {
  if (dropEvaluatedTrades) {
    return { ...sum, evaluatedTrades: [], setupToZoneKey: new Map() };
  }
  return {
    ...sum,
    evaluatedTrades: sum.evaluatedTrades.map((et) => ({ ...et, setup: stubSetupRef(et.setup) })),
  };
}

function dehydrateSliceRow<T extends ValidationSliceRow>(row: T, keepCandidateMeta = false): T {
  return {
    ...row,
    candidateMeta: keepCandidateMeta ? row.candidateMeta : undefined,
    strategy: dehydrateSliceSummary(row.strategy, false),
    baseline: dehydrateSliceSummary(row.baseline, true),
  };
}

export function dehydrateWalkForwardForWire(wf: WalkForwardResult): WalkForwardResult {
  return {
    ...wf,
    baselineSim: dehydrateSimForWire(wf.baselineSim),
    rolling: {
      ...wf.rolling,
      oosSim: dehydrateSimForWire(wf.rolling.oosSim),
      steps: wf.rolling.steps.map((r) => dehydrateSliceRow(r, false)),
    },
    anchored: {
      ...wf.anchored,
      oosSim: dehydrateSimForWire(wf.anchored.oosSim),
      steps: wf.anchored.steps.map((r) => dehydrateSliceRow(r, false)),
    },
  };
}

export function dehydrateWalkForwardShardForWire(shard: WalkForwardShardOutput): WalkForwardShardOutput {
  return {
    ...shard,
    rollingSteps: shard.rollingSteps.map((r) => dehydrateSliceRow(r, true)),
    anchoredSteps: shard.anchoredSteps.map((r) => dehydrateSliceRow(r, true)),
  };
}

export function dehydrateCpcvShardForWire(shard: CpcvShardOutput): CpcvShardOutput {
  return {
    ...shard,
    splits: shard.splits.map((sp) => dehydrateSliceRow(sp, true)),
    splitBlockOos: shard.splitBlockOos.map(([k, chunk]) => [
      k,
      {
        setups: chunk.setups.map(stubSetupRef),
        specs: chunk.specs,
      },
    ]),
  };
}

export function slimTradesForPostOosWire(trades: EvaluatedMoneyTrade[]): EvaluatedMoneyTrade[] {
  return trades.map((t) => ({
    ...t,
    setup: {
      id: t.setup.id,
      entryTimeMs: t.setup.entryTimeMs,
      entryContext: t.setup.entryContext,
    } as SimulatedTradeSetup,
  }));
}

export function executeCheckupCore(
  payload: CheckupPayload,
  onProgress?: (pct: number, detailFa: string) => void
): CheckupOutput {
  const common = {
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
  };

  onProgress?.(5, '۱/۴ آزمون پیشروی در آینده (Walk-Forward)...');
  const wf = runWalkForwardValidation({
    ...common,
    onProgress: (done, total) => {
      const pct = 5 + Math.round((done / Math.max(1, total)) * 40);
      onProgress?.(pct, `۱/۴ پیشروی در آینده — گام ${done} از ${total}`);
    },
  });

  onProgress?.(48, '۲/۴ آزمون ترکیبی CPCV و احتمال شانسی بودن (PBO)...');
  const cpcv = runCpcvValidation({
    ...common,
    onProgress: (done, total) => {
      const pct = 48 + Math.round((done / Math.max(1, total)) * 37);
      onProgress?.(pct, `۲/۴ آزمون CPCV — اسپلیت ${done} از ${total}`);
    },
  });

  const oosTrades: EvaluatedMoneyTrade[] =
    wf.status === 'ready' && wf.rolling.oosSim.evaluatedTrades.length > 0
      ? wf.rolling.oosSim.evaluatedTrades
      : cpcv.status === 'ready' && cpcv.paths.length > 0
      ? cpcv.paths[0].sim.evaluatedTrades
      : [];

  onProgress?.(88, '۳/۴ شبیه‌سازی مونت‌کارلو (۱۰۰۰ سناریو) و لات امن...');
  const mc = runMonteCarloStressTest({
    trades: oosTrades,
    startingBalance: payload.moneyCfg.startingBalance,
    baseLotSize: payload.moneyCfg.lotSize,
    pipValuePerStdLot: payload.moneyCfg.pipValuePerStdLot,
    seed: 42,
    iterations: 1000,
    mode: 'block_weekly',
    extraSlippagePips: payload.config.extraSlippagePips ?? 0.5,
    missedTradeProb: 0.05,
    maxAllowedDdPct: payload.maxAllowedDdPct,
  });

  onProgress?.(95, '۴/۴ تفکیک علیّتی رژیم‌های روند، رنج و نوسان...');
  const regimes = analyzeMarketRegimePerformance({ trades: oosTrades });

  onProgress?.(100, 'آماده‌سازی کارنامهٔ نهایی...');
  return { wf, cpcv, mc, regimes };
}

export function executeTruthTaskCore(req: TruthScanWorkerRequest): TruthScanWorkerResult {
  if (req.kind === 'truth_audit') {
    return {
      kind: 'truth_audit',
      result: runFullTruthAudit({
        pool: req.pool,
        moneyCfg: req.moneyCfg,
        minTimeMs: req.minTimeMs,
        maxTimeMs: req.maxTimeMs,
        excludeH4Plus: req.excludeH4Plus,
      }),
    };
  }
  if (req.kind === 'subchain_mine') {
    return {
      kind: 'subchain_mine',
      result: mineRecurringSubChains({
        pool: req.pool,
        moneyCfg: req.moneyCfg,
        minTimeMs: req.minTimeMs,
        maxTimeMs: req.maxTimeMs,
      }),
    };
  }
  return {
    kind: 'contextual_discovery',
    result: discoverContextualSetups({
      pool: req.pool,
      moneyCfg: req.moneyCfg,
      minTimeMs: req.minTimeMs,
      maxTimeMs: req.maxTimeMs,
      excludeH4Plus: req.excludeH4Plus,
    }),
  };
}

let lastMonthlyDevPool: SimulatedTradeSetup[] | undefined;

export function handleValidationWorkerMessage(
  msg: ValidationWorkerInbound,
  emit: (out: ValidationWorkerOutbound) => void
): void {
  if (!msg) return;
  try {
    if (msg.type === 'checkup') {
      const result = executeCheckupCore(msg.payload, (pct, detailFa) => {
        emit({ type: 'progress', jobId: msg.jobId, pct, detailFa });
      });
      emit({ type: 'checkup_done', jobId: msg.jobId, result });
    } else if (msg.type === 'pillar_wf') {
      const pool = resolveWirePool(msg.payload);
      if (msg.payload.stepIndices) {
        const shard = runWalkForwardStepShard({
          pool,
          minTimeMs: msg.payload.minTimeMs,
          maxTimeMs: msg.payload.maxTimeMs,
          market: msg.payload.market,
          moneyCfg: msg.payload.moneyCfg,
          config: msg.payload.config,
          excludeH4Plus: msg.payload.excludeH4Plus,
          riskThresholds: msg.payload.riskThresholds,
          evalTarget: msg.payload.evalTarget,
          basketRules: msg.payload.basketRules,
          stepIndices: msg.payload.stepIndices,
          onProgress: (done, total) => {
            const pct = Math.round((done / Math.max(1, total)) * 100);
            emit({
              type: 'progress',
              jobId: msg.jobId,
              pct,
              done,
              total,
              detailFa: `پیشروی در آینده موازی — گام ${done}/${total}`,
            });
          },
        });
        emit({
          type: 'pillar_wf_shard_done',
          jobId: msg.jobId,
          result: dehydrateWalkForwardShardForWire(shard),
        });
      } else {
        const wf = runWalkForwardValidation({
          pool,
          minTimeMs: msg.payload.minTimeMs,
          maxTimeMs: msg.payload.maxTimeMs,
          market: msg.payload.market,
          moneyCfg: msg.payload.moneyCfg,
          config: msg.payload.config,
          excludeH4Plus: msg.payload.excludeH4Plus,
          riskThresholds: msg.payload.riskThresholds,
          evalTarget: msg.payload.evalTarget,
          basketRules: msg.payload.basketRules,
          onProgress: (done, total) => {
            const pct = Math.round((done / Math.max(1, total)) * 100);
            emit({
              type: 'progress',
              jobId: msg.jobId,
              pct,
              done,
              total,
              detailFa: `پیشروی در آینده — گام ${done} از ${total}`,
            });
          },
        });
        emit({ type: 'pillar_wf_done', jobId: msg.jobId, result: dehydrateWalkForwardForWire(wf) });
      }
    } else if (msg.type === 'pillar_cpcv_shard') {
      const pool = resolveWirePool(msg.payload);
      const shard = runCpcvSplitShard({
        pool,
        minTimeMs: msg.payload.minTimeMs,
        maxTimeMs: msg.payload.maxTimeMs,
        market: msg.payload.market,
        moneyCfg: msg.payload.moneyCfg,
        config: msg.payload.config,
        excludeH4Plus: msg.payload.excludeH4Plus,
        riskThresholds: msg.payload.riskThresholds,
        evalTarget: msg.payload.evalTarget,
        basketRules: msg.payload.basketRules,
        splitStartIdx: msg.payload.splitStartIdx,
        splitEndIdx: msg.payload.splitEndIdx,
        onProgress: (done, total) => {
          const pct = Math.round((done / Math.max(1, total)) * 100);
          emit({
            type: 'progress',
            jobId: msg.jobId,
            pct,
            done,
            total,
            detailFa: `آزمون CPCV موازی — اسپلیت ${msg.payload.splitStartIdx + done}`,
          });
        },
      });
      emit({
        type: 'pillar_cpcv_shard_done',
        jobId: msg.jobId,
        result: dehydrateCpcvShardForWire(shard),
      });
    } else if (msg.type === 'pillar_mc') {
      const mc = runMonteCarloStressTest({
        trades: msg.payload.trades,
        startingBalance: msg.payload.moneyCfg.startingBalance,
        baseLotSize: msg.payload.moneyCfg.lotSize,
        pipValuePerStdLot: msg.payload.moneyCfg.pipValuePerStdLot,
        seed: 42,
        iterations: 1000,
        mode: 'block_weekly',
        extraSlippagePips: msg.payload.extraSlippagePips,
        missedTradeProb: 0.05,
        maxAllowedDdPct: msg.payload.maxAllowedDdPct,
      });
      emit({ type: 'pillar_mc_done', jobId: msg.jobId, result: mc });
    } else if (msg.type === 'pillar_regimes') {
      const regimes = analyzeMarketRegimePerformance({ trades: msg.payload.trades });
      emit({ type: 'pillar_regimes_done', jobId: msg.jobId, result: regimes });
    } else if (msg.type === 'truth_task') {
      const result = executeTruthTaskCore(msg.payload);
      emit({ type: 'truth_done', jobId: msg.jobId, result });
    } else if (msg.type === 'monthly_screener') {
      if (!msg.reuseDevPool) lastMonthlyDevPool = msg.payload.devPool;
      if (!lastMonthlyDevPool) throw Error('Missing monthly development pool');
      const result = screenMonthlyZonesAndChains({
        ...msg.payload,
        devPool: lastMonthlyDevPool,
        onProgress: (pct, detailFa) => {
          emit({ type: 'progress', jobId: msg.jobId, pct, detailFa });
        },
      });
      emit({ type: 'monthly_screener_done', jobId: msg.jobId, result });
    }
  } catch (err) {
    emit({
      type: 'error',
      jobId: msg.jobId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export { assembleCpcvFromShards, assembleWalkForwardFromShards };

const isWorkerGlobal =
  (typeof self !== 'undefined' &&
    typeof (self as { document?: unknown }).document === 'undefined' &&
    typeof (self as { importScripts?: unknown }).importScripts !== 'undefined') ||
  (typeof self !== 'undefined' &&
    typeof window === 'undefined' &&
    typeof (globalThis as { process?: unknown }).process === 'undefined');

if (isWorkerGlobal) {
  const ctx = self as unknown as {
    onmessage: ((ev: MessageEvent<ValidationWorkerInbound>) => void) | null;
    postMessage: (msg: ValidationWorkerOutbound) => void;
  };
  ctx.onmessage = (ev: MessageEvent<ValidationWorkerInbound>) => {
    handleValidationWorkerMessage(ev.data, (out) => ctx.postMessage(out));
  };
}
