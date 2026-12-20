import {
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  ZoneFilterRule,
} from '../types';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';
import { isPureNoiseFlag } from '../engine/tradeFilters';
import {
  computePortfolioSimulation,
  DashboardMoneyConfig,
  DEFAULT_LOT_SIZE,
  DEFAULT_STARTING_BALANCE,
  EvaluatedMoneyTrade,
  EXIT_STRATEGY_MODELS,
  ExitStrategyModel,
  classifyOutcome,
  computeWeeklyStats,
  computeStagnationStats,
  StagnationMonthlyStats,
  FIXED_EXIT_CONFIGS,
  PARTIAL_EXIT_CONFIGS,
  resolveEffectiveRForExitModel,
  weekStartMsUtc,
} from './analyticsEngine';
import { TP_COUNT } from '../types';
import { resolveSteppedVolumes } from '../engine/exitModelEvaluator';
import {
  buildNodeTypeTable,
  buildTimeframeSummary,
  isTradeStillOpen,
  NodeGroupingMode,
  NodeTypeRow,
  nodeGroupKeyOf,
  nodeTypeKeyOf,
  splitTimeMs,
  TimeframeSummaryRow,
} from './nodeTypeTable';
import { buildMouthDpTable, MouthDpRow } from './mouthDpTable';
import { formatWholeDollar } from './dashboardFormat';
import {
  classifyRisk,
  DEFAULT_RISK_THRESHOLDS,
  RiskClass,
  RiskThresholds,
  sanitizeRiskThresholds,
} from './riskClasses';

export type MarketSessionId =
  | 'all_24h'
  | 'no_rollover'
  | 'london_ny'
  | 'london_overlap'
  | 'overlap_ny'
  | 'peak_overlap';

export interface MarketSessionPreset {
  id: MarketSessionId;
  titleFa: string;
  iranRangeFa: string;
  hoursUtc: number[];
}

const rangeHours = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

export const MARKET_SESSION_PRESETS: MarketSessionPreset[] = [
  {
    id: 'all_24h',
    titleFa: 'همه ۲۴ ساعت شبانه‌روز',
    iranRangeFa: 'کل شبانه‌روز',
    hoursUtc: rangeHours(0, 23),
  },
  {
    id: 'no_rollover',
    titleFa: 'حذف شبانه و اسپرد رول‌اور',
    iranRangeFa: '۰۷:۳۰ تا ۰۱:۳۰ بامداد',
    hoursUtc: rangeHours(4, 21),
  },
  {
    id: 'london_ny',
    titleFa: 'روز اصلی: لندن تا پایان نیویورک',
    iranRangeFa: '۱۰:۳۰ تا ۰۰:۳۰ بامداد',
    hoursUtc: rangeHours(7, 20),
  },
  {
    id: 'london_overlap',
    titleFa: 'سشن لندن + هم‌پوشانی',
    iranRangeFa: '۱۰:۳۰ تا ۱۹:۳۰ عصر',
    hoursUtc: rangeHours(7, 15),
  },
  {
    id: 'overlap_ny',
    titleFa: 'هم‌پوشانی + سشن نیویورک',
    iranRangeFa: '۱۵:۳۰ تا ۰۰:۳۰ بامداد',
    hoursUtc: rangeHours(12, 20),
  },
  {
    id: 'peak_overlap',
    titleFa: 'اوج نقدینگی لندن-نیویورک',
    iranRangeFa: '۱۵:۳۰ تا ۱۹:۳۰ عصر',
    hoursUtc: rangeHours(12, 15),
  },
];

