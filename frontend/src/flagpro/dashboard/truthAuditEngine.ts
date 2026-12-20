import {
  ExitStrategyModel,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  tpLevelToR,
} from '../types';
import {
  classifyOutcome,
  computePortfolioSimulation,
  computeStagnationStats,
  DashboardMoneyConfig,
  EvaluatedMoneyTrade,
  EXIT_STRATEGY_MODELS,
  resolveEffectiveRForExitModel,
} from './analyticsEngine';
import { NodeGroupingMode, nodeGroupKeyOf, nodeTypeKeyOf } from './nodeTypeTable';

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const H4_PLUS_TAGS = new Set(['H4', 'D1', 'W1', '4h', '1D', '1W']);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

const r2 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 100) / 100;
const r3 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 1000) / 1000;

/**
 * Deterministic 95% confidence interval of mean R using weekly UTC block bootstrap.
 */
export function weeklyBlockBootstrapCi95(
  trades: Array<{ entryTimeMs: number; rVal: number }>,
  B = 300,
  seed = 7
): [number, number] {
  if (trades.length < 10) return [NaN, NaN];
  const weekMap = new Map<number, { sumR: number; count: number }>();
  for (let i = 0; i < trades.length; i++) {
    const tr = trades[i];
    if (!Number.isFinite(tr.rVal)) continue;
    const wk = Math.floor(tr.entryTimeMs / WEEK_MS);
    const cur = weekMap.get(wk);
    if (cur) {
      cur.sumR += tr.rVal;
      cur.count += 1;
    } else {
      weekMap.set(wk, { sumR: tr.rVal, count: 1 });
    }
  }
  const weeks = Array.from(weekMap.values());
  const wCount = weeks.length;
  if (wCount < 2) return [NaN, NaN];

  const rng = mulberry32(seed);
  const samples: number[] = new Array(B);
  for (let b = 0; b < B; b++) {
    let sumR = 0;
    let count = 0;
    for (let k = 0; k < wCount; k++) {
      const pick = weeks[Math.floor(rng() * wCount)];
      sumR += pick.sumR;
      count += pick.count;
    }
    samples[b] = count > 0 ? sumR / count : 0;
  }
  samples.sort((a, b) => a - b);
  return [r3(percentileSorted(samples, 0.025)), r3(percentileSorted(samples, 0.975))];
}

export interface PermutationNullItem {
  tfTag: string;
  zoneKey: string;
  rVal: number;
  isSecondHalf: boolean;
}

export interface PermutationNullResult {
  realPositiveCount: number;
  realBothHalvesCount: number;
  nullMeanPositive: number;
  nullMeanBothHalves: number;
  signalConfirmed: boolean;
  evaluatedZonesCount: number;
}

/**
 * Tests whether zone labels carry genuine predictive edge vs random within-timeframe shuffling.
 */
export function runPermutationNullCheck(
  items: PermutationNullItem[],
  minSliceTrades = 30,
  B = 150,
  seed = 13
): PermutationNullResult {
  const zoneIdMap = new Map<string, number>();
  const zoneIds = new Int32Array(items.length);
  const halfFlags = new Uint8Array(items.length);
  const rVals = new Float64Array(items.length);
  const tfGroups = new Map<string, number[]>();

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    let zId = zoneIdMap.get(it.zoneKey);
    if (zId === undefined) {
      zId = zoneIdMap.size;
      zoneIdMap.set(it.zoneKey, zId);
    }
    zoneIds[i] = zId;
    halfFlags[i] = it.isSecondHalf ? 1 : 0;
    rVals[i] = it.rVal;
    const grp = tfGroups.get(it.tfTag);
    if (grp) grp.push(i);
    else tfGroups.set(it.tfTag, [i]);
  }

  const zCount = zoneIdMap.size;
  const h1Count = new Int32Array(zCount);
  const h2Count = new Int32Array(zCount);
  const h1Sum = new Float64Array(zCount);
  const h2Sum = new Float64Array(zCount);

  const countFromValues = (vals: Float64Array): { pos: number; both: number; evalZones: number } => {
    h1Count.fill(0);
    h2Count.fill(0);
    h1Sum.fill(0);
    h2Sum.fill(0);
    for (let i = 0; i < items.length; i++) {
      const z = zoneIds[i];
      if (halfFlags[i] === 0) {
        h1Count[z] += 1;
        h1Sum[z] += vals[i];
      } else {
        h2Count[z] += 1;
        h2Sum[z] += vals[i];
      }
    }
    let pos = 0;
    let both = 0;
    let evalZones = 0;
    for (let z = 0; z < zCount; z++) {
      const tot = h1Count[z] + h2Count[z];
      if (tot < minSliceTrades) continue;
      evalZones++;
      if ((h1Sum[z] + h2Sum[z]) / tot > 0) pos++;
      if (h1Count[z] > 0 && h2Count[z] > 0 && h1Sum[z] / h1Count[z] > 0 && h2Sum[z] / h2Count[z] > 0) {
        both++;
      }
    }
    return { pos, both, evalZones };
  };

  const real = countFromValues(rVals);
  if (real.evalZones === 0 || B <= 0) {
    return {
      realPositiveCount: real.pos,
      realBothHalvesCount: real.both,
      nullMeanPositive: 0,
      nullMeanBothHalves: 0,
      signalConfirmed: false,
      evaluatedZonesCount: real.evalZones,
    };
  }

  const rng = mulberry32(seed);
  const shuffled = new Float64Array(rVals);
  const tfArrays = Array.from(tfGroups.values());
  let sumNullPos = 0;
  let sumNullBoth = 0;

  for (let b = 0; b < B; b++) {
    for (let g = 0; g < tfArrays.length; g++) {
      const idxs = tfArrays[g];
      for (let i = idxs.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const ai = idxs[i];
        const aj = idxs[j];
        const tmp = shuffled[ai];
        shuffled[ai] = shuffled[aj];
        shuffled[aj] = tmp;
      }
    }
    const perm = countFromValues(shuffled);
    sumNullPos += perm.pos;
    sumNullBoth += perm.both;
  }

  const nullMeanPositive = r2(sumNullPos / B);
  const nullMeanBothHalves = r2(sumNullBoth / B);
  const signalConfirmed =
    real.both > 0 && real.both > nullMeanBothHalves * 1.5 + 0.5;

  return {
    realPositiveCount: real.pos,
    realBothHalvesCount: real.both,
    nullMeanPositive,
    nullMeanBothHalves,
    signalConfirmed,
    evaluatedZonesCount: real.evalZones,
  };
}

