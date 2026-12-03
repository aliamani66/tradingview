import {
  canonicalizeRoleForFilter,
  isNightSessionHour,
  isPreLondonHour,
  isPureNoiseFlag,
  isSingleLSPattern,
  isToxicPattern,
} from '../engine/tradeFilters';
import {
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  TP_COUNT,
  tpLevelToR,
} from '../types';
import { isTradeStillOpen, nodeTypeKeyOf } from './nodeTypeTable';

class MinNumberHeap {
  private data: number[] = [];

  get size(): number {
    return this.data.length;
  }

  peek(): number {
    return this.data[0];
  }

  push(val: number): void {
    const arr = this.data;
    arr.push(val);
    let idx = arr.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (arr[parent] <= arr[idx]) break;
      const tmp = arr[parent];
      arr[parent] = arr[idx];
      arr[idx] = tmp;
      idx = parent;
    }
  }

  pop(): number | undefined {
    const arr = this.data;
    const n = arr.length;
    if (n === 0) return undefined;
    const top = arr[0];
    const last = arr.pop()!;
    if (n > 1) {
      arr[0] = last;
      let idx = 0;
      const len = arr.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && arr[left] < arr[smallest]) smallest = left;
        if (right < len && arr[right] < arr[smallest]) smallest = right;
        if (smallest === idx) break;
        const tmp = arr[idx];
        arr[idx] = arr[smallest];
        arr[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  }
}

class MinCloseEventHeap {
  private ts: number[] = [];
  private nets: number[] = [];
  private maes: number[] = [];
  private ids: number[] = [];
  /** Index (in `sorted`) of the trade returned by the last `popInto`. */
  poppedId = -1;

  get size(): number {
    return this.ts.length;
  }

  peekTs(): number {
    return this.ts[0];
  }

  push(exitTs: number, netMoney: number, maeMoney: number, id = -1): void {
    const ts = this.ts;
    const nets = this.nets;
    const maes = this.maes;
    const ids = this.ids;
    ts.push(exitTs);
    nets.push(netMoney);
    maes.push(maeMoney);
    ids.push(id);
    let idx = ts.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (ts[parent] <= ts[idx]) break;
      const t0 = ts[parent]; ts[parent] = ts[idx]; ts[idx] = t0;
      const n0 = nets[parent]; nets[parent] = nets[idx]; nets[idx] = n0;
      const m0 = maes[parent]; maes[parent] = maes[idx]; maes[idx] = m0;
      const i0 = ids[parent]; ids[parent] = ids[idx]; ids[idx] = i0;
      idx = parent;
    }
  }

  popInto(out: [number, number]): void {
    const ts = this.ts;
    const nets = this.nets;
    const maes = this.maes;
    const ids = this.ids;
    out[0] = nets[0];
    out[1] = maes[0];
    this.poppedId = ids[0];
    const n = ts.length;
    const lastTs = ts.pop()!;
    const lastNet = nets.pop()!;
    const lastMae = maes.pop()!;
    const lastId = ids.pop()!;
    if (n > 1) {
      ts[0] = lastTs;
      nets[0] = lastNet;
      maes[0] = lastMae;
      ids[0] = lastId;
      let idx = 0;
      const len = ts.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && ts[left] < ts[smallest]) smallest = left;
        if (right < len && ts[right] < ts[smallest]) smallest = right;
        if (smallest === idx) break;
        const t0 = ts[idx]; ts[idx] = ts[smallest]; ts[smallest] = t0;
        const n0 = nets[idx]; nets[idx] = nets[smallest]; nets[smallest] = n0;
        const m0 = maes[idx]; maes[idx] = maes[smallest]; maes[smallest] = m0;
        const i0 = ids[idx]; ids[idx] = ids[smallest]; ids[smallest] = i0;
        idx = smallest;
      }
    }
  }
}

const r2 = (v: number): number =>
  Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 100) / 100;
const r1 = (v: number): number =>
  Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 10) / 10;

export type ExitStrategyModel =
  | 'scale_out_be'
  | 'scale_25_tp1_75_tp2'
  | 'scale_50_tp1_50_tp2'
  | 'scale_25_tp1_75_tp3'
  | 'scale_50_tp1_50_tp3'
  | 'scale_25_tp1_75_tp5'
  | 'scale_50_tp1_50_tp5'
  | 'scale_25_tp1_75_tp6'
  | 'scale_50_tp1_50_tp6'
  | 'be_tp1_full_tp2'
  | 'be_tp1_full_tp5'
  | 'be_tp1_full_tp6'
  | 'fixed_1r'
  | 'fixed_2r'
  | 'fixed_3r'
  | 'fixed_4r'
  | 'fixed_6r'
  | 'fixed_10r';

export interface PartialExitConfig {
  tp1Frac: number;
  runnerLevel: 2 | 3 | 5 | 6;
  runnerR: number;
}

export const PARTIAL_EXIT_CONFIGS: Partial<Record<ExitStrategyModel, PartialExitConfig>> = {
  scale_25_tp1_75_tp2: { tp1Frac: 0.25, runnerLevel: 2, runnerR: 2 },
  scale_50_tp1_50_tp2: { tp1Frac: 0.5, runnerLevel: 2, runnerR: 2 },
  scale_25_tp1_75_tp3: { tp1Frac: 0.25, runnerLevel: 3, runnerR: 3 },
  scale_50_tp1_50_tp3: { tp1Frac: 0.5, runnerLevel: 3, runnerR: 3 },
  scale_25_tp1_75_tp5: { tp1Frac: 0.25, runnerLevel: 5, runnerR: 6 },
  scale_50_tp1_50_tp5: { tp1Frac: 0.5, runnerLevel: 5, runnerR: 6 },
  scale_25_tp1_75_tp6: { tp1Frac: 0.25, runnerLevel: 6, runnerR: 10 },
  scale_50_tp1_50_tp6: { tp1Frac: 0.5, runnerLevel: 6, runnerR: 10 },
  be_tp1_full_tp2: { tp1Frac: 0, runnerLevel: 2, runnerR: 2 },
  be_tp1_full_tp5: { tp1Frac: 0, runnerLevel: 5, runnerR: 6 },
  be_tp1_full_tp6: { tp1Frac: 0, runnerLevel: 6, runnerR: 10 },
};

export interface FixedExitConfig {
  targetLevel: 1 | 2 | 3 | 4 | 5 | 6;
  targetR: number;
}

export const FIXED_EXIT_CONFIGS: Partial<Record<ExitStrategyModel, FixedExitConfig>> = {
  fixed_1r: { targetLevel: 1, targetR: 1 },
  fixed_2r: { targetLevel: 2, targetR: 2 },
  fixed_3r: { targetLevel: 3, targetR: 3 },
  fixed_4r: { targetLevel: 4, targetR: 4 },
  fixed_6r: { targetLevel: 5, targetR: 6 },
  fixed_10r: { targetLevel: 6, targetR: 10 },
};

export interface ExitStrategyMeta {
  model: ExitStrategyModel;
  title: string;
  shortDesc: string;
}

