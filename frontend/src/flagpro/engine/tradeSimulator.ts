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
  StopLossMode,
} from '../types';
import { buildNodeIdentity, resolveTradeDirection } from './nodeIdentity';
import { findBarIndexMs } from './pivotTimeMapper';
import {
  calculateSmartSetupScore,
  evaluateSetupFilterRejection,
  isQualifiedGoldenKing,
  TRADE_FILTERS_ACTIVE,
} from './tradeFilters';
import {
  calculateSetupStopLoss,
  getDistinctTradeColor,
} from './tradeStopLoss';

function resolveSimulationRoleTag(box: FlagBoxItem): string {
  if (box.isSwap && box.swapSourceRole) {
    return `S-${box.swapSourceRole}`;
  }
  return box.fullChainRoleTag || (box.isBullish ? 'Flag-BU' : 'Flag-BE');
}

/**
 * Simulates a single SL mode for BOTH:
 * 1. Standard Fixed-SL outcome (`hitTP`, `standardR`)
 * 2. 4-Tranche Scale-Out (`0.04` lot = 4 x 0.01) WITH Break-Even trailing
 *    (`TP1 -> SL=Entry`, `TP2 -> SL=TP1`, `TP3 -> SL=TP2`) matching `Flag_TradeExport.mqh`!
 */
