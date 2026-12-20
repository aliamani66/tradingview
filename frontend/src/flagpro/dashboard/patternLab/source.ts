import type { StoredRun } from '../../backtest/backtestApi';
import { STOP_LOSS_MODES_ORDER, type FlagProComputedSnapshot, type SimulatedTradeSetup } from '../../types';
import type { RunIdentity } from './contracts';

export type LabSourceBlockerCode =
  | 'missing_source'
  | 'live_source_not_allowed'
  | 'stale_load_generation'
  | 'run_id_mismatch'
  | 'symbol_mismatch'
  | 'unknown_status'
  | 'run_not_completed'
  | 'partial_run'
  | 'incomplete_chunks'
  | 'invalid_time_range'
  | 'incomplete_coverage'
  | 'empty_trades';

export interface LabSourceQuality {
  rawCount: number;
  missingIdentityCount: number;
  missingContextCount: number;
  missingLineageCount: number;
  missingModelCount: number;
  missingAtrCount: number;
  duplicateIdCount: number;
  reportedGapsCount: number;
  coverageComplete: boolean;
}

export interface BuildLabSourceInput {
  run: StoredRun | null;
  rawSnapshot: FlagProComputedSnapshot | null;
  sourceKind: 'run' | 'live' | 'unknown';
  loadGeneration: number;
  requestId: string;
  activeRunId?: string | null;
  activeLoadGeneration?: number;
  /** Optional exclusive cutoff (e.g. lockbox boundary C) so discovery quality never inspects tail rows. */
  allowedMaxTimeMs?: number;
}

export interface LabSourceResult {
  canStart: boolean;
  blockerCode: LabSourceBlockerCode | null;
  blockerMessageFa: string | null;
  identity: RunIdentity;
  run: StoredRun | null;
  rawSnapshot: FlagProComputedSnapshot | null;
  quality: LabSourceQuality;
  contextPatternsEnabled: boolean;
  lineagePatternsEnabled: boolean;
}

function emptyQuality(reportedGapsCount = 0): LabSourceQuality {
  return {
    rawCount: 0,
    missingIdentityCount: 0,
    missingContextCount: 0,
    missingLineageCount: 0,
    missingModelCount: 0,
    missingAtrCount: 0,
    duplicateIdCount: 0,
    reportedGapsCount,
    coverageComplete: false,
  };
}

function hasMissingModel(setup: SimulatedTradeSetup): boolean {
  const slModes = setup.slModes;
  if (!slModes || typeof slModes !== 'object') return true;
  for (const mode of STOP_LOSS_MODES_ORDER) {
    if (!slModes[mode]) return true;
  }
  return false;
}

function hasMissingAtr(setup: SimulatedTradeSetup): boolean {
  const atr = setup.slModes?.atr_buffer;
  const pure = setup.slModes?.pure_atr;
  const flagAtr = (atr as { atrInsufficient?: boolean } | undefined)?.atrInsufficient;
  const flagPure = (pure as { atrInsufficient?: boolean } | undefined)?.atrInsufficient;
  return Boolean(flagAtr || flagPure);
}

/**
 * Validate a StoredRun paired with its matching rawSnapshot from a single load generation.
 * Blocks live sources, unknown rawStatus values, partial/incomplete runs, empty pools, and stale async replies.
 */
