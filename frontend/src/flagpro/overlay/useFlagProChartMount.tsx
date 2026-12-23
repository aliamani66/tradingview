import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chart } from 'klinecharts';
import { X, Crosshair, Crown, ChevronLeft, ChevronRight, Eye } from 'lucide-react';
import { sliceCandlesAtReplayTime } from '../../services/replayEngine';
import { useChartStore } from '../../store/useChartStore';
import { Candle, LiveTick, ReplayState, SymbolInfo, Timeframe } from '../../types/chart';
import { backtestApi } from '../backtest/backtestApi';
import { EXIT_MODEL_SHORT_LABELS } from '../dashboard/nodeTypeTable';
import { loadMtfCandleBundle } from '../engine/mtfDataManager';
import { resolveExplanationNodes, type ExplanationOverlay } from '../engine/nodeExplanation';
import { emptyFlagProSnapshot } from '../engine/pipeline';
import { ChartWorkerClient } from './chartWorkerClient';
import {
  applyTradeLedger,
  createTradeLedger,
  TradeLedger,
  tradeLedgerScopeKey,
} from '../engine/tradeLedger';
import { HoveredFlagBoxState, useFlagProStore } from '../store/useFlagProStore';
import {
  LS_PENDING_SETTINGS_CMD_KEY,
  publishFlagProSnapshot,
  sendChartPong,
  subscribeFlagProSync,
} from '../sync/flagProSyncBus';
import { FlagBoxItem, FlagProSettings, SimulatedTradeSetup } from '../types';
import { SL_MODE_SHORT_LABELS_FA } from '../ui/zoneLockSummary';
import {
  ensureFlagProIndicatorRegistered,
  FLAGPRO_INDICATOR_NAME,
  getFlagProHitBoxAtPoint,
  setFlagProPaneRenderPayload,
} from './flagProCanvasLayer';
import { inspectWindowFor, journalInspectSpanFor, replayStartMs } from './inspectTrade';
import { tradesToInspectForBox } from '../engine/zoneLock';
import { formatEntryContextSummaryFa } from '../engine/entryContextEngine';

interface UseFlagProChartMountParams {
  paneId: string;
  chartRef: React.MutableRefObject<Chart | null>;
  containerRef: React.MutableRefObject<HTMLDivElement | null>;
  symbol: string;
  timeframe: string;
  candles: Candle[];
  symbolInfo?: Partial<SymbolInfo> | null;
  liveTick?: LiveTick | null;
  replay?: ReplayState | null;
  activeTool?: string | null;
  enableKeyboardShortcuts?: boolean;
}

type ClearFocusCallback = (() => void) & { __paneId?: string };

const TICK_THROTTLE_MS = 950;

// Only fields read directly by the renderer. A ledger-neutral setting can still affect detection.
const canvasOnly = new Set<keyof FlagProSettings>([
  'boxFillOpacity', 'showMiddleLine', 'showBoxLabels', 'showStructureLabels',
  'showTradeShading', 'autoDrawTrades', 'zigZagBullColor', 'zigZagBearColor',
  'showIndepPivotMarkers', 'showIndepPivotLabels', 'indepMarkerStyle',
  'indepMarkerColorMode', 'showRtpLines', 'showEngulfLabels',
]);

function needsRecompute(a: FlagProSettings, b: FlagProSettings) {
  for (const key of Object.keys({...a, ...b}) as (keyof FlagProSettings)[]) {
    if (a[key] !== b[key] && !canvasOnly.has(key)) return true;
  }
  return false;
}

