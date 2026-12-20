import { weekStartMsUtc } from '../analyticsEngine';

export interface BootstrapTradeInput {
  readonly opportunityKey: string;
  readonly entryTimeMs: number;
  readonly netR: number | null;
  readonly netMoney: number;
  readonly isClosed: boolean;
}

export interface WeeklyBootstrapResult {
  readonly status: 'ok' | 'insufficient';
  readonly reasonCode:
    | 'ok'
    | 'insufficient_weeks'
    | 'no_valid_trades'
    | 'zero_variance'
    | 'non_finite';
  readonly activeWeeks: number;
  readonly tradeCount: number;
  readonly pointEstimate: number | null;
  readonly ci95Low: number | null;
  readonly ci95High: number | null;
  readonly passesCiLow: boolean;
  readonly seed: number;
  readonly iterations: number;
}

export interface PairedBootstrapResult extends WeeklyBootstrapResult {
  readonly excludedOnlyACount: number;
  readonly excludedOnlyBCount: number;
}

export interface CenteredPValueResult {
  readonly status: 'ok' | 'insufficient';
  readonly reasonCode:
    | 'ok'
    | 'insufficient_weeks'
    | 'insufficient_trades'
    | 'no_valid_trades'
    | 'zero_variance'
    | 'non_finite';
  readonly activeWeeks: number;
  readonly tradeCount: number;
  readonly meanNetR: number | null;
  readonly pValue: number;
  readonly seed: number;
  readonly iterations: number;
}

/** Reference Mulberry32 PRNG matching truthAuditEngine.ts. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Linear percentile interpolation at 0-based index `p * (N - 1)`. */
export function linearPercentile(sortedValues: readonly number[], p: number): number {
  const n = sortedValues.length;
  if (n === 0) return Number.NaN;
  if (n === 1) return sortedValues[0];
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedValues[lo];
  const frac = idx - lo;
  return sortedValues[lo] + frac * (sortedValues[hi] - sortedValues[lo]);
}

interface WeekBlock {
  readonly weekMs: number;
  sumR: number;
  count: number;
}

function aggregateByWeek(trades: readonly BootstrapTradeInput[]): {
  blocks: WeekBlock[];
  totalSumR: number;
  totalCount: number;
} {
  const sorted = [...trades]
    .filter((t) => t.isClosed)
    .sort((a, b) => a.entryTimeMs - b.entryTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey));

  const seen = new Set<string>();
  const map = new Map<number, WeekBlock>();
  let totalSumR = 0;
  let totalCount = 0;

  for (const t of sorted) {
    if (seen.has(t.opportunityKey)) continue;
    if (t.netR === null || !Number.isFinite(t.netR)) continue;
    seen.add(t.opportunityKey);

    const w = weekStartMsUtc(t.entryTimeMs);
    let blk = map.get(w);
    if (!blk) {
      blk = { weekMs: w, sumR: 0, count: 0 };
      map.set(w, blk);
    }
    blk.sumR += t.netR;
    blk.count += 1;
    totalSumR += t.netR;
    totalCount += 1;
  }

  const blocks = Array.from(map.values()).sort((a, b) => a.weekMs - b.weekMs);
  return { blocks, totalSumR, totalCount };
}

function hasWeeklyMeanVariance(blocks: readonly WeekBlock[]): boolean {
  if (blocks.length < 2) return false;
  const first = blocks[0].sumR / blocks[0].count;
  for (let i = 1; i < blocks.length; i += 1) {
    const m = blocks[i].sumR / blocks[i].count;
    if (m !== first) return true;
  }
  return false;
}

// Reuse only the pseudorandom indices, never trade data. Bound storage per worker.
const drawCache = new Map<string, Uint16Array>();
function weeklyIndices(seed: number, weeks: number, iterations: number) {
  const size = weeks * iterations;
  if (!Number.isSafeInteger(iterations) || iterations < 1 || weeks > 65536 || size > 500_000) return;
  const key = `${seed}/${weeks}/${iterations}`;
  const cached = drawCache.get(key);
  if (cached) return cached;
  const rng = mulberry32(seed);
  const indices = new Uint16Array(size);
  for (let i = 0; i < size; i++) indices[i] = Math.floor(rng() * weeks);
  if (drawCache.size >= 8) drawCache.delete(drawCache.keys().next().value!);
  drawCache.set(key, indices);
  return indices;
}

/**
 * Deterministic UTC weekly-block bootstrap CI95 (unrounded) for mean netR per spec §5.1 (PL-19).
 * Weights every resampled draw by actual trade count across drawn weeks (never average of weekly means).
 */