export type TruthBaseFilterMode = 'all_intraday' | 'm5_m15_aligned_first_touch';

export interface SurvivorZoneRow {
  zoneKey: string;
  grouping: NodeGroupingMode;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  baseFilter: TruthBaseFilterMode;
  totalTrades: number;
  h1Trades: number;
  h2Trades: number;
  h1MeanR: number;
  h2MeanR: number;
  h1Pf: number;
  h2Pf: number;
  meanR: number;
  winRate: number;
  profitFactor: number;
  netMoney: number;
  maxDdPct: number;
  ci95: [number, number];
  positiveQuarters: number;
  activeMonths: number;
  profitableMonths: number;
  maxStagnationDays: number;
}

export interface TruthMatrixCellSummary {
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  baseFilter: TruthBaseFilterMode;
  totalTrades: number;
  overallMeanR: number;
  survivorCount: number;
}

export interface TruthMatrixScanParams {
  pool: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  minTimeMs?: number;
  maxTimeMs?: number;
  excludeH4Plus?: boolean;
  minHalfTrades?: number;
  exitModels?: ExitStrategyModel[];
  slModes?: StopLossMode[];
}

export interface TruthMatrixScanResult {
  survivors: SurvivorZoneRow[];
  cells: TruthMatrixCellSummary[];
  bestSlMode: StopLossMode;
  bestExitModel: ExitStrategyModel;
  minHalfTradesUsed: number;
  rangeFromMs: number;
  rangeToMs: number;
  filteredPoolCount: number;
}

function isH4PlusSetup(s: SimulatedTradeSetup): boolean {
  return H4_PLUS_TAGS.has(s.tfTag) || H4_PLUS_TAGS.has(s.tf);
}

function resolveRangeBounds(
  pool: SimulatedTradeSetup[],
  minTimeMs?: number,
  maxTimeMs?: number
): { fromMs: number; toMs: number } {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < pool.length; i++) {
    const t = pool[i].entryTimeMs;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  const fromMs =
    minTimeMs && minTimeMs > 0
      ? minTimeMs
      : Number.isFinite(lo)
      ? lo
      : 0;
  const toMs =
    maxTimeMs && maxTimeMs > 0
      ? maxTimeMs
      : Number.isFinite(hi)
      ? hi
      : fromMs;
  return { fromMs, toMs: Math.max(fromMs, toMs) };
}

/**
 * Scans all (slMode x exitModel) combinations across two base filters and two zone groupings
 * using typed-array accumulators for high speed, then runs money simulation + CI95 on survivors.
 */
