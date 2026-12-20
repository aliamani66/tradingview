import type { SimulatedTradeSetup, SingleSlModeOutcome, StopLossMode } from '../../types';
import type { PatternLabMoneyConfig, PatternLabRiskLimits } from '../../dashboard/patternLab/contracts';
import { addUtcMonthsClamped } from '../../dashboard/patternLab/calendar';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** Local deterministic Mulberry32 PRNG for reproducible test fixtures only. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildSlOutcome(
  mode: StopLossMode,
  entryPrice: number,
  isBuy: boolean,
  entryTimeMs: number,
  riskPips: number,
  standardR: number,
  scaleOutAvgR: number,
  hitTP: number,
  isClosed: boolean,
  durationMs: number
): SingleSlModeOutcome {
  const pipSize = 0.1;
  const riskPrice = riskPips * pipSize;
  const slPrice = isBuy ? entryPrice - riskPrice : entryPrice + riskPrice;
  const exitTimeMs = isClosed ? entryTimeMs + durationMs : 0;
  const exitPrice = isClosed
    ? isBuy
      ? entryPrice + standardR * riskPrice
      : entryPrice - standardR * riskPrice
    : 0;
  return {
    mode,
    slPrice,
    riskPrice,
    riskPips,
    hitTP: isClosed ? hitTP : 0,
    isClosed,
    exitTimeMs,
    exitPrice,
    standardR: isClosed ? standardR : 0,
    scaleOutHitTP: isClosed ? Math.min(6, hitTP) : 0,
    scaleOutAvgR: isClosed ? scaleOutAvgR : 0,
    outcomeLabel: !isClosed ? 'Open_Trade' : hitTP >= 1 ? `Win_1:${hitTP}` : 'Loss_SL',
    maeR: isClosed ? (standardR < 0 ? 1 : 0.25) : 0.15,
    mfeR: isClosed ? Math.max(0.1, standardR + 0.4) : 0.2,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: isClosed ? exitTimeMs : undefined,
    scaleOutMaeR: isClosed ? (scaleOutAvgR < 0 ? 1 : 0.25) : 0.15,
    beOnlyHitTP: isClosed ? Math.min(6, hitTP) : 0,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: isClosed ? exitTimeMs : undefined,
    beOnlyMaeR: isClosed ? (standardR < 0 ? 1 : 0.25) : 0.15,
    tpTimes: isClosed && hitTP >= 1 ? [entryTimeMs + Math.floor(durationMs / 2)] : undefined,
    maeBeforeTp: isClosed && hitTP >= 1 ? [0.25] : undefined,
  };
}

function makeFixtureSetup(params: {
  id: string;
  boxId: string;
  tf: '1m' | '5m' | '15m' | '1h';
  tfTag: 'M1' | 'M5' | 'M15' | 'H1';
  isBuy: boolean;
  entryTimeMs: number;
  nodeTypeKey: string;
  conciseRole: string;
  parentBoxId?: string;
  slOverrides?: Partial<Record<StopLossMode, { standardR: number; scaleOutAvgR: number; hitTP: number; riskPips: number; isClosed?: boolean; durationMs?: number }>>;
  defaultOutcome: { standardR: number; scaleOutAvgR: number; hitTP: number; riskPips: number; isClosed?: boolean; durationMs?: number };
}): SimulatedTradeSetup {
  const entryPrice = 2000;
  const o = params.defaultOutcome;
  const mk = (mode: StopLossMode) => {
    const ov = params.slOverrides?.[mode] ?? o;
    return buildSlOutcome(
      mode,
      entryPrice,
      params.isBuy,
      params.entryTimeMs,
      ov.riskPips,
      ov.standardR,
      ov.scaleOutAvgR,
      ov.hitTP,
      ov.isClosed ?? true,
      ov.durationMs ?? 2 * HOUR
    );
  };
  return {
    id: params.id,
    boxId: params.boxId,
    symbol: 'XAUUSD',
    tf: params.tf,
    tfTag: params.tfTag,
    isBuy: params.isBuy,
    entryPrice,
    entryTimeMs: params.entryTimeMs,
    departureTimeMs: params.entryTimeMs - 30 * 60 * 1000,
    boxTop: 2002,
    boxBottom: 1998,
    boxMid: 2000,
    boxCreatedMs: params.entryTimeMs - HOUR,
    nodeTypeKey: params.nodeTypeKey,
    conciseRole: params.conciseRole,
    passport: {
      boxId: params.boxId,
      tf: params.tf,
      tfTag: params.tfTag,
      swapGeneration: params.conciseRole.includes('Swap') ? 1 : 0,
      parentBoxId: params.parentBoxId,
    },
    slModes: {
      fixed_pips: mk('fixed_pips'),
      atr_buffer: mk('atr_buffer'),
      pure_atr: mk('pure_atr'),
      box_percent: mk('box_percent'),
    },
  } as unknown as SimulatedTradeSetup;
}

