import type { FlagProComputedSnapshot, SimulatedTradeSetup, StopLossMode, ExitStrategyModel, ZoneFilterRule } from '../types';
import {
  evaluateMonthlyScreenerVault,
  type MonthlyScreenerConfig,
  type MonthlyScreenerRow,
  type MonthlyScreenerVaultReport,
  prepareMonthlyScreenerSplit,
  screenMonthlyZonesAndChainsAsync,
} from '../dashboard/monthlyConsistentScreener';
import type { NodeGroupingMode } from '../dashboard/nodeTypeTable';
import type { RiskThresholds } from '../dashboard/riskClasses';
import { inspectSingleZone, type ZoneInspectionReport } from '../dashboard/truthAuditEngine';
import type { FixedMarketFilter, ValidationEvalTarget, ValidationLabConfig } from '../dashboard/validationLab';
import {
  releaseMonthlyWorker,
  runTruthScanWorkerTask,
  runValidationCheckupTask,
  ValidationTaskCancelledError,
  type ValidationWorkerLike,
} from '../dashboard/validationWorkerClient';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';
import { prepareRunContext, type RunOverviewParams } from './runAnalyticsServerCore';
import { isUnidentifiedSimpleFlag } from '../dashboard/backtestAnalyzer';
import type { StoredRun } from '../backtest/backtestApi';
import { splitPatternLabDataset } from '../dashboard/patternLab/split';
import { buildLabSource, type LabSourceResult } from '../dashboard/patternLab/source';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import type { PatternLabConfig } from '../dashboard/patternLab/contracts';
import { replayRules, type ResearchInput, type ResearchResult } from '../dashboard/patternLab/research';
import { runResearch } from '../dashboard/patternLab/runResearch';
import { evaluateFinalVault, type FinalVaultEvaluationResult } from '../dashboard/patternLab/finalEvaluation';
import { freezeBasketVersion } from '../dashboard/patternLab/freeze';

export type ResearchJobKind =
  | 'validation_checkup'
  | 'truth_audit'
  | 'subchain_mine'
  | 'contextual_discovery'
  | 'monthly_screener'
  | 'pattern_lab_research';

export interface ResearchJobProgress {
  pct: number;
  detailFa: string;
}

export interface ResearchJobPublicState {
  jobId: string;
  runId: string;
  kind: ResearchJobKind;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  progress: ResearchJobProgress;
  result?: unknown;
  error?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

interface InternalJob extends ResearchJobPublicState {
  cancelFn: (() => void) | null;
}

export interface StartResearchJobPayload {
  kind: ResearchJobKind;
  commonParams: RunOverviewParams;
  validation?: {
    market: FixedMarketFilter;
    config: ValidationLabConfig;
    riskThresholds: RiskThresholds;
    evalTarget: ValidationEvalTarget;
    basketRules: ZoneFilterRule[];
    maxAllowedDdPct: number;
  };
  monthlyScreener?: {
    config: MonthlyScreenerConfig;
    vaultMonths?: number;
  };
  patternLab?: {
    config: PatternLabConfig;
  };
}

function slimValidationOutput(out: unknown): unknown {
  if (!out || typeof out !== 'object') return out;
  const o = out as Record<string, unknown>;
  const slimTradeList = (list: unknown) => {
    if (!Array.isArray(list)) return list;
    return list.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const ev = item as Record<string, unknown>;
      const setup = ev.setup as Record<string, unknown> | undefined;
      if (!setup) return item;
      const { slModes: _drop, passport: _dropP, boxGeometry: _dropB, ...restSetup } = setup;
      return { ...ev, setup: restSetup };
    });
  };
  const slimSeries = (s: unknown) => {
    if (!s || typeof s !== 'object') return s;
    const obj = s as Record<string, unknown>;
    return {
      ...obj,
      ...(Array.isArray(obj.curve)
        ? { curve: obj.curve.map((p: Record<string, unknown>) => ({ ...p, trade: null })) }
        : {}),
      ...(Array.isArray(obj.evaluatedTrades) ? { evaluatedTrades: slimTradeList(obj.evaluatedTrades) } : {}),
    };
  };
  const wf = o.wf && typeof o.wf === 'object' ? (o.wf as Record<string, unknown>) : null;
  const cpcv = o.cpcv && typeof o.cpcv === 'object' ? (o.cpcv as Record<string, unknown>) : null;
  return {
    ...o,
    ...(wf
      ? {
          wf: {
            ...wf,
            ...(wf.rolling ? { rolling: slimSeries(wf.rolling) } : {}),
            ...(wf.anchored ? { anchored: slimSeries(wf.anchored) } : {}),
            ...(wf.baseline ? { baseline: slimSeries(wf.baseline) } : {}),
          },
        }
      : {}),
    ...(cpcv
      ? {
          cpcv: {
            ...cpcv,
            ...(Array.isArray(cpcv.curve)
              ? { curve: cpcv.curve.map((p: Record<string, unknown>) => ({ ...p, trade: null })) }
              : {}),
            ...(Array.isArray(cpcv.evaluatedTrades) ? { evaluatedTrades: [] } : {}),
          },
        }
      : {}),
  };
}