export const EXIT_STRATEGY_MODELS: ExitStrategyMeta[] = [
  {
    model: 'scale_out_be',
    title: '💎 پلکانی ۶ پله (۲۵/۲۵/۱۵/۱۵/۱۰/۱۰ در TP1..TP6 + تریلینگ SL)',
    shortDesc: '۲۵٪ TP1 (+BE)، ۲۵٪ TP2 (SL→TP1)، ۱۵٪ TP3 (SL→TP2)، ۱۵٪ TP4 (SL→TP3)، ۱۰٪ TP5 (SL→TP4)، ۱۰٪ TP6 (حداکثر +3.40R).',
  },
  {
    model: 'scale_25_tp1_75_tp2',
    title: '📊 پلکانی ۲۵٪ TP1 + ریسک‌فری / ۷۵٪ TP2',
    shortDesc: 'در TP1 معادل ۲۵٪ حجم بسته (+0.25R) و استاپ به نقطه ورود می‌آید؛ ۷۵٪ باقی‌مانده روی TP2 بسته می‌شود (حداکثر +1.75R).',
  },
  {
    model: 'scale_50_tp1_50_tp2',
    title: '⚖️ پلکانی کلاسیک ۵۰٪ TP1 + ریسک‌فری / ۵۰٪ TP2',
    shortDesc: 'در TP1 معادل ۵۰٪ حجم بسته (+0.50R) و استاپ به نقطه ورود می‌آید؛ ۵۰٪ باقی‌مانده روی TP2 بسته می‌شود (حداکثر +1.50R).',
  },
  {
    model: 'scale_25_tp1_75_tp3',
    title: '🚀 پلکانی ۲۵٪ TP1 + ریسک‌فری / ۷۵٪ رانر TP3',
    shortDesc: 'در TP1 معادل ۲۵٪ حجم بسته (+0.25R) و ریسک‌فری می‌شود؛ ۷۵٪ رانر تا TP3 نگه داشته می‌شود (حداکثر +2.50R).',
  },
  {
    model: 'scale_50_tp1_50_tp3',
    title: '🔥 پلکانی ۵۰٪ TP1 + ریسک‌فری / ۵۰٪ رانر TP3',
    shortDesc: 'در TP1 معادل ۵۰٪ حجم بسته (+0.50R) و ریسک‌فری می‌شود؛ ۵۰٪ رانر تا TP3 نگه داشته می‌شود (حداکثر +2.00R).',
  },
  {
    model: 'scale_25_tp1_75_tp5',
    title: '⚡ پلکانی ۲۵٪ TP1 + ریسک‌فری / ۷۵٪ رانر TP5 (1:6)',
    shortDesc: 'در TP1 معادل ۲۵٪ حجم بسته (+0.25R) و ریسک‌فری می‌شود؛ ۷۵٪ رانر تا TP5 (نسبت 6R) نگه داشته می‌شود (حداکثر +4.75R).',
  },
  {
    model: 'scale_50_tp1_50_tp5',
    title: '⚡ پلکانی ۵۰٪ TP1 + ریسک‌فری / ۵۰٪ رانر TP5 (1:6)',
    shortDesc: 'در TP1 معادل ۵۰٪ حجم بسته (+0.50R) و ریسک‌فری می‌شود؛ ۵۰٪ رانر تا TP5 (نسبت 6R) نگه داشته می‌شود (حداکثر +3.50R).',
  },
  {
    model: 'scale_25_tp1_75_tp6',
    title: '🛸 پلکانی ۲۵٪ TP1 + ریسک‌فری / ۷۵٪ رانر TP6 (1:10)',
    shortDesc: 'در TP1 معادل ۲۵٪ حجم بسته (+0.25R) و ریسک‌فری می‌شود؛ ۷۵٪ رانر تا TP6 (نسبت 10R) نگه داشته می‌شود (حداکثر +7.75R).',
  },
  {
    model: 'scale_50_tp1_50_tp6',
    title: '🛸 پلکانی ۵۰٪ TP1 + ریسک‌فری / ۵۰٪ رانر TP6 (1:10)',
    shortDesc: 'در TP1 معادل ۵۰٪ حجم بسته (+0.50R) و ریسک‌فری می‌شود؛ ۵۰٪ رانر تا TP6 (نسبت 10R) نگه داشته می‌شود (حداکثر +5.50R).',
  },
  {
    model: 'be_tp1_full_tp2',
    title: '🛡️ فقط ریسک‌فری روی TP1 (۰٪ خروج) / ۱۰۰٪ TP2',
    shortDesc: 'در TP1 حجمی بسته نمی‌شود و فقط استاپ به نقطه ورود منتقل می‌شود؛ خروج کامل روی TP2 (+2.00R یا 0R در BE).',
  },
  {
    model: 'be_tp1_full_tp5',
    title: '🛡️ فقط ریسک‌فری روی TP1 (۰٪ خروج) / ۱۰۰٪ TP5 (1:6)',
    shortDesc: 'در TP1 حجمی بسته نمی‌شود و استاپ روی BE قفل می‌شود؛ شکار حرکت بزرگ تا TP5 (+6.00R یا 0R در BE).',
  },
  {
    model: 'be_tp1_full_tp6',
    title: '🛡️ فقط ریسک‌فری روی TP1 (۰٪ خروج) / ۱۰۰٪ TP6 (1:10)',
    shortDesc: 'در TP1 حجمی بسته نمی‌شود و استاپ روی BE قفل می‌شود؛ شکار حرکت انفجاری تا TP6 (+10.00R یا 0R در BE).',
  },
  {
    model: 'fixed_1r',
    title: '🎯 خروج یکجا روی TP1 (نسبت 1:1)',
    shortDesc: 'خروج ۱۰۰٪ حجم بدون ریسک‌فری روی تارگت اول (+1.00R).',
  },
  {
    model: 'fixed_2r',
    title: '🎯 خروج یکجا روی TP2 (نسبت 1:2)',
    shortDesc: 'خروج ۱۰۰٪ حجم بدون ریسک‌فری روی تارگت دوم (+2.00R).',
  },
  {
    model: 'fixed_3r',
    title: '🎯 خروج یکجا روی TP3 (نسبت 1:3)',
    shortDesc: 'خروج ۱۰۰٪ حجم بدون ریسک‌فری روی تارگت سوم (+3.00R).',
  },
  {
    model: 'fixed_4r',
    title: '🎯 خروج یکجا روی TP4 (نسبت 1:4)',
    shortDesc: 'خروج ۱۰۰٪ حجم بدون ریسک‌فری روی تارگت چهارم (+4.00R).',
  },
  {
    model: 'fixed_6r',
    title: '🎯 خروج یکجا روی TP5 (نسبت 1:6)',
    shortDesc: 'خروج ۱۰۰٪ حجم بدون ریسک‌فری روی تارگت پنجم (+6.00R).',
  },
  {
    model: 'fixed_10r',
    title: '🎯 خروج یکجا روی TP6 (نسبت 1:10)',
    shortDesc: 'خروج ۱۰۰٪ حجم بدون ریسک‌فری روی تارگت ششم (+10.00R).',
  },
];

export function defaultPipValuePerStdLot(symbol: string): number {
  const sym = (symbol || '').trim().toUpperCase();
  if (
    sym.startsWith('BTC') ||
    sym.startsWith('ETH') ||
    sym.startsWith('US30') ||
    sym.startsWith('NAS') ||
    sym.startsWith('SPX')
  ) {
    return 1;
  }
  if (sym.endsWith('JPY')) return 6.7;
  if (sym === 'XAUUSD' || sym.endsWith('USD')) return 10;
  return 10;
}

export interface DashboardMoneyConfig {
  startingBalance: number; // default $100
  lotSize: number;         // default 0.04 lot (4 x 0.01 tranches)
  pipValuePerStdLot: number; // default $10 per pip per 1.00 lot
  commissionPerLot: number;  // default $6 per 1.00 lot
  exitModel: ExitStrategyModel;
  slModeOverride?: StopLossMode;
}