export function utcHourToIranLabel(hourUtc: number): string {
  const totalMinutes = (((Math.floor(hourUtc) * 60 + 210) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export interface AnalyzerRecommendation {
  row: NodeTypeRow;
  tfTag: string;
  consistent7030: boolean;
  reasonFa: string;
}

export interface HourSummaryRow {
  hourUtc: number;
  total: number;
  wins: number;
  losses: number;
  winRate: number | null;
  profitFactor: number | null;
  netMoney: number;
  sumR: number;
}

export interface DirectionSummaryRow {
  side: 'BUY' | 'SELL';
  total: number;
  wins: number;
  losses: number;
  winRate: number | null;
  profitFactor: number | null;
  netMoney: number;
  sumR: number;
}

export interface BacktestAnalysisReport {
  totalClosed: number;
  totalOpen: number;
  overallWinRate: number | null;
  overallPf: number | null;
  overallNetMoney: number;
  overallNetR: number;
  bestTimeframes: TimeframeSummaryRow[];
  worstTimeframes: TimeframeSummaryRow[];
  allTimeframes: TimeframeSummaryRow[];
  hourlySummary: HourSummaryRow[];
  directionSummary: DirectionSummaryRow[];
  recommendedZones: AnalyzerRecommendation[];
  avoidZones: AnalyzerRecommendation[];
  rareExactSetups: AnalyzerRecommendation[];
  bigMoverZones: AnalyzerRecommendation[];
  mouthDpSummary: MouthDpRow[];
  whatIfRecommended: {
    trades: number;
    winRate: number | null;
    profitFactor: number | null;
    netMoney: number;
    netR: number;
  };
  plainSummaryText: string;
}

export function filterTradesForAnalyzer(
  trades: EvaluatedMoneyTrade[],
  opts: {
    allowedTfs?: Set<string>;
    allowedHours?: Set<number>;
    side?: 'ALL' | 'BUY' | 'SELL';
  }
): EvaluatedMoneyTrade[] {
  const { allowedTfs, allowedHours, side = 'ALL' } = opts;
  return trades.filter((t) => {
    const tfTag = t.setup.tfTag || 'M5';
    if (allowedTfs && !allowedTfs.has(tfTag)) return false;
    if (side === 'BUY' && !t.setup.isBuy) return false;
    if (side === 'SELL' && t.setup.isBuy) return false;
    if (allowedHours) {
      const hr = new Date(t.setup.entryTimeMs).getUTCHours();
      if (!allowedHours.has(hr)) return false;
    }
    return true;
  });
}

function isConsistentBothHalves(row: NodeTypeRow): boolean {
  if (!row.first || !row.last) return false;
  if (row.first.total < 5 || row.last.total < 3) return false;
  return (row.first.profitFactor ?? 0) >= 1.05 && (row.last.profitFactor ?? 0) >= 1.05;
}

export function analyzeBacktestRun(params: {
  trades: EvaluatedMoneyTrade[];
  minTimeMs?: number;
  maxTimeMs?: number;
  grouping?: NodeGroupingMode;
  minSample?: number;
}): BacktestAnalysisReport {
  const {
    trades,
    minTimeMs = 0,
    maxTimeMs = 0,
    grouping = 'tf_role_family',
    minSample = 20,
  } = params;

  const splitAtMs =
    maxTimeMs > minTimeMs ? splitTimeMs(minTimeMs, maxTimeMs) : undefined;

  const tfRows = buildTimeframeSummary(trades);
  const groupedRows = buildNodeTypeTable(trades, {
    minSample,
    splitAtMs,
    grouping,
  });
  const exactRows = buildNodeTypeTable(trades, {
    minSample: 3,
    splitAtMs,
    grouping: 'exact',
  });
  const mouthDpSummary = buildMouthDpTable(trades);

  let totalClosed = 0;
  let totalOpen = 0;
  let wins = 0;
  let losses = 0;
  let gp = 0;
  let gl = 0;
  let netMoney = 0;
  let netR = 0;

  for (const t of trades) {
    if (isTradeStillOpen(t)) {
      totalOpen++;
      continue;
    }
    totalClosed++;
    const oc = classifyOutcome(t.netMoney, t.effectiveR);
    if (oc === 'win') wins++;
    else if (oc === 'loss') losses++;
    if (t.netMoney >= 0) gp += t.netMoney;
    else gl += Math.abs(t.netMoney);
    netMoney += t.netMoney;
    netR += t.effectiveR;
  }

  const overallWinRate =
    wins + losses > 0 ? Number(((wins / (wins + losses)) * 100).toFixed(1)) : null;
  const overallPf =
    totalClosed === 0 ? null : gl > 0 ? Number((gp / gl).toFixed(2)) : gp > 0 ? 99.9 : 0;

  const bestTimeframes = tfRows
    .filter((r) => r.total >= 10 && (r.profitFactor ?? 0) >= 1.05)
    .sort((a, b) => b.sumR - a.sumR);
  const worstTimeframes = tfRows
    .filter((r) => r.total >= 10 && (r.profitFactor ?? 0) < 1.0)
    .sort((a, b) => a.sumR - b.sumR);

  // Merge grouped + exact candidates so user sees both clean families and strong exact setups
  const candidatePool = grouping === 'exact' ? exactRows : groupedRows;

  const recommendedZones: AnalyzerRecommendation[] = candidatePool
    .filter(
      (r) =>
        r.total >= Math.max(2, minSample) &&
        (r.profitFactor ?? 0) >= 1.0 &&
        r.netMoney > 0
    )
    .sort(
      (a, b) =>
        (b.profitFactor ?? 0) - (a.profitFactor ?? 0) || b.netMoney - a.netMoney
    )
    .map((row) => {
      const consistent7030 = isConsistentBothHalves(row);
      const reasonFa = consistent7030
        ? `پایدار در ۷۰٪ اول و ۳۰٪ آخر · ${row.total} معامله با PF=${row.profitFactor?.toFixed(2)}`
        : `${row.total} معامله سودده با PF=${row.profitFactor?.toFixed(2)} (در ۳۰٪ آخر نیاز به پایش دارد)`;
      return { row, tfTag: row.tfTag, consistent7030, reasonFa };
    });

  const avoidZones: AnalyzerRecommendation[] = candidatePool
    .filter(
      (r) =>
        r.total >= Math.max(3, minSample) &&
        ((r.profitFactor ?? 0) < 0.92 || r.netMoney < -5)
    )
    .sort((a, b) => a.netMoney - b.netMoney)
    .slice(0, 10)
    .map((row) => ({
      row,
      tfTag: row.tfTag,
      consistent7030: false,
      reasonFa: `${row.total} معامله فرسایشی با PF=${(row.profitFactor ?? 0).toFixed(2)} و ضرر ${formatWholeDollar(Math.abs(row.netMoney))}`,
    }));

  const rareExactSetups: AnalyzerRecommendation[] = exactRows
    .filter((r) => r.total >= 3 && (r.profitFactor ?? 0) >= 1.8 && r.netMoney > 0)
    .sort((a, b) => b.netMoney - a.netMoney || (b.profitFactor ?? 0) - (a.profitFactor ?? 0))
    .slice(0, 20)
    .map((row) => ({
      row,
      tfTag: row.tfTag,
      consistent7030: isConsistentBothHalves(row),
      reasonFa: `${row.total} معامله · وین‌ریت ${row.winRate ?? '—'}% · PF=${row.profitFactor?.toFixed(2) ?? '—'}`,
    }));

  const bigMoverZones: AnalyzerRecommendation[] = candidatePool
    .filter(
      (r) =>
        r.total >= Math.max(2, Math.min(minSample, 5)) &&
        ((r.tp5Pct ?? 0) > 0 || (r.tp4Pct ?? 0) >= 10 || (r.avgMfeR ?? 0) >= 2.0)
    )
    .sort(
      (a, b) =>
        (b.tp6Pct ?? 0) - (a.tp6Pct ?? 0) ||
        (b.tp5Pct ?? 0) - (a.tp5Pct ?? 0) ||
        (b.avgMfeR ?? 0) - (a.avgMfeR ?? 0) ||
        (b.maxMfeR ?? 0) - (a.maxMfeR ?? 0)
    )
    .slice(0, 12)
    .map((row) => ({
      row,
      tfTag: row.tfTag,
      consistent7030: isConsistentBothHalves(row),
      reasonFa: `${row.total} معامله · میانگین حرکت ${(row.avgMfeR ?? 0).toFixed(2)}R · سقف ${(row.maxMfeR ?? 0).toFixed(1)}R`,
    }));

  // What-If: aggregate performance if ONLY `recommendedZones` were traded
  const recKeys = new Set(recommendedZones.map((r) => r.row.key));
  let wiTrades = 0;
  let wiWins = 0;
  let wiLosses = 0;
  let wiGp = 0;
  let wiGl = 0;
  let wiNetMoney = 0;
  let wiNetR = 0;

  if (recKeys.size > 0) {
    for (const t of trades) {
      if (isTradeStillOpen(t)) continue;
      // O-08: same key function the node table used to build row.key
      if (!recKeys.has(nodeGroupKeyOf(t.setup, grouping))) continue;
      wiTrades++;
      const oc = classifyOutcome(t.netMoney, t.effectiveR);
      if (oc === 'win') wiWins++;
      else if (oc === 'loss') wiLosses++;
      if (t.netMoney >= 0) wiGp += t.netMoney;
      else wiGl += Math.abs(t.netMoney);
      wiNetMoney += t.netMoney;
      wiNetR += t.effectiveR;
    }
  }

  const whatIfRecommended = {
    trades: wiTrades,
    winRate:
      wiWins + wiLosses > 0
        ? Number(((wiWins / (wiWins + wiLosses)) * 100).toFixed(1))
        : null,
    profitFactor:
      wiTrades === 0
        ? null
        : wiGl > 0
        ? Number((wiGp / wiGl).toFixed(2))
        : wiGp > 0
        ? 99.9
        : 0,
    netMoney: Number(wiNetMoney.toFixed(2)),
    netR: Number(wiNetR.toFixed(2)),
  };

  const lines: string[] = [
    `خلاصه کل: ${totalClosed} معامله بسته (${totalOpen} باز) | وین‌ریت ${overallWinRate ?? '—'}% | PF=${overallPf ?? '—'} | مجموع ${netR.toFixed(1)}R (${formatWholeDollar(netMoney)})`,
    '',
    'تایم‌فریم‌ها:',
    ...tfRows.map(
      (tf) =>
        `- ${tf.tfTag}: ${tf.total} معامله | WR=${tf.winRate ?? '—'}% | PF=${tf.profitFactor ?? '—'} | ${tf.sumR >= 0 ? '+' : ''}${tf.sumR}R`
    ),
    '',
    'نواحی پیشنهادی (سودده):',
    ...recommendedZones.map(
      (z) =>
        `- ${z.row.key}: n=${z.row.total} | WR=${z.row.winRate ?? '—'}% | PF=${z.row.profitFactor ?? '—'} | ${formatWholeDollar(z.row.netMoney)} | ${z.consistent7030 ? 'پایدار ۷۰/۳۰' : 'نوسانی'}`
    ),
    '',
    'نواحی فرسایشی (پیشنهاد حذف):',
    ...avoidZones.map(
      (z) =>
        `- ${z.row.key}: n=${z.row.total} | WR=${z.row.winRate ?? '—'}% | PF=${z.row.profitFactor ?? '—'} | ${formatWholeDollar(z.row.netMoney)}`
    ),
  ];

  // Hourly & Direction Breakdowns
  const hrMap = new Map<number, { total: number; wins: number; losses: number; gp: number; gl: number; netMoney: number; sumR: number }>();
  const dirMap = new Map<'BUY' | 'SELL', { total: number; wins: number; losses: number; gp: number; gl: number; netMoney: number; sumR: number }>([
    ['BUY', { total: 0, wins: 0, losses: 0, gp: 0, gl: 0, netMoney: 0, sumR: 0 }],
    ['SELL', { total: 0, wins: 0, losses: 0, gp: 0, gl: 0, netMoney: 0, sumR: 0 }],
  ]);

  for (const t of trades) {
    if (isTradeStillOpen(t)) continue;
    const setup = t.setup as { isOpen?: boolean; entryTimeMs: number; isBuy: boolean };
    const hr = new Date(setup.entryTimeMs).getUTCHours();
    let ha = hrMap.get(hr);
    if (!ha) {
      ha = { total: 0, wins: 0, losses: 0, gp: 0, gl: 0, netMoney: 0, sumR: 0 };
      hrMap.set(hr, ha);
    }
    const da = dirMap.get(setup.isBuy ? 'BUY' : 'SELL')!;
    const oc = classifyOutcome(t.netMoney, t.effectiveR);
    for (const acc of [ha, da]) {
      acc.total++;
      if (oc === 'win') acc.wins++;
      else if (oc === 'loss') acc.losses++;
      if (t.netMoney >= 0) acc.gp += t.netMoney;
      else acc.gl += Math.abs(t.netMoney);
      acc.netMoney += t.netMoney;
      acc.sumR += t.effectiveR;
    }
  }

  const hourlySummary: HourSummaryRow[] = Array.from(hrMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([hourUtc, acc]) => ({
      hourUtc,
      total: acc.total,
      wins: acc.wins,
      losses: acc.losses,
      winRate: acc.wins + acc.losses > 0 ? Number(((acc.wins / (acc.wins + acc.losses)) * 100).toFixed(1)) : null,
      profitFactor: acc.total === 0 ? null : acc.gl > 0 ? Number((acc.gp / acc.gl).toFixed(2)) : acc.gp > 0 ? 99.9 : 0,
      netMoney: Number(acc.netMoney.toFixed(2)),
      sumR: Number(acc.sumR.toFixed(2)),
    }));

  const directionSummary: DirectionSummaryRow[] = (['BUY', 'SELL'] as const).map((side) => {
    const acc = dirMap.get(side)!;
    return {
      side,
      total: acc.total,
      wins: acc.wins,
      losses: acc.losses,
      winRate: acc.wins + acc.losses > 0 ? Number(((acc.wins / (acc.wins + acc.losses)) * 100).toFixed(1)) : null,
      profitFactor: acc.total === 0 ? null : acc.gl > 0 ? Number((acc.gp / acc.gl).toFixed(2)) : acc.gp > 0 ? 99.9 : 0,
      netMoney: Number(acc.netMoney.toFixed(2)),
      sumR: Number(acc.sumR.toFixed(2)),
    };
  });

  return {
    totalClosed,
    totalOpen,
    overallWinRate,
    overallPf,
    overallNetMoney: Number(netMoney.toFixed(2)),
    overallNetR: Number(netR.toFixed(2)),
    bestTimeframes,
    worstTimeframes,
    allTimeframes: tfRows,
    hourlySummary,
    directionSummary,
    recommendedZones,
    avoidZones,
    rareExactSetups,
    bigMoverZones,
    mouthDpSummary,
    whatIfRecommended,
    plainSummaryText: lines.join('\n'),
  };
}

export type OptimizerGoal = 'min_dd' | 'max_pf' | 'max_wr' | 'max_profit';

export type StrategyRankSortBy =
  | 'composite'
  | 'net_profit'
  | 'return_to_dd'
  | 'win_rate'
  | 'min_eq_dd'
  | 'profit_factor'
  | 'category_default'
  | 'weekly_consistency'
  | 'worst_week'
  | 'min_stagnation'
  | 'monthly_consistency';

export const SL_MODE_LABELS_FA: Record<StopLossMode, string> = {
  fixed_pips: 'پیپ ثابت (Fixed Pips)',
  atr_buffer: 'ATR + بافر (ATR Buffer)',
  pure_atr: 'ATR خالص (Pure ATR)',
  box_percent: 'درصدی باکس (Box %)',
};

export interface OptimizerProfile {
  rank: number;
  goal: OptimizerGoal;
  compositeScore: number;
  returnToDdRatio: number;
  titleFa: string;
  subtitleFa: string;
  slMode: StopLossMode;
  slModeTitleFa: string;
  exitModel: ExitStrategyModel;
  exitModelTitleFa: string;
  sessionId: MarketSessionId;
  sessionTitleFa: string;
  allowedTfs: string[];
  allowedHours: number[];
  side: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: string[];
  trades: number;
  winRate: number;
  profitFactor: number;
  netProfit: number;
  maxDdMoney: number;
  maxDdPct: number;
  maxEquityDdMoney: number;
  maxEquityDdPct: number;
  oosConsistent: boolean;
  last30Pf: number | null;
  last30NetMoney: number;
  /** Number of trades in the last 30% of the time range (0 = the stability test could not run). */
  last30Trades: number;
  /** false when the 70/30 split could not be used (too few trades in the first 70%): the stability test did not run. */
  trainSplitActive: boolean;
  /** Floating drawdown reached 100%: with this lot the account would be wiped. Never auto-applied. */
  accountWiped?: boolean;
  /** Risk class decided from the exact stage-2 win rate, equity drawdown and active weeks (null when below high-risk limits). */
  riskClass: RiskClass | null;
  /** Weeks (UTC, Monday start) with at least one closed trade. */
  activeWeeks: number;
  profitableWeeks: number;
  /** Calendar weeks of the whole pool (same number for every row of one search). */
  totalWeeks: number;
  /** Lowest weekly net money among the active weeks (can be positive). */
  worstWeekMoney: number;
  /** profitableWeeks / activeWeeks * 100, one decimal; null when there is no active week. */
  profitableWeeksPct: number | null;
  /** Longest realised-equity stretch without a new high-water mark (rounded days). */
  maxStagnationDays: number;
  /** UTC calendar months of the pool with at least one closed trade. */
  activeMonths: number;
  /** Months whose closed-trade net money is positive. */
  profitableMonths: number;
  totalMonths: number;
  /** profitableMonths / activeMonths * 100, one decimal; null when no month has trades. */
  profitableMonthsPct: number | null;
}

/**
 * Stability points (0..10) of the last-30% test. 10 = no time range at all (nothing to test, all trades at one moment),
 * otherwise points need at least 3 trades in the last 30%: 10 when clearly profitable (PF >= 1.05), 5 when not losing.
 */
function oosStabilityPoints(
  noTimeRange: boolean,
  lastCnt: number,
  lastNet: number,
  last30Pf: number | null
): number {
  if (noTimeRange) return 10;
  if (lastCnt < 3) return 0;
  if (lastNet > 0 && (last30Pf ?? 0) >= 1.05) return 10;
  return lastNet >= 0 ? 5 : 0;
}

const CANONICAL_TF_ORDER: Record<string, number> = {
  M1: 1,
  M5: 2,
  M15: 3,
  H1: 4,
  H4: 5,
  D1: 6,
  W1: 7,
};

const MACRO_TF_SET = new Set(['H4', 'D1', 'W1']);

const OPTIMIZER_ZONE_TIERS = [
  { label: 'همه نواحی سودده (PF ≥ 1.0)', minPf: 1.0, minWr: 0 },
  { label: 'نواحی منتخب (PF ≥ 1.25 و WR ≥ 45%)', minPf: 1.25, minWr: 45 },
  { label: 'نواحی قوی (PF ≥ 1.50 و WR ≥ 52%)', minPf: 1.5, minWr: 52 },
  { label: 'نواحی نخبه (PF ≥ 1.80 و WR ≥ 58%)', minPf: 1.8, minWr: 58 },
] as const;

export function countOptimizerCombinations(
  rawSetups: SimulatedTradeSetup[],
  excludeH4AndAbove: boolean,
  opts?: {
    lockedSlMode?: StopLossMode;
    lockedExitModel?: ExitStrategyModel;
  }
): number {
  const tfSet = new Set<string>();
  for (const s of rawSetups) {
    const tf = s.tfTag || 'M5';
    if (!excludeH4AndAbove || !MACRO_TF_SET.has(tf)) tfSet.add(tf);
  }
  const tfCount = tfSet.size;
  if (tfCount === 0) return 0;
  const maxTfMask = (1 << tfCount) - 1;
  const slCount = opts?.lockedSlMode ? 1 : STOP_LOSS_MODES_ORDER.length;
  const emCount = opts?.lockedExitModel ? 1 : EXIT_STRATEGY_MODELS.length;
  return (
    slCount *
    emCount *
    MARKET_SESSION_PRESETS.length *
    maxTfMask *
    OPTIMIZER_ZONE_TIERS.length
  );
}

/** Compact description of a stage-1 candidate; only used to test the stage-1 -> stage-2 funnel. */
export interface OptimizerCandidateInfo {
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  sessionId: MarketSessionId;
  side: 'ALL' | 'BUY' | 'SELL';
  allowedTfs: string[];
  selectedZoneKeys: string[];
  trades: number;
  winRate: number;
  profitFactor: number;
  netProfit: number;
  gl: number;
}

/** Optional out-parameter of `extractTopStrategies`: filled with the funnel contents when passed. */
export interface OptimizerDebug {
  stage1Lists?: Record<
    'byScore' | 'byProfit' | 'byPf' | 'byWr' | 'byLowGl',
    OptimizerCandidateInfo[]
  > & {
    byLowRisk?: OptimizerCandidateInfo[];
    byMedRisk?: OptimizerCandidateInfo[];
    byHighRisk?: OptimizerCandidateInfo[];
  };
  stage2Candidates?: OptimizerCandidateInfo[];
}

/** Sizes of the stage-1 top lists; a quota of 0 switches that list off. */
interface StrategySearchQuotas {
  byScore: number;
  byProfit: number;
  byPf: number;
  byWr: number;
  byLowGl: number;
  byLowRisk: number;
  byMedRisk: number;
  byHighRisk: number;
}

const TOP_STRATEGIES_QUOTAS: StrategySearchQuotas = {
  byScore: 35,
  byProfit: 25,
  byPf: 15,
  byWr: 15,
  byLowGl: 15,
  byLowRisk: 0,
  byMedRisk: 0,
  byHighRisk: 0,
};

// Sum 105 = the largest stage-2 load of the old search, so the category search is not heavier.
const CATEGORY_QUOTAS: StrategySearchQuotas = {
  byScore: 22,
  byProfit: 18,
  byPf: 10,
  byWr: 10,
  byLowGl: 10,
  byLowRisk: 15,
  byMedRisk: 10,
  byHighRisk: 10,
};

/** Deterministic last tie-breaker shared by every ranking. */
function strategyTieBreak(a: OptimizerProfile, b: OptimizerProfile): number {
  return (
    a.slMode.localeCompare(b.slMode) ||
    a.exitModel.localeCompare(b.exitModel) ||
    a.sessionId.localeCompare(b.sessionId)
  );
}

/**
 * Shared two-stage search. Returns every scored, de-duplicated profile (unsorted, rank 0) plus the
 * number of calendar weeks of the pool; callers sort and cut.
 */
function searchStrategies(
  params: {
    rawSetups: SimulatedTradeSetup[];
    moneyCfg: DashboardMoneyConfig;
    excludeH4AndAbove: boolean;
    minSample: number;
    maxEquityDdCapPct?: number;
    /** Stage-2 filter: drop candidates whose realised equity stays flat longer than this many days (0/undefined = off). */
    maxStagnationDaysCap?: number;
    lockedSlMode?: StopLossMode;
    lockedExitModel?: ExitStrategyModel;
    debug?: OptimizerDebug;
  },
  quotas: StrategySearchQuotas,
  riskThresholds: RiskThresholds,
  /**
   * true: stage 2 skips the trade list and the weekly statistics (they cost about as much as the
   * simulation itself); the caller must pass the profiles it keeps to `finalize`.
   */
  lazyWeekly: boolean,
  diversifyStage1 = false
): {
  profiles: OptimizerProfile[];
  totalWeeks: number;
  finalize: (p: OptimizerProfile) => void;
  baseSigOf: Map<OptimizerProfile, string>;
} {
  const {
    rawSetups,
    moneyCfg,
    excludeH4AndAbove,
    minSample,
    maxEquityDdCapPct,
    maxStagnationDaysCap,
    lockedSlMode,
    lockedExitModel,
    debug,
  } = params;
  const noFinalize = () => {};
  const emptyBaseSigOf = new Map<OptimizerProfile, string>();

  const pool = (
    excludeH4AndAbove
      ? rawSetups.filter((s) => !MACRO_TF_SET.has(s.tfTag || ''))
      : [...rawSetups]
  ).sort(
    (a, b) =>
      a.entryTimeMs - b.entryTimeMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );

  const N = pool.length;
  if (N === 0) return { profiles: [], totalWeeks: 0, finalize: noFinalize, baseSigOf: emptyBaseSigOf };

  const startBal = Math.max(10, moneyCfg.startingBalance || DEFAULT_STARTING_BALANCE);
  const lot = Math.max(0.01, moneyCfg.lotSize || DEFAULT_LOT_SIZE);
  const pipVal = Math.max(0.1, moneyCfg.pipValuePerStdLot || 10);
  const commPerTrade = Math.max(0, (moneyCfg.commissionPerLot || 0) * lot);

  const minEntryMs = pool[0].entryTimeMs;
  const maxEntryMs = pool[N - 1].entryTimeMs;
  const poolTotalWeeks =
    Math.round((weekStartMsUtc(maxEntryMs) - weekStartMsUtc(minEntryMs)) / (7 * 86_400_000)) + 1;
  const emptyResult = {
    profiles: [] as OptimizerProfile[],
    totalWeeks: poolTotalWeeks,
    finalize: noFinalize,
    baseSigOf: emptyBaseSigOf,
  };
  const splitAtMs =
    maxEntryMs > minEntryMs ? splitTimeMs(minEntryMs, maxEntryMs) : undefined;

  // Discover timeframes deterministically
  const tfList = Array.from(new Set(pool.map((s) => s.tfTag || 'M5'))).sort(
    (a, b) =>
      (CANONICAL_TF_ORDER[a] ?? 99) - (CANONICAL_TF_ORDER[b] ?? 99) ||
      a.localeCompare(b)
  );
  // Cap TF bitmask dimensions to 6 if somehow > 6, though normally <= 4 when excludeH4AndAbove
  const tfMap = new Map<string, number>();
  tfList.forEach((tf, idx) => tfMap.set(tf, idx));
  const tfCount = tfList.length;
  const maxTfMask = (1 << tfCount) - 1;

  // Map sessions: 6 presets -> hour -> 6-bit mask, and collapse 24 hours into S <= 6 disjoint session-mask slices
  const hourSessMask = new Uint8Array(24);
  for (let sIdx = 0; sIdx < MARKET_SESSION_PRESETS.length; sIdx++) {
    for (const hr of MARKET_SESSION_PRESETS[sIdx].hoursUtc) {
      if (hr >= 0 && hr < 24) hourSessMask[hr] |= 1 << sIdx;
    }
  }
  const sliceMasks: number[] = [];
  const hourToSlice = new Uint8Array(24);
  for (let hr = 0; hr < 24; hr++) {
    const m = hourSessMask[hr];
    let sIdx = sliceMasks.indexOf(m);
    if (sIdx === -1) {
      sIdx = sliceMasks.length;
      sliceMasks.push(m);
    }
    hourToSlice[hr] = sIdx;
  }
  const S = sliceMasks.length;

  // Map zones deterministically
  const zoneKeyToId = new Map<string, number>();
  const zoneKeys: string[] = [];
  const zoneTfList: number[] = [];

  const tfIdxArr = new Uint8Array(N);
  const sessMaskArr = new Uint8Array(N);
  const tradeSliceArr = new Uint8Array(N);
  const isBuyArr = new Uint8Array(N);
  const zoneIdArr = new Int32Array(N);
  const rawTrainArr = new Uint8Array(N);
  let rawTrainCount = 0;

  for (let i = 0; i < N; i++) {
    const s = pool[i];
    const tIdx = tfMap.get(s.tfTag || 'M5') ?? 0;
    tfIdxArr[i] = tIdx;
    const hr = ((Math.floor(s.entryTimeMs / 3_600_000) % 24) + 24) % 24;
    sessMaskArr[i] = hourSessMask[hr] ?? 1;
    tradeSliceArr[i] = hourToSlice[hr] ?? 0;
    isBuyArr[i] = s.isBuy ? 1 : 0;
    const zKey = nodeTypeKeyOf(s);
    let zId = zoneKeyToId.get(zKey);
    if (zId === undefined) {
      zId = zoneKeys.length;
      zoneKeyToId.set(zKey, zId);
      zoneKeys.push(zKey);
      zoneTfList.push(tIdx);
    }
    zoneIdArr[i] = zId;
    const isTr = splitAtMs === undefined || s.entryTimeMs < splitAtMs ? 1 : 0;
    rawTrainArr[i] = isTr;
    rawTrainCount += isTr;
  }
  const useTrainSplit = splitAtMs !== undefined && rawTrainCount >= 15;
  const isTrainArr = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    isTrainArr[i] = useTrainSplit ? rawTrainArr[i] : 1;
  }

  const Z = zoneKeys.length;
  const sessCount = MARKET_SESSION_PRESETS.length;
  const zoneTiers = OPTIMIZER_ZONE_TIERS;
  const zoneRawSliceMask = new Uint32Array(Z);
  for (let i = 0; i < N; i++) {
    zoneRawSliceMask[zoneIdArr[i]] |= 1 << tradeSliceArr[i];
  }
  const sessSliceMask = new Uint32Array(sessCount);
  for (let sIdx = 0; sIdx < sessCount; sIdx++) {
    const sBit = 1 << sIdx;
    let m = 0;
    for (let slIdxBucket = 0; slIdxBucket < S; slIdxBucket++) {
      if ((sliceMasks[slIdxBucket] & sBit) !== 0) m |= 1 << slIdxBucket;
    }
    sessSliceMask[sIdx] = m;
  }

  // Precomputed per-slMode arrays (avoids calling resolveEffectiveRForExitModel SL*Exit*N times with object allocations!)
  const minStop = Math.max(0, moneyCfg.minStopPips ?? 0);
  const slSkipMinStopArr = new Uint8Array(N);
  const slRiskMoneyArr = new Float64Array(N);
  const slHitTpArr = new Uint8Array(N);
  const slIsClosedArr = new Uint8Array(N);
  const slScaleAvgRArr = new Float64Array(N);
  const slScaleHitArr = new Uint8Array(N);
  const slScaleClosedArr = new Uint8Array(N);
  const slHasBeOnlyArr = new Uint8Array(N);
  const slBeHitArr = new Uint8Array(N);
  const slBeClosedArr = new Uint8Array(N);

  const zTrTot = new Int32Array(Z);
  const zTrWins = new Int32Array(Z);
  const zTrLosses = new Int32Array(Z);
  const zTrGp = new Float64Array(Z);
  const zTrGl = new Float64Array(Z);
  const zTrNet = new Float64Array(Z);
  const zTierMask = new Uint8Array(Z);

  const zsSize = Z * 2;
  const zsTot = new Int32Array(zsSize);
  const zsWins = new Int32Array(zsSize);
  const zsLosses = new Int32Array(zsSize);
  const zsGp = new Float64Array(zsSize);
  const zsGl = new Float64Array(zsSize);
  const zsNet = new Float64Array(zsSize);
  const zsLastCnt = new Int32Array(zsSize);
  const zsLastGp = new Float64Array(zsSize);
  const zsLastGl = new Float64Array(zsSize);
  const zsLastNet = new Float64Array(zsSize);

  // Per-(slice, zone, ...) typed accumulators filled in ONE single pass 0..N-1 per (slIdx, emIdx)
  const slZSize = S * Z;
  const slZTrTot = new Int32Array(slZSize);
  const slZTrWins = new Int32Array(slZSize);
  const slZTrLosses = new Int32Array(slZSize);
  const slZTrGp = new Float64Array(slZSize);
  const slZTrGl = new Float64Array(slZSize);
  const slZTrNet = new Float64Array(slZSize);

  const slZsSize = S * zsSize;
  const slZsTot = new Int32Array(slZsSize);
  const slZsWins = new Int32Array(slZsSize);
  const slZsLosses = new Int32Array(slZsSize);
  const slZsGp = new Float64Array(slZsSize);
  const slZsGl = new Float64Array(slZsSize);
  const slZsNet = new Float64Array(slZsSize);
  const slZsLastCnt = new Int32Array(slZsSize);
  const slZsLastGp = new Float64Array(slZsSize);
  const slZsLastGl = new Float64Array(slZsSize);
  const slZsLastNet = new Float64Array(slZsSize);

  // Buckets per (tfIdx, side(0=SELL,1=BUY), tier(0..3)) inside one session
  const bSize = tfCount * 2 * 4;
  const bTot = new Int32Array(bSize);
  const bWins = new Int32Array(bSize);
  const bLosses = new Int32Array(bSize);
  const bGp = new Float64Array(bSize);
  const bGl = new Float64Array(bSize);
  const bNet = new Float64Array(bSize);
  const bLastCnt = new Int32Array(bSize);
  const bLastGp = new Float64Array(bSize);
  const bLastGl = new Float64Array(bSize);
  const bLastNet = new Float64Array(bSize);

  interface Stage1Candidate {
    slIdx: number;
    emIdx: number;
    tfMask: number;
    sessIdx: number;
    sideIdx: 0 | 1 | 2; // 0=ALL, 1=BUY, 2=SELL
    tierIdx: number;
    zoneMaskSet: Uint8Array;
    zoneSig: string;
    baseSetKey: string;
    trades: number;
    winRate: number;
    profitFactor: number;
    netProfit: number;
    gl: number;
    retRatio: number;
    prelimScore: number;
    last30Pf: number | null;
    last30NetMoney: number;
    last30Trades: number;
    oosConsistent: boolean;
  }

  const byProfit: Stage1Candidate[] = [];
  const byScore: Stage1Candidate[] = [];
  const byPf: Stage1Candidate[] = [];
  const byWr: Stage1Candidate[] = [];
  const byLowGl: Stage1Candidate[] = [];
  const byLowRisk: Stage1Candidate[] = [];
  const byMedRisk: Stage1Candidate[] = [];
  const byHighRisk: Stage1Candidate[] = [];

  const minFloor = Math.max(3, minSample);
  const singleListCap = diversifyStage1 ? 1 : 0;
  const riskBandListCap = diversifyStage1 ? 2 : 0;

  // O-06: candidates that produce exactly the same trade set (e.g. sessions sharing all trade hours)
  // must not take several top-k slots. Keep one per key, preferring the simpler description.
  const seenStage1 = new Map<string, Stage1Candidate>();
  const popCount = (m: number): number => {
    let c = 0;
    for (let x = m; x > 0; x >>= 1) c += x & 1;
    return c;
  };
  const complexityOf = (c: Stage1Candidate): number => popCount(c.tfMask) * 100 - c.sessIdx;

  const tryInsertTop = (
    arr: Stage1Candidate[],
    k: number,
    newVal: number,
    getVal: (c: Stage1Candidate) => number,
    asc: boolean,
    baseSetKey = '',
    maxPerBase = 0
  ): boolean => {
    if (k <= 0) return false;
    const isFull = arr.length >= k;
    const worst = isFull ? getVal(arr[k - 1]) : 0;
    if (isFull && (asc ? newVal > worst : newVal < worst)) {
      return false;
    }
    if (maxPerBase > 0) {
      let baseCount = 0;
      let worstBaseVal = asc ? -Infinity : Infinity;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].baseSetKey !== baseSetKey) continue;
        baseCount++;
        const v = getVal(arr[i]);
        if (asc ? v > worstBaseVal : v < worstBaseVal) worstBaseVal = v;
      }
      if (baseCount >= maxPerBase) {
        return asc ? newVal <= worstBaseVal : newVal >= worstBaseVal;
      }
    }
    if (!isFull) return true;
    return asc ? newVal < worst : newVal > worst;
  };

  const insertTop = (
    arr: Stage1Candidate[],
    item: Stage1Candidate,
    k: number,
    cmp: (a: Stage1Candidate, b: Stage1Candidate) => number,
    maxPerBase = 0
  ) => {
    if (maxPerBase > 0) {
      let baseCount = 0;
      let worstIdx = -1;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].baseSetKey !== item.baseSetKey) continue;
        baseCount++;
        if (worstIdx === -1 || cmp(arr[i], arr[worstIdx]) > 0) worstIdx = i;
      }
      if (baseCount >= maxPerBase) {
        if (worstIdx >= 0 && cmp(item, arr[worstIdx]) < 0) {
          arr[worstIdx] = item;
          if (arr.length === k) arr.sort(cmp);
        }
        return;
      }
    }
    if (arr.length < k) {
      arr.push(item);
      if (arr.length === k) arr.sort(cmp);
      return;
    }
    if (cmp(item, arr[k - 1]) < 0) {
      arr[k - 1] = item;
      arr.sort(cmp);
    }
  };

  for (let slIdx = 0; slIdx < STOP_LOSS_MODES_ORDER.length; slIdx++) {
    const slMode = STOP_LOSS_MODES_ORDER[slIdx];
    if (lockedSlMode && slMode !== lockedSlMode) continue;

    // Pre-extract SL mode fields once per slMode (only 4*N instead of 40*N!)
    for (let i = 0; i < N; i++) {
      const s = pool[i];
      const m = s.slModes?.[slMode];
      const hitTP = m ? m.hitTP : s.hitTP ?? 0;
      const isClosed = m ? (m.isClosed ? 1 : 0) : s.isClosed ? 1 : 0;
      const rawRiskPips = (m ? m.riskPips : s.riskPips) ?? 0;
      slSkipMinStopArr[i] = minStop > 0 && rawRiskPips > 0 && rawRiskPips < minStop ? 1 : 0;
      const rPips = Math.max(1.5, rawRiskPips || 5);
      slRiskMoneyArr[i] = rPips * pipVal * lot;
      slHitTpArr[i] = hitTP;
      slIsClosedArr[i] = isClosed;
      const scaleAvg = m ? m.scaleOutAvgR : s.scaleOutAvgR ?? s.realizedR ?? 0;
      const scaleHit = m ? m.scaleOutHitTP : hitTP;
      slScaleAvgRArr[i] = scaleAvg;
      slScaleHitArr[i] = scaleHit;
      slScaleClosedArr[i] =
        m?.scaleOutClosed !== undefined
          ? m.scaleOutClosed ? 1 : 0
          : isClosed || scaleHit >= TP_COUNT || scaleAvg < 0
          ? 1
          : 0;
      if (m?.beOnlyHitTP !== undefined) {
        slHasBeOnlyArr[i] = 1;
        slBeHitArr[i] = m.beOnlyHitTP;
        slBeClosedArr[i] = m.beOnlyClosed ? 1 : 0;
      } else {
        slHasBeOnlyArr[i] = 0;
        slBeHitArr[i] = scaleHit;
        slBeClosedArr[i] = slScaleClosedArr[i];
      }
    }

    for (let emIdx = 0; emIdx < EXIT_STRATEGY_MODELS.length; emIdx++) {
      const emModel = EXIT_STRATEGY_MODELS[emIdx].model;
      if (lockedExitModel && emModel !== lockedExitModel) continue;
      const partialCfg = PARTIAL_EXIT_CONFIGS[emModel];
      const fixedCfg = FIXED_EXIT_CONFIGS[emModel];
      const isScaleOutBe = emModel === 'scale_out_be';
      const partialSplit = partialCfg ? resolveSteppedVolumes(partialCfg, lot) : null;
      const runnerLevel = partialCfg?.runnerLevel ?? 2;
      const runnerR = partialCfg?.runnerR ?? 2;
      const partialWinR =
        partialSplit !== null
          ? (partialSplit.tp1Vol * 1 + (partialSplit.runnerVol + partialSplit.remainderVol) * runnerR) / lot
          : 0;
      const partialBeR = partialSplit !== null ? partialSplit.tp1Vol / lot : 0;
      const fixedTargetLevel = fixedCfg?.targetLevel ?? 4;
      const fixedTargetR = fixedCfg?.targetR ?? 4;

      slZTrTot.fill(0);
      slZTrWins.fill(0);
      slZTrLosses.fill(0);
      slZTrGp.fill(0);
      slZTrGl.fill(0);
      slZTrNet.fill(0);
      slZsTot.fill(0);
      slZsWins.fill(0);
      slZsLosses.fill(0);
      slZsGp.fill(0);
      slZsGl.fill(0);
      slZsNet.fill(0);
      slZsLastCnt.fill(0);
      slZsLastGp.fill(0);
      slZsLastGl.fill(0);
      slZsLastNet.fill(0);

      // Single pass over 0..N-1 accumulating directly into disjoint session-mask slices
      for (let i = 0; i < N; i++) {
        if (slSkipMinStopArr[i]) continue;
        let effR = 0;
        let effClosed = 0;
        if (isScaleOutBe) {
          effR = slScaleAvgRArr[i];
          effClosed = slScaleClosedArr[i];
        } else if (partialCfg) {
          const hasBe = slHasBeOnlyArr[i] === 1;
          const trHit = slBeHitArr[i];
          const trClosed = slBeClosedArr[i];
          const sHit = slScaleHitArr[i];
          const hTp = slHitTpArr[i];
          const reachedRunner = hasBe
            ? trHit >= runnerLevel
            : sHit >= runnerLevel || (sHit === 0 && hTp >= runnerLevel);
          if (reachedRunner) {
            effR = partialWinR;
            effClosed = 1;
          } else if (trHit >= 1 || (!hasBe && hTp >= 1)) {
            effR = partialBeR;
            effClosed = trClosed;
          } else if (trClosed || slIsClosedArr[i]) {
            effR = -1;
            effClosed = 1;
          }
        } else {
          if (slHitTpArr[i] >= fixedTargetLevel) {
            effR = fixedTargetR;
            effClosed = 1;
          } else if (slIsClosedArr[i]) {
            effR = -1;
            effClosed = 1;
          }
        }

        if (!effClosed) continue;

        const net = Math.round((effR * slRiskMoneyArr[i] - commPerTrade) * 100) / 100;
        const oc = classifyOutcome(net, effR);
        const w = oc === 'win' ? 1 : 0;
        const l = oc === 'loss' ? 1 : 0;
        const slIdxBucket = tradeSliceArr[i];
        const z = zoneIdArr[i];
        const szOff = slIdxBucket * Z + z;
        const szsOff = slIdxBucket * zsSize + z * 2 + isBuyArr[i];

        slZsTot[szsOff] += 1;
        slZsWins[szsOff] += w;
        slZsLosses[szsOff] += l;
        if (net >= 0) slZsGp[szsOff] += net;
        else slZsGl[szsOff] += -net;
        slZsNet[szsOff] += net;

        if (isTrainArr[i]) {
          slZTrTot[szOff] += 1;
          slZTrWins[szOff] += w;
          slZTrLosses[szOff] += l;
          if (net >= 0) slZTrGp[szOff] += net;
          else slZTrGl[szOff] += -net;
          slZTrNet[szOff] += net;
        }
        // O-04: when the 70/30 split is off the zones were chosen on ALL data, so the "last 30%" is not an
        // out-of-sample test; do not accumulate it (rows stay untested).
        if (useTrainSplit && !rawTrainArr[i]) {
          slZsLastCnt[szsOff] += 1;
          if (net >= 0) slZsLastGp[szsOff] += net;
          else slZsLastGl[szsOff] += -net;
          slZsLastNet[szsOff] += net;
        }
      }

      for (let sessIdx = 0; sessIdx < sessCount; sessIdx++) {
        const sBit = 1 << sessIdx;

        zTrTot.fill(0);
        zTrWins.fill(0);
        zTrLosses.fill(0);
        zTrGp.fill(0);
        zTrGl.fill(0);
        zTrNet.fill(0);
        zTierMask.fill(0);
        zsTot.fill(0);
        zsWins.fill(0);
        zsLosses.fill(0);
        zsGp.fill(0);
        zsGl.fill(0);
        zsNet.fill(0);
        zsLastCnt.fill(0);
        zsLastGp.fill(0);
        zsLastGl.fill(0);
        zsLastNet.fill(0);

        for (let slIdxBucket = 0; slIdxBucket < S; slIdxBucket++) {
          if ((sliceMasks[slIdxBucket] & sBit) === 0) continue;
          const zBase = slIdxBucket * Z;
          for (let z = 0; z < Z; z++) {
            const szOff = zBase + z;
            const c = slZTrTot[szOff];
            if (c > 0) {
              zTrTot[z] += c;
              zTrWins[z] += slZTrWins[szOff];
              zTrLosses[z] += slZTrLosses[szOff];
              zTrGp[z] += slZTrGp[szOff];
              zTrGl[z] += slZTrGl[szOff];
              zTrNet[z] += slZTrNet[szOff];
            }
          }
          const zsBase = slIdxBucket * zsSize;
          for (let zs = 0; zs < zsSize; zs++) {
            const szsOff = zsBase + zs;
            const c = slZsTot[szsOff];
            if (c > 0) {
              zsTot[zs] += c;
              zsWins[zs] += slZsWins[szsOff];
              zsLosses[zs] += slZsLosses[szsOff];
              zsGp[zs] += slZsGp[szsOff];
              zsGl[zs] += slZsGl[szsOff];
              zsNet[zs] += slZsNet[szsOff];
              zsLastCnt[zs] += slZsLastCnt[szsOff];
              zsLastGp[zs] += slZsLastGp[szsOff];
              zsLastGl[zs] += slZsLastGl[szsOff];
              zsLastNet[zs] += slZsLastNet[szsOff];
            }
          }
        }

        let anyZonePasses = false;
        bTot.fill(0);
        bWins.fill(0);
        bLosses.fill(0);
        bGp.fill(0);
        bGl.fill(0);
        bNet.fill(0);
        bLastCnt.fill(0);
        bLastGp.fill(0);
        bLastGl.fill(0);
        bLastNet.fill(0);

        for (let z = 0; z < Z; z++) {
          const tot = zTrTot[z];
          if (tot < minSample) continue;
          const net = zTrNet[z];
          const gl = zTrGl[z];
          const gp = zTrGp[z];
          const pf = gl > 0 ? gp / gl : gp > 0 ? 99.9 : 0;
          const dec = zTrWins[z] + zTrLosses[z];
          const wr = dec > 0 ? (zTrWins[z] / dec) * 100 : 0;
          let mask = 0;
          if (net > 0 && pf >= zoneTiers[0].minPf) mask |= 1;
          if (pf >= zoneTiers[1].minPf && wr >= zoneTiers[1].minWr) mask |= 2;
          if (pf >= zoneTiers[2].minPf && wr >= zoneTiers[2].minWr) mask |= 4;
          if (pf >= zoneTiers[3].minPf && wr >= zoneTiers[3].minWr) mask |= 8;
          zTierMask[z] = mask;
          if (mask === 0) continue;
          anyZonePasses = true;

          const tfBase = zoneTfList[z] * 2;
          for (let sd = 0; sd < 2; sd++) {
            const zs = z * 2 + sd;
            const zt = zsTot[zs];
            if (zt === 0) continue;
            const zw = zsWins[zs];
            const zl = zsLosses[zs];
            const zgp = zsGp[zs];
            const zgl = zsGl[zs];
            const znet = zsNet[zs];
            const zlc = zsLastCnt[zs];
            const zlgp = zsLastGp[zs];
            const zlgl = zsLastGl[zs];
            const zlnet = zsLastNet[zs];
            for (let tier = 0; tier < 4; tier++) {
              if ((mask & (1 << tier)) === 0) continue;
              const idx = (tfBase + sd) * 4 + tier;
              bTot[idx] += zt;
              bWins[idx] += zw;
              bLosses[idx] += zl;
              bGp[idx] += zgp;
              bGl[idx] += zgl;
              bNet[idx] += znet;
              bLastCnt[idx] += zlc;
              bLastGp[idx] += zlgp;
              bLastGl[idx] += zlgl;
              bLastNet[idx] += zlnet;
            }
          }
        }
        if (!anyZonePasses) continue;

        const seenTierZoneSigs = new Set<string>();
        for (let tierIdx = 0; tierIdx < 4; tierIdx++) {
          const tierBit = 1 << tierIdx;
          let tfHasZoneMask = 0;
          const tierZones: number[] = [];
          for (let z = 0; z < Z; z++) {
            if (zTierMask[z] & tierBit) {
              tfHasZoneMask |= 1 << zoneTfList[z];
              tierZones.push(z);
            }
          }
          if (tfHasZoneMask === 0) continue;
          const tierZoneSig = tierZones.join(',');
          if (seenTierZoneSigs.has(tierZoneSig)) continue;
          seenTierZoneSigs.add(tierZoneSig);

          for (let tfMask = 1; tfMask <= maxTfMask; tfMask++) {
            if ((tfMask & tfHasZoneMask) !== tfMask) continue;

            // Evaluate combined BUY+SELL only (sideIdx=0 / 'ALL'); directional split is omitted from optimizer search
            const sideIdx = 0 as 0 | 1 | 2;
            {
              let tot = 0;
              let wins = 0;
              let losses = 0;
              let gp = 0;
              let gl = 0;
              let net = 0;
              let lastCnt = 0;
              let lastGp = 0;
              let lastGl = 0;
              let lastNet = 0;

              for (let tfIdx = 0; tfIdx < tfCount; tfIdx++) {
                if ((tfMask & (1 << tfIdx)) === 0) continue;
                for (let sd = 0; sd < 2; sd++) {
                  const idx = (tfIdx * 2 + sd) * 4 + tierIdx;
                  tot += bTot[idx];
                  wins += bWins[idx];
                  losses += bLosses[idx];
                  gp += bGp[idx];
                  gl += bGl[idx];
                  net += bNet[idx];
                  lastCnt += bLastCnt[idx];
                  lastGp += bLastGp[idx];
                  lastGl += bLastGl[idx];
                  lastNet += bLastNet[idx];
                }
              }

              if (tot < minFloor || net <= 0) continue;

              const dec = wins + losses;
              const wr = Number((dec > 0 ? (wins / dec) * 100 : 0).toFixed(1));
              const pf = Number((gl > 0 ? gp / gl : gp > 0 ? 99.9 : 0).toFixed(2));
              const netRounded = Number(net.toFixed(2));

              const last30Pf =
                lastCnt === 0
                  ? null
                  : lastGl > 0
                  ? Number((lastGp / lastGl).toFixed(2))
                  : lastGp > 0
                  ? 99.9
                  : 0;
              // O-03: without at least 3 trades in the last 30% the strategy is untested, not "stable".
              const oosConsistent =
                splitAtMs === undefined
                  ? true
                  : lastCnt >= 3 && lastNet > 0 && (last30Pf ?? 0) >= 1.0;

              const wrScore = Math.max(0, Math.min(1, (wr - 35) / 50)) * 20;
              const pfScore = Math.max(0, Math.min(1, (Math.min(pf, 4.0) - 1.0) / 3.0)) * 15;
              const oosScore = oosStabilityPoints(splitAtMs === undefined, lastCnt, lastNet, last30Pf);
              const retRatio = net / Math.max(startBal * 0.05, gl * 0.25 + startBal * 0.05);
              const prelimScore =
                Math.log1p(net) * 6 + Math.min(10, retRatio) * 2.5 + wrScore + pfScore + oosScore;

              let pickedZones: number[] | null = null;
              let zoneSig = '';
              let baseSetKey = '';
              if (diversifyStage1) {
                pickedZones = [];
                let tradeSliceMask = 0;
                const sMask = sessSliceMask[sessIdx];
                for (let ti = 0; ti < tierZones.length; ti++) {
                  const z = tierZones[ti];
                  if (tfMask & (1 << zoneTfList[z])) {
                    pickedZones.push(z);
                    tradeSliceMask |= zoneRawSliceMask[z] & sMask;
                  }
                }
                zoneSig = pickedZones.join(',');
                baseSetKey = `${sideIdx}|${zoneSig}|${tradeSliceMask}`;
              }

              const wantScore = tryInsertTop(byScore, quotas.byScore, prelimScore, (c) => c.prelimScore, false, baseSetKey, singleListCap);
              const wantProfit = tryInsertTop(byProfit, quotas.byProfit, netRounded, (c) => c.netProfit, false, baseSetKey, singleListCap);
              const wantPf = tryInsertTop(byPf, quotas.byPf, pf, (c) => c.profitFactor, false, baseSetKey, singleListCap);
              const wantWr = tryInsertTop(byWr, quotas.byWr, wr, (c) => c.winRate, false, baseSetKey, singleListCap);
              const wantLowGl = tryInsertTop(byLowGl, quotas.byLowGl, gl, (c) => c.gl, true, baseSetKey, singleListCap);
              const wantLowRisk =
                wr >= riskThresholds.lowMinWinRate &&
                tryInsertTop(byLowRisk, quotas.byLowRisk, retRatio, (c) => c.retRatio, false, baseSetKey, riskBandListCap);
              // byMedRisk is a band (medMin <= wr < lowMin), not "wr >= medMin": both lists are ordered the same way,
              // so a plain gate would only repeat the byLowRisk rows and strategies between the two limits would
              // rarely reach stage 2 (owner decision, 2026-12-03).
              const wantMedRisk =
                wr >= riskThresholds.medMinWinRate &&
                wr < riskThresholds.lowMinWinRate &&
                tryInsertTop(byMedRisk, quotas.byMedRisk, retRatio, (c) => c.retRatio, false, baseSetKey, riskBandListCap);
              const wantHighRisk =
                wr >= riskThresholds.highMinWinRate &&
                wr < riskThresholds.medMinWinRate &&
                tryInsertTop(byHighRisk, quotas.byHighRisk, retRatio, (c) => c.retRatio, false, baseSetKey, riskBandListCap);

              if (!wantScore && !wantProfit && !wantPf && !wantWr && !wantLowGl && !wantLowRisk && !wantMedRisk && !wantHighRisk) {
                continue;
              }

              if (!pickedZones) {
                pickedZones = [];
                for (let ti = 0; ti < tierZones.length; ti++) {
                  const z = tierZones[ti];
                  if (tfMask & (1 << zoneTfList[z])) {
                    pickedZones.push(z);
                  }
                }
                zoneSig = pickedZones.join(',');
              }

              const zoneMaskSet = new Uint8Array(Z);
              for (let pi = 0; pi < pickedZones.length; pi++) {
                zoneMaskSet[pickedZones[pi]] = 1;
              }
              const dupKey = `${slIdx}|${emIdx}|${sideIdx}|${zoneSig}|${tot}|${Math.round(net * 100)}|${Math.round(gl * 100)}`;
              const prevDup = seenStage1.get(dupKey);
              if (prevDup) {
                // Same trade set already in the lists: only swap in the simpler description (in place).
                if (popCount(tfMask) * 100 - sessIdx < complexityOf(prevDup)) {
                  prevDup.tfMask = tfMask;
                  prevDup.sessIdx = sessIdx;
                  prevDup.tierIdx = tierIdx;
                  prevDup.zoneMaskSet = zoneMaskSet;
                }
                continue;
              }

              const cand: Stage1Candidate = {
                slIdx,
                emIdx,
                tfMask,
                sessIdx,
                sideIdx,
                tierIdx,
                zoneMaskSet,
                zoneSig,
                baseSetKey,
                trades: tot,
                winRate: wr,
                profitFactor: pf,
                netProfit: netRounded,
                gl,
                retRatio,
                prelimScore,
                last30Pf,
                last30NetMoney: Number(lastNet.toFixed(2)),
                last30Trades: lastCnt,
                oosConsistent,
              };

              seenStage1.set(dupKey, cand);
              if (wantScore) insertTop(byScore, cand, quotas.byScore, (a, b) => b.prelimScore - a.prelimScore, singleListCap);
              if (wantProfit) insertTop(byProfit, cand, quotas.byProfit, (a, b) => b.netProfit - a.netProfit, singleListCap);
              if (wantPf) insertTop(byPf, cand, quotas.byPf, (a, b) => b.profitFactor - a.profitFactor || b.netProfit - a.netProfit, singleListCap);
              if (wantWr) insertTop(byWr, cand, quotas.byWr, (a, b) => b.winRate - a.winRate || b.netProfit - a.netProfit, singleListCap);
              if (wantLowGl) insertTop(byLowGl, cand, quotas.byLowGl, (a, b) => a.gl - b.gl || b.netProfit - a.netProfit, singleListCap);
              if (wantLowRisk) insertTop(byLowRisk, cand, quotas.byLowRisk, (a, b) => b.retRatio - a.retRatio || b.netProfit - a.netProfit, riskBandListCap);
              if (wantMedRisk) insertTop(byMedRisk, cand, quotas.byMedRisk, (a, b) => b.retRatio - a.retRatio || b.netProfit - a.netProfit, riskBandListCap);
              if (wantHighRisk) insertTop(byHighRisk, cand, quotas.byHighRisk, (a, b) => b.retRatio - a.retRatio || b.netProfit - a.netProfit, riskBandListCap);
            }
          }
        }
      }
    }
  }

  // Merge unique Stage 1 candidates for the exact stage-2 simulation. Every list is fully sorted by its own
  // criterion (insertTop sorts only once a list is full), then merged round-robin so each criterion
  // (score, profit, PF, win rate, low gross loss) keeps its share when the cap is hit.
  const stage2Cap = 150;
  byScore.sort((a, b) => b.prelimScore - a.prelimScore);
  byProfit.sort((a, b) => b.netProfit - a.netProfit);
  byPf.sort((a, b) => b.profitFactor - a.profitFactor || b.netProfit - a.netProfit);
  byWr.sort((a, b) => b.winRate - a.winRate || b.netProfit - a.netProfit);
  byLowGl.sort((a, b) => a.gl - b.gl || b.netProfit - a.netProfit);
  byLowRisk.sort((a, b) => b.retRatio - a.retRatio || b.netProfit - a.netProfit);
  byMedRisk.sort((a, b) => b.retRatio - a.retRatio || b.netProfit - a.netProfit);
  byHighRisk.sort((a, b) => b.retRatio - a.retRatio || b.netProfit - a.netProfit);
  const mergedMap = new Map<string, Stage1Candidate>();
  const mergeLists = [byScore, byProfit, byPf, byWr, byLowGl, byLowRisk, byMedRisk, byHighRisk];
  const longest = Math.max(...mergeLists.map((l) => l.length));
  for (let round = 0; round < longest && mergedMap.size < stage2Cap; round++) {
    for (const list of mergeLists) {
      if (round >= list.length) continue;
      const c = list[round];
      const k = `${c.slIdx}|${c.emIdx}|${c.sessIdx}|${c.sideIdx}|${c.zoneSig}`;
      if (!mergedMap.has(k)) mergedMap.set(k, c);
      if (mergedMap.size >= stage2Cap) break;
    }
  }

  if (debug) {
    const info = (c: Stage1Candidate): OptimizerCandidateInfo => ({
      slMode: STOP_LOSS_MODES_ORDER[c.slIdx],
      exitModel: EXIT_STRATEGY_MODELS[c.emIdx].model,
      sessionId: MARKET_SESSION_PRESETS[c.sessIdx].id,
      side: c.sideIdx === 1 ? 'BUY' : c.sideIdx === 2 ? 'SELL' : 'ALL',
      allowedTfs: tfList.filter((_, idx) => (c.tfMask & (1 << idx)) !== 0),
      selectedZoneKeys: zoneKeys.filter((_, idx) => c.zoneMaskSet[idx] === 1),
      trades: c.trades,
      winRate: c.winRate,
      profitFactor: c.profitFactor,
      netProfit: c.netProfit,
      gl: c.gl,
    });
    debug.stage1Lists = {
      byScore: byScore.map(info),
      byProfit: byProfit.map(info),
      byPf: byPf.map(info),
      byWr: byWr.map(info),
      byLowGl: byLowGl.map(info),
      ...(quotas.byLowRisk > 0 ? { byLowRisk: byLowRisk.map(info) } : {}),
      ...(quotas.byMedRisk > 0 ? { byMedRisk: byMedRisk.map(info) } : {}),
      ...(quotas.byHighRisk > 0 ? { byHighRisk: byHighRisk.map(info) } : {}),
    };
    debug.stage2Candidates = Array.from(mergedMap.values()).map(info);
  }

  if (mergedMap.size === 0) return emptyResult;

  // Stage 2: Exact portfolio simulation on top ~150 candidates
  interface Stage2Eval {
    cand: Stage1Candidate;
    sim: ReturnType<typeof computePortfolioSimulation>;
    allowedTfs: string[];
    selectedZoneKeys: string[];
    baseTradeSig: string;
    tradeSig: string;
    returnToDdRatio: number;
    accountWiped: boolean;
    subSetups: SimulatedTradeSetup[];
    weekly?: ReturnType<typeof computeWeeklyStats>;
    stag?: StagnationMonthlyStats;
  }
  const stage2: Stage2Eval[] = [];
  const wipedStage2: Stage2Eval[] = [];
  const weeklyBySig = new Map<string, ReturnType<typeof computeWeeklyStats>>();
  const stagBySig = new Map<string, StagnationMonthlyStats>();
  const stagCapActive = maxStagnationDaysCap !== undefined && maxStagnationDaysCap > 0;

  for (const cand of mergedMap.values()) {
    const slMode = STOP_LOSS_MODES_ORDER[cand.slIdx];
    const em = EXIT_STRATEGY_MODELS[cand.emIdx];
    const sBit = 1 << cand.sessIdx;

    const subSetups: SimulatedTradeSetup[] = [];
    let h1 = 0x811c9dc5;
    let h2 = 0;
    for (let i = 0; i < N; i++) {
      if ((cand.tfMask & (1 << tfIdxArr[i])) === 0) continue;
      if ((sessMaskArr[i] & sBit) === 0) continue;
      if (cand.sideIdx === 1 && !isBuyArr[i]) continue;
      if (cand.sideIdx === 2 && isBuyArr[i]) continue;
      if (!cand.zoneMaskSet[zoneIdArr[i]]) continue;
      subSetups.push(pool[i]);
      h1 = (Math.imul(h1 ^ i, 16777619)) >>> 0;
      h2 = (h2 + Math.imul(i + 1, 2654435761)) >>> 0;
    }
    if (subSetups.length === 0) continue;

    const sim = computePortfolioSimulation(
      subSetups,
      {
        ...moneyCfg,
        slModeOverride: slMode,
        exitModel: em.model,
      },
      { kpisOnly: true, alreadySorted: true, collectTrades: !lazyWeekly || stagCapActive }
    );
    if (sim.kpis.closedTrades < Math.max(3, minSample) || sim.kpis.netProfit <= 0) continue;
    if (
      maxEquityDdCapPct !== undefined &&
      maxEquityDdCapPct > 0 &&
      sim.kpis.maxEquityDdPct > maxEquityDdCapPct
    ) {
      continue;
    }
    let stag: StagnationMonthlyStats | undefined;
    if (stagCapActive) {
      stag = computeStagnationStats(sim.evaluatedTrades, minEntryMs, maxEntryMs);
      if (stag.maxStagnationDays > maxStagnationDaysCap) continue;
    }

    const allowedTfs = tfList.filter((_, idx) => (cand.tfMask & (1 << idx)) !== 0);
    const selectedZoneKeys = zoneKeys.filter((_, idx) => cand.zoneMaskSet[idx] === 1);
    const denom = Math.max(startBal * 0.05, sim.kpis.maxEquityDdMoney);
    const returnToDdRatio = Number((sim.kpis.netProfit / denom).toFixed(2));

    const accountWiped = sim.kpis.maxEquityDdPct >= 100;
    // The same trade set under the same stop/exit models has the same weeks: compute them once.
    const baseTradeSig = `${subSetups.length}|${h1}|${h2}`;
    const tradeSig = `${slMode}|${em.model}|${baseTradeSig}`;
    let weekly: ReturnType<typeof computeWeeklyStats> | undefined;
    if (!lazyWeekly) {
      weekly = weeklyBySig.get(tradeSig);
      if (!weekly) {
        weekly = computeWeeklyStats(sim.evaluatedTrades, minEntryMs, maxEntryMs);
        weeklyBySig.set(tradeSig, weekly);
      }
    }
    (accountWiped ? wipedStage2 : stage2).push({
      cand,
      sim,
      allowedTfs,
      selectedZoneKeys,
      baseTradeSig,
      tradeSig,
      returnToDdRatio,
      accountWiped,
      subSetups,
      weekly,
      stag,
    });
  }

  // Wiped accounts (floating drawdown >= 100%) are dropped; they are only kept, flagged, when nothing else is left.
  if (stage2.length === 0) stage2.push(...wipedStage2);
  if (stage2.length === 0) return emptyResult;

  // Deduplicate identical trade sets under the same (slMode, exitModel), preferring simpler description
  const dedupedMap = new Map<string, Stage2Eval>();
  for (const item of stage2) {
    const prev = dedupedMap.get(item.tradeSig);
    if (!prev) {
      dedupedMap.set(item.tradeSig, item);
    } else {
      const prevComplexity = prev.allowedTfs.length * 100 - prev.cand.sessIdx;
      const itemComplexity = item.allowedTfs.length * 100 - item.cand.sessIdx;
      if (itemComplexity < prevComplexity) {
        dedupedMap.set(item.tradeSig, item);
      }
    }
  }
  const uniqueEvals = Array.from(dedupedMap.values());

  let maxCandProfit = 1e-6;
  let maxCandReturnToDd = 1e-6;
  for (const e of uniqueEvals) {
    if (e.sim.kpis.netProfit > maxCandProfit) maxCandProfit = e.sim.kpis.netProfit;
    if (e.returnToDdRatio > maxCandReturnToDd) maxCandReturnToDd = e.returnToDdRatio;
  }

  const scored: OptimizerProfile[] = uniqueEvals.map((e) => {
    const { cand, sim, allowedTfs, selectedZoneKeys, returnToDdRatio } = e;
    const slMode = STOP_LOSS_MODES_ORDER[cand.slIdx];
    const em = EXIT_STRATEGY_MODELS[cand.emIdx];
    const preset = MARKET_SESSION_PRESETS[cand.sessIdx];
    const sideStr: 'ALL' | 'BUY' | 'SELL' =
      cand.sideIdx === 1 ? 'BUY' : cand.sideIdx === 2 ? 'SELL' : 'ALL';

    const profitNorm =
      Math.max(0, Math.min(1, sim.kpis.netProfit / maxCandProfit)) * 30;
    const returnToDdNorm =
      Math.max(0, Math.min(1, returnToDdRatio / maxCandReturnToDd)) * 25;
    const winRateNorm =
      Math.max(0, Math.min(1, (sim.kpis.winRate - 35) / 50)) * 20;
    const pfNorm =
      Math.max(0, Math.min(1, (Math.min(sim.kpis.profitFactor, 4.0) - 1.0) / 3.0)) * 15;
    const oosBonus = oosStabilityPoints(
      splitAtMs === undefined,
      cand.last30Trades,
      cand.last30NetMoney,
      cand.last30Pf
    );
    const compositeScore = Number(
      (profitNorm + returnToDdNorm + winRateNorm + pfNorm + oosBonus).toFixed(1)
    );

    const tfLabel =
      allowedTfs.length === tfList.length
        ? excludeH4AndAbove
          ? 'همه تایم‌های مجاز'
          : 'همه تایم‌ها'
        : allowedTfs.join('+');

    return {
      rank: 0,
      goal: 'max_profit',
      compositeScore,
      returnToDdRatio,
      titleFa: `${SL_MODE_LABELS_FA[slMode]} · ${em.title}`,
      subtitleFa: `${tfLabel} · ${preset.titleFa} · ${sideStr === 'ALL' ? 'همه جهت‌ها' : sideStr} · ${zoneTiers[cand.tierIdx].label} (${selectedZoneKeys.length} ناحیه)`,
      slMode,
      slModeTitleFa: SL_MODE_LABELS_FA[slMode],
      exitModel: em.model,
      exitModelTitleFa: em.title,
      sessionId: preset.id,
      sessionTitleFa: preset.titleFa,
      allowedTfs,
      allowedHours: [...preset.hoursUtc],
      side: sideStr,
      selectedZoneKeys,
      trades: sim.kpis.closedTrades,
      winRate: sim.kpis.winRate,
      profitFactor: sim.kpis.profitFactor,
      netProfit: sim.kpis.netProfit,
      maxDdMoney: sim.kpis.maxDdMoney,
      maxDdPct: sim.kpis.maxDdPct,
      maxEquityDdMoney: sim.kpis.maxEquityDdMoney,
      maxEquityDdPct: sim.kpis.maxEquityDdPct,
      oosConsistent: cand.oosConsistent,
      last30Pf: cand.last30Pf,
      last30NetMoney: cand.last30NetMoney,
      last30Trades: cand.last30Trades,
      trainSplitActive: useTrainSplit || splitAtMs === undefined,
      ...(e.accountWiped ? { accountWiped: true } : {}),
      riskClass: null,
      activeWeeks: 0,
      profitableWeeks: 0,
      totalWeeks: 0,
      worstWeekMoney: 0,
      profitableWeeksPct: null,
      maxStagnationDays: 0,
      activeMonths: 0,
      profitableMonths: 0,
      totalMonths: 0,
      profitableMonthsPct: null,
    };
  });

  // Fills the weekly fields and the risk class of a profile (its stage-2 numbers are already in it).
  const evalOfProfile = new Map<OptimizerProfile, Stage2Eval>();
  const baseSigOf = new Map<OptimizerProfile, string>();
  uniqueEvals.forEach((e, i) => {
    evalOfProfile.set(scored[i], e);
    baseSigOf.set(scored[i], e.baseTradeSig);
  });
  const finalize = (p: OptimizerProfile): void => {
    const e = evalOfProfile.get(p);
    if (!e) return;
    if (!e.weekly || !e.stag) {
      const sim = computePortfolioSimulation(
        e.subSetups,
        {
          ...moneyCfg,
          slModeOverride: STOP_LOSS_MODES_ORDER[e.cand.slIdx],
          exitModel: EXIT_STRATEGY_MODELS[e.cand.emIdx].model,
        },
        { kpisOnly: true, alreadySorted: true, collectTrades: true }
      );
      if (!e.weekly) e.weekly = computeWeeklyStats(sim.evaluatedTrades, minEntryMs, maxEntryMs);
      if (!e.stag) e.stag = computeStagnationStats(sim.evaluatedTrades, minEntryMs, maxEntryMs);
    }
    const w = e.weekly;
    p.riskClass = classifyRisk(
      {
        winRate: p.winRate,
        maxDdPct: p.maxEquityDdPct,
        maxDdMoney: p.maxEquityDdMoney,
        activeWeeks: w.activeWeeks,
        accountWiped: e.accountWiped,
      },
      riskThresholds
    );
    p.activeWeeks = w.activeWeeks;
    p.profitableWeeks = w.profitableWeeks;
    p.totalWeeks = w.totalWeeks;
    p.worstWeekMoney = w.worstWeekMoney;
    p.profitableWeeksPct = w.profitableWeeksPct;
    const s = e.stag;
    p.maxStagnationDays = s.maxStagnationDays;
    p.activeMonths = s.activeMonths;
    p.profitableMonths = s.profitableMonths;
    p.totalMonths = s.totalMonths;
    p.profitableMonthsPct = s.profitableMonthsPct;
  };
  if (!lazyWeekly) scored.forEach(finalize);

  return { profiles: scored, totalWeeks: poolTotalWeeks, finalize, baseSigOf };
}

