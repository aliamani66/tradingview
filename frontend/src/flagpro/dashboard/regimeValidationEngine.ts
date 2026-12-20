import { EvaluatedMoneyTrade } from './analyticsEngine';

export type VolatilityRegimeId = 'low_vol' | 'mid_vol' | 'high_vol';
export type RegimeOverallVerdict = 'all_weather' | 'regime_vulnerable' | 'insufficient_sample';

export interface RegimeBucketRow {
  id: string;
  labelFa: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  netMoney: number;
  avgR: number;
  lowSample: boolean;
  isWeak: boolean;
}

export interface MarketRegimeAnalysisResult {
  status: 'ready' | 'insufficient_data';
  verdict: RegimeOverallVerdict;
  totalClosedTrades: number;
  hasEntryContext: boolean;
  directionRegimes: RegimeBucketRow[];
  volatilityRegimes: RegimeBucketRow[];
  alignmentRegimes: RegimeBucketRow[];
  weakRegimeLabels: string[];
  /** Strictly causal pre-entry volatility regime assignment keyed by `trade.setup.id`. */
  causalVolatilityByTradeId: Map<string, VolatilityRegimeId>;
  summaryFa: string;
}

const r1 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 10) / 10;
const r2 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 100) / 100;

interface MutableAccum {
  id: string;
  labelFa: string;
  trades: number;
  wins: number;
  losses: number;
  grossWin: number;
  grossLoss: number;
  netMoney: number;
  sumR: number;
}

function insertSorted(arr: number[], val: number): void {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < val) lo = mid + 1;
    else hi = mid;
  }
  arr.splice(lo, 0, val);
}

function buildRows(
  defs: ReadonlyArray<{ id: string; labelFa: string }>,
  accMap: Map<string, MutableAccum>,
  minRegimeTrades: number
): RegimeBucketRow[] {
  return defs.map((d) => {
    const a = accMap.get(d.id);
    if (!a || a.trades === 0) {
      return {
        id: d.id,
        labelFa: d.labelFa,
        trades: 0,
        wins: 0,
        losses: 0,
        winRate: 0,
        profitFactor: 0,
        netMoney: 0,
        avgR: 0,
        lowSample: true,
        isWeak: false,
      };
    }
    const decided = a.wins + a.losses;
    const pf = a.grossLoss > 0 ? a.grossWin / a.grossLoss : a.grossWin > 0 ? 99.9 : 0;
    const lowSample = a.trades < minRegimeTrades;
    const isWeak = !lowSample && (a.netMoney < 0 || pf < 1.0);
    return {
      id: d.id,
      labelFa: d.labelFa,
      trades: a.trades,
      wins: a.wins,
      losses: a.losses,
      winRate: decided > 0 ? r1((100 * a.wins) / decided) : 0,
      profitFactor: r2(pf),
      netMoney: r2(a.netMoney),
      avgR: r2(a.sumR / a.trades),
      lowSample,
      isWeak,
    };
  });
}

const DIRECTION_DEFS = [
  { id: 'up', labelFa: 'روند صعودی H1' },
  { id: 'down', labelFa: 'روند نزولی H1' },
  { id: 'range', labelFa: 'بازار رنج و خنثی H1' },
] as const;

const VOLATILITY_DEFS = [
  { id: 'low_vol', labelFa: 'نوسان کم (آرام)' },
  { id: 'mid_vol', labelFa: 'نوسان متعادل' },
  { id: 'high_vol', labelFa: 'نوسان بالا (پرشتاب)' },
] as const;

const ALIGNMENT_DEFS = [
  { id: 'aligned', labelFa: 'هم‌جهت با موج' },
  { id: 'counter', labelFa: 'خلاف موج' },
  { id: 'neutral', labelFa: 'خنثی / بدون موج غالب' },
] as const;

/**
 * Splits closed OOS trades across H1 trend direction, strictly causal pre-entry volatility terciles
 * (percentiles computed ONLY from trades entered strictly before `trade.setup.entryTimeMs`), and
 * wave alignment to diagnose whether the strategy is all-weather or vulnerable in specific regimes.
 */
