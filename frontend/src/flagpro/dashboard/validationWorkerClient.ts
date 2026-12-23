import { yieldForPaint } from './DashboardLoadingOverlay';
import { EvaluatedMoneyTrade } from './analyticsEngine';
import { MonteCarloStressResult } from './monteCarloEngine';
import { MarketRegimeAnalysisResult } from './regimeValidationEngine';
import { SimulatedTradeSetup } from '../types';
import {
  assembleCpcvFromShards,
  assembleWalkForwardFromShards,
  countCpcvTotalSplits,
  countWalkForwardTotalSteps,
  CpcvShardOutput,
  CpcvValidationResult,
  WalkForwardResult,
  WalkForwardShardOutput,
} from './validationLab';
import {
  CheckupOutput,
  CheckupPayload,
  encodeSlimPoolBytes,
  executeCheckupCore,
  executeTruthTaskCore,
  MonthlyScreenerWorkerRequest,
  slimTradesForPostOosWire,
  TruthScanWorkerRequest,
  TruthScanWorkerResult,
  ValidationWorkerInbound,
  ValidationWorkerOutbound,
} from './validation.worker';
import {
  MonthlyScreenerResult,
  screenMonthlyZonesAndChains,
} from './monthlyConsistentScreener';

export type {
  CheckupOutput,
  CheckupPayload,
  MonthlyScreenerWorkerRequest,
  TruthScanWorkerRequest,
  TruthScanWorkerResult,
} from './validation.worker';

let jobCounter = 0;

export class ValidationTaskCancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'ValidationTaskCancelledError';
  }
}

