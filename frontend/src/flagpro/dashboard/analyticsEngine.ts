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
} from '../types';

export type ExitStrategyModel =
  | 'scale_out_be'
  | 'fixed_1r'
  | 'fixed_2r'
  | 'fixed_3r'
  | 'fixed_4r';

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
  outcomeLabel: string;
}

export interface EquityPoint {
  index: number;
  timestampMs: number;
  balance: number;
  hwm: number;
  ddMoney: number;
  ddPct: number;
  netMoney: number;
  effectiveR: number;
  concurrentOpen: number;
  trade: EvaluatedMoneyTrade | null;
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
  totalTrades: number;
  wins: number;
  losses: number;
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
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  tp1Hits: number;
  tp2Hits: number;
  tp3Hits: number;
  tp4Hits: number;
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
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  netR: number;
  netMoney: number;
  profitFactor: number;
}

function resolveEffectiveRForExitModel(
  setup: SimulatedTradeSetup,
  exitModel: ExitStrategyModel,
  slMode: StopLossMode
): { effectiveR: number; hitTP: number; riskPips: number; outcomeLabel: string } {
  const modeRes = setup.slModes?.[slMode];
  const hitTP = modeRes ? modeRes.hitTP : setup.hitTP;
  const isClosed = modeRes ? modeRes.isClosed : setup.isClosed;
  const scaleAvgR = modeRes ? modeRes.scaleOutAvgR : setup.scaleOutAvgR;
  const scaleHit = modeRes ? modeRes.scaleOutHitTP : setup.hitTP;
  const riskPips = modeRes ? modeRes.riskPips : setup.riskPips;
  const outcomeLabel = modeRes ? modeRes.outcomeLabel : hitTP > 0 ? `Win_1:${hitTP}` : 'Loss_SL';

  if (exitModel === 'scale_out_be') {
    return {
      effectiveR: scaleAvgR,
      hitTP: scaleHit,
      riskPips,
      outcomeLabel,
    };
  }

  const targetLevel =
    exitModel === 'fixed_1r'
      ? 1
      : exitModel === 'fixed_2r'
      ? 2
      : exitModel === 'fixed_3r'
      ? 3
      : 4;

  if (hitTP >= targetLevel) {
    return {
      effectiveR: targetLevel,
      hitTP,
      riskPips,
      outcomeLabel: `Win_1:${targetLevel}`,
    };
  }
  if (isClosed) {
    return {
      effectiveR: -1,
      hitTP,
      riskPips,
      outcomeLabel: 'Loss_SL',
    };
  }
  return {
    effectiveR: 0,
    hitTP,
    riskPips,
    outcomeLabel: 'Open_Trade',
  };
}

