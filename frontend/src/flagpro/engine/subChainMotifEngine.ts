import {
  CoreNodeRole,
  ExitStrategyModel,
  FlagBoxItem,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  SubChainMotifSpec,
  SubChainParentConstraint,
  ZoneFilterRule,
} from '../types';
import {
  computePortfolioSimulation,
  DashboardMoneyConfig,
  EXIT_STRATEGY_MODELS,
} from '../dashboard/analyticsEngine';
import { NodeGroupingMode, nodeGroupKeyOf, nodeTypeKeyOf } from '../dashboard/nodeTypeTable';
import { weeklyBlockBootstrapCi95 } from '../dashboard/truthAuditEngine';
import { resolveEffectiveRForExitModel } from './exitModelEvaluator';

export interface RecurringSubChainHit {
  id: string;
  baseZoneKey: string;
  baseGrouping: NodeGroupingMode;
  baseRoleFamily: string;
  motif: SubChainMotifSpec;
  labelFa: string;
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
  reactionPlus1RPct: number;
  baseMeanR: number;
  baseReactionPlus1RPct: number;
  upliftMeanR: number;
  upliftReactionPct: number;
  ci95: [number, number];
  bestSlMode: StopLossMode;
  bestExitModel: ExitStrategyModel;
  matchedTradeIds: string[];
  rule: ZoneFilterRule;
}

const r2 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 100) / 100;
const r1 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 10) / 10;

const KNOWN_ROLE_KEYWORDS = ['Origin', 'LS', 'RS', 'DP', 'Swap', 'Mouth', 'Flag'] as const;

function extractRoleKeyword(roleStr: string): string | undefined {
  for (const kw of KNOWN_ROLE_KEYWORDS) {
    if (roleStr.includes(kw)) return kw;
  }
  return undefined;
}

function getTargetAncestry(target: SimulatedTradeSetup | FlagBoxItem) {
  const id = target.identity;
  const passport = target.passport;
  const fractalParents = passport?.fractalParents ?? [];
  const anchorIpLabel = passport?.anchorIp?.tfLabel ?? '';
  const originTf =
    ('originSourceTfTag' in target ? target.originSourceTfTag : '') || id?.originRefTfTag || '';
  const swapGen = id?.swapGeneration ?? 0;
  const swapSourceRole =
    id?.swapSourceRole || ('swapSourceRole' in target ? target.swapSourceRole : '') || '';
  const mouthParentTfTag =
    id?.mouthParentTfTag ||
    ('mouthLinks' in target && target.mouthLinks && target.mouthLinks.length > 0
      ? target.mouthLinks[0].parentTfTag
      : '') ||
    '';
  const dpParentTfTag =
    id?.dpRefTfTag ||
    ('dpLinks' in target && target.dpLinks && target.dpLinks.length > 0
      ? target.dpLinks[0].parentTfTag
      : '') ||
    '';
  return {
    fractalParents,
    anchorIpLabel,
    originTf,
    swapGen,
    swapSourceRole,
    mouthParentTfTag,
    dpParentTfTag,
  };
}

/**
 * Checks whether a simulated trade setup or live chart box satisfies a `SubChainMotifSpec`.
 * Supports both fractal parent hierarchy (`passport.fractalParents`) and direct box/identity ancestry
 * so chart live boxes can be filtered pre-trade consistently with backtest trades.
 */
const CORE_ROLE_PRIORITY = ['Origin', 'DP', 'Swap', 'RS', 'LS', 'Mouth'] as const;

export function resolveCoreRoleOfTarget(target: SimulatedTradeSetup | FlagBoxItem): CoreNodeRole {
  const roles = target.identity?.roles;
  if (roles && roles.length > 0) {
    for (const r of CORE_ROLE_PRIORITY) {
      if ((roles as readonly string[]).includes(r)) return r;
    }
    return 'Flag';
  }
  const raw =
    ('nodeTypeKey' in target && target.nodeTypeKey) ||
    ('conciseRole' in target ? target.conciseRole : target.conciseRoleTag) ||
    '';
  const cleaned = raw.replace(/\[[^\]]*\]/g, '');
  if (/\bOrigin\b/.test(cleaned)) return 'Origin';
  if (/\bDP\b/.test(cleaned)) return 'DP';
  if (/\bSwap\d*\b/.test(cleaned) || cleaned.includes('S-')) return 'Swap';
  if (/\bRS\b/.test(cleaned)) return 'RS';
  if (/\bLS\b/.test(cleaned)) return 'LS';
  if (/\bMouth\b/.test(cleaned)) return 'Mouth';
  return 'Flag';
}

