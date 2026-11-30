import { Candle } from '../../types/chart';
import {
  DEFAULT_FLAGPRO_SETTINGS,
  FlagBoxItem,
  FlagProComputedSnapshot,
  FlagProSettings,
  FlagProTimeframe,
  MtfCandleMap,
  TF_TOP_DOWN_ORDER,
  ZigZagPivot,
} from '../types';
import { detectTimeframeFlagBoxes } from './boxDetector';
import { applyForwardExtensionAndSwaps } from './boxExtension';
import { buildBoxPassportsAndChains } from './chainEngine';
import {
  finalizeBoxLabelsAndStyles,
  processOriginAndLSBoxes,
  processRSLinesAndTags,
} from './flagNamingEngine';
import { IndependentPivotRegistry } from './independentPivots';
import { simulateFlagProTrades } from './tradeSimulator';
import { buildAlternatingPivots } from './zigzagEngine';

export function emptyFlagProSnapshot(
  symbol: string,
  chartTf: string,
  settings: FlagProSettings = DEFAULT_FLAGPRO_SETTINGS
): FlagProComputedSnapshot {
  return {
    symbol,
    chartTf,
    digits: 2,
    pointSize: 0.01,
    pipSize: 0.1,
    computedAtMs: Date.now(),
    minTimeMs: 0,
    maxTimeMs: 0,
    chartZigZag: [],
    boxes: [],
    visibleBoxes: [],
    independentPivots: [],
    rsLines: [],
    trades: [],
    allEvaluatedTrades: [],
    activeSettings: settings,
    stats: {
      totalBoxes: 0,
      visibleBoxes: 0,
      lockedIndepPivots: 0,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      openTrades: 0,
      winRate: 0,
      netR: 0,
    },
  };
}

