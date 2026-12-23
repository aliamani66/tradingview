import {
  CoreNodeRole,
  ExitStrategyModel,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  SubChainMotifSpec,
  SubChainParentConstraint,
  ZoneFilterFields,
  ZoneFilterRule,
} from '../types';
import {
  closedTradeMetrics,
  portfolioStartingBalance,
  positiveMonthsPct,
  r2,
  scanPortfolioOutcomes,
  weekStartMsUtc,
  computePortfolioSimulation,
  computeStagnationStats,
  computeWeeklyStats,
  DashboardMoneyConfig,
  EXIT_STRATEGY_MODELS,
  MonthlyCell,
} from './analyticsEngine';
import { formatWholeDollar } from './dashboardFormat';
import { nodeGroupKeyOf } from './nodeTypeTable';
import { evaluateBasketOnLockbox, LockboxUiReport } from './validationLab';
import { resolveRoomRForSlMode } from '../engine/entryContextEngine';
import {
  FIXED_EXIT_CONFIGS,
  PARTIAL_EXIT_CONFIGS,
  resolveEffectiveRForExitModel,
} from '../engine/exitModelEvaluator';
import {
  describeMotifFa,
  resolveCoreRoleOfTarget,
  upsertRuleSortedBySpecificity,
} from '../engine/subChainMotifEngine';

export type MonthlyScreenerGrouping = 'core_role' | 'tf_role_family' | 'exact';
export type MonthlyScreenerExitScope = 'pure_rr' | 'with_partials' | 'fixed_current';
export const MONTHLY_SCREENER_TRACKS_ORDER = ['rr_1to2', 'rr_1to3', 'rr_1to4', 'rr_1to6', 'rr_1to10'] as const;
export type MonthlyScreenerTrack = (typeof MONTHLY_SCREENER_TRACKS_ORDER)[number];

export const MONTHLY_SCREENER_TRACK_LABELS_FA: Record<MonthlyScreenerTrack, string> = {
  rr_1to2: '۱:۲',
  rr_1to3: '۱:۳',
  rr_1to4: '۱:۴',
  rr_1to6: '۱:۶',
  rr_1to10: '۱:۱۰',
};

export interface MonthlyScreenerConfig {
  grouping: MonthlyScreenerGrouping;
  includeChains: boolean;
  exitSearchScope: MonthlyScreenerExitScope;
  minHighWrPct: number;
  minProfitableMonthsPct: number;
  minActiveMonths: number;
  minTradesPerMonth?: number;
  minTrainTrades: number;
  allowedTfs: string[];
  side: 'ALL' | 'BUY' | 'SELL';
}

export interface MonthlyScreenerSplitResult {
  cutoffMs: number;
  devPool: SimulatedTradeSetup[];
  vaultPool: SimulatedTradeSetup[];
  purgedBoundaryCount: number;
}

export interface MonthlyScreenerRow {
  id: string;
  track: MonthlyScreenerTrack;
  kind: 'base_zone' | 'chain_setup';
  baseZoneKey: string;
  titleFa: string;
  chainBadgeFa: string;
  upliftSummaryFa: string;
  grouping: MonthlyScreenerGrouping;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  netMoney: number;
  avgR: number;
  maxEquityDdPct: number;
  activeMonths: number;
  profitableMonths: number;
  totalMonths: number;
  profitableMonthsPct: number;
  activeWeeks: number;
  profitableWeeks: number;
  totalWeeks: number;
  maxStagnationDays: number;
  monthlyCells: MonthlyCell[];
  matchedDevTradeIds: string[];
  score: number;
  rule: ZoneFilterRule;
}

export interface MonthlyScreenerFunnel {
  totalCandidates: number;
  baseCandidates: number;
  chainCandidates: number;
  passedCount: number;
  failedMinTrades: number;
  failedActiveMonths: number;
  failedMonthlyPct: number;
  failedWinRate: number;
  failedAntiLuck: number;
}

export interface MonthlyScreenerResult {
  config: MonthlyScreenerConfig;
  rangeFromMs: number;
  rangeToMs: number;
  totalCalendarMonths: number;
  tracks: Record<MonthlyScreenerTrack, { rows: MonthlyScreenerRow[]; funnel: MonthlyScreenerFunnel }>;
  /** Back-compat aliases: `tracks.rr_1to2` / `tracks.rr_1to6`. */
  highWrRows: MonthlyScreenerRow[];
  highRrRows: MonthlyScreenerRow[];
  highWrFunnel: MonthlyScreenerFunnel;
  highRrFunnel: MonthlyScreenerFunnel;
}

const EMPTY_FUNNEL: MonthlyScreenerFunnel = {
  totalCandidates: 0,
  baseCandidates: 0,
  chainCandidates: 0,
  passedCount: 0,
  failedMinTrades: 0,
  failedActiveMonths: 0,
  failedMonthlyPct: 0,
  failedWinRate: 0,
  failedAntiLuck: 0,
};

/** Safe fallback for old cached results without `tracks`. */
export function resolveMonthlyScreenerTracks(
  result: Pick<MonthlyScreenerResult, 'highWrRows' | 'highRrRows' | 'highWrFunnel' | 'highRrFunnel'> &
    Partial<Pick<MonthlyScreenerResult, 'tracks'>>
): MonthlyScreenerResult['tracks'] {
  if (result.tracks) return result.tracks;
  const empty = () => ({ rows: [] as MonthlyScreenerRow[], funnel: { ...EMPTY_FUNNEL } });
  return {
    rr_1to2: { rows: result.highWrRows ?? [], funnel: result.highWrFunnel ?? { ...EMPTY_FUNNEL } },
    rr_1to3: empty(),
    rr_1to4: empty(),
    rr_1to6: { rows: result.highRrRows ?? [], funnel: result.highRrFunnel ?? { ...EMPTY_FUNNEL } },
    rr_1to10: empty(),
  };
}

export interface MonthlyScreenerPerRowVault {
  rowId: string;
  track: MonthlyScreenerTrack;
  titleFa: string;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  netMoney: number;
  netDollarsText: string;
  activeMonths: number;
  profitableMonths: number;
  monthlyText: string;
  monthlyCells?: MonthlyCell[];
  matchedIds: string[];
}

export interface MonthlyScreenerVaultReport {
  orderedRules: ZoneFilterRule[];
  summary: LockboxUiReport | null;
  highWrVaultSummary: LockboxUiReport | null;
  highRrVaultSummary: LockboxUiReport | null;
  perTrackVaultSummary: Partial<Record<MonthlyScreenerTrack, LockboxUiReport | null>>;
  perRowVault: MonthlyScreenerPerRowVault[];
}

const ALL_24_HOURS = Array.from({ length: 24 }, (_, i) => i);
const H4_PLUS_TOKENS = new Set(['H4', 'D1', 'W1', '4h', '1D', '1W']);
const TF_ORDER: Record<string, number> = {
  W1: 1,
  D1: 2,
  H4: 3,
  H1: 4,
  M15: 5,
  M5: 6,
  M1: 7,
};
const KNOWN_ROLE_KEYWORDS = ['Origin', 'LS', 'RS', 'DP', 'Swap', 'Mouth', 'Flag'] as const;
const ANCESTOR_ROLES = ['Origin', 'LS', 'DP', 'Swap'] as const;
const MIN_PROFIT_FACTOR = 1.15;
const EPS = 1e-9;

const ALL_SCREENER_EXIT_MODELS: ExitStrategyModel[] = Array.from(
  new Set<ExitStrategyModel>([
    ...EXIT_STRATEGY_MODELS.map((m) => m.model),
    ...(Object.keys(PARTIAL_EXIT_CONFIGS) as ExitStrategyModel[]),
    ...(Object.keys(FIXED_EXIT_CONFIGS) as ExitStrategyModel[]),
  ])
);

const TRACK_SPECS: Record<
  MonthlyScreenerTrack,
  { pure: ExitStrategyModel[]; partials: ExitStrategyModel[]; minRoomR: number }
> = {
  rr_1to2: { pure: ['fixed_2r'], partials: ['fixed_2r', 'scale_50_tp1_50_tp2', 'scale_25_tp1_75_tp2'], minRoomR: 2 },
  rr_1to3: { pure: ['fixed_3r'], partials: ['fixed_3r', 'scale_50_tp1_50_tp3', 'scale_25_tp1_75_tp3'], minRoomR: 3 },
  rr_1to4: { pure: ['fixed_4r'], partials: ['fixed_4r', 'scale_out_be'], minRoomR: 4 },
  rr_1to6: { pure: ['fixed_6r'], partials: ['fixed_6r', 'scale_25_tp1_75_tp5', 'scale_50_tp1_50_tp5'], minRoomR: 4 },
  rr_1to10: { pure: ['fixed_10r'], partials: ['fixed_10r', 'scale_25_tp1_75_tp6', 'scale_50_tp1_50_tp6'], minRoomR: 4 },
};

function codepointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function countUtcCalendarMonths(fromMs: number, toMs: number): number {
  if (!(toMs >= fromMs)) return 1;
  const start = new Date(fromMs);
  const end = new Date(toMs);
  const diff =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (end.getUTCMonth() - start.getUTCMonth()) +
    1;
  return Math.max(1, diff);
}

function extractRoleKeyword(roleStr: string): string | undefined {
  const cleaned = roleStr.replace(/\[[^\]]*\]/g, '');
  for (const kw of KNOWN_ROLE_KEYWORDS) {
    if (cleaned.includes(kw)) return kw;
  }
  return undefined;
}

function isH4PlusSetup(s: SimulatedTradeSetup): boolean {
  return H4_PLUS_TOKENS.has(s.tfTag) || H4_PLUS_TOKENS.has(s.tf);
}