export function matchesSubChainMotif(
  target: SimulatedTradeSetup | FlagBoxItem,
  motif: SubChainMotifSpec | undefined
): boolean {
  if (!motif) return true;
  if (motif.selfCoreRole && resolveCoreRoleOfTarget(target) !== motif.selfCoreRole) {
    return false;
  }
  if (motif.ancestorRoleContains) {
    const wanted = motif.ancestorRoleContains;
    const ok =
      target.passport?.lineage !== undefined
        ? target.passport.lineage.ancestors.some((anc) =>
            anc.roles.some((r) => r.includes(wanted))
          )
        : (target.passport?.causalChainNodes ?? [])
            .slice(0, -1)
            .some((n) => n.replace(/\[[^\]]*\]/g, '').includes(wanted));
    if (!ok) return false;
  }
  const a = getTargetAncestry(target);

  if (motif.parentConstraints && motif.parentConstraints.length > 0) {
    for (let i = 0; i < motif.parentConstraints.length; i++) {
      const c = motif.parentConstraints[i];
      const matched = a.fractalParents.some(
        (p) =>
          p.tfTag === c.tfTag &&
          (c.aligned === undefined || p.aligned === c.aligned) &&
          (c.roleContains === undefined || p.role.includes(c.roleContains))
      );
      if (!matched) return false;
    }
  }

  if (motif.anchorIpTfTag) {
    const ipTags = a.anchorIpLabel ? a.anchorIpLabel.split('+').map((s) => s.trim()) : [];
    if (!ipTags.includes(motif.anchorIpTfTag) && a.originTf !== motif.anchorIpTfTag) {
      return false;
    }
  }

  if (motif.exactSwapGen !== undefined && a.swapGen !== motif.exactSwapGen) {
    return false;
  }

  if (motif.swapSourceRole && a.swapSourceRole !== motif.swapSourceRole) {
    return false;
  }

  if (motif.mouthParentTfTag && a.mouthParentTfTag !== motif.mouthParentTfTag) {
    return false;
  }

  if (motif.dpParentTfTag && a.dpParentTfTag !== motif.dpParentTfTag) {
    return false;
  }

  return true;
}

/**
 * Computes rule specificity score so tighter sub-chain/context rules automatically sort
 * ahead of broad single-node rules under First-Match-Wins basket execution.
 */
export function ruleSpecificityScore(rule: ZoneFilterRule): number {
  let motifScore = 0;
  if (rule.requiredMotif) {
    const m = rule.requiredMotif;
    const chainConstraintsCount =
      (m.parentConstraints?.length ?? 0) +
      (m.anchorIpTfTag ? 1 : 0) +
      (m.exactSwapGen !== undefined || m.swapSourceRole ? 1 : 0) +
      (m.mouthParentTfTag ? 1 : 0) +
      (m.dpParentTfTag ? 1 : 0) +
      (m.ancestorRoleContains ? 1 : 0);
    if (chainConstraintsCount === 0 && m.selfCoreRole) {
      motifScore = 2;
    } else {
      motifScore = 10 + chainConstraintsCount * 3 + (m.selfCoreRole ? 1 : 0);
    }
  }
  const roomScore = rule.minRoomToWallR ? 2 : 0;
  const trendScore = rule.trendFilter && rule.trendFilter !== 'any' ? 2 : 0;
  const launchScore = rule.requireLaunchedFromHtf ? 2 : 0;
  const spikeScore = rule.forbidSharpSpike ? 1 : 0;
  const zoneScore =
    rule.selectedZoneKeys.length === 1 ? 2 : rule.selectedZoneKeys.length > 0 ? 1 : 0;
  return motifScore + roomScore + trendScore + launchScore + spikeScore + zoneScore;
}