export function extractTopStrategies(params: {
  rawSetups: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  excludeH4AndAbove: boolean;
  minSample: number;
  maxEquityDdCapPct?: number;
  maxStagnationDaysCap?: number;
  lockedSlMode?: StopLossMode;
  lockedExitModel?: ExitStrategyModel;
  topN?: number;
  debug?: OptimizerDebug;
  /** The user's risk limits; defaults to `DEFAULT_RISK_THRESHOLDS`. */
  riskThresholds?: RiskThresholds;
}): OptimizerProfile[] {
  const { topN = 20, riskThresholds = DEFAULT_RISK_THRESHOLDS, ...searchParams } = params;
  const { profiles: scored, finalize } = searchStrategies(
    searchParams,
    TOP_STRATEGIES_QUOTAS,
    riskThresholds,
    true,
    false
  );

  // O-02: strategies that stayed profitable in the last 30% (oosConsistent) come first, then the score order.
  scored.sort(
    (a, b) =>
      Number(b.oosConsistent) - Number(a.oosConsistent) ||
      b.compositeScore - a.compositeScore ||
      b.netProfit - a.netProfit ||
      b.profitFactor - a.profitFactor ||
      strategyTieBreak(a, b)
  );

  const finalList = scored.slice(0, topN);
  for (let i = 0; i < finalList.length; i++) {
    finalList[i].rank = i + 1;
    finalize(finalList[i]);
  }
  return finalList;
}