export interface EvaluatedMoneyTrade {
  setup: SimulatedTradeSetup;
  effectiveR: number;
  riskPips: number;
  riskMoney: number;
  grossMoney: number;
  commissionMoney: number;
  netMoney: number;
  isWin: boolean;
  hitTP: number;
  /** Structural highest TP reached (0..6) on the active SL mode regardless of exitModel clamp */
  rawHitTP?: number;
  /** Maximum Favorable Excursion in R reached while the trade was open */
  mfeR?: number;
  outcomeLabel: string;
  isClosed?: boolean;
  exitTimeMs?: number;
}

export interface EquityPoint {
  index: number;
  timestampMs: number;
  balance: number;
  hwm: number;
  ddMoney: number;
  ddPct: number;
  /** Worst floating account equity at this trade's active window (`evBal - openMaeSum`). */
  floatingEquity: number;
  /** Realized closed equity high-water mark up to this trade's entry. */
  equityHwm: number;
  /** Intra-trade floating drawdown from `equityHwm` down to `floatingEquity` ($). */
  equityDdMoney: number;
  /** Intra-trade floating drawdown percentage (%). */
  equityDdPct: number;
  /** This trade's own intra-trade maximum adverse excursion toward Stop Loss ($). */
  tradeMaeMoney: number;
  /** This trade's own intra-trade maximum adverse excursion in R (`0..1+`). */
  tradeMaeR: number;
  netMoney: number;
  effectiveR: number;
  concurrentOpen: number;
  trade: EvaluatedMoneyTrade | null;
  /**
   * 'entry' = point at trade entry time, 'exit' = point where the trade's result is booked.
   * `balance`/`hwm`/`ddMoney`/`ddPct` are the realised balance ordered by exit time on both kinds.
   * Undefined on the starting point.
   */
  event?: 'entry' | 'exit';
}

export interface PortfolioKpis {
  startingBalance: number;
  finalBalance: number;
  peakBalance: number;
  netProfit: number;
  netProfitPct: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  maxDdMoney: number;
  maxDdPct: number;
  maxEquityDdMoney: number;
  maxEquityDdPct: number;
  totalTrades: number;
  wins: number;
  losses: number;
  /** Closed trades with net money exactly 0. */
  breakevenTrades: number;
  /** Trades with a final result (wins + losses + break-even); averages divide by this. */
  closedTrades: number;
  /** Trades still running at the end of the data. */
  openTrades: number;
  winRate: number;
  avgTradeMoney: number;
  avgTradeR: number;
  totalNetR: number;
  maxConcurrent: number;
  avgConcurrent: number;
  maxConsecLosses: number;
  maxConsecWins: number;
}

export interface PatternKingRow {
  key: string; // e.g. 'M5 | Origin-BU'
  tfTag: string;
  conciseRole: string;
  fullRoleSample: string;
  /** Closed trades only; still-open trades are in `openTrades`. */
  trades: number;
  openTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  tp1Hits: number;
  tp2Hits: number;
  tp3Hits: number;
  tp4Hits: number;
  tp5Hits: number;
  tp6Hits: number;
  avgMfeR: number;
  maxMfeR: number;
  netR: number;
  netMoney: number;
  profitFactor: number;
  maxDdMoney: number;
  verdict: 'king' | 'profitable' | 'neutral' | 'toxic';
}

export interface FilterAuditRow {
  id: string;
  title: string;
  removedCount: number;
  savedStops: number;
  missedWins: number;
  precisionPct: number;
  moneySavedImpact: number;
}

export interface PeriodBreakdownRow {
  periodKey: string;
  label: string;
  /** Closed trades only; still-open trades are in `openTrades`. */
  trades: number;
  openTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  netR: number;
  netMoney: number;
  profitFactor: number;
}

export type TradeOutcome = 'win' | 'loss' | 'breakeven';

/**
 * Single win/loss rule for the dashboard. A trade that ended at 0R (stopped at entry) is break-even
 * even though commission makes its net money slightly negative; any other trade is decided by net
 * money after commission. Open trades carry 0R and so fall in 'breakeven' (outside win-rate).
 */
export function classifyOutcome(netMoney: number, effectiveR?: number): TradeOutcome {
  if (effectiveR === 0) return 'breakeven';
  if (netMoney > 0) return 'win';
  if (netMoney < 0) return 'loss';
  return 'breakeven';
}