export function analyzeMarketRegimePerformance(params: {
  trades: EvaluatedMoneyTrade[];
  minRegimeTrades?: number;
  minTotalTrades?: number;
}): MarketRegimeAnalysisResult {
  const minRegimeTrades = Math.max(2, params.minRegimeTrades ?? 5);
  const minTotalTrades = Math.max(minRegimeTrades, params.minTotalTrades ?? 8);

  const closed = params.trades
    .filter((t) => t.isClosed !== false)
    .sort((a, b) => a.setup.entryTimeMs - b.setup.entryTimeMs);

  const causalVolatilityByTradeId = new Map<string, VolatilityRegimeId>();
  const dirAcc = new Map<string, MutableAccum>();
  const volAcc = new Map<string, MutableAccum>();
  const alignAcc = new Map<string, MutableAccum>();

  const bump = (
    map: Map<string, MutableAccum>,
    id: string,
    labelFa: string,
    t: EvaluatedMoneyTrade
  ) => {
    let a = map.get(id);
    if (!a) {
      a = { id, labelFa, trades: 0, wins: 0, losses: 0, grossWin: 0, grossLoss: 0, netMoney: 0, sumR: 0 };
      map.set(id, a);
    }
    a.trades++;
    a.netMoney += t.netMoney;
    a.sumR += t.effectiveR;
    if (t.isWin) {
      a.wins++;
      a.grossWin += Math.max(0, t.grossMoney);
    } else if (t.netMoney < 0) {
      a.losses++;
      a.grossLoss += Math.abs(t.grossMoney);
    }
  };

  if (closed.length === 0) {
    return {
      status: 'insufficient_data',
      verdict: 'insufficient_sample',
      totalClosedTrades: 0,
      hasEntryContext: false,
      directionRegimes: buildRows(DIRECTION_DEFS, dirAcc, minRegimeTrades),
      volatilityRegimes: buildRows(VOLATILITY_DEFS, volAcc, minRegimeTrades),
      alignmentRegimes: buildRows(ALIGNMENT_DEFS, alignAcc, minRegimeTrades),
      weakRegimeLabels: [],
      causalVolatilityByTradeId,
      summaryFa: 'معاملهٔ بسته‌شده‌ای برای تفکیک رژیم‌های بازار وجود ندارد.',
    };
  }

  let hasEntryContext = false;
  // Strictly causal prefix sorted riskPips from trades with entryTimeMs strictly < current timestamp
  const priorRiskPipsSorted: number[] = [];
  let pendingTimestamp = closed[0].setup.entryTimeMs;
  const pendingRiskPips: number[] = [];

  for (let i = 0; i < closed.length; i++) {
    const t = closed[i];
    const ts = t.setup.entryTimeMs;
    if (ts > pendingTimestamp && pendingRiskPips.length > 0) {
      for (let j = 0; j < pendingRiskPips.length; j++) {
        insertSorted(priorRiskPipsSorted, pendingRiskPips[j]);
      }
      pendingRiskPips.length = 0;
      pendingTimestamp = ts;
    }

    const tradeRisk = t.riskPips || t.setup.riskPips || 0;
    let volId: VolatilityRegimeId = 'mid_vol';
    if (priorRiskPipsSorted.length >= 3) {
      const q33 = priorRiskPipsSorted[Math.floor((priorRiskPipsSorted.length - 1) * 0.33)];
      const q67 = priorRiskPipsSorted[Math.floor((priorRiskPipsSorted.length - 1) * 0.67)];
      if (tradeRisk <= q33) volId = 'low_vol';
      else if (tradeRisk <= q67) volId = 'mid_vol';
      else volId = 'high_vol';
    }
    causalVolatilityByTradeId.set(t.setup.id, volId);
    const volDef = VOLATILITY_DEFS.find((d) => d.id === volId)!;
    bump(volAcc, volId, volDef.labelFa, t);

    if (tradeRisk > 0) pendingRiskPips.push(tradeRisk);

    const ctx = t.setup.entryContext;
    if (ctx) hasEntryContext = true;
    const h1 = ctx?.h1Trend ?? 'range';
    const dirDef = DIRECTION_DEFS.find((d) => d.id === h1) ?? DIRECTION_DEFS[2];
    bump(dirAcc, dirDef.id, dirDef.labelFa, t);

    const align = ctx?.trendAlignment ?? 'neutral';
    const alignDef = ALIGNMENT_DEFS.find((d) => d.id === align) ?? ALIGNMENT_DEFS[2];
    bump(alignAcc, alignDef.id, alignDef.labelFa, t);
  }

  const directionRegimes = buildRows(DIRECTION_DEFS, dirAcc, minRegimeTrades);
  const volatilityRegimes = buildRows(VOLATILITY_DEFS, volAcc, minRegimeTrades);
  const alignmentRegimes = buildRows(ALIGNMENT_DEFS, alignAcc, minRegimeTrades);

  const allRows = [...directionRegimes, ...volatilityRegimes, ...alignmentRegimes];
  const weakRegimeLabels = Array.from(new Set(allRows.filter((r) => r.isWeak).map((r) => r.labelFa)));
  const sufficientDir = directionRegimes.filter((r) => !r.lowSample).length;
  const sufficientVol = volatilityRegimes.filter((r) => !r.lowSample).length;
  const sufficientTotal = allRows.filter((r) => !r.lowSample).length;

  let verdict: RegimeOverallVerdict;
  if (closed.length < minTotalTrades || sufficientTotal < 2 || (sufficientDir < 2 && sufficientVol < 2)) {
    verdict = weakRegimeLabels.length > 0 ? 'regime_vulnerable' : 'insufficient_sample';
  } else if (weakRegimeLabels.length > 0) {
    verdict = 'regime_vulnerable';
  } else {
    verdict = 'all_weather';
  }

  const summaryFa =
    verdict === 'all_weather'
      ? 'عملکرد پایدار و سودده در تمامی رژیم‌های روند، رنج و نوسان دارای نمونهٔ کافی (چهارفصل).'
      : verdict === 'regime_vulnerable'
      ? `آسیب‌پذیر در رژیم: ${weakRegimeLabels.join('، ') || 'افت در برخی شرایط بازار'}.`
      : 'حجم نمونهٔ معاملات بسته‌شده برای قضاوت قطعی در همهٔ رژیم‌ها هنوز کافی نیست.';

  return {
    status: closed.length >= minTotalTrades ? 'ready' : 'insufficient_data',
    verdict,
    totalClosedTrades: closed.length,
    hasEntryContext,
    directionRegimes,
    volatilityRegimes,
    alignmentRegimes,
    weakRegimeLabels,
    causalVolatilityByTradeId,
    summaryFa,
  };
}