export interface StrategyCategories {
  low: OptimizerProfile[];
  medium: OptimizerProfile[];
  high: OptimizerProfile[];
  topProfit: OptimizerProfile[];
  /** Calendar weeks of the whole pool (0 for an empty pool). */
  totalWeeks: number;
}

/** Descending order on a percentage; null (no active week) goes last. */
const pctDesc = (a: number | null, b: number | null): number => (b ?? -1) - (a ?? -1);

function preferCategoryWinner(cand: OptimizerProfile, best: OptimizerProfile): boolean {
  if (Boolean(cand.accountWiped) !== Boolean(best.accountWiped)) {
    return !cand.accountWiped;
  }
  if (cand.netProfit !== best.netProfit) {
    return cand.netProfit > best.netProfit;
  }
  if (Boolean(cand.oosConsistent) !== Boolean(best.oosConsistent)) {
    return Boolean(cand.oosConsistent);
  }
  if (cand.returnToDdRatio !== best.returnToDdRatio) {
    return cand.returnToDdRatio > best.returnToDdRatio;
  }
  if (cand.profitFactor !== best.profitFactor) {
    return cand.profitFactor > best.profitFactor;
  }
  return strategyTieBreak(cand, best) < 0;
}

function dedupeCategoryByTradeSet(
  list: OptimizerProfile[],
  baseSigOf: Map<OptimizerProfile, string>
): OptimizerProfile[] {
  const bestBySig = new Map<string, OptimizerProfile>();
  for (const p of list) {
    const key =
      baseSigOf.get(p) ??
      `${p.side}|${p.allowedTfs.slice().sort().join(',')}|${p.allowedHours.slice().sort((a, b) => a - b).join(',')}|${p.selectedZoneKeys.slice().sort().join(',')}`;
    const prev = bestBySig.get(key);
    if (!prev || preferCategoryWinner(p, prev)) {
      bestBySig.set(key, p);
    }
  }
  return Array.from(bestBySig.values());
}