export interface ValidationWorkerLike {
  onmessage: ((ev: MessageEvent<ValidationWorkerOutbound>) => void) | null;
  onerror: ((ev: ErrorEvent) => unknown) | null;
  postMessage(message: ValidationWorkerInbound, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface ValidationTaskOptions {
  monthlySource?: object;
  monthlyScope?: string;
  onProgress?: (pct: number, detailFa: string) => void;
  registerCancel?: (cancelFn: () => void) => void;
  fallbackRun?: () => unknown;
  workerFactory?: () => ValidationWorkerLike;
  hardwareConcurrency?: number;
}

export interface CheckupWorkerPlan {
  wfStepShards: number[][];
  cpcvShards: Array<[number, number]>;
}

export function resolveCheckupWorkerPlan(
  totalSplits: number,
  hardwareConcurrency?: number,
  totalWfSteps = 1
): CheckupWorkerPlan {
  const safeSplits = Math.max(1, Math.floor(totalSplits));
  const safeWfSteps = Math.max(1, Math.floor(totalWfSteps));
  const rawCores =
    hardwareConcurrency ??
    (typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4);
  const cores = Math.min(12, Math.max(2, Math.floor(rawCores)));

  // Split available cores evenly between interleaved Walk-Forward workers and CPCV shard workers
  const wfWorkerBudget = Math.min(
    3,
    safeWfSteps,
    Math.max(1, Math.floor(cores / 2))
  );
  const wfStepShards: number[][] = Array.from({ length: wfWorkerBudget }, () => []);
  for (let i = 0; i < safeWfSteps; i++) {
    wfStepShards[i % wfWorkerBudget].push(i);
  }
  const nonEmptyWfShards = wfStepShards.filter((arr) => arr.length > 0);

  const remainingCores = Math.max(1, cores - nonEmptyWfShards.length);
  const maxBySplits = Math.max(1, Math.floor(safeSplits / 2));
  const cpcvShardCount = Math.min(4, maxBySplits, Math.max(1, remainingCores));

  const cpcvShards: Array<[number, number]> = [];
  for (let i = 0; i < cpcvShardCount; i++) {
    const start = Math.floor((i * safeSplits) / cpcvShardCount);
    const end = Math.floor(((i + 1) * safeSplits) / cpcvShardCount);
    if (end > start) cpcvShards.push([start, end]);
  }
  return {
    wfStepShards: nonEmptyWfShards.length > 0 ? nonEmptyWfShards : [[0]],
    cpcvShards: cpcvShards.length > 0 ? cpcvShards : [[0, safeSplits]],
  };
}

function canUseModuleWorker(): boolean {
  return typeof window !== 'undefined' && typeof Worker !== 'undefined';
}

function defaultCreateWorker(): ValidationWorkerLike {
  return new Worker(new URL('./validation.worker.ts', import.meta.url), {
    type: 'module',
  });
}

function rehydrateWalkForwardShardFromPool(
  shard: WalkForwardShardOutput,
  byId: Map<string, SimulatedTradeSetup>
): WalkForwardShardOutput {
  for (const s of shard.rollingSteps) {
    for (const et of s.strategy.evaluatedTrades) {
      const full = byId.get(et.setup.id);
      if (full) et.setup = full;
    }
  }
  for (const s of shard.anchoredSteps) {
    for (const et of s.strategy.evaluatedTrades) {
      const full = byId.get(et.setup.id);
      if (full) et.setup = full;
    }
  }
  return shard;
}

function rehydrateCpcvShardFromPool(
  shard: CpcvShardOutput,
  byId: Map<string, SimulatedTradeSetup>
): CpcvShardOutput {
  for (const sp of shard.splits) {
    for (const et of sp.strategy.evaluatedTrades) {
      const full = byId.get(et.setup.id);
      if (full) et.setup = full;
    }
  }
  for (const [, chunk] of shard.splitBlockOos) {
    for (let i = 0; i < chunk.setups.length; i++) {
      const full = byId.get(chunk.setups[i].id);
      if (full) chunk.setups[i] = full;
    }
  }
  return shard;
}

export async function runValidationCheckupTask(
  payload: CheckupPayload,
  opts: ValidationTaskOptions = {}
): Promise<CheckupOutput> {
  const factory = opts.workerFactory ?? (canUseModuleWorker() ? defaultCreateWorker : null);
  if (!factory) {
    await yieldForPaint();
    return executeCheckupCore(payload, opts.onProgress);
  }

  const totalSplits = countCpcvTotalSplits(payload.config);
  const totalWfSteps = countWalkForwardTotalSteps({
    minTimeMs: payload.minTimeMs,
    maxTimeMs: payload.maxTimeMs,
    config: payload.config,
  });
  const plan = resolveCheckupWorkerPlan(
    totalSplits,
    opts.hardwareConcurrency,
    Math.max(1, totalWfSteps)
  );
  const setupById = new Map<string, SimulatedTradeSetup>();
  for (let i = 0; i < payload.pool.length; i++) {
    const s = payload.pool[i];
    setupById.set(s.id, s);
  }

  const baseSlimBytes = encodeSlimPoolBytes(payload.pool);
  const activeWorkers = new Set<ValidationWorkerLike>();

  return new Promise<CheckupOutput>((resolve, reject) => {
    let settled = false;
    let highestPct = 3;

    const wfShardCount = plan.wfStepShards.length;
    const wfShardDoneCount = new Array<number>(wfShardCount).fill(0);
    const wfShardOutputs = new Array<WalkForwardShardOutput | null>(wfShardCount).fill(null);
    let wfShardsFinished = 0;
    let wfResult: WalkForwardResult | null = null;

    const cpcvShardCount = plan.cpcvShards.length;
    const shardDoneCount = new Array<number>(cpcvShardCount).fill(0);
    const shardOutputs = new Array<CpcvShardOutput | null>(cpcvShardCount).fill(null);
    let shardsFinished = 0;
    let cpcvResult: CpcvValidationResult | null = null;

    let postOosLaunched = false;
    let mcResult: MonteCarloStressResult | null = null;
    let regimesResult: MarketRegimeAnalysisResult | null = null;

    const terminateAll = () => {
      for (const w of activeWorkers) {
        try {
          w.terminate();
        } catch {}
      }
      activeWorkers.clear();
    };

    const fallbackToMainThread = () => {
      if (settled) return;
      settled = true;
      terminateAll();
      void (async () => {
        try {
          await yieldForPaint();
          resolve(executeCheckupCore(payload, opts.onProgress));
        } catch (err) {
          reject(err);
        }
      })();
    };

    const emitProgress = (detailFa?: string) => {
      if (settled) return;
      const wfStepsDone = wfShardDoneCount.reduce((a, b) => a + b, 0);
      const wfTotal = Math.max(1, totalWfSteps);
      const wfFrac = wfResult ? 1 : Math.min(1, wfStepsDone / wfTotal);

      const cpcvSplitsDone = shardDoneCount.reduce((a, b) => a + b, 0);
      const cpcvFrac = totalSplits > 0 ? Math.min(1, cpcvSplitsDone / totalSplits) : 1;
      const mcFrac = mcResult ? 1 : postOosLaunched ? 0.3 : 0;
      const regFrac = regimesResult ? 1 : postOosLaunched ? 0.3 : 0;

      const rawPct = Math.round(4 + wfFrac * 42 + cpcvFrac * 42 + mcFrac * 7 + regFrac * 5);
      if (rawPct > highestPct) highestPct = Math.min(99, rawPct);

      const summary =
        detailFa ??
        `اجرای موازی ۴ رکن — پیشروی ${Math.min(wfStepsDone, totalWfSteps)}/${totalWfSteps} | CPCV ${cpcvSplitsDone}/${totalSplits}`;
      opts.onProgress?.(highestPct, summary);
    };

    const maybeFinishAll = () => {
      if (settled) return;
      if (wfResult && cpcvResult && mcResult && regimesResult) {
        settled = true;
        terminateAll();
        opts.onProgress?.(100, 'آماده‌سازی کارنامهٔ نهایی...');
        resolve({
          wf: wfResult,
          cpcv: cpcvResult,
          mc: mcResult,
          regimes: regimesResult,
        });
      }
    };

    const spawnSingleTask = (
      buildMsg: (jobId: number) => { msg: ValidationWorkerInbound; transfer?: Transferable[] },
      onMsg: (msg: ValidationWorkerOutbound, doneWorker: () => void) => void
    ): boolean => {
      let worker: ValidationWorkerLike;
      try {
        worker = factory();
      } catch {
        fallbackToMainThread();
        return false;
      }
      activeWorkers.add(worker);
      const jobId = ++jobCounter;

      const releaseWorker = () => {
        if (activeWorkers.has(worker)) {
          activeWorkers.delete(worker);
          try {
            worker.terminate();
          } catch {}
        }
      };

      worker.onmessage = (ev: MessageEvent<ValidationWorkerOutbound>) => {
        if (settled) return;
        const m = ev.data;
        if (!m || m.jobId !== jobId) return;
        if (m.type === 'error') {
          settled = true;
          terminateAll();
          reject(new Error(m.message));
          return;
        }
        onMsg(m, releaseWorker);
      };

      worker.onerror = () => {
        fallbackToMainThread();
      };

      const { msg, transfer } = buildMsg(jobId);
      worker.postMessage(msg, transfer);
      return true;
    };

    const launchMcAndRegimesInParallel = (oosTrades: EvaluatedMoneyTrade[]) => {
      if (postOosLaunched || settled) return;
      postOosLaunched = true;
      emitProgress('اجرای موازی مونت‌کارلو (۱۰۰۰ سناریو) و تفکیک رژیم‌های بازار...');

      const wireTrades = slimTradesForPostOosWire(oosTrades);

      spawnSingleTask(
        (jobId) => ({
          msg: {
            type: 'pillar_mc',
            jobId,
            payload: {
              trades: wireTrades,
              moneyCfg: payload.moneyCfg,
              extraSlippagePips: payload.config.extraSlippagePips ?? 0.5,
              maxAllowedDdPct: payload.maxAllowedDdPct,
            },
          },
        }),
        (m, release) => {
          if (m.type === 'pillar_mc_done') {
            release();
            mcResult = m.result;
            emitProgress('تکمیل شبیه‌سازی مونت‌کارلو و محاسبهٔ لات امن...');
            maybeFinishAll();
          }
        }
      );

      spawnSingleTask(
        (jobId) => ({
          msg: {
            type: 'pillar_regimes',
            jobId,
            payload: { trades: wireTrades },
          },
        }),
        (m, release) => {
          if (m.type === 'pillar_regimes_done') {
            release();
            regimesResult = m.result;
            emitProgress('تکمیل تفکیک علیّتی رژیم‌های روند، رنج و نوسان...');
            maybeFinishAll();
          }
        }
      );
    };

    opts.registerCancel?.(() => {
      if (settled) return;
      settled = true;
      terminateAll();
      reject(new ValidationTaskCancelledError());
    });

    const commonMeta = {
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

    emitProgress('راه‌اندازی پروسس‌های موازی برای چکاپ ۴گانه...');

    // 1) Launch Pillar 1 (Walk-Forward) sharded across parallel workers
    for (let wIdx = 0; wIdx < wfShardCount; wIdx++) {
      const stepIndices = plan.wfStepShards[wIdx];
      const wfBuf = baseSlimBytes.slice().buffer;
      const okWf = spawnSingleTask(
        (jobId) => ({
          msg: {
            type: 'pillar_wf',
            jobId,
            payload: { ...commonMeta, poolBytes: wfBuf, stepIndices },
          },
          transfer: [wfBuf],
        }),
        (m, release) => {
          if (m.type === 'progress') {
            wfShardDoneCount[wIdx] =
              m.done ?? Math.round(((m.pct || 0) / 100) * stepIndices.length);
            emitProgress();
          } else if (m.type === 'pillar_wf_shard_done') {
            release();
            wfShardDoneCount[wIdx] = stepIndices.length;
            wfShardOutputs[wIdx] = rehydrateWalkForwardShardFromPool(m.result, setupById);
            wfShardsFinished++;
            emitProgress();

            if (wfShardsFinished === wfShardCount) {
              wfResult = assembleWalkForwardFromShards({
                shards: wfShardOutputs as WalkForwardShardOutput[],
                pool: payload.pool,
                minTimeMs: payload.minTimeMs,
                maxTimeMs: payload.maxTimeMs,
                market: payload.market,
                moneyCfg: payload.moneyCfg,
                config: payload.config,
              });

              if (wfResult.status === 'ready' && wfResult.rolling.oosSim.evaluatedTrades.length > 0) {
                launchMcAndRegimesInParallel(wfResult.rolling.oosSim.evaluatedTrades);
              } else if (cpcvResult) {
                const fallbackOos =
                  cpcvResult.status === 'ready' && cpcvResult.paths.length > 0
                    ? cpcvResult.paths[0].sim.evaluatedTrades
                    : [];
                launchMcAndRegimesInParallel(fallbackOos);
              }
              maybeFinishAll();
            }
          }
        }
      );
      if (!okWf) return;
    }

    // 2) Launch Pillar 2 (CPCV) sharded across parallel workers concurrently with Walk-Forward
    for (let s = 0; s < cpcvShardCount; s++) {
      const [splitStartIdx, splitEndIdx] = plan.cpcvShards[s];
      const shardBuf = baseSlimBytes.slice().buffer;
      const okShard = spawnSingleTask(
        (jobId) => ({
          msg: {
            type: 'pillar_cpcv_shard',
            jobId,
            payload: {
              ...commonMeta,
              poolBytes: shardBuf,
              splitStartIdx,
              splitEndIdx,
            },
          },
          transfer: [shardBuf],
        }),
        (m, release) => {
          if (m.type === 'progress') {
            shardDoneCount[s] =
              m.done ?? Math.round(((m.pct || 0) / 100) * (splitEndIdx - splitStartIdx));
            emitProgress();
          } else if (m.type === 'pillar_cpcv_shard_done') {
            release();
            shardDoneCount[s] = splitEndIdx - splitStartIdx;
            shardOutputs[s] = rehydrateCpcvShardFromPool(m.result, setupById);
            shardsFinished++;
            emitProgress();

            if (shardsFinished === cpcvShardCount) {
              cpcvResult = assembleCpcvFromShards({
                shards: shardOutputs as CpcvShardOutput[],
                pool: payload.pool,
                minTimeMs: payload.minTimeMs,
                maxTimeMs: payload.maxTimeMs,
                market: payload.market,
                moneyCfg: payload.moneyCfg,
                config: payload.config,
                evalTarget: payload.evalTarget,
              });

              if (wfResult && !postOosLaunched) {
                const fallbackOos =
                  cpcvResult.status === 'ready' && cpcvResult.paths.length > 0
                    ? cpcvResult.paths[0].sim.evaluatedTrades
                    : [];
                launchMcAndRegimesInParallel(fallbackOos);
              }
              maybeFinishAll();
            }
          }
        }
      );
      if (!okShard) return;
    }
  });
}

export async function runTruthScanWorkerTask(
  payload: TruthScanWorkerRequest,
  opts: ValidationTaskOptions = {}
): Promise<TruthScanWorkerResult> {
  const factory = opts.workerFactory ?? (canUseModuleWorker() ? defaultCreateWorker : null);
  if (!factory) {
    await yieldForPaint();
    if (opts.fallbackRun) {
      return { kind: payload.kind, result: opts.fallbackRun() } as TruthScanWorkerResult;
    }
    return executeTruthTaskCore(payload);
  }

  const jobId = ++jobCounter;
  return new Promise<TruthScanWorkerResult>((resolve, reject) => {
    let settled = false;
    let worker: ValidationWorkerLike | null = null;
    try {
      worker = factory();
    } catch {
      void (async () => {
        try {
          await yieldForPaint();
          resolve(executeTruthTaskCore(payload));
        } catch (err) {
          reject(err);
        }
      })();
      return;
    }

    const cleanup = () => {
      if (worker) {
        try {
          worker.terminate();
        } catch {}
        worker = null;
      }
    };

    opts.registerCancel?.(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ValidationTaskCancelledError());
    });

    worker.onmessage = (ev: MessageEvent<ValidationWorkerOutbound>) => {
      if (settled) return;
      const msg = ev.data;
      if (!msg || msg.jobId !== jobId) return;
      if (msg.type === 'truth_done') {
        settled = true;
        cleanup();
        resolve(msg.result);
      } else if (msg.type === 'error') {
        settled = true;
        cleanup();
        reject(new Error(msg.message));
      }
    };

    worker.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void (async () => {
        try {
          await yieldForPaint();
          resolve(executeTruthTaskCore(payload));
        } catch (err) {
          reject(err);
        }
      })();
    };

    worker.postMessage({ type: 'truth_task', jobId, payload });
  });
}

