import {
  ExitStrategyModel,
  SimulatedTradeSetup,
  STOP_LOSS_MODES_ORDER,
  StopLossMode,
  ZoneFilterRule,
} from '../types';
import { EXIT_STRATEGY_MODELS, resolveEffectiveRForExitModel } from '../engine/exitModelEvaluator';
import { resolveRoomRForSlMode } from '../engine/entryContextEngine';
import {
  computePortfolioSimulation,
  computeStagnationStats,
  DashboardMoneyConfig,
} from './analyticsEngine';
import { formatWholeDollar } from './dashboardFormat';
import { EXIT_MODEL_SHORT_LABELS, NodeGroupingMode, nodeGroupKeyOf, nodeTypeKeyOf } from './nodeTypeTable';
import { weeklyBlockBootstrapCi95 } from './truthAuditEngine';

const DAY_MS = 86_400_000;
const H4_PLUS_TAGS = new Set(['H4', 'D1', 'W1', '4h', '1D', '1W']);
const ALL_UTC_HOURS = Array.from({ length: 24 }, (_, i) => i);

const SL_LABELS_FA: Record<StopLossMode, string> = {
  fixed_pips: 'پیپ ثابت',
  atr_buffer: 'ATR+بافر',
  pure_atr: 'ATR خالص',
  box_percent: 'درصد باکس',
};

export interface DiscoveredContextualSetup {
  id: string;
  zoneKey: string;
  grouping: NodeGroupingMode;
  tfTags: string[];
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
  trendFilter: 'any' | 'aligned_only' | 'no_counter';
  requireLaunchedFromHtf: boolean;
  minRoomToWallR: number;
  forbidSharpSpike: boolean;
  complexity: number;
  trades: number;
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
  activeMonths: number;
  profitableMonths: number;
  maxStagnationDays: number;
  rawBaseline: {
    trades: number;
    profitFactor: number;
    netMoney: number;
  };
  recipeFa: string;
  comparisonFa: string;
  rule: ZoneFilterRule;
}

export interface SetupDiscoveryResult {
  status: 'ready' | 'missing_entry_context';
  setups: DiscoveredContextualSetup[];
  messageFa?: string;
}

export interface DiscoverContextualSetupsParams {
  pool: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  minTimeMs?: number;
  maxTimeMs?: number;
  minHalfTrades?: number;
  maxStagnationDaysCap?: number;
  excludeH4Plus?: boolean;
  includeM1?: boolean;
}

const r2 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 100) / 100;
const r3 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 1000) / 1000;

function buildRecipeFa(c: {
  zoneKey: string;
  trendFilter: 'any' | 'aligned_only' | 'no_counter';
  requireLaunchedFromHtf: boolean;
  minRoomToWallR: number;
  forbidSharpSpike: boolean;
  slMode: StopLossMode;
  exitModel: ExitStrategyModel;
}): string {
  const conds: string[] = [];
  if (c.trendFilter === 'aligned_only') conds.push('روند زندهٔ H1/M15 هم‌جهت است');
  else if (c.trendFilter === 'no_counter') conds.push('برخلاف روند زندهٔ H1/M15 نیست');
  if (c.requireLaunchedFromHtf) conds.push('موج از باکس هم‌جهت تایم بالا برگشته');
  if (c.minRoomToWallR > 0) conds.push(`تا اولین مانع مخالف روبرو حداقل ${c.minRoomToWallR}R فضای باز وجود دارد`);
  if (c.forbidSharpSpike) conds.push('برخورد با اسپایک شدید نباشد');

  const prefix = conds.length > 0 ? `وقتی ${conds.join(' + ')} ⬅️ ` : '';
  const exitLabel = EXIT_MODEL_SHORT_LABELS[c.exitModel] ?? c.exitModel;
  return `${prefix}معامله روی «${c.zoneKey}» با استاپ ${SL_LABELS_FA[c.slMode]} و خروج ${exitLabel}`;
}