export function scanAllModelsTruthMatrix(params: TruthMatrixScanParams): TruthMatrixScanResult {
  const excludeH4Plus = params.excludeH4Plus !== false;
  const basePool = excludeH4Plus
    ? params.pool.filter((s) => !isH4PlusSetup(s))
    : params.pool.slice();

  const { fromMs, toMs } = resolveRangeBounds(basePool, params.minTimeMs, params.maxTimeMs);
  const spanDays = Math.max(1, (toMs - fromMs) / DAY_MS);
  const minHalfTrades =
    params.minHalfTrades ??
    (spanDays >= 180 ? 15 : Math.max(4, Math.round((spanDays / 180) * 15)));

  const slModes = params.slModes ?? STOP_LOSS_MODES_ORDER;
  const exitModels =
    params.exitModels ?? EXIT_STRATEGY_MODELS.map((m) => m.model);

  const defaultSl: StopLossMode =
    params.moneyCfg.slModeOverride ?? 'atr_buffer';
  const defaultExit: ExitStrategyModel = params.moneyCfg.exitModel;

  if (basePool.length === 0) {
    return {
      survivors: [],
      cells: [],
      bestSlMode: defaultSl,
      bestExitModel: defaultExit,
      minHalfTradesUsed: minHalfTrades,
      rangeFromMs: fromMs,
      rangeToMs: toMs,
      filteredPoolCount: 0,
    };
  }

  // Sort chronologically once so first-touch-of-day ordinal is deterministic
  const sortedPool = basePool
    .slice()
    .sort((a, b) => a.entryTimeMs - b.entryTimeMs || (a.id ?? '').localeCompare(b.id ?? ''));

  const n = sortedPool.length;
  const midMs = fromMs + (toMs - fromMs) / 2;
  const qSpan = Math.max(1, (toMs - fromMs) / 4);

  const isSecondHalf = new Uint8Array(n);
  const quarterIdx = new Uint8Array(n);
  const isM5M15AlignedFirst = new Uint8Array(n);

  const exactKeys: string[] = [];
  const exactMap = new Map<string, number>();
  const exactIds = new Int32Array(n);

  const famKeys: string[] = [];
  const famMap = new Map<string, number>();
  const famIds = new Int32Array(n);

  const seenDayNode = new Set<string>();

  for (let i = 0; i < n; i++) {
    const s = sortedPool[i];
    isSecondHalf[i] = s.entryTimeMs >= midMs ? 1 : 0;
    const q = Math.min(3, Math.max(0, Math.floor((s.entryTimeMs - fromMs) / qSpan)));
    quarterIdx[i] = q;

    const exKey = nodeTypeKeyOf(s);
    let eId = exactMap.get(exKey);
    if (eId === undefined) {
      eId = exactKeys.length;
      exactKeys.push(exKey);
      exactMap.set(exKey, eId);
    }
    exactIds[i] = eId;

    const fKey = nodeGroupKeyOf(s, 'tf_role_family');
    let fId = famMap.get(fKey);
    if (fId === undefined) {
      fId = famKeys.length;
      famKeys.push(fKey);
      famMap.set(fKey, fId);
    }
    famIds[i] = fId;

    const dayBucket = Math.floor(s.entryTimeMs / DAY_MS);
    const touchKey = `${exKey}|${dayBucket}`;
    const firstTouch = !seenDayNode.has(touchKey);
    if (firstTouch) seenDayNode.add(touchKey);

    const aligned = s.passport?.mtfAlignment === 'aligned';
    const m5m15 = s.tfTag === 'M5' || s.tfTag === 'M15';
    isM5M15AlignedFirst[i] = firstTouch && aligned && m5m15 ? 1 : 0;
  }

  const maxZ = Math.max(exactKeys.length, famKeys.length);
  const h1N = new Int32Array(maxZ);
  const h2N = new Int32Array(maxZ);
  const h1Sum = new Float64Array(maxZ);
  const h2Sum = new Float64Array(maxZ);
  const h1Gp = new Float64Array(maxZ);
  const h1Gl = new Float64Array(maxZ);
  const h2Gp = new Float64Array(maxZ);
  const h2Gl = new Float64Array(maxZ);
  const qSum = new Float64Array(maxZ * 4);
  const qCnt = new Int32Array(maxZ * 4);

  const tradeClosed = new Uint8Array(n);
  const tradeR = new Float64Array(n);

  const survivors: SurvivorZoneRow[] = [];
  const cells: TruthMatrixCellSummary[] = [];
  const baseFilters: TruthBaseFilterMode[] = ['all_intraday', 'm5_m15_aligned_first_touch'];
  const groupings: Array<{ mode: NodeGroupingMode; keys: string[]; ids: Int32Array }> = [
    { mode: 'tf_role_family', keys: famKeys, ids: famIds },
    { mode: 'exact', keys: exactKeys, ids: exactIds },
  ];

  const minStopPips = Math.max(0, params.moneyCfg.minStopPips ?? 0);

  for (let smIdx = 0; smIdx < slModes.length; smIdx++) {
    const slMode = slModes[smIdx];
    for (let emIdx = 0; emIdx < exitModels.length; emIdx++) {
      const exitModel = exitModels[emIdx];

      for (let i = 0; i < n; i++) {
        const s = sortedPool[i];
        const modeRes = s.slModes?.[slMode];
        const rawStopPips = (modeRes ? modeRes.riskPips : s.riskPips) ?? 0;
        if (minStopPips > 0 && rawStopPips > 0 && rawStopPips < minStopPips) {
          tradeClosed[i] = 0;
          tradeR[i] = 0;
          continue;
        }
        const resolved = resolveEffectiveRForExitModel(s, exitModel, slMode);
        if (!resolved.effectiveIsClosed) {
          tradeClosed[i] = 0;
          tradeR[i] = 0;
        } else {
          tradeClosed[i] = 1;
          tradeR[i] = resolved.effectiveR;
        }
      }

      for (let bfIdx = 0; bfIdx < baseFilters.length; bfIdx++) {
        const baseFilter = baseFilters[bfIdx];
        let cellCount = 0;
        let cellSumR = 0;
        let cellSurvivors = 0;

        for (let gIdx = 0; gIdx < groupings.length; gIdx++) {
          const grp = groupings[gIdx];
          const zCount = grp.keys.length;
          h1N.fill(0, 0, zCount);
          h2N.fill(0, 0, zCount);
          h1Sum.fill(0, 0, zCount);
          h2Sum.fill(0, 0, zCount);
          h1Gp.fill(0, 0, zCount);
          h1Gl.fill(0, 0, zCount);
          h2Gp.fill(0, 0, zCount);
          h2Gl.fill(0, 0, zCount);
          qSum.fill(0, 0, zCount * 4);
          qCnt.fill(0, 0, zCount * 4);

          for (let i = 0; i < n; i++) {
            if (tradeClosed[i] === 0) continue;
            if (baseFilter === 'm5_m15_aligned_first_touch' && isM5M15AlignedFirst[i] === 0) {
              continue;
            }
            const r = tradeR[i];
            if (gIdx === 0) {
              cellCount++;
              cellSumR += r;
            }
            const z = grp.ids[i];
            if (isSecondHalf[i] === 0) {
              h1N[z] += 1;
              h1Sum[z] += r;
              if (r >= 0) h1Gp[z] += r;
              else h1Gl[z] += -r;
            } else {
              h2N[z] += 1;
              h2Sum[z] += r;
              if (r >= 0) h2Gp[z] += r;
              else h2Gl[z] += -r;
            }
            const qBase = z * 4 + quarterIdx[i];
            qCnt[qBase] += 1;
            qSum[qBase] += r;
          }

          for (let z = 0; z < zCount; z++) {
            if (h1N[z] < minHalfTrades || h2N[z] < minHalfTrades) continue;
            const h1MeanR = h1Sum[z] / h1N[z];
            const h2MeanR = h2Sum[z] / h2N[z];
            if (h1MeanR <= 0 || h2MeanR <= 0) continue;
            const h1Pf = h1Gl[z] > 0 ? h1Gp[z] / h1Gl[z] : h1Gp[z] > 0 ? 99.9 : 0;
            if (h1Pf < 1.05) continue;

            // Stage 2: run real portfolio simulation + weekly bootstrap CI95 + stagnation for survivor
            const zoneSetups: SimulatedTradeSetup[] = [];
            const ciItems: Array<{ entryTimeMs: number; rVal: number }> = [];
            for (let i = 0; i < n; i++) {
              if (tradeClosed[i] === 0) continue;
              if (baseFilter === 'm5_m15_aligned_first_touch' && isM5M15AlignedFirst[i] === 0) {
                continue;
              }
              if (grp.ids[i] !== z) continue;
              zoneSetups.push(sortedPool[i]);
              ciItems.push({ entryTimeMs: sortedPool[i].entryTimeMs, rVal: tradeR[i] });
            }

            const sim = computePortfolioSimulation(
              zoneSetups,
              {
                ...params.moneyCfg,
                slModeOverride: slMode,
                exitModel,
                zoneFilter: null,
                usePerRuleModels: false,
              },
              { kpisOnly: true, collectTrades: true }
            );

            const stag = computeStagnationStats(sim.evaluatedTrades, fromMs, toMs);
            const ci95 = weeklyBlockBootstrapCi95(ciItems);
            const h2Pf = h2Gl[z] > 0 ? h2Gp[z] / h2Gl[z] : h2Gp[z] > 0 ? 99.9 : 0;

            let posQ = 0;
            for (let q = 0; q < 4; q++) {
              const qb = z * 4 + q;
              if (qCnt[qb] > 0 && qSum[qb] > 0) posQ++;
            }

            cellSurvivors++;
            survivors.push({
              zoneKey: grp.keys[z],
              grouping: grp.mode,
              slMode,
              exitModel,
              baseFilter,
              totalTrades: h1N[z] + h2N[z],
              h1Trades: h1N[z],
              h2Trades: h2N[z],
              h1MeanR: r3(h1MeanR),
              h2MeanR: r3(h2MeanR),
              h1Pf: r2(h1Pf),
              h2Pf: r2(h2Pf),
              meanR: r3((h1Sum[z] + h2Sum[z]) / (h1N[z] + h2N[z])),
              winRate: sim.kpis.winRate,
              profitFactor: sim.kpis.profitFactor,
              netMoney: sim.kpis.netProfit,
              maxDdPct: sim.kpis.maxEquityDdPct,
              ci95,
              positiveQuarters: posQ,
              activeMonths: stag.activeMonths,
              profitableMonths: stag.profitableMonths,
              maxStagnationDays: stag.maxStagnationDays,
            });
          }
        }

        cells.push({
          slMode,
          exitModel,
          baseFilter,
          totalTrades: cellCount,
          overallMeanR: cellCount > 0 ? r3(cellSumR / cellCount) : 0,
          survivorCount: cellSurvivors,
        });
      }
    }
  }

  survivors.sort((a, b) => {
    const aCiPos = Number.isFinite(a.ci95[0]) && a.ci95[0] > 0 ? 1 : 0;
    const bCiPos = Number.isFinite(b.ci95[0]) && b.ci95[0] > 0 ? 1 : 0;
    if (aCiPos !== bCiPos) return bCiPos - aCiPos;
    const aMinH = Math.min(a.h1MeanR, a.h2MeanR);
    const bMinH = Math.min(b.h1MeanR, b.h2MeanR);
    if (Math.abs(aMinH - bMinH) > 1e-4) return bMinH - aMinH;
    return b.netMoney - a.netMoney || b.totalTrades - a.totalTrades;
  });

  const bestCell = cells
    .slice()
    .sort((a, b) => b.survivorCount - a.survivorCount || b.overallMeanR - a.overallMeanR)[0];

  return {
    survivors,
    cells,
    bestSlMode: survivors[0]?.slMode ?? bestCell?.slMode ?? defaultSl,
    bestExitModel: survivors[0]?.exitModel ?? bestCell?.exitModel ?? defaultExit,
    minHalfTradesUsed: minHalfTrades,
    rangeFromMs: fromMs,
    rangeToMs: toMs,
    filteredPoolCount: sortedPool.length,
  };
}