/**
 * Builds span-aware defaults for the 80% discovery window (`[minTimeMs, cutoffMs - 1]`).
 */
export function buildAutoMonthlyScreenerConfig(params: {
  minTimeMs: number;
  cutoffMs: number;
}): MonthlyScreenerConfig {
  const rangeToMs = Math.max(params.minTimeMs, params.cutoffMs - 1);
  const totalCalendarMonths = countUtcCalendarMonths(params.minTimeMs, rangeToMs);
  const minProfitableMonthsPct =
    totalCalendarMonths <= 8 ? 100 : totalCalendarMonths <= 24 ? 80 : 70;
  const minActiveMonths =
    totalCalendarMonths <= 1 ? 1 : Math.max(2, Math.min(18, Math.ceil(totalCalendarMonths * 0.5)));
  const spanDays = Math.max(1, (params.cutoffMs - params.minTimeMs) / 86_400_000);
  const minTrainTrades = spanDays >= 300 ? 12 : Math.max(6, Math.round((spanDays / 300) * 12));
  return {
    grouping: 'core_role',
    includeChains: true,
    exitSearchScope: 'pure_rr',
    minHighWrPct: 50,
    minProfitableMonthsPct,
    minActiveMonths,
    minTradesPerMonth: 1,
    minTrainTrades,
    allowedTfs: ['M1', 'M5', 'M15', 'H1'],
    side: 'ALL',
  };
}

/**
 * Partitions raw backtest trades strictly into 80% discovery and 20% locked vault,
 * purging any pre-cutoff trade that stays open or closes at/after `cutoffMs` in ANY
 * `(slMode, exitModel)` pair across all 4 SL modes and 18 active exit models (including `fixed_*r`).
 */
export function prepareMonthlyScreenerSplit(params: {
  rawPool: SimulatedTradeSetup[];
  minTimeMs: number;
  maxTimeMs: number;
  excludeH4Plus?: boolean;
  vaultMonths?: number;
}): MonthlyScreenerSplitResult {
  const filtered =
    params.excludeH4Plus !== false
      ? params.rawPool.filter((s) => !isH4PlusSetup(s))
      : [...params.rawPool];
  if (!(params.maxTimeMs > params.minTimeMs) || filtered.length === 0) {
    return {
      cutoffMs: params.maxTimeMs,
      devPool: filtered,
      vaultPool: [],
      purgedBoundaryCount: 0,
    };
  }

  let cutoffMs: number;
  if (params.vaultMonths !== undefined && Number.isFinite(params.vaultMonths)) {
    const vm = Math.max(0, Math.floor(params.vaultMonths));
    if (vm === 0) {
      return {
        cutoffMs: params.maxTimeMs + 1,
        devPool: filtered,
        vaultPool: [],
        purgedBoundaryCount: 0,
      };
    }
    const vaultSpanMs = vm * 30 * 86_400_000;
    const totalSpanMs = params.maxTimeMs - params.minTimeMs;
    cutoffMs =
      totalSpanMs > vaultSpanMs + 30 * 86_400_000
        ? params.maxTimeMs - vaultSpanMs
        : params.minTimeMs + Math.round(totalSpanMs * 0.8);
  } else {
    cutoffMs = params.minTimeMs + Math.round((params.maxTimeMs - params.minTimeMs) * 0.8);
  }
  const devPool: SimulatedTradeSetup[] = [];
  const vaultPool: SimulatedTradeSetup[] = [];
  let purgedBoundaryCount = 0;

  for (let i = 0; i < filtered.length; i++) {
    const s = filtered[i];
    if (s.entryTimeMs >= cutoffMs) {
      vaultPool.push(s);
      continue;
    }
    let leaks = false;
    for (let sm = 0; sm < STOP_LOSS_MODES_ORDER.length && !leaks; sm++) {
      const slMode = STOP_LOSS_MODES_ORDER[sm];
      for (let em = 0; em < ALL_SCREENER_EXIT_MODELS.length; em++) {
        const res = resolveEffectiveRForExitModel(s, ALL_SCREENER_EXIT_MODELS[em], slMode);
        if (!res.effectiveIsClosed || !(res.effectiveExitTimeMs < cutoffMs)) {
          leaks = true;
          break;
        }
      }
    }
    if (leaks) {
      purgedBoundaryCount += 1;
    } else {
      devPool.push(s);
    }
  }

  return { cutoffMs, devPool, vaultPool, purgedBoundaryCount };
}

interface BaseBucket {
  baseKey: string;
  tfTag: string;
  side: 'ALL' | 'BUY' | 'SELL';
  coreRole?: CoreNodeRole;
  trades: SimulatedTradeSetup[];
  tradeIndices?: Int32Array;
  makeBaseRule: () => ZoneFilterRule;
}

interface CandidateSpec {
  idKey: string;
  kind: 'base_zone' | 'chain_setup';
  baseBucket: BaseBucket;
  trades: SimulatedTradeSetup[];
  ids?: Int32Array;
  motifPatch?: Omit<SubChainMotifSpec, 'id' | 'labelFa' | 'selfCoreRole'>;
  chainBadgeFa: string;
  minRoomToWallR?: number;
  requireLaunchedFromHtf?: boolean;
  trendFilter?: 'aligned_only';
  pieceCount: number;
  parentOnePieceKeys: string[];
  onlyForTrack?: MonthlyScreenerTrack;
}

interface EvaluatedCandidateStats {
  candidate: CandidateSpec;
  passed: boolean;
  failReason:
    | 'minTrades'
    | 'activeMonths'
    | 'monthlyPct'
    | 'winRate'
    | 'antiLuck'
    | null;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  netMoney: number;
  avgR: number;
  maxEquityDdPct: number;
  activeMonths: number;
  profitableMonths: number;
  totalMonths: number;
  profitableMonthsPct: number;
  activeWeeks: number;
  profitableWeeks: number;
  totalWeeks: number;
  maxStagnationDays: number;
  monthlyCells: MonthlyCell[];
  matchedDevTradeIds: string[];
  score: number;
}

function canonicalMotifSignature(m: SubChainMotifSpec | undefined): string {
  if (!m) return '';
  const parents = (m.parentConstraints ?? [])
    .map((p) => `${p.tfTag}|${p.aligned === undefined ? '' : p.aligned ? '1' : '0'}|${p.roleContains ?? ''}`)
    .sort()
    .join(',');
  return [
    m.selfCoreRole ?? '',
    m.ancestorRoleContains ?? '',
    parents,
    m.anchorIpTfTag ?? '',
    m.exactSwapGen ?? '',
    m.swapSourceRole ?? '',
    m.mouthParentTfTag ?? '',
    m.dpParentTfTag ?? '',
  ].join('#');
}

function canonicalRuleSignature(r: ZoneFilterRule): string {
  return [
    [...r.allowedTfs].sort().join(','),
    [...r.allowedHours].sort((a, b) => a - b).join(','),
    r.side,
    [...r.selectedZoneKeys].sort().join(','),
    r.grouping,
    r.minRoomToWallR ?? '',
    r.trendFilter ?? '',
    r.requireLaunchedFromHtf ? '1' : '0',
    r.forbidSharpSpike ? '1' : '0',
    canonicalMotifSignature(r.requiredMotif),
  ].join('||');
}

function matchesParentConstraint(s: SimulatedTradeSetup, c: SubChainParentConstraint): boolean {
  const parents = s.passport?.fractalParents ?? [];
  return parents.some(
    (p) =>
      p.tfTag === c.tfTag &&
      (c.aligned === undefined || p.aligned === c.aligned) &&
      (c.roleContains === undefined || p.role.includes(c.roleContains))
  );
}

function matchesAncestorRole(
  s: SimulatedTradeSetup,
  wanted: NonNullable<SubChainMotifSpec['ancestorRoleContains']>
): boolean {
  if (s.passport?.lineage !== undefined) {
    return s.passport.lineage.ancestors.some((anc) => anc.roles.some((r) => r.includes(wanted)));
  }
  return (s.passport?.causalChainNodes ?? [])
    .slice(0, -1)
    .some((n) => n.replace(/\[[^\]]*\]/g, '').includes(wanted));
}

function buildContextLabelParts(c: {
  minRoomToWallR?: number;
  requireLaunchedFromHtf?: boolean;
  trendFilter?: 'aligned_only';
}): string[] {
  const parts: string[] = [];
  if (c.minRoomToWallR) parts.push(`فضا ≥ ${c.minRoomToWallR}R`);
  if (c.requireLaunchedFromHtf) parts.push('پرتاب از HTF');
  if (c.trendFilter === 'aligned_only') parts.push('هم‌جهت موج');
  return parts;
}

function buildChainTitleAndBadge(c: CandidateSpec): { titleFa: string; chainBadgeFa: string } {
  const baseKey = c.baseBucket.baseKey;
  if (c.kind === 'base_zone') {
    return { titleFa: baseKey, chainBadgeFa: 'تک‌ناحیهٔ پایه' };
  }
  const ctxParts = buildContextLabelParts(c);
  let motifLabel = '';
  if (c.motifPatch) {
    const fakeMotif: SubChainMotifSpec = {
      id: c.idKey,
      labelFa: '',
      ...c.motifPatch,
    };
    const full = describeMotifFa(baseKey, fakeMotif);
    const suffix = ` ⊃ ${baseKey}`;
    motifLabel = full.endsWith(suffix) ? full.slice(0, -suffix.length) : full;
  }
  const badgeParts = [...ctxParts];
  if (motifLabel) badgeParts.push(motifLabel);
  const badge = badgeParts.join(' + ');
  return {
    titleFa: badge ? `${badge} ⊃ ${baseKey}` : baseKey,
    chainBadgeFa: badge || 'زنجیره',
  };
}