export function computePortfolioSimulation(
  rawSetups: SimulatedTradeSetup[],
  cfg: DashboardMoneyConfig
): {
  kpis: PortfolioKpis;
  curve: EquityPoint[];
  evaluatedTrades: EvaluatedMoneyTrade[];
} {
  const sorted = [...rawSetups].sort((a, b) => a.entryTimeMs - b.entryTimeMs);
  const startBal = Math.max(10, cfg.startingBalance || 100);
  const lot = Math.max(0.01, cfg.lotSize || 0.04);
  const pipVal = Math.max(0.1, cfg.pipValuePerStdLot || 10);
  const commPerTrade = Math.max(0, (cfg.commissionPerLot || 0) * lot);

  let balance = startBal;
  let hwm = startBal;
  let maxDdMoney = 0;
  let maxDdPct = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let totalNetR = 0;
  let curLossStreak = 0;
  let maxConsecLosses = 0;
  let curWinStreak = 0;
  let maxConsecWins = 0;
  let sumConcurrent = 0;
  let maxConcurrent = 0;

  const curve: EquityPoint[] = [
    {
      index: 0,
      timestampMs: sorted[0]?.entryTimeMs ?? Date.now(),
      balance: startBal,
      hwm: startBal,
      ddMoney: 0,
      ddPct: 0,
      netMoney: 0,
      effectiveR: 0,
      concurrentOpen: 0,
      trade: null,
    },
  ];

  const evaluatedTrades: EvaluatedMoneyTrade[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const chosenSlMode = cfg.slModeOverride ?? (Object.keys(s.slModes || {})[1] as StopLossMode) ?? 'atr_buffer';
    const resolved = resolveEffectiveRForExitModel(
      s,
      cfg.exitModel,
      s.slModes?.[chosenSlMode] ? chosenSlMode : 'atr_buffer'
    );

    // Risk money clamped reasonably so micro-lot simulations mirror MT5 0.04 lot realistic P/L
    const safeRiskPips = Math.max(1.5, Math.min(60, resolved.riskPips || s.riskPips || 5));
    const riskMoney = safeRiskPips * pipVal * lot;
    const grossMoney = resolved.effectiveR * riskMoney;
    const netMoney = Number((grossMoney - commPerTrade).toFixed(2));

    const isWin = netMoney > 0 || resolved.effectiveR > 0;
    if (netMoney >= 0) {
      grossProfit += netMoney;
    } else {
      grossLoss += Math.abs(netMoney);
    }

    if (resolved.effectiveR > 0) {
      wins++;
      curWinStreak++;
      curLossStreak = 0;
      if (curWinStreak > maxConsecWins) maxConsecWins = curWinStreak;
    } else if (resolved.effectiveR < 0) {
      losses++;
      curLossStreak++;
      curWinStreak = 0;
      if (curLossStreak > maxConsecLosses) maxConsecLosses = curLossStreak;
    }

    totalNetR += resolved.effectiveR;
    balance = Number((balance + netMoney).toFixed(2));
    if (balance > hwm) hwm = balance;

    const ddMoney = Number(Math.max(0, hwm - balance).toFixed(2));
    const ddPct = hwm > 0 ? Number(((ddMoney / hwm) * 100).toFixed(1)) : 0;
    if (ddMoney > maxDdMoney) maxDdMoney = ddMoney;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    // Count concurrent open trades at `s.entryTimeMs`
    let concurrent = 1;
    for (let j = 0; j < i; j++) {
      const prev = sorted[j];
      const prevEnd =
        prev.exitTimeMs > prev.entryTimeMs
          ? prev.exitTimeMs
          : Number.MAX_SAFE_INTEGER;
      if (prev.entryTimeMs <= s.entryTimeMs && prevEnd > s.entryTimeMs) {
        concurrent++;
      }
    }
    sumConcurrent += concurrent;
    if (concurrent > maxConcurrent) maxConcurrent = concurrent;

    const evTrade: EvaluatedMoneyTrade = {
      setup: s,
      effectiveR: Number(resolved.effectiveR.toFixed(2)),
      riskPips: safeRiskPips,
      riskMoney: Number(riskMoney.toFixed(2)),
      grossMoney: Number(grossMoney.toFixed(2)),
      commissionMoney: Number(commPerTrade.toFixed(2)),
      netMoney,
      isWin,
      hitTP: resolved.hitTP,
      outcomeLabel: resolved.outcomeLabel,
    };
    evaluatedTrades.push(evTrade);

    curve.push({
      index: i + 1,
      timestampMs: s.entryTimeMs,
      balance,
      hwm,
      ddMoney,
      ddPct,
      netMoney,
      effectiveR: evTrade.effectiveR,
      concurrentOpen: concurrent,
      trade: evTrade,
    });
  }

  const totalTrades = evaluatedTrades.length;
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
      peakBalance: hwm,
      netProfit,
      netProfitPct,
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      profitFactor,
      maxDdMoney,
      maxDdPct,
      totalTrades,
      wins,
      losses,
      winRate,
      avgTradeMoney:
        totalTrades > 0 ? Number((netProfit / totalTrades).toFixed(2)) : 0,
      avgTradeR:
        totalTrades > 0 ? Number((totalNetR / totalTrades).toFixed(2)) : 0,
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
    const key = `${t.setup.tfTag} | ${t.setup.conciseRole}`;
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
    let netR = 0;
    let netMoney = 0;
    let gp = 0;
    let gl = 0;
    let eq = 0;
    let peak = 0;
    let maxDd = 0;

    for (const it of grp.items) {
      if (it.effectiveR > 0) wins++;
      else if (it.effectiveR < 0) losses++;
      if (it.hitTP >= 1) tp1++;
      if (it.hitTP >= 2) tp2++;
      if (it.hitTP >= 3) tp3++;
      if (it.hitTP >= 4) tp4++;
      netR += it.effectiveR;
      netMoney += it.netMoney;
      if (it.netMoney >= 0) gp += it.netMoney;
      else gl += Math.abs(it.netMoney);
      eq += it.netMoney;
      if (eq > peak) peak = eq;
      if (peak - eq > maxDd) maxDd = peak - eq;
    }

    const total = grp.items.length;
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
      wins,
      losses,
      winRate,
      tp1Hits: tp1,
      tp2Hits: tp2,
      tp3Hits: tp3,
      tp4Hits: tp4,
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

  return STOP_LOSS_MODES_ORDER.map((mode) => {
    const sim = computePortfolioSimulation(setups, {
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
  kpis: PortfolioKpis;
}> {
  const models: Array<{ model: ExitStrategyModel; title: string }> = [
    {
      model: 'scale_out_be',
      title: '💎 خروج پلکانی ۴ پله (TP1..TP4 + ریسک‌فری خودکار)',
    },
    { model: 'fixed_1r', title: '🎯 خروج یکجا روی TP1 (نسبت 1:1)' },
    { model: 'fixed_2r', title: '🎯 خروج یکجا روی TP2 (نسبت 1:2)' },
    { model: 'fixed_3r', title: '🎯 خروج یکجا روی TP3 (نسبت 1:3)' },
    { model: 'fixed_4r', title: '🎯 خروج یکجا روی TP4 (نسبت 1:4)' },
  ];

  return models.map((m) => ({
    model: m.model,
    title: m.title,
    kpis: computePortfolioSimulation(setups, {
      ...baseCfg,
      exitModel: m.model,
    }).kpis,
  }));
}

export function buildAntiSlFilterAudit(
  allEvaluatedSetups: SimulatedTradeSetup[],
  cfg: DashboardMoneyConfig
): FilterAuditRow[] {
  const sim = computePortfolioSimulation(allEvaluatedSetups, cfg);
  const trades = sim.evaluatedTrades;

  const defs: Array<{
    id: string;
    title: string;
    predicate: (t: EvaluatedMoneyTrade) => boolean;
  }> = [
    {
      id: 'night',
      title: '🌙 فیلتر ساعات شبانه و اسپرد رول‌اور (۲۲:۰۰ تا ۰۴:۰۰)',
      predicate: (t) => isNightSessionHour(t.setup.entryTimeMs),
    },
    {
      id: 'pre_london',
      title: '⏰ فیلتر ساعت ۰۷:۰۰ هانت نقدینگی قبل از لندن',
      predicate: (t) => isPreLondonHour(t.setup.entryTimeMs),
    },
    {
      id: 'toxic',
      title: '⚠️ فیلتر زنجیره‌های فرسایشی سمی (Toxic Chains)',
      predicate: (t) => isToxicPattern(t.setup.roleTag),
    },
    {
      id: 'single_ls',
      title: '🔍 فیلتر باکس‌های منفرد LS بدون تاییدیه تلاقی',
      predicate: (t) =>
        isSingleLSPattern(canonicalizeRoleForFilter(t.setup.roleTag)),
    },
    {
      id: 'pure_flag',
      title: '🚩 فیلتر فلگ‌های ساده بدون تلاقی (Flag-BU / Flag-BE)',
      predicate: (t) =>
        isPureNoiseFlag(canonicalizeRoleForFilter(t.setup.roleTag)),
    },
    {
      id: 'friction',
      title: '💰 فیلتر عدم تناسب ریسک کوچک (< 2.2 پیپ) با کمیسیون بروکر',
      predicate: (t) => t.riskPips < 2.2,
    },
  ];

  return defs.map((d) => {
    const caught = trades.filter(d.predicate);
    const savedStops = caught.filter((t) => t.effectiveR < 0).length;
    const missedWins = caught.filter((t) => t.effectiveR > 0).length;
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
      for (const it of grp.list) {
        if (it.effectiveR > 0) wins++;
        else if (it.effectiveR < 0) losses++;
        netR += it.effectiveR;
        netMoney += it.netMoney;
        if (it.netMoney >= 0) gp += it.netMoney;
        else gl += Math.abs(it.netMoney);
      }
      const closed = wins + losses;
      out.push({
        periodKey,
        label: grp.label,
        trades: grp.list.length,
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
    const d = new Date(t.setup.entryTimeMs);
    const day = d.getUTCDay() || 7;
    const monday = new Date(d.getTime() - (day - 1) * 86_400_000);
    const ymd = monday.toISOString().slice(0, 10);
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
      for (const it of grp.list) {
        if (it.effectiveR > 0) wins++;
        else if (it.effectiveR < 0) losses++;
        netR += it.effectiveR;
        netMoney += it.netMoney;
        if (it.netMoney >= 0) gp += it.netMoney;
        else gl += Math.abs(it.netMoney);
      }
      const closed = wins + losses;
      out.push({
        periodKey,
        label: grp.label,
        trades: grp.list.length,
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