export function resolveEffectiveRForExitModel(
  setup: SimulatedTradeSetup,
  exitModel: ExitStrategyModel,
  slMode: StopLossMode
): {
  effectiveR: number;
  hitTP: number;
  riskPips: number;
  outcomeLabel: string;
  maeR: number;
  effectiveIsClosed: boolean;
  effectiveExitTimeMs: number;
} {
  const modeRes = setup.slModes?.[slMode];
  const hitTP = modeRes ? modeRes.hitTP : setup.hitTP ?? 0;
  const isClosed = modeRes ? modeRes.isClosed : Boolean(setup.isClosed);
  const baseExitMs = modeRes ? modeRes.exitTimeMs : setup.exitTimeMs ?? 0;
  const scaleAvgR = modeRes
    ? modeRes.scaleOutAvgR
    : setup.scaleOutAvgR ?? setup.realizedR ?? 0;
  const scaleHit = modeRes ? modeRes.scaleOutHitTP : hitTP;
  const riskPips = modeRes ? modeRes.riskPips : setup.riskPips ?? 5;
  const outcomeLabel = modeRes
    ? modeRes.outcomeLabel
    : hitTP > 0
    ? `Win_1:${hitTP}`
    : isClosed
    ? 'Loss_SL'
    : 'Open_Trade';

  if (exitModel === 'scale_out_be') {
    const rawMae = modeRes?.scaleOutMaeR ?? modeRes?.maeR;
    const maeR =
      rawMae !== undefined
        ? scaleAvgR < 0
          ? Math.max(rawMae, 1)
          : rawMae
        : scaleAvgR < 0
        ? 1
        : 0;
    return {
      effectiveR: scaleAvgR,
      hitTP: scaleHit,
      riskPips,
      outcomeLabel,
      maeR,
      effectiveIsClosed: modeRes?.scaleOutClosed ?? (isClosed || scaleHit >= TP_COUNT || scaleAvgR < 0),
      effectiveExitTimeMs: modeRes?.scaleOutExitTimeMs || baseExitMs,
    };
  }

  const partial = PARTIAL_EXIT_CONFIGS[exitModel];
  if (partial) {
    const hasBeOnlyTrack = modeRes?.beOnlyHitTP !== undefined;
    const trackHit = hasBeOnlyTrack ? modeRes!.beOnlyHitTP! : scaleHit;
    const trackClosed = hasBeOnlyTrack
      ? Boolean(modeRes!.beOnlyClosed)
      : modeRes?.scaleOutClosed ?? isClosed;
    const trackExitMs = hasBeOnlyTrack
      ? modeRes!.beOnlyExitTimeMs || baseExitMs
      : modeRes?.scaleOutExitTimeMs || baseExitMs;
    const rawMae = hasBeOnlyTrack
      ? modeRes!.beOnlyMaeR
      : modeRes?.scaleOutMaeR ?? modeRes?.maeR;

    // Without dedicated Track 3, never extrapolate `scaleHit === 2 && hitTP >= 3` as safe BE-runner
    const reachedRunner = hasBeOnlyTrack
      ? trackHit >= partial.runnerLevel
      : scaleHit >= partial.runnerLevel || (scaleHit === 0 && hitTP >= partial.runnerLevel);

    if (reachedRunner) {
      const r = Number(
        (partial.tp1Frac * 1 + (1 - partial.tp1Frac) * partial.runnerR).toFixed(2)
      );
      return {
        effectiveR: r,
        hitTP: partial.runnerLevel,
        riskPips,
        outcomeLabel: `Win_1:${partial.runnerR}`,
        // The BE track keeps running after the runner TP; the win is booked when the TP is touched.
        maeR: modeRes?.maeBeforeTp?.[0] ?? rawMae ?? 0,
        effectiveIsClosed: true,
        effectiveExitTimeMs: modeRes?.tpTimes?.[partial.runnerLevel - 1] || trackExitMs,
      };
    }

    if (trackHit >= 1 || (!hasBeOnlyTrack && hitTP >= 1)) {
      return {
        effectiveR: partial.tp1Frac,
        hitTP: 1,
        riskPips,
        outcomeLabel: partial.tp1Frac > 0 ? 'Win_Partial_BE' : 'BreakEven_TP1',
        maeR: rawMae ?? 0,
        effectiveIsClosed: trackClosed,
        effectiveExitTimeMs: trackExitMs,
      };
    }

    if (trackClosed || isClosed) {
      return {
        effectiveR: -1,
        hitTP: 0,
        riskPips,
        outcomeLabel: 'Loss_SL',
        maeR: rawMae !== undefined ? Math.max(rawMae, 1) : 1,
        effectiveIsClosed: true,
        effectiveExitTimeMs: trackExitMs,
      };
    }

    return {
      effectiveR: 0,
      hitTP: 0,
      riskPips,
      outcomeLabel: 'Open_Trade',
      maeR: rawMae ?? 0,
      effectiveIsClosed: false,
      effectiveExitTimeMs: 0,
    };
  }

  const fixedCfg = FIXED_EXIT_CONFIGS[exitModel] ?? { targetLevel: 4, targetR: 4 };
  const targetLevel = fixedCfg.targetLevel;
  const targetR = fixedCfg.targetR;

  const fixedMaeRaw = modeRes?.maeR;
  if (hitTP >= targetLevel) {
    const tpTimes = [
      setup.tp1TimeMs,
      setup.tp2TimeMs,
      setup.tp3TimeMs,
      setup.tp4TimeMs,
      setup.tp5TimeMs ?? 0,
      setup.tp6TimeMs ?? 0,
    ];
    const tpTs =
      modeRes?.tpTimes?.[targetLevel - 1] || tpTimes[targetLevel - 1] || 0;
    return {
      effectiveR: targetR,
      hitTP,
      riskPips,
      outcomeLabel: `Win_1:${targetR}`,
      maeR: modeRes?.maeBeforeTp?.[targetLevel - 1] ?? 0,
      effectiveIsClosed: true,
      effectiveExitTimeMs: tpTs > setup.entryTimeMs ? tpTs : baseExitMs,
    };
  }
  if (isClosed) {
    return {
      effectiveR: -1,
      hitTP,
      riskPips,
      outcomeLabel: 'Loss_SL',
      maeR: fixedMaeRaw !== undefined ? Math.max(fixedMaeRaw, 1) : 1,
      effectiveIsClosed: true,
      effectiveExitTimeMs: baseExitMs,
    };
  }
  return {
    effectiveR: 0,
    hitTP,
    riskPips,
    outcomeLabel: 'Open_Trade',
    maeR: fixedMaeRaw ?? 0,
    effectiveIsClosed: false,
    effectiveExitTimeMs: 0,
  };
}

