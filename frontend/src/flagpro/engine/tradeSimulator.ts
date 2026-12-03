import { Candle } from '../../types/chart';
import {
  FLAGPRO_TF_SECONDS,
  FlagBoxItem,
  FlagProSettings,
  IndependentPivotItem,
  MtfCandleMap,
  MtfHistoricalSegmentsMap,
  SimulatedTradeSetup,
  SingleSlModeOutcome,
  STOP_LOSS_MODES_ORDER,
} from '../types';
import { resolveTradeDirection } from './nodeIdentity';
import { findBarIndexMs } from './pivotTimeMapper';
import { tradeAllowedByZoneLock } from './zoneLock';
import {
  simulateSingleModeLifecycle,
  simulateSingleNodeTrade,
} from './singleNodeSim';

/**
 * Carries an already-entered trade forward on `exitSeries` with its entry, stop loss and targets
 * unchanged. Used for a trade whose node the engine no longer builds: the position is still open in the
 * market, so its outcome keeps following price. A closed trade is returned as is.
 */
export function advanceEnteredTrade(params: {
  trade: SimulatedTradeSetup;
  exitSeries: Candle[];
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
}): SimulatedTradeSetup {
  const { trade, exitSeries, settings, pointSize, pipSize } = params;
  if (trade.isClosed || exitSeries.length === 0) return trade;

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const fallbackSpread = Math.max(0, settings.estimatedSpreadPips * safePip);
  const exitStartIdx = Math.max(0, findBarIndexMs(exitSeries, trade.entryTimeMs) + 1);

  const slModes = { ...trade.slModes };
  let tpTimes: number[] | null = null;
  let active: SingleSlModeOutcome | null = null;

  for (const mode of STOP_LOSS_MODES_ORDER) {
    const prev = trade.slModes[mode];
    if (!prev) continue;
    const sim = simulateSingleModeLifecycle({
      mode,
      isBuy: trade.isBuy,
      entryPrice: trade.entryPrice,
      slPrice: prev.slPrice,
      risk: prev.riskPrice,
      riskPips: prev.riskPips,
      exitSeries,
      exitStartIdx,
      pointSize,
      fallbackSpread,
    });
    slModes[mode] = sim.outcome;
    if (prev.slPrice === trade.slPrice && (!active || mode === settings.slMode)) {
      active = sim.outcome;
      tpTimes = sim.tpTimes;
    }
  }
  if (!active || !tpTimes) return trade;

  return {
    ...trade,
    slModes,
    tp1TimeMs: tpTimes[0] ?? 0,
    tp2TimeMs: tpTimes[1] ?? 0,
    tp3TimeMs: tpTimes[2] ?? 0,
    tp4TimeMs: tpTimes[3] ?? 0,
    tp5TimeMs: tpTimes[4] ?? 0,
    tp6TimeMs: tpTimes[5] ?? 0,
    mfeR: active.mfeR ?? trade.mfeR ?? 0,
    mfeTimeMs: active.mfeTimeMs ?? trade.mfeTimeMs ?? 0,
    hitTP: active.hitTP,
    isClosed: active.isClosed,
    exitTimeMs: active.exitTimeMs,
    realizedR: active.standardR,
    scaleOutAvgR: active.scaleOutAvgR,
  };
}

/**
 * Simulates ALL candidate setups in parallel across all 4 Stop-Loss modes + Scale-Out,
 * returning BOTH:
 * - `activeTrades`: trades passing per-TF `visibleRoles` AND active chart filters
 * - `allEvaluatedTrades`: unfiltered rich dataset for the Multi-Tab Analytics Dashboard!
 */
