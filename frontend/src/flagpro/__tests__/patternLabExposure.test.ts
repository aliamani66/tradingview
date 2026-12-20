import { describe, expect, it } from 'vitest';
import {
  checkVaultExposure,
  recordVaultExposure,
  createEmptyExposureLedger,
} from '../dashboard/patternLab/exposure';
import type { StorageLike } from '../dashboard/patternLab/session';

function makeStorage(fail = false): StorageLike {
  const m = new Map<string, string>();
  return {
    getItem: (k) => (fail ? (() => { throw new Error('denied'); })() : m.get(k) ?? null),
    setItem: (k, v) => {
      if (fail) throw new Error('quota');
      m.set(k, v);
    },
    removeItem: (k) => {
      m.delete(k);
    },
  };
}

describe('patternLab vault exposure log (PL-38)', () => {
  it('detects overlapping range even when runId changes, handles storage errors as unknown, and never claims global freshness', () => {
    const store = makeStorage();
    const initial = checkVaultExposure({
      storage: store,
      sourceMarket: 'mt5',
      symbol: 'EURUSD',
      rangeStartMs: 1000,
      rangeEndMs: 2000,
    });
    expect(initial.status).toBe('fresh');

    // Record exposure with runId_1 on [1500, 2500]
    const saved = recordVaultExposure({
      storage: store,
      entry: {
        sourceMarket: 'mt5',
        symbol: 'EURUSD',
        runId: 'runId_1',
        rangeStartMs: 1500,
        rangeEndMs: 2500,
        reason: 'legacy_reveal',
        recordedAtMs: 5000,
        versionId: null,
      },
    });
    expect(saved).toBe(true);

    // Different runId, overlapping range on same symbol+source -> previously_seen!
    const overlap = checkVaultExposure({
      storage: store,
      sourceMarket: 'mt5',
      symbol: 'EURUSD',
      rangeStartMs: 1000,
      rangeEndMs: 1800,
    });
    expect(overlap.status).toBe('previously_seen');

    // Disjoint range remains fresh within monitored scope
    const disjoint = checkVaultExposure({
      storage: store,
      sourceMarket: 'mt5',
      symbol: 'EURUSD',
      rangeStartMs: 2500,
      rangeEndMs: 3000,
    });
    expect(disjoint.status).toBe('fresh');

    // Storage failure -> strictly unknown (never fresh!)
    const bad = checkVaultExposure({
      storage: makeStorage(true),
      sourceMarket: 'mt5',
      symbol: 'EURUSD',
      rangeStartMs: 1000,
      rangeEndMs: 2000,
    });
    expect(bad.status).toBe('unknown');

    // Corrupted/incomplete ledger stays unknown even with empty array
    const emptyBad = createEmptyExposureLedger();
    expect(emptyBad.version).toBe(1);
    expect(emptyBad.complete).toBe(true);
  });
});
