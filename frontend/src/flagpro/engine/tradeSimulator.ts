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
import {
  EvaluatedTradeExecution,
  evaluateTradeWithExitModel,
} from './exitModelEvaluator';
import { resolveTradeDirection } from './nodeIdentity';
import { findBarIndexMs } from './pivotTimeMapper';
import {
  boxAllowedByZoneLock,
  collectZoneLockRequiredTfs,
  resolveTradeExecutionSpec,
} from './zoneLock';
import {
  simulateSingleModeLifecycle,
  simulateSingleNodeTrade,
} from './singleNodeSim';

/**
 * Shallow-clones a raw `SimulatedTradeSetup` with per-rule / per-model execution metadata
 * so `allEvaluatedTrades` remains completely raw & unmutated.
 */
export function cloneTradeWithExecution(
  tradeItem: SimulatedTradeSetup,
  ev: EvaluatedTradeExecution
): SimulatedTradeSetup {
  const modeRes = tradeItem.slModes?.[ev.slMode];
  const tpTimes = modeRes?.tpTimes ?? [];
  const sign = tradeItem.isBuy ? 1 : -1;
  return {
    ...tradeItem,
    slPrice: ev.effectiveSlPrice,
    risk: modeRes?.riskPrice ?? tradeItem.risk,
    riskPips: ev.effectiveSlPips,
    hitTP: ev.hitTP,
    isClosed: ev.isClosed,
    exitTimeMs: ev.exitTimeMs,
    matchedRuleId: ev.matchedRuleId,
    matchedRuleLabel: ev.matchedRuleLabel,
    appliedSlMode: ev.slMode,
    appliedExitModel: ev.exitModel,
    rResult: ev.rResult,
    outcome: ev.outcome,
    exitReason: ev.exitReason,
    exitPrice: ev.exitPrice,
    ...(modeRes
      ? {
          tp1: tradeItem.entryPrice + sign * modeRes.riskPrice * 1,
          tp2: tradeItem.entryPrice + sign * modeRes.riskPrice * 2,
          tp3: tradeItem.entryPrice + sign * modeRes.riskPrice * 3,
          tp4: tradeItem.entryPrice + sign * modeRes.riskPrice * 4,
          tp5: tradeItem.entryPrice + sign * modeRes.riskPrice * 6,
          tp6: tradeItem.entryPrice + sign * modeRes.riskPrice * 10,
          tp1TimeMs: tpTimes[0] ?? tradeItem.tp1TimeMs,
          tp2TimeMs: tpTimes[1] ?? tradeItem.tp2TimeMs,
          tp3TimeMs: tpTimes[2] ?? tradeItem.tp3TimeMs,
          tp4TimeMs: tpTimes[3] ?? tradeItem.tp4TimeMs,
          tp5TimeMs: tpTimes[4] ?? tradeItem.tp5TimeMs,
          tp6TimeMs: tpTimes[5] ?? tradeItem.tp6TimeMs,
          mfeR: modeRes.mfeR ?? tradeItem.mfeR,
          mfeTimeMs: modeRes.mfeTimeMs ?? tradeItem.mfeTimeMs,
        }
      : {}),
  };
}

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
  const anySlOpen = Object.values(trade.slModes || {}).some((m) => m && !m.isClosed);
  if ((trade.isClosed && !anySlOpen) || exitSeries.length === 0) return trade;

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const fallbackSpread = Math.max(0, settings.estimatedSpreadPips * safePip);
  const entryIdx = findBarIndexMs(exitSeries, trade.entryTimeMs);
  const exitStartIdx = Math.max(0, entryIdx + 1);
  const entryBar =
    entryIdx >= 0 && exitSeries[entryIdx].timestamp === trade.entryTimeMs
      ? exitSeries[entryIdx]
      : undefined;
  const entryBarSpread = entryBar
    ? entryBar.spread && entryBar.spread > 0
      ? entryBar.spread * pointSize
      : fallbackSpread
    : trade.spreadPips !== undefined
      ? trade.spreadPips * safePip
      : fallbackSpread;
  const activeSlMode = trade.appliedSlMode ?? settings.slMode;

  const slModes = { ...trade.slModes };
  let tpTimes: number[] | null = null;
  let active: SingleSlModeOutcome | null = null;

  for (const mode of STOP_LOSS_MODES_ORDER) {
    const prev = trade.slModes[mode];
    if (!prev) continue;
    const isTargetActive = mode === activeSlMode || (!active && prev.slPrice === trade.slPrice);
    if (prev.isClosed) {
      slModes[mode] = prev;
      if (isTargetActive) {
        active = prev;
        tpTimes = prev.tpTimes ?? [
          trade.tp1TimeMs,
          trade.tp2TimeMs,
          trade.tp3TimeMs,
          trade.tp4TimeMs ?? 0,
          trade.tp5TimeMs ?? 0,
          trade.tp6TimeMs ?? 0,
        ];
      }
      continue;
    }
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
      entryBar,
      entryBarSpread,
      entryTimeMs: trade.entryTimeMs,
    });
    const outcome =
      !entryBar && (prev.maeR ?? 0) > (sim.outcome.maeR ?? 0)
        ? { ...sim.outcome, maeR: prev.maeR ?? 0, maeTimeMs: prev.maeTimeMs }
        : sim.outcome;
    slModes[mode] = outcome;
    if (isTargetActive) {
      active = outcome;
      tpTimes = sim.tpTimes;
    }
  }
  if (!active || !tpTimes) return trade;

  const nextBase: SimulatedTradeSetup = {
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
  if (trade.appliedSlMode || trade.appliedExitModel) {
    const ev = evaluateTradeWithExitModel(
      nextBase,
      trade.appliedSlMode ?? settings.slMode,
      trade.appliedExitModel ?? settings.exitModel,
      null
    );
    return {
      ...cloneTradeWithExecution(nextBase, ev),
      matchedRuleId: trade.matchedRuleId,
      matchedRuleLabel: trade.matchedRuleLabel,
    };
  }
  return nextBase;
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
  const requiredLockTfs = new Set(collectZoneLockRequiredTfs(settings.zoneLock));

  for (let b = 0; b < simBoxes.length; b++) {
    const box = simBoxes[b];
    const isPromoted = promotedIdSet.has(box.id);
    const hasMouth = Boolean(box.mouthLinks && box.mouthLinks.length > 0);
    const isLockedBoxAllowed =
      settings.zoneLock !== null && boxAllowedByZoneLock(box, settings.zoneLock);
    const tfCfg = settings.timeframes[box.tf];
    if (
      !isPromoted &&
      !hasMouth &&
      (!tfCfg || (!tfCfg.showBoxes && !requiredLockTfs.has(box.tf)))
    ) {
      continue;
    }

    if (
      !isPromoted &&
      !hasMouth &&
      !isLockedBoxAllowed &&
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

    const nativeCandles = mtfCandles[box.tf];
    const boxTfMs = FLAGPRO_TF_SECONDS[box.tf] * 1000;
    const chartStepMs =
      chartCandles.length >= 2
        ? Math.max(60_000, chartCandles[1].timestamp - chartCandles[0].timestamp)
        : boxTfMs;
    const nativeCoversBox =
      Boolean(nativeCandles && nativeCandles.length >= 5) &&
      box.t1Ms >= nativeCandles![0].timestamp - boxTfMs &&
      box.t2Ms <= nativeCandles![nativeCandles!.length - 1].timestamp;
    const chartCoversBox =
      chartCandles.length >= 5 &&
      box.t1Ms >= chartCandles[0].timestamp - boxTfMs &&
      box.t2Ms <= chartCandles[chartCandles.length - 1].timestamp;

    const refCandles =
      segCandles && segCandles.length >= 5
        ? segCandles
        : nativeCoversBox && (boxTfMs < chartStepMs || !chartCoversBox)
        ? nativeCandles!
        : chartCoversBox
        ? chartCandles
        : nativeCandles && nativeCandles.length >= 5
        ? nativeCandles
        : chartCandles;

    if (refCandles.length < 5) continue;

    const atrSeries =
      mtfCandles[box.tf] && mtfCandles[box.tf]!.length > 0
        ? mtfCandles[box.tf]!
        : refCandles;

    // P-03: entry detection also runs on the loaded 1m candles (like the backtest, entrySeries: m1)
    // so an HTF candle that departs AND returns to the edge is still traded. Boxes older than the
    // loaded 1m window keep today's behaviour and fall back to `refCandles`.
    const m1CoversBox =
      m1List &&
      m1List.length > 2 &&
      m1List[0].timestamp <= box.t1Ms &&
      m1List[m1List.length - 1].timestamp >= box.t2Ms;
    const entrySeries =
      m1CoversBox && refCandles !== m1List
        ? m1List
        : refCandles;

    const exitSeries =
      m1List && m1List.length > 2 ? m1List : refCandles;

    const tradeItem = simulateSingleNodeTrade({
      box,
      isBuy,
      originAnchorPrice: oInnerPivotPrice,
      entrySeries,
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

    if (settings.zoneLock !== null) {
      const spec = resolveTradeExecutionSpec(
        tradeItem,
        settings.zoneLock,
        settings.slMode,
        settings.exitModel
      );
      if (spec !== null) {
        const effectiveRiskPips =
          tradeItem.slModes?.[spec.slMode]?.riskPips ?? tradeItem.riskPips;
        const blockedByMinStop =
          settings.minStopPips > 0 && effectiveRiskPips < settings.minStopPips;
        if (!blockedByMinStop) {
          box.hasTradeEntered = true;
          const ev = evaluateTradeWithExitModel(
            tradeItem,
            spec.slMode,
            spec.exitModel,
            spec.rule
          );
          activeTrades.push(cloneTradeWithExecution(tradeItem, ev));
        }
      }
    } else if (
      (box.passesRoleFilter ||
        hasMouth ||
        box.hasReaction ||
        Boolean(box.reactedByIps?.length)) &&
      !tradeItem.rejectedByChartFilter
    ) {
      box.hasTradeEntered = true;
      const ev = evaluateTradeWithExitModel(
        tradeItem,
        settings.slMode,
        settings.exitModel,
        null
      );
      activeTrades.push(cloneTradeWithExecution(tradeItem, ev));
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
      (t.rResult ?? t.scaleOutAvgR).toFixed(2),
      t.exitReason
        ? `"${t.exitReason.replace(/"/g, '""')}"`
        : t.isClosed
        ? t.hitTP > 0
          ? `TP${t.hitTP}_CLOSED`
          : 'SL_HIT'
        : 'OPEN',
      t.rResult ?? t.realizedR,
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