function buildRuleForCandidate(
  c: CandidateSpec,
  slMode: StopLossMode,
  exitModel: ExitStrategyModel,
  track: MonthlyScreenerTrack,
  titleFa: string
): ZoneFilterRule {
  const baseRule = c.baseBucket.makeBaseRule();
  const baseMotif = baseRule.requiredMotif;
  const hasPatch = Boolean(c.motifPatch);
  const motif: SubChainMotifSpec | undefined =
    baseMotif || hasPatch
      ? {
          id: `MS:${track}:${c.idKey}`,
          labelFa: titleFa,
          ...(baseMotif?.selfCoreRole ? { selfCoreRole: baseMotif.selfCoreRole } : {}),
          ...(c.motifPatch ?? {}),
        }
      : undefined;

  return {
    ...baseRule,
    id: `MS_${track}_${c.idKey}`.replace(/[^a-zA-Z0-9_:-]/g, '_'),
    label: titleFa,
    slMode,
    exitModel,
    ...(c.minRoomToWallR ? { minRoomToWallR: c.minRoomToWallR } : {}),
    ...(c.requireLaunchedFromHtf ? { requireLaunchedFromHtf: true } : {}),
    ...(c.trendFilter ? { trendFilter: c.trendFilter } : {}),
    ...(motif ? { requiredMotif: motif } : {}),
  };
}

const ROOM_HAS_WALL_BIT = 1 << 12;

function roomShiftForMinR(minR: number): number {
  if (minR === 2) return 0;
  if (minR === 3) return 4;
  if (minR === 4) return 8;
  return -1;
}

function pushUniqueNum<K>(map: Map<K, number[]>, key: K, val: number): void {
  let list = map.get(key);
  if (!list) {
    map.set(key, [val]);
    return;
  }
  if (list[list.length - 1] !== val) list.push(val);
}

function intersectSortedNums(a: number[], b: number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const va = a[i];
    const vb = b[j];
    if (va === vb) {
      out.push(va);
      i++;
      j++;
    } else if (va < vb) {
      i++;
    } else {
      j++;
    }
  }
  return out;
}