export function simulateFlagProTrades(params: {
  boxes: FlagBoxItem[];
  promotedBoxes?: FlagBoxItem[];
  indepPivots: IndependentPivotItem[];
  chartCandles: Candle[];
  mtfCandles: MtfCandleMap;
  historicalSegments?: MtfHistoricalSegmentsMap;
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
  digits: number;
  limitStartTimeMs?: number;
}): {
  activeTrades: SimulatedTradeSetup[];
  allEvaluatedTrades: SimulatedTradeSetup[];
} {
  const {
    boxes,
    promotedBoxes = [],
    indepPivots,
    chartCandles,
    mtfCandles,
    historicalSegments,
    settings,
    pointSize,
    pipSize,
    digits,
    limitStartTimeMs = 0,
  } = params;

  const promotedIdSet = new Set<string>();
  const simBoxes: FlagBoxItem[] = [...boxes];
  const seenBoxIds = new Set<string>(boxes.map((b) => b.id));
  for (const pb of promotedBoxes) {
    promotedIdSet.add(pb.id);
    if (!seenBoxIds.has(pb.id)) {
      seenBoxIds.add(pb.id);
      simBoxes.push(pb);
    }
  }

  for (const b of simBoxes) {
    b.hasTradeEntered = false;
  }

  if (!settings.enableTradeSimulation || simBoxes.length === 0) {
    return { activeTrades: [], allEvaluatedTrades: [] };
  }

  const allEvaluatedTrades: SimulatedTradeSetup[] = [];
  const activeTrades: SimulatedTradeSetup[] = [];
  const m1List = mtfCandles['1m'];

  for (let b = 0; b < simBoxes.length; b++) {
    const box = simBoxes[b];
    const isPromoted = promotedIdSet.has(box.id);
    const hasMouth = Boolean(box.mouthLinks && box.mouthLinks.length > 0);
    const tfCfg = settings.timeframes[box.tf];
    if (!isPromoted && !hasMouth && (!tfCfg || !tfCfg.showBoxes)) continue;

    if (
      !isPromoted &&
      !hasMouth &&
      !settings.tradeMacroTFs &&
      FLAGPRO_TF_SECONDS[box.tf] >= 3600
    ) {
      continue;
    }

    const isBuy = resolveTradeDirection(box, settings);
    let oInnerPivotPrice = 0;

    if (box.isOInner && settings.enableOInner) {
      let closestPivotTime = 0;
      for (const ip of indepPivots) {
        if (!ip.hasIP) continue;
        if (ip.timestampMs <= box.t1Ms) {
          const valid = isBuy ? !ip.isHigh : ip.isHigh;
          if (valid && ip.timestampMs > closestPivotTime) {
            closestPivotTime = ip.timestampMs;
            oInnerPivotPrice = ip.price;
          }
        }
      }
    }

    const segCandles =
      box.segmentIdx !== undefined
        ? historicalSegments?.[box.tf]?.[box.segmentIdx]
        : undefined;

    const refCandles =
      segCandles && segCandles.length >= 5
        ? segCandles
        : chartCandles.length > 0 &&
          box.t1Ms >=
            chartCandles[0].timestamp - FLAGPRO_TF_SECONDS[box.tf] * 1000
        ? chartCandles
        : mtfCandles[box.tf] && mtfCandles[box.tf]!.length > 0
        ? mtfCandles[box.tf]!
        : chartCandles;

    if (refCandles.length < 5) continue;

    const atrSeries =
      mtfCandles[box.tf] && mtfCandles[box.tf]!.length > 0
        ? mtfCandles[box.tf]!
        : refCandles;

    const exitSeries =
      m1List && m1List.length > 2 ? m1List : refCandles;

    const tradeItem = simulateSingleNodeTrade({
      box,
      isBuy,
      originAnchorPrice: oInnerPivotPrice,
      entrySeries: refCandles,
      exitSeries,
      atrSeries,
      settings,
      pointSize,
      pipSize,
      digits,
      colorIndex: activeTrades.length,
    });

    if (!tradeItem) continue;

    // Respect `historyDaysBack` (`limitStartTimeMs`) for historical backtest scope,
    // EXCEPT keep any trade whose entry triggered within the active window (even if the box itself formed weeks ago!)
    if (
      limitStartTimeMs > 0 &&
      box.t1Ms < limitStartTimeMs &&
      tradeItem.entryTimeMs < limitStartTimeMs
    ) {
      continue;
    }

    allEvaluatedTrades.push(tradeItem);

    if (
      (box.passesRoleFilter ||
        hasMouth ||
        box.hasReaction ||
        Boolean(box.reactedByIps?.length)) &&
      !tradeItem.rejectedByChartFilter
    ) {
      // The zone lock restricts only which trades are listed; box selection keeps seeing the flag.
      box.hasTradeEntered = true;
      if (tradeAllowedByZoneLock(tradeItem, settings.zoneLock)) activeTrades.push(tradeItem);
    }
  }

  return { activeTrades, allEvaluatedTrades };
}

export function buildFlagProTradesCsv(
  symbol: string,
  trades: SimulatedTradeSetup[],
  digits: number
): string {
  const header = [
    'Symbol',
    'Timeframe',
    'Role',
    'ConciseRole',
    'OriginIPSource',
    'Side',
    'GoldenKing',
    'Score',
    'EntryTimeUTC',
    'EntryPrice',
    'StopLoss',
    'RiskPips',
    'TP1',
    'TP2',
    'TP3',
    'TP4',
    'TP5',
    'TP6',
    'HighestTP',
    'MFE_R',
    'ScaleOutAvgR',
    'Status',
    'RealizedR',
    'AnchorIP',
    'SwapGen',
    'CausalChain',
    'FractalChain',
    'NodeDescriptionFa',
    'NodeName',
  ].join(',');

  const rows = trades.map((t) =>
    [
      symbol,
      t.tfTag,
      `"${t.roleTag}"`,
      `"${t.conciseRole}"`,
      t.originSourceTfTag || t.passport?.anchorIp?.tfLabel || '-',
      t.isBuy ? 'BUY' : 'SELL',
      t.isGoldenKing ? 'YES' : 'NO',
      t.smartScore,
      new Date(t.entryTimeMs).toISOString(),
      t.entryPrice.toFixed(digits),
      t.slPrice.toFixed(digits),
      t.riskPips.toFixed(1),
      t.tp1.toFixed(digits),
      t.tp2.toFixed(digits),
      t.tp3.toFixed(digits),
      t.tp4.toFixed(digits),
      (t.tp5 ?? (t.isBuy ? t.entryPrice + t.risk * 6 : t.entryPrice - t.risk * 6)).toFixed(digits),
      (t.tp6 ?? (t.isBuy ? t.entryPrice + t.risk * 10 : t.entryPrice - t.risk * 10)).toFixed(digits),
      `TP${t.hitTP}`,
      (t.mfeR ?? 0).toFixed(2),
      t.scaleOutAvgR.toFixed(2),
      t.isClosed ? (t.hitTP > 0 ? `TP${t.hitTP}_CLOSED` : 'SL_HIT') : 'OPEN',
      t.realizedR,
      `"${
        t.passport?.anchorIp
          ? `${t.passport.anchorIp.isHigh ? 'IP-H' : 'IP-L'}(${t.passport.anchorIp.tfLabel})`
          : '-'
      }"`,
      `G${t.passport?.swapGeneration ?? 0}`,
      `"${t.passport?.causalChainText || '-'}"`,
      `"${t.passport?.fractalChainText || '-'}"`,
      `"${t.passport?.descriptionFa || '-'}"`,
      `"${t.nodeTypeKey || t.nodeName || '-'}"`,
    ].join(',')
  );

  return [header, ...rows].join('\n');
}