/**
 * Same search as `extractTopStrategies`, but returns four lists (low risk, medium risk, high risk, most
 * profitable) with weekly statistics. The risk class is decided from exact stage-2 numbers.
 */
export function extractStrategyCategories(params: {
  rawSetups: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  excludeH4AndAbove: boolean;
  minSample: number;
  maxEquityDdCapPct?: number;
  maxStagnationDaysCap?: number;
  lockedSlMode?: StopLossMode;
  lockedExitModel?: ExitStrategyModel;
  riskThresholds: RiskThresholds;
  topNPerCategory?: number;
  debug?: OptimizerDebug;
}): StrategyCategories {
  const { riskThresholds, topNPerCategory = 20, ...searchParams } = params;
  const { profiles, totalWeeks, baseSigOf } = searchStrategies(
    searchParams,
    CATEGORY_QUOTAS,
    riskThresholds,
    false,
    true
  );

  const byOos = (a: OptimizerProfile, b: OptimizerProfile) =>
    Number(b.oosConsistent) - Number(a.oosConsistent);
  const byProfit = (a: OptimizerProfile, b: OptimizerProfile) =>
    b.netProfit - a.netProfit || b.profitFactor - a.profitFactor;

  const cut = (list: OptimizerProfile[]): OptimizerProfile[] => {
    const out = list.slice(0, topNPerCategory);
    out.forEach((p, i) => {
      p.rank = i + 1;
    });
    return out;
  };

  // topProfit gets copies: a profile can be in its risk list and here, and each list has its own rank.
  const topProfit = cut(
    dedupeCategoryByTradeSet(profiles, baseSigOf)
      .map((p) => ({ ...p }))
      .sort((a, b) => byProfit(a, b) || strategyTieBreak(a, b))
  );
  const ofClass = (c: RiskClass) =>
    dedupeCategoryByTradeSet(
      profiles.filter((p) => p.riskClass === c),
      baseSigOf
    );

  const low = cut(
    ofClass('low').sort(
      (a, b) =>
        byOos(a, b) ||
        pctDesc(a.profitableWeeksPct, b.profitableWeeksPct) ||
        b.returnToDdRatio - a.returnToDdRatio ||
        b.netProfit - a.netProfit ||
        strategyTieBreak(a, b)
    )
  );
  const medium = cut(
    ofClass('medium').sort(
      (a, b) =>
        byOos(a, b) ||
        b.returnToDdRatio - a.returnToDdRatio ||
        b.netProfit - a.netProfit ||
        strategyTieBreak(a, b)
    )
  );
  const high = cut(ofClass('high').sort((a, b) => byProfit(a, b) || strategyTieBreak(a, b)));

  return { low, medium, high, topProfit, totalWeeks };
}

