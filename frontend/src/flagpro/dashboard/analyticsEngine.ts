import { applySharedPortfolioRiskCaps, validPatternRisk } from '../engine/patternRisk';
import { buildOpportunityKey, resolveEligibleSlModesAtEntry } from '../engine/patternEligibility';
import {
  ExitStrategyModel,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  tpLevelToR,
  ZoneFilterFields,
} from '../types';
import {
  classifyOutcome,
  DEFAULT_VOLUME_STEP,
  EXIT_STRATEGY_MODELS,
  ExitStrategyMeta,
  FIXED_EXIT_CONFIGS,
  FixedExitConfig,
  floorToVolumeStep,
  isTradeStillOpen,
  PARTIAL_EXIT_CONFIGS,
  PartialExitConfig,
  resolveAdaptiveSixStageR,
  resolveEffectiveRForExitModel,
  resolveExitPriceAndReason,
  resolveSixStageSteppedVolumes,
  resolveSteppedVolumes,
  SteppedVolumeSplit,
  TradeOutcome,
} from '../engine/exitModelEvaluator';
import { resolveTradeExecutionSpec, TradeExecutionSpec } from '../engine/zoneLock';
import { nodeTypeKeyOf } from './nodeTypeTable';

export type {
  ExitStrategyMeta,
  ExitStrategyModel,
  FixedExitConfig,
  PartialExitConfig,
  TradeOutcome,
};
export {
  classifyOutcome,
  EXIT_STRATEGY_MODELS,
  FIXED_EXIT_CONFIGS,
  isTradeStillOpen,
  PARTIAL_EXIT_CONFIGS,
  resolveEffectiveRForExitModel,
};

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

export const r2 = (v: number): number =>
  Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 100) / 100;
const r1 = (v: number): number =>
  Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 10) / 10;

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

export const DEFAULT_STARTING_BALANCE = 200;
export const DEFAULT_LOT_SIZE = 0.06;
export const DEFAULT_RISK_PER_TRADE_USD = 10;

export type PositionSizingMode = 'fixed_lot' | 'fixed_risk_usd';

// Rollover nights between entry and exit: UTC-midnight crossings, weekend nights (Sat/Sun)
// charge nothing, Wednesday→Thursday charges ×3. shortcut: broker-local rollover approximated
// by UTC midnight (DST ignored); fine for XAUUSD night counting, upgrade if exact server time matters.
const countSwapNights = (entryMs: number, exitMs: number): number => {
  if (!(exitMs > entryMs)) return 0;
  const dayMs = 86_400_000;
  let midnight = entryMs - (entryMs % dayMs) + dayMs;
  let nights = 0;
  for (; midnight <= exitMs; midnight += dayMs) {
    const dow = (Math.floor(midnight / dayMs) + 4) % 7; // 1970-01-01 = Thursday, 0 = Sunday
    if (dow === 6 || dow === 0) continue;
    nights += dow === 4 ? 3 : 1;
  }
  return nights;
};

export interface DashboardMoneyConfig {
  startingBalance: number; // default $200
  lotSize: number;         // default 0.06 lot
  /** Position sizing mode: fixed lot size (default) or target fixed dollar risk per trade. */
  sizingMode?: PositionSizingMode;
  /** Target risk in USD per trade when `sizingMode === 'fixed_risk_usd'`; default $10. */
  riskPerTradeUsd?: number;
  pipValuePerStdLot: number; // default $10 per pip per 1.00 lot
  commissionPerLot: number;  // default $6 per 1.00 lot
  /** Overnight swap charged per lot per rollover night; default 0 = off. Wednesday night ×3. */
  swapBuyPerLotPerNight?: number;
  swapSellPerLotPerNight?: number;
  exitModel: ExitStrategyModel;
  slModeOverride?: StopLossMode;
  minStopPips?: number;    // optional minimum allowed stop distance in pips (0/undefined = off)
  zoneFilter?: ZoneFilterFields | null;
  usePerRuleModels?: boolean;
}

