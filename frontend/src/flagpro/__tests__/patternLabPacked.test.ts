import { describe, expect, it, vi } from 'vitest';
import {
  createOutcomeCache,
  packOutcomeTrades,
} from '../dashboard/patternLab/packedData';
import type { CompactOutcomeTrade } from '../dashboard/patternLab/outcomes';

describe('patternLab packed columnar data & outcome cache (PL-32A)', () => {
  it('packs trades into TypedArrays without coercing unknown netR to 0 or mutating source, and caches raw outcomes once across families', () => {
    const trades: CompactOutcomeTrade[] = [
      {
        setupId: 's1',
        opportunityKey: 'o1',
        entryTimeMs: 1000,
        exitTimeMs: 2000,
        isClosed: true,
        appliedLot: 0.1,
        riskMoney: 10,
        netMoney: 25,
        netR: 2.5,
        invalidRisk: false,
        slMode: 'atr_buffer',
        exitModel: 'scale_25_tp1_75_tp2',
      },
      {
        setupId: 's2',
        opportunityKey: 'o2',
        entryTimeMs: 1500,
        exitTimeMs: 9000, // beyond cutoff 5000!
        isClosed: true,
        appliedLot: 0.1,
        riskMoney: 10,
        netMoney: 99,
        netR: null, // unknown!
        invalidRisk: true,
        slMode: 'atr_buffer',
        exitModel: 'scale_25_tp1_75_tp2',
      },
    ];
    const snap = JSON.stringify(trades);
    const packed = packOutcomeTrades(trades, 5000);
    expect(JSON.stringify(trades)).toBe(snap);

    expect(packed.length).toBe(2);
    expect(packed.netMoney[0]).toBe(25);
    expect(packed.netRValid[0]).toBe(1);
    expect(packed.netR[0]).toBe(2.5);
    // Trade s2 exits after cutoff 5000 -> masked out as open & netR unknown (NaN, valid=0 — NEVER 0!)
    expect(packed.closedMask[1]).toBe(0);
    expect(packed.netMoney[1]).toBe(0);
    expect(packed.netRValid[1]).toBe(0);
    expect(Number.isNaN(packed.netR[1])).toBe(true);

    // Cache computes once per (dataSig, version, costSig, cutoff) regardless of how many families ask
    const cache = createOutcomeCache({ maxBytes: 1024 * 1024 });
    const compute = vi.fn(() => packed);
    const key = { dataSig: 'd1', version: 1, costSig: 'c1', cutoffExclusiveMs: 5000 };
    const a = cache.getOrCompute(key, compute);
    const b = cache.getOrCompute(key, compute);
    expect(a).toBe(b);
    expect(compute).toHaveBeenCalledTimes(1);

    // Different cutoff or costSig uses a separate cache entry
    cache.getOrCompute({ ...key, cutoffExclusiveMs: 6000 }, compute);
    cache.getOrCompute({ ...key, costSig: 'c2' }, compute);
    expect(compute).toHaveBeenCalledTimes(3);

    // Release clears tracked memory
    cache.clear();
    expect(cache.byteSize()).toBe(0);
  });
});
