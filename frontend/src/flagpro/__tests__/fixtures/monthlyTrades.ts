import type { DashboardMoneyConfig } from '../../dashboard/analyticsEngine';
import { STOP_LOSS_MODES_ORDER, type SimulatedTradeSetup, type SingleSlModeOutcome, type StopLossMode } from '../../types';

export const MONEY_CFG: DashboardMoneyConfig = {
  startingBalance: 1000,
  lotSize: 0.06,
  pipValuePerStdLot: 10,
  commissionPerLot: 0,
  exitModel: 'scale_out_be',
  slModeOverride: 'atr_buffer',
};

export function makeOutcome(
  mode: StopLossMode,
  hitTP: number,
  entryTimeMs: number,
  exitTimeMs: number,
  isClosed = true
): SingleSlModeOutcome {
  const tpR = hitTP === 0 ? -1 : [1, 2, 3, 4, 6, 10][hitTP - 1] ?? 0;
  return {
    mode,
    slPrice: 1998,
    riskPrice: 2,
    riskPips: 20,
    hitTP,
    isClosed,
    exitTimeMs,
    exitPrice: hitTP === 0 ? 1998 : 2000 + tpR * 2,
    standardR: tpR,
    scaleOutHitTP: hitTP,
    scaleOutAvgR: tpR > 0 ? Math.min(tpR, 4.33) : -1,
    scaleOutClosed: isClosed,
    scaleOutExitTimeMs: exitTimeMs,
    beOnlyHitTP: hitTP,
    beOnlyClosed: isClosed,
    beOnlyExitTimeMs: exitTimeMs,
    outcomeLabel: hitTP === 0 ? 'Loss_SL' : `Win_1:${tpR}`,
    tpTimes: [1, 2, 3, 4, 5, 6].map((lvl) => (lvl <= hitTP ? exitTimeMs : 0)),
    maeR: hitTP === 0 ? 1 : 0.25,
    mfeR: hitTP === 0 ? 0.3 : tpR,
  };
}

export function makeTrade(params: {
  id: string;
  entryTimeMs: number;
  tfTag?: string;
  nodeTypeKey: string;
  conciseRole: string;
  hitTPByMode: Record<StopLossMode, number>;
  exitTimeMsByMode?: Partial<Record<StopLossMode, number>>;
  isBuy?: boolean;
  parents?: Array<{ tf: '1h' | '4h' | '15m'; tfTag: string; role: string; aligned: boolean }>;
  wallDistPrice?: number | null;
  scaleOutExitMs?: number;
  fixedExitMs?: number;
}): SimulatedTradeSetup {
  const isBuy = params.isBuy ?? true;
  const tfTag = params.tfTag ?? 'M5';
  const defaultExit = params.entryTimeMs + 3_600_000;
  const slModes = {} as Record<StopLossMode, SingleSlModeOutcome>;
  for (const mode of STOP_LOSS_MODES_ORDER) {
    const exitMs = params.exitTimeMsByMode?.[mode] ?? params.fixedExitMs ?? defaultExit;
    const out = makeOutcome(mode, params.hitTPByMode[mode], params.entryTimeMs, exitMs, true);
    if (params.scaleOutExitMs !== undefined) {
      out.scaleOutExitTimeMs = params.scaleOutExitMs;
      out.beOnlyExitTimeMs = params.scaleOutExitMs;
    }
    slModes[mode] = out;
  }
  const primary = slModes.atr_buffer;
  return {
    id: params.id,
    boxId: `box_${params.id}`,
    tf: tfTag === 'M1' ? '1m' : tfTag === 'M15' ? '15m' : tfTag === 'H1' ? '1h' : '5m',
    tfTag,
    isBuy,
    direction: isBuy ? 'BUY' : 'SELL',
    nodeTypeKey: params.nodeTypeKey,
    conciseRole: params.conciseRole,
    entryTimeMs: params.entryTimeMs,
    entryPrice: 2000,
    slPrice: 1998,
    risk: 2,
    riskPips: 20,
    hitTP: primary.hitTP,
    isClosed: true,
    exitTimeMs: primary.exitTimeMs,
    exitPrice: primary.exitPrice,
    realizedR: primary.standardR,
    scaleOutAvgR: primary.scaleOutAvgR,
    tp1TimeMs: primary.tpTimes?.[0] ?? 0,
    tp2TimeMs: primary.tpTimes?.[1] ?? 0,
    tp3TimeMs: primary.tpTimes?.[2] ?? 0,
    tp4TimeMs: primary.tpTimes?.[3] ?? 0,
    tp5TimeMs: primary.tpTimes?.[4] ?? 0,
    tp6TimeMs: primary.tpTimes?.[5] ?? 0,
    slModes,
    passport: {
      fractalParents: params.parents ?? [],
      causalChainNodes: [],
    },
    ...(params.wallDistPrice !== undefined
      ? {
          entryContext: {
            h1Trend: 'up',
            m15Trend: 'up',
            trendAlignment: 'aligned',
            approachSpeed: 'normal',
            wallDistPrice: params.wallDistPrice,
            roomR: params.wallDistPrice === null ? null : params.wallDistPrice / 2,
            roomBucket: 'open_3r_plus',
            launchedFromHtfTf: null,
            launchedFromHtfRole: null,
            summaryFa: '',
          },
        }
      : {}),
  } as unknown as SimulatedTradeSetup;
}

export function allModes(hitTP: number): Record<StopLossMode, number> {
  return {
    fixed_pips: hitTP,
    atr_buffer: hitTP,
    pure_atr: hitTP,
    box_percent: hitTP,
  };
}