export interface SlicePerfSummary {
  trades: number;
  wins: number;
  winRate: number;
  meanR: number;
  profitFactor: number;
}

export interface MonthlySideBiasRow {
  monthKey: string;
  buyTrades: number;
  buyMeanR: number;
  buyNetR: number;
  sellTrades: number;
  sellMeanR: number;
  sellNetR: number;
}

export interface ForensicDiagnosticsResult {
  mfeGiveback: {
    reached2RCount: number;
    chokedToSmallCount: number;
    chokedPct: number;
    losersVisitedHalfRCount: number;
    losersTotalCount: number;
  };
  reEntryDecay: {
    firstTouch: SlicePerfSummary;
    reEntryAfterLoss: SlicePerfSummary;
    allReEntries: SlicePerfSummary;
  };
  alignmentAndParentTrap: {
    aligned: SlicePerfSummary;
    counter: SlicePerfSummary;
    standalone: SlicePerfSummary;
    maxW1D1HalfSharePct: number;
    oldParentTrapWarning: boolean;
    trapDetailFa: string;
  };
  monthlySideBias: MonthlySideBiasRow[];
}

function summarizeRSlice(rList: number[]): SlicePerfSummary {
  if (rList.length === 0) {
    return { trades: 0, wins: 0, winRate: 0, meanR: 0, profitFactor: 0 };
  }
  let wins = 0;
  let sumR = 0;
  let gp = 0;
  let gl = 0;
  for (let i = 0; i < rList.length; i++) {
    const r = rList[i];
    sumR += r;
    if (r > 0) {
      wins++;
      gp += r;
    } else if (r < 0) {
      gl += -r;
    }
  }
  return {
    trades: rList.length,
    wins,
    winRate: Number(((wins / rList.length) * 100).toFixed(1)),
    meanR: r3(sumR / rList.length),
    profitFactor: gl > 0 ? r2(gp / gl) : gp > 0 ? 99.9 : 0,
  };
}

