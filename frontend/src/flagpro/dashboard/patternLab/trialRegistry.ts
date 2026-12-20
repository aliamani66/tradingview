import type { ExitStrategyModel } from '../analyticsEngine';
import type { StopLossMode } from '../../types';
import { canonicalJson, type ResearchProfile } from './profile';

export interface SearchStageCounts {
  readonly extracted: number;
  readonly insufficientSupport: number;
  readonly equivalent: number;
  readonly outsideQuota: number;
  readonly scorable: number;
  readonly pairsTested: number;
  readonly insufficientPairs: number;
  readonly plateauPassed: number;
  readonly setupWinners: number;
  readonly finalHypotheses: number;
}

export interface RegistryHypothesisInput {
  readonly canonicalKey: string;
  readonly executionKey: string;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
  readonly ci95Low: number;
  readonly weakHalfMeanNetR: number;
  readonly complexity: number;
}

export interface TrialRegistryAuditMeta {
  /** Operational metadata only — intentionally excluded from decision signature. */
  readonly recordedAtMs?: number;
  readonly workerId?: string;
}

export interface TrialRegistryRecord {
  readonly runId: string;
  readonly windowId: string;
  readonly familyScope: string;
  readonly profileSignature: string;
  readonly seed: number;
  readonly stageCounts: Readonly<SearchStageCounts>;
  readonly frozenExecutionKeys: readonly string[];
  readonly frozenHypotheses: readonly RegistryHypothesisInput[];
  readonly proposedBasketOrder: readonly string[];
  readonly signature: string;
  readonly auditMeta: Readonly<TrialRegistryAuditMeta>;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hashRegistry(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `plr_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Freeze the pre-confirmation trial registry (PL-20A) strictly before reading inner validation data.
 * Enforces <= 20 hypotheses (one per canonicalKey), validates `proposedBasketOrder` as a unique subset,
 * and excludes wall-clock time and worker IDs from the deterministic signature.
 */
export function buildTrialRegistry(params: {
  runId: string;
  windowId: string;
  familyScope: string;
  profile: ResearchProfile;
  stageCounts: SearchStageCounts;
  candidates: readonly RegistryHypothesisInput[];
  proposedBasketOrder?: readonly string[];
  auditMeta?: TrialRegistryAuditMeta;
}): TrialRegistryRecord {
  const { runId, windowId, familyScope, profile, stageCounts, candidates } = params;

  // Sort deterministically & enforce at most one executionKey per canonicalKey
  const ordered = [...candidates].sort((a, b) => {
    if (a.ci95Low !== b.ci95Low) return b.ci95Low - a.ci95Low;
    if (a.weakHalfMeanNetR !== b.weakHalfMeanNetR) return b.weakHalfMeanNetR - a.weakHalfMeanNetR;
    if (a.complexity !== b.complexity) return a.complexity - b.complexity;
    return codePointCompare(a.executionKey, b.executionKey);
  });

  const seenCanons = new Set<string>();
  const deduped: RegistryHypothesisInput[] = [];
  for (const h of ordered) {
    if (seenCanons.has(h.canonicalKey)) continue;
    seenCanons.add(h.canonicalKey);
    deduped.push({ ...h });
    if (deduped.length >= profile.shortlistLimit) break;
  }

  const frozenExecutionKeys = deduped.map((h) => h.executionKey);
  const frozenSet = new Set(frozenExecutionKeys);

  const proposedBasketOrder: string[] = [];
  if (params.proposedBasketOrder) {
    const seenBasket = new Set<string>();
    for (const key of params.proposedBasketOrder) {
      if (!frozenSet.has(key)) {
        throw new Error(`proposedBasketOrder contains key outside frozen shortlist: ${key}`);
      }
      if (seenBasket.has(key)) {
        throw new Error(`proposedBasketOrder contains duplicate key: ${key}`);
      }
      seenBasket.add(key);
      proposedBasketOrder.push(key);
    }
  } else {
    proposedBasketOrder.push(...frozenExecutionKeys);
  }

  const frozenCounts: SearchStageCounts = {
    extracted: stageCounts.extracted,
    insufficientSupport: stageCounts.insufficientSupport,
    equivalent: stageCounts.equivalent,
    outsideQuota: stageCounts.outsideQuota,
    scorable: stageCounts.scorable,
    pairsTested: stageCounts.pairsTested,
    insufficientPairs: stageCounts.insufficientPairs,
    plateauPassed: stageCounts.plateauPassed,
    setupWinners: stageCounts.setupWinners,
    finalHypotheses: frozenExecutionKeys.length,
  };

  // Wall-clock timestamp and workerId are intentionally excluded from the hashed payload
  const payload = canonicalJson({
    runId,
    windowId,
    familyScope,
    profileSignature: profile.signature,
    seed: profile.bootstrapSeed,
    criterion: 'mean_net_r_gt_0_one_sided',
    stageCounts: frozenCounts,
    frozenExecutionKeys,
    proposedBasketOrder,
  });

  return Object.freeze({
    runId,
    windowId,
    familyScope,
    profileSignature: profile.signature,
    seed: profile.bootstrapSeed,
    stageCounts: Object.freeze(frozenCounts),
    frozenExecutionKeys: Object.freeze(frozenExecutionKeys),
    frozenHypotheses: Object.freeze(deduped.map((h) => Object.freeze(h))),
    proposedBasketOrder: Object.freeze(proposedBasketOrder),
    signature: hashRegistry(payload),
    auditMeta: Object.freeze({ ...(params.auditMeta ?? {}) }),
  });
}