export function runFlagProPipeline(params: {
  symbol: string;
  chartTf: string;
  chartCandles: Candle[];
  mtfCandles: MtfCandleMap;
  settings: FlagProSettings;
  pointSize: number;
  digits: number;
}): FlagProComputedSnapshot {
  const {
    symbol,
    chartTf,
    chartCandles,
    mtfCandles,
    settings,
    pointSize,
    digits,
  } = params;

  if (!settings.enabled || chartCandles.length < 5) {
    return emptyFlagProSnapshot(symbol, chartTf, settings);
  }

  const safePoint = pointSize > 0 ? pointSize : 0.0001;
  const pipSize =
    digits === 2 || digits === 3 || digits === 5 ? safePoint * 10 : safePoint;

  const firstChartTs = chartCandles[0].timestamp;
  const latestChartTs = chartCandles[chartCandles.length - 1].timestamp;
  const limitStartTimeMs =
    settings.historyDaysBack > 0
      ? latestChartTs - settings.historyDaysBack * 86_400_000
      : 0;

  // Check which timeframes are explicitly referenced as `originIpSource` by any `showBoxes` timeframe
  const referencedIpTfs = new Set<FlagProTimeframe>();
  for (const tf of TF_TOP_DOWN_ORDER) {
    const cfg = settings.timeframes[tf];
    if (
      cfg?.showBoxes &&
      cfg.originIpSource !== 'auto_htf' &&
      cfg.originIpSource !== 'self'
    ) {
      referencedIpTfs.add(cfg.originIpSource);
    }
  }

  const ipRegistry = new IndependentPivotRegistry(settings, safePoint);
  const activeBoxes: FlagBoxItem[] = [];
  const backgroundBoxes: FlagBoxItem[] = [];
  const pivotsByTf: Partial<Record<FlagProTimeframe, ZigZagPivot[]>> = {};

  // 1. Strict Top-Down MTF Cascade: 1W -> 1D -> 4h -> 1h -> 15m -> 5m -> 1m
  for (const tf of TF_TOP_DOWN_ORDER) {
    const tfCfg = settings.timeframes[tf];
    if (!tfCfg) continue;

    const isChartTf = tf === chartTf;
    const isReferencedAsIp = referencedIpTfs.has(tf);
    const needsCompute =
      tfCfg.showBoxes ||
      tfCfg.useAsIndepPivot ||
      isReferencedAsIp ||
      (isChartTf && settings.showChartZigZag);

    if (!needsCompute) continue;

    const tfSeries =
      isChartTf && chartCandles.length > 0
        ? chartCandles
        : mtfCandles[tf] && mtfCandles[tf]!.length > 0
        ? mtfCandles[tf]!
        : [];

    if (tfSeries.length < 5) continue;

    const pivots = buildAlternatingPivots(tfSeries, settings.zigzag, safePoint);
    pivotsByTf[tf] = pivots;

    if (!tfCfg.showBoxes && !tfCfg.useAsIndepPivot && !isReferencedAsIp) {
      ipRegistry.applyHtfLocksToLowerTimeframePivots(pivots, tf, tfSeries);
      continue;
    }

    const tfBoxes = detectTimeframeFlagBoxes({
      tf,
      pivots,
      tfCandles: tfSeries,
      chartCandles,
      chartTf,
      settings,
      ipRegistry,
      pointSize: safePoint,
      limitStartTimeMs,
      forceRegisterBoxEdgesAsIp: isReferencedAsIp,
    });

    if (tfCfg.showBoxes) {
      activeBoxes.push(...tfBoxes);
    } else {
      backgroundBoxes.push(...tfBoxes);
    }
  }

  let chartZigZag: ZigZagPivot[] = [];
  if (settings.showChartZigZag) {
    if ((TF_TOP_DOWN_ORDER as string[]).includes(chartTf)) {
      chartZigZag = pivotsByTf[chartTf as FlagProTimeframe] ?? [];
    } else {
      chartZigZag = buildAlternatingPivots(
        chartCandles,
        settings.zigzag,
        safePoint
      );
    }
  }

  // 2. Cross-TF & Same-TF `Origin` (Post-IP) & `LS` (Pre-IP) Pairing
  const allIndepPivots = ipRegistry.getAll();
  processOriginAndLSBoxes({
    boxes: activeBoxes,
    indepPivots: allIndepPivots,
    settings,
  });

  // Also resolve mitigation & naming on background HTF boxes (e.g. H4 when `showBoxes` is off)
  // so Fractal Multi-Timeframe Nesting Chains (`H4 ⊃ H1 ⊃ M5`) remain 100% aware of live parent HTF zones!
  if (backgroundBoxes.length > 0) {
    processOriginAndLSBoxes({
      boxes: backgroundBoxes,
      indepPivots: allIndepPivots,
      settings,
    });
    applyForwardExtensionAndSwaps({
      boxes: backgroundBoxes,
      chartCandles,
      chartTf,
      mtfCandles,
      settings,
      pipSize,
    });
    finalizeBoxLabelsAndStyles(backgroundBoxes, settings);
  }

  // 3. RS Origin Lines & RS Breakout Tags
  const rsLines = processRSLinesAndTags({
    boxes: activeBoxes,
    chartCandles,
    mtfCandles,
    settings,
  });

  // 4. Forward Mitigation Extension & Universal Swap Engine
  applyForwardExtensionAndSwaps({
    boxes: activeBoxes,
    chartCandles,
    chartTf,
    mtfCandles,
    settings,
    pipSize,
  });

  // 5. Final Role Naming (`Origin`, `LS`, `RS`, `Swap`, `Flag`) + Per-TF `visibleRoles` Check
  finalizeBoxLabelsAndStyles(activeBoxes, settings);

  // 5.5. Two-Layer Node Passport (`shortChartTitle` + `descriptionFa`) & 3 Structural Chains!
  const allComputedBoxes = [...backgroundBoxes, ...activeBoxes];
  buildBoxPassportsAndChains({
    activeBoxes,
    allComputedBoxes,
    settings,
    digits,
  });

  // 6. Trade Simulation (Active Chart Trades + Full 4-SL Unfiltered Dashboard Dataset)
  const { activeTrades, allEvaluatedTrades } = simulateFlagProTrades({
    boxes: activeBoxes,
    indepPivots: allIndepPivots,
    chartCandles,
    mtfCandles,
    settings,
    pointSize: safePoint,
    pipSize,
    digits,
  });

  // 7. Filter `visibleBoxes` according to per-TF `passesRoleFilter`, `boxDisplayFilter`, and `boxesVisible`
  let visibleBoxes: FlagBoxItem[] = [];
  if (settings.boxesVisible && settings.boxDisplayFilter !== 'none') {
    visibleBoxes = activeBoxes.filter((b) => {
      if (!b.passesRoleFilter) return false;
      if (settings.boxDisplayFilter === 'traded_only') {
        return b.hasTradeEntered;
      }
      if (settings.boxDisplayFilter === 'setups_only') {
        return b.rsTags.length > 0;
      }
      return true;
    });
  }

  const displayedIndepPivots = ipRegistry.getFilteredForDisplay();

  const wins = activeTrades.filter((t) => t.hitTP > 0).length;
  const losses = activeTrades.filter((t) => t.isClosed && t.hitTP === 0).length;
  const openTrades = activeTrades.filter((t) => !t.isClosed).length;
  const closedCount = wins + losses;
  const winRate =
    closedCount > 0 ? Number(((wins / closedCount) * 100).toFixed(1)) : 0;
  const netR = activeTrades.reduce((acc, t) => acc + t.realizedR, 0);

  return {
    symbol,
    chartTf,
    digits,
    pointSize: safePoint,
    pipSize,
    computedAtMs: Date.now(),
    minTimeMs: Math.max(firstChartTs, limitStartTimeMs || firstChartTs),
    maxTimeMs: latestChartTs,
    chartZigZag,
    boxes: activeBoxes,
    visibleBoxes,
    independentPivots: displayedIndepPivots,
    rsLines,
    trades: activeTrades,
    allEvaluatedTrades,
    activeSettings: settings,
    stats: {
      totalBoxes: activeBoxes.length,
      visibleBoxes: visibleBoxes.length,
      lockedIndepPivots: allIndepPivots.filter((p) => p.fromBoxEdgeLock).length,
      totalTrades: activeTrades.length,
      wins,
      losses,
      openTrades,
      winRate,
      netR,
    },
  };
}
