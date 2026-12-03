import React, { useState } from 'react';
import {
  Flag,
  Eye,
  EyeOff,
  RotateCcw,
  Download,
  ChevronDown,
  ChevronLeft,
  Crown,
  Sparkles,
  Shield,
  Sliders,
  Layers,
  Crosshair,
  Loader2,
  ExternalLink,
  BarChart3,
  Target,
  Radar,
} from 'lucide-react';
import { useChartStore } from '../../store/useChartStore';
import { EXIT_MODEL_SHORT_LABELS } from '../dashboard/nodeTypeTable';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { TRADE_FILTERS_ACTIVE } from '../engine/tradeFilters';
import { buildFlagProTradesCsv } from '../engine/tradeSimulator';
import { useFlagProStore } from '../store/useFlagProStore';
import { SL_MODE_SHORT_LABELS_FA, ZONE_LOCK_APPLY_MODE_LABELS_FA } from './zoneLockSummary';
import { ZoneLockRulesCard } from './ZoneLockRulesCard';
import { openFlagProDashboardTab } from '../sync/flagProSyncBus';
import {
  ALL_ROLES_VISIBLE,
  BoxDisplayFilter,
  BoxExtensionMode,
  BoxRoleVisibility,
  ExitStrategyModel,
  FLAGPRO_TF_LABELS,
  FlagLineStyle,
  FlagProTimeframe,
  LabelFormatMode,
  ONLY_ORIGIN_VISIBLE,
  OriginIpSourceMode,
  StopLossMode,
  TF_TOP_DOWN_ORDER,
  ZigZagCalcMode,
  ZoneLockApplyMode,
} from '../types';

const NEXT_LINE_STYLE: Record<FlagLineStyle, FlagLineStyle> = {
  solid: 'long_dash',
  long_dash: 'dashed',
  dashed: 'dash_dot',
  dash_dot: 'dash_dot_dot',
  dash_dot_dot: 'dotted',
  dotted: 'solid',
};

const LINE_STYLE_LABEL: Record<FlagLineStyle, string> = {
  solid: '───',
  long_dash: '── ──',
  dashed: '- - -',
  dash_dot: '─·─',
  dash_dot_dot: '─··─',
  dotted: '····',
};

const ROLE_CHIPS: Array<{ key: keyof BoxRoleVisibility; label: string; color: string }> = [
  { key: 'origin', label: 'Origin', color: '#ff69b4' },
  { key: 'ls', label: 'LS', color: '#32cd32' },
  { key: 'rs', label: 'RS', color: '#1e90ff' },
  { key: 'swap', label: 'Swap', color: '#00ffff' },
  { key: 'dp', label: 'DP', color: '#b388ff' },
  { key: 'flag', label: 'Flag', color: '#94a3b8' },
];

// Core timeframes that ALWAYS display their `باکس‌های مجاز` panel inline (H4, H1, M15, M5, M1)
const ALWAYS_EXPANDED_TFS = new Set<FlagProTimeframe>([
  '4h',
  '1h',
  '15m',
  '5m',
  '1m',
]);

