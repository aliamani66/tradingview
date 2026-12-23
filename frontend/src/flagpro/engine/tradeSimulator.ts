import { computePortfolioSimulation } from '../dashboard/analyticsEngine';
import { buildHtfFromM1 } from '../backtest/htfBuilder';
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
import { isLsOnlyNonTradableBox, resolveTradeDirection } from './nodeIdentity';
import { computeEntryMarketContext, resolveRoomRForSlMode } from './entryContextEngine';
import { findBarIndexMs } from './pivotTimeMapper';
import {
  boxAllowedByZoneLock,
  collectZoneLockRequiredTfs,
  resolveTradeExecutionSpec,
} from './zoneLock';
import {
  type ExitState,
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
  backtest?: {
    state: ExitState;
    spreadPrice: number;
    spreadMultiplier: (ts: number) => number;
  };
  trade: SimulatedTradeSetup;
  exitSeries: Candle[];
  settings: FlagProSettings;
  pointSize: number;
  pipSize: number;
}): SimulatedTradeSetup {
  const { trade, exitSeries, settings, pointSize, pipSize } = params;
  const isModeFullyClosed = (m?: SingleSlModeOutcome) =>
    Boolean(m && m.isClosed && (m.scaleOutClosed ?? true) && (m.beOnlyClosed ?? true));
  const anySlOpen = Object.values(trade.slModes || {}).some((m) => m && !isModeFullyClosed(m));
  if ((trade.isClosed && !anySlOpen) || exitSeries.length === 0) return trade;

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const fallbackSpread = Math.max(0, settings.estimatedSpreadPips * safePip);
  const bt = params.backtest;
  const entryIdx = bt && trade.entryTimeMs < exitSeries[0].timestamp
    ? -1
    : findBarIndexMs(exitSeries, trade.entryTimeMs);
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
    if (isModeFullyClosed(prev)) {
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
      state: bt ? (bt.state[mode] ??= {}) : undefined,
      spreadPriceOverride: bt?.spreadPrice,
      spreadMultiplier: bt?.spreadMultiplier,
      entryBarSpread: bt ? bt.spreadPrice * bt.spreadMultiplier(trade.entryTimeMs) : entryBarSpread,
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
  if (trade.appliedExitModel) {
    const ev = evaluateTradeWithExitModel(
      nextBase,
      trade.appliedSlMode ?? settings.slMode,
      trade.appliedExitModel,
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
export function admitPatternTrades(trades:SimulatedTradeSetup[],settings:FlagProSettings):SimulatedTradeSetup[] {
  const policy=settings.zoneLock?.rules?.find(r=>r.patternRisk)?.patternRisk;
  if(!policy) return trades;
  const sim=computePortfolioSimulation(trades,{...policy.money,zoneFilter:settings.zoneLock,
    exitModel:settings.exitModel,slModeOverride:settings.slMode,usePerRuleModels:true},{collectTrades:true});
  return sim.evaluatedTrades.map(t=>t.setup);
}

type ClosedExit = {
  entryTimeMs: number;
  entryPrice: number;
  isBuy: boolean;
  lastExit: number;
  modes: SimulatedTradeSetup['slModes'];
};

export function createChartExitCache() {
  return { scope: '', bars: [] as Candle[], closed: new Map<string, ClosedExit>(), hits: 0 };
}
type ChartExitCache = ReturnType<typeof createChartExitCache>;

// Keep only outcomes from the immediately preceding evaluation. Never trust array identity:
// KLineCharts replaces bars in place, and the server can correct an earlier spread.
function startExitPass(cache: ChartExitCache, exec: Candle[], scope: string) {
  const prev = cache.closed;
  let prefix = 0;
  if (scope === cache.scope) {
    for (; prefix < exec.length && prefix < cache.bars.length; prefix++) {
      const a = exec[prefix], b = cache.bars[prefix];
      if (a.timestamp !== b.timestamp || a.high !== b.high || a.low !== b.low ||
          a.open !== b.open || a.close !== b.close || a.spread !== b.spread) break;
    }
  }
  cache.scope = scope;
  cache.bars.length = prefix;
  for (let i = prefix; i < exec.length; i++) cache.bars.push({...exec[i]});
  cache.closed = new Map();
  const through = prefix ? exec[prefix - 1].timestamp : -Infinity;
  return (id: string) => {
    const saved = prev.get(id);
    return saved && saved.lastExit <= through ? saved : undefined;
  };
}

function rememberClosed(cache: ChartExitCache, trade: SimulatedTradeSetup, prev?: ClosedExit) {
  let lastExit = 0;
  for (const mode of STOP_LOSS_MODES_ORDER) {
    const m = trade.slModes[mode];
    if (!m?.isClosed || !m.scaleOutClosed || !m.beOnlyClosed) return;
    lastExit = Math.max(lastExit, m.exitTimeMs, m.scaleOutExitTimeMs!, m.beOnlyExitTimeMs!);
  }
  if (prev && trade.entryTimeMs === prev.entryTimeMs && trade.entryPrice === prev.entryPrice &&
      trade.isBuy === prev.isBuy && STOP_LOSS_MODES_ORDER.every(k => prev.modes[k].slPrice === trade.slModes[k].slPrice)) {
    cache.closed.set(trade.boxId, prev);
    cache.hits++;
    return;
  }
  cache.closed.set(trade.boxId, {
    entryTimeMs: trade.entryTimeMs, entryPrice: trade.entryPrice, isBuy: trade.isBuy, lastExit,
    modes: structuredClone(trade.slModes),
  });
}

export function simulateFlagProTrades(params: {
  exitCache?: ChartExitCache;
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
  const isFiveMinEntry = settings.entryTimeframe === '5m';
  const m1List = isFiveMinEntry ? undefined : mtfCandles['1m'];
  const chartIs5m =
    chartCandles.length >= 2 &&
    Math.round(chartCandles[1].timestamp - chartCandles[0].timestamp) === 300_000;
  const execList = isFiveMinEntry
    ? mtfCandles['5m'] ?? (chartIs5m ? chartCandles : undefined)
    : m1List;
  const requiredLockTfs = new Set(collectZoneLockRequiredTfs(settings.zoneLock));
  const cache = params.exitCache;
  const previous = cache && execList && startExitPass(cache, execList,
    JSON.stringify([settings.entryTimeframe, pointSize, pipSize, digits, settings.estimatedSpreadPips]));
  const prebuiltHtf: MtfCandleMap = {};
  if (cache && m1List?.length) {
    const needed = new Set<FlagBoxItem['tf']>(['15m','1h']);
    for (const box of simBoxes) if (box.tf !== '1m') needed.add(box.tf);
    for (const tf of needed) prebuiltHtf[tf] = buildHtfFromM1(m1List, tf, 'ny_close');
  }

  for (let b = 0; b < simBoxes.length; b++) {
    const box = simBoxes[b];
    if (isLsOnlyNonTradableBox(box, settings)) continue;
    if (isFiveMinEntry && box.tf === '1m') continue;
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

    // Entry & exit detection run on `execList` (`1m` by default, or `5m` when `entryTimeframe === '5m'`).
    // Boxes older than the loaded `execList` fall back cleanly to `refCandles`.
    const execCoversBox =
      execList &&
      execList.length > 2 &&
      execList[0].timestamp <= box.t1Ms &&
      execList[execList.length - 1].timestamp >= box.t2Ms;
    const entrySeries =
      execCoversBox && refCandles !== execList
        ? execList
        : refCandles;

    const exitSeries =
      execList && execList.length > 2 ? execList : refCandles;

    // Mixed-resolution fills must be reconstructed from their fine candles every time.
    const sameSeries = entrySeries === execList && exitSeries === execList;
    const closed = sameSeries ? previous?.(box.id) : undefined;
    const tradeItem = simulateSingleNodeTrade({
      closed,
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
    if (sameSeries && cache) rememberClosed(cache, tradeItem, closed);

    // Respect `historyDaysBack` (`limitStartTimeMs`) for historical backtest scope,
    // EXCEPT keep any trade whose entry triggered within the active window (even if the box itself formed weeks ago!)
    if (
      limitStartTimeMs > 0 &&
      box.t1Ms < limitStartTimeMs &&
      tradeItem.entryTimeMs < limitStartTimeMs
    ) {
      continue;
    }

    tradeItem.entryContext = computeEntryMarketContext({
      prebuiltHtf,
      targetBox: box,
      isBuy,
      entryTimeMs: tradeItem.entryTimeMs,
      entryPrice: tradeItem.entryPrice,
      defaultRiskPrice: tradeItem.risk,
      pipSize,
      aliveBoxesAtEntry: simBoxes,
      m1Candles: isFiveMinEntry ? [] : m1List ?? [],
      fallbackCandles: isFiveMinEntry ? execList ?? refCandles : refCandles,
      fallbackTf: isFiveMinEntry && execList ? '5m' : undefined,
      settings,
    });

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

  const admitted=admitPatternTrades(activeTrades,settings);
  if(admitted.length!==activeTrades.length){
    const entered=new Set(admitted.map(t=>t.boxId));
    for(const box of simBoxes) box.hasTradeEntered=entered.has(box.id);
  }
  return { activeTrades:admitted, allEvaluatedTrades };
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
    'H1_Trend',
    'M15_Trend',
    'TrendAlignment',
    'ApproachSpeed',
    'LaunchedFromHTF',
    'LaunchedFromRole',
    'OpposingWallTF',
    'OpposingWallRole',
    'RoomPips',
    'RoomR',
    'RoomBucket',
    'EntryContextFa',
  ].join(',');

  const rows = trades.map((t) => {
    const ec = t.entryContext;
    const slMode = t.appliedSlMode ?? 'atr_buffer';
    const resolvedRoom = ec ? resolveRoomRForSlMode(t, slMode) : null;
    const roomRVal = resolvedRoom ? resolvedRoom.roomR : ec?.roomR ?? null;
    const roomBucketVal = resolvedRoom ? resolvedRoom.roomBucket : ec?.roomBucket ?? '';
    return [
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
      ec?.h1Trend ?? '',
      ec?.m15Trend ?? '',
      ec?.trendAlignment ?? '',
      ec?.approachSpeed ?? '',
      ec?.launchedFromHtfTf ?? '',
      `"${(ec?.launchedFromHtfRole ?? '').replace(/"/g, '""')}"`,
      ec?.opposingWallTf ?? '',
      `"${(ec?.opposingWallRole ?? '').replace(/"/g, '""')}"`,
      ec?.roomPips != null ? ec.roomPips.toFixed(1) : '',
      roomRVal != null ? roomRVal.toFixed(2) : '',
      ec ? roomBucketVal : '',
      `"${(ec?.summaryFa ?? '').replace(/"/g, '""')}"`,
    ].join(',');
  });

  return [header, ...rows].join('\n');
}