export function computePortfolioSimulation(
  rawSetups: SimulatedTradeSetup[],
  cfg: DashboardMoneyConfig,
  opts?: { kpisOnly?: boolean; alreadySorted?: boolean; collectTrades?: boolean }
): {
  kpis: PortfolioKpis;
  curve: EquityPoint[];
  evaluatedTrades: EvaluatedMoneyTrade[];
} {
  const sorted = opts?.alreadySorted
    ? rawSetups
    : [...rawSetups].sort((a, b) => a.entryTimeMs - b.entryTimeMs);
  const startBal = Math.max(10, cfg.startingBalance || 100);
  const lot = Math.max(0.01, cfg.lotSize || 0.04);
  const pipVal = Math.max(0.1, cfg.pipValuePerStdLot || 10);
  const commPerTrade = Math.max(0, (cfg.commissionPerLot || 0) * lot);

  let balance = startBal;
  let hwm = startBal;
  let maxDdMoney = 0;
  let maxDdPct = 0;
  let maxEquityDdMoney = 0;
  let maxEquityDdPct = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let breakevenTrades = 0;
  let closedTrades = 0;
  let totalNetR = 0;
  let curLossStreak = 0;
  let maxConsecLosses = 0;
  let curWinStreak = 0;
  let maxConsecWins = 0;
  let sumConcurrent = 0;
  let maxConcurrent = 0;

  const curve: EquityPoint[] = opts?.kpisOnly
    ? []
    : [
        {
          index: 0,
          timestampMs: sorted[0]?.entryTimeMs ?? Date.now(),
          balance: startBal,
          hwm: startBal,
          ddMoney: 0,
          ddPct: 0,
          floatingEquity: startBal,
          equityHwm: startBal,
          equityDdMoney: 0,
          equityDdPct: 0,
          tradeMaeMoney: 0,
          tradeMaeR: 0,
          netMoney: 0,
          effectiveR: 0,
          concurrentOpen: 0,
          trade: null,
        },
      ];

  const evaluatedTrades: EvaluatedMoneyTrade[] = [];
  const openExitHeap = new MinNumberHeap();
  const closeEvHeap = new MinCloseEventHeap();
  const poppedPair: [number, number] = [0, 0];
  let evBal = startBal;
  let evHwm = startBal;
  let openMaeSum = 0;
  let liveOpen = 0;
  const maeRByTrade: number[] = [];

  const flushClosedBefore = (tsLimit: number): void => {
    while (closeEvHeap.size > 0 && closeEvHeap.peekTs() <= tsLimit) {
      const exitTs = closeEvHeap.peekTs();
      closeEvHeap.popInto(poppedPair);
      liveOpen = Math.max(0, liveOpen - 1);
      evBal = r2(evBal + poppedPair[0]);
      if (evBal > evHwm) evHwm = evBal;
      openMaeSum -= poppedPair[1];
      if (openMaeSum < 0) openMaeSum = 0;
      const bDd = evHwm - evBal;
      if (bDd > maxDdMoney) maxDdMoney = bDd;
      if (evHwm > 0) {
        const bPct = (bDd / evHwm) * 100;
        if (bPct > maxDdPct) maxDdPct = bPct;
      }
      const fEq = evBal > openMaeSum ? evBal - openMaeSum : 0;
      const eDd = evHwm - fEq;
      if (eDd > maxEquityDdMoney) maxEquityDdMoney = eDd;
      if (evHwm > 0) {
        const ePct = (eDd / evHwm) * 100;
        if (ePct > maxEquityDdPct) maxEquityDdPct = ePct;
      }
      if (!opts?.kpisOnly) {
        const closedTrade = evaluatedTrades[closeEvHeap.poppedId];
        const ddMoney = r2(Math.max(0, evHwm - evBal));
        curve.push({
          index: closeEvHeap.poppedId + 1,
          timestampMs: exitTs,
          balance: evBal,
          hwm: evHwm,
          ddMoney,
          ddPct: evHwm > 0 ? r1((ddMoney / evHwm) * 100) : 0,
          floatingEquity: r2(fEq),
          equityHwm: r2(evHwm),
          equityDdMoney: r2(Math.max(0, eDd)),
          equityDdPct: evHwm > 0 ? r1((Math.max(0, eDd) / evHwm) * 100) : 0,
          tradeMaeMoney: poppedPair[1],
          tradeMaeR: maeRByTrade[closeEvHeap.poppedId] ?? 0,
          netMoney: poppedPair[0],
          effectiveR: closedTrade?.effectiveR ?? 0,
          concurrentOpen: liveOpen,
          trade: closedTrade ?? null,
          event: 'exit',
        });
      }
    }
  };

  const n = sorted.length;
  for (let i = 0; i < n; i++) {
    const s = sorted[i];
    flushClosedBefore(s.entryTimeMs);
    liveOpen++;

    const chosenSlMode =
      cfg.slModeOverride ??
      (s.slModes?.atr_buffer
        ? 'atr_buffer'
        : (Object.keys(s.slModes || {})[0] as StopLossMode | undefined)) ??
      'atr_buffer';
    const resolvedMode = s.slModes?.[chosenSlMode] ? chosenSlMode : 'atr_buffer';
    const resolved = resolveEffectiveRForExitModel(
      s,
      cfg.exitModel,
      resolvedMode
    );

    const safeRiskPips = Math.max(1.5, resolved.riskPips || s.riskPips || 5);
    const riskMoney = safeRiskPips * pipVal * lot;
    const isTradeClosed = resolved.effectiveIsClosed;
    const grossMoney = isTradeClosed ? resolved.effectiveR * riskMoney : 0;
    const tradeComm = isTradeClosed ? commPerTrade : 0;
    const netMoney = isTradeClosed ? r2(grossMoney - tradeComm) : 0;
    const curMaeMoney = Math.max(0, r2(resolved.maeR * riskMoney));

    openMaeSum += curMaeMoney;
    const fEq = evBal > openMaeSum ? evBal - openMaeSum : 0;
    const eDd = Math.max(0, evHwm - fEq);
    const ePct = evHwm > 0 ? (eDd / evHwm) * 100 : 0;
    if (eDd > maxEquityDdMoney) maxEquityDdMoney = eDd;
    if (ePct > maxEquityDdPct) maxEquityDdPct = ePct;

    const effectiveExitTs =
      resolved.effectiveExitTimeMs > s.entryTimeMs
        ? resolved.effectiveExitTimeMs
        : s.exitTimeMs > s.entryTimeMs
        ? s.exitTimeMs
        : 0;

    if (isTradeClosed) {
      const exitTs = effectiveExitTs > 0 ? effectiveExitTs : s.entryTimeMs + 1;
      closeEvHeap.push(exitTs, netMoney, curMaeMoney, i);
    }

    const outcome = classifyOutcome(netMoney, resolved.effectiveR);
    const isWin = isTradeClosed && outcome === 'win';
    if (isTradeClosed) {
      closedTrades++;
      if (netMoney >= 0) {
        grossProfit += netMoney;
      } else {
        grossLoss += Math.abs(netMoney);
      }

      if (outcome === 'win') {
        wins++;
        curWinStreak++;
        curLossStreak = 0;
        if (curWinStreak > maxConsecWins) maxConsecWins = curWinStreak;
      } else if (outcome === 'loss') {
        losses++;
        curLossStreak++;
        curWinStreak = 0;
        if (curLossStreak > maxConsecLosses) maxConsecLosses = curLossStreak;
      } else {
        breakevenTrades++;
      }

      totalNetR += resolved.effectiveR;
      balance = r2(balance + netMoney);
      if (balance > hwm) hwm = balance;
    }

    // Count concurrent open trades at `s.entryTimeMs` in O(log n) matching legacy semantics
    while (openExitHeap.size > 0 && openExitHeap.peek() <= s.entryTimeMs) {
      openExitHeap.pop();
    }
    const concurrent = 1 + openExitHeap.size;
    const curEndMs = isTradeClosed && effectiveExitTs > 0 ? effectiveExitTs : Number.MAX_SAFE_INTEGER;
    openExitHeap.push(curEndMs);
    sumConcurrent += concurrent;
    if (concurrent > maxConcurrent) maxConcurrent = concurrent;

    if (!opts?.kpisOnly || opts?.collectTrades) {
      const pointMaeR = r2(Math.max(0, resolved.maeR));
      const modeRes = s.slModes?.[resolvedMode];
      const rawHitTP = modeRes ? modeRes.hitTP : s.hitTP ?? 0;
      const mfeR = r2(Math.max(0, modeRes?.mfeR ?? s.mfeR ?? tpLevelToR(rawHitTP)));
      const evTrade: EvaluatedMoneyTrade = {
        setup: s,
        effectiveR: isTradeClosed ? r2(resolved.effectiveR) : 0,
        riskPips: safeRiskPips,
        riskMoney: r2(riskMoney),
        grossMoney: r2(grossMoney),
        commissionMoney: r2(tradeComm),
        netMoney,
        isWin,
        hitTP: resolved.hitTP,
        rawHitTP,
        mfeR,
        outcomeLabel: resolved.outcomeLabel,
        isClosed: isTradeClosed,
        exitTimeMs: isTradeClosed ? resolved.effectiveExitTimeMs : 0,
      };
      evaluatedTrades.push(evTrade);

      if (!opts?.kpisOnly) {
        // Curve balance is the realised balance ordered by exit time (no look-ahead).
        const ddMoney = r2(Math.max(0, evHwm - evBal));
        const ddPct = evHwm > 0 ? r1((ddMoney / evHwm) * 100) : 0;
        const pointFloatingEq = r2(fEq);
        const pointEquityHwm = r2(evHwm);
        const pointEquityDdMoney = r2(eDd);
        const pointEquityDdPct = r1(ePct);
        maeRByTrade[i] = pointMaeR;

        curve.push({
          index: i + 1,
          timestampMs: s.entryTimeMs,
          balance: evBal,
          hwm: evHwm,
          ddMoney,
          ddPct,
          floatingEquity: pointFloatingEq,
          equityHwm: pointEquityHwm,
          equityDdMoney: pointEquityDdMoney,
          equityDdPct: pointEquityDdPct,
          tradeMaeMoney: curMaeMoney,
          tradeMaeR: pointMaeR,
          netMoney,
          effectiveR: evTrade.effectiveR,
          concurrentOpen: concurrent,
          trade: evTrade,
          event: 'entry',
        });
      }
    }
  }

  flushClosedBefore(Number.POSITIVE_INFINITY);
  maxDdMoney = r2(maxDdMoney);
  maxDdPct = r1(maxDdPct);
  maxEquityDdMoney = r2(maxEquityDdMoney);
  maxEquityDdPct = r1(maxEquityDdPct);

  const totalTrades = sorted.length;
  const closedCount = wins + losses;
  const winRate =
    closedCount > 0 ? Number(((wins / closedCount) * 100).toFixed(1)) : 0;
  const netProfit = Number((balance - startBal).toFixed(2));
  const netProfitPct = Number(((netProfit / startBal) * 100).toFixed(1));
  const profitFactor =
    grossLoss > 0
      ? Number((grossProfit / grossLoss).toFixed(2))
      : grossProfit > 0
      ? 99.9
      : 0;

  return {
    kpis: {
      startingBalance: startBal,
      finalBalance: balance,
      peakBalance: evHwm,
      netProfit,
      netProfitPct,
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      profitFactor,
      maxDdMoney,
      maxDdPct,
      maxEquityDdMoney,
      maxEquityDdPct,
      totalTrades,
      wins,
      losses,
      breakevenTrades,
      closedTrades,
      openTrades: totalTrades - closedTrades,
      winRate,
      avgTradeMoney:
        closedTrades > 0 ? Number((netProfit / closedTrades).toFixed(2)) : 0,
      avgTradeR:
        closedTrades > 0 ? Number((totalNetR / closedTrades).toFixed(2)) : 0,
      totalNetR: Number(totalNetR.toFixed(2)),
      maxConcurrent,
      avgConcurrent:
        totalTrades > 0 ? Number((sumConcurrent / totalTrades).toFixed(1)) : 0,
      maxConsecLosses,
      maxConsecWins,
    },
    curve,
    evaluatedTrades,
  };
}