export class ResearchJobManager {
  private monthlyDev?: {
    source: WeakSet<FlagProComputedSnapshot>;
    scope: string;
    cutoffMs: number;
    devPool: SimulatedTradeSetup[];
  };

  clearMonthlyCache() {
    this.monthlyDev = undefined;
    releaseMonthlyWorker();
  }

  private monthlyPool(snapshot: FlagProComputedSnapshot, scope: string, excludeSimpleFlags: boolean,
    excludeH4Plus: boolean, vaultMonths: number) {
    const previous = this.monthlyDev;
    if (previous?.scope === scope && previous.source.has(snapshot)) return previous;
    this.clearMonthlyCache();
    const all = snapshot.allEvaluatedTrades?.length ? snapshot.allEvaluatedTrades : snapshot.trades;
    const {cutoffMs, devPool} = prepareMonthlyScreenerSplit({
      rawPool: excludeSimpleFlags ? all.filter(t => !isUnidentifiedSimpleFlag(t)) : all,
      minTimeMs: snapshot.minTimeMs, maxTimeMs: snapshot.maxTimeMs, excludeH4Plus, vaultMonths,
    });
    // Keep only development rows. The snapshot itself is held by RunSnapshotCache.
    return this.monthlyDev = {source: new WeakSet([snapshot]), scope, cutoffMs, devPool};
  }

  private readonly jobs = new Map<string, InternalJob>();
  private readonly maxRetained = 40;

  private pruneOldJobs() {
    if (this.jobs.size <= this.maxRetained) return;
    const entries = Array.from(this.jobs.values()).sort((a, b) => a.createdAtMs - b.createdAtMs);
    for (const j of entries) {
      if (this.jobs.size <= this.maxRetained) break;
      if (j.status !== 'running') this.jobs.delete(j.jobId);
    }
  }