export type StrategyCategoryId = 'low' | 'medium' | 'high' | 'topProfit';

export const STRATEGY_CATEGORY_ORDER: StrategyCategoryId[] = ['low', 'medium', 'high', 'topProfit'];

export const STRATEGY_CATEGORY_LABELS_FA: Record<StrategyCategoryId, string> = {
  low: 'کم‌ریسک',
  medium: 'ریسک متوسط',
  high: 'پرریسک',
  topProfit: 'پرسودترین',
};

/** First non-empty category in tab order; null when every list is empty. */
export function pickDefaultCategory(c: StrategyCategories): StrategyCategoryId | null {
  return STRATEGY_CATEGORY_ORDER.find((id) => c[id].length > 0) ?? null;
}

/** Sorts the rows of one category tab. Returns a new array; ties fall back to the row's `rank`. */
export function sortCategoryProfiles(
  list: OptimizerProfile[],
  sortBy: StrategyRankSortBy
): OptimizerProfile[] {
  const byRank = (a: OptimizerProfile, b: OptimizerProfile) => a.rank - b.rank;
  const out = [...list];
  switch (sortBy) {
    case 'composite':
      // O-02: strategies that stayed profitable in the last 30% come first.
      return out.sort(
        (a, b) =>
          Number(!!b.oosConsistent) - Number(!!a.oosConsistent) ||
          b.compositeScore - a.compositeScore ||
          byRank(a, b)
      );
    case 'net_profit':
      return out.sort((a, b) => b.netProfit - a.netProfit || b.compositeScore - a.compositeScore);
    case 'return_to_dd':
      return out.sort((a, b) => b.returnToDdRatio - a.returnToDdRatio || b.compositeScore - a.compositeScore);
    case 'win_rate':
      return out.sort((a, b) => b.winRate - a.winRate || b.compositeScore - a.compositeScore);
    case 'min_eq_dd':
      return out.sort((a, b) => a.maxEquityDdPct - b.maxEquityDdPct || b.netProfit - a.netProfit);
    case 'profit_factor':
      return out.sort((a, b) => b.profitFactor - a.profitFactor || b.compositeScore - a.compositeScore);
    case 'weekly_consistency':
      return out.sort(
        (a, b) => pctDesc(a.profitableWeeksPct, b.profitableWeeksPct) || b.activeWeeks - a.activeWeeks || byRank(a, b)
      );
    case 'worst_week':
      return out.sort((a, b) => b.worstWeekMoney - a.worstWeekMoney || byRank(a, b));
    case 'min_stagnation':
      return out.sort((a, b) => a.maxStagnationDays - b.maxStagnationDays || b.netProfit - a.netProfit);
    case 'monthly_consistency':
      return out.sort(
        (a, b) =>
          pctDesc(a.profitableMonthsPct, b.profitableMonthsPct) ||
          a.maxStagnationDays - b.maxStagnationDays ||
          byRank(a, b)
      );
    case 'category_default':
    default:
      return out.sort(byRank);
  }
}

