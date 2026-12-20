import type { CompactOutcomeTrade } from './outcomes';

export interface PackedOutcomeColumnar {
  readonly length: number;
  readonly cutoffExclusiveMs: number;
  readonly entryTimeMs: Float64Array;
  readonly exitTimeMs: Float64Array;
  readonly closedMask: Uint8Array;
  readonly appliedLot: Float64Array;
  readonly riskMoney: Float64Array;
  readonly netMoney: Float64Array;
  readonly netR: Float64Array;
  readonly netRValid: Uint8Array;
  readonly byteLength: number;
}

export interface OutcomeCacheKey {
  readonly dataSig: string;
  readonly version: number;
  readonly costSig: string;
  readonly cutoffExclusiveMs: number;
}

/**
 * Pack compact outcome trades into read-friendly TypedArrays strictly masked at `cutoffExclusiveMs` (PL-32A).
 * Preserves unknown `netR` as `NaN` with `netRValid[i] = 0` (never coerced to `0`).
 */
export function packOutcomeTrades(
  trades: readonly CompactOutcomeTrade[],
  cutoffExclusiveMs: number
): PackedOutcomeColumnar {
  const n = trades.length;
  const entryTimeMs = new Float64Array(n);
  const exitTimeMs = new Float64Array(n);
  const closedMask = new Uint8Array(n);
  const appliedLot = new Float64Array(n);
  const riskMoney = new Float64Array(n);
  const netMoney = new Float64Array(n);
  const netR = new Float64Array(n);
  const netRValid = new Uint8Array(n);

  for (let i = 0; i < n; i += 1) {
    const t = trades[i];
    entryTimeMs[i] = t.entryTimeMs;
    const closedByCutoff =
      t.isClosed && t.exitTimeMs > 0 && t.exitTimeMs < cutoffExclusiveMs;
    closedMask[i] = closedByCutoff ? 1 : 0;
    exitTimeMs[i] = closedByCutoff ? t.exitTimeMs : 0;
    appliedLot[i] = t.appliedLot;
    riskMoney[i] = t.riskMoney;
    netMoney[i] = closedByCutoff ? t.netMoney : 0;
    if (closedByCutoff && !t.invalidRisk && t.netR !== null && Number.isFinite(t.netR)) {
      netR[i] = t.netR;
      netRValid[i] = 1;
    } else {
      netR[i] = Number.NaN;
      netRValid[i] = 0;
    }
  }

  const byteLength =
    entryTimeMs.byteLength +
    exitTimeMs.byteLength +
    closedMask.byteLength +
    appliedLot.byteLength +
    riskMoney.byteLength +
    netMoney.byteLength +
    netR.byteLength +
    netRValid.byteLength;

  return {
    length: n,
    cutoffExclusiveMs,
    entryTimeMs,
    exitTimeMs,
    closedMask,
    appliedLot,
    riskMoney,
    netMoney,
    netR,
    netRValid,
    byteLength,
  };
}

export interface OutcomeCache {
  getOrCompute(key: OutcomeCacheKey, compute: () => PackedOutcomeColumnar): PackedOutcomeColumnar;
  byteSize(): number;
  clear(): void;
}

/**
 * Memory-bounded cache for packed outcome tables keyed by data/version/cost/cutoff (PL-32A).
 * Independent of rule vocabularies and families so identical outcome tables are computed once.
 */
export function createOutcomeCache(params: { maxBytes: number }): OutcomeCache {
  const { maxBytes } = params;
  const map = new Map<string, PackedOutcomeColumnar>();
  let totalBytes = 0;

  const toKeyStr = (k: OutcomeCacheKey) =>
    `${k.dataSig}|v${k.version}|${k.costSig}|cut:${k.cutoffExclusiveMs}`;

  return {
    getOrCompute(key: OutcomeCacheKey, compute: () => PackedOutcomeColumnar) {
      const kStr = toKeyStr(key);
      const hit = map.get(kStr);
      if (hit) {
        // LRU refresh
        map.delete(kStr);
        map.set(kStr, hit);
        return hit;
      }
      const value = compute();
      while (totalBytes + value.byteLength > maxBytes && map.size > 0) {
        const oldestKey = map.keys().next().value as string;
        const oldest = map.get(oldestKey)!;
        map.delete(oldestKey);
        totalBytes -= oldest.byteLength;
      }
      if (value.byteLength <= maxBytes) {
        map.set(kStr, value);
        totalBytes += value.byteLength;
      }
      return value;
    },
    byteSize() {
      return totalBytes;
    },
    clear() {
      map.clear();
      totalBytes = 0;
    },
  };
}