function hasW1D1Parent(s: SimulatedTradeSetup): boolean {
  const parents = s.passport?.fractalParents;
  if (parents && parents.length > 0) {
    for (let i = 0; i < parents.length; i++) {
      const tf = parents[i].tfTag;
      if (tf === 'W1' || tf === 'D1' || tf === '1W' || tf === '1D') return true;
    }
  }
  return s.originSourceTfTag === 'W1' || s.originSourceTfTag === 'D1';
}

export function buildForensicDiagnostics(params: {
  pool: SimulatedTradeSetup[];
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  minTimeMs?: number;
  maxTimeMs?: number;
  excludeH4Plus?: boolean;
}): ForensicDiagnosticsResult {
  const excludeH4Plus = params.excludeH4Plus !== false;
  const sorted = (excludeH4Plus ? params.pool.filter((s) => !isH4PlusSetup(s)) : params.pool.slice()).sort(
    (a, b) => a.entryTimeMs - b.entryTimeMs || (a.id ?? '').localeCompare(b.id ?? '')
  );

  const { fromMs, toMs } = resolveRangeBounds(sorted, params.minTimeMs, params.maxTimeMs);
  const midMs = fromMs + (toMs - fromMs) / 2;

  let reached2RCount = 0;
  let chokedToSmallCount = 0;
  let losersVisitedHalfRCount = 0;
  let losersTotalCount = 0;

  const firstR: number[] = [];
  const reAfterLossR: number[] = [];
  const allReR: number[] = [];

  const alignedR: number[] = [];
  const counterR: number[] = [];
  const standaloneR: number[] = [];

  let h1Total = 0;
  let h1W1D1 = 0;
  let h2Total = 0;
  let h2W1D1 = 0;

  const monthMap = new Map<
    string,
    { buyN: number; buySum: number; sellN: number; sellSum: number }
  >();
  const dayNodeHistory = new Map<string, { hadEntry: boolean; hadLoss: boolean }>();

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const resolved = resolveEffectiveRForExitModel(s, params.exitModel, params.slMode);
    if (!resolved.effectiveIsClosed) continue;

    const r = resolved.effectiveR;
    const modeRes = s.slModes?.[params.slMode];
    const rawHit = modeRes ? modeRes.hitTP : s.hitTP ?? 0;
    const mfeR = Math.max(0, modeRes?.mfeR ?? s.mfeR ?? tpLevelToR(rawHit));

    if (mfeR >= 2) {
      reached2RCount++;
      if (r <= 0.35) chokedToSmallCount++;
    }
    if (r < 0) {
      losersTotalCount++;
      if (mfeR >= 0.5) losersVisitedHalfRCount++;
    }

    const dayNodeKey = `${nodeTypeKeyOf(s)}|${Math.floor(s.entryTimeMs / DAY_MS)}`;
    const hist = dayNodeHistory.get(dayNodeKey);
    if (!hist) {
      firstR.push(r);
      dayNodeHistory.set(dayNodeKey, { hadEntry: true, hadLoss: r < 0 });
    } else {
      allReR.push(r);
      if (hist.hadLoss) reAfterLossR.push(r);
      if (r < 0) hist.hadLoss = true;
    }

    const align = s.passport?.mtfAlignment ?? 'standalone';
    if (align === 'aligned') alignedR.push(r);
    else if (align === 'counter') counterR.push(r);
    else standaloneR.push(r);

    const w1d1 = hasW1D1Parent(s);
    if (s.entryTimeMs < midMs) {
      h1Total++;
      if (w1d1) h1W1D1++;
    } else {
      h2Total++;
      if (w1d1) h2W1D1++;
    }

    const d = new Date(s.entryTimeMs);
    const mKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const mb = monthMap.get(mKey) ?? { buyN: 0, buySum: 0, sellN: 0, sellSum: 0 };
    if (s.isBuy) {
      mb.buyN += 1;
      mb.buySum += r;
    } else {
      mb.sellN += 1;
      mb.sellSum += r;
    }
    monthMap.set(mKey, mb);
  }

  const h1Share = h1Total > 0 ? (h1W1D1 / h1Total) * 100 : 0;
  const h2Share = h2Total > 0 ? (h2W1D1 / h2Total) * 100 : 0;
  const maxW1D1HalfSharePct = Number(Math.max(h1Share, h2Share).toFixed(1));
  const oldParentTrapWarning = maxW1D1HalfSharePct > 40;
  const trapDetailFa = oldParentTrapWarning
    ? `هشدار تلهٔ باکس پیر: ${maxW1D1HalfSharePct}% معاملات در یکی از دو نیمهٔ سال داخل باکس مادر W1/D1 گیر کرده‌اند.`
    : `توزیع باکس مادر W1/D1 متعادل است (حداکثر ${maxW1D1HalfSharePct}% در هر نیمه).`;

  const monthlySideBias: MonthlySideBiasRow[] = Array.from(monthMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([monthKey, m]) => ({
      monthKey,
      buyTrades: m.buyN,
      buyMeanR: m.buyN > 0 ? r3(m.buySum / m.buyN) : 0,
      buyNetR: r2(m.buySum),
      sellTrades: m.sellN,
      sellMeanR: m.sellN > 0 ? r3(m.sellSum / m.sellN) : 0,
      sellNetR: r2(m.sellSum),
    }));

  return {
    mfeGiveback: {
      reached2RCount,
      chokedToSmallCount,
      chokedPct: reached2RCount > 0 ? Number(((chokedToSmallCount / reached2RCount) * 100).toFixed(1)) : 0,
      losersVisitedHalfRCount,
      losersTotalCount,
    },
    reEntryDecay: {
      firstTouch: summarizeRSlice(firstR),
      reEntryAfterLoss: summarizeRSlice(reAfterLossR),
      allReEntries: summarizeRSlice(allReR),
    },
    alignmentAndParentTrap: {
      aligned: summarizeRSlice(alignedR),
      counter: summarizeRSlice(counterR),
      standalone: summarizeRSlice(standaloneR),
      maxW1D1HalfSharePct,
      oldParentTrapWarning,
      trapDetailFa,
    },
    monthlySideBias,
  };
}