/**
 * Inserts or updates a basket rule before the first rule with strictly lower specificity score,
 * preserving relative order among equal-specificity rules.
 */
export function upsertRuleSortedBySpecificity(
  existing: ZoneFilterRule[],
  newRule: ZoneFilterRule
): ZoneFilterRule[] {
  const filtered = existing.filter((r) => r.id !== newRule.id);
  const newScore = ruleSpecificityScore(newRule);
  const insertIdx = filtered.findIndex((r) => ruleSpecificityScore(r) < newScore);
  if (insertIdx === -1) return [...filtered, newRule];
  return [...filtered.slice(0, insertIdx), newRule, ...filtered.slice(insertIdx)];
}

function formatParentFa(c: SubChainParentConstraint): string {
  const alignFa = c.aligned === true ? 'هم‌جهت' : c.aligned === false ? 'خلاف‌جهت' : '';
  const roleFa = c.roleContains ? `[${c.roleContains}]` : '';
  return `درون ${c.tfTag}${roleFa}${alignFa ? ` ${alignFa}` : ''}`;
}

export function describeMotifFa(baseLabel: string, motif: SubChainMotifSpec): string {
  const parts: string[] = [];
  if (motif.parentConstraints && motif.parentConstraints.length > 0) {
    parts.push(motif.parentConstraints.map(formatParentFa).join(' ⊃ '));
  }
  if (motif.anchorIpTfTag) parts.push(`لنگردار ${motif.anchorIpTfTag}`);
  if (motif.exactSwapGen !== undefined || motif.swapSourceRole) {
    const genStr = motif.exactSwapGen !== undefined ? `Swap${motif.exactSwapGen}` : 'Swap';
    parts.push(motif.swapSourceRole ? `${genStr}[${motif.swapSourceRole}]` : genStr);
  }
  if (motif.mouthParentTfTag) parts.push(`دهانه(${motif.mouthParentTfTag})`);
  if (motif.dpParentTfTag) parts.push(`DP(${motif.dpParentTfTag})`);
  if (motif.ancestorRoleContains) parts.push(`جد علّی[${motif.ancestorRoleContains}]`);
  return parts.length > 0 ? `${parts.join(' + ')} ⊃ ${baseLabel}` : baseLabel;
}

function summarizeRSets(
  indices: number[],
  isClosedArr: Uint8Array,
  rArr: Float64Array,
  hitTp1Arr: Uint8Array,
  isH2Arr: Uint8Array
) {
  let total = 0;
  let sumR = 0;
  let wins = 0;
  let decided = 0;
  let gp = 0;
  let gl = 0;
  let h1N = 0;
  let h2N = 0;
  let h1SumR = 0;
  let h2SumR = 0;
  let h1Gp = 0;
  let h1Gl = 0;
  let h2Gp = 0;
  let h2Gl = 0;
  let tp1Count = 0;

  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i];
    if (!isClosedArr[idx]) continue;
    total++;
    const r = rArr[idx];
    sumR += r;
    if (hitTp1Arr[idx]) tp1Count++;
    if (r > 0) {
      wins++;
      decided++;
      gp += r;
    } else if (r < 0) {
      decided++;
      gl += Math.abs(r);
    }
    if (isH2Arr[idx]) {
      h2N++;
      h2SumR += r;
      if (r > 0) h2Gp += r;
      else if (r < 0) h2Gl += Math.abs(r);
    } else {
      h1N++;
      h1SumR += r;
      if (r > 0) h1Gp += r;
      else if (r < 0) h1Gl += Math.abs(r);
    }
  }

  return {
    total,
    meanR: total > 0 ? sumR / total : 0,
    winRate: decided > 0 ? r1((wins / decided) * 100) : 0,
    pf: gl > 0 ? gp / gl : gp > 0 ? 99.9 : 0,
    reactionPlus1RPct: total > 0 ? r1((tp1Count / total) * 100) : 0,
    h1N,
    h2N,
    h1MeanR: h1N > 0 ? h1SumR / h1N : 0,
    h2MeanR: h2N > 0 ? h2SumR / h2N : 0,
    h1Pf: h1Gl > 0 ? h1Gp / h1Gl : h1Gp > 0 ? 99.9 : 0,
    h2Pf: h2Gl > 0 ? h2Gp / h2Gl : h2Gp > 0 ? 99.9 : 0,
  };
}