export function bootstrapWeeklyMeanR(
  trades: readonly BootstrapTradeInput[],
  opts: {
    seed?: number;
    iterations?: number;
    minWeeks?: number;
  } = {}
): WeeklyBootstrapResult {
  const seed = opts.seed ?? 7;
  const iterations = opts.iterations ?? 2000;
  const minWeeks = opts.minWeeks ?? 8;
  const { blocks, totalSumR, totalCount } = aggregateByWeek(trades);

  const emptyBase = {
    status: 'insufficient' as const,
    activeWeeks: blocks.length,
    tradeCount: totalCount,
    pointEstimate: totalCount > 0 ? totalSumR / totalCount : null,
    ci95Low: null,
    ci95High: null,
    passesCiLow: false,
    seed,
    iterations,
  };

  if (totalCount === 0) return { ...emptyBase, reasonCode: 'no_valid_trades' };
  if (blocks.length < minWeeks) return { ...emptyBase, reasonCode: 'insufficient_weeks' };
  if (!hasWeeklyMeanVariance(blocks)) return { ...emptyBase, reasonCode: 'zero_variance' };

  const rng = mulberry32(seed);
  const wCount = blocks.length;
  const indices = weeklyIndices(seed, wCount, iterations);
  let cursor = 0;
  const draws: number[] = new Array(iterations);

  for (let iter = 0; iter < iterations; iter += 1) {
    let sumR = 0;
    let cnt = 0;
    for (let j = 0; j < wCount; j += 1) {
      const idx = indices ? indices[cursor++] : Math.floor(rng() * wCount);
      const blk = blocks[idx];
      sumR += blk.sumR;
      cnt += blk.count;
    }
    const stat = cnt > 0 ? sumR / cnt : Number.NaN;
    if (!Number.isFinite(stat)) return { ...emptyBase, reasonCode: 'non_finite' };
    draws[iter] = stat;
  }

  draws.sort((a, b) => a - b);
  const ci95Low = linearPercentile(draws, 0.025);
  const ci95High = linearPercentile(draws, 0.975);
  if (!Number.isFinite(ci95Low) || !Number.isFinite(ci95High)) {
    return { ...emptyBase, reasonCode: 'non_finite' };
  }

  return {
    status: 'ok',
    reasonCode: 'ok',
    activeWeeks: blocks.length,
    tradeCount: totalCount,
    pointEstimate: totalSumR / totalCount,
    ci95Low,
    ci95High,
    passesCiLow: ci95Low > 0,
    seed,
    iterations,
  };
}

/**
 * Paired UTC weekly-block bootstrap CI95 sharing identical resampled week indices across groups A and B.
 */
export function bootstrapPairedWeeklyDiff(
  groupA: readonly BootstrapTradeInput[],
  groupB: readonly BootstrapTradeInput[],
  opts: {
    seed?: number;
    iterations?: number;
    minWeeks?: number;
  } = {}
): PairedBootstrapResult {
  const seed = opts.seed ?? 7;
  const iterations = opts.iterations ?? 2000;
  const minWeeks = opts.minWeeks ?? 8;

  const aggA = aggregateByWeek(groupA);
  const aggB = aggregateByWeek(groupB);
  const mapA = new Map(aggA.blocks.map((b) => [b.weekMs, b]));
  const mapB = new Map(aggB.blocks.map((b) => [b.weekMs, b]));

  const sharedWeeks = aggA.blocks
    .map((b) => b.weekMs)
    .filter((w) => mapB.has(w))
    .sort((a, b) => a - b);
  const excludedOnlyACount = aggA.blocks.filter((b) => !mapB.has(b.weekMs)).length;
  const excludedOnlyBCount = aggB.blocks.filter((b) => !mapA.has(b.weekMs)).length;

  const sumAAll = sharedWeeks.reduce((s, w) => s + mapA.get(w)!.sumR, 0);
  const cntAAll = sharedWeeks.reduce((s, w) => s + mapA.get(w)!.count, 0);
  const sumBAll = sharedWeeks.reduce((s, w) => s + mapB.get(w)!.sumR, 0);
  const cntBAll = sharedWeeks.reduce((s, w) => s + mapB.get(w)!.count, 0);
  const pointEstimate =
    cntAAll > 0 && cntBAll > 0 ? sumAAll / cntAAll - sumBAll / cntBAll : null;

  const emptyBase: PairedBootstrapResult = {
    status: 'insufficient',
    reasonCode: 'insufficient_weeks',
    activeWeeks: sharedWeeks.length,
    tradeCount: cntAAll + cntBAll,
    pointEstimate,
    ci95Low: null,
    ci95High: null,
    passesCiLow: false,
    seed,
    iterations,
    excludedOnlyACount,
    excludedOnlyBCount,
  };

  if (cntAAll === 0 || cntBAll === 0) return { ...emptyBase, reasonCode: 'no_valid_trades' };
  if (sharedWeeks.length < minWeeks) return { ...emptyBase, reasonCode: 'insufficient_weeks' };

  const rng = mulberry32(seed);
  const wCount = sharedWeeks.length;
  const draws: number[] = new Array(iterations);

  for (let iter = 0; iter < iterations; iter += 1) {
    let sA = 0;
    let cA = 0;
    let sB = 0;
    let cB = 0;
    for (let j = 0; j < wCount; j += 1) {
      const w = sharedWeeks[Math.floor(rng() * wCount)];
      const bA = mapA.get(w)!;
      const bB = mapB.get(w)!;
      sA += bA.sumR;
      cA += bA.count;
      sB += bB.sumR;
      cB += bB.count;
    }
    const diff = cA > 0 && cB > 0 ? sA / cA - sB / cB : Number.NaN;
    if (!Number.isFinite(diff)) return { ...emptyBase, reasonCode: 'non_finite' };
    draws[iter] = diff;
  }

  draws.sort((a, b) => a - b);
  const ci95Low = linearPercentile(draws, 0.025);
  const ci95High = linearPercentile(draws, 0.975);
  if (!Number.isFinite(ci95Low) || !Number.isFinite(ci95High)) {
    return { ...emptyBase, reasonCode: 'non_finite' };
  }

  return {
    status: 'ok',
    reasonCode: 'ok',
    activeWeeks: sharedWeeks.length,
    tradeCount: cntAAll + cntBAll,
    pointEstimate,
    ci95Low,
    ci95High,
    passesCiLow: ci95Low > 0,
    seed,
    iterations,
    excludedOnlyACount,
    excludedOnlyBCount,
  };
}