export function buildPatternKingsLeaderboard(
  evaluatedTrades: EvaluatedMoneyTrade[]
): PatternKingRow[] {
  const map = new Map<
    string,
    {
      tfTag: string;
      conciseRole: string;
      fullRoleSample: string;
      items: EvaluatedMoneyTrade[];
    }
  >();

  for (const t of evaluatedTrades) {
    const key = nodeTypeKeyOf(t.setup);
    const bucket = map.get(key);
    if (bucket) {
      bucket.items.push(t);
    } else {
      map.set(key, {
        tfTag: t.setup.tfTag,
        conciseRole: t.setup.conciseRole,
        fullRoleSample: t.setup.roleTag,
        items: [t],
      });
    }
  }

  const rows: PatternKingRow[] = [];
  for (const [key, grp] of map.entries()) {
    let wins = 0;
    let losses = 0;
    let tp1 = 0;
    let tp2 = 0;
    let tp3 = 0;
    let tp4 = 0;
    let tp5 = 0;
    let tp6 = 0;
    let sumMfeR = 0;
    let maxMfeR = 0;
    let netR = 0;
    let netMoney = 0;
    let gp = 0;
    let gl = 0;
    let eq = 0;
    let peak = 0;
    let maxDd = 0;

    let openTrades = 0;
    let total = 0;
    for (const it of grp.items) {
      if (isTradeStillOpen(it)) {
        openTrades++;
        continue;
      }
      total++;
      const oc = classifyOutcome(it.netMoney, it.effectiveR);
      if (oc === 'win') wins++;
      else if (oc === 'loss') losses++;
      const h = it.rawHitTP ?? it.hitTP;
      if (h >= 1) tp1++;
      if (h >= 2) tp2++;
      if (h >= 3) tp3++;
      if (h >= 4) tp4++;
      if (h >= 5) tp5++;
      if (h >= 6) tp6++;
      const mfe = it.mfeR ?? it.setup.mfeR ?? tpLevelToR(h);
      sumMfeR += mfe;
      if (mfe > maxMfeR) maxMfeR = mfe;
      netR += it.effectiveR;
      netMoney += it.netMoney;
      if (it.netMoney >= 0) gp += it.netMoney;
      else gl += Math.abs(it.netMoney);
      eq += it.netMoney;
      if (eq > peak) peak = eq;
      if (peak - eq > maxDd) maxDd = peak - eq;
    }

    const closed = wins + losses;
    const winRate = closed > 0 ? Number(((wins / closed) * 100).toFixed(1)) : 0;
    const pf = gl > 0 ? Number((gp / gl).toFixed(2)) : gp > 0 ? 99.9 : 0;

    let verdict: PatternKingRow['verdict'] = 'neutral';
    if (total >= 2 && pf >= 1.6 && winRate >= 55 && netMoney > 0) {
      verdict = 'king';
    } else if (netMoney > 0 && pf >= 1.15) {
      verdict = 'profitable';
    } else if (netMoney < 0 && (winRate < 40 || pf < 0.8)) {
      verdict = 'toxic';
    }

    rows.push({
      key,
      tfTag: grp.tfTag,
      conciseRole: grp.conciseRole,
      fullRoleSample: grp.fullRoleSample,
      trades: total,
      openTrades,
      wins,
      losses,
      winRate,
      tp1Hits: tp1,
      tp2Hits: tp2,
      tp3Hits: tp3,
      tp4Hits: tp4,
      tp5Hits: tp5,
      tp6Hits: tp6,
      avgMfeR: total > 0 ? r2(sumMfeR / total) : 0,
      maxMfeR: r2(maxMfeR),
      netR: Number(netR.toFixed(2)),
      netMoney: Number(netMoney.toFixed(2)),
      profitFactor: pf,
      maxDdMoney: Number(maxDd.toFixed(2)),
      verdict,
    });
  }

  return rows.sort((a, b) => b.netMoney - a.netMoney || b.profitFactor - a.profitFactor);
}

export function buildFourSlModeBattle(
  setups: SimulatedTradeSetup[],
  baseCfg: DashboardMoneyConfig
): Array<{
  mode: StopLossMode;
  title: string;
  kpis: PortfolioKpis;
  curve: EquityPoint[];
  avgSlPips: number;
}> {
  const titles: Record<StopLossMode, string> = {
    fixed_pips: '۱. ساختار الگو + بافر ثابت پیپ',
    atr_buffer: '۲. ساختار الگو + بافر داینامیک ATR 🌟',
    pure_atr: '۳. استاپ خالص ضریب ATR از ورود',
    box_percent: '۴. ساختار الگو + درصدی از ضخامت باکس',
  };

  const setupsWithSlModes = setups.filter((s) => Boolean(s?.slModes));

  return STOP_LOSS_MODES_ORDER.map((mode) => {
    const sim = computePortfolioSimulation(setupsWithSlModes, {
      ...baseCfg,
      slModeOverride: mode,
    });
    const avgSlPips =
      sim.evaluatedTrades.length > 0
        ? Number(
            (
              sim.evaluatedTrades.reduce((s, t) => s + t.riskPips, 0) /
              sim.evaluatedTrades.length
            ).toFixed(1)
          )
        : 0;
    return {
      mode,
      title: titles[mode],
      kpis: sim.kpis,
      curve: sim.curve,
      avgSlPips,
    };
  });
}

export function buildScaleOutComparison(
  setups: SimulatedTradeSetup[],
  baseCfg: DashboardMoneyConfig
): Array<{
  model: ExitStrategyModel;
  title: string;
  shortDesc: string;
  kpis: PortfolioKpis;
}> {
  return EXIT_STRATEGY_MODELS.map((m) => ({
    model: m.model,
    title: m.title,
    shortDesc: m.shortDesc,
    kpis: computePortfolioSimulation(setups, {
      ...baseCfg,
      exitModel: m.model,
    }).kpis,
  }));
}

export type AntiSlFilterId =
  | 'night'
  | 'pre_london'
  | 'toxic'
  | 'single_ls'
  | 'pure_flag'
  | 'friction';