const toPersianDigits = (n: number): string =>
  String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

/**
 * O-07: the audit line shown after "بررسی هوشمند", built from the profile itself (its stop-loss mode, exit model,
 * session, side and zones) instead of from the top-bar settings. `netBefore` is the net profit with the profile's
 * stop-loss/exit models and ALL zones; `profile.netProfit` is the net profit after its filters.
 */
export function describeAppliedProfile(params: {
  profile: OptimizerProfile;
  applied: boolean;
  totalZones: number;
  netBefore: number;
}): string {
  const { profile, applied, totalZones, netBefore } = params;
  const sideFa = profile.side === 'ALL' ? 'همه جهت‌ها' : profile.side;
  const head = applied
    ? `رتبهٔ ${toPersianDigits(profile.rank)} اعمال شد`
    : `رتبهٔ ${toPersianDigits(profile.rank)} پیشنهاد شد (اعمال نشد)`;
  return (
    `✅ ${head}: ${profile.selectedZoneKeys.length} ناحیه نگه داشته شد از ${totalZones} ناحیه ` +
    `(مدل استاپ ${profile.slModeTitleFa} · خروج ${profile.exitModelTitleFa} · سشن ${profile.sessionTitleFa} · جهت ${sideFa}) ` +
    `· سود خالص قبل: ${formatWholeDollar(netBefore)} ← بعد: ${formatWholeDollar(profile.netProfit)}`
  );
}

/**
 * Builds deterministic summary lines shown below the preview equity chart after Smart Analyze
 * or initial auto-run, using a single shared path for both FlagProDashboardApp and BacktestAnalyzerView.
 */
export function buildSmartAuditLines(params: {
  cats: StrategyCategories;
  chosenCategory: StrategyCategoryId | null;
  rawSetups: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  excludeH4Plus: boolean;
  minSample: number;
  applied: boolean;
  baseEvaluatedTrades?: EvaluatedMoneyTrade[];
  baseHourlySummary?: HourSummaryRow[];
}): string[] {
  const {
    cats,
    chosenCategory,
    rawSetups,
    moneyCfg,
    excludeH4Plus,
    minSample,
    applied,
    baseEvaluatedTrades,
    baseHourlySummary,
  } = params;
  const profiles = chosenCategory ? cats[chosenCategory] : [];
  const evalTrades =
    baseEvaluatedTrades ??
    computePortfolioSimulation(rawSetups, moneyCfg, { collectTrades: true }).evaluatedTrades;
  const allowedBasePool = excludeH4Plus
    ? evalTrades.filter((t) => !MACRO_TF_SET.has(t.setup.tfTag || ''))
    : evalTrades;
  const exactRows = buildNodeTypeTable(allowedBasePool, {
    minSample,
    grouping: 'exact',
    slMode: moneyCfg.slModeOverride,
  });
  const winningExact = exactRows.filter(
    (r) => r.total >= minSample && (r.profitFactor ?? 0) >= 1.0 && r.netMoney > 0
  );
  const m1Kept = winningExact.filter((r) => r.tfTag === 'M1');
  const m5m15Kept = winningExact.filter((r) => r.tfTag === 'M5' || r.tfTag === 'M15');
  const hourlySummary =
    baseHourlySummary ?? analyzeBacktestRun({ trades: evalTrades, minSample }).hourlySummary;
  const badHours = hourlySummary.filter((h) => (h.profitFactor ?? 0) < 0.75 && h.sumR <= -8);

  const headlineProfile = profiles.find((p) => !p.accountWiped);
  let headline: string;
  if (headlineProfile) {
    const zonePool = excludeH4Plus
      ? rawSetups.filter((s) => !MACRO_TF_SET.has(s.tfTag || ''))
      : rawSetups;
    const totalZones = new Set(zonePool.map((s) => nodeTypeKeyOf(s))).size;
    const netBefore = computePortfolioSimulation(
      zonePool,
      {
        ...moneyCfg,
        slModeOverride: headlineProfile.slMode,
        exitModel: headlineProfile.exitModel,
      },
      { kpisOnly: true }
    ).kpis.netProfit;
    headline = describeAppliedProfile({
      profile: headlineProfile,
      applied,
      totalZones,
      netBefore,
    });
  } else if (profiles.length > 0) {
    headline = '⚠️ همهٔ پیشنهادها با این لات حساب را صفر می‌کنند؛ چیزی اعمال نشد.';
  } else {
    headline = `✅ بررسی کامل انجام شد (${excludeH4Plus ? 'H4/D1/W1 از معاملات کنار گذاشته شدند' : 'همه تایم‌ها'}): ${winningExact.length} ناحیه سودده (با حداقل ${minSample} معامله و PF ≥ 1.0) شناسایی شد.`;
  }

  return [
    headline,
    m1Kept.length > 0
      ? `🎯 از تایم‌فریم ۱ دقیقه (M1) ${m1Kept.length} ستاپ سودده نگه داشته شد: ${m1Kept.slice(0, 6).map((x) => `${x.key} (PF ${x.profitFactor})`).join(' · ')}`
      : `⏱️ در تایم‌فریم ۱ دقیقه (M1) ناحیه سودده‌ای با حداقل ${minSample} معامله یافت نشد.`,
    m5m15Kept.length > 0
      ? `🏆 برترین نواحی M5 و M15: ${m5m15Kept.slice(0, 6).map((x) => `${x.key} (WR ${x.winRate}% · PF ${x.profitFactor})`).join(' · ')}`
      : '',
    badHours.length > 0
      ? `🕒 ساعت‌های تله استاپ (UTC): ${badHours.map((h) => `${String(h.hourUtc).padStart(2, '0')}:00 (${h.sumR}R)`).join(' · ')}`
      : `🕒 همه ساعت‌های روز متعادل بودند.`,
  ].filter(Boolean);
}