interface MotifCandidate {
  key: string;
  pieceCount: number;
  parentKey?: string;
  motif: SubChainMotifSpec;
  indices: number[];
}

interface MotifPrimitiveOp {
  key: string;
  pieceCount: number;
  parentKey?: string;
  buildMotif: (baseLabel: string) => SubChainMotifSpec;
}

const setupMotifOpsCache = new WeakMap<SimulatedTradeSetup, MotifPrimitiveOp[]>();

function getSetupMotifOps(s: SimulatedTradeSetup): MotifPrimitiveOp[] {
  const cached = setupMotifOpsCache.get(s);
  if (cached) return cached;

  const ops: MotifPrimitiveOp[] = [];
  const a = getTargetAncestry(s);
  const singleParents: Array<{ key: string; c: SubChainParentConstraint }> = [];
  const seenParentKeys = new Set<string>();

  for (const p of a.fractalParents) {
    const kBase = `P:${p.tfTag}:${p.aligned ? 1 : 0}`;
    if (!seenParentKeys.has(kBase)) {
      seenParentKeys.add(kBase);
      const c: SubChainParentConstraint = { tfTag: p.tfTag, aligned: p.aligned };
      singleParents.push({ key: kBase, c });
      ops.push({
        key: kBase,
        pieceCount: 2,
        buildMotif: (baseLabel) => {
          const motif: SubChainMotifSpec = { id: kBase, labelFa: '', parentConstraints: [c] };
          motif.labelFa = describeMotifFa(baseLabel, motif);
          return motif;
        },
      });
    }

    const roleKw = extractRoleKeyword(p.role);
    if (roleKw) {
      const kRole = `PR:${p.tfTag}:${p.aligned ? 1 : 0}:${roleKw}`;
      if (!seenParentKeys.has(kRole)) {
        seenParentKeys.add(kRole);
        const cRole: SubChainParentConstraint = {
          tfTag: p.tfTag,
          aligned: p.aligned,
          roleContains: roleKw,
        };
        ops.push({
          key: kRole,
          pieceCount: 3,
          parentKey: kBase,
          buildMotif: (baseLabel) => {
            const motif: SubChainMotifSpec = { id: kRole, labelFa: '', parentConstraints: [cRole] };
            motif.labelFa = describeMotifFa(baseLabel, motif);
            return motif;
          },
        });
      }
    }
  }

  for (let p1 = 0; p1 < singleParents.length; p1++) {
    for (let p2 = p1 + 1; p2 < singleParents.length; p2++) {
      const a1 = singleParents[p1];
      const a2 = singleParents[p2];
      if (a1.c.tfTag === a2.c.tfTag) continue;
      const pair = [a1, a2].sort((x, y) => x.key.localeCompare(y.key));
      const pairKey = `${pair[0].key}+${pair[1].key}`;
      const c0 = pair[0].c;
      const c1 = pair[1].c;
      const pKey = pair[0].key;
      ops.push({
        key: pairKey,
        pieceCount: 3,
        parentKey: pKey,
        buildMotif: (baseLabel) => {
          const motif: SubChainMotifSpec = {
            id: pairKey,
            labelFa: '',
            parentConstraints: [c0, c1],
          };
          motif.labelFa = describeMotifFa(baseLabel, motif);
          return motif;
        },
      });
    }
  }

  if (a.swapGen > 0 || a.swapSourceRole) {
    const kSwap = `SW:${a.swapGen}:${a.swapSourceRole}`;
    const swapGen = a.swapGen;
    const swapSrc = a.swapSourceRole;
    ops.push({
      key: kSwap,
      pieceCount: 2,
      buildMotif: (baseLabel) => {
        const motif: SubChainMotifSpec = {
          id: kSwap,
          labelFa: '',
          ...(swapGen > 0 ? { exactSwapGen: swapGen } : {}),
          ...(swapSrc ? { swapSourceRole: swapSrc } : {}),
        };
        motif.labelFa = describeMotifFa(baseLabel, motif);
        return motif;
      },
    });
  }

  if (a.anchorIpLabel) {
    const firstTag = a.anchorIpLabel.split('+')[0]?.trim();
    if (firstTag) {
      const kIp = `IP:${firstTag}`;
      ops.push({
        key: kIp,
        pieceCount: 2,
        buildMotif: (baseLabel) => {
          const motif: SubChainMotifSpec = { id: kIp, labelFa: '', anchorIpTfTag: firstTag };
          motif.labelFa = describeMotifFa(baseLabel, motif);
          return motif;
        },
      });
    }
  }

  setupMotifOpsCache.set(s, ops);
  return ops;
}