export interface SmallPatternLabFixture {
  setups: SimulatedTradeSetup[];
  scenarios: {
    nearPfBelow: { wins: number; lossesAbs: number };
    nearPfPass: { wins: number; lossesAbs: number };
    threeWinConcentration: number[];
    costStressSample: {
      commissionPerLot: number;
      appliedLot: number;
      pipValuePerStdLot: number;
      netMoney: number;
      riskMoney: number;
    };
  };
}

/**
 * Small hand-crafted reference fixture with exact ground-truth scenarios for unit tests.
 * Every call returns fresh objects with zero shared mutable state.
 */
export function buildSmallPatternLabFixture(options: { originMs?: number } = {}): SmallPatternLabFixture {
  const originMs = options.originMs ?? Date.UTC(2025, 0, 6, 8, 0, 0);
  const setups: SimulatedTradeSetup[] = [
    // Stable plateau winner (positive across all 4 SL modes)
    makeFixtureSetup({
      id: 'sm_stable_1',
      boxId: 'bx_origin_h4_1',
      tf: '5m',
      tfTag: 'M5',
      isBuy: true,
      entryTimeMs: originMs + DAY,
      nodeTypeKey: 'M5 ▲ Origin(H4)',
      conciseRole: 'Origin(H4)',
      defaultOutcome: { standardR: 2, scaleOutAvgR: 1.5, hitTP: 2, riskPips: 10 },
    }),
    // Multi-role swap child linked to parent bx_origin_h4_1
    makeFixtureSetup({
      id: 'sm_swap_1',
      boxId: 'bx_swap_1',
      parentBoxId: 'bx_origin_h4_1',
      tf: '5m',
      tfTag: 'M5',
      isBuy: false,
      entryTimeMs: originMs + 2 * DAY,
      nodeTypeKey: 'M5 ▼ Origin(H4)/Swap1[Flag]',
      conciseRole: 'Origin(H4)/Swap1[Flag]',
      defaultOutcome: { standardR: -1, scaleOutAvgR: -1, hitTP: 0, riskPips: 10 },
    }),
    // Single-cell lucky winner (only pure_atr wins, others lose -> must fail plateau)
    makeFixtureSetup({
      id: 'sm_lucky_cell',
      boxId: 'bx_rs_1',
      tf: '15m',
      tfTag: 'M15',
      isBuy: true,
      entryTimeMs: originMs + 3 * DAY,
      nodeTypeKey: 'M15 ▲ RS(H1)',
      conciseRole: 'RS(H1)',
      defaultOutcome: { standardR: -1, scaleOutAvgR: -1, hitTP: 0, riskPips: 12 },
      slOverrides: {
        pure_atr: { standardR: 6, scaleOutAvgR: 3.4, hitTP: 5, riskPips: 10 },
      },
    }),
    // Open trade at boundary
    makeFixtureSetup({
      id: 'sm_open_1',
      boxId: 'bx_dp_open',
      tf: '1h',
      tfTag: 'H1',
      isBuy: true,
      entryTimeMs: originMs + 4 * DAY,
      nodeTypeKey: 'H1 ▲ DP',
      conciseRole: 'DP',
      defaultOutcome: { standardR: 0, scaleOutAvgR: 0, hitTP: 0, riskPips: 15, isClosed: false },
    }),
  ];

  return {
    setups,
    scenarios: {
      nearPfBelow: { wins: 1096, lossesAbs: 1000 },
      nearPfPass: { wins: 1100, lossesAbs: 1000 },
      threeWinConcentration: [50, 40, 30, 10, -20],
      costStressSample: {
        commissionPerLot: 6,
        appliedLot: 0.2,
        pipValuePerStdLot: 10,
        netMoney: 0.15,
        riskMoney: 5,
      },
    },
  };
}

export interface FullSpanPatternLabFixture {
  originMs: number;
  researchEndMs: number;
  setups: SimulatedTradeSetup[];
  familiesPresent: string[];
  witnessIds: {
    stableEdge: string[];
    luckyWinner: string[];
    openTrade: string[];
  };
  moneyConfig: PatternLabMoneyConfig;
  riskLimits: PatternLabRiskLimits;
}

/**
 * Deterministic multi-family fixture spanning >=18 months (>=2 complete anchored OOS steps),
 * with varying weekly mean R, supporting families after holding out one family, neighboring SL/exit tracks,
 * and valid risk caps. Used for end-to-end Pattern Lab acceptance tests (never real DB data).
 */