export type TruthAuditVerdict = 'confirmed_edge' | 'marginal_regime_dependent' | 'no_stat_edge';

export interface FullTruthAuditResult {
  matrix: TruthMatrixScanResult;
  permCheck: PermutationNullResult;
  forensics: ForensicDiagnosticsResult;
  verdict: TruthAuditVerdict;
  verdictSummaryFa: string[];
}

export function runFullTruthAudit(params: TruthMatrixScanParams): FullTruthAuditResult {
  const matrix = scanAllModelsTruthMatrix(params);
  const slMode = matrix.bestSlMode;
  const exitModel = matrix.bestExitModel;
  const excludeH4Plus = params.excludeH4Plus !== false;
  const filteredPool = excludeH4Plus
    ? params.pool.filter((s) => !isH4PlusSetup(s))
    : params.pool;

  const midMs = matrix.rangeFromMs + (matrix.rangeToMs - matrix.rangeFromMs) / 2;
  const permItems: PermutationNullItem[] = [];
  for (let i = 0; i < filteredPool.length; i++) {
    const s = filteredPool[i];
    const res = resolveEffectiveRForExitModel(s, exitModel, slMode);
    if (!res.effectiveIsClosed) continue;
    permItems.push({
      tfTag: s.tfTag,
      zoneKey: nodeGroupKeyOf(s, 'tf_role_family'),
      rVal: res.effectiveR,
      isSecondHalf: s.entryTimeMs >= midMs,
    });
  }

  const permCheck = runPermutationNullCheck(
    permItems,
    Math.max(10, matrix.minHalfTradesUsed * 2)
  );
  const forensics = buildForensicDiagnostics({
    pool: filteredPool,
    slMode,
    exitModel,
    minTimeMs: matrix.rangeFromMs,
    maxTimeMs: matrix.rangeToMs,
    excludeH4Plus: false,
  });

  const ciPositiveSurvivors = matrix.survivors.filter(
    (s) => Number.isFinite(s.ci95[0]) && s.ci95[0] > 0
  );
  const permPassedOrSingle =
    permCheck.evaluatedZonesCount < 2 || permCheck.signalConfirmed;

  let verdict: TruthAuditVerdict = 'no_stat_edge';
  if (ciPositiveSurvivors.length > 0 && permPassedOrSingle) {
    verdict = 'confirmed_edge';
  } else if (matrix.survivors.length > 0) {
    verdict = 'marginal_regime_dependent';
  }

  const summary: string[] = [];
  if (verdict === 'confirmed_edge') {
    summary.push(
      `${ciPositiveSurvivors.length} ترکیب ناحیه و مدل خروج از هر ۳ سد نیمهٔ اول/دوم، بازهٔ اطمینان ۹۵٪ و آزمون ضدشانس عبور کردند.`
    );
  } else if (verdict === 'marginal_regime_dependent') {
    summary.push(
      `${matrix.survivors.length} ترکیب در هر دو نیمهٔ سال مثبت ماندند، اما بازهٔ اطمینان ۹۵٪ یا آزمون ضدشانس هنوز قطعی نیست.`
    );
  } else {
    summary.push(
      'در این بک‌تست هیچ ناحیه‌ای با اطمینان ۹۵٪ در هر دو نیمهٔ سال سودده نماند — مقصرهای اصلی در پایین مشخص شده‌اند.'
    );
  }

  if (forensics.mfeGiveback.chokedPct >= 30 && forensics.mfeGiveback.reached2RCount >= 5) {
    summary.push(
      `خفه‌شدن سود: ${forensics.mfeGiveback.chokedToSmallCount} از ${forensics.mfeGiveback.reached2RCount} معاملهٔ +2R در نهایت زیر +0.35R بسته شدند (${forensics.mfeGiveback.chokedPct}%).`
    );
  }
  if (
    forensics.reEntryDecay.reEntryAfterLoss.trades >= 5 &&
    forensics.reEntryDecay.reEntryAfterLoss.meanR < forensics.reEntryDecay.firstTouch.meanR
  ) {
    summary.push(
      `تلهٔ ورود مجدد: میانگین R ورود اول ${forensics.reEntryDecay.firstTouch.meanR} در برابر ورود مجدد بعد از استاپ ${forensics.reEntryDecay.reEntryAfterLoss.meanR}.`
    );
  }
  if (forensics.alignmentAndParentTrap.oldParentTrapWarning) {
    summary.push(forensics.alignmentAndParentTrap.trapDetailFa);
  }

  return {
    matrix,
    permCheck,
    forensics,
    verdict,
    verdictSummaryFa: summary,
  };
}

