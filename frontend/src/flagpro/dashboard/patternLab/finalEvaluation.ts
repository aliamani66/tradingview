import {bootstrapWeeklyMeanR} from './confidence';
import { weekStartMsUtc } from '../analyticsEngine';
import type { EvidenceStatus, ExposureStatus } from './contracts';
import { checkVaultExposure, recordVaultExposure } from './exposure';
import type { FrozenBasketVersion } from './freeze';
import { summarizeNet } from './netQuality';
import { canonicalJson } from './profile';
import type { StorageLike } from './session';
import { evaluateVerdict } from './verdict';

export interface VaultTradeInput {
  readonly opportunityKey: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly netMoney: number;
  readonly riskMoney: number;
}

export interface FinalVaultEvaluationResult {
  readonly signature: string;
  readonly versionId: string;
  readonly exposurePriorToRequest: ExposureStatus;
  readonly exposureRecorded: boolean;
  readonly trainNetMoney: number;
  readonly vaultNetMoney: number;
  readonly closedCount: number;
  readonly activeWeeks: number;
  readonly pfKind: string;
  readonly evidenceStatus: EvidenceStatus | null;
  readonly primaryReasonCode: string;
  readonly isHistoricalReview: boolean;
}

const evaluatedCache = new Map<string, FinalVaultEvaluationResult>();

function hashEval(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `plfv_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Evaluate a frozen non-preview non-empty basket on the final 20% vault ONCE (PL-39).
 * - Strictly refuses previewOnly or empty versions.
 * - Checks prior exposure BEFORE recording this request's observation.
 * - Records observation BEFORE calling `readVaultTrades`.
 * - Caches idempotent repeat calls by `(versionSignature, sourceMarket, symbol, range)`.
 */
export function evaluateFinalVault(params: {
  version: FrozenBasketVersion;
  storage: StorageLike | null | undefined;
  readVaultTrades: () => readonly VaultTradeInput[];
  onExposureRecorded?: () => void;
  nowMs?: number;
  seed?: number;
}): FinalVaultEvaluationResult {
  const { version, storage, readVaultTrades, onExposureRecorded } = params;
  if (version.previewOnly) {
    throw new Error('Cannot evaluate vault on a preview-only version (missing valid risk caps)');
  }
  if (version.selectedExecutionKeys.length === 0) {
    throw new Error('Cannot evaluate vault on an empty basket version');
  }

  const cacheKey = canonicalJson({
    versionSig: version.signature,
    sourceMarket: version.sourceMarket,
    symbol: version.symbol,
    vaultStartMs: version.vaultStartMs,
    vaultEndMs: version.vaultEndMs,
  });
  const cached = evaluatedCache.get(cacheKey);
  if (cached) return cached;

  // 1. Check exposure PRIOR to this request
  const prior = checkVaultExposure({
    storage,
    sourceMarket: version.sourceMarket,
    symbol: version.symbol,
    rangeStartMs: version.vaultStartMs,
    rangeEndMs: version.vaultEndMs,
  });

  // 2. Record this observation BEFORE touching vault trades
  const exposureRecorded = recordVaultExposure({
    storage,
    entry: {
      sourceMarket: version.sourceMarket,
      symbol: version.symbol,
      runId: version.runId,
      rangeStartMs: version.vaultStartMs,
      rangeEndMs: version.vaultEndMs,
      reason: 'final_evaluation',
      recordedAtMs: params.nowMs ?? Date.now(),
      versionId: version.versionId,
    },
  });
  onExposureRecorded?.();

  // 3. Read vault trades (fresh ledger, zero discovery/optimization)
  const rawTrades = readVaultTrades();
  const seen = new Set<string>();
  const closed = rawTrades.filter((t) => {
    if (!t.isClosed || !(t.exitTimeMs>0 && t.exitTimeMs<version.vaultEndMs) || seen.has(t.opportunityKey)) return false;
    if (t.entryTimeMs < version.vaultStartMs || t.entryTimeMs >= version.vaultEndMs) return false;
    seen.add(t.opportunityKey);
    return true;
  });

  const weeks = new Set(closed.map((t) => weekStartMsUtc(t.entryTimeMs)));
  const net = summarizeNet(closed, { midMs: version.vaultStartMs });
  const ci=bootstrapWeeklyMeanR(closed.map(t=>({...t,netR:t.riskMoney>0?t.netMoney/t.riskMoney:null})),{seed:params.seed??7,iterations:2000,minWeeks:6});
  const verdict = evaluateVerdict({
    runState: 'completed',
    scope: 'vault',
    exposure: exposureRecorded ? prior.status : 'unknown',
    closedCount: closed.length,
    minTrades: 12,
    activeWeeks: weeks.size,
    minWeeks: 6,
    netMoney: net.netMoney,
    meanNetR: net.meanNetR,
    passesPf: net.passesPf,
    passesCiLow: ci.status==='ok' && ci.passesCiLow,
  });

  const result: FinalVaultEvaluationResult = Object.freeze({
    signature: hashEval(cacheKey),
    versionId: version.versionId,
    exposurePriorToRequest: exposureRecorded ? prior.status : 'unknown',
    exposureRecorded,
    trainNetMoney: version.trainNetMoney,
    vaultNetMoney: net.netMoney,
    closedCount: closed.length,
    activeWeeks: weeks.size,
    pfKind: net.pfKind,
    evidenceStatus: verdict.evidenceStatus,
    primaryReasonCode: verdict.primaryReasonCode,
    isHistoricalReview: verdict.isHistoricalReview,
  });

  evaluatedCache.set(cacheKey, result);
  return result;
}