export function buildLabSource(input: BuildLabSourceInput): LabSourceResult {
  const { run, rawSnapshot, sourceKind, loadGeneration, requestId } = input;
  const meta = (run?.meta ?? {}) as Record<string, unknown>;
  const gaps = Array.isArray(meta.gaps) ? meta.gaps : [];
  const engineVersion = typeof meta.engineVersion === 'number' ? meta.engineVersion : 0;
  const lineageVersion = typeof meta.lineageVersion === 'number' ? meta.lineageVersion : undefined;

  const identity: RunIdentity = {
    runId: run?.id ?? '',
    symbol: run?.symbol ?? rawSnapshot?.symbol ?? '',
    fromMs: run?.fromMs ?? 0,
    toMs: run?.toMs ?? 0,
    engineVersion,
    lineageVersion,
    loadGeneration,
    requestId,
  };

  const fail = (
    blockerCode: LabSourceBlockerCode,
    blockerMessageFa: string
  ): LabSourceResult => ({
    canStart: false,
    blockerCode,
    blockerMessageFa,
    identity,
    run,
    rawSnapshot,
    quality: emptyQuality(gaps.length),
    contextPatternsEnabled: false,
    lineagePatternsEnabled: false,
  });

  if (sourceKind === 'live') {
    return fail('live_source_not_allowed', 'منبع زندهٔ چارت مجاز نیست؛ فقط اجرای تکمیل‌شدهٔ بک‌تست عمیق پذیرفته می‌شود.');
  }
  if (!run || !rawSnapshot) {
    return fail('missing_source', 'اجرای بک‌تست یا snapshot کامل در دسترس نیست.');
  }
  if (
    input.activeLoadGeneration !== undefined &&
    input.activeLoadGeneration !== loadGeneration
  ) {
    return fail('stale_load_generation', 'پاسخ بارگذاری متعلق به درخواست قدیمی است و نادیده گرفته شد.');
  }
  if (input.activeRunId && input.activeRunId !== run.id) {
    return fail('run_id_mismatch', 'شناسهٔ اجرای برگشتی با اجرای فعال مطابقت ندارد.');
  }
  if (rawSnapshot.symbol && run.symbol && rawSnapshot.symbol !== run.symbol) {
    return fail('symbol_mismatch', 'نماد snapshot با نماد اجرای بک‌تست مطابقت ندارد.');
  }

  // Guard against mapRunSummary's legacy 'completed' fallback on missing/unknown raw status
  if (run.rawStatus !== 'completed') {
    if (run.rawStatus === undefined || (run.rawStatus !== 'running' && run.rawStatus !== 'paused' && run.rawStatus !== 'error')) {
      return fail('unknown_status', `وضعیت خام اجرا (${String(run.rawStatus)}) تأییدنشده یا نامعلوم است.`);
    }
    return fail('run_not_completed', `اجرای بک‌تست تکمیل نشده است (وضعیت: ${String(run.rawStatus)}).`);
  }
  if (run.status !== 'completed') {
    return fail('run_not_completed', `اجرای بک‌تست تکمیل نشده است (وضعیت: ${run.status}).`);
  }
  if (meta.partial === true) {
    return fail('partial_run', 'این اجرا ناقص (partial) است و اجازهٔ شروع پژوهش ندارد.');
  }
  const chunksTotal = typeof run.chunksTotal === 'number' ? run.chunksTotal : 0;
  const chunksDone = typeof run.chunksDone === 'number' ? run.chunksDone : 0;
  if (chunksTotal > 0 && chunksDone < chunksTotal) {
    return fail('incomplete_chunks', `تکه‌های بک‌تست کامل نیست (${chunksDone} از ${chunksTotal}).`);
  }
  if (!(run.toMs > run.fromMs)) {
    return fail('invalid_time_range', 'بازهٔ زمانی اجرای بک‌تست معتبر نیست.');
  }
  if (typeof run.completedUntilMs === 'number' && run.completedUntilMs < run.toMs) {
    return fail('incomplete_coverage', 'پوشش زمانی اجرا به پایان بازه نرسیده است.');
  }

  const allRows =
    rawSnapshot.allEvaluatedTrades && rawSnapshot.allEvaluatedTrades.length > 0
      ? rawSnapshot.allEvaluatedTrades
      : rawSnapshot.trades ?? [];
  if (allRows.length === 0) {
    return fail('empty_trades', 'هیچ معامله یا فرصتی در این اجرای بک‌تست وجود ندارد.');
  }

  const cutoff = input.allowedMaxTimeMs;
  const rows =
    typeof cutoff === 'number' && Number.isFinite(cutoff)
      ? allRows.filter((s) => s.entryTimeMs < cutoff)
      : allRows;

  const seenIds = new Set<string>();
  let missingIdentityCount = 0;
  let missingContextCount = 0;
  let missingLineageCount = 0;
  let missingModelCount = 0;
  let missingAtrCount = 0;
  let duplicateIdCount = 0;

  for (const s of rows) {
    if (!s.id || !s.boxId || !s.nodeTypeKey) {
      missingIdentityCount += 1;
    } else if (seenIds.has(s.id)) {
      duplicateIdCount += 1;
    } else {
      seenIds.add(s.id);
    }
    if (!s.entryContext) missingContextCount += 1;
    if (!(s.passport as { lineage?: unknown } | undefined)?.lineage) missingLineageCount += 1;
    if (hasMissingModel(s)) missingModelCount += 1;
    if (hasMissingAtr(s)) missingAtrCount += 1;
  }

  const coverageVerified = meta.coverageVerified !== false && gaps.length === 0;
  const quality: LabSourceQuality = {
    rawCount: rows.length,
    missingIdentityCount,
    missingContextCount,
    missingLineageCount,
    missingModelCount,
    missingAtrCount,
    duplicateIdCount,
    reportedGapsCount: gaps.length,
    coverageComplete: coverageVerified,
  };

  return {
    canStart: true,
    blockerCode: null,
    blockerMessageFa: null,
    identity,
    run,
    rawSnapshot,
    quality,
    contextPatternsEnabled: rows.length > 0 && missingContextCount < rows.length,
    lineagePatternsEnabled: rows.length > 0 && missingLineageCount < rows.length,
  };
}
