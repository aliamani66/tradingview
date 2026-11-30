import React, { useEffect, useRef, useState } from 'react';
import { Chart } from 'klinecharts';
import { X, Crosshair, Crown } from 'lucide-react';
import { sliceCandlesAtReplayTime } from '../../services/replayEngine';
import { Candle, LiveTick, ReplayState, SymbolInfo } from '../../types/chart';
import { loadMtfCandleBundle } from '../engine/mtfDataManager';
import { emptyFlagProSnapshot, runFlagProPipeline } from '../engine/pipeline';
import { useFlagProStore } from '../store/useFlagProStore';
import {
  publishFlagProSnapshot,
  subscribeFlagProSync,
} from '../sync/flagProSyncBus';
import { FlagBoxItem, SimulatedTradeSetup } from '../types';
import {
  ensureFlagProIndicatorRegistered,
  FLAGPRO_INDICATOR_NAME,
  getFlagProHitBoxAtPoint,
  setFlagProPaneRenderPayload,
} from './flagProCanvasLayer';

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

  const settings = useFlagProStore((s) => s.settings);
  const focusedBoxId = useFlagProStore((s) => s.focusedBoxId);
  const setFocusedBoxId = useFlagProStore((s) => s.setFocusedBoxId);
  const toggleBoxesVisible = useFlagProStore((s) => s.toggleBoxesVisible);
  const setPaneSnapshot = useFlagProStore((s) => s.setPaneSnapshot);
  const setPaneComputing = useFlagProStore((s) => s.setPaneComputing);

  const [hoveredBox, setHoveredBox] = useState<{
    box: FlagBoxItem;
    trade: SimulatedTradeSetup | null;
    x: number;
    y: number;
  } | null>(null);

  const renderNonceRef = useRef<number>(1);
  const mountedOnChartInstanceRef = useRef<Chart | null>(null);

  const digits = symbolInfo?.digits ?? 2;
  const pointSize = symbolInfo?.point ?? (digits === 5 ? 0.00001 : digits === 3 ? 0.001 : 0.01);

  // 1. Register indicator once & manage compute + redraw lifecycle
  useEffect(() => {
    ensureFlagProIndicatorRegistered();
    const chart = chartRef.current;

    if (!chart) return;

    // Ensure indicator is mounted on the current KLineCharts instance
    if (mountedOnChartInstanceRef.current !== chart) {
      try {
        chart.createIndicator(
          {
            name: FLAGPRO_INDICATOR_NAME,
            calcParams: [paneId, renderNonceRef.current],
            styles: { tooltip: { showRule: 'none' } } as any,
          },
          true,
          { id: 'candle_pane' }
        );
        mountedOnChartInstanceRef.current = chart;
      } catch {}
    }

    const rawSeries =
      candles.length > 0
        ? candles
        : ((chart.getDataList?.() as unknown as Candle[]) || []);

    const effectiveCandles =
      replay?.isActive &&
      !replay.isSelectingCut &&
      replay.replayTimeMs > 0 &&
      rawSeries.length > 0
        ? sliceCandlesAtReplayTime(
            rawSeries,
            timeframe,
            replay.replayTimeMs,
            replay.subCandles,
            replay.stepTimeframe
          ).visible
        : rawSeries;

    if (!settings.enabled || effectiveCandles.length < 5) {
      const empty = emptyFlagProSnapshot(symbol, timeframe);
      setFlagProPaneRenderPayload(paneId, {
        snapshot: empty,
        settings,
        focusedBoxId,
        digits,
      });
      setPaneSnapshot(paneId, empty);
      renderNonceRef.current += 1;
      try {
        chart.overrideIndicator(
          {
            name: FLAGPRO_INDICATOR_NAME,
            calcParams: [paneId, renderNonceRef.current],
            styles: { tooltip: { showRule: 'none' } } as any,
          },
          'candle_pane'
        );
      } catch {}
      return;
    }

    let cancelled = false;
    setPaneComputing(paneId, true);

    loadMtfCandleBundle({
      symbol,
      chartTf: timeframe,
      chartCandles: effectiveCandles,
      settings,
      liveTick,
      replay,
    })
      .then((mtfCandles) => {
        if (cancelled) return;
        const snap = runFlagProPipeline({
          symbol,
          chartTf: timeframe,
          chartCandles: effectiveCandles,
          mtfCandles,
          settings,
          pointSize,
          digits,
        });

        setFlagProPaneRenderPayload(paneId, {
          snapshot: snap,
          settings,
          focusedBoxId,
          digits,
        });
        setPaneSnapshot(paneId, snap);
        setPaneComputing(paneId, false);

        if (paneId === 'pane-1') {
          publishFlagProSnapshot(snap);
        }

        const activeChart = chartRef.current;
        if (activeChart) {
          if (mountedOnChartInstanceRef.current !== activeChart) {
            try {
              activeChart.createIndicator(
                {
                  name: FLAGPRO_INDICATOR_NAME,
                  calcParams: [paneId, renderNonceRef.current],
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
                calcParams: [paneId, renderNonceRef.current],
                styles: { tooltip: { showRule: 'none' } } as any,
              },
              'candle_pane'
            );
          } catch {}
        }
      })
      .catch(() => {
        if (!cancelled) setPaneComputing(paneId, false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    paneId,
    symbol,
    timeframe,
    candles,
    candles.length,
    liveTick?.bid,
    replay?.isActive,
    replay?.replayTimeMs,
    settings,
    focusedBoxId,
    digits,
    pointSize,
    chartRef,
    setPaneSnapshot,
    setPaneComputing,
  ]);

  // Cleanup payload when component unmounts
  useEffect(() => {
    return () => {
      setFlagProPaneRenderPayload(paneId, null);
    };
  }, [paneId]);

  // 2. Hover Tooltip & Click-to-Focus Box Inspector (Zero interference with drawings/panning!)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !settings.enabled) {
      setHoveredBox(null);
      return;
    }

    let downPos: { x: number; y: number } | null = null;

    const onMouseMove = (e: MouseEvent) => {
      if (activeTool) {
        if (hoveredBox) setHoveredBox(null);
        return;
      }
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const hit = getFlagProHitBoxAtPoint(paneId, px, py);
      if (!hit) {
        setHoveredBox((prev) => (prev ? null : prev));
        return;
      }
      const snap = useFlagProStore.getState().snapshotsByPane[paneId];
      const trade = snap?.trades.find((t) => t.boxId === hit.id) ?? null;
      setHoveredBox({
        box: hit,
        trade,
        x: Math.min(rect.width - 340, Math.max(8, px + 14)),
        y: Math.min(rect.height - 250, Math.max(8, py + 14)),
      });
    };

    const onMouseLeave = () => setHoveredBox(null);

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
      if (dist > 4) return; // Ignore chart pan drags

      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const hit = getFlagProHitBoxAtPoint(paneId, px, py);
      if (hit) {
        const curFocus = useFlagProStore.getState().focusedBoxId;
        setFocusedBoxId(curFocus === hit.id ? null : hit.id);
      }
    };

    el.addEventListener('mousemove', onMouseMove);
    el.addEventListener('mouseleave', onMouseLeave);
    el.addEventListener('mousedown', onMouseDown);
    el.addEventListener('mouseup', onMouseUp);

    return () => {
      el.removeEventListener('mousemove', onMouseMove);
      el.removeEventListener('mouseleave', onMouseLeave);
      el.removeEventListener('mousedown', onMouseDown);
      el.removeEventListener('mouseup', onMouseUp);
    };
  }, [paneId, containerRef, settings.enabled, activeTool, setFocusedBoxId]);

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
        toggleBoxesVisible();
      } else if (e.key === 'Escape' && useFlagProStore.getState().focusedBoxId) {
        setFocusedBoxId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableKeyboardShortcuts, toggleBoxesVisible, setFocusedBoxId]);

  // 4. Listen for Two-Way Live Sync Commands from the Separate Dashboard Browser Tab
  useEffect(() => {
    if (paneId !== 'pane-1') return;
    const unsub = subscribeFlagProSync((msg) => {
      if (msg.type === 'apply_settings_to_chart') {
        useFlagProStore
          .getState()
          .applyExternalSettingsPatch(msg.settingsPatch);
      } else if (msg.type === 'focus_box_on_chart') {
        setFocusedBoxId(msg.boxId);
        const chart = chartRef.current;
        if (chart && msg.entryTimeMs > 0) {
          try {
            chart.scrollToTimestamp(msg.entryTimeMs, 260);
          } catch {}
        }
      }
    });
    return unsub;
  }, [paneId, chartRef, setFocusedBoxId]);

  return {
    hoveredBox,
    focusedBoxId,
    clearFocus: () => setFocusedBoxId(null),
    digits,
  };
}