function simulateSingleModeLifecycle(params: {
  mode: StopLossMode;
  isBuy: boolean;
  entryPrice: number;
  slPrice: number;
  risk: number;
  riskPips: number;
  exitSeries: Candle[];
  exitStartIdx: number;
  pointSize: number;
  fallbackSpread: number;
}): {
  outcome: SingleSlModeOutcome;
  tpTimes: [number, number, number, number];
} {
  const {
    mode,
    isBuy,
    entryPrice,
    slPrice,
    risk,
    riskPips,
    exitSeries,
    exitStartIdx,
    pointSize,
    fallbackSpread,
  } = params;

  const tps: [number, number, number, number] = [
    isBuy ? entryPrice + risk * 1 : entryPrice - risk * 1,
    isBuy ? entryPrice + risk * 2 : entryPrice - risk * 2,
    isBuy ? entryPrice + risk * 3 : entryPrice - risk * 3,
    isBuy ? entryPrice + risk * 4 : entryPrice - risk * 4,
  ];
  const tpTimes: [number, number, number, number] = [0, 0, 0, 0];

  // Track 1: Fixed SL lifecycle
  let stdHitTP = 0;
  let stdClosed = false;
  let stdExitTimeMs = 0;
  let stdExitPrice = exitSeries[exitSeries.length - 1]?.close ?? entryPrice;

  for (let m = exitStartIdx; m < exitSeries.length; m++) {
    const bar = exitSeries[m];
    if (isBuy) {
      if (bar.low <= slPrice) {
        stdClosed = true;
        stdExitTimeMs = bar.timestamp;
        stdExitPrice = slPrice;
        break;
      }
      for (let t = stdHitTP; t < 4; t++) {
        if (bar.high >= tps[t]) {
          stdHitTP = t + 1;
          tpTimes[t] = bar.timestamp;
          if (stdHitTP === 4) {
            stdClosed = true;
            stdExitTimeMs = bar.timestamp;
            stdExitPrice = tps[3];
            break;
          }
        }
      }
      if (stdClosed) break;
    } else {
      const sp =
        bar.spread && bar.spread > 0
          ? bar.spread * pointSize
          : fallbackSpread;
      if (bar.high + sp >= slPrice) {
        stdClosed = true;
        stdExitTimeMs = bar.timestamp;
        stdExitPrice = slPrice;
        break;
      }
      for (let t = stdHitTP; t < 4; t++) {
        if (bar.low + sp <= tps[t]) {
          stdHitTP = t + 1;
          tpTimes[t] = bar.timestamp;
          if (stdHitTP === 4) {
            stdClosed = true;
            stdExitTimeMs = bar.timestamp;
            stdExitPrice = tps[3];
            break;
          }
        }
      }
      if (stdClosed) break;
    }
  }

  // Track 2: 4-Tranche Scale-Out with Break-Even Trailing (matches Flag_TradeExport.mqh)
  let scaleMaxHit = 0;
  let trailingSl = slPrice;
  let scaleClosed = false;

  for (let m = exitStartIdx; m < exitSeries.length; m++) {
    const bar = exitSeries[m];
    if (isBuy) {
      if (bar.low <= trailingSl) {
        scaleClosed = true;
        break;
      }
      for (let t = scaleMaxHit; t < 4; t++) {
        if (bar.high >= tps[t]) {
          scaleMaxHit = t + 1;
          if (scaleMaxHit === 1) trailingSl = entryPrice;
          else if (scaleMaxHit === 2) trailingSl = tps[0];
          else if (scaleMaxHit === 3) trailingSl = tps[1];
        }
      }
      if (scaleMaxHit === 4) {
        scaleClosed = true;
        break;
      }
    } else {
      const sp =
        bar.spread && bar.spread > 0
          ? bar.spread * pointSize
          : fallbackSpread;
      if (bar.high + sp >= trailingSl) {
        scaleClosed = true;
        break;
      }
      for (let t = scaleMaxHit; t < 4; t++) {
        if (bar.low + sp <= tps[t]) {
          scaleMaxHit = t + 1;
          if (scaleMaxHit === 1) trailingSl = entryPrice;
          else if (scaleMaxHit === 2) trailingSl = tps[0];
          else if (scaleMaxHit === 3) trailingSl = tps[1];
        }
      }
      if (scaleMaxHit === 4) {
        scaleClosed = true;
        break;
      }
    }
  }

  // Compute Scale-Out average R across 4 equal 25% tranches:
  // Hit 0 & closed -> 4 x (-1R) / 4 = -1.00R
  // Hit 1 & trailed out at Entry -> (+1 + 0 + 0 + 0) / 4 = +0.25R
  // Hit 2 & trailed out at TP1 -> (+1 + 2 + 1 + 1) / 4 = +1.25R
  // Hit 3 & trailed out at TP2 -> (+1 + 2 + 3 + 2) / 4 = +2.00R
  // Hit 4 -> (+1 + 2 + 3 + 4) / 4 = +2.50R
  let scaleOutAvgR = 0;
  if (scaleMaxHit === 4) scaleOutAvgR = 2.5;
  else if (scaleMaxHit === 3) scaleOutAvgR = 2.0;
  else if (scaleMaxHit === 2) scaleOutAvgR = 1.25;
  else if (scaleMaxHit === 1) scaleOutAvgR = 0.25;
  else if (scaleClosed) scaleOutAvgR = -1.0;
  else scaleOutAvgR = 0;

  const standardR = stdClosed
    ? stdHitTP === 4
      ? 4
      : stdHitTP > 0
      ? stdHitTP
      : -1
    : stdHitTP > 0
    ? stdHitTP
    : 0;

  let outcomeLabel = 'Open_Trade';
  if (scaleMaxHit === 4) outcomeLabel = 'Win_1:4';
  else if (scaleMaxHit === 3) outcomeLabel = 'Win_1:3';
  else if (scaleMaxHit === 2) outcomeLabel = 'Win_1:2';
  else if (scaleMaxHit === 1) outcomeLabel = 'Win_1:1';
  else if (scaleClosed || stdClosed) outcomeLabel = 'Loss_SL';

  return {
    outcome: {
      mode,
      slPrice,
      riskPrice: risk,
      riskPips: Number(riskPips.toFixed(1)),
      hitTP: stdHitTP,
      isClosed: stdClosed,
      exitTimeMs: stdExitTimeMs,
      exitPrice: stdExitPrice,
      standardR,
      scaleOutHitTP: scaleMaxHit,
      scaleOutAvgR,
      outcomeLabel,
    },
    tpTimes,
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
  if (trade.isClosed || exitSeries.length === 0) return trade;

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const fallbackSpread = Math.max(0, settings.estimatedSpreadPips * safePip);
  const exitStartIdx = Math.max(0, findBarIndexMs(exitSeries, trade.entryTimeMs) + 1);

  const slModes = { ...trade.slModes };
  let tpTimes: [number, number, number, number] | null = null;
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
    tp1TimeMs: tpTimes[0],
    tp2TimeMs: tpTimes[1],
    tp3TimeMs: tpTimes[2],
    tp4TimeMs: tpTimes[3],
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

  for (const b of boxes) {
    b.hasTradeEntered = false;
  }

  if (!settings.enableTradeSimulation || boxes.length === 0) {
    return { activeTrades: [], allEvaluatedTrades: [] };
  }

  const safePip = pipSize > 0 ? pipSize : pointSize * 10;
  const fallbackSpread = Math.max(0, settings.estimatedSpreadPips * safePip);
  const allEvaluatedTrades: SimulatedTradeSetup[] = [];
  const activeTrades: SimulatedTradeSetup[] = [];

  for (let b = 0; b < boxes.length; b++) {
    const box = boxes[b];
    const tfCfg = settings.timeframes[box.tf];
    if (!tfCfg || !tfCfg.showBoxes) continue;

    if (!settings.tradeMacroTFs && FLAGPRO_TF_SECONDS[box.tf] >= 3600) {
      continue;
    }

    const role = resolveSimulationRoleTag(box);
    const isGoldenKing = isQualifiedGoldenKing(box.tf, role, settings);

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

    const bStartIdx = Math.max(0, findBarIndexMs(refCandles, box.t1Ms));
    const formEndMs = box.formationTimeMs > 0 ? box.formationTimeMs : box.t1Ms;
    const bEndIdx = Math.max(
      bStartIdx,
      findBarIndexMs(refCandles, formEndMs)
    );

    let patternHigh = box.top;
    let patternLow = box.bottom;

    if (box.isOInner && oInnerPivotPrice > 0) {
      if (oInnerPivotPrice > patternHigh) patternHigh = oInnerPivotPrice;
      if (oInnerPivotPrice < patternLow) patternLow = oInnerPivotPrice;
    }

    for (let ck = bStartIdx; ck <= bEndIdx && ck < refCandles.length; ck++) {
      if (refCandles[ck].high > patternHigh) patternHigh = refCandles[ck].high;
      if (refCandles[ck].low < patternLow) patternLow = refCandles[ck].low;
    }

    const boxHeight = Math.abs(box.top - box.bottom);
    const entryPrice = isBuy ? box.top : box.bottom;
    const atrSeries =
      mtfCandles[box.tf] && mtfCandles[box.tf]!.length > 0
        ? mtfCandles[box.tf]!
        : refCandles;

    // Active SL price for entry validation
    const activeSlPrice = calculateSetupStopLoss({
      isBuy,
      entryPrice,
      patternHigh,
      patternLow,
      boxHeight,
      evalTimeMs: formEndMs,
      atrCandles: atrSeries,
      settings,
      pipSize: safePip,
      pointSize,
      digits,
    });

    const activeRisk = Math.max(
      pointSize * 2,
      Math.abs(entryPrice - activeSlPrice)
    );
    const activeRiskPips = activeRisk / safePip;

    const tfMs = FLAGPRO_TF_SECONDS[box.tf] * 1000;
    const baseTimeMs = formEndMs;
    let confirmTimeMs = box.confirmationTimeMs;
    if (confirmTimeMs <= 0 || confirmTimeMs < baseTimeMs) {
      confirmTimeMs = baseTimeMs;
    }

    let confirmIdx = findBarIndexMs(refCandles, confirmTimeMs);
    if (confirmIdx < 0) confirmIdx = bEndIdx;

    const minDeparturePrice = isBuy
      ? entryPrice + boxHeight * 0.15
      : entryPrice - boxHeight * 0.15;

    let isEntered = false;
    let entryBarIdx = -1;
    let departedBar = -1;
    let entryTimeMs = 0;
    let entrySpreadPips = settings.estimatedSpreadPips;
    const maxBoxTimeMs = confirmTimeMs + tfMs * 60;

    const boxBreakTs =
      box.isMitigated && box.mitigationTimeMs && box.mitigationTimeMs > 0
        ? box.mitigationTimeMs
        : 0;

    for (let k = confirmIdx; k < refCandles.length; k++) {
      const c = refCandles[k];
      // Once the box itself was broken on an earlier candle, it ended at `boxBreakTs` and cannot enter later
      if (boxBreakTs > 0 && c.timestamp > boxBreakTs) break;
      if (departedBar < 0 && c.timestamp > maxBoxTimeMs) break;

      const barSpread =
        c.spread && c.spread > 0 ? c.spread * pointSize : fallbackSpread;

      if (departedBar < 0) {
        // On candles strictly after confirmation, abort if SL was already broken before departure
        if (k > confirmIdx) {
          if (isBuy && c.low <= activeSlPrice) break;
          if (!isBuy && c.high + barSpread >= activeSlPrice) break;
        }

        const didDepart = isBuy
          ? c.close > entryPrice || c.high >= minDeparturePrice
          : c.close < entryPrice || c.low <= minDeparturePrice;

        if (didDepart) {
          departedBar = k;
        } else if (c.timestamp > confirmTimeMs + tfMs * 40) {
          break;
        }
      } else {
        // After departure, check pullback touch on Entry BEFORE checking same-bar SL
        // (if price pulls back to entryPrice and doesn't break SL on entry, limit order triggers!)
        const touchedEntry = isBuy
          ? c.low + barSpread <= entryPrice
          : c.high >= entryPrice;

        if (touchedEntry) {
          isEntered = true;
          entryBarIdx = k;
          entryTimeMs = c.timestamp;
          entrySpreadPips = Number((barSpread / safePip).toFixed(2));
          break;
        }

        // If SL broken without touching entry (impossible for limit, but guard gap-through)
        if (isBuy && c.low <= activeSlPrice) break;
        if (!isBuy && c.high + barSpread >= activeSlPrice) break;

        const maxLimitMs =
          refCandles[departedBar].timestamp +
          tfMs * Math.max(5, settings.limitExpirationBars);
        if (c.timestamp > maxLimitMs) break;
      }
    }

    if (!isEntered || entryBarIdx < 0) continue;

    // Respect `historyDaysBack` (`limitStartTimeMs`) for historical backtest scope,
    // EXCEPT keep any trade whose entry triggered within the active window (even if the box itself formed weeks ago!)
    if (
      limitStartTimeMs > 0 &&
      box.t1Ms < limitStartTimeMs &&
      entryTimeMs < limitStartTimeMs
    ) {
      continue;
    }

    const waitBarsToEntry = Math.max(
      1,
      Math.round((entryTimeMs - confirmTimeMs) / Math.max(60_000, tfMs))
    );

    const m1List = mtfCandles['1m'];
    const exitSeries =
      m1List && m1List.length > 2 && entryTimeMs >= m1List[0].timestamp
        ? m1List
        : refCandles;

    const exitStartIdx = Math.max(
      0,
      findBarIndexMs(exitSeries, entryTimeMs) + 1
    );

    // Parallel simulation across all 4 Stop-Loss modes!
    const slModesMap = {} as Record<StopLossMode, SingleSlModeOutcome>;
    let activeTpTimes: [number, number, number, number] = [0, 0, 0, 0];

    for (const mode of STOP_LOSS_MODES_ORDER) {
      const mSl =
        mode === settings.slMode
          ? activeSlPrice
          : calculateSetupStopLoss({
              isBuy,
              entryPrice,
              patternHigh,
              patternLow,
              boxHeight,
              evalTimeMs: formEndMs,
              atrCandles: atrSeries,
              settings,
              pipSize: safePip,
              pointSize,
              digits,
              overrideMode: mode,
            });
      const mRisk = Math.max(pointSize * 2, Math.abs(entryPrice - mSl));
      const mRiskPips = mRisk / safePip;
      const sim = simulateSingleModeLifecycle({
        mode,
        isBuy,
        entryPrice,
        slPrice: mSl,
        risk: mRisk,
        riskPips: mRiskPips,
        exitSeries,
        exitStartIdx,
        pointSize,
        fallbackSpread,
      });
      slModesMap[mode] = sim.outcome;
      if (mode === settings.slMode) {
        activeTpTimes = sim.tpTimes;
      }
    }

    const activeOutcome = slModesMap[settings.slMode];

    // Check chart-level rejection reason
    let rejectedReason = evaluateSetupFilterRejection(
      role,
      entryTimeMs,
      activeRiskPips,
      settings
    );
    if (TRADE_FILTERS_ACTIVE && !rejectedReason && settings.onlyTradeKings && !isGoldenKing) {
      rejectedReason = 'خارج از لیست سلاطین برگزیده (Kings Only)';
    }

    const tradeItem: SimulatedTradeSetup = {
      id: `tr_${box.id}_${entryTimeMs}`,
      boxId: box.id,
      boxName: box.boxName,
      roleTag: role,
      conciseRole: box.conciseRoleTag,
      originSourceTfTag: box.originSourceTfTag,
      tf: box.tf,
      tfTag: box.tfTag,
      isBuy,
      boxStartTimeMs: box.t1Ms,
      confirmTimeMs,
      entryTimeMs,
      waitBarsToEntry,
      entryPrice,
      slPrice: activeSlPrice,
      risk: activeRisk,
      riskPips: Number(activeRiskPips.toFixed(1)),
      spreadPips: entrySpreadPips,
      tp1: isBuy ? entryPrice + activeRisk * 1 : entryPrice - activeRisk * 1,
      tp2: isBuy ? entryPrice + activeRisk * 2 : entryPrice - activeRisk * 2,
      tp3: isBuy ? entryPrice + activeRisk * 3 : entryPrice - activeRisk * 3,
      tp4: isBuy ? entryPrice + activeRisk * 4 : entryPrice - activeRisk * 4,
      tp1TimeMs: activeTpTimes[0],
      tp2TimeMs: activeTpTimes[1],
      tp3TimeMs: activeTpTimes[2],
      tp4TimeMs: activeTpTimes[3],
      hitTP: activeOutcome.hitTP,
      isClosed: activeOutcome.isClosed,
      exitTimeMs: activeOutcome.exitTimeMs,
      realizedR: activeOutcome.standardR,
      scaleOutAvgR: activeOutcome.scaleOutAvgR,
      smartScore: calculateSmartSetupScore(role, entryTimeMs, activeRiskPips),
      isGoldenKing,
      rejectedByChartFilter: rejectedReason,
      passesRoleFilter: box.passesRoleFilter,
      nodeName: box.displayLabel,
      nodeTypeKey: box.nodeTypeKey ?? box.displayLabel,
      identity: box.identity ?? buildNodeIdentity(box, settings),
      slModes: slModesMap,
      passport: box.passport,
      color: settings.uniqueTradeColors
        ? getDistinctTradeColor(activeTrades.length)
        : isBuy
        ? '#00e676'
        : '#ff5252',
    };

    allEvaluatedTrades.push(tradeItem);

    if (box.passesRoleFilter && !rejectedReason) {
      box.hasTradeEntered = true;
      activeTrades.push(tradeItem);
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
    'HighestTP',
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
      `TP${t.hitTP}`,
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