export interface ZoneInspectionBucketRow {
  key: string;
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  meanR: number;
  profitFactor: number;
  netMoney: number;
  lowSample: boolean;
}

export interface ZoneInspectionReport {
  zoneKey: string;
  grouping: NodeGroupingMode;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  overall: ZoneInspectionBucketRow & { openTrades: number; maxDdPct: number; ci95: [number, number] };
  half1: ZoneInspectionBucketRow;
  half2: ZoneInspectionBucketRow;
  alignments: ZoneInspectionBucketRow[];
  parentTfs: ZoneInspectionBucketRow[];
  sessions: ZoneInspectionBucketRow[];
  slBuckets: ZoneInspectionBucketRow[];
  months: ZoneInspectionBucketRow[];
  exitReasons: Array<{ reason: string; trades: number; pct: number; netMoney: number }>;
}

export interface InspectSingleZoneParams {
  pool: SimulatedTradeSetup[];
  zoneKey: string;
  grouping: NodeGroupingMode;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  moneyCfg: DashboardMoneyConfig;
  minTimeMs?: number;
  maxTimeMs?: number;
  excludeH4Plus?: boolean;
}

function buildBucketRow(key: string, label: string, list: EvaluatedMoneyTrade[]): ZoneInspectionBucketRow {
  let wins = 0;
  let losses = 0;
  let sumR = 0;
  let netMoney = 0;
  let gp = 0;
  let gl = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const oc = classifyOutcome(t.netMoney, t.effectiveR);
    if (oc === 'win') wins++;
    else if (oc === 'loss') losses++;
    sumR += t.effectiveR;
    netMoney += t.netMoney;
    if (t.netMoney >= 0) gp += t.netMoney;
    else gl += Math.abs(t.netMoney);
  }
  const decided = wins + losses;
  const trades = list.length;
  return {
    key,
    label,
    trades,
    wins,
    losses,
    winRate: decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0,
    meanR: trades > 0 ? r3(sumR / trades) : 0,
    profitFactor: gl > 0 ? r2(gp / gl) : gp > 0 ? 99.9 : 0,
    netMoney: r2(netMoney),
    lowSample: trades < 15,
  };
}

function resolveHighestParentTfLabel(s: SimulatedTradeSetup): string {
  const parents = s.passport?.fractalParents;
  if (parents && parents.length > 0) {
    const priority = ['W1', 'D1', 'H4', 'H1', 'M15', 'M5', '1W', '1D', '4h', '1h', '15m', '5m'];
    for (let p = 0; p < priority.length; p++) {
      const hit = parents.find((x) => x.tfTag === priority[p] || x.tf === priority[p]);
      if (hit) return hit.tfTag;
    }
    return parents[0].tfTag;
  }
  return s.originSourceTfTag || 'بدون مادر';
}

/**
 * Full single-zone forensic breakdown (H1/H2, CI95, alignment, parent TF, 4 UTC sessions,
 * 3 SL distance tiers, monthly table, and exit reasons) without hiding <15 trade rows.
 */