export const FlagProSidebarPanel: React.FC = () => {
  const activePaneId = useChartStore((s) => s.activePaneId);
  const symbol = useChartStore((s) => s.symbol);
  const symbolInfo = useChartStore((s) => s.symbolInfo);

  const {
    settings,
    focusedBoxId,
    snapshotsByPane,
    isComputingByPane,
    updateSettings,
    updateZigZag,
    updateTimeframe,
    updateTimeframeRoles,
    toggleBoxesVisible,
    resetToDefaults,
    setFocusedBoxId,
  } = useFlagProStore();

  const [openSec, setOpenSec] = useState<Record<string, boolean>>({
    tf_matrix: true,
    proximity_radar: true,
    trades_kings: true,
    zigzag: false,
    boxes_naming: false,
  });

  const [expandedMacroTf, setExpandedMacroTf] = useState<Record<string, boolean>>({});

  const toggleSec = (key: string) =>
    setOpenSec((prev) => ({ ...prev, [key]: !prev[key] }));

  const snap = snapshotsByPane[activePaneId] || snapshotsByPane['pane-1'] || null;
  const isComputing = Boolean(isComputingByPane[activePaneId]);
  const digits = symbolInfo?.digits ?? 2;

  const handleDownloadCsv = () => {
    if (!snap || snap.trades.length === 0) return;
    const csv = buildFlagProTradesCsv(symbol, snap.trades, digits);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `FlagPro_${symbol}_${snap.chartTf}_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRoleChipClick = (
    tf: FlagProTimeframe,
    key: keyof BoxRoleVisibility,
    currentlyActive: boolean
  ) => {
    const nextVal = !currentlyActive;
    updateTimeframeRoles(tf, { [key]: nextVal });
    // If user activates a box role on a timeframe whose `showBoxes` was unchecked, auto-enable `showBoxes`!
    if (nextVal && !settings.timeframes[tf].showBoxes) {
      updateTimeframe(tf, { showBoxes: true });
    }
  };

  const handleQuickRoleSet = (
    tf: FlagProTimeframe,
    presetRoles: BoxRoleVisibility
  ) => {
    updateTimeframeRoles(tf, presetRoles);
    if (!settings.timeframes[tf].showBoxes) {
      updateTimeframe(tf, { showBoxes: true });
    }
  };

  return (
    <div
      dir="rtl"
      style={{
        direction: 'rtl',
        textAlign: 'right',
        fontFamily: "IRANSansX, Vazirmatn, 'Segoe UI', Tahoma, sans-serif",
      }}
      className="flex-1 flex flex-col min-h-0 overflow-hidden text-[11.5px] text-[#d1d4dc] select-none"
    >
      {/* Top Sticky Master Bar */}
      <div className="px-3 py-2 bg-[#131722] border-b border-[#2a2e39] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <Flag className="w-3.5 h-3.5 text-[#2962ff]" />
            <span className="font-bold text-[12px] text-white">موتور ساختاری FlagPro</span>
            {isComputing && (
              <Loader2 className="w-3 h-3 text-[#2962ff] animate-spin" />
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                const nextDraw = !(settings.enableTradeSimulation && settings.autoDrawTrades);
                updateSettings({
                  enableTradeSimulation: true,
                  autoDrawTrades: nextDraw,
                });
              }}
              title="نمایش / مخفی کردن خطوط معاملات روی چارت (Entry / SL / TP)"
              className={`p-1 rounded transition-colors cursor-pointer ${
                settings.enableTradeSimulation && settings.autoDrawTrades
                  ? 'text-[#38bdf8] bg-[#38bdf8]/15 hover:bg-[#38bdf8]/25'
                  : 'text-[#787b86] hover:bg-[#2a2e39]'
              }`}
            >
              <Target className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={toggleBoxesVisible}
              title="مخفی / نمایان کردن سریع باکس‌ها (Alt+B)"
              className={`p-1 rounded transition-colors cursor-pointer ${
                settings.boxesVisible
                  ? 'text-[#00e676] bg-[#00e676]/10 hover:bg-[#00e676]/20'
                  : 'text-[#787b86] hover:bg-[#2a2e39]'
              }`}
            >
              {settings.boxesVisible ? (
                <Eye className="w-3.5 h-3.5" />
              ) : (
                <EyeOff className="w-3.5 h-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={resetToDefaults}
              title="بازنشانی به تنظیمات پیش‌فرض"
              className="p-1 rounded text-[#787b86] hover:text-white hover:bg-[#2a2e39] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => updateSettings({ enabled: !settings.enabled })}
              className={`px-2 py-0.5 rounded text-[10.5px] font-bold transition-colors cursor-pointer ${
                settings.enabled
                  ? 'bg-[#089981] text-white'
                  : 'bg-[#2a2e39] text-[#787b86]'
              }`}
            >
              {settings.enabled ? 'روشن' : 'خاموش'}
            </button>
          </div>
        </div>

        {/* Dedicated Open Live Analytics Dashboard Button (New Browser Tab) */}
        <button
          type="button"
          onClick={() => openFlagProDashboardTab(symbol)}
          className="w-full py-1.5 px-2.5 rounded-md bg-gradient-to-l from-[#2962ff] to-[#0284c7] hover:from-[#1e53e5] hover:to-[#0369a1] text-white font-bold text-[11.5px] flex items-center justify-between shadow-md transition-all cursor-pointer"
        >
          <div className="flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5" />
            <span>باز کردن داشبورد جامع بک‌تست (تب جدید)</span>
          </div>
          <ExternalLink className="w-3.5 h-3.5 opacity-90" />
        </button>

        {/* Live Telemetry Summary Strip */}
        <div className="grid grid-cols-4 gap-1 text-center">
          <div className="rounded bg-[#1e222d] border border-[#2a2e39] py-1 px-1">
            <div className="text-[9px] text-[#787b86]">باکس چارت</div>
            <div dir="ltr" className="font-bold text-[11px] text-white">
              {snap ? `${snap.stats.visibleBoxes}/${snap.stats.totalBoxes}` : '0'}
            </div>
          </div>
          <div className="rounded bg-[#1e222d] border border-[#38bdf8]/35 py-1 px-1">
            <div className="text-[9px] text-[#38bdf8]">رادار / واکنش</div>
            <div dir="ltr" className="font-bold text-[11px] text-[#38bdf8]">
              {snap
                ? `${snap.stats.proximityRadarBoxes ?? 0} / ⚡${snap.stats.reactedRadarBoxes ?? 0}`
                : '0'}
            </div>
          </div>
          <div className="rounded bg-[#1e222d] border border-[#2a2e39] py-1 px-1">
            <div className="text-[9px] text-[#787b86]">پیوت مستقل</div>
            <div dir="ltr" className="font-bold text-[11px] text-[#ff9800]">
              {snap ? snap.stats.lockedIndepPivots : 0}
            </div>
          </div>
          <div className="rounded bg-[#1e222d] border border-[#2a2e39] py-1 px-1">
            <div className="text-[9px] text-[#787b86]">معاملات</div>
            <div dir="ltr" className="font-bold text-[11px] text-[#00e676]">
              {snap && snap.stats.totalTrades > 0
                ? `${snap.stats.totalTrades} (${snap.stats.winRate}%)`
                : '0'}
            </div>
          </div>
        </div>

        {/* Zone lock apply mode (M-06): what applying or removing a zone lock does to earlier trades */}
        <div className="space-y-1">
          <div className="text-[9.5px] text-[#787b86]">
            با اعمال یا برداشتن قفل نواحی، معامله‌های قبلی چارت:
          </div>
          <div className="grid grid-cols-2 gap-1">
            {(['reset', 'keep'] as ZoneLockApplyMode[]).map((mode) => {
              const active = settings.zoneLockApplyMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => updateSettings({ zoneLockApplyMode: mode })}
                  className={`px-2 py-0.5 rounded border text-[10px] whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#2962ff]/20 text-[#2962ff] border-[#2962ff]/60 font-bold'
                      : 'bg-[#1e222d] text-[#d1d4dc] border-[#2a2e39] hover:bg-[#2962ff]/10'
                  }`}
                >
                  {ZONE_LOCK_APPLY_MODE_LABELS_FA[mode]}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Scrollable Accordion Sections */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#2a2e39]">
        {/* ===================================================================== */}
        {/* SECTION 1: TIMEFRAME MATRIX + GRANULAR NAMED BOX ROLE SELECTOR        */}
        {/* ===================================================================== */}
        <div>
          <button
            type="button"
            onClick={() => toggleSec('tf_matrix')}
            className="w-full px-3 py-2 flex items-center justify-between bg-[#241e18] hover:bg-[#2c241c] border-r-4 border-r-[#ff9800] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 font-bold text-[#d1d4dc]">
              <Layers className="w-3.5 h-3.5 text-[#ff9800]" />
              <span>تایم‌فریم‌ها، پیوت مستقل و باکس‌های مجاز</span>
            </div>
            {openSec.tf_matrix ? (
              <ChevronDown className="w-3.5 h-3.5 text-[#787b86]" />
            ) : (
              <ChevronLeft className="w-3.5 h-3.5 text-[#787b86]" />
            )}
          </button>

          {openSec.tf_matrix && (
            <div className="p-2.5 space-y-2.5 bg-[#1e222d]">
              {/* Matrix Header */}
              <div className="grid grid-cols-12 items-center px-1.5 text-[10px] text-[#787b86] font-semibold">
                <span className="col-span-3">تایم‌فریم</span>
                <span className="col-span-2 text-center">رسم باکس</span>
                <span className="col-span-3 text-center text-[#ff9800]">پیوت مستقل</span>
                <span className="col-span-2 text-center text-[#ffd54f]">دهانه</span>
                <span className="col-span-2 text-left">خط</span>
              </div>

              {/* All Timeframe Cards (H4, H1, M15, M5, M1 ALWAYS show their `باکس‌های مجاز`!) */}
              <div className="space-y-2">
                {TF_TOP_DOWN_ORDER.map((tf: FlagProTimeframe) => {
                  const row = settings.timeframes[tf];
                  const roles = row.visibleRoles || ALL_ROLES_VISIBLE;
                  const isAlwaysShown = ALWAYS_EXPANDED_TFS.has(tf);
                  const showRolePanel =
                    isAlwaysShown || row.showBoxes || Boolean(expandedMacroTf[tf]);

                  return (
                    <div
                      key={tf}
                      className={`rounded-md border transition-colors ${
                        row.showBoxes
                          ? 'bg-[#131722] border-[#2962ff]/55'
                          : row.useAsIndepPivot
                          ? 'bg-[#131722] border-[#ff9800]/50'
                          : 'bg-[#131722]/70 border-[#2a2e39]'
                      }`}
                    >
                      <div className="grid grid-cols-12 items-center px-2 py-1.5">
                        <div className="col-span-3 flex items-center gap-1.5">
                          <input
                            type="color"
                            value={row.color}
                            onChange={(e) =>
                              updateTimeframe(tf, { color: e.target.value })
                            }
                            title={`رنگ باکس ${FLAGPRO_TF_LABELS[tf]}`}
                            className="w-3.5 h-3.5 rounded cursor-pointer bg-transparent border-0 p-0"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              if (!isAlwaysShown) {
                                setExpandedMacroTf((prev) => ({
                                  ...prev,
                                  [tf]: !prev[tf],
                                }));
                              }
                            }}
                            dir="ltr"
                            className="font-bold text-[11.5px] text-white flex items-center gap-0.5 cursor-pointer"
                          >
                            <span>{FLAGPRO_TF_LABELS[tf]}</span>
                            {!isAlwaysShown && (
                              <span className="text-[9px] text-[#787b86]">▾</span>
                            )}
                          </button>
                        </div>

                        <div className="col-span-2 flex justify-center">
                          <input
                            type="checkbox"
                            checked={row.showBoxes}
                            onChange={(e) =>
                              updateTimeframe(tf, { showBoxes: e.target.checked })
                            }
                            className="w-3.5 h-3.5 accent-[#2962ff] cursor-pointer"
                          />
                        </div>

                        <div className="col-span-3 flex justify-center">
                          <input
                            type="checkbox"
                            checked={row.useAsIndepPivot}
                            onChange={(e) =>
                              updateTimeframe(tf, {
                                useAsIndepPivot: e.target.checked,
                              })
                            }
                            className="w-3.5 h-3.5 accent-[#ff9800] cursor-pointer"
                          />
                        </div>

                        <div className="col-span-2 flex justify-center">
                          <input
                            type="checkbox"
                            checked={row.showMouth && row.useAsIndepPivot}
                            disabled={!row.useAsIndepPivot}
                            onChange={(e) =>
                              updateTimeframe(tf, { showMouth: e.target.checked })
                            }
                            title={
                              row.useAsIndepPivot
                                ? 'دهانه: گره تایم پایین‌تر که لبه شکسته‌شده این تایم را در لحظه شکست می‌پوشاند'
                                : 'برای فعال شدن دهانه، پیوت مستقل همین تایم‌فریم را روشن کنید'
                            }
                            className="w-3.5 h-3.5 accent-[#ffd54f] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          />
                        </div>

                        <div className="col-span-2 flex justify-end">
                          <button
                            type="button"
                            dir="ltr"
                            onClick={() =>
                              updateTimeframe(tf, {
                                lineStyle: NEXT_LINE_STYLE[row.lineStyle],
                              })
                            }
                            title="تغییر مدل خط (پیوسته / خط بلند / خط‌چین / خط‌نقطه / خط‌دونقطه / نقطه‌چین)"
                            className="px-1 py-0.5 rounded bg-[#1e222d] hover:bg-[#2a2e39] text-[9.5px] font-mono text-[#d1d4dc] cursor-pointer"
                          >
                            {LINE_STYLE_LABEL[row.lineStyle]}
                          </button>
                        </div>
                      </div>

                      {/* Granular Named Box Filter & Origin IP Source (Always visible for H4, H1, M15, M5, M1!) */}
                      {showRolePanel && (
                        <div
                          className={`px-2 pb-2 pt-1.5 border-t border-[#2a2e39]/80 bg-[#0d111a] space-y-1.5 rounded-b ${
                            !row.showBoxes ? 'opacity-75 hover:opacity-100 transition-opacity' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[9.5px] text-[#94a3b8]">
                              باکس‌های مجاز <b className="text-white">{FLAGPRO_TF_LABELS[tf]}</b>:
                            </span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  handleQuickRoleSet(tf, { ...ONLY_ORIGIN_VISIBLE })
                                }
                                className="px-1.5 py-0.5 rounded bg-[#ff69b4]/15 hover:bg-[#ff69b4]/30 text-[#ff69b4] text-[9px] font-semibold cursor-pointer"
                              >
                                فقط Origin
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleQuickRoleSet(tf, { ...ALL_ROLES_VISIBLE })
                                }
                                className="px-1.5 py-0.5 rounded bg-[#2962ff]/15 hover:bg-[#2962ff]/30 text-[#38bdf8] text-[9px] font-semibold cursor-pointer"
                              >
                                همه
                              </button>
                            </div>
                          </div>

                          {/* 6 Named Role Toggle Pills */}
                          <div className="flex flex-wrap gap-1" dir="ltr">
                            {ROLE_CHIPS.map((chip) => {
                              const active = Boolean(roles[chip.key]);
                              return (
                                <button
                                  key={chip.key}
                                  type="button"
                                  onClick={() =>
                                    handleRoleChipClick(tf, chip.key, active)
                                  }
                                  style={
                                    active && row.showBoxes
                                      ? {
                                          borderColor: chip.color,
                                          color: '#ffffff',
                                          backgroundColor: `${chip.color}28`,
                                        }
                                      : active
                                      ? {
                                          borderColor: `${chip.color}88`,
                                          color: '#cbd5e1',
                                          backgroundColor: `${chip.color}14`,
                                        }
                                      : undefined
                                  }
                                  className={`px-1.5 py-0.5 rounded border text-[9.5px] font-semibold transition-all cursor-pointer ${
                                    active
                                      ? ''
                                      : 'border-[#2a2e39] text-[#64748b] bg-[#131722] hover:text-[#94a3b8]'
                                  }`}
                                >
                                  {active ? '✓ ' : ''}
                                  {chip.label}
                                </button>
                              );
                            })}
                          </div>

                          {/* Reference Independent Pivot Timeframe Selector for Origin / LS */}
                          <div className="flex items-center justify-between gap-1.5 pt-0.5">
                            <span className="text-[9.5px] text-[#94a3b8]">
                              مرجع پیوت برای Origin:
                            </span>
                            <select
                              value={row.originIpSource || 'auto_htf'}
                              onChange={(e) =>
                                updateTimeframe(tf, {
                                  originIpSource: e.target.value as OriginIpSourceMode,
                                })
                              }
                              className="px-1.5 py-0.5 rounded bg-[#1e222d] border border-[#2a2e39] text-[10px] text-[#ff9800] font-semibold outline-none cursor-pointer"
                            >
                              <option value="auto_htf">خودکار (پیوت‌های تیک‌خورده بالاتر)</option>
                              <option value="self">هم‌تایم ({FLAGPRO_TF_LABELS[tf]})</option>
                              <option value="1W">پیوت مستقل W1</option>
                              <option value="1D">پیوت مستقل D1</option>
                              <option value="4h">پیوت مستقل H4 (۴ ساعته)</option>
                              <option value="1h">پیوت مستقل H1 (۱ ساعته)</option>
                              <option value="15m">پیوت مستقل M15 (۱۵ دقیقه)</option>
                              <option value="5m">پیوت مستقل M5 (۵ دقیقه)</option>
                            </select>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Independent Pivot Marker Visual Controls */}
              <div className="pt-2 border-t border-[#2a2e39] space-y-1.5">
                <label className="flex items-center justify-between cursor-pointer">
                  <span>نمایش نقاط پیوت مستقل (IP-H / IP-L)</span>
                  <input
                    type="checkbox"
                    checked={settings.showIndepPivotMarkers}
                    onChange={(e) =>
                      updateSettings({ showIndepPivotMarkers: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#ff9800]"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer">
                  <span>نمایش برچسب تایم‌فریم روی پیوت مستقل</span>
                  <input
                    type="checkbox"
                    checked={settings.showIndepPivotLabels}
                    onChange={(e) =>
                      updateSettings({ showIndepPivotLabels: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#ff9800]"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer">
                  <span>درج تایم پیوت مرجع در نام باکس (مثلاً Origin(H1))</span>
                  <input
                    type="checkbox"
                    checked={settings.showOriginSourceTag}
                    onChange={(e) =>
                      updateSettings({ showOriginSourceTag: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#ff9800]"
                  />
                </label>
              </div>
            </div>
          )}
        </div>

        {/* ===================================================================== */}
        {/* SECTION 1.5: SMART PRICE-PROXIMITY HISTORICAL RADAR & ANTI-CLUTTER    */}
        {/* ===================================================================== */}
        <div>
          <button
            type="button"
            onClick={() => toggleSec('proximity_radar')}
            className="w-full px-3 py-2 flex items-center justify-between bg-[#16222c] hover:bg-[#1c2b38] border-r-4 border-r-[#38bdf8] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 font-bold text-[#d1d4dc]">
              <Radar className="w-3.5 h-3.5 text-[#38bdf8]" />
              <span>رادار هوشمند مجاورت قیمت (ضد شلوغی چارت)</span>
            </div>
            {openSec.proximity_radar ? (
              <ChevronDown className="w-3.5 h-3.5 text-[#787b86]" />
            ) : (
              <ChevronLeft className="w-3.5 h-3.5 text-[#787b86]" />
            )}
          </button>

          {openSec.proximity_radar && (
            <div className="p-2.5 space-y-2 bg-[#1e222d]">
              <label className="flex items-center justify-between cursor-pointer font-semibold text-[#ff9800]">
                <span>🎯 نمایش گره واکنشِ پیوت‌های مستقل (تا 1m) + شناسنامه</span>
                <input
                  type="checkbox"
                  checked={settings.showIndepPivotSourceNodes}
                  onChange={(e) =>
                    updateSettings({ showIndepPivotSourceNodes: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#ff9800]"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer font-semibold text-white">
                <span>فیلتر فوق‌خلوت (فقط باکس اخیر + نزدیک قیمت + IP)</span>
                <input
                  type="checkbox"
                  checked={settings.smartDisplayMode}
                  onChange={(e) =>
                    updateSettings({ smartDisplayMode: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#38bdf8]"
                />
              </label>

              {settings.smartDisplayMode && (
                <>
                  <label className="flex items-center justify-between cursor-pointer text-[#38bdf8]">
                    <span>📍 واکشی خودکار باکس‌های تاریخی نزدیک قیمت (تا 1m)</span>
                    <input
                      type="checkbox"
                      checked={settings.enableProximityRadar}
                      onChange={(e) =>
                        updateSettings({ enableProximityRadar: e.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-[#38bdf8]"
                    />
                  </label>

                  <label className="flex items-center justify-between cursor-pointer text-[#ffd700] font-semibold">
                    <span>⚡ نمایش گره‌های دارای واکنش HH/LL (حتی 1m مخفی)</span>
                    <input
                      type="checkbox"
                      checked={settings.enableReactionRadar}
                      onChange={(e) =>
                        updateSettings({
                          enableReactionRadar: e.target.checked,
                          autoRevealM1Reactions: e.target.checked,
                        })
                      }
                      className="w-3.5 h-3.5 accent-[#ffd700]"
                    />
                  </label>

                  <div className="grid grid-cols-4 gap-1 pt-0.5">
                    <div>
                      <label className="block text-[9px] text-[#94a3b8] mb-0.5 truncate">
                        باکس اخیر
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={30}
                        value={settings.recentBoxesPerTf}
                        onChange={(e) =>
                          updateSettings({
                            recentBoxesPerTf: Math.max(
                              0,
                              Math.min(30, Number(e.target.value) || 0)
                            ),
                          })
                        }
                        dir="ltr"
                        className="w-full px-1 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-center text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[9px] text-[#94a3b8] mb-0.5 truncate">
                        بالا/پایین
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={settings.maxProximityBoxesPerSide}
                        onChange={(e) =>
                          updateSettings({
                            maxProximityBoxesPerSide: Math.max(
                              1,
                              Math.min(10, Number(e.target.value) || 2)
                            ),
                          })
                        }
                        dir="ltr"
                        className="w-full px-1 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-center text-[#38bdf8] font-bold"
                      />
                    </div>

                    <div>
                      <label className="block text-[9px] text-[#94a3b8] mb-0.5 truncate">
                        واکنش‌ها
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        value={settings.maxReactedBoxes}
                        onChange={(e) =>
                          updateSettings({
                            maxReactedBoxes: Math.max(
                              0,
                              Math.min(20, Number(e.target.value) || 0)
                            ),
                          })
                        }
                        dir="ltr"
                        className="w-full px-1 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-center text-[#ffd700] font-bold"
                      />
                    </div>

                    <div>
                      <label className="block text-[9px] text-[#94a3b8] mb-0.5 truncate">
                        شعاع ATR
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        step={0.5}
                        value={settings.proximityAtrMultiplier}
                        onChange={(e) =>
                          updateSettings({
                            proximityAtrMultiplier: Math.max(
                              1,
                              Number(e.target.value) || 3.5
                            ),
                          })
                        }
                        dir="ltr"
                        className="w-full px-1 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-center text-white"
                      />
                    </div>
                  </div>

                  {/* Live Independent-Pivot Source Nodes (with Node Passport!) & Nearby Radar List */}
                  {snap &&
                    snap.visibleBoxes.some(
                      (b) =>
                        Boolean(b.reactedByIps?.length) ||
                        b.selectionReason === 'proximity_radar' ||
                        b.selectionReason === 'reacted_node' ||
                        b.selectionReason === 'ip_reaction_source' ||
                        b.selectionReason === 'both' ||
                        b.hasReaction
                    ) && (
                      <div className="pt-1.5 border-t border-[#2a2e39] space-y-1">
                        <div className="text-[10px] font-semibold text-[#94a3b8]">
                          🎯 گره‌های واکنشِ پیوت‌های مستقل ({snap.stats.ipSourceBoxes ?? 0}) و رادار زنده:
                        </div>
                        <div className="max-h-[185px] overflow-y-auto space-y-1 pr-0.5">
                          {snap.visibleBoxes
                            .filter(
                              (b) =>
                                Boolean(b.reactedByIps?.length) ||
                                b.selectionReason === 'proximity_radar' ||
                                b.selectionReason === 'reacted_node' ||
                                b.selectionReason === 'ip_reaction_source' ||
                                b.selectionReason === 'both' ||
                                b.hasReaction
                            )
                            .slice()
                            .sort(
                              (a, b) =>
                                (b.reactedByIps?.length ? 2 : b.hasReaction ? 1 : 0) -
                                  (a.reactedByIps?.length ? 2 : a.hasReaction ? 1 : 0) ||
                                (a.distanceToLivePips ?? 9999) -
                                  (b.distanceToLivePips ?? 9999)
                            )
                            .slice(0, 15)
                            .map((b) => {
                              const focused = focusedBoxId === b.id;
                              const hasIpReaction = Boolean(b.reactedByIps?.length);
                              const isFromPastLeg =
                                b.selectionReason === 'proximity_radar';
                              const isReacted = Boolean(b.hasReaction);
                              return (
                                <button
                                  key={b.id}
                                  type="button"
                                  onClick={() =>
                                    setFocusedBoxId(focused ? null : b.id)
                                  }
                                  className={`w-full px-2 py-1 rounded border text-right space-y-0.5 transition-colors cursor-pointer ${
                                    focused
                                      ? 'bg-[#ffd700]/15 border-[#ffd700]'
                                      : hasIpReaction
                                      ? 'bg-[#251807] border-[#ff9800]/50 hover:border-[#ff9800]'
                                      : isReacted
                                      ? 'bg-[#261f0d] border-[#ffd700]/40 hover:border-[#ffd700]'
                                      : isFromPastLeg
                                      ? 'bg-[#0c192c] border-[#38bdf8]/40 hover:border-[#38bdf8]'
                                      : 'bg-[#131722] border-[#2a2e39] hover:border-[#434651]'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span
                                      dir="ltr"
                                      className="truncate text-[10px] font-semibold"
                                      style={{ color: b.drawColor }}
                                    >
                                      {hasIpReaction
                                        ? '🎯 '
                                        : isReacted
                                        ? '⚡ '
                                        : isFromPastLeg
                                        ? '📍 '
                                        : ''}
                                      {b.displayLabel}
                                    </span>
                                    <span
                                      dir="ltr"
                                      className={`text-[9.5px] font-mono shrink-0 ${
                                        hasIpReaction
                                          ? 'text-[#ff9800] font-bold'
                                          : isReacted
                                          ? 'text-[#ffd700] font-bold'
                                          : (b.distanceToLivePips ?? 1) <= 0
                                          ? 'text-[#00e676] font-bold'
                                          : 'text-[#38bdf8]'
                                      }`}
                                    >
                                      {hasIpReaction || isReacted
                                        ? `${b.lastReactionPivotLabel || 'Pivot'} (${b.lastReactionMovePips ?? 0}p)`
                                        : (b.distanceToLivePips ?? 0) <= 0
                                        ? 'INSIDE 🔥'
                                        : `${b.distanceToLivePips}p`}
                                    </span>
                                  </div>
                                  {hasIpReaction && b.passport?.descriptionFa && (
                                    <div className="text-[9.5px] text-slate-300 leading-snug line-clamp-2">
                                      {b.passport.descriptionFa}
                                    </div>
                                  )}
                                </button>
                              );
                            })}
                        </div>
                      </div>
                    )}
                </>
              )}
            </div>
          )}
        </div>

        {/* ===================================================================== */}
        {/* SECTION 2: TRADE SIMULATOR, 4-MODE SL & GOLDEN KINGS                  */}
        {/* ===================================================================== */}
        <div>
          <button
            type="button"
            onClick={() => toggleSec('trades_kings')}
            className="w-full px-3 py-2 flex items-center justify-between bg-[#232015] hover:bg-[#2c281a] border-r-4 border-r-[#ffd700] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 font-bold text-[#d1d4dc]">
              <Crown className="w-3.5 h-3.5 text-[#ffd700]" />
              <span>شبیه‌ساز معاملات روی چارت و سلاطین</span>
            </div>
            {openSec.trades_kings ? (
              <ChevronDown className="w-3.5 h-3.5 text-[#787b86]" />
            ) : (
              <ChevronLeft className="w-3.5 h-3.5 text-[#787b86]" />
            )}
          </button>

          {openSec.trades_kings && (
            <div className="p-2.5 space-y-2 bg-[#1e222d]">
              <label className="flex items-center justify-between cursor-pointer font-semibold text-white">
                <span>رسم هم‌زمان کل معاملات روی چارت (خاموش = فقط با کلیک باکس)</span>
                <input
                  type="checkbox"
                  checked={settings.enableTradeSimulation && settings.autoDrawTrades}
                  onChange={(e) =>
                    updateSettings({
                      enableTradeSimulation: true,
                      autoDrawTrades: e.target.checked,
                    })
                  }
                  className="w-3.5 h-3.5 accent-[#089981]"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span>نمایش سایه‌زنی رنگی محدوده سود و ضرر</span>
                <input
                  type="checkbox"
                  checked={settings.showTradeShading}
                  onChange={(e) =>
                    updateSettings({ showTradeShading: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#2962ff]"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span>فعال بودن ترید روی تایم‌های ۱ ساعته و ۴ ساعته</span>
                <input
                  type="checkbox"
                  checked={settings.tradeMacroTFs}
                  onChange={(e) =>
                    updateSettings({ tradeMacroTFs: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#2962ff]"
                />
              </label>

              {/* 4-Mode Stop Loss + Global Exit Model */}
              <div className="pt-1.5 border-t border-[#2a2e39] space-y-1.5">
                <label className="text-[10.5px] text-[#9598a1]">مدل محاسبه حد ضرر (SL Engine):</label>
                <select
                  value={settings.slMode}
                  onChange={(e) =>
                    updateSettings({ slMode: e.target.value as StopLossMode })
                  }
                  className="w-full px-2 py-1 rounded bg-[#131722] border border-[#2a2e39] text-white outline-none"
                >
                  <option value="atr_buffer">۲. شدوی الگو + بافر داینامیک ATR 🌟</option>
                  <option value="fixed_pips">۱. شدوی الگو + بافر ثابت پیپی</option>
                  <option value="pure_atr">۳. ضریب خالص ATR از نقطه ورود</option>
                  <option value="box_percent">۴. شدوی الگو + درصدی از ضخامت باکس</option>
                </select>

                <label className="text-[10.5px] text-[#9598a1] block pt-0.5">
                  مدل خروج و تارگت‌گذاری (Exit Model):
                </label>
                <select
                  value={settings.exitModel}
                  onChange={(e) =>
                    updateSettings({ exitModel: e.target.value as ExitStrategyModel })
                  }
                  className="w-full px-2 py-1 rounded bg-[#131722] border border-[#2a2e39] text-white outline-none"
                >
                  {EXIT_STRATEGY_MODELS.map((m) => (
                    <option key={m.model} value={m.model}>
                      {m.title} ({EXIT_MODEL_SHORT_LABELS[m.model] ?? m.model})
                    </option>
                  ))}
                </select>

                {settings.zoneLock && (
                  <div className="rounded bg-[#0f172a] border border-[#38bdf8]/40 px-2 py-1 text-[9.5px] text-[#7dd3fc]">
                    قفل باکس فعال است: برای باکس‌های داخل قوانین سبد، مدل SL و خروج هر قانون جایگزین تنظیمات عمومی می‌شود.
                  </div>
                )}

                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label className="block text-[9.5px] text-[#787b86] mb-0.5">
                      بافر پیپ
                    </label>
                    <input
                      type="number"
                      step={0.5}
                      value={settings.slFixedPips}
                      onChange={(e) =>
                        updateSettings({
                          slFixedPips: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      dir="ltr"
                      className="w-full px-1 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-center text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[9.5px] text-[#787b86] mb-0.5">
                      ضریب ATR
                    </label>
                    <input
                      type="number"
                      step={0.1}
                      value={settings.slAtrMultiplier}
                      onChange={(e) =>
                        updateSettings({
                          slAtrMultiplier: Math.max(0.1, Number(e.target.value) || 0.5),
                        })
                      }
                      dir="ltr"
                      className="w-full px-1 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-center text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[9.5px] text-[#787b86] mb-0.5">
                      انقضا (کندل)
                    </label>
                    <input
                      type="number"
                      min={5}
                      value={settings.limitExpirationBars}
                      onChange={(e) =>
                        updateSettings({
                          limitExpirationBars: Math.max(5, Number(e.target.value) || 60),
                        })
                      }
                      dir="ltr"
                      className="w-full px-1 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-center text-white"
                    />
                  </div>
                </div>
              </div>

              {/* Zone lock & per-box trading hours editor directly inside the indicator */}
              <ZoneLockRulesCard
                zoneLock={settings.zoneLock}
                applyMode={settings.zoneLockApplyMode}
                fallbackExitModel={settings.exitModel}
                boxes={snap?.boxes}
                evaluatedTrades={snap?.allEvaluatedTrades}
                onChangeZoneLock={(next) => updateSettings({ zoneLock: next })}
              />

              {/* Golden Kings & Smart Anti-SL Filters */}
              {!TRADE_FILTERS_ACTIVE && (
                <div className="pt-1.5 border-t border-[#2a2e39] text-[10px] text-[#f59e0b]">
                  قفل سلاطین و فیلترهای ضد استاپ فعلاً غیرفعال‌اند؛ همه‌ی معامله‌های واردشده حساب می‌شوند.
                </div>
              )}
              <div
                className={`pt-1.5 border-t border-[#2a2e39] space-y-1.5 ${
                  TRADE_FILTERS_ACTIVE ? '' : 'opacity-40 pointer-events-none'
                }`}
              >
                <label className="flex items-center justify-between cursor-pointer font-semibold text-[#ffd700]">
                  <span>👑 قفل انحصاری ۱۸ سلطان طلایی (Kings Only)</span>
                  <input
                    type="checkbox"
                    checked={settings.onlyTradeKings}
                    onChange={(e) =>
                      updateSettings({ onlyTradeKings: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#ffd700]"
                  />
                </label>

                <div className="flex items-center gap-1 pt-0.5 text-[10px] font-semibold text-[#787b86]">
                  <Shield className="w-3 h-3 text-[#2962ff]" />
                  <span>فیلترهای هوشمند ضد استاپ:</span>
                </div>

                <label className="flex items-center justify-between cursor-pointer">
                  <span>حذف ساعات شبانه (۲۲:۰۰ تا ۰۴:۰۰)</span>
                  <input
                    type="checkbox"
                    checked={settings.filterNightHours}
                    onChange={(e) =>
                      updateSettings({ filterNightHours: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#2962ff]"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer">
                  <span>حذف ساعت ۰۷:۰۰ هانت قبل از لندن</span>
                  <input
                    type="checkbox"
                    checked={settings.filterPreLondonHunt}
                    onChange={(e) =>
                      updateSettings({ filterPreLondonHunt: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#2962ff]"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer">
                  <span>حذف زنجیره‌های فرسایشی سمی (Toxic)</span>
                  <input
                    type="checkbox"
                    checked={settings.filterToxicPatterns}
                    onChange={(e) =>
                      updateSettings({ filterToxicPatterns: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#2962ff]"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer">
                  <span>حذف باکس‌های منفرد LS بدون تلاقی</span>
                  <input
                    type="checkbox"
                    checked={settings.filterSingleLS}
                    onChange={(e) =>
                      updateSettings({ filterSingleLS: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#2962ff]"
                  />
                </label>

                <label className="flex items-center justify-between cursor-pointer">
                  <span>حذف فلگ‌های ساده بدون تلاقی (Flag)</span>
                  <input
                    type="checkbox"
                    checked={settings.filterPureFlags}
                    onChange={(e) =>
                      updateSettings({ filterPureFlags: e.target.checked })
                    }
                    className="w-3.5 h-3.5 accent-[#2962ff]"
                  />
                </label>
              </div>

              {/* Recent Simulated Trades List & CSV Export */}
              {snap && snap.trades.length > 0 && (
                <div className="pt-2 border-t border-[#2a2e39] space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-bold text-white">
                      لیست معاملات روی چارت ({snap.trades.length})
                    </span>
                    <button
                      type="button"
                      onClick={handleDownloadCsv}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#2962ff] hover:bg-[#1e53e5] text-white text-[10px] font-semibold cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      <span>خروجی CSV</span>
                    </button>
                  </div>

                  <div className="max-h-[160px] overflow-y-auto space-y-1 pr-0.5">
                    {snap.trades
                      .slice(-15)
                      .reverse()
                      .map((tr) => {
                        const active = focusedBoxId === tr.boxId;
                        const netR = tr.rResult ?? tr.scaleOutAvgR;
                        const outcomeColor = !tr.isClosed
                          ? 'text-[#2962ff]'
                          : netR > 1e-6
                          ? 'text-[#089981]'
                          : Math.abs(netR) <= 1e-6
                          ? 'text-amber-300'
                          : 'text-[#f23645]';
                        const outcomeLabel = !tr.isClosed
                          ? 'OPEN'
                          : tr.exitReason ||
                            (tr.hitTP > 0
                              ? `TP${tr.hitTP} (${netR >= 0 ? `+${netR}` : netR}R)`
                              : `SL (${netR}R)`);
                        return (
                          <button
                            key={tr.id}
                            type="button"
                            onClick={() =>
                              setFocusedBoxId(active ? null : tr.boxId)
                            }
                            className={`w-full px-2 py-1 rounded border text-right flex flex-col gap-0.5 transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#ffd700]/15 border-[#ffd700]'
                                : 'bg-[#131722] border-[#2a2e39] hover:border-[#434651]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 w-full">
                              <div className="flex items-center gap-1 min-w-0">
                                <Crosshair className="w-3 h-3 shrink-0 text-[#787b86]" />
                                <span
                                  dir="ltr"
                                  className="truncate text-[10.5px] font-medium text-white"
                                >
                                  {tr.nodeName ?? `${tr.tfTag} ${tr.conciseRole}`}
                                </span>
                              </div>
                              <span
                                dir="ltr"
                                className={`text-[10px] font-bold shrink-0 ${outcomeColor}`}
                              >
                                {outcomeLabel}
                              </span>
                            </div>
                            {(tr.matchedRuleLabel || tr.appliedSlMode || tr.appliedExitModel) && (
                              <div className="flex flex-wrap items-center gap-1 text-[8.5px]">
                                {tr.matchedRuleLabel && (
                                  <span className="px-1 rounded bg-violet-500/20 text-violet-200">
                                    {tr.matchedRuleLabel}
                                  </span>
                                )}
                                {tr.appliedSlMode && (
                                  <span className="px-1 rounded bg-[#1e222d] text-[#cbd5e1]">
                                    {SL_MODE_SHORT_LABELS_FA[tr.appliedSlMode]}
                                  </span>
                                )}
                                {tr.appliedExitModel && (
                                  <span dir="ltr" className="px-1 rounded bg-[#1e293b] text-[#7dd3fc]">
                                    {EXIT_MODEL_SHORT_LABELS[tr.appliedExitModel] ?? tr.appliedExitModel}
                                  </span>
                                )}
                              </div>
                            )}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ===================================================================== */}
        {/* SECTION 3: ZIGZAG ENGINE SETTINGS                                     */}
        {/* ===================================================================== */}
        <div>
          <button
            type="button"
            onClick={() => toggleSec('zigzag')}
            className="w-full px-3 py-2 flex items-center justify-between bg-[#171e2e] hover:bg-[#1d263b] border-r-4 border-r-[#2962ff] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 font-bold text-[#d1d4dc]">
              <Sliders className="w-3.5 h-3.5 text-[#2962ff]" />
              <span>تنظیمات موتور زیگزاگ پایه</span>
            </div>
            {openSec.zigzag ? (
              <ChevronDown className="w-3.5 h-3.5 text-[#787b86]" />
            ) : (
              <ChevronLeft className="w-3.5 h-3.5 text-[#787b86]" />
            )}
          </button>

          {openSec.zigzag && (
            <div className="p-2.5 space-y-2 bg-[#1e222d]">
              <div className="space-y-1">
                <label className="text-[10.5px] text-[#9598a1]">الگوریتم محاسبه زیگزاگ:</label>
                <select
                  value={settings.zigzag.mode}
                  onChange={(e) =>
                    updateZigZag({ mode: e.target.value as ZigZagCalcMode })
                  }
                  className="w-full px-2 py-1 rounded bg-[#131722] border border-[#2a2e39] text-white outline-none focus:border-[#2962ff]"
                >
                  <option value="tv_standard">
                    استاندارد تریدینگ‌ویو (Depth / Deviation / Backstep)
                  </option>
                  <option value="flagpro_swing">
                    موتور سوئینگ FlagPro متاتریدر (SwingBars + بازیابی میانی)
                  </option>
                </select>
              </div>

              {settings.zigzag.mode === 'tv_standard' ? (
                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label className="block text-[10px] text-[#9598a1] mb-0.5">
                      Depth
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={100}
                      value={settings.zigzag.depth}
                      onChange={(e) =>
                        updateZigZag({
                          depth: Math.max(2, Number(e.target.value) || 12),
                        })
                      }
                      dir="ltr"
                      className="w-full px-1.5 py-1 rounded bg-[#131722] border border-[#2a2e39] text-center text-white outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#9598a1] mb-0.5">
                      Dev (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={0.01}
                      value={settings.zigzag.deviationPct}
                      onChange={(e) =>
                        updateZigZag({
                          deviationPct: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      dir="ltr"
                      className="w-full px-1.5 py-1 rounded bg-[#131722] border border-[#2a2e39] text-center text-white outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#9598a1] mb-0.5">
                      Backstep
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={settings.zigzag.backstep}
                      onChange={(e) =>
                        updateZigZag({
                          backstep: Math.max(1, Number(e.target.value) || 2),
                        })
                      }
                      dir="ltr"
                      className="w-full px-1.5 py-1 rounded bg-[#131722] border border-[#2a2e39] text-center text-white outline-none"
                    />
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between">
                  <span>عمق کندلی سوئینگ‌ها (Swing Bars):</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={settings.zigzag.swingBars}
                    onChange={(e) =>
                      updateZigZag({
                        swingBars: Math.max(1, Number(e.target.value) || 6),
                      })
                    }
                    dir="ltr"
                    className="w-16 px-1.5 py-1 rounded bg-[#131722] border border-[#2a2e39] text-center text-white outline-none"
                  />
                </div>
              )}

              <div className="flex items-center justify-between">
                <span>بازه تحلیل تاریخی (تعداد روز گذشته، ۰ = کل دیتا):</span>
                <input
                  type="number"
                  min={0}
                  max={365}
                  value={settings.historyDaysBack}
                  onChange={(e) =>
                    updateSettings({
                      historyDaysBack: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  dir="ltr"
                  className="w-16 px-1.5 py-1 rounded bg-[#131722] border border-[#2a2e39] text-center text-white outline-none"
                />
              </div>

              <label className="flex items-center justify-between cursor-pointer">
                <span>نمایش خطوط زیگزاگ روی چارت</span>
                <input
                  type="checkbox"
                  checked={settings.showChartZigZag}
                  onChange={(e) =>
                    updateSettings({ showChartZigZag: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#2962ff]"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span>نمایش برچسب ساختار (HH / HL / LH / LL)</span>
                <input
                  type="checkbox"
                  checked={settings.showStructureLabels}
                  onChange={(e) =>
                    updateSettings({ showStructureLabels: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#2962ff]"
                />
              </label>
            </div>
          )}
        </div>

        {/* ===================================================================== */}
        {/* SECTION 4: BOX EXTENSION, OVERLAP & FLAG NAMING                       */}
        {/* ===================================================================== */}
        <div>
          <button
            type="button"
            onClick={() => toggleSec('boxes_naming')}
            className="w-full px-3 py-2 flex items-center justify-between bg-[#15241f] hover:bg-[#1a2e27] border-r-4 border-r-[#00e676] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 font-bold text-[#d1d4dc]">
              <Sparkles className="w-3.5 h-3.5 text-[#00e676]" />
              <span>امتداد باکس‌ها و استایل نام‌گذاری</span>
            </div>
            {openSec.boxes_naming ? (
              <ChevronDown className="w-3.5 h-3.5 text-[#787b86]" />
            ) : (
              <ChevronLeft className="w-3.5 h-3.5 text-[#787b86]" />
            )}
          </button>

          {openSec.boxes_naming && (
            <div className="p-2.5 space-y-2 bg-[#1e222d]">
              <div className="space-y-1">
                <label className="text-[10.5px] text-[#9598a1]">مدل امتداد افقی باکس‌ها:</label>
                <select
                  value={settings.extensionMode}
                  onChange={(e) =>
                    updateSettings({
                      extensionMode: e.target.value as BoxExtensionMode,
                    })
                  }
                  className="w-full px-2 py-1 rounded bg-[#131722] border border-[#2a2e39] text-white outline-none"
                >
                  <option value="until_mitigated">
                    امتداد تا مصرف / شکست سقف یا کف باکس
                  </option>
                  <option value="live_infinite">
                    امتداد بی‌نهایت باکس‌های تازه تا انتهای چارت
                  </option>
                  <option value="confirm_only">
                    فقط تا کندل تایید اولیه شکست فلگ
                  </option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10.5px] text-[#9598a1]">فیلتر کلی نمایش باکس‌ها:</label>
                <select
                  value={settings.boxDisplayFilter}
                  onChange={(e) =>
                    updateSettings({
                      boxDisplayFilter: e.target.value as BoxDisplayFilter,
                    })
                  }
                  className="w-full px-2 py-1 rounded bg-[#131722] border border-[#2a2e39] text-white outline-none"
                >
                  <option value="all">نمایش طبق تیک‌های هر تایم‌فریم</option>
                  <option value="setups_only">
                    فقط باکس‌های دارای نقش خاص (حذف Flag ساده)
                  </option>
                  <option value="traded_only">
                    فقط باکس‌های دارای ورود معامله (خلوت)
                  </option>
                  <option value="none">مخفی‌سازی کامل باکس‌ها</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[10.5px] text-[#9598a1]">فرمت نام‌گذاری روی باکس:</label>
                <select
                  value={settings.labelFormat}
                  onChange={(e) =>
                    updateSettings({
                      labelFormat: e.target.value as LabelFormatMode,
                    })
                  }
                  className="w-full px-2 py-1 rounded bg-[#131722] border border-[#2a2e39] text-white outline-none"
                >
                  <option value="concise">کوتاه (جداکننده / · مثلاً M5 ▼ Origin(H1)/DP(H4))</option>
                  <option value="full_chain">
                    زنجیره کامل (جداکننده &gt; · مثلاً M5 ▲ Origin(H1) &gt; Swap1[Origin])
                  </option>
                </select>
              </div>

              <div className="flex items-center justify-between">
                <span>شفافیت پس‌زمینه داخل باکس ({Math.round(settings.boxFillOpacity * 100)}%):</span>
                <input
                  type="range"
                  min={0}
                  max={0.35}
                  step={0.02}
                  value={settings.boxFillOpacity}
                  onChange={(e) =>
                    updateSettings({ boxFillOpacity: Number(e.target.value) })
                  }
                  className="w-24 accent-[#2962ff] cursor-pointer"
                />
              </div>

              <label className="flex items-center justify-between cursor-pointer">
                <span>نمایش برچسب نام الگو روی باکس‌ها</span>
                <input
                  type="checkbox"
                  checked={settings.showBoxLabels}
                  onChange={(e) =>
                    updateSettings({ showBoxLabels: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#2962ff]"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span>امتداد به عقب (دربرگرفتن کندل‌های ریشه)</span>
                <input
                  type="checkbox"
                  checked={settings.backwardExtension}
                  onChange={(e) =>
                    updateSettings({ backwardExtension: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#2962ff]"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span>حذف هوشمند باکس‌های هم‌پوشان (&gt;80%)</span>
                <input
                  type="checkbox"
                  checked={settings.removeOverlapping}
                  onChange={(e) =>
                    updateSettings({ removeOverlapping: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#2962ff]"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span>رسم خطوط افقی منشأ شکست (RS Origin Lines)</span>
                <input
                  type="checkbox"
                  checked={settings.enableOriginLines}
                  onChange={(e) =>
                    updateSettings({ enableOriginLines: e.target.checked })
                  }
                  className="w-3.5 h-3.5 accent-[#e040fb]"
                />
              </label>

              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.enableDP}
                    onChange={(e) => updateSettings({ enableDP: e.target.checked })}
                    className="w-3.5 h-3.5 accent-[#b388ff]"
                  />
                  <span>نقش DP (آخرین گره قبل از شکست یال تایم بالا)</span>
                </label>
                <div className="flex items-center gap-1">
                  <input
                    type="color"
                    value={settings.dpBullColor}
                    onChange={(e) => updateSettings({ dpBullColor: e.target.value })}
                    title="رنگ DP صعودی"
                    className="w-3.5 h-3.5 rounded cursor-pointer bg-transparent border-0 p-0"
                  />
                  <input
                    type="color"
                    value={settings.dpBearColor}
                    onChange={(e) => updateSettings({ dpBearColor: e.target.value })}
                    title="رنگ DP نزولی"
                    className="w-3.5 h-3.5 rounded cursor-pointer bg-transparent border-0 p-0"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
