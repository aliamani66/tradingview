import { ExitStrategyModel, SimulatedTradeSetup, StopLossMode, tpLevelToR } from '../types';
import {
  classifyOutcome,
  EXIT_STRATEGY_MODELS,
  isTradeStillOpen,
  resolveEffectiveRForExitModel,
} from '../engine/exitModelEvaluator';
import {
  formatPureGenusFromExactKey,
  formatPureGenusKey,
  formatScaleGenusFromExactKey,
  formatScaleGenusKey,
} from '../engine/nodeIdentity';
import {
  EvaluatedMoneyTrade,
  computePortfolioSimulation,
  DashboardMoneyConfig,
  computeWeeklyStats,
} from './analyticsEngine';
export { isTradeStillOpen };
import {
  RiskClass,
  RiskThresholds,
  DEFAULT_RISK_THRESHOLDS,
  classifyRisk,
} from './riskClasses';

export const EXIT_MODEL_SHORT_LABELS: Record<ExitStrategyModel, string> = {
  scale_out_be: 'پلکانی ۶ پله',
  scale_25_tp1_75_tp2: '25/75 TP2',
  scale_50_tp1_50_tp2: '50/50 TP2',
  scale_25_tp1_75_tp3: '25/75 TP3',
  scale_50_tp1_50_tp3: '50/50 TP3',
  scale_25_tp1_75_tp5: '25/75 TP5',
  scale_50_tp1_50_tp5: '50/50 TP5',
  scale_25_tp1_75_tp6: '25/75 TP6',
  scale_50_tp1_50_tp6: '50/50 TP6',
  be_tp1_full_tp2: 'BE + TP2',
  be_tp1_full_tp5: 'BE + TP5',
  be_tp1_full_tp6: 'BE + TP6',
  fixed_1r: 'Fixed 1:1',
  fixed_2r: 'Fixed 1:2',
  fixed_3r: 'Fixed 1:3',
  fixed_4r: 'Fixed 1:4',
  fixed_6r: 'Fixed 1:6',
  fixed_10r: 'Fixed 1:10',
};

type MaybeBacktestFields = {
  isOpen?: boolean;
};

export interface TypeSplitStats {
  total: number;
  winRate: number | null;
  profitFactor: number | null;
}

export interface NodeTypeRow {
  key: string;
  tfTag: string;
  total: number;
  open: number;
  wins: number;
  losses: number;
  winRate: number | null;
  profitFactor: number | null;
  netMoney: number;
  avgR: number | null;
  lowSample: boolean;
  first: TypeSplitStats | null;
  last: TypeSplitStats | null;
  tp1Pct: number | null;
  tp2Pct: number | null;
  tp3Pct: number | null;
  tp4Pct: number | null;
  tp5Pct: number | null;
  tp6Pct: number | null;
  avgMfeR: number | null;
  maxMfeR: number | null;
  bestExitModel: ExitStrategyModel | null;
  bestExitShortLabel: string;
  activeWeeks: number;
  profitableWeeks: number;
  totalWeeks: number;
  worstWeekMoney: number;
  profitableWeeksPct: number | null;
  zoneDdPct: number | null;
  riskClass: RiskClass | null;
}

interface SplitAccumulator {
  total: number;
  wins: number;
  losses: number;
  gp: number;
  gl: number;
}

interface NodeTypeAccumulator {
  tfTag: string;
  total: number;
  open: number;
  wins: number;
  losses: number;
  gp: number;
  gl: number;
  netMoney: number;
  sumR: number;
  tp1Hits: number;
  tp2Hits: number;
  tp3Hits: number;
  tp4Hits: number;
  tp5Hits: number;
  tp6Hits: number;
  sumMfeR: number;
  maxMfeR: number;
  exitSumR: Float64Array;
  closedTrades: EvaluatedMoneyTrade[];
  /** Setups of every trade of the zone (closed and open), for the zone drawdown. */
  setups: SimulatedTradeSetup[];
  perTradeSpecs: Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>;
  first: SplitAccumulator;
  last: SplitAccumulator;
}

function setupIdentityKey(s: SimulatedTradeSetup): string {
  return s.id || `${s.tf}|${s.isBuy ? 1 : 0}|${s.entryTimeMs}|${s.entryPrice}`;
}