/**
 * Centered UTC weekly-block bootstrap one-sided p-value (`H0: mean(netR) <= 0`) per spec §5.3.
 * Uses 9,999 draws by default and returns `pValue = 1` whenever sample or variance is insufficient.
 */
export function bootstrapCenteredOneSidedP(
  trades: readonly BootstrapTradeInput[],
  opts: {
    seed?: number;
    iterations?: number;
    minTrades?: number;
    minWeeks?: number;
  } = {}
): CenteredPValueResult {
  const seed = opts.seed ?? 7;
  const iterations = opts.iterations ?? 9999;
  const minTrades = opts.minTrades ?? 12;
  const minWeeks = opts.minWeeks ?? 6;
  const { blocks, totalSumR, totalCount } = aggregateByWeek(trades);

  const emptyBase = {
    status: 'insufficient' as const,
    activeWeeks: blocks.length,
    tradeCount: totalCount,
    meanNetR: totalCount > 0 ? totalSumR / totalCount : null,
    pValue: 1,
    seed,
    iterations,
  };

  if (totalCount === 0) return { ...emptyBase, reasonCode: 'no_valid_trades' };
  if (totalCount < minTrades) return { ...emptyBase, reasonCode: 'insufficient_trades' };
  if (blocks.length < minWeeks) return { ...emptyBase, reasonCode: 'insufficient_weeks' };
  if (!hasWeeklyMeanVariance(blocks)) return { ...emptyBase, reasonCode: 'zero_variance' };

  const observedMean = totalSumR / totalCount;
  if (!Number.isFinite(observedMean)) return { ...emptyBase, reasonCode: 'non_finite' };

  // Center every week block around 0 under H0: sum(r_i - observedMean) = sumR - count * observedMean
  const centeredSums = blocks.map((b) => b.sumR - b.count * observedMean);
  const counts = blocks.map((b) => b.count);
  const wCount = blocks.length;
  const rng = mulberry32(seed);
  let geCount = 0;

  for (let iter = 0; iter < iterations; iter += 1) {
    let s = 0;
    let c = 0;
    for (let j = 0; j < wCount; j += 1) {
      const idx = Math.floor(rng() * wCount);
      s += centeredSums[idx];
      c += counts[idx];
    }
    const stat = c > 0 ? s / c : Number.NaN;
    if (!Number.isFinite(stat)) return { ...emptyBase, reasonCode: 'non_finite' };
    if (stat >= observedMean) geCount += 1;
  }

  return {
    status: 'ok',
    reasonCode: 'ok',
    activeWeeks: blocks.length,
    tradeCount: totalCount,
    meanNetR: observedMean,
    pValue: (1 + geCount) / (iterations + 1),
    seed,
    iterations,
  };
}