export function buildFullSpanPatternLabFixture(options: {
  seed?: number;
  originMs?: number;
  months?: number;
} = {}): FullSpanPatternLabFixture {
  const seed = options.seed ?? 7;
  const rng = makeRng(seed);
  const originMs = options.originMs ?? Date.UTC(2024, 0, 1, 8, 0, 0);
  const months = Math.max(18, options.months ?? 19);
  const researchEndMs = addUtcMonthsClamped(originMs, months);

  const setups: SimulatedTradeSetup[] = [];
  const witnessIds = {
    stableEdge: [] as string[],
    luckyWinner: [] as string[],
    openTrade: [] as string[],
  };

  const families = [
    { role: 'Origin(H4)', key: 'M5 ▲ Origin(H4)', family: 'Origin' },
    { role: 'Swap1[Flag]', key: 'M5 ▲ Swap1[Flag]', family: 'Swap' },
    { role: 'LS(H1)', key: 'M5 ▲ LS(H1)', family: 'LS' },
  ];

  // Generate 78 weeks of spaced setups (~18 months + tail) with genuine week-to-week mean variance
  const totalWeeks = Math.floor((researchEndMs - originMs) / WEEK);
  let seq = 0;

  for (let w = 0; w < totalWeeks; w += 1) {
    const weekStart = originMs + w * WEEK + 2 * HOUR;
    const weeklyMood = (w % 4 === 0 ? -0.3 : 0.45) + (rng() - 0.5) * 0.4;

    for (let fIdx = 0; fIdx < families.length; fIdx += 1) {
      const fam = families[fIdx];
      seq += 1;
      const entryTimeMs = weekStart + fIdx * DAY + Math.floor(rng() * 6) * HOUR;
      if (entryTimeMs >= researchEndMs - 3 * HOUR) continue;

      // Positive stable edge across all 4 SL modes for Origin/Swap/LS with natural wins & losses
      const isWin = rng() < Math.min(0.85, Math.max(0.25, 0.56 + weeklyMood * 0.25));
      const baseR = isWin ? (rng() < 0.4 ? 3 : 2) : -1;
      const scaleR = isWin ? (baseR >= 3 ? 2.0 : 1.35) : -1;
      const id = `full_stable_${seq}`;
      witnessIds.stableEdge.push(id);
      setups.push(
        makeFixtureSetup({
          id,
          boxId: `bx_${fam.family}_${w}`,
          tf: '5m',
          tfTag: 'M5',
          isBuy: w % 2 === 0,
          entryTimeMs,
          nodeTypeKey: fam.key,
          conciseRole: fam.role,
          defaultOutcome: {
            standardR: baseR,
            scaleOutAvgR: scaleR,
            hitTP: isWin ? baseR : 0,
            riskPips: 10,
            durationMs: 2 * HOUR,
          },
        })
      );
    }

    // Occasional lucky single-cell RS spike (fragile under plateau check)
    if (w % 3 === 0) {
      seq += 1;
      const entryTimeMs = weekStart + 3 * DAY + 4 * HOUR;
      if (entryTimeMs < researchEndMs - 3 * HOUR) {
        const id = `full_lucky_${seq}`;
        witnessIds.luckyWinner.push(id);
        setups.push(
          makeFixtureSetup({
            id,
            boxId: `bx_RS_${w}`,
            tf: '15m',
            tfTag: 'M15',
            isBuy: false,
            entryTimeMs,
            nodeTypeKey: 'M15 ▼ RS(H1)',
            conciseRole: 'RS(H1)',
            defaultOutcome: { standardR: -1, scaleOutAvgR: -1, hitTP: 0, riskPips: 12 },
            slOverrides: {
              pure_atr: { standardR: 6, scaleOutAvgR: 3.1, hitTP: 5, riskPips: 10 },
            },
          })
        );
      }
    }
  }

  // One open trade near the end of research span
  const openId = 'full_open_tail';
  witnessIds.openTrade.push(openId);
  setups.push(
    makeFixtureSetup({
      id: openId,
      boxId: 'bx_open_tail',
      tf: '1h',
      tfTag: 'H1',
      isBuy: true,
      entryTimeMs: researchEndMs - HOUR,
      nodeTypeKey: 'H1 ▲ DP',
      conciseRole: 'DP',
      defaultOutcome: { standardR: 0, scaleOutAvgR: 0, hitTP: 0, riskPips: 15, isClosed: false },
    })
  );

  return {
    originMs,
    researchEndMs,
    setups,
    familiesPresent: ['Origin', 'Swap', 'LS', 'RS', 'DP'],
    witnessIds,
    moneyConfig: {
      startingBalance: 1000,
      lotSize: 0.06,
      sizingMode: 'fixed_lot',
      riskPerTradeUsd: 10,
      pipValuePerStdLot: 10,
      commissionPerLot: 6,
      swapBuyPerLotPerNight: 0,
      swapSellPerLotPerNight: 0,
      minStopPips: 0,
    },
    riskLimits: {
      maxOpenRisk: { unit: 'pct', value: 5 },
      maxEquityDrawdown: { unit: 'pct', value: 20 },
    },
  };
}