function createSplitAcc(): SplitAccumulator {
  return { total: 0, wins: 0, losses: 0, gp: 0, gl: 0 };
}

function finalizeSplit(acc: SplitAccumulator): TypeSplitStats {
  const decided = acc.wins + acc.losses;
  return {
    total: acc.total,
    winRate: decided === 0 ? null : Number(((acc.wins / decided) * 100).toFixed(1)),
    profitFactor:
      acc.total === 0
        ? null
        : acc.gl > 0
        ? Number((acc.gp / acc.gl).toFixed(2))
        : acc.gp > 0
        ? 99.9
        : 0,
  };
}

export function nodeTypeKeyOf(setup: SimulatedTradeSetup): string {
  return setup.nodeTypeKey || `${setup.tfTag} | ${setup.conciseRole}`;
}

export function splitTimeMs(fromMs: number, toMs: number, firstShare = 0.7): number {
  return fromMs + (toMs - fromMs) * firstShare;
}

export type NodeGroupingMode =
  | 'exact'
  | 'pure_genus'
  | 'scale_genus'
  | 'role_family'
  | 'tf_role_family';

export interface TimeframeSummaryRow {
  tfTag: string;
  total: number;
  open: number;
  wins: number;
  losses: number;
  winRate: number | null;
  profitFactor: number | null;
  netMoney: number;
  sumR: number;
}

const TF_TAG_ORDER: Record<string, number> = {
  W1: 1,
  D1: 2,
  H4: 3,
  H1: 4,
  M15: 5,
  M5: 6,
  M1: 7,
};

export function roleFamilyFromParts(roles: readonly string[] | undefined, exactKey: string): string {
  if (roles && roles.length > 0) {
    return roles.join('/');
  }
  if (exactKey.includes('Origin')) return 'Origin';
  if (exactKey.includes('DP')) return 'DP';
  if (exactKey.includes('Mouth')) return 'Mouth';
  if (exactKey.includes('Swap') || exactKey.includes('S-')) return 'Swap';
  if (exactKey.includes('RS')) return 'RS';
  if (exactKey.includes('LS')) return 'LS';
  return 'فلگ ساده (Plain)';
}

export function roleFamilyOf(setup: SimulatedTradeSetup): string {
  return roleFamilyFromParts(setup.identity?.roles, nodeTypeKeyOf(setup));
}

// Hot path (validation/zone-lock matching runs it millions of times): setups are immutable, so cache per object.
const groupKeyCache = new WeakMap<
  SimulatedTradeSetup,
  { fam: string; tfFam: string; pureGenus: string; scaleGenus: string }
>();

export function nodeGroupKeyOf(
  setup: SimulatedTradeSetup,
  mode: NodeGroupingMode
): string {
  if (mode === 'exact') return nodeTypeKeyOf(setup);
  let c = groupKeyCache.get(setup);
  if (!c) {
    const exact = nodeTypeKeyOf(setup);
    const fam = roleFamilyOf(setup);
    const pureGenus = setup.identity
      ? formatPureGenusKey(setup.identity)
      : formatPureGenusFromExactKey(exact);
    const scaleGenus = setup.identity
      ? formatScaleGenusKey(setup.identity)
      : formatScaleGenusFromExactKey(exact);
    c = { fam, tfFam: `${setup.tfTag} · ${fam}`, pureGenus, scaleGenus };
    groupKeyCache.set(setup, c);
  }
  if (mode === 'pure_genus') return c.pureGenus;
  if (mode === 'scale_genus') return c.scaleGenus;
  return mode === 'role_family' ? c.fam : c.tfFam;
}

/** UTC hour of a ms timestamp without allocating a Date (hot path). */
export function utcHourOf(ms: number): number {
  return ((Math.floor(ms / 3_600_000) % 24) + 24) % 24;
}