export function optimizeAnalyzerStrategies(params: {
  trades: EvaluatedMoneyTrade[];
  moneyCfg: DashboardMoneyConfig;
  excludeH4AndAbove: boolean;
  minSample: number;
}): OptimizerProfile[] {
  return extractTopStrategies({
    rawSetups: params.trades.map((t) => t.setup),
    moneyCfg: params.moneyCfg,
    excludeH4AndAbove: params.excludeH4AndAbove,
    minSample: params.minSample,
    topN: 4,
  });
}

export const LS_ANALYZER_RULES_KEY = 'flagpro_analyzer_rules_v1';

export const DEFAULT_MIN_STOP_PIPS = 2.2;

export function isUnidentifiedSimpleFlag(setup: { roleTag?: string; conciseRole?: string }): boolean {
  const raw = (setup.roleTag || setup.conciseRole || '').trim();
  if (!raw) return false;
  if (isPureNoiseFlag(raw)) return true;
  const stripped = raw.replace(/^(?:(?:M\d+|H\d+|D\d+|W\d+)\s+)?(?:[▲▼]\s*)?/, '').trim();
  return stripped === 'Flag' || stripped === 'Flag-BU' || stripped === 'Flag-BE';
}

export interface AnalyzerRulesConfig {
  excludeH4Plus: boolean;
  excludeSimpleFlags?: boolean;
  minSample: number;
  minStopPips: number;
  autoRunSmart: boolean;
  lockOptimizerToSelectedModels?: boolean;
  preferredGoal: OptimizerGoal;
  risk: RiskThresholds;
}

export function loadAnalyzerRules(): AnalyzerRulesConfig {
  try {
    const raw = localStorage.getItem(LS_ANALYZER_RULES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const rawMinStop = parsed.minStopPips;
      const minStopPips =
        typeof rawMinStop === 'number' && Number.isFinite(rawMinStop)
          ? Math.max(0, rawMinStop)
          : DEFAULT_MIN_STOP_PIPS;
      return {
        excludeH4Plus: parsed.excludeH4Plus !== false,
        excludeSimpleFlags: Boolean(parsed.excludeSimpleFlags),
        minSample: Math.max(2, Number(parsed.minSample ?? 3) || 3),
        minStopPips,
        autoRunSmart: Boolean(parsed.autoRunSmart),
        lockOptimizerToSelectedModels: Boolean(parsed.lockOptimizerToSelectedModels),
        preferredGoal: (parsed.preferredGoal as OptimizerGoal) || 'min_dd',
        risk: sanitizeRiskThresholds(parsed.risk),
      };
    }
  } catch {}
  return {
    excludeH4Plus: true,
    excludeSimpleFlags: false,
    minSample: 3,
    minStopPips: DEFAULT_MIN_STOP_PIPS,
    autoRunSmart: false,
    lockOptimizerToSelectedModels: false,
    preferredGoal: 'min_dd',
    risk: sanitizeRiskThresholds(undefined),
  };
}

export function saveAnalyzerRules(next: AnalyzerRulesConfig): void {
  try {
    localStorage.setItem(LS_ANALYZER_RULES_KEY, JSON.stringify(next));
  } catch {}
}

export interface UnifiedBasketResult {
  rule: ZoneFilterRule;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  trades: number;
  winRate: number;
  profitFactor: number;
  netProfit: number;
  maxEquityDdPct: number;
  prevNetProfit: number;
  withinDdCap: boolean;
  accountWiped: boolean;
}

/**
 * Merges all active basket rules into one single rule and tests every eligible `(slMode, exitModel)` pair
 * on its unified trade pool, picking the non-wiped pair that produces the highest net profit.
 */
export function unifyBasketWithBestModels(params: {
  basketRules: readonly ZoneFilterRule[];
  rawSetups: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  maxEquityDdCapPct?: number;
  lockedSlMode?: StopLossMode;
  lockedExitModel?: ExitStrategyModel;
  usePerRulePrev?: boolean;
}): UnifiedBasketResult | null {
  const {
    basketRules,
    rawSetups,
    moneyCfg,
    maxEquityDdCapPct,
    lockedSlMode,
    lockedExitModel,
    usePerRulePrev = true,
  } = params;
  if (basketRules.length === 0 || rawSetups.length === 0) return null;

  const allowedTfs = Array.from(new Set(basketRules.flatMap((r) => r.allowedTfs))).sort(
    (a, b) => (CANONICAL_TF_ORDER[a] ?? 99) - (CANONICAL_TF_ORDER[b] ?? 99) || a.localeCompare(b)
  );
  const allowedHours = Array.from(new Set(basketRules.flatMap((r) => r.allowedHours))).sort(
    (a, b) => a - b
  );
  const side: 'ALL' | 'BUY' | 'SELL' = basketRules.every((r) => r.side === basketRules[0].side)
    ? basketRules[0].side
    : 'ALL';
  const profileKeys = Array.from(
    new Set(
      basketRules.flatMap((r) =>
        r.profileKeys && r.profileKeys.length > 0 ? r.profileKeys : [r.id]
      )
    )
  );

  const hasWildcardZones = basketRules.some((r) => r.selectedZoneKeys.length === 0);
  const firstGrouping = basketRules[0].grouping;
  const sameGrouping = basketRules.every((r) => r.grouping === firstGrouping);

  let grouping: NodeGroupingMode = 'exact';
  let selectedZoneKeys: string[] = [];
  if (!hasWildcardZones) {
    if (sameGrouping) {
      grouping = firstGrouping;
      selectedZoneKeys = Array.from(
        new Set(basketRules.flatMap((r) => r.selectedZoneKeys))
      ).sort();
    } else {
      const prevCompositeFilter = {
        allowedTfs,
        allowedHours,
        side: 'ALL' as const,
        selectedZoneKeys: [],
        grouping: 'exact' as const,
        rules: [...basketRules],
      };
      const exactSet = new Set<string>();
      for (const s of rawSetups) {
        if (tradeMatchesZoneFilter(s, prevCompositeFilter)) {
          exactSet.add(nodeTypeKeyOf(s));
        }
      }
      selectedZoneKeys = Array.from(exactSet).sort();
    }
  }

  const baseUnifiedRule: ZoneFilterRule = {
    id: `unified:${Date.now()}`,
    label: `سبد یکپارچه (${toPersianDigits(basketRules.length)} قانون)`,
    allowedTfs,
    allowedHours,
    side,
    selectedZoneKeys,
    grouping,
    ...(profileKeys.length > 0 ? { profileKeys } : {}),
  };

  const matchedSetups = rawSetups
    .filter((s) => tradeMatchesZoneFilter(s, baseUnifiedRule))
    .sort((a, b) => a.entryTimeMs - b.entryTimeMs);
  if (matchedSetups.length === 0) return null;

  const prevNetProfit = computePortfolioSimulation(
    rawSetups,
    {
      ...moneyCfg,
      zoneFilter: {
        allowedTfs,
        allowedHours,
        side: 'ALL',
        selectedZoneKeys: [],
        grouping: 'exact',
        rules: [...basketRules],
      },
      usePerRuleModels: usePerRulePrev,
    },
    { kpisOnly: true }
  ).kpis.netProfit;

  const startBal = Math.max(10, moneyCfg.startingBalance || DEFAULT_STARTING_BALANCE);
  const ddCap = maxEquityDdCapPct !== undefined && maxEquityDdCapPct > 0 ? maxEquityDdCapPct : 0;

  interface CandidateEval {
    slMode: StopLossMode;
    exitModel: ExitStrategyModel;
    trades: number;
    winRate: number;
    profitFactor: number;
    netProfit: number;
    maxEquityDdPct: number;
    returnToDdRatio: number;
    accountWiped: boolean;
    withinDdCap: boolean;
  }

  let best: CandidateEval | null = null;
  const isBetter = (cand: CandidateEval, cur: CandidateEval): boolean => {
    if (cand.accountWiped !== cur.accountWiped) return !cand.accountWiped;
    if (ddCap > 0 && cand.withinDdCap !== cur.withinDdCap) return cand.withinDdCap;
    if (cand.netProfit !== cur.netProfit) return cand.netProfit > cur.netProfit;
    if (cand.returnToDdRatio !== cur.returnToDdRatio) return cand.returnToDdRatio > cur.returnToDdRatio;
    if (cand.profitFactor !== cur.profitFactor) return cand.profitFactor > cur.profitFactor;
    if (cand.winRate !== cur.winRate) return cand.winRate > cur.winRate;
    return (
      cand.slMode.localeCompare(cur.slMode) < 0 ||
      (cand.slMode === cur.slMode && cand.exitModel.localeCompare(cur.exitModel) < 0)
    );
  };

  for (const slMode of STOP_LOSS_MODES_ORDER) {
    if (lockedSlMode && slMode !== lockedSlMode) continue;
    for (const em of EXIT_STRATEGY_MODELS) {
      if (lockedExitModel && em.model !== lockedExitModel) continue;
      const sim = computePortfolioSimulation(
        matchedSetups,
        {
          ...moneyCfg,
          zoneFilter: null,
          slModeOverride: slMode,
          exitModel: em.model,
        },
        { kpisOnly: true, alreadySorted: true }
      );
      if (sim.kpis.closedTrades === 0) continue;
      const denom = Math.max(startBal * 0.05, sim.kpis.maxEquityDdMoney);
      const cand: CandidateEval = {
        slMode,
        exitModel: em.model,
        trades: sim.kpis.closedTrades,
        winRate: sim.kpis.winRate,
        profitFactor: sim.kpis.profitFactor,
        netProfit: sim.kpis.netProfit,
        maxEquityDdPct: sim.kpis.maxEquityDdPct,
        returnToDdRatio: Number((sim.kpis.netProfit / denom).toFixed(2)),
        accountWiped: sim.kpis.maxEquityDdPct >= 100,
        withinDdCap: ddCap <= 0 || sim.kpis.maxEquityDdPct <= ddCap,
      };
      if (!best || isBetter(cand, best)) {
        best = cand;
      }
    }
  }

  if (!best) return null;

  return {
    rule: {
      ...baseUnifiedRule,
      id: `unified:${best.slMode}:${best.exitModel}:${Date.now()}`,
      slMode: best.slMode,
      exitModel: best.exitModel,
    },
    slMode: best.slMode,
    exitModel: best.exitModel,
    trades: best.trades,
    winRate: best.winRate,
    profitFactor: best.profitFactor,
    netProfit: best.netProfit,
    maxEquityDdPct: best.maxEquityDdPct,
    prevNetProfit,
    withinDdCap: best.withinDdCap,
    accountWiped: best.accountWiped,
  };
}
