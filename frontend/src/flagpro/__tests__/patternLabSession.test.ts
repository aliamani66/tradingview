import { describe, expect, it } from 'vitest';
import {
  computePatternLabRequestSignature,
  createPatternLabSessionStore,
  type StorageLike,
} from '../dashboard/patternLab/session';

function makeMemoryStorage(throwQuota = false): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      if (throwQuota) throw new Error('QuotaExceededError');
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('patternLab session controller & isolated storage (PL-33)', () => {
  it('deduplicates active identical requests, marks stale on input change, blocks old jobs, and survives storage quota errors', () => {
    const sigA = computePatternLabRequestSignature({
      runId: 'r1',
      rangeStartMs: 0,
      allowedMaxTimeMs: 1000,
      protocolVersion: 1,
      riskPerTradeUsd: 10,
      commissionPerLot: 6,
      seed: 7,
      policy: 'balanced',
    });
    const sigB = computePatternLabRequestSignature({
      runId: 'r1',
      rangeStartMs: 0,
      allowedMaxTimeMs: 1000,
      protocolVersion: 1,
      riskPerTradeUsd: 20, // changed risk!
      commissionPerLot: 6,
      seed: 7,
      policy: 'balanced',
    });
    expect(sigA).not.toBe(sigB);

    const store = createPatternLabSessionStore(makeMemoryStorage());
    const j1 = store.beginJob(sigA, 'job_1');
    const j1Dup = store.beginJob(sigA, 'job_2');
    expect(j1Dup.reused).toBe(true);
    expect(j1Dup.jobId).toBe('job_1');
    expect(j1.reused).toBe(false);

    expect(store.completeJob('job_1', sigA, { net: 50 })).toBe(true);
    expect(store.getState().activeResult).toEqual({ net: 50 });

    // Input change marks old result stale and invalidates actions
    store.updateSignature(sigB);
    expect(store.getState().isStale).toBe(true);

    // Late completion from old job MUST NOT overwrite newer session state
    expect(store.completeJob('job_1', sigA, { net: 999 })).toBe(false);
    expect(store.getState().activeResult).toEqual({ net: 50 });

    // Quota error does not crash saveSummary
    const fullStore = createPatternLabSessionStore(makeMemoryStorage(true));
    expect(fullStore.saveSummary({ id: 'v1', signature: sigA, label: 'test' })).toBe(false);
  });
});