/**
 * Non-intrusive floating HUD rendered inside ChartContainer for Hover Tooltip & Focus Banner.
 */
export const FlagProChartHud: React.FC<{
  hoveredBox: {
    box: FlagBoxItem;
    trade: SimulatedTradeSetup | null;
    x: number;
    y: number;
  } | null;
  focusedBoxId: string | null;
  onClearFocus: () => void;
  digits: number;
}> = ({ hoveredBox, focusedBoxId, onClearFocus, digits }) => {
  const focusedBox = useFlagProStore((s) => {
    if (!focusedBoxId) return null;
    for (const snap of Object.values(s.snapshotsByPane)) {
      const hit = snap?.boxes.find((b) => b.id === focusedBoxId);
      if (hit) return hit;
    }
    return null;
  });

  const passport = hoveredBox?.box.passport;
  const focusedPassport = focusedBox?.passport;

  return (
    <>
      {focusedBoxId && (
        <div
          dir="rtl"
          className="absolute top-2.5 left-1/2 -translate-x-1/2 z-[28] max-w-[92%] rounded-lg bg-[#131722]/95 border border-[#ffd700]/70 px-3 py-1.5 text-[11px] text-[#d1d4dc] shadow-xl space-y-1"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 text-[#ffd700]">
              <Crosshair className="w-3.5 h-3.5 shrink-0" />
              <span className="font-bold">
                {focusedPassport?.shortChartTitle || focusedBox?.displayLabel || 'حالت تمرکز روی گره'}
              </span>
              {focusedPassport && focusedPassport.swapGeneration > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-[#00bcd4]/20 text-[#00e5ff] text-[10px] font-mono">
                  سواپ نسل {focusedPassport.swapGeneration}
                </span>
              )}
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

          {focusedPassport && (
            <div className="text-[10.5px] leading-relaxed border-t border-[#2a2e39] pt-1 space-y-0.5">
              <div className="text-white font-medium">{focusedPassport.descriptionFa}</div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-[#9598a1]">
                <span>
                  علّی:{' '}
                  <bdi dir="ltr" className="font-mono text-[#00e5ff]">
                    {focusedPassport.causalChainText}
                  </bdi>
                </span>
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
        </div>
      )}

      {hoveredBox && (
        <div
          dir="rtl"
          style={{ left: hoveredBox.x, top: hoveredBox.y }}
          className="absolute z-[29] pointer-events-none w-[328px] rounded-md bg-[#131722]/95 border border-[#363a45] p-2.5 shadow-2xl text-[11px] text-[#d1d4dc] space-y-1.5"
        >
          {/* Layer 1: Concise Node Title + Fresh/Mitigated Badge */}
          <div className="flex items-center justify-between border-b border-[#2a2e39] pb-1">
            <span
              dir="ltr"
              className="font-bold text-[12px]"
              style={{ color: hoveredBox.box.drawColor }}
            >
              {passport?.shortChartTitle || hoveredBox.box.displayLabel}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                hoveredBox.box.isMitigated
                  ? 'bg-[#787b86]/20 text-[#9598a1]'
                  : 'bg-[#089981]/20 text-[#089981]'
              }`}
            >
              {hoveredBox.box.isMitigated ? 'مصرف‌شده (Mitigated)' : 'تازه (Fresh)'}
            </span>
          </div>

          {/* Layer 2: Full Persian Node Passport Description */}
          {passport && (
            <div className="rounded bg-[#1e222d]/90 border border-[#2a2e39] px-2 py-1 text-[10.5px] leading-relaxed text-white">
              {passport.descriptionFa}
            </div>
          )}

          <div className="flex justify-between text-[#9598a1] text-[10.5px]">
            <span>سقف / کف گره:</span>
            <span dir="ltr" className="font-mono text-white">
              {hoveredBox.box.top.toFixed(digits)} / {hoveredBox.box.bottom.toFixed(digits)}
            </span>
          </div>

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
                {hoveredBox.box.fullChainRoleTag}
              </span>
            </div>
          )}

          {hoveredBox.trade && (
            <div className="pt-1 mt-1 border-t border-[#2a2e39] space-y-0.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1 font-semibold text-[#2962ff]">
                  {hoveredBox.trade.isGoldenKing && (
                    <Crown className="w-3 h-3 text-[#ffd700]" />
                  )}
                  ستاپ {hoveredBox.trade.isBuy ? 'خرید (BUY)' : 'فروش (SELL)'}
                </span>
                <span className="text-[10px] text-[#f59e0b]">
                  امتیاز: {hoveredBox.trade.smartScore}/100
                </span>
              </div>
              <div className="flex justify-between text-[10.5px]">
                <span className="text-[#9598a1]">نتیجه شبیه‌سازی:</span>
                <span
                  dir="ltr"
                  className={
                    hoveredBox.trade.hitTP > 0
                      ? 'text-[#089981] font-bold'
                      : hoveredBox.trade.isClosed
                      ? 'text-[#f23645] font-bold'
                      : 'text-[#2962ff] font-bold'
                  }
                >
                  {hoveredBox.trade.hitTP > 0
                    ? `TP${hoveredBox.trade.hitTP} (+${hoveredBox.trade.hitTP}R)`
                    : hoveredBox.trade.isClosed
                    ? 'SL (-1R)'
                    : 'OPEN'}
                </span>
              </div>
            </div>
          )}

          <div className="text-[9.5px] text-[#787b86] pt-0.5">
            کلیک روی لبه باکس = تثبیت شناسنامه گره در بالای چارت
          </div>
        </div>
      )}
    </>
  );
};