export const ANTI_SL_FILTER_DEFS: Array<{
  id: AntiSlFilterId;
  title: string;
  matches: (setup: SimulatedTradeSetup, riskPipsOverride?: number) => boolean;
}> = [
  {
    id: 'night',
    title: '🌙 فیلتر ساعات شبانه و اسپرد رول‌اور (۲۲:۰۰ تا ۰۴:۰۰)',
    matches: (setup) => isNightSessionHour(setup.entryTimeMs),
  },
  {
    id: 'pre_london',
    title: '⏰ فیلتر ساعت ۰۷:۰۰ هانت نقدینگی قبل از لندن',
    matches: (setup) => isPreLondonHour(setup.entryTimeMs),
  },
  {
    id: 'toxic',
    title: '⚠️ فیلتر زنجیره‌های فرسایشی سمی (Toxic Chains)',
    matches: (setup) => isToxicPattern(setup.roleTag || ''),
  },
  {
    id: 'single_ls',
    title: '🔍 فیلتر باکس‌های منفرد LS بدون تاییدیه تلاقی',
    matches: (setup) =>
      isSingleLSPattern(canonicalizeRoleForFilter(setup.roleTag || '')),
  },
  {
    id: 'pure_flag',
    title: '🚩 فیلتر فلگ‌های ساده بدون تلاقی (Flag-BU / Flag-BE)',
    matches: (setup) =>
      isPureNoiseFlag(canonicalizeRoleForFilter(setup.roleTag || '')),
  },
  {
    id: 'friction',
    title: '💰 فیلتر عدم تناسب ریسک کوچک (< 2.2 پیپ) با کمیسیون بروکر',
    matches: (setup, riskPipsOverride) =>
      (riskPipsOverride ?? setup.riskPips ?? 5) < 2.2,
  },
];

/** Returns true when a setup is blocked by any active anti-SL filter. */
export function setupMatchesAnyAntiSlFilter(
  setup: SimulatedTradeSetup,
  activeFilters: Set<AntiSlFilterId>,
  slMode?: StopLossMode
): boolean {
  if (activeFilters.size === 0) return false;
  const riskPips =
    (slMode ? setup.slModes?.[slMode]?.riskPips : undefined) ??
    setup.riskPips ??
    5;
  for (const def of ANTI_SL_FILTER_DEFS) {
    if (activeFilters.has(def.id) && def.matches(setup, riskPips)) {
      return true;
    }
  }
  return false;
}

export function buildAntiSlFilterAudit(
  allEvaluatedSetups: SimulatedTradeSetup[],
  cfg: DashboardMoneyConfig
): FilterAuditRow[] {
  const sim = computePortfolioSimulation(allEvaluatedSetups, cfg);
  const trades = sim.evaluatedTrades;

  return ANTI_SL_FILTER_DEFS.map((d) => {
    const caught = trades.filter((t) => d.matches(t.setup, t.riskPips));
    const savedStops = caught.filter((t) => classifyOutcome(t.netMoney, t.effectiveR) === 'loss').length;
    const missedWins = caught.filter((t) => classifyOutcome(t.netMoney, t.effectiveR) === 'win').length;
    const removedCount = caught.length;
    const precisionPct =
      removedCount > 0
        ? Number(((savedStops / removedCount) * 100).toFixed(1))
        : 0;
    // If sum of caught trades was negative (-$18), blocking them IMPROVES net P/L by +$18!
    const sumCaughtMoney = caught.reduce((s, t) => s + t.netMoney, 0);
    return {
      id: d.id,
      title: d.title,
      removedCount,
      savedStops,
      missedWins,
      precisionPct,
      moneySavedImpact: Number((-sumCaughtMoney).toFixed(2)),
    };
  });
}

export function buildPeriodBreakdowns(evaluatedTrades: EvaluatedMoneyTrade[]): {
  byTimeframe: PeriodBreakdownRow[];
  bySession: PeriodBreakdownRow[];
  byWeek: PeriodBreakdownRow[];
  byHour: PeriodBreakdownRow[];
  byWaitBucket: PeriodBreakdownRow[];
} {
  const aggregate = (
    items: EvaluatedMoneyTrade[],
    keyFn: (t: EvaluatedMoneyTrade) => { key: string; label: string }
  ): PeriodBreakdownRow[] => {
    const map = new Map<
      string,
      { label: string; list: EvaluatedMoneyTrade[] }
    >();
    for (const t of items) {
      const { key, label } = keyFn(t);
      const hit = map.get(key);
      if (hit) hit.list.push(t);
      else map.set(key, { label, list: [t] });
    }
    const out: PeriodBreakdownRow[] = [];
    for (const [periodKey, grp] of map.entries()) {
      let wins = 0;
      let losses = 0;
      let netR = 0;
      let netMoney = 0;
      let gp = 0;
      let gl = 0;
      let total = 0;
      let openTrades = 0;
      for (const it of grp.list) {
        if (isTradeStillOpen(it)) {
          openTrades++;
          continue;
        }
        total++;
        const oc = classifyOutcome(it.netMoney, it.effectiveR);
        if (oc === 'win') wins++;
        else if (oc === 'loss') losses++;
        netR += it.effectiveR;
        netMoney += it.netMoney;
        if (it.netMoney >= 0) gp += it.netMoney;
        else gl += Math.abs(it.netMoney);
      }
      const closed = wins + losses;
      out.push({
        periodKey,
        label: grp.label,
        trades: total,
        openTrades,
        wins,
        losses,
        winRate: closed > 0 ? Number(((wins / closed) * 100).toFixed(1)) : 0,
        netR: Number(netR.toFixed(2)),
        netMoney: Number(netMoney.toFixed(2)),
        profitFactor: gl > 0 ? Number((gp / gl).toFixed(2)) : gp > 0 ? 99.9 : 0,
      });
    }
    return out;
  };

  const byTimeframe = aggregate(evaluatedTrades, (t) => ({
    key: t.setup.tfTag,
    label: `تایم‌فریم ${t.setup.tfTag}`,
  }));

  const bySession = aggregate(evaluatedTrades, (t) => {
    const h = new Date(t.setup.entryTimeMs).getUTCHours();
    if (h >= 7 && h < 12) return { key: '2_LONDON', label: '🇬🇧 سشن لندن (07-12 UTC)' };
    if (h >= 12 && h < 16)
      return { key: '3_OVERLAP', label: '🔥 هم‌پوشانی لندن-نیویورک (12-16 UTC)' };
    if (h >= 16 && h < 21) return { key: '4_NY', label: '🇺🇸 سشن نیویورک (16-21 UTC)' };
    return { key: '1_ASIA', label: '🌏 سشن آسیا و شبانه (21-07 UTC)' };
  }).sort((a, b) => a.periodKey.localeCompare(b.periodKey));

  const byWeek = aggregate(evaluatedTrades, (t) => {
    const ymd = new Date(weekStartMsUtc(t.setup.entryTimeMs)).toISOString().slice(0, 10);
    return { key: ymd, label: `هفته منتهی از ${ymd}` };
  }).sort((a, b) => a.periodKey.localeCompare(b.periodKey));

  const byHour = aggregate(evaluatedTrades, (t) => {
    const h = new Date(t.setup.entryTimeMs).getUTCHours();
    const pad = String(h).padStart(2, '0');
    return { key: pad, label: `${pad}:00 UTC` };
  }).sort((a, b) => a.periodKey.localeCompare(b.periodKey));

  const byWaitBucket = aggregate(evaluatedTrades, (t) => {
    const w = t.setup.waitBarsToEntry || 1;
    if (w <= 3) return { key: '1_fast', label: '⚡ پولبک سریع (۱ تا ۳ کندل)' };
    if (w <= 10) return { key: '2_mid', label: '⏱️ پولبک استاندارد (۴ تا ۱۰ کندل)' };
    return { key: '3_slow', label: '🐢 پولبک دیرهنگام (+۱۱ کندل)' };
  }).sort((a, b) => a.periodKey.localeCompare(b.periodKey));

  return { byTimeframe, bySession, byWeek, byHour, byWaitBucket };
}

const WEEK_MS = 604_800_000;