export function inspectSingleZone(params: InspectSingleZoneParams): ZoneInspectionReport {
  const excludeH4Plus = params.excludeH4Plus !== false;
  const matching = params.pool.filter((s) => {
    if (excludeH4Plus && isH4PlusSetup(s)) return false;
    return (
      nodeGroupKeyOf(s, params.grouping) === params.zoneKey ||
      nodeTypeKeyOf(s) === params.zoneKey
    );
  });

  const sim = computePortfolioSimulation(
    matching,
    {
      ...params.moneyCfg,
      slModeOverride: params.slMode,
      exitModel: params.exitModel,
      zoneFilter: null,
      usePerRuleModels: false,
    },
    { collectTrades: true }
  );

  const closed = sim.evaluatedTrades.filter((t) => t.isClosed !== false);
  const { fromMs, toMs } = resolveRangeBounds(
    closed.map((t) => t.setup),
    params.minTimeMs,
    params.maxTimeMs
  );
  const midMs = fromMs + (toMs - fromMs) / 2;

  const ci95 = weeklyBlockBootstrapCi95(
    closed.map((t) => ({ entryTimeMs: t.setup.entryTimeMs, rVal: t.effectiveR }))
  );

  const overallBase = buildBucketRow('overall', 'کل دوره', closed);
  const overall = {
    ...overallBase,
    openTrades: sim.kpis.openTrades,
    maxDdPct: sim.kpis.maxEquityDdPct,
    ci95,
  };

  const h1List: EvaluatedMoneyTrade[] = [];
  const h2List: EvaluatedMoneyTrade[] = [];
  const alignGroups = new Map<string, EvaluatedMoneyTrade[]>();
  const parentGroups = new Map<string, EvaluatedMoneyTrade[]>();
  const sessionGroups = new Map<string, EvaluatedMoneyTrade[]>([
    ['0_asia', []],
    ['1_london', []],
    ['2_ny', []],
    ['3_night', []],
  ]);
  const monthGroups = new Map<string, EvaluatedMoneyTrade[]>();
  const reasonMap = new Map<string, { trades: number; netMoney: number }>();

  for (let i = 0; i < closed.length; i++) {
    const t = closed[i];
    if (t.setup.entryTimeMs < midMs) h1List.push(t);
    else h2List.push(t);

    const align = t.setup.passport?.mtfAlignment ?? 'standalone';
    const aArr = alignGroups.get(align);
    if (aArr) aArr.push(t);
    else alignGroups.set(align, [t]);

    const pTf = resolveHighestParentTfLabel(t.setup);
    const pArr = parentGroups.get(pTf);
    if (pArr) pArr.push(t);
    else parentGroups.set(pTf, [t]);

    const h = new Date(t.setup.entryTimeMs).getUTCHours();
    const sKey = h < 8 ? '0_asia' : h < 13 ? '1_london' : h < 17 ? '2_ny' : '3_night';
    sessionGroups.get(sKey)!.push(t);

    const d = new Date(t.setup.entryTimeMs);
    const mKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const mArr = monthGroups.get(mKey);
    if (mArr) mArr.push(t);
    else monthGroups.set(mKey, [t]);

    const reason = t.resolvedExitReason || t.outcomeLabel || 'نامشخص';
    const rCur = reasonMap.get(reason) ?? { trades: 0, netMoney: 0 };
    rCur.trades += 1;
    rCur.netMoney += t.netMoney;
    reasonMap.set(reason, rCur);
  }

  const alignLabels: Record<string, string> = {
    aligned: 'هم‌جهت با مادر',
    counter: 'خلاف جهت با مادر',
    mixed: 'ترکیبی (چند تایم)',
    standalone: 'مستقل (بدون مادر)',
  };
  const alignments = ['aligned', 'counter', 'mixed', 'standalone']
    .filter((k) => (alignGroups.get(k)?.length ?? 0) > 0)
    .map((k) => buildBucketRow(k, alignLabels[k] ?? k, alignGroups.get(k)!));

  const parentOrder = ['M5', 'M15', 'H1', 'H4', 'D1', 'W1', 'بدون مادر'];
  const parentTfs = Array.from(parentGroups.entries())
    .sort(([a], [b]) => {
      const ia = parentOrder.indexOf(a);
      const ib = parentOrder.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
    })
    .map(([k, list]) => buildBucketRow(k, k, list));

  const sessionLabels: Record<string, string> = {
    '0_asia': 'آسیا (۰ تا ۸ UTC)',
    '1_london': 'لندن (۸ تا ۱۳ UTC)',
    '2_ny': 'نیویورک (۱۳ تا ۱۷ UTC)',
    '3_night': 'شب (۱۷ تا ۲۴ UTC)',
  };
  const sessions = ['0_asia', '1_london', '2_ny', '3_night'].map((k) =>
    buildBucketRow(k, sessionLabels[k], sessionGroups.get(k)!)
  );

  // 3 equal SL-distance tiers
  const slSorted = closed.slice().sort((a, b) => a.riskPips - b.riskPips);
  const c1 = Math.floor(slSorted.length / 3);
  const c2 = Math.floor((2 * slSorted.length) / 3);
  const slTierLists = [
    { key: 'small', label: 'استاپ کوچک', items: slSorted.slice(0, c1) },
    { key: 'medium', label: 'استاپ متوسط', items: slSorted.slice(c1, c2) },
    { key: 'large', label: 'استاپ بزرگ', items: slSorted.slice(c2) },
  ];
  const slBuckets = slTierLists.map((tier) => {
    const lo = tier.items[0]?.riskPips;
    const hi = tier.items[tier.items.length - 1]?.riskPips;
    const rangeTag =
      lo != null && hi != null ? ` (${lo.toFixed(0)}..${hi.toFixed(0)} pip)` : '';
    return buildBucketRow(tier.key, `${tier.label}${rangeTag}`, tier.items);
  });

  const months = Array.from(monthGroups.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([mKey, list]) => buildBucketRow(mKey, mKey, list));

  const exitReasons = Array.from(reasonMap.entries())
    .sort((a, b) => b[1].trades - a[1].trades)
    .map(([reason, info]) => ({
      reason,
      trades: info.trades,
      pct: closed.length > 0 ? Number(((info.trades / closed.length) * 100).toFixed(1)) : 0,
      netMoney: r2(info.netMoney),
    }));

  return {
    zoneKey: params.zoneKey,
    grouping: params.grouping,
    slMode: params.slMode,
    exitModel: params.exitModel,
    overall,
    half1: buildBucketRow('half1', 'نیمهٔ اول (H1)', h1List),
    half2: buildBucketRow('half2', 'نیمهٔ دوم (H2)', h2List),
    alignments,
    parentTfs,
    sessions,
    slBuckets,
    months,
    exitReasons,
  };
}