export interface EvaluatedMoneyTrade {
  setup: SimulatedTradeSetup;
  effectiveR: number;
  riskPips: number;
  /** Actual MT5 lot volume executed for this trade (0.01-step rounded). */
  appliedLot?: number;
  /** True in fixed_risk_usd mode when even min 0.01 lot risked >125% of target riskPerTradeUsd. */
  isOversizedForRisk?: boolean;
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
  matchedRuleId?: string;
  matchedRuleLabel?: string;
  appliedSlMode?: StopLossMode;
  appliedExitModel?: ExitStrategyModel;
  resolvedSlPrice?: number;
  resolvedExitPrice?: number;
  resolvedExitReason?: string;
  resolvedR?: number;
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
  /** Count of closed trades in fixed_risk_usd mode whose min 0.01 lot risked >125% of target budget. */
  oversizedTradesCount?: number;
  /** Aggregate net profit/loss in USD contributed by those oversized-stop trades. */
  oversizedTradesNetMoney?: number;
  /** Largest single-trade USD risk among those oversized-stop trades. */
  oversizedMaxRiskMoney?: number;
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

const GLOBAL_STEPPED_SPLITS = new Map<string, Map<number, SteppedVolumeSplit | undefined>>();
function steppedSplitForGlobal(model: string, tradeLot: number): SteppedVolumeSplit | undefined {
  let byLot = GLOBAL_STEPPED_SPLITS.get(model);
  if (!byLot) {
    byLot = new Map();
    GLOBAL_STEPPED_SPLITS.set(model, byLot);
  }
  if (byLot.has(tradeLot)) return byLot.get(tradeLot);
  const pc = PARTIAL_EXIT_CONFIGS[model as ExitStrategyModel];
  const split = pc ? resolveSteppedVolumes(pc, tradeLot) : undefined;
  byLot.set(tradeLot, split);
  return split;
}

function setupExecutionKey(s: SimulatedTradeSetup): string {
  return s.id || `${s.tf}|${s.isBuy ? 1 : 0}|${s.entryTimeMs}|${s.entryPrice}`;
}

export function portfolioStartingBalance(cfg: DashboardMoneyConfig) {
  return Math.max(10, cfg.startingBalance || DEFAULT_STARTING_BALANCE);
}

export function closedTradeMetrics(startBal: number, balance: number, wins: number, losses: number,
  grossProfit: number, grossLoss: number) {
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
  return { winRate, netProfit, netProfitPct, profitFactor };
}

export function positiveMonthsPct(profitableMonths: number, activeMonths: number) {
  return activeMonths > 0 ? Number(((profitableMonths / activeMonths) * 100).toFixed(1)) : null;
}

type OutcomeSink = (index: number, netMoney: number, outcome: ReturnType<typeof classifyOutcome>) => void;

// Supply only closed trades in source order. The same execution path handles stops,
// sizing, partial fills, swaps and commission, without allocating a curve or trade records.
export function scanPortfolioOutcomes(pool: SimulatedTradeSetup[], cfg: DashboardMoneyConfig, sink: OutcomeSink) {
  simulatePortfolio(pool, {...cfg, zoneFilter: null, usePerRuleModels: false},
    {alreadySorted:true, kpisOnly:true}, sink);
}

export function computePortfolioSimulation(
  rawSetups: SimulatedTradeSetup[],
  cfg: DashboardMoneyConfig,
  opts?: {
    kpisOnly?: boolean;
    alreadySorted?: boolean;
    collectTrades?: boolean;
    includeRawDrawdown?: boolean;
    perTradeSpecs?: Map<string, { slMode: StopLossMode; exitModel: ExitStrategyModel }>;
  }
): {
  kpis: PortfolioKpis;
  curve: EquityPoint[];
  evaluatedTrades: EvaluatedMoneyTrade[];
  rawMaxEquityDdMoney?: number;
  rawMaxEquityDdPct?: number;
} {
  return simulatePortfolio(rawSetups, cfg, opts);
}

function simulatePortfolio(
  rawSetups: SimulatedTradeSetup[],
  cfg: DashboardMoneyConfig,
  opts?: Parameters<typeof computePortfolioSimulation>[2],
  sink?: OutcomeSink,
): ReturnType<typeof computePortfolioSimulation> {
  const lock=cfg.zoneFilter;
  const policy=lock?.rules?.find(r=>r.patternRisk)?.patternRisk;
  if (lock && policy && lock.rules) {
    // Resolve money and rule ownership once, then settle risk before computing KPIs.
    // Strip only the policy on the two inner calls to prevent recursive admission.
    if (!validPatternRisk(policy) || lock.rules.some(r=>JSON.stringify(r.patternRisk)!==JSON.stringify(policy))) {
      throw new Error('سیاست ریسک سبد ناقص یا ناسازگار است.');
    }
    const clean={...cfg,...policy.money,usePerRuleModels:true,zoneFilter:{
      ...lock,rules:lock.rules.map(({patternRisk,...r})=>r),
    }};
    const evaluated=computePortfolioSimulation(rawSetups,clean,{collectTrades:true}).evaluatedTrades;
    const owners=new Map<string,SimulatedTradeSetup>();
    const trades=evaluated.flatMap(t=>{
      if(!t.appliedSlMode || !t.appliedExitModel || !t.matchedRuleId ||
        !resolveEligibleSlModesAtEntry(t.setup,policy.money.minStopPips).eligibleSlModes.includes(t.appliedSlMode)) return [];
      const key=buildOpportunityKey({...t.setup,symbol:''});
      if(owners.has(key)) return [];
      owners.set(key,t.setup);
      return [{opportunityKey:key,ownerExecutionKey:t.matchedRuleId,entryTimeMs:t.setup.entryTimeMs,
        exitTimeMs:t.exitTimeMs??0,isClosed:!!t.isClosed,riskMoney:t.riskMoney,netMoney:t.netMoney,
        appliedLot:t.appliedLot??policy.money.lotSize,slMode:t.appliedSlMode,exitModel:t.appliedExitModel}];
    });
    const admission=applySharedPortfolioRiskCaps({...policy,trades,startingBalance:policy.money.startingBalance});
    return computePortfolioSimulation(admission.accepted.map(t=>owners.get(t.opportunityKey)!),clean,{...opts,alreadySorted:true});
  }
  const baseSorted = opts?.alreadySorted
    ? rawSetups
    : [...rawSetups].sort((a, b) => a.entryTimeMs - b.entryTimeMs);

  let sorted = baseSorted;
  let specsByIdx: Array<TradeExecutionSpec | null> | null = null;
  if (cfg.zoneFilter) {
    const filtered: SimulatedTradeSetup[] = [];
    const specs: Array<TradeExecutionSpec | null> = [];
    const overrideGlobals = !(cfg.usePerRuleModels ?? true);
    for (let i = 0; i < baseSorted.length; i++) {
      const s = baseSorted[i];
      const fallbackSl =
        cfg.slModeOverride ??
        (s.slModes?.atr_buffer
          ? 'atr_buffer'
          : (Object.keys(s.slModes || {})[0] as StopLossMode | undefined)) ??
        'atr_buffer';
      const spec = resolveTradeExecutionSpec(
        s,
        cfg.zoneFilter,
        fallbackSl,
        cfg.exitModel,
        overrideGlobals
      );
      if (spec === null) continue;
      filtered.push(s);
      specs.push(spec);
    }
    sorted = filtered;
    specsByIdx = specs;
  }
  const startBal = portfolioStartingBalance(cfg);
  const lot = Math.max(DEFAULT_VOLUME_STEP, cfg.lotSize || DEFAULT_LOT_SIZE);
  const isRiskSizing = cfg.sizingMode === 'fixed_risk_usd';
  const targetRiskUsd = Math.max(1, cfg.riskPerTradeUsd ?? DEFAULT_RISK_PER_TRADE_USD);
  const pipVal = Math.max(0.1, cfg.pipValuePerStdLot || 10);
  const commissionPerLotRate = Math.max(0, cfg.commissionPerLot || 0);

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
  let oversizedTradesCount = 0;
  let oversizedTradesNetMoney = 0;
  let oversizedMaxRiskMoney = 0;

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

  const minStop = Math.max(0, cfg.minStopPips ?? 0);
  const steppedSplitFor = steppedSplitForGlobal;
  const n = sorted.length;
  for (let i = 0; i < n; i++) {
    const s = sorted[i];
    const spec = specsByIdx ? specsByIdx[i] : null;
    const perTradeOverride =
      !spec && opts?.perTradeSpecs
        ? opts.perTradeSpecs.get(setupExecutionKey(s))
        : undefined;
    const defaultSlMode =
      cfg.slModeOverride ??
      (s.slModes?.atr_buffer
        ? 'atr_buffer'
        : (Object.keys(s.slModes || {})[0] as StopLossMode | undefined)) ??
      'atr_buffer';
    const chosenSlMode = spec?.slMode ?? perTradeOverride?.slMode ?? defaultSlMode;
    const activeExitModel = spec?.exitModel ?? perTradeOverride?.exitModel ?? cfg.exitModel;
    if (spec?.rule?.patternRule && !s.slModes?.[chosenSlMode]) continue;
    const resolvedMode = s.slModes
      ? s.slModes[chosenSlMode]
        ? chosenSlMode
        : 'atr_buffer'
      : chosenSlMode;
    const modeRes = s.slModes?.[resolvedMode];
    const rawStopPips = (modeRes ? modeRes.riskPips : s.riskPips) ?? 0;
    if (minStop > 0 && rawStopPips > 0 && rawStopPips < minStop) {
      continue;
    }

    if (!sink) {
      flushClosedBefore(s.entryTimeMs);
      liveOpen++;
    }
    const effectiveSlPrice = modeRes ? modeRes.slPrice : s.slPrice;
    const resolved = resolveEffectiveRForExitModel(s, activeExitModel, resolvedMode);

    const safeRiskPips = Math.max(
      1.5,
      (modeRes ? modeRes.riskPips : resolved.riskPips) || s.riskPips || 5
    );
    const oneLotRiskUsd = safeRiskPips * pipVal;
    const tradeLot = isRiskSizing
      ? Math.max(
          DEFAULT_VOLUME_STEP,
          floorToVolumeStep(targetRiskUsd / oneLotRiskUsd, DEFAULT_VOLUME_STEP)
        )
      : lot;
    const riskMoney = oneLotRiskUsd * tradeLot;
    const isOversizedForRisk =
      isRiskSizing && tradeLot === DEFAULT_VOLUME_STEP && riskMoney > targetRiskUsd * 1.25;
    const isTradeClosed = resolved.effectiveIsClosed;
    // Volume-step rounding: per-fraction volume floors to the broker lot step; under fixed-risk
    // lots < 0.06, `scale_out_be` distributes `k` equal 0.01 tranches across key TP milestones.
    const partialCfg = PARTIAL_EXIT_CONFIGS[activeExitModel];
    let effR = resolved.effectiveR;
    if (isRiskSizing && activeExitModel === 'scale_out_be' && tradeLot < 0.06) {
      effR = resolveAdaptiveSixStageR(modeRes, s, tradeLot);
    } else if (partialCfg && isTradeClosed && effR > 0) {
      const split = steppedSplitFor(activeExitModel, tradeLot)!;
      if (resolved.outcomeLabel.startsWith('Win_1:')) {
        effR =
          (split.tp1Vol * 1 + (split.runnerVol + split.remainderVol) * partialCfg.runnerR) / tradeLot;
      } else if (resolved.outcomeLabel === 'Win_Partial_BE') {
        effR = split.tp1Vol / tradeLot;
      }
    }
    const grossMoney = isTradeClosed ? effR * riskMoney : 0;
    const tradeComm = isTradeClosed ? commissionPerLotRate * tradeLot : 0;
    const effectiveExitTs =
      isTradeClosed && resolved.effectiveExitTimeMs > 0 && resolved.effectiveExitTimeMs >= s.entryTimeMs
        ? resolved.effectiveExitTimeMs
        : isTradeClosed && s.exitTimeMs > 0 && s.exitTimeMs >= s.entryTimeMs
        ? s.exitTimeMs
        : 0;
    const swapPerLotPerNight = (s.isBuy ? cfg.swapBuyPerLotPerNight : cfg.swapSellPerLotPerNight) || 0;
    const tradeSwap =
      isTradeClosed && swapPerLotPerNight > 0
        ? countSwapNights(s.entryTimeMs, effectiveExitTs > 0 ? effectiveExitTs : s.entryTimeMs + 1) *
          swapPerLotPerNight * tradeLot
        : 0;
    const netMoney = isTradeClosed ? r2(grossMoney - tradeComm - tradeSwap) : 0;
    if (sink) {
      if (isTradeClosed) sink(i, netMoney, classifyOutcome(netMoney, effR));
      continue;
    }
    const curMaeMoney = Math.max(0, r2(resolved.maeR * riskMoney));

    openMaeSum += curMaeMoney;
    const fEq = evBal > openMaeSum ? evBal - openMaeSum : 0;
    const eDd = Math.max(0, evHwm - fEq);
    const ePct = evHwm > 0 ? (eDd / evHwm) * 100 : 0;
    if (eDd > maxEquityDdMoney) maxEquityDdMoney = eDd;
    if (ePct > maxEquityDdPct) maxEquityDdPct = ePct;

    if (isTradeClosed) {
      const exitTs = effectiveExitTs > 0 ? effectiveExitTs : s.entryTimeMs + 1;
      closeEvHeap.push(exitTs, netMoney, curMaeMoney, i);
    }

    const outcome = classifyOutcome(netMoney, effR);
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

      totalNetR += effR;
      balance = r2(balance + netMoney);
      if (balance > hwm) hwm = balance;
      if (isOversizedForRisk) {
        oversizedTradesCount++;
        oversizedTradesNetMoney += netMoney;
        if (riskMoney > oversizedMaxRiskMoney) oversizedMaxRiskMoney = riskMoney;
      }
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
      const rawHitTP = modeRes ? modeRes.hitTP : s.hitTP ?? 0;
      const mfeR = r2(Math.max(0, modeRes?.mfeR ?? s.mfeR ?? tpLevelToR(rawHitTP)));
      const resolvedR = isTradeClosed ? r2(effR) : 0;
      const { exitPrice: resolvedExitPrice, exitReason: resolvedExitReason } =
        resolveExitPriceAndReason({
          setup: s,
          slMode: resolvedMode,
          exitModel: activeExitModel,
          effectiveSlPrice,
          isClosed: isTradeClosed,
          rResult: effR,
          hitTP: resolved.hitTP,
          outcomeLabel: resolved.outcomeLabel,
        });
      const evTrade: EvaluatedMoneyTrade = {
        setup: s,
        effectiveR: resolvedR,
        riskPips: safeRiskPips,
        appliedLot: tradeLot,
        isOversizedForRisk,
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
        exitTimeMs: isTradeClosed ? effectiveExitTs : 0,
        matchedRuleId: spec?.rule?.id,
        matchedRuleLabel: spec?.rule?.label,
        appliedSlMode: resolvedMode,
        appliedExitModel: activeExitModel,
        resolvedSlPrice: effectiveSlPrice,
        resolvedExitPrice,
        resolvedExitReason,
        resolvedR,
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
  const rawMaxEquityDdMoney = maxEquityDdMoney;
  const rawMaxEquityDdPct = maxEquityDdPct;
  maxDdMoney = r2(maxDdMoney);
  maxDdPct = r1(maxDdPct);
  maxEquityDdMoney = r2(maxEquityDdMoney);
  maxEquityDdPct = r1(maxEquityDdPct);

  const totalTrades = sorted.length;
  const { winRate, netProfit, netProfitPct, profitFactor } =
    closedTradeMetrics(startBal, balance, wins, losses, grossProfit, grossLoss);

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
      ...(isRiskSizing
        ? {
            oversizedTradesCount,
            oversizedTradesNetMoney: r2(oversizedTradesNetMoney),
            oversizedMaxRiskMoney: r2(oversizedMaxRiskMoney),
          }
        : {}),
    },
    curve,
    evaluatedTrades,
    ...(opts?.includeRawDrawdown
      ? { rawMaxEquityDdMoney, rawMaxEquityDdPct }
      : {}),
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
  infeasible: boolean;
  kpis: PortfolioKpis;
}> {
  const lot = Math.max(0.01, baseCfg.lotSize || DEFAULT_LOT_SIZE);
  return EXIT_STRATEGY_MODELS.map((m) => ({
    model: m.model,
    title: m.title,
    shortDesc: m.shortDesc,
    // Model cannot execute at this lot: a fraction's volume floors to 0 at the broker lot step.
    infeasible:
      m.model === 'scale_out_be'
        ? resolveSixStageSteppedVolumes(lot).flagged
        : PARTIAL_EXIT_CONFIGS[m.model]
        ? resolveSteppedVolumes(PARTIAL_EXIT_CONFIGS[m.model]!, lot).flagged
        : false,
    kpis: computePortfolioSimulation(setups, {
      ...baseCfg,
      exitModel: m.model,
    }).kpis,
  }));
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

export interface MonthlyCell {
  /** 'YYYY-MM' (UTC) */
  monthKey: string;
  /** 'MM' (or 'YY/MM' when the whole range spans more than one calendar year) */
  labelShort: string;
  trades: number;
  netMoney: number;
  state: 'profit' | 'loss_or_flat' | 'no_trade';
}

export interface StagnationMonthlyStats {
  maxStagnationDays: number;
  activeMonths: number;
  profitableMonths: number;
  totalMonths: number;
  profitableMonthsPct: number | null;
  monthlyCells: MonthlyCell[];
}

function monthKeyOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Longest time (days) for equity to reach a new high-water mark over closed trades, plus
 * calendar-month (UTC, keyed by entry time) profit distribution across the range.
 */
export function computeStagnationStats(
  trades: EvaluatedMoneyTrade[],
  rangeFromMs: number,
  rangeToMs: number
): StagnationMonthlyStats {
  const closed = trades
    .filter((t) => t.isClosed !== false)
    .map((t) => ({
      t,
      exitMs: t.exitTimeMs || t.setup.entryTimeMs,
    }))
    .sort(
      (a, b) =>
        a.exitMs - b.exitMs ||
        a.t.setup.entryTimeMs - b.t.setup.entryTimeMs ||
        (a.t.setup.id ?? '').localeCompare(b.t.setup.id ?? '')
    );

  // maxStagnationDays
  let maxStagMs = 0;
  if (closed.length > 0) {
    const firstExitMs = closed[0].exitMs;
    const anchorMs = rangeFromMs > 0 ? Math.min(rangeFromMs, firstExitMs) : firstExitMs;
    let cumNet = 0;
    let peakNet = 0;
    let peakTimeMs = anchorMs;
    for (const { t, exitMs } of closed) {
      cumNet = Number((cumNet + t.netMoney).toFixed(4));
      if (exitMs > peakTimeMs) maxStagMs = Math.max(maxStagMs, exitMs - peakTimeMs);
      if (cumNet > peakNet + 1e-6) {
        peakNet = cumNet;
        peakTimeMs = exitMs;
      }
    }
    if (rangeToMs > peakTimeMs) maxStagMs = Math.max(maxStagMs, rangeToMs - peakTimeMs);
  }
  const maxStagnationDays = Math.max(0, Math.round(maxStagMs / 86_400_000));

  // monthly buckets (UTC, by entry time)
  const sums = new Map<string, { trades: number; netMoney: number }>();
  for (const t of trades) {
    if (t.isClosed === false) continue;
    const key = monthKeyOf(t.setup.entryTimeMs);
    const cell = sums.get(key) ?? { trades: 0, netMoney: 0 };
    cell.trades += 1;
    cell.netMoney += t.netMoney;
    sums.set(key, cell);
  }

  // build the full month list of the range (or of the trades' span when the range is invalid)
  let fromKey = rangeFromMs > 0 && rangeToMs >= rangeFromMs ? monthKeyOf(rangeFromMs) : '';
  let toKey = rangeFromMs > 0 && rangeToMs >= rangeFromMs ? monthKeyOf(rangeToMs) : '';
  if (!fromKey) {
    const keys = [...sums.keys()].sort();
    fromKey = keys[0] ?? monthKeyOf(rangeFromMs > 0 ? rangeFromMs : Date.now());
    toKey = keys[keys.length - 1] ?? fromKey;
  }
  const monthlyCells: MonthlyCell[] = [];
  let [y, m] = fromKey.split('-').map(Number);
  const endY = Number(toKey.split('-')[0]);
  const endM = Number(toKey.split('-')[1]);
  const multiYear = endY > y;
  while (y < endY || (y === endY && m <= endM)) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const s = sums.get(key);
    const cellTrades = s?.trades ?? 0;
    const cellNet = Number((s?.netMoney ?? 0).toFixed(2));
    monthlyCells.push({
      monthKey: key,
      labelShort: multiYear ? `${String(y % 100).padStart(2, '0')}/${String(m).padStart(2, '0')}` : String(m).padStart(2, '0'),
      trades: cellTrades,
      netMoney: cellNet,
      state:
        cellTrades === 0
          ? 'no_trade'
          : cellNet > 0
            ? 'profit'
            : 'loss_or_flat',
    });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }

  const activeMonths = monthlyCells.filter((c) => c.trades > 0).length;
  const profitableMonths = monthlyCells.filter((c) => c.state === 'profit').length;
  return {
    maxStagnationDays,
    activeMonths,
    profitableMonths,
    totalMonths: monthlyCells.length,
    profitableMonthsPct: positiveMonthsPct(profitableMonths, activeMonths),
    monthlyCells,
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
      t.setup.nodeName ||
      t.setup.nodeTypeKey ||
      `${t.setup.tfTag}[${t.setup.conciseRole}]`;
    return { key: txt, label: txt };
  }).sort((a, b) => b.netMoney - a.netMoney || b.trades - a.trades);

  const bySwapGeneration = aggregate(evaluatedTrades, (t) => {
    const gen = t.setup.passport?.swapGeneration ?? t.setup.identity?.swapGeneration ?? 0;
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
      t.setup.nodeName ||
      t.setup.nodeTypeKey ||
      `${t.setup.tfTag}:${t.setup.conciseRole}`;
    return { key: txt, label: txt };
  }).sort((a, b) => b.netMoney - a.netMoney || b.trades - a.trades);

  const byAnchorIpTf = aggregate(evaluatedTrades, (t) => {
    let a = t.setup.passport?.anchorIp ?? null;
    if (!a) {
      const id = t.setup.identity;
      if (id?.roles.includes('Origin') || t.setup.originSourceTfTag) {
        a = {
          tfLabel: id?.originRefTfTag || t.setup.originSourceTfTag || t.setup.tfTag,
          isHigh: !t.setup.isBuy,
          price: 0,
          timestampMs: 0,
          relation: 'ORIGIN_AFTER_IP',
        };
      } else if (id?.roles.includes('LS')) {
        a = {
          tfLabel: id.lsRefTfTag || t.setup.tfTag,
          isHigh: t.setup.isBuy,
          price: 0,
          timestampMs: 0,
          relation: 'LS_BEFORE_IP',
        };
      }
    }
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