export function buildTimeframeSummary(
  trades: EvaluatedMoneyTrade[]
): TimeframeSummaryRow[] {
  const map = new Map<
    string,
    {
      total: number;
      open: number;
      wins: number;
      losses: number;
      gp: number;
      gl: number;
      netMoney: number;
      sumR: number;
    }
  >();

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    const setup = t.setup as SimulatedTradeSetup & MaybeBacktestFields;
    const tfTag = setup.tfTag || 'M5';
    let acc = map.get(tfTag);
    if (!acc) {
      acc = { total: 0, open: 0, wins: 0, losses: 0, gp: 0, gl: 0, netMoney: 0, sumR: 0 };
      map.set(tfTag, acc);
    }
    if (isTradeStillOpen(t)) {
      acc.open += 1;
      continue;
    }
    acc.total += 1;
    const outcome = classifyOutcome(t.netMoney, t.effectiveR);
    if (outcome === 'win') acc.wins += 1;
    else if (outcome === 'loss') acc.losses += 1;
    if (t.netMoney >= 0) acc.gp += t.netMoney;
    else acc.gl += Math.abs(t.netMoney);
    acc.netMoney += t.netMoney;
    acc.sumR += t.effectiveR;
  }

  const out: TimeframeSummaryRow[] = [];
  for (const [tfTag, acc] of map.entries()) {
    const decided = acc.wins + acc.losses;
    out.push({
      tfTag,
      total: acc.total,
      open: acc.open,
      wins: acc.wins,
      losses: acc.losses,
      winRate: decided === 0 ? null : Number(((acc.wins / decided) * 100).toFixed(1)),
      profitFactor:
        acc.total === 0
          ? null
          : acc.gl > 0
          ? Number((acc.gp / acc.gl).toFixed(2))
          : acc.gp > 0
          ? 99.9
          : 0,
      netMoney: Number(acc.netMoney.toFixed(2)),
      sumR: Number(acc.sumR.toFixed(2)),
    });
  }

  return out.sort(
    (a, b) => (TF_TAG_ORDER[a.tfTag] ?? 99) - (TF_TAG_ORDER[b.tfTag] ?? 99)
  );
}