const ALL_EXIT_MODEL_IDS: readonly ExitStrategyModel[] = EXIT_STRATEGY_MODELS.map((m) => m.model);
const SL_INDEX: Record<StopLossMode, number> = {
  fixed_pips: 0,
  atr_buffer: 1,
  pure_atr: 2,
  box_percent: 3,
};
const EXIT_INDEX = new Map<ExitStrategyModel, number>(
  ALL_EXIT_MODEL_IDS.map((m, idx) => [m, idx])
);

interface CachedTrade36Combos {
  closed: Uint8Array;
  effR: Float64Array;
  tp1: Uint8Array;
  riskPips: Float64Array;
}

const trade36CombosCache = new WeakMap<SimulatedTradeSetup, CachedTrade36Combos>();

function getTrade36Combos(s: SimulatedTradeSetup): CachedTrade36Combos {
  const cached = trade36CombosCache.get(s);
  if (cached) return cached;

  const numEm = ALL_EXIT_MODEL_IDS.length;
  const total = STOP_LOSS_MODES_ORDER.length * numEm;
  const closed = new Uint8Array(total);
  const effR = new Float64Array(total);
  const tp1 = new Uint8Array(STOP_LOSS_MODES_ORDER.length);
  const riskPips = new Float64Array(STOP_LOSS_MODES_ORDER.length);

  for (let si = 0; si < STOP_LOSS_MODES_ORDER.length; si++) {
    const sm = STOP_LOSS_MODES_ORDER[si];
    const mr = s.slModes?.[sm];
    riskPips[si] = (mr ? mr.riskPips : s.riskPips) ?? 0;
    const rawTp = mr ? mr.hitTP : s.hitTP ?? 0;
    if (rawTp >= 1) tp1[si] = 1;
    const baseOffset = si * numEm;
    for (let ei = 0; ei < numEm; ei++) {
      const res = resolveEffectiveRForExitModel(s, ALL_EXIT_MODEL_IDS[ei], sm);
      if (res.effectiveIsClosed) {
        closed[baseOffset + ei] = 1;
        effR[baseOffset + ei] = res.effectiveR;
      }
    }
  }

  const entry: CachedTrade36Combos = { closed, effR, tp1, riskPips };
  trade36CombosCache.set(s, entry);
  return entry;
}

function enumerateBaseGroupCandidates(trades: SimulatedTradeSetup[], baseLabel: string): MotifCandidate[] {
  const byKey = new Map<string, { pieceCount: number; parentKey?: string; motif: SubChainMotifSpec; indices: number[] }>();

  for (let i = 0; i < trades.length; i++) {
    const ops = getSetupMotifOps(trades[i]);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j];
      let entry = byKey.get(op.key);
      if (!entry) {
        entry = {
          pieceCount: op.pieceCount,
          parentKey: op.parentKey,
          motif: op.buildMotif(baseLabel),
          indices: [],
        };
        byKey.set(op.key, entry);
      }
      entry.indices.push(i);
    }
  }

  return Array.from(byKey.entries()).map(([key, v]) => ({
    key,
    pieceCount: v.pieceCount,
    parentKey: v.parentKey,
    motif: v.motif,
    indices: v.indices,
  }));
}

