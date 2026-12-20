import { EvaluatedMoneyTrade, EquityPoint, weekStartMsUtc } from './analyticsEngine';

export type MonteCarloSamplingMode = 'block_weekly' | 'iid';

export interface MonteCarloStressConfig {
  trades: EvaluatedMoneyTrade[];
  startingBalance: number;
  baseLotSize: number;
  pipValuePerStdLot?: number;
  seed?: number;
  iterations?: number;
  mode?: MonteCarloSamplingMode;
  extraSlippagePips?: number;
  missedTradeProb?: number;
  maxAllowedDdPct?: number;
  lotStep?: number;
  minLot?: number;
  sampleCurveCount?: number;
}

export interface MonteCarloSampleCurve {
  index: number;
  label: string;
  finalBalance: number;
  maxDdPct: number;
  points: EquityPoint[];
}

export interface MonteCarloStressResult {
  status: 'ready' | 'empty';
  iterations: number;
  seed: number;
  mode: MonteCarloSamplingMode;
  baseLotSize: number;
  maxAllowedDdPct: number;
  tradeCount: number;
  p50DdPct: number;
  p50DdMoney: number;
  p95DdPct: number;
  p95DdMoney: number;
  p99DdPct: number;
  p99DdMoney: number;
  p50NetMoney: number;
  p95WorstNetMoney: number;
  riskOfRuinPct: number;
  recommendedSafeLot: number;
  sampleCurves: MonteCarloSampleCurve[];
}

const r1 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 10) / 10;
const r2 = (v: number): number => Math.round((v + (v >= 0 ? 1e-12 : -1e-12)) * 100) / 100;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.floor(q * (sortedAsc.length - 1))));
  return sortedAsc[idx];
}

function emptyEquityPoint(timestampMs: number, balance: number, netMoney = 0, index = 0, hwm = balance): EquityPoint {
  const ddMoney = Math.max(0, hwm - balance);
  const ddPct = hwm > 0 ? r1((ddMoney / hwm) * 100) : 0;
  return {
    index,
    timestampMs,
    balance: r2(balance),
    hwm: r2(hwm),
    ddMoney: r2(ddMoney),
    ddPct,
    floatingEquity: r2(balance),
    equityHwm: r2(hwm),
    equityDdMoney: r2(ddMoney),
    equityDdPct: ddPct,
    tradeMaeMoney: 0,
    tradeMaeR: 0,
    netMoney: r2(netMoney),
    effectiveR: 0,
    concurrentOpen: 0,
    trade: null,
    event: 'exit',
  };
}

/**
 * Deterministic Monte Carlo stress tester for OOS trades.
 * Samples weekly blocks (preserving intra-week clustering) or i.i.d. trades, injects extra slippage
 * and random missed fills, then binary-searches the max 0.01-stepped lot keeping P95 DD <= maxAllowedDdPct.
 */