function generateCandidatesForBucket(
  bucket: BaseBucket,
  config: MonthlyScreenerConfig,
  roomFlags?: Uint16Array
): CandidateSpec[] {
  const bucketIds = bucket.tradeIndices;
  const bucketLen = bucket.trades.length;
  const baseCandidate: CandidateSpec = {
    idKey: `BASE:${bucket.baseKey}`,
    kind: 'base_zone',
    baseBucket: bucket,
    trades: bucket.trades,
    ...(bucketIds ? { ids: bucketIds } : {}),
    chainBadgeFa: 'تک‌ناحیهٔ پایه',
    pieceCount: 0,
    parentOnePieceKeys: [],
  };
  const out: CandidateSpec[] = [baseCandidate];
  if (!config.includeChains || bucketLen < config.minTrainTrades) {
    return out;
  }

  const seen = new Set<string>();
  const onePieceMotifs: Array<{
    key: string;
    trades: SimulatedTradeSetup[];
    ids?: Int32Array;
    motifPatch: Omit<SubChainMotifSpec, 'id' | 'labelFa' | 'selfCoreRole'>;
  }> = [];

  const toTrades = (localIdx: number[]): SimulatedTradeSetup[] =>
    bucketIds ? [] : localIdx.map((i) => bucket.trades[i]);
  const toIds = (localIdx: number[]): Int32Array | undefined => {
    if (!bucketIds) return undefined;
    const arr = new Int32Array(localIdx.length);
    for (let k = 0; k < localIdx.length; k++) arr[k] = bucketIds[localIdx[k]];
    return arr;
  };

  const tryPush = (spec: CandidateSpec) => {
    const count = spec.ids ? spec.ids.length : spec.trades.length;
    if (count < config.minTrainTrades) return;
    if (!spec.minRoomToWallR && count === bucketLen) return;
    if (spec.minRoomToWallR) {
      const shift = roomFlags && spec.ids ? roomShiftForMinR(spec.minRoomToWallR) : -1;
      if (roomFlags && spec.ids && shift >= 0) {
        const anySlMask = 0b1111 << shift;
        let hasWall = false;
        let passCount = 0;
        const ids = spec.ids;
        for (let k = 0; k < ids.length; k++) {
          const f = roomFlags[ids[k]];
          if (f & ROOM_HAS_WALL_BIT) hasWall = true;
          if (f & anySlMask) passCount++;
        }
        if (!hasWall || passCount < config.minTrainTrades) return;
        if (
          !spec.motifPatch &&
          !spec.requireLaunchedFromHtf &&
          !spec.trendFilter &&
          passCount === bucketLen
        ) {
          return;
        }
      } else {
        const hasAnyRoomFilter = spec.trades.some(
          (s) => s.entryContext?.wallDistPrice !== undefined && s.entryContext?.wallDistPrice !== null
        );
        if (!hasAnyRoomFilter) return;
        const roomPassAny = spec.trades.filter(
          (s) =>
            Boolean(s.entryContext) &&
            STOP_LOSS_MODES_ORDER.some((sm) => {
              const r = resolveRoomRForSlMode(s, sm).roomR;
              return r === null || r >= spec.minRoomToWallR!;
            })
        );
        if (roomPassAny.length < config.minTrainTrades) return;
        if (
          !spec.motifPatch &&
          !spec.requireLaunchedFromHtf &&
          !spec.trendFilter &&
          roomPassAny.length === bucketLen
        ) {
          return;
        }
      }
    }
    const dedupKey = `${spec.onlyForTrack ?? 'ALL'}|${spec.idKey}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    out.push(spec);
  };

  // Single-pass collection of distinct keys AND matching local bucket indices (0..bucketLen-1)
  const singleParentMap = new Map<string, SubChainParentConstraint>();
  const singleParentLists = new Map<string, number[]>();
  const alignedTfMap = new Map<string, SubChainParentConstraint>();
  const alignedTfLists = new Map<string, number[]>();
  const swapGenLists = new Map<number, number[]>();
  const swapRoleLists = new Map<string, number[]>();
  const swapComboMap = new Map<string, { gen: number; role: string }>();
  const swapComboLists = new Map<string, number[]>();
  const anchorIpSet = new Set<string>();
  const anchorIpLists = new Map<string, number[]>();
  const mouthParentLists = new Map<string, number[]>();
  const dpParentLists = new Map<string, number[]>();
  const ancRoleLists = new Map<string, number[]>();
  let hasEntryContext = false;
  const launchedIdx: number[] = [];
  const alignedTrendIdx: number[] = [];

  for (let i = 0; i < bucketLen; i++) {
    const s = bucket.trades[i];
    const parents = s.passport?.fractalParents;
    if (parents && parents.length > 0) {
      for (let pi = 0; pi < parents.length; pi++) {
        const p = parents[pi];
        const alignedBit = p.aligned ? '1' : '0';
        const k1 = `P:${p.tfTag}:${alignedBit}`;
        if (!singleParentMap.has(k1)) {
          singleParentMap.set(k1, { tfTag: p.tfTag, aligned: p.aligned });
        }
        pushUniqueNum(singleParentLists, k1, i);
        if (p.aligned) {
          if (!alignedTfMap.has(p.tfTag)) {
            alignedTfMap.set(p.tfTag, { tfTag: p.tfTag, aligned: true });
          }
          pushUniqueNum(alignedTfLists, p.tfTag, i);
        }
        const roleKw = extractRoleKeyword(p.role);
        if (roleKw) {
          const k2 = `PR:${p.tfTag}:${alignedBit}:${roleKw}`;
          if (!singleParentMap.has(k2)) {
            singleParentMap.set(k2, { tfTag: p.tfTag, aligned: p.aligned, roleContains: roleKw });
          }
        }
        // Match exact semantics of `p.role.includes(c.roleContains)` for all known keywords
        for (let ki = 0; ki < KNOWN_ROLE_KEYWORDS.length; ki++) {
          const kw = KNOWN_ROLE_KEYWORDS[ki];
          if (p.role.includes(kw)) {
            pushUniqueNum(singleParentLists, `PR:${p.tfTag}:${alignedBit}:${kw}`, i);
          }
        }
      }
    }
    const swapGen = s.identity?.swapGeneration ?? 0;
    const swapRole = s.identity?.swapSourceRole || '';
    if (swapGen > 0) pushUniqueNum(swapGenLists, swapGen, i);
    if (swapRole) pushUniqueNum(swapRoleLists, swapRole, i);
    if (swapGen > 0 && swapRole) {
      const ck = `${swapGen}:${swapRole}`;
      if (!swapComboMap.has(ck)) swapComboMap.set(ck, { gen: swapGen, role: swapRole });
      pushUniqueNum(swapComboLists, ck, i);
    }
    const anchorLabel = s.passport?.anchorIp?.tfLabel ?? '';
    if (anchorLabel) {
      for (const rawTag of anchorLabel.split('+')) {
        const tag = rawTag.trim();
        if (!tag) continue;
        if (tag !== bucket.tfTag) anchorIpSet.add(tag);
        pushUniqueNum(anchorIpLists, tag, i);
      }
    }
    const originTf = s.originSourceTfTag || s.identity?.originRefTfTag || '';
    if (originTf) {
      if (originTf !== bucket.tfTag) anchorIpSet.add(originTf);
      pushUniqueNum(anchorIpLists, originTf, i);
    }
    const mouthTf = s.identity?.mouthParentTfTag || '';
    if (mouthTf) pushUniqueNum(mouthParentLists, mouthTf, i);
    const dpTf = s.identity?.dpRefTfTag || '';
    if (dpTf) pushUniqueNum(dpParentLists, dpTf, i);

    for (let ai = 0; ai < ANCESTOR_ROLES.length; ai++) {
      const ancRole = ANCESTOR_ROLES[ai];
      if (matchesAncestorRole(s, ancRole)) {
        pushUniqueNum(ancRoleLists, ancRole, i);
      }
    }

    if (s.entryContext !== undefined) {
      hasEntryContext = true;
      if (s.entryContext.launchedFromHtfTf) launchedIdx.push(i);
      if (s.entryContext.trendAlignment === 'aligned') alignedTrendIdx.push(i);
    }
  }

  const pushMotif1 = (
    key: string,
    motifPatch: Omit<SubChainMotifSpec, 'id' | 'labelFa' | 'selfCoreRole'>,
    localIdx: number[] | undefined
  ) => {
    if (!localIdx || localIdx.length < config.minTrainTrades || localIdx.length === bucketLen) return;
    const fullKey = `${bucket.baseKey}|${key}`;
    if (seen.has(`ALL|${fullKey}`)) return;
    const trades = toTrades(localIdx);
    const ids = toIds(localIdx);
    onePieceMotifs.push({ key: fullKey, trades, ...(ids ? { ids } : {}), motifPatch });
    tryPush({
      idKey: fullKey,
      kind: 'chain_setup',
      baseBucket: bucket,
      trades,
      ...(ids ? { ids } : {}),
      motifPatch,
      chainBadgeFa: '',
      pieceCount: 1,
      parentOnePieceKeys: [],
    });
  };

  // 1a. Single fractal parents
  for (const [k, c] of [...singleParentMap.entries()].sort((a, b) => codepointCompare(a[0], b[0]))) {
    pushMotif1(k, { parentConstraints: [c] }, singleParentLists.get(k));
  }

  // 1b. Pairs of distinct-TF aligned fractal parents (2-piece)
  const alignedTfs = [...alignedTfMap.keys()].sort(
    (a, b) => (TF_ORDER[a] ?? 99) - (TF_ORDER[b] ?? 99) || codepointCompare(a, b)
  );
  for (let i = 0; i < alignedTfs.length; i++) {
    const list1 = alignedTfLists.get(alignedTfs[i]);
    if (!list1 || list1.length < config.minTrainTrades) continue;
    for (let j = i + 1; j < alignedTfs.length; j++) {
      const list2 = alignedTfLists.get(alignedTfs[j]);
      if (!list2 || list2.length < config.minTrainTrades) continue;
      const c1 = alignedTfMap.get(alignedTfs[i])!;
      const c2 = alignedTfMap.get(alignedTfs[j])!;
      const p1Key = `${bucket.baseKey}|P:${c1.tfTag}:1`;
      const p2Key = `${bucket.baseKey}|P:${c2.tfTag}:1`;
      const subsetIdx = intersectSortedNums(list1, list2);
      if (subsetIdx.length < config.minTrainTrades || subsetIdx.length === bucketLen) continue;
      const ids = toIds(subsetIdx);
      tryPush({
        idKey: `${bucket.baseKey}|PP:${c1.tfTag}+${c2.tfTag}`,
        kind: 'chain_setup',
        baseBucket: bucket,
        trades: toTrades(subsetIdx),
        ...(ids ? { ids } : {}),
        motifPatch: { parentConstraints: [c1, c2] },
        chainBadgeFa: '',
        pieceCount: 2,
        parentOnePieceKeys: [p1Key, p2Key],
      });
    }
  }

  // 1c. Swap chains
  for (const gen of [...swapGenLists.keys()].sort((a, b) => a - b)) {
    pushMotif1(`SWG:${gen}`, { exactSwapGen: gen }, swapGenLists.get(gen));
  }
  for (const role of [...swapRoleLists.keys()].sort(codepointCompare)) {
    pushMotif1(`SWR:${role}`, { swapSourceRole: role }, swapRoleLists.get(role));
  }
  for (const [ck, combo] of [...swapComboMap.entries()].sort((a, b) => codepointCompare(a[0], b[0]))) {
    pushMotif1(
      `SWC:${combo.gen}:${combo.role}`,
      { exactSwapGen: combo.gen, swapSourceRole: combo.role },
      swapComboLists.get(ck)
    );
  }

  // 1d. Anchor IP, Mouth parent, DP parent
  for (const tag of [...anchorIpSet].sort(codepointCompare)) {
    pushMotif1(`IP:${tag}`, { anchorIpTfTag: tag }, anchorIpLists.get(tag));
  }
  for (const tag of [...mouthParentLists.keys()].sort(codepointCompare)) {
    pushMotif1(`MP:${tag}`, { mouthParentTfTag: tag }, mouthParentLists.get(tag));
  }
  for (const tag of [...dpParentLists.keys()].sort(codepointCompare)) {
    pushMotif1(`DP:${tag}`, { dpParentTfTag: tag }, dpParentLists.get(tag));
  }

  // 1e. Causal lineage ancestor role
  for (const ancRole of ANCESTOR_ROLES) {
    pushMotif1(`ANC:${ancRole}`, { ancestorRoleContains: ancRole }, ancRoleLists.get(ancRole));
  }

  // 2. Entry context conditions (only if present on bucket trades)
  if (hasEntryContext) {
    if (launchedIdx.length >= config.minTrainTrades && launchedIdx.length < bucketLen) {
      const ids = toIds(launchedIdx);
      tryPush({
        idKey: `${bucket.baseKey}|CTX:LAUNCH_HTF`,
        kind: 'chain_setup',
        baseBucket: bucket,
        trades: toTrades(launchedIdx),
        ...(ids ? { ids } : {}),
        chainBadgeFa: '',
        requireLaunchedFromHtf: true,
        pieceCount: 1,
        parentOnePieceKeys: [],
      });
    }

    if (alignedTrendIdx.length >= config.minTrainTrades && alignedTrendIdx.length < bucketLen) {
      const ids = toIds(alignedTrendIdx);
      tryPush({
        idKey: `${bucket.baseKey}|CTX:TREND_ALIGNED`,
        kind: 'chain_setup',
        baseBucket: bucket,
        trades: toTrades(alignedTrendIdx),
        ...(ids ? { ids } : {}),
        chainBadgeFa: '',
        trendFilter: 'aligned_only',
        pieceCount: 1,
        parentOnePieceKeys: [],
      });
    }

    const roomTracks = MONTHLY_SCREENER_TRACKS_ORDER.map((track) => ({
      track,
      minR: TRACK_SPECS[track].minRoomR,
    }));
    for (const rt of roomTracks) {
      const roomKey = `${bucket.baseKey}|CTX:ROOM_${rt.minR}R`;
      tryPush({
        idKey: roomKey,
        kind: 'chain_setup',
        baseBucket: bucket,
        trades: bucket.trades,
        ...(bucketIds ? { ids: bucketIds } : {}),
        chainBadgeFa: '',
        minRoomToWallR: rt.minR,
        pieceCount: 1,
        parentOnePieceKeys: [],
        onlyForTrack: rt.track,
      });

      // Max 2-piece combo: 1-piece motif + minRoomToWallR
      for (const m1 of onePieceMotifs) {
        tryPush({
          idKey: `${m1.key}+ROOM_${rt.minR}R`,
          kind: 'chain_setup',
          baseBucket: bucket,
          trades: m1.trades,
          ...(m1.ids ? { ids: m1.ids } : {}),
          motifPatch: m1.motifPatch,
          chainBadgeFa: '',
          minRoomToWallR: rt.minR,
          pieceCount: 2,
          parentOnePieceKeys: [m1.key, roomKey],
          onlyForTrack: rt.track,
        });
      }
    }
  }

  return out;
}

function exitModelsForTrack(
  track: MonthlyScreenerTrack,
  scope: MonthlyScreenerExitScope,
  moneyCfg: DashboardMoneyConfig
): ExitStrategyModel[] {
  if (scope === 'fixed_current') return [moneyCfg.exitModel];
  return scope === 'with_partials' ? TRACK_SPECS[track].partials : TRACK_SPECS[track].pure;
}

type OutcomeColumn = {
  // 0 = open or excluded by minStop, 1 = flat, 2 = win, 3 = loss.
  closed: Uint8Array;
  netMoney: Float64Array;
};

function monthNumber(ms: number) {
  const d = new Date(ms);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

const roomFlagsCache = new WeakMap<SimulatedTradeSetup[], Uint16Array>();

function roomFlagsForPool(devPool: SimulatedTradeSetup[]): Uint16Array {
  const cached = roomFlagsCache.get(devPool);
  if (cached && cached.length === devPool.length) return cached;
  const flags = new Uint16Array(devPool.length);
  for (let i = 0; i < devPool.length; i++) {
    const t = devPool[i];
    const ec = t.entryContext;
    if (!ec) continue;
    let mask = 0;
    if (ec.wallDistPrice !== undefined && ec.wallDistPrice !== null) {
      mask |= ROOM_HAS_WALL_BIT;
    }
    for (let m = 0; m < STOP_LOSS_MODES_ORDER.length; m++) {
      const r = resolveRoomRForSlMode(t, STOP_LOSS_MODES_ORDER[m]).roomR;
      if (r === null || r >= 2) mask |= 1 << m;
      if (r === null || r >= 3) mask |= 1 << (4 + m);
      if (r === null || r >= 4) mask |= 1 << (8 + m);
    }
    flags[i] = mask;
  }
  roomFlagsCache.set(devPool, flags);
  return flags;
}

// Only an already-purged dev pool may reach this function. Columns are built lazily:
// switching to partial exits retains all existing fixed-R columns.
export function buildScreenerOutcomeMatrix(
  devPool: SimulatedTradeSetup[], rangeFromMs: number, rangeToMs: number, moneyCfg: DashboardMoneyConfig,
) {
  const firstMonth = monthNumber(rangeFromMs);
  const firstWeek = weekStartMsUtc(rangeFromMs);
  const monthIdx = new Int32Array(devPool.length);
  const weekIdx = new Int32Array(devPool.length);
  const index = new Map<SimulatedTradeSetup, number>();
  for (let i = 0; i < devPool.length; i++) {
    const t = devPool[i];
    index.set(t, i);
    monthIdx[i] = monthNumber(t.entryTimeMs) - firstMonth;
    weekIdx[i] = (weekStartMsUtc(t.entryTimeMs) - firstWeek) / 604_800_000;
  }
  const roomFlags = roomFlagsForPool(devPool);
  const candidatesCache = new Map<string, CandidateSpec[]>();
  const columns = new Map<string, OutcomeColumn>();
  function column(slMode: StopLossMode, exitModel: ExitStrategyModel) {
    const key = slMode + '/' + exitModel;
    const cached = columns.get(key);
    if (cached) return cached;
    const closed = new Uint8Array(devPool.length);
    const netMoney = new Float64Array(devPool.length);
    scanPortfolioOutcomes(devPool, {...moneyCfg, slModeOverride:slMode, exitModel}, (i, net, outcome) => {
      closed[i] = outcome === 'win' ? 2 : outcome === 'loss' ? 3 : 1;
      netMoney[i] = net;
    });
    const data = { closed, netMoney };
    columns.set(key, data);
    return data;
  }

  const start = portfolioStartingBalance(moneyCfg);
  const months = countUtcCalendarMonths(rangeFromMs, rangeToMs);
  const sums = new Float64Array(months);
  const monthCounts = new Int32Array(months);
  function summarize(
    indices: Int32Array,
    slMode: StopLossMode,
    exitModel: ExitStrategyModel,
    minMonthTrades = 1
  ) {
    const { closed, netMoney } = column(slMode, exitModel);
    let balance = start, wins = 0, losses = 0, closedTrades = 0;
    let grossProfit = 0, grossLoss = 0, maxWin = 0;
    sums.fill(0);
    monthCounts.fill(0);
    // Candidate arrays retain the exact stable entry order of the full simulation.
    for (const i of indices) {
      const status = closed[i];
      if (!status) continue;
      closedTrades++;
      if (status === 2) wins++;
      if (status === 3) losses++;
      const net = netMoney[i];
      if (net >= 0) grossProfit += net;
      else grossLoss += Math.abs(net);
      balance = r2(balance + net);
      if (net > maxWin) maxWin = net;
      const m = monthIdx[i];
      if (m >= 0 && m < months) {
        sums[m] += net;
        monthCounts[m] += 1;
      }
    }
    let activeMonths = 0, profitableMonths = 0, qualifiedWinMonths = 0;
    for (let m = 0; m < months; m++) {
      if (!monthCounts[m]) continue;
      activeMonths++;
      const s = sums[m];
      if (s > 0.005 || (s >= 0 && Number(s.toFixed(2)) > 0)) {
        profitableMonths++;
        if (monthCounts[m] >= minMonthTrades) qualifiedWinMonths++;
      }
    }
    return {
      ...closedTradeMetrics(start, balance, wins, losses, grossProfit, grossLoss),
      closedTrades,
      maxWin,
      activeMonths,
      monthlyPct: positiveMonthsPct(profitableMonths, activeMonths) ?? 0,
      qualifiedMonthlyPct: positiveMonthsPct(qualifiedWinMonths, activeMonths) ?? 0,
    };
  }
  // Full simulation is still needed for drawdown and scores. Retain the small
  // report only, never the equity curve, candidate object or evaluated trades.
  type Summary = Omit<EvaluatedCandidateStats, 'candidate'>;
  const reports = new Map<string, {ids: Int32Array; value: Summary}>();
  const limit = 250_000;
  let retained = 0;
  const copy = (s: Summary): Summary => ({...s, matchedDevTradeIds:s.matchedDevTradeIds.slice(),
    monthlyCells:s.monthlyCells.map(c => ({...c}))});
  function readReport(key: string, ids: Int32Array) {
    const saved = reports.get(key);
    if (!saved || saved.ids.length !== ids.length) return;
    for (let i=0; i<ids.length; i++) if (ids[i] !== saved.ids[i]) return;
    reports.delete(key);
    reports.set(key, saved);
    return copy(saved.value);
  }
  function saveReport(key: string, ids: Int32Array, {candidate, ...value}: EvaluatedCandidateStats) {
    if (ids.length > limit) return;
    const previous = reports.get(key);
    if (previous) {
      retained -= previous.ids.length;
      reports.delete(key);
    }
    for (const [oldKey, old] of reports) {
      if (reports.size < 1024 && retained + ids.length <= limit) break;
      retained -= old.ids.length;
      reports.delete(oldKey);
    }
    reports.set(key, {ids, value:copy(value)});
    retained += ids.length;
  }
  return { devPool, index, monthIdx, weekIdx, roomFlags, candidatesCache, summarize, readReport, saveReport };
}

type OutcomeMatrix = ReturnType<typeof buildScreenerOutcomeMatrix>;
const matrices = new WeakMap<SimulatedTradeSetup[], {signature: string; matrix: OutcomeMatrix}>();

function matrixFor(pool: SimulatedTradeSetup[], from: number, to: number, money: DashboardMoneyConfig) {
  const signature = JSON.stringify([from, to, money]);
  const cached = matrices.get(pool);
  if (cached?.signature === signature) return cached.matrix;
  const matrix = buildScreenerOutcomeMatrix(pool, from, to, money);
  matrices.set(pool, {signature, matrix});
  return matrix;
}

type CandidateGate = {
  closedTrades: number; activeMonths: number; monthlyPct: number; qualifiedMonthlyPct: number;
  winRate: number; netProfit: number; profitFactor: number; maxWin: number;
};

function gateFailure(k: CandidateGate, config: MonthlyScreenerConfig, track: MonthlyScreenerTrack,
  slCount: number, positiveSlCount: number): EvaluatedCandidateStats['failReason'] {
  if (k.closedTrades < config.minTrainTrades) return 'minTrades';
  if (k.activeMonths < config.minActiveMonths) return 'activeMonths';
  if (k.qualifiedMonthlyPct + EPS < config.minProfitableMonthsPct) return 'monthlyPct';
  if (track === 'rr_1to2' && k.winRate + EPS < config.minHighWrPct) return 'winRate';
  const siblingOk = slCount <= 1 || (k.netProfit > 0 && positiveSlCount >= 2);
  const dropTop1Ok = track === 'rr_1to2' || k.closedTrades < 8 || k.netProfit - k.maxWin >= -EPS;
  return k.netProfit > 0 && k.profitFactor >= MIN_PROFIT_FACTOR && siblingOk && dropTop1Ok
    ? null : 'antiLuck';
}

function evaluateCandidateOnTrack(params: {
  matrix?: OutcomeMatrix;
  candidate: CandidateSpec;
  track: MonthlyScreenerTrack;
  slModes: StopLossMode[];
  exitModels: ExitStrategyModel[];
  rangeFromMs: number;
  rangeToMs: number;
  config: MonthlyScreenerConfig;
  moneyCfg: DashboardMoneyConfig;
}): EvaluatedCandidateStats {
  const { candidate, track, slModes, exitModels, rangeFromMs, rangeToMs, config, moneyCfg } = params;
  const matrix = params.matrix;
  const tradesBySlMode = new Map<StopLossMode, SimulatedTradeSetup[]>();
  const idsBySlMode = new Map<StopLossMode, Int32Array>();

  if (matrix) {
    const baseIds =
      candidate.ids ?? Int32Array.from(candidate.trades, (trade) => matrix.index.get(trade)!);
    const minR = candidate.minRoomToWallR;
    const shift = minR ? roomShiftForMinR(minR) : -1;
    for (const sm of slModes) {
      if (!minR) {
        idsBySlMode.set(sm, baseIds);
      } else if (shift >= 0) {
        const slIdx = STOP_LOSS_MODES_ORDER.indexOf(sm);
        const bit = 1 << (shift + slIdx);
        const rf = matrix.roomFlags;
        let count = 0;
        for (let k = 0; k < baseIds.length; k++) {
          if (rf[baseIds[k]] & bit) count++;
        }
        if (count === baseIds.length) {
          idsBySlMode.set(sm, baseIds);
        } else {
          const filtered = new Int32Array(count);
          let w = 0;
          for (let k = 0; k < baseIds.length; k++) {
            const id = baseIds[k];
            if (rf[id] & bit) filtered[w++] = id;
          }
          idsBySlMode.set(sm, filtered);
        }
      } else {
        const filtered: number[] = [];
        for (let k = 0; k < baseIds.length; k++) {
          const s = matrix.devPool[baseIds[k]];
          if (!s.entryContext) continue;
          const r = resolveRoomRForSlMode(s, sm).roomR;
          if (r === null || r >= minR) filtered.push(baseIds[k]);
        }
        idsBySlMode.set(sm, Int32Array.from(filtered));
      }
    }
  } else {
    for (const sm of slModes) {
      if (!candidate.minRoomToWallR) {
        tradesBySlMode.set(sm, candidate.trades);
      } else {
        const minR = candidate.minRoomToWallR;
        tradesBySlMode.set(
          sm,
          candidate.trades.filter((s) => {
            if (!s.entryContext) return false;
            const r = resolveRoomRForSlMode(s, sm).roomR;
            return r === null || r >= minR;
          })
        );
      }
    }
  }

  let bestPass: EvaluatedCandidateStats | null = null;
  let bestAny: EvaluatedCandidateStats | null = null;

  // Track highest stage reached across all `(slMode, exitModel)` pairs for accurate funnel diagnostics
  const FAIL_RANK = {
    minTrades: 1,
    activeMonths: 2,
    monthlyPct: 3,
    winRate: 4,
    antiLuck: 5,
  } as const;
  let furthestFail: NonNullable<EvaluatedCandidateStats['failReason']> = 'minTrades';

  const recordFail = (reason: NonNullable<EvaluatedCandidateStats['failReason']>) => {
    if (FAIL_RANK[reason] > FAIL_RANK[furthestFail]) furthestFail = reason;
  };

  const complete = (slMode: StopLossMode, exitModel: ExitStrategyModel) => {
    let trades = tradesBySlMode.get(slMode);
    if (!trades && matrix) {
      const ids = idsBySlMode.get(slMode)!;
      const arr = new Array<SimulatedTradeSetup>(ids.length);
      for (let k = 0; k < ids.length; k++) arr[k] = matrix.devPool[ids[k]];
      trades = arr;
      tradesBySlMode.set(slMode, trades);
    }
    const sim = computePortfolioSimulation(trades!, {
      ...moneyCfg, exitModel, slModeOverride: slMode, zoneFilter: null, usePerRuleModels: false,
    });
    const stag = computeStagnationStats(sim.evaluatedTrades, rangeFromMs, rangeToMs);
    const weekly = computeWeeklyStats(sim.evaluatedTrades, rangeFromMs, rangeToMs);
    return { sim, stag, weekly };
  };
  const minMonthTrades = Math.max(1, Math.floor(config.minTradesPerMonth ?? 1));
  for (const exitModel of exitModels) {
    const pairs = slModes.map(slMode => {
      if (matrix) {
        const ids = idsBySlMode.get(slMode)!;
        return {slMode, gate: matrix.summarize(ids, slMode, exitModel, minMonthTrades), full: null};
      }
      const full = complete(slMode, exitModel);
      let maxWin = 0;
      for (const t of full.sim.evaluatedTrades) {
        if (t.isClosed !== false && t.netMoney > maxWin) maxWin = t.netMoney;
      }
      const qualifiedWinMonths = full.stag.monthlyCells.filter(
        (c) => c.state === 'profit' && c.trades >= minMonthTrades
      ).length;
      const qualifiedMonthlyPct = positiveMonthsPct(qualifiedWinMonths, full.stag.activeMonths) ?? 0;
      const gate = {
        ...full.sim.kpis,
        maxWin,
        activeMonths: full.stag.activeMonths,
        monthlyPct: full.stag.profitableMonthsPct ?? 0,
        qualifiedMonthlyPct,
      };
      return {slMode, gate, full};
    });
    const positiveSlCount = pairs.filter(p => p.gate.netProfit > 0).length;
    for (const {slMode, gate, full} of pairs) {
      const failReason = gateFailure(gate, config, track, slModes.length, positiveSlCount);
      if (failReason && matrix) {
        recordFail(failReason);
        continue;
      }
      const ids = matrix ? idsBySlMode.get(slMode) : undefined;
      const reportKey = track + '/' + slMode + '/' + exitModel + '/' + candidate.idKey;
      const reusable = matrix && ids && matrix.readReport(reportKey, ids);
      if (reusable) {
        if (!bestPass || reusable.score > bestPass.score) bestPass = {candidate, ...reusable};
        continue;
      }
      const { sim, stag, weekly } = full ?? complete(slMode, exitModel);
      const k = sim.kpis;
      const monthlyPct = stag.profitableMonthsPct ?? 0;
      const rawScore =
        monthlyPct * 1.5 +
        Math.min(5, k.profitFactor) * 25 +
        (k.netProfit / Math.max(25, k.maxEquityDdMoney || 25)) * 40 +
        (track !== 'rr_1to2' && exitModel === TRACK_SPECS[track].pure[0] ? 8 : 0);
      const sampleWeight = Math.min(1.5, Math.sqrt(Math.max(1, k.closedTrades) / 25));
      const score = rawScore > 0 ? rawScore * sampleWeight : rawScore;

      const stat: EvaluatedCandidateStats = {
        candidate,
        passed: failReason === null,
        failReason,
        slMode,
        exitModel,
        trades: k.closedTrades,
        wins: k.wins,
        losses: k.losses,
        winRate: k.winRate,
        profitFactor: k.profitFactor,
        netMoney: k.netProfit,
        avgR: k.avgTradeR,
        maxEquityDdPct: k.maxEquityDdPct,
        activeMonths: stag.activeMonths,
        profitableMonths: stag.profitableMonths,
        totalMonths: stag.totalMonths,
        profitableMonthsPct: monthlyPct,
        activeWeeks: weekly.activeWeeks,
        profitableWeeks: weekly.profitableWeeks,
        totalWeeks: weekly.totalWeeks,
        maxStagnationDays: stag.maxStagnationDays,
        monthlyCells: stag.monthlyCells,
        matchedDevTradeIds: sim.evaluatedTrades.map((t) => t.setup.id),
        score,
      };

      if (matrix && ids && stat.passed) matrix.saveReport(reportKey, ids, stat);
      if (!bestAny || stat.score > bestAny.score) {
        bestAny = stat;
      }
      if (stat.passed) {
        if (!bestPass || stat.score > bestPass.score) {
          bestPass = stat;
        }
      } else if (failReason) {
        recordFail(failReason);
      }
    }
  }

  if (bestPass) return bestPass;
  if (bestAny) {
    return { ...bestAny, passed: false, failReason: furthestFail };
  }
  return {
    candidate,
    passed: false,
    failReason: furthestFail,
    slMode: slModes[0],
    exitModel: exitModels[0],
    trades: 0,
    wins: 0,
    losses: 0,
    winRate: 0,
    profitFactor: 0,
    netMoney: 0,
    avgR: 0,
    maxEquityDdPct: 0,
    activeMonths: 0,
    profitableMonths: 0,
    totalMonths: countUtcCalendarMonths(rangeFromMs, rangeToMs),
    profitableMonthsPct: 0,
    activeWeeks: 0,
    profitableWeeks: 0,
    totalWeeks: 0,
    maxStagnationDays: 0,
    monthlyCells: [],
    matchedDevTradeIds: [],
    score: -Infinity,
  };
}

function formatUpliftFa(
  track: MonthlyScreenerTrack,
  best: EvaluatedCandidateStats,
  base: EvaluatedCandidateStats | undefined
): string {
  if (best.candidate.kind === 'base_zone' || !base) return '';
  if (track === 'rr_1to2') {
    const wrPart = `WR از ${Math.round(base.winRate)}٪ ⬅ ${Math.round(best.winRate)}٪`;
    if (Math.round(base.profitableMonthsPct) !== Math.round(best.profitableMonthsPct)) {
      return `${wrPart} · ماه مثبت ${Math.round(base.profitableMonthsPct)}٪ ⬅ ${Math.round(best.profitableMonthsPct)}٪`;
    }
    return wrPart;
  }
  const pfPart = `PF از ${base.profitFactor.toFixed(2)} ⬅ ${best.profitFactor.toFixed(2)}`;
  if (Math.round(base.profitableMonthsPct) !== Math.round(best.profitableMonthsPct)) {
    return `${pfPart} · ماه مثبت ${Math.round(base.profitableMonthsPct)}٪ ⬅ ${Math.round(best.profitableMonthsPct)}٪`;
  }
  return pfPart;
}

function beatsReference(
  track: MonthlyScreenerTrack,
  stat: EvaluatedCandidateStats,
  ref: EvaluatedCandidateStats
): boolean {
  if (track === 'rr_1to2') {
    return (
      stat.winRate + EPS >= ref.winRate + 4 ||
      (stat.profitableMonthsPct + EPS >= ref.profitableMonthsPct + 10 &&
        stat.profitFactor + EPS >= ref.profitFactor)
    );
  }
  return (
    stat.profitFactor + EPS >= ref.profitFactor + 0.2 ||
    stat.profitableMonthsPct + EPS >= ref.profitableMonthsPct + 10
  );
}

function runTrackScreening(params: {
  matrix?: OutcomeMatrix;
  track: MonthlyScreenerTrack;
  candidates: CandidateSpec[];
  rangeFromMs: number;
  rangeToMs: number;
  config: MonthlyScreenerConfig;
  moneyCfg: DashboardMoneyConfig;
  onProgress?: (pct: number, detailFa: string) => void;
  progressRange?: [number, number];
}): { rows: MonthlyScreenerRow[]; funnel: MonthlyScreenerFunnel } {
  const { track, candidates, rangeFromMs, rangeToMs, config, moneyCfg, onProgress, progressRange } = params;
  const slModes: StopLossMode[] =
    config.exitSearchScope === 'fixed_current'
      ? [moneyCfg.slModeOverride ?? 'atr_buffer']
      : [...STOP_LOSS_MODES_ORDER];
  const exitModels = exitModelsForTrack(track, config.exitSearchScope, moneyCfg);

  const trackCandidates = candidates.filter(
    (c) => !c.onlyForTrack || c.onlyForTrack === track
  );

  const funnel: MonthlyScreenerFunnel = {
    totalCandidates: trackCandidates.length,
    baseCandidates: trackCandidates.filter((c) => c.kind === 'base_zone').length,
    chainCandidates: trackCandidates.filter((c) => c.kind === 'chain_setup').length,
    passedCount: 0,
    failedMinTrades: 0,
    failedActiveMonths: 0,
    failedMonthlyPct: 0,
    failedWinRate: 0,
    failedAntiLuck: 0,
  };

  const baseRawByKey = new Map<string, EvaluatedCandidateStats>();
  const passingStats: EvaluatedCandidateStats[] = [];
  const totalCount = Math.max(1, trackCandidates.length);
  const trackLabelFa =
    track === 'rr_1to2'
      ? 'گزارش ۱:۲ وین‌ریت بالا'
      : `گزارش ${MONTHLY_SCREENER_TRACK_LABELS_FA[track]} ریوارد`;
  const [pStart, pEnd] = progressRange ?? [0, 100];
  let lastEmittedPct = -1;

  for (let idx = 0; idx < trackCandidates.length; idx++) {
    const cand = trackCandidates[idx];
    const stat = evaluateCandidateOnTrack({
      matrix: params.matrix,
      candidate: cand,
      track,
      slModes,
      exitModels,
      rangeFromMs,
      rangeToMs,
      config,
      moneyCfg,
    });
    if (onProgress && (idx === 0 || idx === trackCandidates.length - 1 || idx % 10 === 0)) {
      const pct = Math.round(pStart + ((idx + 1) / totalCount) * (pEnd - pStart));
      if (pct > lastEmittedPct || idx === trackCandidates.length - 1) {
        lastEmittedPct = pct;
        onProgress(pct, `${trackLabelFa} — بررسی ${idx + 1} از ${trackCandidates.length} کاندید`);
      }
    }
    if (cand.kind === 'base_zone') {
      baseRawByKey.set(cand.baseBucket.baseKey, stat);
    }
    if (stat.passed) {
      passingStats.push(stat);
    } else {
      switch (stat.failReason) {
        case 'minTrades':
          funnel.failedMinTrades += 1;
          break;
        case 'activeMonths':
          funnel.failedActiveMonths += 1;
          break;
        case 'monthlyPct':
          funnel.failedMonthlyPct += 1;
          break;
        case 'winRate':
          funnel.failedWinRate += 1;
          break;
        default:
          funnel.failedAntiLuck += 1;
          break;
      }
    }
  }

  // First pass: keep base_zone rows and chain_setup rows showing uplift over passed base_zone (or reviving failed base)
  const acceptedAfterBase: EvaluatedCandidateStats[] = [];
  const acceptedOnePieceById = new Map<string, EvaluatedCandidateStats>();

  for (const stat of passingStats) {
    if (stat.candidate.kind === 'base_zone') {
      acceptedAfterBase.push(stat);
      continue;
    }
    const base = baseRawByKey.get(stat.candidate.baseBucket.baseKey);
    const keep = !(base && base.passed) || beatsReference(track, stat, base);
    if (!keep) {
      funnel.failedAntiLuck += 1;
      continue;
    }
    acceptedAfterBase.push(stat);
    if (stat.candidate.pieceCount === 1) {
      acceptedOnePieceById.set(stat.candidate.idKey, stat);
    }
  }

  // Second pass: Occam pruning for 2-piece chains that don't clear the uplift threshold over an accepted 1-piece parent
  const finalStats: EvaluatedCandidateStats[] = [];
  for (const stat of acceptedAfterBase) {
    if (stat.candidate.kind === 'chain_setup' && stat.candidate.pieceCount >= 2) {
      let dominated = false;
      for (const pk of stat.candidate.parentOnePieceKeys) {
        const p = acceptedOnePieceById.get(pk);
        if (p && !beatsReference(track, stat, p)) {
          dominated = true;
          break;
        }
      }
      if (dominated) {
        funnel.failedAntiLuck += 1;
        continue;
      }
    }
    finalStats.push(stat);
  }

  funnel.passedCount = finalStats.length;

  const rows: MonthlyScreenerRow[] = finalStats
    .sort((a, b) => b.score - a.score || codepointCompare(a.candidate.idKey, b.candidate.idKey))
    .map((stat) => {
      const { titleFa, chainBadgeFa } = buildChainTitleAndBadge(stat.candidate);
      let base = baseRawByKey.get(stat.candidate.baseBucket.baseKey);
      // A surviving chain may reference the best *rejected* base in its uplift text.
      // Only then do we need its exact drawdown-dependent score and tie order.
      if (params.matrix && base && !base.passed && base.score === -Infinity) {
        base = evaluateCandidateOnTrack({candidate:base.candidate, track, slModes, exitModels,
          rangeFromMs, rangeToMs, config, moneyCfg});
        baseRawByKey.set(stat.candidate.baseBucket.baseKey, base);
      }
      const rule = buildRuleForCandidate(stat.candidate, stat.slMode, stat.exitModel, track, titleFa);
      return {
        id: `${track}:${stat.candidate.idKey}`,
        track,
        kind: stat.candidate.kind,
        baseZoneKey: stat.candidate.baseBucket.baseKey,
        titleFa,
        chainBadgeFa,
        upliftSummaryFa: formatUpliftFa(track, stat, base),
        grouping: config.grouping,
        slMode: stat.slMode,
        exitModel: stat.exitModel,
        trades: stat.trades,
        wins: stat.wins,
        losses: stat.losses,
        winRate: stat.winRate,
        profitFactor: stat.profitFactor,
        netMoney: stat.netMoney,
        avgR: stat.avgR,
        maxEquityDdPct: stat.maxEquityDdPct,
        activeMonths: stat.activeMonths,
        profitableMonths: stat.profitableMonths,
        totalMonths: stat.totalMonths,
        profitableMonthsPct: stat.profitableMonthsPct,
        activeWeeks: stat.activeWeeks,
        profitableWeeks: stat.profitableWeeks,
        totalWeeks: stat.totalWeeks,
        maxStagnationDays: stat.maxStagnationDays,
        monthlyCells: stat.monthlyCells,
        matchedDevTradeIds: stat.matchedDevTradeIds,
        score: stat.score,
        rule,
      };
    });

  return { rows, funnel };
}

function buildAllScreenerCandidates(
  devPool: SimulatedTradeSetup[],
  config: MonthlyScreenerConfig,
  matrix?: OutcomeMatrix
): CandidateSpec[] {
  const candKey = `${config.grouping}|${config.includeChains ? 1 : 0}|${config.minTrainTrades}|${config.side}|${[...config.allowedTfs].sort().join(',')}`;
  const cached = matrix?.candidatesCache.get(candKey);
  if (cached) return cached;

  const allowedTfSet = new Set(config.allowedTfs);
  const filteredDev = devPool
    .filter((s) => {
      const tfTag = s.tfTag || 'M5';
      if (allowedTfSet.size > 0 && !allowedTfSet.has(tfTag)) return false;
      if (config.side === 'BUY' && !s.isBuy) return false;
      if (config.side === 'SELL' && s.isBuy) return false;
      return true;
    })
    .sort((a, b) => a.entryTimeMs - b.entryTimeMs || codepointCompare(a.id ?? '', b.id ?? ''));

  const bucketMap = new Map<string, BaseBucket>();
  const bucketIdxMap = matrix ? new Map<string, number[]>() : null;
  for (const s of filteredDev) {
    const tfTag = s.tfTag || 'M5';
    const sideDir: 'BUY' | 'SELL' = s.isBuy ? 'BUY' : 'SELL';
    let baseKey: string;
    if (config.grouping === 'core_role') {
      const coreRole = resolveCoreRoleOfTarget(s);
      baseKey = `${tfTag} ${s.isBuy ? '▲' : '▼'} ${coreRole}`;
      let b = bucketMap.get(baseKey);
      if (!b) {
        b = {
          baseKey,
          tfTag,
          side: sideDir,
          coreRole,
          trades: [],
          makeBaseRule: () => ({
            id: `CORE_${tfTag}_${sideDir}_${coreRole}`,
            label: baseKey,
            allowedTfs: [tfTag],
            allowedHours: [...ALL_24_HOURS],
            side: sideDir,
            selectedZoneKeys: [],
            grouping: 'tf_role_family',
            requiredMotif: {
              id: `CORE:${tfTag}:${sideDir}:${coreRole}`,
              labelFa: baseKey,
              selfCoreRole: coreRole,
            },
          }),
        };
        bucketMap.set(baseKey, b);
      }
      b.trades.push(s);
    } else {
      baseKey = nodeGroupKeyOf(s, config.grouping);
      const grouping = config.grouping;
      let b = bucketMap.get(baseKey);
      if (!b) {
        b = {
          baseKey,
          tfTag,
          side: sideDir,
          trades: [],
          makeBaseRule: () => ({
            id: `BASE_${grouping}_${baseKey}`,
            label: baseKey,
            allowedTfs: [tfTag],
            allowedHours: [...ALL_24_HOURS],
            side: sideDir,
            selectedZoneKeys: [baseKey],
            grouping,
          }),
        };
        bucketMap.set(baseKey, b);
      } else if (b.side !== 'ALL' && b.side !== sideDir) {
        b.side = 'ALL';
      }
      b.trades.push(s);
    }
    if (matrix && bucketIdxMap) {
      let arr = bucketIdxMap.get(baseKey);
      if (!arr) {
        arr = [];
        bucketIdxMap.set(baseKey, arr);
      }
      arr.push(matrix.index.get(s)!);
    }
  }

  const allCandidates: CandidateSpec[] = [];
  for (const bucket of [...bucketMap.values()].sort((a, b) => codepointCompare(a.baseKey, b.baseKey))) {
    if (bucketIdxMap) {
      bucket.tradeIndices = Int32Array.from(bucketIdxMap.get(bucket.baseKey)!);
    }
    const generated = generateCandidatesForBucket(bucket, config, matrix?.roomFlags);
    for (const c of generated) allCandidates.push(c);
  }

  if (matrix) {
    if (matrix.candidatesCache.size >= 16) {
      const oldestKey = matrix.candidatesCache.keys().next().value;
      if (oldestKey !== undefined) matrix.candidatesCache.delete(oldestKey);
    }
    matrix.candidatesCache.set(candKey, allCandidates);
  }
  return allCandidates;
}

/**
 * Pure 80%-only monthly screener. Intentionally does NOT accept `vaultPool` so zero
 * selection bias or data leakage can enter base-zone or sub-chain discovery.
 */
export function screenMonthlyZonesAndChains(params: {
  /** Disable to compare against full candidate simulations. */
  useMatrix?: boolean;
  devPool: SimulatedTradeSetup[];
  minTimeMs: number;
  cutoffMs: number;
  config: MonthlyScreenerConfig;
  moneyCfg: DashboardMoneyConfig;
  onProgress?: (pct: number, detailFa: string) => void;
}): MonthlyScreenerResult {
  const { minTimeMs, cutoffMs, config, moneyCfg, onProgress } = params;
  onProgress?.(2, 'در حال ساخت نواحی پایه و زنجیره‌های تودرتو...');
  const rangeFromMs = minTimeMs;
  const rangeToMs = Math.max(minTimeMs, cutoffMs - 1);
  const totalCalendarMonths = countUtcCalendarMonths(rangeFromMs, rangeToMs);

  const matrix = params.useMatrix === false || !(rangeFromMs > 0 && rangeToMs >= rangeFromMs)
    ? undefined : matrixFor(params.devPool, rangeFromMs, rangeToMs, moneyCfg);
  const allCandidates = buildAllScreenerCandidates(params.devPool, config, matrix);

  const progressRanges: Array<[number, number]> = [
    [5, 24],
    [24, 43],
    [43, 62],
    [62, 81],
    [81, 99],
  ];
  const tracks = {} as MonthlyScreenerResult['tracks'];
  MONTHLY_SCREENER_TRACKS_ORDER.forEach((track, i) => {
    tracks[track] = runTrackScreening({
      matrix,
      track,
      candidates: allCandidates,
      rangeFromMs,
      rangeToMs,
      config,
      moneyCfg,
      onProgress,
      progressRange: progressRanges[i],
    });
  });
  onProgress?.(100, 'آماده‌سازی ۵ گزارش نهایی...');

  return {
    config,
    rangeFromMs,
    rangeToMs,
    totalCalendarMonths,
    tracks,
    highWrRows: tracks.rr_1to2.rows,
    highRrRows: tracks.rr_1to6.rows,
    highWrFunnel: tracks.rr_1to2.funnel,
    highRrFunnel: tracks.rr_1to6.funnel,
  };
}

/**
 * Cooperative async wrapper for the Node.js analytics sidecar: runs directly on
 * the in-memory `devPool` (zero `structuredClone` overhead) while yielding to the
 * event loop between tracks so progress polling and cancellation stay responsive.
 */
export async function screenMonthlyZonesAndChainsAsync(params: {
  devPool: SimulatedTradeSetup[];
  minTimeMs: number;
  cutoffMs: number;
  config: MonthlyScreenerConfig;
  moneyCfg: DashboardMoneyConfig;
  onProgress?: (pct: number, detailFa: string) => void;
  isCancelled?: () => boolean;
}): Promise<MonthlyScreenerResult> {
  const { minTimeMs, cutoffMs, config, moneyCfg, onProgress, isCancelled } = params;
  const yieldTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const checkCancelled = () => {
    if (isCancelled?.()) throw new Error('JOB_CANCELLED');
  };

  onProgress?.(2, 'در حال ساخت نواحی پایه و زنجیره‌های تودرتو...');
  await yieldTick();
  checkCancelled();

  const rangeFromMs = minTimeMs;
  const rangeToMs = Math.max(minTimeMs, cutoffMs - 1);
  const totalCalendarMonths = countUtcCalendarMonths(rangeFromMs, rangeToMs);

  const matrix = !(rangeFromMs > 0 && rangeToMs >= rangeFromMs)
    ? undefined
    : matrixFor(params.devPool, rangeFromMs, rangeToMs, moneyCfg);
  const allCandidates = buildAllScreenerCandidates(params.devPool, config, matrix);

  const progressRanges: Array<[number, number]> = [
    [5, 24],
    [24, 43],
    [43, 62],
    [62, 81],
    [81, 99],
  ];
  const tracks = {} as MonthlyScreenerResult['tracks'];
  for (let i = 0; i < MONTHLY_SCREENER_TRACKS_ORDER.length; i++) {
    await yieldTick();
    checkCancelled();
    const track = MONTHLY_SCREENER_TRACKS_ORDER[i];
    tracks[track] = runTrackScreening({
      matrix,
      track,
      candidates: allCandidates,
      rangeFromMs,
      rangeToMs,
      config,
      moneyCfg,
      onProgress,
      progressRange: progressRanges[i],
    });
  }
  onProgress?.(100, 'آماده‌سازی ۵ گزارش نهایی...');

  return {
    config,
    rangeFromMs,
    rangeToMs,
    totalCalendarMonths,
    tracks,
    highWrRows: tracks.rr_1to2.rows,
    highRrRows: tracks.rr_1to6.rows,
    highWrFunnel: tracks.rr_1to2.funnel,
    highRrFunnel: tracks.rr_1to6.funnel,
  };
}

function buildFilterFromRules(rules: ZoneFilterRule[]): ZoneFilterFields | null {
  if (rules.length === 0) return null;
  const tfSet = new Set<string>();
  for (const r of rules) {
    for (const tf of r.allowedTfs) tfSet.add(tf);
  }
  return {
    allowedTfs: [...tfSet],
    allowedHours: [...ALL_24_HOURS],
    side: 'ALL',
    selectedZoneKeys: [],
    grouping: 'tf_role_family',
    rules,
  };
}

/**
 * Evaluates selected 80% rules once on the locked 20% vault under strict First-Match-Wins
 * specificity priority (more specific sub-chains override broader base zones).
 */
export function evaluateMonthlyScreenerVault(params: {
  selectedRows: MonthlyScreenerRow[];
  vaultPool: SimulatedTradeSetup[];
  cutoffMs: number;
  maxTimeMs: number;
  moneyCfg: DashboardMoneyConfig;
  devTradesCount: number;
  purgedBoundaryCount: number;
}): MonthlyScreenerVaultReport {
  const { selectedRows, vaultPool, cutoffMs, maxTimeMs, moneyCfg, devTradesCount, purgedBoundaryCount } = params;
  const prioritized = [...selectedRows].sort(
    (a, b) => b.score - a.score || codepointCompare(a.id, b.id)
  );

  const seenRuleSigs = new Set<string>();
  let orderedRules: ZoneFilterRule[] = [];
  for (const row of prioritized) {
    const sig = canonicalRuleSignature(row.rule);
    if (seenRuleSigs.has(sig)) continue;
    seenRuleSigs.add(sig);
    orderedRules = upsertRuleSortedBySpecificity(orderedRules, row.rule);
  }

  const combinedFilter = buildFilterFromRules(orderedRules);
  const summary = evaluateBasketOnLockbox({
    vaultPool,
    cutoffMs,
    maxTimeMs,
    moneyCfg,
    zoneFilter: combinedFilter,
    usePerRuleModels: true,
    visibleTradesCount: devTradesCount,
    purgedBoundaryCount,
  });

  const perTrackVaultSummary: MonthlyScreenerVaultReport['perTrackVaultSummary'] = {};
  for (const track of MONTHLY_SCREENER_TRACKS_ORDER) {
    if (!selectedRows.some((p) => p.track === track)) continue;
    const trackRules = orderedRules.filter((r) =>
      prioritized.some((p) => p.track === track && p.rule.id === r.id)
    );
    perTrackVaultSummary[track] = evaluateBasketOnLockbox({
      vaultPool,
      cutoffMs,
      maxTimeMs,
      moneyCfg,
      zoneFilter: buildFilterFromRules(trackRules),
      usePerRuleModels: true,
      visibleTradesCount: devTradesCount,
      purgedBoundaryCount,
    });
  }
  const highWrVaultSummary = perTrackVaultSummary.rr_1to2 ?? null;
  const highRrVaultSummary = perTrackVaultSummary.rr_1to6 ?? null;

  const perRowVault: MonthlyScreenerPerRowVault[] = selectedRows.map((row) => {
    const rowFilter = buildFilterFromRules([row.rule]);
    const sim = computePortfolioSimulation(vaultPool, {
      ...moneyCfg,
      zoneFilter: rowFilter,
      usePerRuleModels: true,
    });
    const stag = computeStagnationStats(sim.evaluatedTrades, cutoffMs, maxTimeMs);
    const k = sim.kpis;
    return {
      rowId: row.id,
      track: row.track,
      titleFa: row.titleFa,
      slMode: row.slMode,
      exitModel: row.exitModel,
      trades: k.closedTrades,
      wins: k.wins,
      losses: k.losses,
      winRate: k.winRate,
      profitFactor: k.profitFactor,
      netMoney: k.netProfit,
      netDollarsText: formatWholeDollar(k.netProfit, { signed: true }),
      activeMonths: stag.activeMonths,
      profitableMonths: stag.profitableMonths,
      monthlyText:
        stag.activeMonths > 0
          ? `${stag.profitableMonths} از ${stag.activeMonths} ماه`
          : 'بدون معامله',
      monthlyCells: stag.monthlyCells,
      matchedIds: sim.evaluatedTrades.map((t) => t.setup.id),
    };
  });

  return {
    orderedRules,
    summary,
    highWrVaultSummary,
    highRrVaultSummary,
    perTrackVaultSummary,
    perRowVault,
  };
}