  startJob(
    runId: string,
    rawSnapshot: FlagProComputedSnapshot,
    payload: StartResearchJobPayload,
    workerFactory: () => ValidationWorkerLike,
    patternLabWorkerFactory?: () => Worker
  ): ResearchJobPublicState {
    const now = Date.now();
    const jobId = `rj_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const job: InternalJob = {
      jobId,
      runId,
      kind: payload.kind,
      status: 'running',
      progress: { pct: 2, detailFa: 'در حال آماده‌سازی...' },
      createdAtMs: now,
      updatedAtMs: now,
      cancelFn: null,
    };
    this.jobs.set(jobId, job);
    this.pruneOldJobs();

    // The screener has its own purged time split. It needs no full dashboard simulation.
    const ctx = payload.kind === 'monthly_screener' ? null : prepareRunContext(rawSnapshot, payload.commonParams);
    const excludeH4Plus = Boolean(payload.commonParams.excludeH4Plus);
    const validationPool: SimulatedTradeSetup[] = !ctx ? [] : excludeH4Plus
      ? ctx.rawPool.filter((t) => !['H4', 'D1', 'W1'].includes(t.tfTag ?? ''))
      : ctx.rawPool;
    const minTimeMs = (ctx?.effectiveSnapshot ?? rawSnapshot).minTimeMs;
    const maxTimeMs = (ctx?.effectiveSnapshot ?? rawSnapshot).maxTimeMs;
    const moneyCfg = payload.commonParams.moneyCfg;

    const onProgress = (pct: number, detailFa: string) => {
      if (job.status !== 'running') return;
      job.progress = { pct: Math.min(99, Math.max(0, Math.round(pct))), detailFa };
      job.updatedAtMs = Date.now();
    };
    const registerCancel = (fn: () => void) => {
      job.cancelFn = fn;
    };

    void (async () => {
      try {
        let result: unknown;
        if (payload.kind === 'validation_checkup') {
          if (!payload.validation) throw new Error('Missing validation config');
          const out = await runValidationCheckupTask(
            {
              pool: validationPool,
              minTimeMs,
              maxTimeMs,
              market: payload.validation.market,
              moneyCfg,
              config: payload.validation.config,
              excludeH4Plus,
              riskThresholds: payload.validation.riskThresholds,
              evalTarget: payload.validation.evalTarget,
              basketRules: payload.validation.basketRules,
              maxAllowedDdPct: payload.validation.maxAllowedDdPct,
            },
            { workerFactory, onProgress, registerCancel }
          );
          result = slimValidationOutput(out);
        } else if (payload.kind === 'truth_audit') {
          result = await runTruthScanWorkerTask(
            {
              kind: 'truth_audit',
              pool: validationPool,
              moneyCfg,
              minTimeMs,
              maxTimeMs,
              excludeH4Plus,
            },
            { workerFactory, onProgress, registerCancel }
          );
        } else if (payload.kind === 'subchain_mine') {
          result = await runTruthScanWorkerTask(
            {
              kind: 'subchain_mine',
              pool: validationPool,
              moneyCfg,
              minTimeMs,
              maxTimeMs,
            },
            { workerFactory, onProgress, registerCancel }
          );
        } else if (payload.kind === 'contextual_discovery') {
          const out = await runTruthScanWorkerTask(
            {
              kind: 'contextual_discovery',
              pool: validationPool,
              moneyCfg,
              minTimeMs,
              maxTimeMs,
              excludeH4Plus,
            },
            { workerFactory, onProgress, registerCancel }
          );
          if (out.kind === 'contextual_discovery') {
            result = {
              kind: 'contextual_discovery',
              result: {
                ...out.result,
                setups: out.result.setups.map((st) => ({
                  ...st,
                  matchedTradeIds: validationPool
                    .filter((t) => tradeMatchesZoneFilter(t, st.rule))
                    .map((t) => t.id),
                })),
              },
            };
          } else {
            result = out;
          }
        } else if (payload.kind === 'monthly_screener') {
          if (!payload.monthlyScreener) throw new Error('Missing monthlyScreener config');
          const vaultMonths = payload.monthlyScreener.vaultMonths ?? 2;
          const excludeSimple = Boolean(payload.commonParams.excludeSimpleFlags);
          const scope = JSON.stringify([runId, vaultMonths, excludeH4Plus, excludeSimple]);
          const split = this.monthlyPool(rawSnapshot, scope, excludeSimple, excludeH4Plus, vaultMonths);
          let cancelled = false;
          registerCancel(() => {
            cancelled = true;
          });
          const res = await screenMonthlyZonesAndChainsAsync({
            devPool: split.devPool,
            minTimeMs: rawSnapshot.minTimeMs,
            cutoffMs: split.cutoffMs,
            config: payload.monthlyScreener.config,
            moneyCfg,
            onProgress,
            isCancelled: () => cancelled || job.status === 'cancelled',
          });
          result = { kind: 'monthly_screener', result: res };
        } else if (payload.kind === 'pattern_lab_research') {
          if (!payload.patternLab) throw new Error('Missing patternLab config');
          // Law 8: strictly split 80/20 and pass ONLY devDataset.rows + cutoffMs.
          const split = splitPatternLabDataset({
            pool:
              rawSnapshot.allEvaluatedTrades && rawSnapshot.allEvaluatedTrades.length > 0
                ? rawSnapshot.allEvaluatedTrades
                : rawSnapshot.trades || [],
            minTimeMs: rawSnapshot.minTimeMs,
            maxTimeMs: rawSnapshot.maxTimeMs,
          });
          const cfg = payload.patternLab.config;
          const filteredRows = split.devDataset.rows.filter(
            (t) =>
              cfg.allowedTimeframes.includes(t.tf) &&
              cfg.allowedDirections.includes(t.isBuy ? 'BUY' : 'SELL')
          );
          const profile = buildResearchProfile(cfg);
          const input: ResearchInput = {
            runId,
            symbol: rawSnapshot.symbol,
            originMs: rawSnapshot.minTimeMs,
            cutoffMs: split.cutoffMs,
            profile,
            rows: filteredRows,
          };
          const abort = new AbortController();
          registerCancel(() => abort.abort());
          const plRes: ResearchResult = await runResearch(
            input,
            jobId,
            abort.signal,
            (pct) => onProgress(pct, 'در حال کشف و راستی‌آزمایی الگوها...'),
            {
              ...(patternLabWorkerFactory ? { createWorker: patternLabWorkerFactory } : {}),
            }
          );
          result = { kind: 'pattern_lab_research', result: plRes };
        } else {
          throw new Error(`Unsupported job kind: ${String(payload.kind)}`);
        }

        if (job.status === 'running') {
          job.status = 'completed';
          job.progress = { pct: 100, detailFa: 'تکمیل شد' };
          job.result = result;
          job.updatedAtMs = Date.now();
        }
      } catch (err) {
        if (err instanceof ValidationTaskCancelledError || job.status === 'cancelled') {
          job.status = 'cancelled';
          job.progress = { pct: job.progress.pct, detailFa: 'لغو شد' };
          job.updatedAtMs = Date.now();
        } else {
          job.status = 'failed';
          job.error = err instanceof Error ? err.message : String(err);
          job.updatedAtMs = Date.now();
        }
      } finally {
        job.cancelFn = null;
      }
    })();

    return this.toPublic(job);
  }

  getJob(jobId: string): ResearchJobPublicState | null {
    const job = this.jobs.get(jobId);
    return job ? this.toPublic(job) : null;
  }

  cancelJob(jobId: string): { cancelled: boolean; status: string } {
    const job = this.jobs.get(jobId);
    if (!job) return { cancelled: false, status: 'not_found' };
    if (job.status !== 'running') return { cancelled: false, status: job.status };
    job.status = 'cancelled';
    job.progress = { pct: job.progress.pct, detailFa: 'لغو شد' };
    job.updatedAtMs = Date.now();
    try {
      job.cancelFn?.();
    } catch {}
    job.cancelFn = null;
    return { cancelled: true, status: 'cancelled' };
  }

  private toPublic(job: InternalJob): ResearchJobPublicState {
    const { cancelFn: _omit, ...pub } = job;
    return pub;
  }
}

export function computeMonthlyScreenerVault(
  rawSnapshot: FlagProComputedSnapshot,
  payload: {
    commonParams: RunOverviewParams;
    selectedRows: MonthlyScreenerRow[];
    vaultMonths?: number;
  }
): MonthlyScreenerVaultReport {
  const ctx = prepareRunContext(rawSnapshot, payload.commonParams);
  const split = prepareMonthlyScreenerSplit({
    rawPool: ctx.unmaskedRawPool,
    minTimeMs: rawSnapshot.minTimeMs,
    maxTimeMs: rawSnapshot.maxTimeMs,
    excludeH4Plus: Boolean(payload.commonParams.excludeH4Plus),
    vaultMonths: payload.vaultMonths ?? 2,
  });
  return evaluateMonthlyScreenerVault({
    selectedRows: payload.selectedRows,
    vaultPool: split.vaultPool,
    cutoffMs: split.cutoffMs,
    maxTimeMs: rawSnapshot.maxTimeMs,
    moneyCfg: payload.commonParams.moneyCfg,
    devTradesCount: split.devPool.length,
    purgedBoundaryCount: split.purgedBoundaryCount,
  });
}

export function computeNodeInspect(
  rawSnapshot: FlagProComputedSnapshot,
  payload: {
    commonParams: RunOverviewParams;
    zoneKey: string;
    grouping: NodeGroupingMode;
    slMode: StopLossMode;
    exitModel: ExitStrategyModel;
  }
): ZoneInspectionReport {
  const ctx = prepareRunContext(rawSnapshot, payload.commonParams);
  const excludeH4Plus = Boolean(payload.commonParams.excludeH4Plus);
  const pool = excludeH4Plus
    ? ctx.rawPool.filter((t) => !['H4', 'D1', 'W1'].includes(t.tfTag ?? ''))
    : ctx.rawPool;
  return inspectSingleZone({
    pool,
    zoneKey: payload.zoneKey,
    grouping: payload.grouping,
    slMode: payload.slMode,
    exitModel: payload.exitModel,
    moneyCfg: payload.commonParams.moneyCfg,
    minTimeMs: ctx.effectiveSnapshot.minTimeMs,
    maxTimeMs: ctx.effectiveSnapshot.maxTimeMs,
    excludeH4Plus,
  });
}

export interface PatternLabSourceSummaryResponse {
  cutoffMs: number;
  exclusiveEndMs: number;
  devCount: number;
  vaultCount: number;
  check: Omit<LabSourceResult, 'run' | 'rawSnapshot'> & { run: null; rawSnapshot: null };
}

export function computePatternLabSource(
  runSummary: StoredRun,
  rawSnapshot: FlagProComputedSnapshot
): PatternLabSourceSummaryResponse {
  const pool =
    rawSnapshot.allEvaluatedTrades && rawSnapshot.allEvaluatedTrades.length > 0
      ? rawSnapshot.allEvaluatedTrades
      : rawSnapshot.trades || [];
  const split = splitPatternLabDataset({
    pool,
    minTimeMs: rawSnapshot.minTimeMs,
    maxTimeMs: rawSnapshot.maxTimeMs,
  });
  const check = buildLabSource({
    run: { ...runSummary, trades: [] },
    rawSnapshot,
    sourceKind: 'run',
    loadGeneration: 1,
    activeRunId: runSummary.id,
    activeLoadGeneration: 1,
    requestId: '1',
    allowedMaxTimeMs: split.cutoffMs,
  });
  return {
    cutoffMs: split.cutoffMs,
    exclusiveEndMs: split.exclusiveEndMs,
    devCount: split.devDataset.rows.length,
    vaultCount: split.vaultRows.length,
    check: {
      ...check,
      run: null,
      rawSnapshot: null,
    },
  };
}

export function computePatternLabVault(
  rawSnapshot: FlagProComputedSnapshot,
  payload: {
    runId: string;
    sourceMarket: string;
    versionId: string;
    frozenAtMs: number;
    selectedKeys: string[];
    previewOnly: boolean;
    trainNetMoney: number;
    config: PatternLabConfig;
    rules: NonNullable<ResearchResult['today']>['rules'];
  }
): FinalVaultEvaluationResult {
  const pool =
    rawSnapshot.allEvaluatedTrades && rawSnapshot.allEvaluatedTrades.length > 0
      ? rawSnapshot.allEvaluatedTrades
      : rawSnapshot.trades || [];
  const split = splitPatternLabDataset({
    pool,
    minTimeMs: rawSnapshot.minTimeMs,
    maxTimeMs: rawSnapshot.maxTimeMs,
  });
  const profile = buildResearchProfile(payload.config);
  const version = freezeBasketVersion({
    versionId: payload.versionId,
    runId: payload.runId,
    sourceMarket: payload.sourceMarket,
    symbol: rawSnapshot.symbol,
    vaultStartMs: split.cutoffMs,
    vaultEndMs: split.exclusiveEndMs,
    selectedExecutionKeys: payload.selectedKeys,
    previewOnly: payload.previewOnly,
    trainNetMoney: payload.trainNetMoney,
    frozenAtMs: payload.frozenAtMs,
    profileSignature: profile.signature,
  });
  return evaluateFinalVault({
    version,
    storage: null,
    seed: profile.bootstrapSeed,
    readVaultTrades: () =>
      replayRules(
        {
          runId: payload.runId,
          symbol: rawSnapshot.symbol,
          originMs: split.cutoffMs,
          cutoffMs: split.exclusiveEndMs,
          profile,
          rows: split.vaultRows,
        },
        payload.rules
      ).accepted,
  });
}