/** 00:00 UTC of the Monday of the week that contains `ms`. */
export function weekStartMsUtc(ms: number): number {
  // 1970-01-05 00:00 UTC is a Monday; plain integer arithmetic (no Date allocation: this runs once per trade).
  const sinceMonday = (((ms - 345_600_000) % WEEK_MS) + WEEK_MS) % WEEK_MS;
  return ms - sinceMonday;
}

export interface WeeklyStats {
  activeWeeks: number;
  profitableWeeks: number;
  totalWeeks: number;
  worstWeekMoney: number;
  profitableWeeksPct: number | null;
}

/**
 * Weekly statistics over closed trades; a trade belongs to the week of its entry time.
 * The range only sets `totalWeeks`; trades are not filtered by it.
 */
export function computeWeeklyStats(
  trades: EvaluatedMoneyTrade[],
  rangeFromMs: number,
  rangeToMs: number
): WeeklyStats {
  const weekSums = new Map<number, number>();
  for (const t of trades) {
    if (t.isClosed === false) continue;
    const wk = weekStartMsUtc(t.setup.entryTimeMs);
    weekSums.set(wk, (weekSums.get(wk) ?? 0) + t.netMoney);
  }
  const sums = [...weekSums.values()].map((s) => Number(s.toFixed(2)));
  const activeWeeks = sums.length;
  const profitableWeeks = sums.filter((s) => s > 0).length;
  const totalWeeks =
    rangeToMs < rangeFromMs
      ? 0
      : (weekStartMsUtc(rangeToMs) - weekStartMsUtc(rangeFromMs)) / WEEK_MS + 1;
  return {
    activeWeeks,
    profitableWeeks,
    totalWeeks,
    worstWeekMoney: activeWeeks > 0 ? Number(Math.min(...sums).toFixed(2)) : 0,
    profitableWeeksPct:
      activeWeeks > 0 ? Number(((profitableWeeks / activeWeeks) * 100).toFixed(1)) : null,
  };
}

export function buildChainAnalytics(evaluatedTrades: EvaluatedMoneyTrade[]): {
  byFractalAlignment: PeriodBreakdownRow[];
  byFractalChain: PeriodBreakdownRow[];
  bySwapGeneration: PeriodBreakdownRow[];
  byCausalChain: PeriodBreakdownRow[];
  byAnchorIpTf: PeriodBreakdownRow[];
} {
  const aggregate = (
    items: EvaluatedMoneyTrade[],
    keyFn: (t: EvaluatedMoneyTrade) => { key: string; label: string }
  ): PeriodBreakdownRow[] => {
    const map = new Map<
      string,
      { label: string; list: EvaluatedMoneyTrade[] }
    >();
    for (const t of items) {
      const { key, label } = keyFn(t);
      const hit = map.get(key);
      if (hit) hit.list.push(t);
      else map.set(key, { label, list: [t] });
    }
    const out: PeriodBreakdownRow[] = [];
    for (const [periodKey, grp] of map.entries()) {
      let wins = 0;
      let losses = 0;
      let netR = 0;
      let netMoney = 0;
      let gp = 0;
      let gl = 0;
      let total = 0;
      let openTrades = 0;
      for (const it of grp.list) {
        if (isTradeStillOpen(it)) {
          openTrades++;
          continue;
        }
        total++;
        const oc = classifyOutcome(it.netMoney, it.effectiveR);
        if (oc === 'win') wins++;
        else if (oc === 'loss') losses++;
        netR += it.effectiveR;
        netMoney += it.netMoney;
        if (it.netMoney >= 0) gp += it.netMoney;
        else gl += Math.abs(it.netMoney);
      }
      const closed = wins + losses;
      out.push({
        periodKey,
        label: grp.label,
        trades: total,
        openTrades,
        wins,
        losses,
        winRate: closed > 0 ? Number(((wins / closed) * 100).toFixed(1)) : 0,
        netR: Number(netR.toFixed(2)),
        netMoney: Number(netMoney.toFixed(2)),
        profitFactor: gl > 0 ? Number((gp / gl).toFixed(2)) : gp > 0 ? 99.9 : 0,
      });
    }
    return out;
  };

  const byFractalAlignment = aggregate(evaluatedTrades, (t) => {
    const align = t.setup.passport?.mtfAlignment ?? 'standalone';
    if (align === 'aligned') {
      return {
        key: '1_aligned',
        label: '✅ هم‌جهت با گره مادر تایم بالا (HTF ⊃ LTF Aligned)',
      };
    }
    if (align === 'counter') {
      return {
        key: '2_counter',
        label: '⚠️ خلاف جهت گره مادر تایم بالا (Counter-HTF)',
      };
    }
    if (align === 'mixed') {
      return {
        key: '3_mixed',
        label: '🔀 تودرتوی ترکیبی بین چند تایم بالا (Mixed)',
      };
    }
    return {
      key: '4_standalone',
      label: '▫️ مستقل — بدون باکس مادر تایم بالاتر',
    };
  }).sort((a, b) => a.periodKey.localeCompare(b.periodKey));

  const byFractalChain = aggregate(evaluatedTrades, (t) => {
    const txt =
      t.setup.passport?.fractalChainText ||
      `${t.setup.tfTag}[${t.setup.conciseRole}]`;
    return { key: txt, label: txt };
  }).sort((a, b) => b.netMoney - a.netMoney || b.trades - a.trades);

  const bySwapGeneration = aggregate(evaluatedTrades, (t) => {
    const gen = t.setup.passport?.swapGeneration ?? 0;
    if (gen === 0) {
      return {
        key: '0_direct',
        label: 'نسل ۰ — گره مستقیم بدون سواپ (G0)',
      };
    }
    if (gen === 1) {
      return {
        key: '1_gen1',
        label: 'نسل ۱ — سواپ اول (S-Node · G1)',
      };
    }
    if (gen === 2) {
      return {
        key: '2_gen2',
        label: 'نسل ۲ — سواپِ سواپ (G2)',
      };
    }
    return {
      key: '3_gen3plus',
      label: 'نسل ۳+ — زنجیره سواپ چندنسلی (G3+)',
    };
  }).sort((a, b) => a.periodKey.localeCompare(b.periodKey));

  const byCausalChain = aggregate(evaluatedTrades, (t) => {
    const txt =
      t.setup.passport?.causalChainText ||
      `${t.setup.tfTag}:${t.setup.conciseRole}`;
    return { key: txt, label: txt };
  }).sort((a, b) => b.netMoney - a.netMoney || b.trades - a.trades);

  const byAnchorIpTf = aggregate(evaluatedTrades, (t) => {
    const a = t.setup.passport?.anchorIp;
    if (!a) {
      return {
        key: 'ZZ_NONE',
        label: 'گره میانی / سواپ (بدون اتصال مستقیم به پیوت مستقل)',
      };
    }
    if (a.relation === 'LS_BEFORE_IP') {
      return {
        key: `LS_${a.tfLabel}`,
        label: `LS ماقبل پیوت مستقل ${a.tfLabel} (LS ➔ ${a.tfLabel})`,
      };
    }
    return {
      key: `ORIGIN_${a.tfLabel}`,
      label: `Origin برگشتی از پیوت مستقل ${a.tfLabel} (Origin ⬅ ${a.tfLabel})`,
    };
  }).sort((a, b) => b.netMoney - a.netMoney || a.periodKey.localeCompare(b.periodKey));

  return {
    byFractalAlignment,
    byFractalChain,
    bySwapGeneration,
    byCausalChain,
    byAnchorIpTf,
  };
}