let idleMonthly: {
  worker: ValidationWorkerLike;
  factory: () => ValidationWorkerLike;
  sources: WeakSet<object>;
  scope: string;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

export function releaseMonthlyWorker() {
  if (!idleMonthly) return;
  clearTimeout(idleMonthly.timer);
  idleMonthly.worker.terminate();
  idleMonthly = null;
}

/**
 * Runs the 80% monthly screener off the main thread in the shared validation worker
 * so the loading overlay, `%` progress bar, and cancel button stay responsive.
 * Sends `devPool` directly (unslimmed) so `causalChainNodes` fallback remains intact.
 */
export async function runMonthlyScreenerWorkerTask(
  payload: MonthlyScreenerWorkerRequest,
  opts: ValidationTaskOptions = {}
): Promise<MonthlyScreenerResult> {
  const factory = opts.workerFactory ?? (canUseModuleWorker() ? defaultCreateWorker : null);
  const runFallback = async (): Promise<MonthlyScreenerResult> => {
    await yieldForPaint();
    return screenMonthlyZonesAndChains({
      ...payload,
      onProgress: opts.onProgress,
    });
  };
  if (!factory) {
    return runFallback();
  }

  const source = opts.monthlySource ?? payload.devPool;
  const scope = JSON.stringify([opts.monthlyScope, payload.minTimeMs, payload.cutoffMs,
    payload.devPool.length, payload.moneyCfg]);
  const jobId = ++jobCounter;
  return new Promise<MonthlyScreenerResult>((resolve, reject) => {
    let settled = false;
    let worker: ValidationWorkerLike | null = null;
    // An idle worker retains only one purged dev pool. A fresh snapshot, even for
    // the same run ID, always misses. No raw snapshot is held by the idle slot.
    const reuse = idleMonthly?.sources.has(source) && idleMonthly.scope === scope && idleMonthly.factory === factory;
    if (reuse && idleMonthly) {
      worker = idleMonthly.worker;
      clearTimeout(idleMonthly.timer);
      idleMonthly = null;
    } else {
      releaseMonthlyWorker();
    }
    try {
      worker ??= factory();
    } catch {
      void runFallback().then(resolve, reject);
      return;
    }

    const cleanup = () => {
      if (worker) {
        try {
          worker.terminate();
        } catch {}
        worker = null;
      }
    };

    opts.registerCancel?.(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ValidationTaskCancelledError());
    });

    worker.onmessage = (ev: MessageEvent<ValidationWorkerOutbound>) => {
      if (settled) return;
      const msg = ev.data;
      if (!msg || msg.jobId !== jobId) return;
      if (msg.type === 'progress') {
        opts.onProgress?.(msg.pct, msg.detailFa);
      } else if (msg.type === 'monthly_screener_done') {
        settled = true;
        if (worker) {
          releaseMonthlyWorker();
          worker.onmessage = null;
          worker.onerror = null;
          const timer = setTimeout(releaseMonthlyWorker, 120_000);
          (timer as unknown as {unref?: () => void}).unref?.();
          idleMonthly = { worker, factory, scope, sources: new WeakSet([source]), timer };
          worker = null;
        }
        resolve(msg.result);
      } else if (msg.type === 'error') {
        settled = true;
        cleanup();
        reject(new Error(msg.message));
      }
    };

    worker.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void runFallback().then(resolve, reject);
    };

    try {
      worker.postMessage({ type:'monthly_screener', jobId, reuseDevPool: !!reuse,
        payload: reuse ? {...payload, devPool: []} : payload });
    } catch {
      settled = true;
      cleanup();
      void runFallback().then(resolve, reject);
    }
  });
}