// The order `searchStrategies` gives its pool (entry time, then id). Equal entry or exit times can
// change a drawdown, so the zone drawdown must walk the trades in exactly this order.
function compareLikeAnalyzer(a: SimulatedTradeSetup, b: SimulatedTradeSetup): number {
  return a.entryTimeMs - b.entryTimeMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function sortLikeAnalyzer(setups: SimulatedTradeSetup[]): SimulatedTradeSetup[] {
  for (let i = 1; i < setups.length; i++) {
    if (compareLikeAnalyzer(setups[i - 1], setups[i]) > 0) return setups.sort(compareLikeAnalyzer);
  }
  return setups;
}

export function buildNodeTypeTable(
  trades: EvaluatedMoneyTrade[],
  opts: {
    minSample: number;
    splitAtMs?: number;
    grouping?: NodeGroupingMode;
    tfFilter?: string;
    slMode?: StopLossMode;
    /**
     * The money config the trades were evaluated with. Without it there is no zone drawdown and no
     * risk badge.
     */
    moneyCfg?: DashboardMoneyConfig;
    riskThresholds?: RiskThresholds;
    evaluatedTrades?: EvaluatedMoneyTrade[];
  }
): NodeTypeRow[] {
  const hasSplit = opts.splitAtMs !== undefined;
  const splitAt = opts.splitAtMs ?? 0;
  const grouping: NodeGroupingMode = opts.grouping ?? 'exact';
  const tfFilter = opts.tfFilter && opts.tfFilter !== 'ALL' ? opts.tfFilter : '';
  const slMode: StopLossMode = opts.slMode ?? 'atr_buffer';
  const exitCount = EXIT_STRATEGY_MODELS.length;
  const map = new Map<string, NodeTypeAccumulator>();
  const evLookup =
    opts.evaluatedTrades &&
    opts.evaluatedTrades !== trades &&
    opts.evaluatedTrades.length > 0
      ? new Map<string, EvaluatedMoneyTrade>()
      : null;
  if (evLookup && opts.evaluatedTrades) {
    for (let i = 0; i < opts.evaluatedTrades.length; i++) {
      const ev = opts.evaluatedTrades[i];
      evLookup.set(setupIdentityKey(ev.setup), ev);
    }
  }

  // Weekly range covers all trades, before the timeframe filter.
  let rangeFromMs = Infinity;
  let rangeToMs = -Infinity;

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    const setup = t.setup as SimulatedTradeSetup & MaybeBacktestFields;
    const evMeta = evLookup ? (evLookup.get(setupIdentityKey(setup)) ?? t) : t;
    if (setup.entryTimeMs < rangeFromMs) rangeFromMs = setup.entryTimeMs;
    if (setup.entryTimeMs > rangeToMs) rangeToMs = setup.entryTimeMs;
    if (tfFilter && setup.tfTag !== tfFilter) continue;
    const key = nodeGroupKeyOf(setup, grouping);

    let acc = map.get(key);
    if (!acc) {
      acc = {
        tfTag: grouping === 'role_family' ? 'همه' : setup.tfTag,
        total: 0,
        open: 0,
        wins: 0,
        losses: 0,
        gp: 0,
        gl: 0,
        netMoney: 0,
        sumR: 0,
        tp1Hits: 0,
        tp2Hits: 0,
        tp3Hits: 0,
        tp4Hits: 0,
        tp5Hits: 0,
        tp6Hits: 0,
        sumMfeR: 0,
        maxMfeR: 0,
        exitSumR: new Float64Array(exitCount),
        first: createSplitAcc(),
        last: createSplitAcc(),
        closedTrades: [],
        setups: [],
        perTradeSpecs: new Map(),
      };
      map.set(key, acc);
    }

    if (opts.moneyCfg) {
      acc.setups.push(setup);
      if (
        !opts.moneyCfg.zoneFilter &&
        ((evMeta.appliedSlMode && evMeta.appliedSlMode !== slMode) ||
          (evMeta.appliedExitModel && evMeta.appliedExitModel !== opts.moneyCfg.exitModel))
      ) {
        acc.perTradeSpecs.set(setupIdentityKey(setup), {
          slMode: evMeta.appliedSlMode ?? slMode,
          exitModel: evMeta.appliedExitModel ?? opts.moneyCfg.exitModel,
        });
      }
    }

    if (isTradeStillOpen(t)) {
      acc.open += 1;
      continue;
    }

    acc.total += 1;
    acc.closedTrades.push(t);
    const outcome = classifyOutcome(t.netMoney, t.effectiveR);
    if (outcome === 'win') acc.wins += 1;
    else if (outcome === 'loss') acc.losses += 1;

    if (t.netMoney >= 0) acc.gp += t.netMoney;
    else acc.gl += Math.abs(t.netMoney);

    acc.netMoney += t.netMoney;
    acc.sumR += t.effectiveR;

    const tradeSlMode = evMeta.appliedSlMode ?? slMode;
    const modeRes = setup.slModes?.[tradeSlMode];
    const rawHitTP = modeRes?.hitTP ?? setup.hitTP ?? 0;
    if (rawHitTP >= 1) acc.tp1Hits += 1;
    if (rawHitTP >= 2) acc.tp2Hits += 1;
    if (rawHitTP >= 3) acc.tp3Hits += 1;
    if (rawHitTP >= 4) acc.tp4Hits += 1;
    if (rawHitTP >= 5) acc.tp5Hits += 1;
    if (rawHitTP >= 6) acc.tp6Hits += 1;

    const mfe = modeRes?.mfeR ?? t.mfeR ?? setup.mfeR ?? tpLevelToR(rawHitTP);
    acc.sumMfeR += mfe;
    if (mfe > acc.maxMfeR) acc.maxMfeR = mfe;

    for (let m = 0; m < exitCount; m++) {
      const res = resolveEffectiveRForExitModel(
        setup,
        EXIT_STRATEGY_MODELS[m].model,
        tradeSlMode
      );
      if (res.effectiveIsClosed) {
        acc.exitSumR[m] += res.effectiveR;
      }
    }

    if (hasSplit) {
      const target = setup.entryTimeMs < splitAt ? acc.first : acc.last;
      target.total += 1;
      const outcome = classifyOutcome(t.netMoney, t.effectiveR);
      if (outcome === 'win') target.wins += 1;
      else if (outcome === 'loss') target.losses += 1;
      if (t.netMoney >= 0) target.gp += t.netMoney;
      else target.gl += Math.abs(t.netMoney);
    }
  }

  const pctOrNull = (hits: number, total: number): number | null =>
    total > 0 ? Number(((hits / total) * 100).toFixed(1)) : null;

  const rows: NodeTypeRow[] = [];
  for (const [key, acc] of map.entries()) {
    const decided = acc.wins + acc.losses;
    const winRate =
      decided === 0 ? null : Number(((acc.wins / decided) * 100).toFixed(1));
    const profitFactor =
      acc.total === 0
        ? null
        : acc.gl > 0
        ? Number((acc.gp / acc.gl).toFixed(2))
        : acc.gp > 0
        ? 99.9
        : 0;
    const avgR =
      acc.total === 0 ? null : Number((acc.sumR / acc.total).toFixed(2));

    let bestExitModel: ExitStrategyModel | null = null;
    let bestExitShortLabel = '—';
    if (acc.total >= 2) {
      let bestIdx = 0;
      let bestSum = acc.exitSumR[0];
      for (let m = 1; m < exitCount; m++) {
        if (acc.exitSumR[m] > bestSum) {
          bestSum = acc.exitSumR[m];
          bestIdx = m;
        }
      }
      bestExitModel = EXIT_STRATEGY_MODELS[bestIdx].model;
      bestExitShortLabel = EXIT_MODEL_SHORT_LABELS[bestExitModel];
    }

    const weekly = computeWeeklyStats(acc.closedTrades, rangeFromMs, rangeToMs);

    // Zone drawdown = the floating drawdown the smart analyzer gives a strategy of this zone alone:
    // the same simulator, money config, stop mode and exit model, over all its trades (open ones too).
    let zoneDdPct: number | null = null;
    let zoneDdMoney: number | null = null;
    if (opts.moneyCfg && acc.closedTrades.length > 0) {
      const useZoneFilter = Boolean(opts.moneyCfg.zoneFilter);
      const zoneKpis = computePortfolioSimulation(
        sortLikeAnalyzer(acc.setups),
        useZoneFilter ? opts.moneyCfg : { ...opts.moneyCfg, slModeOverride: slMode },
        {
          kpisOnly: true,
          alreadySorted: true,
          ...(!useZoneFilter && acc.perTradeSpecs.size > 0
            ? { perTradeSpecs: acc.perTradeSpecs }
            : {}),
        }
      ).kpis;
      zoneDdPct = zoneKpis.maxEquityDdPct;
      zoneDdMoney = zoneKpis.maxEquityDdMoney;
    }
    const riskClass: RiskClass | null =
      // A zone that lost money overall never gets a badge: the analyzer never shows a losing strategy either.
      zoneDdPct === null || zoneDdMoney === null || acc.netMoney <= 0
        ? null
        : classifyRisk(
            {
              winRate: winRate ?? 0,
              maxDdPct: zoneDdPct,
              maxDdMoney: zoneDdMoney,
              activeWeeks: weekly.activeWeeks,
              accountWiped: zoneDdPct >= 100,
            },
            opts.riskThresholds ?? DEFAULT_RISK_THRESHOLDS
          );

    rows.push({
      key,
      tfTag: acc.tfTag,
      total: acc.total,
      open: acc.open,
      wins: acc.wins,
      losses: acc.losses,
      winRate,
      profitFactor,
      netMoney: Number(acc.netMoney.toFixed(2)),
      avgR,
      lowSample: acc.total < opts.minSample,
      first: hasSplit ? finalizeSplit(acc.first) : null,
      last: hasSplit ? finalizeSplit(acc.last) : null,
      tp1Pct: pctOrNull(acc.tp1Hits, acc.total),
      tp2Pct: pctOrNull(acc.tp2Hits, acc.total),
      tp3Pct: pctOrNull(acc.tp3Hits, acc.total),
      tp4Pct: pctOrNull(acc.tp4Hits, acc.total),
      tp5Pct: pctOrNull(acc.tp5Hits, acc.total),
      tp6Pct: pctOrNull(acc.tp6Hits, acc.total),
      avgMfeR: acc.total > 0 ? Number((acc.sumMfeR / acc.total).toFixed(2)) : null,
      maxMfeR: acc.total > 0 ? Number(acc.maxMfeR.toFixed(2)) : null,
      bestExitModel,
      bestExitShortLabel,
      activeWeeks: weekly.activeWeeks,
      profitableWeeks: weekly.profitableWeeks,
      totalWeeks: weekly.totalWeeks,
      worstWeekMoney: weekly.worstWeekMoney,
      profitableWeeksPct: weekly.profitableWeeksPct,
      zoneDdPct,
      riskClass,
    });
  }

  return rows.sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}