export function useFlagProChartMount(params: UseFlagProChartMountParams) {
  const {
    paneId,
    chartRef,
    containerRef,
    symbol,
    timeframe,
    candles,
    symbolInfo,
    liveTick = null,
    replay = null,
    activeTool = null,
    enableKeyboardShortcuts = false,
  } = params;

  // Subscribe ONLY to settings so ChartContainer NEVER re-renders on hover, focus, or snapshot churn!
  const settings = useFlagProStore((s) => s.settings);

  const explanationRef = useRef<ExplanationOverlay | null>(null);
  const renderNonceRef = useRef<number>(1);
  const tradeLedgerRef = useRef<TradeLedger>(createTradeLedger());
  const clientRef = useRef<ChartWorkerClient | null>(null);
  const scopeRef = useRef('');
  const replayCursorRef = useRef(0);
  const replayTail = useRef(Promise.resolve());
  const mountedOnChartInstanceRef = useRef<Chart | null>(null);

  // Latest inputs & throttling refs for ultra-smooth zero-lag live tick updates
  const latestInputsRef = useRef({
    paneId,
    symbol,
    timeframe,
    candles,
    liveTick,
    replay,
    settings,
    digits: symbolInfo?.digits ?? 2,
    pointSize:
      symbolInfo?.point ??
      ((symbolInfo?.digits ?? 2) === 5
        ? 0.00001
        : (symbolInfo?.digits ?? 2) === 3
        ? 0.001
        : 0.01),
  });

  const digits = symbolInfo?.digits ?? 2;
  const pointSize =
    symbolInfo?.point ??
    (digits === 5 ? 0.00001 : digits === 3 ? 0.001 : 0.01);

  latestInputsRef.current = {
    paneId,
    symbol,
    timeframe,
    candles,
    liveTick,
    replay,
    settings,
    digits,
    pointSize,
  };

  const lastStructSigRef = useRef<string>('');
  const lastRunAtRef = useRef<number>(0);
  const lastRunPriceRef = useRef<number>(0);
  const lastBarHighRef = useRef<number>(0);
  const lastBarLowRef = useRef<number>(0);
  const throttleTimerRef = useRef<number | null>(null);
  const runGenerationRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      runGenerationRef.current++;
      clientRef.current?.close();
      clientRef.current = null;
      replayTail.current = Promise.resolve();
      lastStructSigRef.current = '';
      useFlagProStore.getState().setPaneComputing(paneId, false);
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
    };
  }, [paneId]);

  const executePipelineRef = useRef<(showSpinner: boolean) => void>(() => {});

  executePipelineRef.current = (showSpinner: boolean) => {
    const inp = latestInputsRef.current;
    const gen = ++runGenerationRef.current;
    const chart = chartRef.current;
    if (!chart) {
      clientRef.current?.close();
      clientRef.current = null;
      useFlagProStore.getState().setPaneComputing(inp.paneId, false);
      return;
    }

    ensureFlagProIndicatorRegistered();

    if (mountedOnChartInstanceRef.current !== chart) {
      try {
        chart.createIndicator(
          {
            name: FLAGPRO_INDICATOR_NAME,
            calcParams: [inp.paneId, renderNonceRef.current],
            styles: { tooltip: { showRule: 'none' } } as any,
          },
          true,
          { id: 'candle_pane' }
        );
        mountedOnChartInstanceRef.current = chart;
      } catch {}
    }

    const rawSeries =
      inp.candles.length > 0
        ? inp.candles
        : ((chart.getDataList?.() as unknown as Candle[]) || []);

    const activeReplayTimeMs =
      inp.replay?.isActive && !inp.replay.isSelectingCut && inp.replay.replayTimeMs > 0
        ? inp.replay.replayTimeMs : undefined;
    const effectiveCandles =
      inp.replay?.isActive &&
      !inp.replay.isSelectingCut &&
      inp.replay.replayTimeMs > 0 &&
      rawSeries.length > 0
        ? sliceCandlesAtReplayTime(
            rawSeries,
            inp.timeframe,
            inp.replay.replayTimeMs,
            inp.replay.subCandles,
            inp.replay.stepTimeframe
          ).visible
        : rawSeries.slice();

    // Queued forward steps belong to the same chart. Rewind and navigation invalidate
    // pending replies, even if a later request happens to return to the same symbol.
    const scope = JSON.stringify([inp.paneId, inp.symbol, inp.timeframe, inp.digits, inp.pointSize,
      !!inp.replay?.isActive, !!inp.replay?.isSelectingCut]);
    const cursor = activeReplayTimeMs ?? 0;
    if (scope !== scopeRef.current || cursor < replayCursorRef.current ||
        !inp.settings.enabled || effectiveCandles.length < 5) {
      clientRef.current?.close();
      clientRef.current = null;
      replayTail.current = Promise.resolve();
    }
    scopeRef.current = scope;
    replayCursorRef.current = cursor;

    const focusedId = useFlagProStore.getState().focusedBoxId;
    const curInspectedTrade = useFlagProStore.getState().inspectedTrade;
    const curInspectedTrades = useFlagProStore.getState().inspectedTrades;

    if (!inp.settings.enabled || effectiveCandles.length < 5) {
      const empty = emptyFlagProSnapshot(inp.symbol, inp.timeframe, inp.settings);
      setFlagProPaneRenderPayload(inp.paneId, {
        snapshot: empty,
        settings: inp.settings,
        focusedBoxId: focusedId,
        digits: inp.digits,
        inspectedTrade: curInspectedTrade,
        inspectedTrades: curInspectedTrades,
        replayTimeMs:
          inp.replay?.isActive && !inp.replay.isSelectingCut && inp.replay.replayTimeMs > 0
            ? inp.replay.replayTimeMs
            : undefined,
        isolatedChainBoxIds: useFlagProStore.getState().isolatedCausalChain?.boxIds ?? null,
      });
      useFlagProStore.getState().setPaneSnapshot(inp.paneId, empty);
      useFlagProStore.getState().setPaneComputing(inp.paneId, false);
      renderNonceRef.current += 1;
      try {
        chart.overrideIndicator(
          {
            name: FLAGPRO_INDICATOR_NAME,
            calcParams: [inp.paneId, renderNonceRef.current],
            styles: { tooltip: { showRule: 'none' } } as any,
          },
          'candle_pane'
        );
      } catch {}
      return;
    }

    if (showSpinner) {
      useFlagProStore.getState().setPaneComputing(inp.paneId, true);
    }

    const lastBar = effectiveCandles[effectiveCandles.length - 1];
    lastRunAtRef.current = Date.now();
    lastRunPriceRef.current = inp.liveTick?.bid || lastBar.close;
    lastBarHighRef.current = lastBar.high;
    lastBarLowRef.current = lastBar.low;

    const client = clientRef.current ??= new ChartWorkerClient();
    const run = async () => {
      if (clientRef.current !== client) return;
      const { mtfCandles, historicalSegments } = await loadMtfCandleBundle({
        symbol: inp.symbol,
        chartTf: inp.timeframe,
        chartCandles: effectiveCandles,
        settings: inp.settings,
        liveTick: inp.liveTick,
        replay: inp.replay,
        pointSize: inp.pointSize,
      });
      if (clientRef.current !== client || (!cursor && gen !== runGenerationRef.current)) return;
      const computed = await client.run({
        symbol: inp.symbol,
        chartTf: inp.timeframe,
        chartCandles: effectiveCandles,
        mtfCandles,
        historicalSegments,
        settings: inp.settings,
        pointSize: inp.pointSize,
        digits: inp.digits,
        focusedBoxId: useFlagProStore.getState().focusedBoxId,
        replayTimeMs: activeReplayTimeMs,
      });
      if (!computed || clientRef.current !== client || !isMountedRef.current) return;
      const latestInp = latestInputsRef.current;
      const curFocusId = useFlagProStore.getState().focusedBoxId;
      if (needsRecompute(inp.settings, latestInp.settings)) return;
      computed.activeSettings = latestInp.settings;

      // Entered trades are kept across recomputations. While the replay cut point is being picked
      // the chart shows candles after the replay clock, so nothing is recorded then.
      const isPickingCut = Boolean(latestInp.replay?.isActive && latestInp.replay.isSelectingCut);
      const execCandles =
        latestInp.settings.entryTimeframe === '5m'
          ? mtfCandles['5m'] ?? (latestInp.timeframe === '5m' ? effectiveCandles : undefined)
          : mtfCandles['1m'];
      const snap = isPickingCut
        ? computed
        : applyTradeLedger({
            ledger: tradeLedgerRef.current,
            snapshot: computed,
            nowMs: computed.maxTimeMs,
            scopeKey: tradeLedgerScopeKey(
              latestInp.symbol,
              latestInp.timeframe,
              latestInp.settings,
              Boolean(latestInp.replay?.isActive)
            ),
            exitCandles: execCandles && execCandles.length > 2 ? execCandles : effectiveCandles,
            settings: latestInp.settings,
            pointSize: computed.pointSize,
            pipSize: computed.pipSize,
          });

      // Keep all accepted decisions in the per-pane ledger. Do not let an older frame
      // replace the current one while the latest render is in flight.
      if (gen !== runGenerationRef.current) return;
      setFlagProPaneRenderPayload(latestInp.paneId, {
        snapshot: snap,
        settings: latestInp.settings,
        focusedBoxId: curFocusId,
        digits: latestInp.digits,
        inspectedTrade: useFlagProStore.getState().inspectedTrade,
        inspectedTrades: useFlagProStore.getState().inspectedTrades,
        replayTimeMs: activeReplayTimeMs,
        isolatedChainBoxIds: useFlagProStore.getState().isolatedCausalChain?.boxIds ?? null,
      });
      const store = useFlagProStore.getState();
      store.setPaneSnapshot(latestInp.paneId, snap);

      if (latestInp.paneId === 'pane-1') {
        publishFlagProSnapshot(snap);
      }

      const activeChart = chartRef.current;
      if (activeChart) {
        if (mountedOnChartInstanceRef.current !== activeChart) {
          try {
            activeChart.createIndicator(
              {
                name: FLAGPRO_INDICATOR_NAME,
                calcParams: [latestInp.paneId, renderNonceRef.current],
                styles: { tooltip: { showRule: 'none' } } as any,
              },
              true,
              { id: 'candle_pane' }
            );
            mountedOnChartInstanceRef.current = activeChart;
          } catch {}
        }
        renderNonceRef.current += 1;
        try {
          activeChart.overrideIndicator(
            {
              name: FLAGPRO_INDICATOR_NAME,
              calcParams: [latestInp.paneId, renderNonceRef.current],
              styles: { tooltip: { showRule: 'none' } } as any,
            },
            'candle_pane'
          );
        } catch {}
      }
    };
    const task = (cursor ? replayTail.current.then(run) : run())
      .catch(() => { /* Keep the last complete snapshot on a failed refresh. */ })
      .finally(() => {
        // A tick can supersede an initial request while inheriting its loading indicator.
        if (isMountedRef.current && gen === runGenerationRef.current &&
            useFlagProStore.getState().isComputingByPane[inp.paneId]) {
          useFlagProStore.getState().setPaneComputing(inp.paneId, false);
        }
      });
    if (cursor) replayTail.current = task;
  };

  // 1. Structural vs Intra-Bar Tick Effect (instant on settings/symbol/tf/new bar; 950ms throttle on tick jitter!)
  const firstCandleTs = candles[0]?.timestamp ?? 0;
  const lastCandle = candles[candles.length - 1];
  const lastCandleTs = lastCandle?.timestamp ?? 0;
  const prevSettingsRef = useRef(settings);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const structSig = `${paneId}|${symbol}|${timeframe}|${candles.length}|${firstCandleTs}|${lastCandleTs}|${
      replay?.isActive ? 1 : 0
    }|${replay?.isSelectingCut ? 1 : 0}|${replay?.replayTimeMs ?? 0}|${digits}|${pointSize}|${
      settings === useFlagProStore.getState().settings ? '' : 's'
    }`;

    const previous = prevSettingsRef.current;
    prevSettingsRef.current = settings;
    const invalidate = settings !== previous && needsRecompute(previous, settings);
    if (invalidate) {
      clientRef.current?.close();
      clientRef.current = null;
      replayTail.current = Promise.resolve();
    }
    const structChanged = structSig !== lastStructSigRef.current || invalidate;

    if (structChanged) {
      lastStructSigRef.current = structSig;
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      executePipelineRef.current(true);
      return;
    }

    if (!settings.enabled) return;
    if (settings !== previous) {
      const state = useFlagProStore.getState();
      const old = state.snapshotsByPane[paneId];
      if (old && old.symbol === symbol && old.chartTf === timeframe &&
          !needsRecompute(old.activeSettings, settings)) {
        const snapshot = {...old, activeSettings: settings};
        state.setPaneSnapshot(paneId, snapshot);
        setFlagProPaneRenderPayload(paneId, {
          snapshot, settings, digits, focusedBoxId: state.focusedBoxId,
          inspectedTrade: state.inspectedTrade, inspectedTrades: state.inspectedTrades,
          replayTimeMs: replay?.isActive && !replay.isSelectingCut ? replay.replayTimeMs : undefined,
          explanation: explanationRef.current,
          isolatedChainBoxIds: state.isolatedCausalChain?.boxIds ?? null,
        });
        if (paneId === 'pane-1') publishFlagProSnapshot(snapshot);
        try {
          chart.overrideIndicator({
            name: FLAGPRO_INDICATOR_NAME, calcParams: [paneId, ++renderNonceRef.current],
          }, 'candle_pane');
        } catch { /* The chart may have been disposed while settings changed. */ }
      }
    }

    // A settings update and a price tick can arrive in the same render.
    const tickPrice = liveTick?.bid ?? lastCandle?.close ?? 0;
    const barHigh = lastCandle?.high ?? tickPrice;
    const barLow = lastCandle?.low ?? tickPrice;
    const extremeExpanded =
      barHigh > lastBarHighRef.current || barLow < lastBarLowRef.current;
    const minPriceStep = Math.max(pointSize * 5, (barHigh - barLow) * 0.12);
    const movedEnough =
      Math.abs(tickPrice - lastRunPriceRef.current) >= minPriceStep;

    if (!extremeExpanded && !movedEnough) {
      return;
    }

    const elapsed = Date.now() - lastRunAtRef.current;
    if (elapsed >= TICK_THROTTLE_MS && throttleTimerRef.current === null) {
      executePipelineRef.current(false);
    } else if (throttleTimerRef.current === null) {
      const waitMs = Math.max(120, TICK_THROTTLE_MS - elapsed);
      throttleTimerRef.current = window.setTimeout(() => {
        throttleTimerRef.current = null;
        if (isMountedRef.current) {
          executePipelineRef.current(false);
        }
      }, waitMs);
    }
  }, [
    paneId,
    symbol,
    timeframe,
    candles.length,
    firstCandleTs,
    lastCandleTs,
    lastCandle?.high,
    lastCandle?.low,
    liveTick?.bid,
    replay?.isActive,
    replay?.isSelectingCut,
    replay?.replayTimeMs,
    settings,
    digits,
    pointSize,
    chartRef,
  ]);

  // Redraw just the canvas for inspection, focus, isolation and explanation changes.
  const redrawOverlay = useCallback(() => {
    const st = useFlagProStore.getState();
    const inp = latestInputsRef.current;
    const snap = st.snapshotsByPane[inp.paneId] ?? null;
    const activeReplayTs =
      inp.replay?.isActive && !inp.replay.isSelectingCut && inp.replay.replayTimeMs > 0
        ? inp.replay.replayTimeMs
        : undefined;
    setFlagProPaneRenderPayload(inp.paneId, {
      snapshot: snap,
      settings: st.settings,
      focusedBoxId: st.focusedBoxId,
      digits: inp.digits,
      inspectedTrade: st.inspectedTrade,
      inspectedTrades: st.inspectedTrades,
      replayTimeMs: activeReplayTs,
      explanation: explanationRef.current,
      isolatedChainBoxIds: st.isolatedCausalChain?.boxIds ?? null,
    });

    const chart = chartRef.current;
    const hasInspectOverlay = Boolean(st.inspectedTrade) || st.inspectedTrades.length > 0;
    if (chart) {
      if (hasInspectOverlay && mountedOnChartInstanceRef.current !== chart) {
        try {
          chart.createIndicator(
            {
              name: FLAGPRO_INDICATOR_NAME,
              calcParams: [inp.paneId, renderNonceRef.current],
              styles: { tooltip: { showRule: 'none' } } as any,
            },
            true,
            { id: 'candle_pane' }
          );
          mountedOnChartInstanceRef.current = chart;
        } catch {}
      }
      renderNonceRef.current += 1;
      try {
        chart.overrideIndicator(
          {
            name: FLAGPRO_INDICATOR_NAME,
            calcParams: [inp.paneId, renderNonceRef.current],
            styles: { tooltip: { showRule: 'none' } } as any,
          },
          'candle_pane'
        );
      } catch {}
    }
  }, [chartRef]);

  const onExplanationChange = useCallback((value: ExplanationOverlay | null) => {
    if (value === explanationRef.current) return;
    explanationRef.current = value;
    redrawOverlay();
  }, [redrawOverlay]);

  const onNavigate = useCallback((timeMs: number) => {
    chartRef.current?.scrollToTimestamp(timeMs, 220);
  }, [chartRef]);

  useEffect(() => useFlagProStore.subscribe((st, prev) => {
    if (st.focusedBoxId !== prev.focusedBoxId ||
        st.isolatedCausalChain !== prev.isolatedCausalChain ||
        st.inspectedTrade !== prev.inspectedTrade ||
        st.inspectedTrades !== prev.inspectedTrades) redrawOverlay();
  }), [redrawOverlay]);

  // Clear replay-inspected trade automatically when Bar Replay exits (normal mode stays active)
  const wasReplayActiveRef = useRef<boolean>(Boolean(replay?.isActive));
  useEffect(() => {
    if (paneId !== 'pane-1') return;
    const isNowActive = Boolean(replay?.isActive);
    if (wasReplayActiveRef.current && !isNowActive) {
      const st = useFlagProStore.getState();
      if (st.inspectedMode === 'replay' && (st.inspectedTrade || st.inspectedTrades.length > 0)) {
        st.clearInspectedTrades();
      }
    }
    wasReplayActiveRef.current = isNowActive;
  }, [paneId, replay?.isActive]);

  // Cleanup payload when component unmounts
  useEffect(() => {
    return () => {
      setFlagProPaneRenderPayload(paneId, null);
      useFlagProStore.getState().setPaneHoveredBox(paneId, null);
    };
  }, [paneId]);

  // 2. rAF-Coalesced Hover Tooltip & Click-to-Focus Box Inspector (Zero parent re-renders!)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !settings.enabled) {
      useFlagProStore.getState().setPaneHoveredBox(paneId, null);
      return;
    }

    let downPos: { x: number; y: number } | null = null;
    let rafId: number | null = null;
    let pendingEvent: { clientX: number; clientY: number } | null = null;

    const processHover = () => {
      rafId = null;
      const ev = pendingEvent;
      if (!ev) return;

      if (activeTool || explanationRef.current || downPos) {
        if (useFlagProStore.getState().hoveredBoxByPane[paneId]) {
          useFlagProStore.getState().setPaneHoveredBox(paneId, null);
        }
        return;
      }

      const rect = el.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const hit = getFlagProHitBoxAtPoint(paneId, px, py);
      const st = useFlagProStore.getState();
      const prev = st.hoveredBoxByPane[paneId];

      if (!hit) {
        if (prev) st.setPaneHoveredBox(paneId, null);
        return;
      }

      // Offset the hover card away from the cursor so it never blocks clicking/selecting chart boxes.
      const nextX = px + 356 <= rect.width ? px + 18 : Math.max(4, px - 346);
      const nextY = Math.max(4, Math.min(rect.height - 254, py + 14));

      if (
        prev &&
        prev.box.id === hit.id &&
        Math.hypot(nextX - prev.x, nextY - prev.y) < 16
      ) {
        return;
      }

      const snap = st.snapshotsByPane[paneId];
      const trade =
        (snap
          ? tradesToInspectForBox(snap.trades, snap.allEvaluatedTrades, hit.id, st.settings.zoneLock)[0]
          : undefined) ?? null;

      st.setPaneHoveredBox(paneId, {
        box: hit,
        trade,
        x: nextX,
        y: nextY,
      });
    };

    const onMouseMove = (e: MouseEvent) => {
      pendingEvent = { clientX: e.clientX, clientY: e.clientY };
      if (rafId === null) {
        rafId = window.requestAnimationFrame(processHover);
      }
    };

    const onMouseLeave = (event: MouseEvent) => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      pendingEvent = null;
      if ((event.relatedTarget as Element | null)?.closest?.('[data-flagpro-hover]')) return;
      if (useFlagProStore.getState().hoveredBoxByPane[paneId]) {
        useFlagProStore.getState().setPaneHoveredBox(paneId, null);
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0 && !activeTool) {
        downPos = { x: e.clientX, y: e.clientY };
      } else {
        downPos = null;
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (!downPos || e.button !== 0 || activeTool) return;
      const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      downPos = null;
      if (dist > 4) return;

      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const hit = getFlagProHitBoxAtPoint(paneId, px, py);
      if (hit) {
        const st = useFlagProStore.getState();
        st.setFocusedBoxId(st.focusedBoxId === hit.id ? null : hit.id);
      }
    };

    el.addEventListener('mousemove', onMouseMove);
    el.addEventListener('mouseleave', onMouseLeave);
    el.addEventListener('mousedown', onMouseDown);
    el.addEventListener('mouseup', onMouseUp);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      el.removeEventListener('mousemove', onMouseMove);
      el.removeEventListener('mouseleave', onMouseLeave);
      el.removeEventListener('mousedown', onMouseDown);
      el.removeEventListener('mouseup', onMouseUp);
    };
  }, [paneId, containerRef, settings.enabled, activeTool]);

  // 3. Keyboard Shortcut (`Alt + B` toggles boxes visibility; `Escape` exits Focus Mode)
  useEffect(() => {
    if (!enableKeyboardShortcuts) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInput) return;

      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        useFlagProStore.getState().toggleBoxesVisible();
      } else if (e.key === 'Escape') {
        const fp = useFlagProStore.getState();
        if (fp.isolatedCausalChain) {
          fp.clearIsolatedCausalChain();
        }
        if (fp.focusedBoxId) {
          fp.setFocusedBoxId(null);
        }
        if (fp.inspectedTrade || fp.inspectedTrades.length > 0) {
          fp.clearInspectedTrades();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableKeyboardShortcuts]);

  // 4. Listen for Two-Way Live Sync Commands from the Separate Dashboard Browser Tab
  useEffect(() => {
    if (paneId !== 'pane-1') return;

    useFlagProStore.getState().hydratePendingExternalSettingsPatch();

    const onWindowFocus = () => {
      useFlagProStore.getState().hydratePendingExternalSettingsPatch();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        useFlagProStore.getState().hydratePendingExternalSettingsPatch();
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === LS_PENDING_SETTINGS_CMD_KEY) {
        useFlagProStore.getState().hydratePendingExternalSettingsPatch();
      }
    };

    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('storage', onStorage);

    const unsub = subscribeFlagProSync((msg) => {
      if (msg.type === 'chart_ping') {
        sendChartPong(useChartStore.getState().symbol);
      } else if (msg.type === 'apply_settings_to_chart') {
        useFlagProStore
          .getState()
          .applyExternalSettingsPatch(msg.settingsPatch);
      } else if (msg.type === 'focus_box_on_chart') {
        useFlagProStore.getState().setFocusedBoxId(msg.boxId);
        const chart = chartRef.current;
        if (chart && msg.entryTimeMs > 0) {
          try {
            chart.scrollToTimestamp(msg.entryTimeMs, 260);
          } catch {}
        }
      } else if (msg.type === 'inspect_backtest_trade') {
        void (async () => {
          const { symbol: targetSymbol, trade, mode } = msg;
          const inspectMode = mode === 'normal' ? 'normal' : 'replay';
          const win = inspectWindowFor(trade);
          try {
            await backtestApi.inspectWindow(targetSymbol, win.fromMs, win.toMs);
          } catch (err) {
            if (inspectMode === 'replay') {
              useChartStore
                .getState()
                .showToast(
                  'error',
                  `خطا در آماده‌سازی پنجره معامله روی چارت: ${
                    err instanceof Error ? err.message : String(err)
                  }`
                );
              return;
            }
          }

          const cs = useChartStore.getState();
          const intradayTfs = new Set(['1m', '5m', '15m', '30m', '1h']);
          const targetTf = (trade.tf || cs.timeframe || '5m') as Timeframe;
          const enrichedTrade = {
            ...trade,
            ...(msg.exitModel ? { inspectExitModel: msg.exitModel } : {}),
            ...(msg.slMode ? { inspectSlMode: msg.slMode } : {}),
          } as typeof trade;

          if (inspectMode === 'normal') {
            try {
              await cs.openHistoricalWindowNormal({
                symbol: targetSymbol || cs.symbol,
                timeframe: targetTf,
                centerTs: trade.entryTimeMs,
                beforeBars: 400,
                afterBars: 1500,
                scrollToTs: trade.entryTimeMs,
              });
            } catch (err) {
              useChartStore
                .getState()
                .showToast(
                  'error',
                  `خطا در بارگذاری کندل‌های معامله در حالت عادی: ${
                    err instanceof Error ? err.message : String(err)
                  }`
                );
              return;
            }
            useFlagProStore.getState().setInspectedTrade(enrichedTrade, 'normal');
            const chart = chartRef.current;
            if (chart && trade.entryTimeMs > 0) {
              requestAnimationFrame(() => {
                try {
                  chart.scrollToTimestamp(trade.entryTimeMs, 220);
                } catch {}
              });
            }
            useChartStore
              .getState()
              .showToast('info', `نمایش عادی معامله «${trade.nodeName || trade.nodeTypeKey}» روی چارت فعال شد.`);
            return;
          }

          if (targetSymbol && cs.symbol !== targetSymbol) {
            cs.setSymbol(targetSymbol);
          }
          if (intradayTfs.has(targetTf)) {
            if (useChartStore.getState().timeframe !== targetTf) {
              useChartStore.setState({ timeframe: targetTf });
            }
            await useChartStore.getState().startReplayFromDate(replayStartMs(trade));
          } else {
            if (useChartStore.getState().timeframe !== '1m') {
              useChartStore.setState({ timeframe: '1m' });
            }
            await useChartStore.getState().startReplayFromDate(replayStartMs(trade));
            useChartStore.getState().setTimeframe(targetTf);
            await useChartStore.getState().reloadReplayForTimeframe(targetTf);
          }
          useFlagProStore.getState().setInspectedTrade(enrichedTrade, 'replay');

          const chart = chartRef.current;
          if (chart && trade.entryTimeMs > 0) {
            requestAnimationFrame(() => {
              try {
                chart.scrollToTimestamp(trade.entryTimeMs, 220);
              } catch {}
            });
          }
          useChartStore
            .getState()
            .showToast('info', `بازبینی معامله «${trade.nodeName || trade.nodeTypeKey}» در حالت ریپلی فعال شد.`);
        })();
      } else if (msg.type === 'show_journal_trades_on_chart') {
        void (async () => {
          const sorted = [...(msg.trades || [])].sort(
            (a, b) => a.entryTimeMs - b.entryTimeMs
          );
          const span = journalInspectSpanFor(sorted);
          if (!span) return;

          const cs = useChartStore.getState();
          const targetSymbol = msg.symbol || cs.symbol;
          try {
            await backtestApi.inspectWindow(targetSymbol, span.fromMs, span.toMs);
          } catch {}

          const loaded = cs.candles;
          const firstLoaded = loaded[0]?.timestamp ?? 0;
          const lastLoaded = loaded[loaded.length - 1]?.timestamp ?? 0;
          const alreadyCoversWindow =
            !cs.replay.isActive &&
            cs.symbol === targetSymbol &&
            loaded.length > 0 &&
            span.minEntryMs >= firstLoaded &&
            span.focusEntryTimeMs <= lastLoaded;

          if (!alreadyCoversWindow) {
            try {
              await cs.openHistoricalWindowNormal({
                symbol: targetSymbol,
                timeframe: cs.timeframe,
                centerTs: span.anchorTimeMs,
                beforeBars: 3000,
                afterBars: 5000,
                scrollToTs: span.focusEntryTimeMs,
              });
            } catch (err) {
              useChartStore
                .getState()
                .showToast(
                  'error',
                  `خطا در بارگذاری کندل‌های معاملات ژورنال: ${
                    err instanceof Error ? err.message : String(err)
                  }`
                );
              return;
            }
          }

          useFlagProStore.getState().setInspectedTrades(sorted, 'normal', sorted.length - 1);
          const chart = chartRef.current;
          if (chart && span.focusEntryTimeMs > 0) {
            requestAnimationFrame(() => {
              try {
                chart.scrollToTimestamp(span.focusEntryTimeMs, 220);
              } catch {}
            });
          }
          useChartStore
            .getState()
            .showToast('success', `${sorted.length} معاملهٔ ژورنال روی چارت (حالت عادی) نمایش داده شد.`);
        })();
      }
    }, false);
    return () => {
      unsub();
      window.removeEventListener('focus', onWindowFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [paneId, chartRef]);

  const clearFocus = useCallback(() => {
    useFlagProStore.getState().setFocusedBoxId(null);
  }, []) as ClearFocusCallback;
  clearFocus.__paneId = paneId;

  // Return static null placeholders so hover/focus NEVER re-renders host ChartContainer/SecondaryChartPane!
  return {
    hoveredBox: null as HoveredFlagBoxState | null,
    focusedBoxId: null as string | null,
    clearFocus,
    onExplanationChange,
    onNavigate,
    digits,
    paneId,
  };
}

/**
 * Isolated floating HUD for Hover Tooltip & Focus Banner.
 * Subscribes directly to store state so hover/focus only re-renders this tiny HUD component!
 */
export const FlagProChartHud: React.FC<{
  hoveredBox?: {
    box: FlagBoxItem;
    trade: SimulatedTradeSetup | null;
    x: number;
    y: number;
  } | null;
  focusedBoxId?: string | null;
  focusedBox?: FlagBoxItem | null;
  onClearFocus: ClearFocusCallback;
  onExplanationChange?: (overlay: ExplanationOverlay | null) => void;
  onNavigate?: (timeMs: number) => void;
  digits: number;
  paneId?: string;
}> = ({
  hoveredBox: propHoveredBox,
  focusedBoxId: propFocusedBoxId,
  focusedBox: propFocusedBox,
  onClearFocus,
  onExplanationChange,
  onNavigate,
  digits,
  paneId: propPaneId,
}) => {
  const resolvedPaneId =
    propPaneId || onClearFocus.__paneId || 'pane-1';

  const storeHoveredBox = useFlagProStore(
    (s) => s.hoveredBoxByPane[resolvedPaneId] ?? null
  );
  const storeFocusedBoxId = useFlagProStore((s) => s.focusedBoxId);
  const isolatedCausalChain = useFlagProStore((s) => s.isolatedCausalChain);
  const toggleIsolatedCausalChain = useFlagProStore((s) => s.toggleIsolatedCausalChain);
  const clearIsolatedCausalChain = useFlagProStore((s) => s.clearIsolatedCausalChain);
  const inspectedTrade = useFlagProStore((s) => s.inspectedTrade);
  const inspectedTrades = useFlagProStore((s) => s.inspectedTrades);
  const inspectedMode = useFlagProStore((s) => s.inspectedMode);
  const inspectedFocusIndex = useFlagProStore((s) => s.inspectedFocusIndex);
  const timeframeSettings = useFlagProStore((s) => s.settings.timeframes);
  const slModeSetting = useFlagProStore((s) => s.settings.slMode);

  const hoveredBox = propHoveredBox ?? storeHoveredBox;
  const focusedBoxId = propFocusedBoxId ?? storeFocusedBoxId;

  const jumpToJournalTradeAt = useCallback((nextIdx: number) => {
    const st = useFlagProStore.getState();
    const list = st.inspectedTrades;
    if (list.length === 0) return;
    const clamped = Math.max(0, Math.min(nextIdx, list.length - 1));
    st.setInspectedFocusIndex(clamped);
    const target = list[clamped];
    if (!target || target.entryTimeMs <= 0) return;
    const cs = useChartStore.getState();
    const bars = cs.candles;
    const inLoaded =
      bars.length > 0 &&
      target.entryTimeMs >= bars[0].timestamp &&
      target.entryTimeMs <= bars[bars.length - 1].timestamp;
    if (inLoaded) {
      cs.bridge.scrollToTimestamp?.(target.entryTimeMs);
    } else {
      void cs.openHistoricalWindowNormal({
        symbol: cs.symbol,
        timeframe: cs.timeframe,
        centerTs: target.entryTimeMs,
        beforeBars: 1500,
        afterBars: 2500,
        scrollToTs: target.entryTimeMs,
      });
    }
  }, []);

  const storeFocusedBox = useFlagProStore((s) => {
    if (!focusedBoxId) return null;
    const paneSnap = s.snapshotsByPane[resolvedPaneId];
    const paneHit = paneSnap?.boxes.find((b) => b.id === focusedBoxId);
    if (paneHit) return paneHit;
    for (const snap of Object.values(s.snapshotsByPane)) {
      const hit = snap?.boxes.find((b) => b.id === focusedBoxId);
      if (hit) return hit;
    }
    return null;
  });

  const focusedBox = propFocusedBox ?? storeFocusedBox;
  const focusedTrade = useFlagProStore((s) => {
    if (!focusedBoxId) return null;
    const paneSnap = s.snapshotsByPane[resolvedPaneId];
    const paneHit =
      paneSnap?.trades.find((t) => t.boxId === focusedBoxId) ??
      paneSnap?.allEvaluatedTrades?.find((t) => t.boxId === focusedBoxId);
    if (paneHit) return paneHit;
    for (const snap of Object.values(s.snapshotsByPane)) {
      const hit =
        snap?.trades.find((t) => t.boxId === focusedBoxId) ??
        snap?.allEvaluatedTrades?.find((t) => t.boxId === focusedBoxId);
      if (hit) return hit;
    }
    return null;
  });
  const passport = hoveredBox?.box.passport;
  const focusedPassport = focusedBox?.passport;
  const [details, setDetails] = useState<{
    rootId: string; focusId: string | null; selectedIndex: number;
  } | null>(null);
  const snapshot = useFlagProStore(s =>
    (focusedPassport || passport || details) ? s.snapshotsByPane[resolvedPaneId] : undefined
  );
  const focusRows = useMemo(() => resolveExplanationNodes(focusedBox, snapshot), [focusedBox, snapshot]);
  const hoverRows = useMemo(() => resolveExplanationNodes(hoveredBox?.box, snapshot), [hoveredBox?.box, snapshot]);
  // Keep the panel alive after leaving the hover card. Refresh from the current
  // pane so a replay rewind can never keep an old pivot or ancestor on screen.
  const rootId = details?.focusId === focusedBoxId ? details?.rootId : null;
  const rows = useMemo(() => {
    if (!rootId) return [];
    if (focusedBox?.id === rootId) return focusRows;
    const box = snapshot?.boxes.find(b => b.id === rootId);
    if (box) return resolveExplanationNodes(box, snapshot);
    return !snapshot && hoveredBox?.box.id === rootId ? hoverRows : [];
  }, [rootId, focusedBox, focusRows, snapshot, hoveredBox?.box.id, hoverRows]);
  const open = rows.length > 0;
  const selectedIndex = details?.selectedIndex ?? -1;
  useEffect(() => {
    if (details && !open) setDetails(null);
    onExplanationChange?.(open ? { nodes: rows, selectedIndex } : null);
  }, [details, open, rows, selectedIndex, onExplanationChange]);
  useEffect(() => () => onExplanationChange?.(null), [onExplanationChange]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setDetails(null);
    };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [open]);
  const explanationButton = (id: string) => (
    <button
      type="button" aria-label="اجزای توضیح" aria-expanded={rootId === id && open}
      className="ms-2 inline-flex items-center gap-1 rounded border border-cyan-400/40 bg-cyan-400/10 px-1.5 py-0.5 text-cyan-200 hover:bg-cyan-400/20"
      onClick={() => {
        useFlagProStore.getState().setPaneHoveredBox(resolvedPaneId, null);
        setDetails(rootId === id ? null : { rootId: id, focusId: focusedBoxId, selectedIndex: -1 });
      }}
    >
      <Eye className="h-3 w-3" /> اجزای توضیح
    </button>
  );
  const showInspectBanner =
    resolvedPaneId === 'pane-1' && (inspectedTrades.length > 0 || Boolean(inspectedTrade));
  const currentInspectTrade =
    inspectedTrades.length > 0
      ? inspectedTrades[Math.min(inspectedFocusIndex, inspectedTrades.length - 1)]
      : inspectedTrade;
  const inspectCtxFa = currentInspectTrade
    ? formatEntryContextSummaryFa(currentInspectTrade, currentInspectTrade.appliedSlMode ?? slModeSetting)
    : null;
  const focusCtxFa = focusedTrade
    ? formatEntryContextSummaryFa(focusedTrade, focusedTrade.appliedSlMode ?? slModeSetting)
    : null;

  return (
    <>
      {showInspectBanner && currentInspectTrade && (
        <div
          dir="rtl"
          className="absolute top-2.5 left-1/2 -translate-x-1/2 z-[29] max-w-[94%] rounded-lg bg-[#131722]/95 border border-[#38bdf8]/70 px-3 py-1.5 text-[11px] text-[#d1d4dc] shadow-xl flex flex-wrap items-center gap-2.5"
        >
          <span className="inline-flex items-center gap-1.5 font-bold text-[#38bdf8]">
            <Eye className="w-3.5 h-3.5 shrink-0" />
            <span>
              {inspectedTrades.length > 1
                ? `معاملات ژورنال روی چارت (${inspectedTrades.length} معامله)`
                : inspectedMode === 'normal'
                ? 'نمایش معامله (حالت عادی)'
                : 'بازبینی معامله (حالت ریپلی)'}
            </span>
          </span>
          <span dir="ltr" className="font-mono text-[10.5px] text-white font-semibold">
            {currentInspectTrade.nodeName || currentInspectTrade.nodeTypeKey || currentInspectTrade.roleTag}
          </span>
          {inspectCtxFa && (
            <span className="text-[10px] text-[#7dd3fc]">{inspectCtxFa}</span>
          )}
          {inspectedTrades.length > 1 && (
            <div className="inline-flex items-center gap-1 border-r border-[#2a2e39] pr-2">
              <button
                type="button"
                disabled={inspectedFocusIndex <= 0}
                onClick={() => jumpToJournalTradeAt(inspectedFocusIndex - 1)}
                title="معامله قبلی"
                className="p-0.5 rounded hover:bg-[#2a2e39] disabled:opacity-35 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <span dir="ltr" className="font-mono text-[10.5px] text-[#9598a1]">
                {inspectedFocusIndex + 1} / {inspectedTrades.length}
              </span>
              <button
                type="button"
                disabled={inspectedFocusIndex >= inspectedTrades.length - 1}
                onClick={() => jumpToJournalTradeAt(inspectedFocusIndex + 1)}
                title="معامله بعدی"
                className="p-0.5 rounded hover:bg-[#2a2e39] disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => useFlagProStore.getState().clearInspectedTrades()}
            title="بستن نمایش معاملات (Esc)"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#2a2e39]/80 hover:bg-[#f43f5e]/20 text-[#d1d4dc] hover:text-[#fb7185] text-[10.5px] cursor-pointer"
          >
            <X className="w-3 h-3" />
            <span>بستن</span>
          </button>
        </div>
      )}

      {focusedBoxId && (
        <div
          dir="rtl"
          className="absolute top-2.5 left-1/2 -translate-x-1/2 z-[28] max-w-[92%] rounded-lg bg-[#131722]/95 border border-[#ffd700]/70 px-3 py-1.5 text-[11px] text-[#d1d4dc] shadow-xl space-y-1"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 text-[#ffd700]">
              <Crosshair className="w-3.5 h-3.5 shrink-0" />
              <span className="font-bold">
                {focusedPassport?.shortChartTitle ||
                  focusedBox?.displayLabel ||
                  'حالت تمرکز روی گره'}
              </span>
              {focusedPassport && focusedPassport.swapGeneration > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-[#00bcd4]/20 text-[#00e5ff] text-[10px] font-mono">
                  سواپ نسل {focusedPassport.swapGeneration}
                </span>
              )}
              {(focusedPassport || focusedBox) && (() => {
                const focusReactionCount =
                  focusedPassport?.reactionCount ??
                  focusedBox?.reactionCount ??
                  focusedBox?.reactions?.length ??
                  0;
                return (
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                      focusReactionCount === 0
                        ? 'bg-[#089981]/20 text-[#089981]'
                        : 'bg-[#ffd700]/20 text-[#ffd700]'
                    }`}
                  >
                    {focusReactionCount === 0
                      ? 'بدون واکنش (۰ بار)'
                      : `⚡ ${focusReactionCount} بار واکنش`}
                  </span>
                );
              })()}
            </div>
            <button
              type="button"
              onClick={onClearFocus}
              title="خروج از حالت تمرکز (Esc)"
              className="p-0.5 rounded-full hover:bg-[#2a2e39] text-[#d1d4dc] hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {focusedBox?.isFrozenTradeBox && (
            <div className="text-[10.5px] text-[#f59e0b] border-t border-[#2a2e39] pt-1">
              ✂ این گره بعداً حذف شد، ولی معامله‌اش قبل از حذف انجام شده است.
            </div>
          )}

          {focusedPassport && (
            <div className="text-[10.5px] leading-relaxed border-t border-[#2a2e39] pt-1 space-y-0.5">
              <div className="text-white font-medium">
                {focusedPassport.descriptionFa}
                {focusedBox && focusRows.length > 0 && explanationButton(focusedBox.id)}
              </div>
              {focusedPassport.reactedByIps && focusedPassport.reactedByIps.length > 0 && (
                <div className="text-[#ff9800] font-semibold text-[10px]">
                  🎯 پیوت مستقل واکنش‌داده به این گره:{' '}
                  <bdi dir="ltr" className="font-mono text-white">
                    {focusedPassport.reactedByIps
                      .map(
                        (r) =>
                          `IP-${r.isHigh ? 'H' : 'L'}(${r.tfTags.join(',')}) @ ${r.price.toFixed(digits)} [${r.moveAfterPips}p]`
                      )
                      .join(' · ')}
                  </bdi>
                </div>
              )}
              {focusedPassport.reactions.length > 0 && (
                <div className="text-[#ffd700] font-semibold text-[10px]">
                  ⚡ واکنش‌های گره ({focusedPassport.reactionCount} بار واکنش):{' '}
                  <bdi dir="ltr" className="font-mono text-white">
                    {focusedPassport.reactions
                      .map(
                        (r) =>
                          `${r.pivotLabel} @ ${new Date(r.timestampMs).toISOString().slice(5, 16).replace('T', ' ')} [${r.movePips}p]`
                      )
                      .join(' · ')}
                  </bdi>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-[#9598a1]">
                {focusedBox &&
                focusedPassport.swapChainBranches &&
                focusedPassport.swapChainBranches.length > 1 ? (
                  <div className="flex flex-col gap-0.5 w-full">
                    {focusedPassport.swapChainBranches.map((br, idx) => {
                      const isBranchIsolated = Boolean(
                        isolatedCausalChain &&
                          isolatedCausalChain.boxIds.length === br.boxIds.length &&
                          isolatedCausalChain.boxIds.every((id, i) => id === br.boxIds[i])
                      );
                      return (
                        <span key={idx} className="inline-flex flex-wrap items-center gap-1.5">
                          <span>
                            علّی (شاخه {idx + 1}):{' '}
                            <bdi dir="ltr" className="font-mono text-[#00e5ff]">
                              {br.text}
                            </bdi>
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              if (isBranchIsolated) {
                                clearIsolatedCausalChain();
                              } else {
                                toggleIsolatedCausalChain(focusedBox.id, br.boxIds);
                              }
                            }}
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-semibold transition-colors cursor-pointer ${
                              isBranchIsolated
                                ? 'bg-[#00e5ff]/20 border-[#00e5ff] text-[#00e5ff]'
                                : 'bg-[#1e222d] border-[#2a2e39] text-[#d1d4dc] hover:border-[#00e5ff]/70 hover:text-white'
                            }`}
                          >
                            <Eye className="w-3 h-3 shrink-0" />
                            <span>
                              {isBranchIsolated ? 'نمایش همه (خروج از زنجیره)' : 'نمایش زنجیره'}
                            </span>
                          </button>
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>
                      علّی:{' '}
                      <bdi dir="ltr" className="font-mono text-[#00e5ff]">
                        {focusedPassport.causalChainText}
                      </bdi>
                    </span>
                    {focusedBox && (() => {
                      const chainIds =
                        focusedPassport.causalChainBoxIds && focusedPassport.causalChainBoxIds.length > 0
                          ? focusedPassport.causalChainBoxIds
                          : [focusedBox.id];
                      const isIsolated = Boolean(
                        isolatedCausalChain &&
                          (isolatedCausalChain.rootBoxId === focusedBox.id ||
                            isolatedCausalChain.boxIds.includes(focusedBox.id))
                      );
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            if (isIsolated) {
                              clearIsolatedCausalChain();
                            } else {
                              toggleIsolatedCausalChain(focusedBox.id, chainIds);
                            }
                          }}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-semibold transition-colors cursor-pointer ${
                            isIsolated
                              ? 'bg-[#00e5ff]/20 border-[#00e5ff] text-[#00e5ff]'
                              : 'bg-[#1e222d] border-[#2a2e39] text-[#d1d4dc] hover:border-[#00e5ff]/70 hover:text-white'
                          }`}
                        >
                          <Eye className="w-3 h-3 shrink-0" />
                          <span>{isIsolated ? 'نمایش همه (خروج از زنجیره)' : 'نمایش زنجیره'}</span>
                        </button>
                      );
                    })()}
                  </span>
                )}
                <span>
                  تودرتو:{' '}
                  <bdi
                    dir="ltr"
                    className={`font-mono ${
                      focusedPassport.mtfAlignment === 'aligned'
                        ? 'text-[#089981]'
                        : focusedPassport.mtfAlignment === 'counter'
                        ? 'text-[#f59e0b]'
                        : 'text-[#d1d4dc]'
                    }`}
                  >
                    {focusedPassport.fractalChainText}
                  </bdi>
                </span>
              </div>
            </div>
          )}
          {focusCtxFa && (
            <div className="text-[10px] text-[#7dd3fc] leading-snug">
              🧭 زمینهٔ ورود: {focusCtxFa}
            </div>
          )}
        </div>
      )}

      {open && details && (
        <div dir="rtl" role="dialog" aria-label="اجزای توضیح گره"
          className="absolute bottom-8 right-3 z-[31] w-[320px] max-w-[94%] max-h-[55%] overflow-y-auto rounded-lg border border-cyan-400/50 bg-[#131722]/95 text-[11px] text-slate-100 shadow-xl">
          <div className="sticky top-0 flex items-center justify-between gap-2 border-b border-[#363a45] bg-[#131722] px-3 py-2">
            <span className="font-bold text-cyan-200">اجزای توضیح · <bdi>{rows[0].title}</bdi></span>
            <button type="button" aria-label="بستن اجزای توضیح" onClick={() => setDetails(null)}
              className="rounded p-1 hover:bg-slate-700"><X className="h-4 w-4" /></button>
          </div>
          {rows.map((row, i) => (
            <button type="button" key={i} data-box-id={row.box.id} aria-pressed={i === selectedIndex}
              className={`flex w-full items-start gap-2 border-b border-[#2a2e39] px-3 py-2 text-right hover:bg-slate-700/60 ${i === selectedIndex ? 'bg-cyan-900/50' : ''}`}
              onClick={() => {
                setDetails({ ...details, selectedIndex: i });
                onNavigate?.(row.timeMs);
              }}>
              <span className={`min-w-5 rounded text-center font-mono font-bold text-slate-950 ${i === selectedIndex ? 'bg-white' : 'bg-cyan-300'}`}>{i + 1}</span>
              <span className="space-y-0.5">
                <bdi className="block font-semibold">{row.title}{row.price != null && ` @ ${row.price.toFixed(digits)}`}</bdi>
                <span className="block text-slate-300">
                  <bdi>{row.tfTag}</bdi> · {row.isBullish ? 'صعودی' : 'نزولی'} · <bdi>{row.role}</bdi>
                  {row.generation > 0 && ` · سواپ نسل ${row.generation}`}
                </span>
                <span className="block text-cyan-200">{row.reason}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {!open && hoveredBox && (() => {
        const hoverReactions = passport?.reactions ?? hoveredBox.box.reactions ?? [];
        const hoverReactionCount =
          passport?.reactionCount ??
          hoveredBox.box.reactionCount ??
          hoverReactions.length;
        const hoverStatusBadge = hoveredBox.box.isFrozenTradeBox
          ? { label: 'حذف‌شده', cls: 'bg-[#f59e0b]/20 text-[#f59e0b]' }
          : hoveredBox.box.isMitigated
          ? { label: 'مصرف‌شده (Mitigated)', cls: 'bg-[#787b86]/20 text-[#9598a1]' }
          : hoverReactionCount > 0
          ? { label: 'تست‌شده (Tested)', cls: 'bg-[#ffd700]/20 text-[#ffd700]' }
          : { label: 'تازه (Fresh)', cls: 'bg-[#089981]/20 text-[#089981]' };
        return (
        <div
          dir="rtl"
          style={{ left: hoveredBox.x, top: hoveredBox.y }}
          data-flagpro-hover={resolvedPaneId}
          onMouseLeave={() => useFlagProStore.getState().setPaneHoveredBox(resolvedPaneId, null)}
          className={`absolute z-[29] ${hoverRows.length ? 'pointer-events-auto' : 'pointer-events-none'} w-[328px] max-h-[min(250px,100%)] overflow-y-auto rounded-md bg-[#131722]/95 border border-[#363a45] p-2.5 shadow-2xl text-[11px] text-[#d1d4dc] space-y-1.5`}
        >
          {/* Layer 1: Concise Node Title + Fresh/Tested/Mitigated Badge */}
          <div className="flex items-center justify-between border-b border-[#2a2e39] pb-1">
            <span
              dir="ltr"
              className="font-bold text-[12px]"
              style={{ color: hoveredBox.box.drawColor }}
            >
              {passport?.shortChartTitle || hoveredBox.box.displayLabel}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${hoverStatusBadge.cls}`}
            >
              {hoverStatusBadge.label}
            </span>
          </div>

          {hoveredBox.box.isFrozenTradeBox && (
            <div className="rounded bg-[#f59e0b]/10 border border-[#f59e0b]/40 px-2 py-1 text-[10.5px] leading-relaxed text-[#f59e0b]">
              ✂ این گره بعداً حذف شد
              {hoveredBox.box.removedAtMs ? (
                <>
                  {' '}
                  (<bdi dir="ltr" className="font-mono">
                    {new Date(hoveredBox.box.removedAtMs).toISOString().slice(5, 16).replace('T', ' ')}
                  </bdi>)
                </>
              ) : null}
              ، ولی معامله‌اش قبل از حذف انجام شده است.
            </div>
          )}

          {/* Layer 2: Full Persian Node Passport Description */}
          {passport && (
            <div className="rounded bg-[#1e222d]/90 border border-[#2a2e39] px-2 py-1 text-[10.5px] leading-relaxed text-white">
              {passport.descriptionFa}
              {hoverRows.length > 0 && explanationButton(hoveredBox.box.id)}
            </div>
          )}

          <div className="flex justify-between text-[#9598a1] text-[10.5px]">
            <span>سقف / کف گره:</span>
            <span dir="ltr" className="font-mono text-white">
              {hoveredBox.box.top.toFixed(digits)} /{' '}
              {hoveredBox.box.bottom.toFixed(digits)}
            </span>
          </div>

          {passport?.dpLinks?.map((link) => (
            <div
              key={`dp_${link.parentBoxId}_${link.edge}`}
              className="flex justify-between text-[#9598a1] text-[10.5px]"
            >
              <span>DP شکست {link.edge === 'top' ? 'سقف' : 'کف'} {link.parentTfTag}:</span>
              <span dir="ltr" className="font-mono text-[#b388ff]">
                {link.edgePrice.toFixed(digits)} @{' '}
                {new Date(link.breakTimeMs).toISOString().slice(5, 16).replace('T', ' ')}
              </span>
            </div>
          ))}

          {passport?.mouthLinks?.map((link) => (
            <div
              key={`mouth_${link.parentBoxId}_${link.edge}`}
              className="flex justify-between text-[#9598a1] text-[10.5px]"
            >
              <span>دهانه شکست {link.edge === 'top' ? 'سقف' : 'کف'} {link.parentTfTag}:</span>
              <span
                dir="ltr"
                className="font-mono"
                style={{ color: timeframeSettings[link.parentTf]?.color ?? '#ffffff' }}
              >
                {link.edgePrice.toFixed(digits)} @{' '}
                {new Date(link.breakTimeMs).toISOString().slice(5, 16).replace('T', ' ')}
              </span>
            </div>
          ))}

          {hoveredBox.box.distanceToLivePips !== undefined && (
            <div className="flex items-center justify-between text-[10.5px]">
              <span className="text-[#9598a1]">
                {hoveredBox.box.selectionReason === 'proximity_radar'
                  ? '📍 رادار مجاورت تاریخی:'
                  : 'فاصله تا قیمت فعلی:'}
              </span>
              <span className="font-semibold text-[#38bdf8]">
                {hoveredBox.box.distanceToLivePips <= 0
                  ? 'قیمت داخل گره است! 🔥'
                  : `${hoveredBox.box.distanceToLivePips} پیپ`}
                {hoveredBox.box.ageHours !== undefined &&
                  hoveredBox.box.ageHours >= 24 &&
                  ` (${(hoveredBox.box.ageHours / 24).toFixed(1)} روز قبل)`}
              </span>
            </div>
          )}

          {(() => {
            if (hoverReactionCount === 0) {
              return (
                <div className="flex items-center justify-between text-[10.5px] bg-[#1e222d]/80 border border-[#2a2e39] rounded px-1.5 py-0.5">
                  <span className="text-[#9598a1]">واکنش‌های ثبت‌شده:</span>
                  <span className="font-semibold text-[#089981]">
                    بدون واکنش (۰ بار — دست‌نخورده)
                  </span>
                </div>
              );
            }
            const visibleReactions = hoverReactions;
            return (
              <div className="text-[10.5px] bg-[#ffd700]/10 border border-[#ffd700]/30 rounded px-1.5 py-1 space-y-0.5">
                <div className="flex items-center justify-between">
                  <span className="text-[#ffd700] font-semibold">
                    ⚡ تعداد واکنش به گره:
                  </span>
                  <span className="px-1.5 py-0.2 rounded bg-[#ffd700]/20 text-white font-bold">
                    {hoverReactionCount} بار واکنش
                  </span>
                </div>
                {visibleReactions.length > 0 ? (
                  <div className="space-y-0.5 text-[9.5px] text-[#d1d4dc] max-h-[110px] overflow-y-auto">
                    {visibleReactions.map((r, idx) => (
                      <div
                        key={`${r.timestampMs}_${idx}`}
                        className="flex items-center justify-between gap-2"
                      >
                        <bdi dir="ltr" className="font-mono text-[#ffd700]">
                          {r.pivotLabel} ·{' '}
                          {new Date(r.timestampMs)
                            .toISOString()
                            .slice(5, 16)
                            .replace('T', ' ')}
                        </bdi>
                        <bdi dir="ltr" className="font-mono text-white">
                          {r.movePips}p
                        </bdi>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[9.5px] text-[#d1d4dc]">
                    برگشت {hoveredBox.box.lastReactionMovePips ?? 0} پیپ
                  </div>
                )}
              </div>
            );
          })()}

          {/* 3 Structural Chains */}
          {passport ? (
            <div className="border-t border-[#2a2e39] pt-1 space-y-1 text-[10px]">
              <div>
                <span className="text-[#9598a1]">۱. زنجیره تکاملی: </span>
                <bdi dir="ltr" className="font-mono text-[#d1d4dc]">
                  {passport.evolutionChainText}
                </bdi>
              </div>
              <div>
                <span className="text-[#9598a1]">۲. زنجیره علّی / سواپ: </span>
                <bdi dir="ltr" className="font-mono text-[#00e5ff]">
                  {passport.causalChainText}
                </bdi>
              </div>
              <div>
                <span className="text-[#9598a1]">۳. زنجیره تودرتو (MTF): </span>
                <bdi
                  dir="ltr"
                  className={`font-mono font-semibold ${
                    passport.mtfAlignment === 'aligned'
                      ? 'text-[#089981]'
                      : passport.mtfAlignment === 'counter'
                      ? 'text-[#f59e0b]'
                      : 'text-[#d1d4dc]'
                  }`}
                >
                  {passport.fractalChainText}
                </bdi>
              </div>
            </div>
          ) : (
            <div className="flex justify-between text-[#9598a1]">
              <span>زنجیره ساختار:</span>
              <span dir="ltr" className="text-[#d1d4dc] font-medium">
                {hoveredBox.box.displayLabel || hoveredBox.box.fullChainRoleTag}
              </span>
            </div>
          )}

          {hoveredBox.trade && (() => {
            const tr = hoveredBox.trade;
            const hoverCtxFa = formatEntryContextSummaryFa(tr, tr.appliedSlMode ?? slModeSetting);
            const netR = tr.rResult ?? tr.scaleOutAvgR;
            const outcomeClass = !tr.isClosed
              ? 'text-[#2962ff] font-bold'
              : netR > 1e-6
              ? 'text-[#089981] font-bold'
              : Math.abs(netR) <= 1e-6
              ? 'text-amber-300 font-bold'
              : 'text-[#f23645] font-bold';
            const outcomeText = !tr.isClosed
              ? 'OPEN'
              : tr.exitReason ||
                (tr.hitTP > 0 ? `TP${tr.hitTP} (${netR >= 0 ? `+${netR}` : netR}R)` : `SL (${netR}R)`);
            return (
              <div className="pt-1 mt-1 border-t border-[#2a2e39] space-y-0.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1 font-semibold text-[#2962ff]">
                    {tr.isGoldenKing && (
                      <Crown className="w-3 h-3 text-[#ffd700]" />
                    )}
                    ستاپ {tr.isBuy ? 'خرید (BUY)' : 'فروش (SELL)'}
                  </span>
                  <span className="text-[10px] text-[#f59e0b]">
                    امتیاز: {tr.smartScore}/100
                  </span>
                </div>
                {(tr.matchedRuleLabel || tr.appliedSlMode || tr.appliedExitModel) && (
                  <div className="flex flex-wrap items-center gap-1 text-[9.5px]">
                    {tr.matchedRuleLabel && (
                      <span className="px-1 py-0.2 rounded bg-violet-500/20 border border-violet-400/50 text-violet-200 font-semibold">
                        {tr.matchedRuleLabel}
                      </span>
                    )}
                    {tr.appliedSlMode && (
                      <span className="px-1 py-0.2 rounded bg-[#1e222d] border border-[#2a2e39] text-[#cbd5e1]">
                        {SL_MODE_SHORT_LABELS_FA[tr.appliedSlMode]}
                      </span>
                    )}
                    {tr.appliedExitModel && (
                      <span dir="ltr" className="px-1 py-0.2 rounded bg-[#1e293b] border border-[#38bdf8]/40 text-[#7dd3fc]">
                        {EXIT_MODEL_SHORT_LABELS[tr.appliedExitModel] ?? tr.appliedExitModel}
                      </span>
                    )}
                  </div>
                )}
                {hoverCtxFa && (
                  <div className="text-[10px] text-[#7dd3fc] leading-snug">🧭 {hoverCtxFa}</div>
                )}
                <div className="flex justify-between text-[10.5px]">
                  <span className="text-[#9598a1]">نتیجه شبیه‌سازی:</span>
                  <span dir="ltr" className={outcomeClass}>
                    {outcomeText}
                  </span>
                </div>
              </div>
            );
          })()}

          <div className="text-[9.5px] text-[#787b86] pt-0.5">
            کلیک روی لبه باکس = نمایش خطوط معامله (Entry/SL/TP1..6) و شناسنامه
          </div>
        </div>
        );
      })()}
    </>
  );
};