/**
 * Mines recurring 2- and 3-piece causal/nested sub-chains from a setup pool, picking the best
 * `(slMode, exitModel)` per hit across 36 combinations (unless locked) and filtering with
 * H1/H2 stability, bootstrap CI95 > 0, minimum +0.15R / +10% reaction uplift, and Occam pruning.
 */
export function mineRecurringSubChains(params: {
  pool: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  minTimeMs?: number;
  maxTimeMs?: number;
  lockedSlMode?: StopLossMode;
  lockedExitModel?: ExitStrategyModel;
  minTotalTrades?: number;
  minHalfTrades?: number;
}): RecurringSubChainHit[] {
  const {
    pool,
    moneyCfg,
    lockedSlMode,
    lockedExitModel,
    minTotalTrades,
  } = params;

  const valid = pool.filter((t) => !['H4', 'D1', 'W1'].includes(t.tfTag ?? ''));
  if (valid.length === 0) return [];

  let loTs = params.minTimeMs ?? Infinity;
  let hiTs = params.maxTimeMs ?? -Infinity;
  if (!(hiTs > loTs)) {
    loTs = Infinity;
    hiTs = -Infinity;
    for (let i = 0; i < valid.length; i++) {
      const ts = valid[i].entryTimeMs;
      if (ts < loTs) loTs = ts;
      if (ts > hiTs) hiTs = ts;
    }
  }
  const midMs = loTs + (hiTs - loTs) / 2;

  const minTotal = minTotalTrades ?? 16;
  const minHalf = params.minHalfTrades ?? Math.max(4, Math.floor(minTotal * 0.375));
  const minStop = Math.max(0, moneyCfg.minStopPips ?? 0);

  const slModesToScan: StopLossMode[] = lockedSlMode ? [lockedSlMode] : [...STOP_LOSS_MODES_ORDER];
  const exitModelsToScan: ExitStrategyModel[] = lockedExitModel
    ? [lockedExitModel]
    : EXIT_STRATEGY_MODELS.map((m) => m.model);

  // Build base groups by exact nodeTypeKey and by tf_role_family
  const baseGroups = new Map<
    string,
    { key: string; grouping: NodeGroupingMode; roleFamily: string; trades: SimulatedTradeSetup[] }
  >();
  for (let i = 0; i < valid.length; i++) {
    const s = valid[i];
    const exactKey = nodeTypeKeyOf(s);
    const famKey = nodeGroupKeyOf(s, 'tf_role_family');
    for (const spec of [
      { id: `exact:${exactKey}`, key: exactKey, grouping: 'exact' as NodeGroupingMode, roleFamily: famKey },
      { id: `fam:${famKey}`, key: famKey, grouping: 'tf_role_family' as NodeGroupingMode, roleFamily: famKey },
    ]) {
      let grp = baseGroups.get(spec.id);
      if (!grp) {
        grp = { key: spec.key, grouping: spec.grouping, roleFamily: spec.roleFamily, trades: [] };
        baseGroups.set(spec.id, grp);
      }
      grp.trades.push(s);
    }
  }

  const hits: RecurringSubChainHit[] = [];
  const seenSignatures = new Set<string>();

  for (const grp of baseGroups.values()) {
    const trades = grp.trades;
    if (trades.length < minTotal) continue;

    const candidates = enumerateBaseGroupCandidates(trades, grp.key)
      .filter((c) => c.indices.length >= minTotal)
      .sort((a, b) => a.pieceCount - b.pieceCount || b.indices.length - a.indices.length);
    if (candidates.length === 0) continue;

    const m = trades.length;
    const isH2 = new Uint8Array(m);
    const tradeCombos: CachedTrade36Combos[] = new Array(m);
    for (let i = 0; i < m; i++) {
      isH2[i] = trades[i].entryTimeMs >= midMs ? 1 : 0;
      tradeCombos[i] = getTrade36Combos(trades[i]);
    }

    // Precompute closed, R, TP1, and baseStats once for all candidate (slMode, exitModel) pairs
    type ComboKey = string;
    const comboClosed = new Map<ComboKey, Uint8Array>();
    const comboR = new Map<ComboKey, Float64Array>();
    const comboTp1 = new Map<ComboKey, Uint8Array>();
    const comboBaseStats = new Map<ComboKey, ReturnType<typeof summarizeRSets>>();
    const allIndices = Array.from({ length: m }, (_, idx) => idx);
    const numEm = ALL_EXIT_MODEL_IDS.length;

    for (const sm of slModesToScan) {
      const si = SL_INDEX[sm];
      const baseOffset = si * numEm;
      for (const em of exitModelsToScan) {
        const ei = EXIT_INDEX.get(em);
        const slot = ei !== undefined ? baseOffset + ei : -1;
        const cArr = new Uint8Array(m);
        const rArr = new Float64Array(m);
        const tp1Arr = new Uint8Array(m);
        for (let i = 0; i < m; i++) {
          const tc = tradeCombos[i];
          const rPips = tc.riskPips[si];
          if (minStop > 0 && rPips > 0 && rPips < minStop) continue;
          if (slot >= 0) {
            if (tc.closed[slot]) {
              cArr[i] = 1;
              rArr[i] = tc.effR[slot];
            }
          } else {
            const res = resolveEffectiveRForExitModel(trades[i], em, sm);
            if (res.effectiveIsClosed) {
              cArr[i] = 1;
              rArr[i] = res.effectiveR;
            }
          }
          if (tc.tp1[si]) tp1Arr[i] = 1;
        }
        const ck = `${sm}|${em}`;
        comboClosed.set(ck, cArr);
        comboR.set(ck, rArr);
        comboTp1.set(ck, tp1Arr);
        comboBaseStats.set(ck, summarizeRSets(allIndices, cArr, rArr, tp1Arr, isH2));
      }
    }

    const groupWinnersByKey = new Map<string, RecurringSubChainHit>();

    for (const cand of candidates) {
      let bestCombo: {
        sm: StopLossMode;
        em: ExitStrategyModel;
        score: number;
        stats: ReturnType<typeof summarizeRSets>;
        baseStats: ReturnType<typeof summarizeRSets>;
        upliftR: number;
        upliftRx: number;
      } | null = null;

      for (const sm of slModesToScan) {
        for (const em of exitModelsToScan) {
          const ck = `${sm}|${em}`;
          const cArr = comboClosed.get(ck)!;
          const rArr = comboR.get(ck)!;
          const tp1Arr = comboTp1.get(ck)!;

          const stats = summarizeRSets(cand.indices, cArr, rArr, tp1Arr, isH2);
          if (
            stats.total < minTotal ||
            stats.h1N < minHalf ||
            stats.h2N < minHalf ||
            stats.h1MeanR <= 0 ||
            stats.h2MeanR <= 0 ||
            stats.h1Pf < 1.05 ||
            stats.h2Pf < 1.05
          ) {
            continue;
          }

          const baseStats = comboBaseStats.get(ck)!;
          const upliftR = stats.meanR - baseStats.meanR;
          const upliftRx = stats.reactionPlus1RPct - baseStats.reactionPlus1RPct;
          if (upliftR < 0.15 && upliftRx < 10) {
            continue;
          }

          // Occam's razor: 3-piece candidate must beat its 2-piece parent by >= +0.10R
          if (cand.pieceCount >= 3 && cand.parentKey) {
            const parentWinner = groupWinnersByKey.get(cand.parentKey);
            if (parentWinner && stats.meanR < parentWinner.meanR + 0.1) {
              continue;
            }
          }

          const stabilityScore = Math.min(stats.h1MeanR, stats.h2MeanR) * 10 + stats.meanR;
          if (!bestCombo || stabilityScore > bestCombo.score) {
            bestCombo = {
              sm,
              em,
              score: stabilityScore,
              stats,
              baseStats,
              upliftR,
              upliftRx,
            };
          }
        }
      }

      if (!bestCombo) continue;

      const ck = `${bestCombo.sm}|${bestCombo.em}`;
      const cArr = comboClosed.get(ck)!;
      const rArr = comboR.get(ck)!;
      const bootTrades: Array<{ entryTimeMs: number; rVal: number }> = [];
      const matchedTrades: SimulatedTradeSetup[] = [];
      const matchedIds: string[] = [];
      for (const idx of cand.indices) {
        const s = trades[idx];
        matchedTrades.push(s);
        matchedIds.push(s.id);
        if (cArr[idx]) {
          bootTrades.push({ entryTimeMs: s.entryTimeMs, rVal: rArr[idx] });
        }
      }

      const ci95 = weeklyBlockBootstrapCi95(bootTrades);
      if (!Number.isFinite(ci95[0]) || ci95[0] <= 0) continue;

      // Exact-set deduplication so `H1[Origin]` doesn't shadow simpler `H1` with identical trades
      const sig = `${matchedIds.slice().sort().join(',')}|${bestCombo.sm}|${bestCombo.em}`;
      if (seenSignatures.has(sig)) continue;
      seenSignatures.add(sig);

      const sim = computePortfolioSimulation(
        matchedTrades,
        {
          ...moneyCfg,
          slModeOverride: bestCombo.sm,
          exitModel: bestCombo.em,
          zoneFilter: null,
          usePerRuleModels: false,
        },
        { kpisOnly: true }
      );

      const tfSet = Array.from(new Set(matchedTrades.map((t) => t.tfTag || 'M5')));
      const allBuy = matchedTrades.every((t) => t.isBuy);
      const allSell = matchedTrades.every((t) => !t.isBuy);
      const side: ZoneFilterRule['side'] = allBuy ? 'BUY' : allSell ? 'SELL' : 'ALL';
      const labelFa = cand.motif.labelFa || describeMotifFa(grp.key, cand.motif);
      const hitId = `subchain_${grp.key}_${cand.key}`.replace(/[^a-zA-Z0-9_-]/g, '_');

      const rule: ZoneFilterRule = {
        id: hitId,
        label: labelFa,
        allowedTfs: tfSet,
        allowedHours: Array.from({ length: 24 }, (_, h) => h),
        side,
        selectedZoneKeys: [grp.key],
        grouping: grp.grouping,
        slMode: bestCombo.sm,
        exitModel: bestCombo.em,
        requiredMotif: cand.motif,
      };

      const hit: RecurringSubChainHit = {
        id: hitId,
        baseZoneKey: grp.key,
        baseGrouping: grp.grouping,
        baseRoleFamily: grp.roleFamily,
        motif: cand.motif,
        labelFa,
        totalTrades: bestCombo.stats.total,
        h1Trades: bestCombo.stats.h1N,
        h2Trades: bestCombo.stats.h2N,
        h1MeanR: r2(bestCombo.stats.h1MeanR),
        h2MeanR: r2(bestCombo.stats.h2MeanR),
        h1Pf: r2(bestCombo.stats.h1Pf),
        h2Pf: r2(bestCombo.stats.h2Pf),
        meanR: r2(bestCombo.stats.meanR),
        winRate: bestCombo.stats.winRate,
        profitFactor: r2(bestCombo.stats.pf),
        netMoney: sim.kpis.netProfit,
        reactionPlus1RPct: bestCombo.stats.reactionPlus1RPct,
        baseMeanR: r2(bestCombo.baseStats.meanR),
        baseReactionPlus1RPct: bestCombo.baseStats.reactionPlus1RPct,
        upliftMeanR: r2(bestCombo.upliftR),
        upliftReactionPct: r1(bestCombo.upliftRx),
        ci95,
        bestSlMode: bestCombo.sm,
        bestExitModel: bestCombo.em,
        matchedTradeIds: matchedIds,
        rule,
      };

      groupWinnersByKey.set(cand.key, hit);
      hits.push(hit);
    }
  }

  return hits.sort(
    (a, b) =>
      b.netMoney - a.netMoney ||
      b.upliftMeanR - a.upliftMeanR ||
      b.meanR - a.meanR
  );
}