export function discoverContextualSetups(
  params: DiscoverContextualSetupsParams
): SetupDiscoveryResult {
  const { pool, moneyCfg, maxStagnationDaysCap } = params;
  const hasAnyContext = pool.some((s) => s.entryContext != null);
  if (!hasAnyContext) {
    return {
      status: 'missing_entry_context',
      setups: [],
      messageFa:
        'این بک‌تست مربوط به نسخهٔ قبلی موتور است و اطلاعات مانع روبرو و روند لحظهٔ ورود را ندارد؛ یک بار بک‌تست جدید بگیرید تا ستاپ‌یاب زمینهٔ بازار فعال شود.',
    };
  }

  const excludeH4Plus = params.excludeH4Plus !== false;
  const allowedTfs = new Set(params.includeM1 ? ['M1', 'M5', 'M15', 'H1'] : ['M5', 'M15', 'H1']);
  const filteredPool = pool.filter((s) => {
    if (!s.entryContext) return false;
    if (excludeH4Plus && (H4_PLUS_TAGS.has(s.tfTag) || H4_PLUS_TAGS.has(s.tf))) return false;
    return allowedTfs.has(s.tfTag);
  });

  if (filteredPool.length === 0) {
    return { status: 'ready', setups: [] };
  }

  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < filteredPool.length; i++) {
    const t = filteredPool[i].entryTimeMs;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  const fromMs = params.minTimeMs && params.minTimeMs > 0 ? params.minTimeMs : lo;
  const toMs = params.maxTimeMs && params.maxTimeMs > 0 ? params.maxTimeMs : hi;
  const spanDays = Math.max(1, (toMs - fromMs) / DAY_MS);
  const midMs = fromMs + (toMs - fromMs) / 2;
  const minHalf =
    params.minHalfTrades ??
    (spanDays >= 180 ? 12 : Math.max(4, Math.round((spanDays / 180) * 12)));

  // Collect candidate zone buckets for 'exact' and 'tf_role_family'
  const buckets = new Map<
    string,
    { zoneKey: string; grouping: NodeGroupingMode; trades: SimulatedTradeSetup[]; tfSet: Set<string> }
  >();
  const groupings: NodeGroupingMode[] = ['exact', 'tf_role_family'];
  for (let i = 0; i < filteredPool.length; i++) {
    const s = filteredPool[i];
    for (let g = 0; g < groupings.length; g++) {
      const grp = groupings[g];
      const zk = grp === 'exact' ? nodeTypeKeyOf(s) : nodeGroupKeyOf(s, 'tf_role_family');
      const bk = `${grp}|${zk}`;
      let cur = buckets.get(bk);
      if (!cur) {
        cur = { zoneKey: zk, grouping: grp, trades: [], tfSet: new Set() };
        buckets.set(bk, cur);
      }
      cur.trades.push(s);
      cur.tfSet.add(s.tfTag);
    }
  }

  const trendOpts: Array<'any' | 'aligned_only' | 'no_counter'> = ['any', 'aligned_only', 'no_counter'];
  const launchOpts = [false, true];
  const roomOpts = [0, 1.5, 2.0, 3.0];
  const spikeOpts = [false, true];
  const exitModels = EXIT_STRATEGY_MODELS.map((m) => m.model);

  const winners: DiscoveredContextualSetup[] = [];

  for (const bucket of buckets.values()) {
    const zTrades = bucket.trades;
    if (zTrades.length < minHalf * 2) continue;

    // Precompute zone baseline & per-trade context flags
    const rawSim = computePortfolioSimulation(
      zTrades,
      { ...moneyCfg, zoneFilter: null, usePerRuleModels: false },
      { kpisOnly: true }
    );
    const rawBaseline = {
      trades: rawSim.kpis.closedTrades,
      profitFactor: rawSim.kpis.profitFactor,
      netMoney: rawSim.kpis.netProfit,
    };

    const m = zTrades.length;
    const isH2 = new Uint8Array(m);
    const alignCode = new Uint8Array(m); // 0=neutral, 1=aligned, 2=counter
    const hasLaunch = new Uint8Array(m);
    const isSpike = new Uint8Array(m);
    for (let i = 0; i < m; i++) {
      const s = zTrades[i];
      const ec = s.entryContext!;
      isH2[i] = s.entryTimeMs >= midMs ? 1 : 0;
      alignCode[i] = ec.trendAlignment === 'aligned' ? 1 : ec.trendAlignment === 'counter' ? 2 : 0;
      hasLaunch[i] = ec.launchedFromHtfTf ? 1 : 0;
      isSpike[i] = ec.approachSpeed === 'sharp_spike' ? 1 : 0;
    }

    interface CandidateHit {
      slMode: StopLossMode;
      exitModel: ExitStrategyModel;
      trendFilter: 'any' | 'aligned_only' | 'no_counter';
      requireLaunchedFromHtf: boolean;
      minRoomToWallR: number;
      forbidSharpSpike: boolean;
      complexity: number;
      h1N: number;
      h2N: number;
      h1MeanR: number;
      h2MeanR: number;
      h1Pf: number;
      h2Pf: number;
      meanR: number;
      subset: SimulatedTradeSetup[];
      rVals: number[];
    }

    const stage1Hits: CandidateHit[] = [];

    for (let smIdx = 0; smIdx < STOP_LOSS_MODES_ORDER.length; smIdx++) {
      const slMode = STOP_LOSS_MODES_ORDER[smIdx];
      const roomArr = new Float64Array(m);
      for (let i = 0; i < m; i++) {
        const rr = resolveRoomRForSlMode(zTrades[i], slMode).roomR;
        roomArr[i] = rr === null ? Number.POSITIVE_INFINITY : rr;
      }

      // Pre-resolve closed R for all 9 exit models under this slMode
      const modelClosed: Uint8Array[] = [];
      const modelR: Float64Array[] = [];
      for (let emIdx = 0; emIdx < exitModels.length; emIdx++) {
        const em = exitModels[emIdx];
        const cArr = new Uint8Array(m);
        const rArr = new Float64Array(m);
        for (let i = 0; i < m; i++) {
          const res = resolveEffectiveRForExitModel(zTrades[i], em, slMode);
          if (res.effectiveIsClosed) {
            cArr[i] = 1;
            rArr[i] = res.effectiveR;
          }
        }
        modelClosed.push(cArr);
        modelR.push(rArr);
      }

      for (const trendFilter of trendOpts) {
        for (const reqLaunch of launchOpts) {
          for (const minRoom of roomOpts) {
            for (const forbidSpike of spikeOpts) {
              // Fast count check before scanning exit models
              const passIdx: number[] = [];
              let h1Raw = 0;
              let h2Raw = 0;
              for (let i = 0; i < m; i++) {
                if (trendFilter === 'aligned_only' && alignCode[i] !== 1) continue;
                if (trendFilter === 'no_counter' && alignCode[i] === 2) continue;
                if (reqLaunch && hasLaunch[i] === 0) continue;
                if (minRoom > 0 && roomArr[i] < minRoom) continue;
                if (forbidSpike && isSpike[i] === 1) continue;
                passIdx.push(i);
                if (isH2[i] === 0) h1Raw++;
                else h2Raw++;
              }
              if (h1Raw < minHalf || h2Raw < minHalf) continue;

              const complexity =
                (trendFilter !== 'any' ? 1 : 0) +
                (reqLaunch ? 1 : 0) +
                (minRoom > 0 ? 1 : 0) +
                (forbidSpike ? 1 : 0);

              for (let emIdx = 0; emIdx < exitModels.length; emIdx++) {
                const cArr = modelClosed[emIdx];
                const rArr = modelR[emIdx];
                let h1N = 0;
                let h2N = 0;
                let h1Sum = 0;
                let h2Sum = 0;
                let h1Gp = 0;
                let h1Gl = 0;
                let h2Gp = 0;
                let h2Gl = 0;

                for (let k = 0; k < passIdx.length; k++) {
                  const idx = passIdx[k];
                  if (cArr[idx] === 0) continue;
                  const r = rArr[idx];
                  if (isH2[idx] === 0) {
                    h1N++;
                    h1Sum += r;
                    if (r >= 0) h1Gp += r;
                    else h1Gl += -r;
                  } else {
                    h2N++;
                    h2Sum += r;
                    if (r >= 0) h2Gp += r;
                    else h2Gl += -r;
                  }
                }
                if (h1N < minHalf || h2N < minHalf) continue;
                const h1MeanR = h1Sum / h1N;
                const h2MeanR = h2Sum / h2N;
                if (h1MeanR <= 0 || h2MeanR <= 0) continue;
                const h1Pf = h1Gl > 0 ? h1Gp / h1Gl : h1Gp > 0 ? 99.9 : 0;
                const h2Pf = h2Gl > 0 ? h2Gp / h2Gl : h2Gp > 0 ? 99.9 : 0;
                if (h1Pf < 1.1 || h2Pf < 1.1) continue;

                const subset: SimulatedTradeSetup[] = [];
                const rVals: number[] = [];
                for (let k = 0; k < passIdx.length; k++) {
                  const idx = passIdx[k];
                  if (cArr[idx] === 0) continue;
                  subset.push(zTrades[idx]);
                  rVals.push(rArr[idx]);
                }

                stage1Hits.push({
                  slMode,
                  exitModel: exitModels[emIdx],
                  trendFilter,
                  requireLaunchedFromHtf: reqLaunch,
                  minRoomToWallR: minRoom,
                  forbidSharpSpike: forbidSpike,
                  complexity,
                  h1N,
                  h2N,
                  h1MeanR: r3(h1MeanR),
                  h2MeanR: r3(h2MeanR),
                  h1Pf: r2(h1Pf),
                  h2Pf: r2(h2Pf),
                  meanR: r3((h1Sum + h2Sum) / (h1N + h2N)),
                  subset,
                  rVals,
                });
              }
            }
          }
        }
      }
    }

    if (stage1Hits.length === 0) continue;

    // Evaluate top Stage-1 hits (prefer highest min-half meanR & PF, plus simplest complexity)
    stage1Hits.sort(
      (a, b) =>
        Math.min(b.h1MeanR, b.h2MeanR) - Math.min(a.h1MeanR, a.h2MeanR) ||
        a.complexity - b.complexity ||
        b.minRoomToWallR - a.minRoomToWallR
    );

    const topToVerify = stage1Hits.slice(0, 24);
    const verified: DiscoveredContextualSetup[] = [];
    const tfList = Array.from(bucket.tfSet);

    for (let h = 0; h < topToVerify.length; h++) {
      const cand = topToVerify[h];
      const sim = computePortfolioSimulation(
        cand.subset,
        {
          ...moneyCfg,
          slModeOverride: cand.slMode,
          exitModel: cand.exitModel,
          zoneFilter: null,
          usePerRuleModels: false,
        },
        { kpisOnly: true, collectTrades: true }
      );
      const stag = computeStagnationStats(sim.evaluatedTrades, fromMs, toMs);
      if (maxStagnationDaysCap && maxStagnationDaysCap > 0 && stag.maxStagnationDays > maxStagnationDaysCap) {
        continue;
      }
      const ci95 = weeklyBlockBootstrapCi95(
        cand.subset.map((s, idx) => ({ entryTimeMs: s.entryTimeMs, rVal: cand.rVals[idx] }))
      );
      if (Number.isFinite(ci95[0]) && ci95[0] <= -0.02) continue;

      const ruleId = `ctx-${bucket.grouping}-${bucket.zoneKey}-${verified.length}`;
      const rule: ZoneFilterRule = {
        id: ruleId,
        label: `${bucket.zoneKey} (زمینهٔ بازار)`,
        allowedTfs: tfList,
        allowedHours: ALL_UTC_HOURS,
        side: 'ALL',
        selectedZoneKeys: [bucket.zoneKey],
        grouping: bucket.grouping,
        slMode: cand.slMode,
        exitModel: cand.exitModel,
        ...(cand.minRoomToWallR > 0 ? { minRoomToWallR: cand.minRoomToWallR } : {}),
        ...(cand.trendFilter !== 'any' ? { trendFilter: cand.trendFilter } : {}),
        ...(cand.requireLaunchedFromHtf ? { requireLaunchedFromHtf: true } : {}),
        ...(cand.forbidSharpSpike ? { forbidSharpSpike: true } : {}),
      };

      const recipeFa = buildRecipeFa({
        zoneKey: bucket.zoneKey,
        trendFilter: cand.trendFilter,
        requireLaunchedFromHtf: cand.requireLaunchedFromHtf,
        minRoomToWallR: cand.minRoomToWallR,
        forbidSharpSpike: cand.forbidSharpSpike,
        slMode: cand.slMode,
        exitModel: cand.exitModel,
      });

      const basePfStr = Number.isFinite(rawBaseline.profitFactor)
        ? rawBaseline.profitFactor.toFixed(2)
        : '∞';
      const newPfStr = Number.isFinite(sim.kpis.profitFactor)
        ? sim.kpis.profitFactor.toFixed(2)
        : '∞';
      const comparisonFa = `بدون این شروط: ${rawBaseline.trades} معامله، ضریب سود ${basePfStr} (${formatWholeDollar(rawBaseline.netMoney, { signed: true })}) ⬅️ با این شروط: ${sim.kpis.closedTrades} معامله، ضریب سود ${newPfStr}، سود خالص ${formatWholeDollar(sim.kpis.netProfit, { signed: true })}، مثبت در ${stag.profitableMonths} از ${stag.activeMonths} ماه!`;

      verified.push({
        id: ruleId,
        zoneKey: bucket.zoneKey,
        grouping: bucket.grouping,
        tfTags: tfList,
        slMode: cand.slMode,
        exitModel: cand.exitModel,
        trendFilter: cand.trendFilter,
        requireLaunchedFromHtf: cand.requireLaunchedFromHtf,
        minRoomToWallR: cand.minRoomToWallR,
        forbidSharpSpike: cand.forbidSharpSpike,
        complexity: cand.complexity,
        trades: sim.kpis.closedTrades,
        h1Trades: cand.h1N,
        h2Trades: cand.h2N,
        h1MeanR: cand.h1MeanR,
        h2MeanR: cand.h2MeanR,
        h1Pf: cand.h1Pf,
        h2Pf: cand.h2Pf,
        meanR: cand.meanR,
        winRate: sim.kpis.winRate,
        profitFactor: sim.kpis.profitFactor,
        netMoney: sim.kpis.netProfit,
        maxDdPct: sim.kpis.maxEquityDdPct,
        ci95,
        activeMonths: stag.activeMonths,
        profitableMonths: stag.profitableMonths,
        maxStagnationDays: stag.maxStagnationDays,
        rawBaseline,
        recipeFa,
        comparisonFa,
        rule,
      });
    }

    if (verified.length === 0) continue;

    // Occam's Razor: pick highest-performing candidate, unless a strictly simpler one achieves >=95% profit & PF
    verified.sort(
      (a, b) =>
        b.netMoney * Math.min(3, b.profitFactor) - a.netMoney * Math.min(3, a.profitFactor) ||
        a.complexity - b.complexity ||
        b.minRoomToWallR - a.minRoomToWallR
    );
    const best = verified[0];
    const simplerEqual = verified.find(
      (v) =>
        v.complexity < best.complexity &&
        v.netMoney >= best.netMoney * 0.95 &&
        v.profitFactor >= best.profitFactor * 0.95
    );
    winners.push(simplerEqual ?? best);
  }

  winners.sort(
    (a, b) =>
      b.netMoney - a.netMoney ||
      b.profitFactor - a.profitFactor ||
      a.complexity - b.complexity
  );

  return {
    status: 'ready',
    setups: winners,
  };
}