export function runMonteCarloStressTest(cfg: MonteCarloStressConfig): MonteCarloStressResult {
  const startBal = Math.max(10, cfg.startingBalance || 200);
  const baseLot = Math.max(0.01, cfg.baseLotSize || 0.06);
  const pipVal = Math.max(0.1, cfg.pipValuePerStdLot ?? 10);
  const seed = cfg.seed ?? 42;
  const iterations = Math.max(1, Math.floor(cfg.iterations ?? 1000));
  const mode: MonteCarloSamplingMode = cfg.mode ?? 'block_weekly';
  const extraSlippagePips = Math.max(0, cfg.extraSlippagePips ?? 0.5);
  const missedProb = Math.min(0.95, Math.max(0, cfg.missedTradeProb ?? 0.05));
  const maxAllowedDdPct = Math.min(100, Math.max(0.5, cfg.maxAllowedDdPct ?? 10));
  const lotStep = Math.max(0.001, cfg.lotStep ?? 0.01);
  const minLot = Math.max(lotStep, cfg.minLot ?? 0.01);
  const sampleCurveCount = Math.max(0, Math.min(12, Math.floor(cfg.sampleCurveCount ?? 5)));

  const closed = cfg.trades
    .filter((t) => t.isClosed !== false)
    .sort((a, b) => a.setup.entryTimeMs - b.setup.entryTimeMs);

  if (closed.length === 0) {
    return {
      status: 'empty',
      iterations,
      seed,
      mode,
      baseLotSize: baseLot,
      maxAllowedDdPct,
      tradeCount: 0,
      p50DdPct: 0,
      p50DdMoney: 0,
      p95DdPct: 0,
      p95DdMoney: 0,
      p99DdPct: 0,
      p99DdMoney: 0,
      p50NetMoney: 0,
      p95WorstNetMoney: 0,
      riskOfRuinPct: 0,
      recommendedSafeLot: 0,
      sampleCurves: [],
    };
  }

  // Precompute stressed base-scale net money per trade (including extra slippage per lot)
  const stressedBaseNet = new Float64Array(closed.length);
  for (let i = 0; i < closed.length; i++) {
    const t = closed[i];
    const tradeLot = t.appliedLot && t.appliedLot > 0 ? t.appliedLot : baseLot;
    stressedBaseNet[i] = t.netMoney - extraSlippagePips * pipVal * tradeLot;
  }

  // Group indices into UTC weekly blocks for block_weekly sampling
  const blocks: number[][] = [];
  if (mode === 'block_weekly') {
    const byWeek = new Map<number, number[]>();
    for (let i = 0; i < closed.length; i++) {
      const wk = weekStartMsUtc(closed[i].setup.entryTimeMs);
      let arr = byWeek.get(wk);
      if (!arr) {
        arr = [];
        byWeek.set(wk, arr);
      }
      arr.push(i);
    }
    const keys = [...byWeek.keys()].sort((a, b) => a - b);
    for (const k of keys) blocks.push(byWeek.get(k)!);
  }

  const rng = mulberry32(seed);
  const streams: number[][] = new Array(iterations);

  for (let iter = 0; iter < iterations; iter++) {
    const seq: number[] = [];
    if (mode === 'block_weekly' && blocks.length > 0) {
      for (let b = 0; b < blocks.length; b++) {
        const blk = blocks[Math.floor(rng() * blocks.length)];
        for (let k = 0; k < blk.length; k++) {
          if (missedProb > 0 && rng() < missedProb) continue;
          seq.push(stressedBaseNet[blk[k]]);
        }
      }
    } else {
      for (let i = 0; i < closed.length; i++) {
        const idx = Math.floor(rng() * closed.length);
        if (missedProb > 0 && rng() < missedProb) continue;
        seq.push(stressedBaseNet[idx]);
      }
    }
    streams[iter] = seq;
  }

  const evalScaleStats = (ratio: number) => {
    const ddPcts = new Array<number>(iterations);
    const ddMoneys = new Array<number>(iterations);
    const finalNets = new Array<number>(iterations);
    let ruinCount = 0;

    for (let iter = 0; iter < iterations; iter++) {
      const seq = streams[iter];
      let bal = startBal;
      let hwm = startBal;
      let maxDdMoney = 0;
      let maxDdPct = 0;
      for (let j = 0; j < seq.length; j++) {
        bal += seq[j] * ratio;
        if (bal > hwm) hwm = bal;
        const ddMoney = Math.max(0, hwm - bal);
        if (ddMoney > maxDdMoney) maxDdMoney = ddMoney;
        const ddPct = hwm > 0 ? (ddMoney / hwm) * 100 : 100;
        if (ddPct > maxDdPct) maxDdPct = ddPct;
      }
      ddPcts[iter] = maxDdPct;
      ddMoneys[iter] = maxDdMoney;
      finalNets[iter] = bal - startBal;
      if (maxDdPct > maxAllowedDdPct || bal <= 0) ruinCount++;
    }

    const sortedDdPcts = [...ddPcts].sort((a, b) => a - b);
    const sortedDdMoneys = [...ddMoneys].sort((a, b) => a - b);
    const sortedNets = [...finalNets].sort((a, b) => a - b);

    return {
      ddPcts,
      finalNets,
      p50DdPct: quantile(sortedDdPcts, 0.5),
      p95DdPct: quantile(sortedDdPcts, 0.95),
      p99DdPct: quantile(sortedDdPcts, 0.99),
      p50DdMoney: quantile(sortedDdMoneys, 0.5),
      p95DdMoney: quantile(sortedDdMoneys, 0.95),
      p99DdMoney: quantile(sortedDdMoneys, 0.99),
      p50NetMoney: quantile(sortedNets, 0.5),
      p95WorstNetMoney: quantile(sortedNets, 0.05),
      riskOfRuinPct: (100 * ruinCount) / iterations,
    };
  };

  const baseEval = evalScaleStats(1);

  // Binary search max integer lot steps `k` keeping P95 DD <= maxAllowedDdPct
  const minK = Math.max(1, Math.round(minLot / lotStep));
  let maxRiskMoney = 0;
  for (const t of closed) {
    if (t.riskMoney > maxRiskMoney) maxRiskMoney = t.riskMoney;
  }
  const singleTradeSafeLot =
    maxRiskMoney > 0
      ? (baseLot * (startBal * (maxAllowedDdPct / 100))) / maxRiskMoney
      : baseLot * 2;
  const searchCapLot = Math.max(baseLot * 4, Math.min(10, singleTradeSafeLot * 1.5), minLot * 10);
  const maxK = Math.max(minK, Math.floor(searchCapLot / lotStep));

  let recommendedSafeLot = 0;
  if (baseEval.p95DdPct <= 0) {
    const k = Math.max(minK, Math.min(maxK, Math.floor((singleTradeSafeLot + 1e-9) / lotStep)));
    recommendedSafeLot = r2(k * lotStep);
  } else {
    const minStats = evalScaleStats((minK * lotStep) / baseLot);
    if (minStats.p95DdPct <= maxAllowedDdPct + 1e-9) {
      let lo = minK;
      let hi = maxK;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const st = evalScaleStats((mid * lotStep) / baseLot);
        if (st.p95DdPct <= maxAllowedDdPct + 1e-9) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      recommendedSafeLot = r2(lo * lotStep);
    }
  }

  // Pick representative sample curves spread across quantiles [5%, 25%, 50%, 75%, 95%]
  const rankedIndices = Array.from({ length: iterations }, (_, i) => i).sort(
    (a, b) => baseEval.finalNets[a] - baseEval.finalNets[b]
  );
  const sampleCurves: MonteCarloSampleCurve[] = [];
  const baseStartMs = closed[0].setup.entryTimeMs;
  const baseEndMs = closed[closed.length - 1].exitTimeMs ?? closed[closed.length - 1].setup.entryTimeMs;
  const totalSpanMs = Math.max(60_000, baseEndMs - baseStartMs);
  const quantiles = sampleCurveCount === 5 ? [0.05, 0.25, 0.5, 0.75, 0.95] : Array.from(
    { length: sampleCurveCount },
    (_, i) => (sampleCurveCount > 1 ? i / (sampleCurveCount - 1) : 0.5)
  );
  const labelsFa = ['بدبینانه (۵٪)', 'پایین‌تر از میانه', 'سناریوی میانه', 'بالاتر از میانه', 'خوش‌بینانه (۹۵٪)'];

  for (let c = 0; c < quantiles.length; c++) {
    const iterIdx = rankedIndices[Math.min(iterations - 1, Math.floor(quantiles[c] * (iterations - 1)))];
    const seq = streams[iterIdx];
    const pts: EquityPoint[] = [emptyEquityPoint(baseStartMs, startBal, 0, 0, startBal)];
    let bal = startBal;
    let hwm = startBal;
    let maxDdPct = 0;
    const stepMs = seq.length > 0 ? totalSpanMs / seq.length : totalSpanMs;
    for (let j = 0; j < seq.length; j++) {
      bal += seq[j];
      if (bal > hwm) hwm = bal;
      const dd = Math.max(0, hwm - bal);
      const ddPct = hwm > 0 ? (dd / hwm) * 100 : 100;
      if (ddPct > maxDdPct) maxDdPct = ddPct;
      pts.push(emptyEquityPoint(Math.round(baseStartMs + (j + 1) * stepMs), bal, seq[j], j + 1, hwm));
    }
    sampleCurves.push({
      index: c,
      label: quantiles.length === 5 ? labelsFa[c] : `سناریو #${c + 1}`,
      finalBalance: r2(bal),
      maxDdPct: r1(maxDdPct),
      points: pts,
    });
  }

  return {
    status: 'ready',
    iterations,
    seed,
    mode,
    baseLotSize: baseLot,
    maxAllowedDdPct,
    tradeCount: closed.length,
    p50DdPct: r1(baseEval.p50DdPct),
    p50DdMoney: r2(baseEval.p50DdMoney),
    p95DdPct: r1(baseEval.p95DdPct),
    p95DdMoney: r2(baseEval.p95DdMoney),
    p99DdPct: r1(baseEval.p99DdPct),
    p99DdMoney: r2(baseEval.p99DdMoney),
    p50NetMoney: r2(baseEval.p50NetMoney),
    p95WorstNetMoney: r2(baseEval.p95WorstNetMoney),
    riskOfRuinPct: r1(baseEval.riskOfRuinPct),
    recommendedSafeLot,
    sampleCurves,
  };
}
