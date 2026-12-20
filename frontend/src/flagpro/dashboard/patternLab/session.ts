import { canonicalJson } from './profile';

export const PATTERN_LAB_SESSION_STORAGE_KEY = 'flagpro_pattern_lab_summaries_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PatternLabRequestParams {
  readonly runId: string;
  readonly rangeStartMs: number;
  readonly allowedMaxTimeMs: number;
  readonly protocolVersion: number;
  readonly riskPerTradeUsd: number;
  readonly commissionPerLot: number;
  readonly seed: number;
  readonly policy: 'balanced' | 'conservative' | 'max_coverage';
}

export interface PatternLabSavedSummary {
  readonly id: string;
  readonly signature: string;
  readonly label: string;
}

export interface PatternLabSessionState<T = unknown> {
  readonly activeJobId: string | null;
  readonly activeJobSignature: string | null;
  readonly currentSignature: string | null;
  readonly activeResult: T | null;
  readonly activeResultSignature: string | null;
  readonly isStale: boolean;
  readonly summaries: readonly PatternLabSavedSummary[];
}

function hashSig(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `plreq_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function computePatternLabRequestSignature(params: PatternLabRequestParams): string {
  return hashSig(canonicalJson(params));
}

export interface PatternLabSessionStore<T = unknown> {
  getState(): PatternLabSessionState<T>;
  beginJob(signature: string, jobId: string): { jobId: string; reused: boolean };
  completeJob(jobId: string, signature: string, result: T): boolean;
  cancelActiveJob(): void;
  updateSignature(signature: string): void;
  saveSummary(summary: PatternLabSavedSummary): boolean;
}

/**
 * Isolated session controller keeping Pattern Lab state separate from legacy validation/truthScan caches (PL-33).
 */
export function createPatternLabSessionStore<T = unknown>(
  storage?: StorageLike | null
): PatternLabSessionStore<T> {
  let initialSummaries: PatternLabSavedSummary[] = [];
  if (storage) {
    try {
      const raw = storage.getItem(PATTERN_LAB_SESSION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) initialSummaries = parsed;
      }
    } catch {
      initialSummaries = [];
    }
  }

  let state: PatternLabSessionState<T> = {
    activeJobId: null,
    activeJobSignature: null,
    currentSignature: null,
    activeResult: null,
    activeResultSignature: null,
    isStale: false,
    summaries: initialSummaries,
  };

  return {
    getState: () => state,

    beginJob(signature: string, jobId: string) {
      if (state.activeJobId && state.activeJobSignature === signature) {
        return { jobId: state.activeJobId, reused: true };
      }
      state = {
        ...state,
        activeJobId: jobId,
        activeJobSignature: signature,
        currentSignature: signature,
        isStale: state.activeResultSignature !== null && state.activeResultSignature !== signature,
      };
      return { jobId, reused: false };
    },

    completeJob(jobId: string, signature: string, result: T) {
      if (state.activeJobId !== jobId || state.activeJobSignature !== signature) {
        return false;
      }
      if (state.currentSignature !== null && state.currentSignature !== signature) {
        return false;
      }
      state = {
        ...state,
        activeJobId: null,
        activeJobSignature: null,
        activeResult: result,
        activeResultSignature: signature,
        isStale: false,
      };
      return true;
    },

    cancelActiveJob() {
      state = {
        ...state,
        activeJobId: null,
        activeJobSignature: null,
      };
    },

    updateSignature(signature: string) {
      state = {
        ...state,
        currentSignature: signature,
        activeJobId: state.activeJobSignature === signature ? state.activeJobId : null,
        activeJobSignature: state.activeJobSignature === signature ? state.activeJobSignature : null,
        isStale: state.activeResultSignature !== null && state.activeResultSignature !== signature,
      };
    },

    saveSummary(summary: PatternLabSavedSummary) {
      const next = [summary, ...state.summaries.filter((s) => s.id !== summary.id)].slice(0, 20);
      if (!storage) {
        state = { ...state, summaries: next };
        return true;
      }
      try {
        storage.setItem(PATTERN_LAB_SESSION_STORAGE_KEY, JSON.stringify(next));
        state = { ...state, summaries: next };
        return true;
      } catch {
        return false;
      }
    },
  };
}
