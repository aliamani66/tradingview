import React, { useMemo, useState } from 'react';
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
  Sliders,
  Layers,
  Crosshair,
  Loader2,
  ExternalLink,
  BarChart3,
  Target,
  Radar,
  X,
} from 'lucide-react';
import { useChartStore } from '../../store/useChartStore';
import { EXIT_MODEL_SHORT_LABELS } from '../dashboard/nodeTypeTable';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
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
  EntryExecutionTimeframe,
  ExitStrategyModel,
  FLAGPRO_TF_LABELS,
  FlagLineStyle,
  FlagProTimeframe,
  IndepMarkerColorMode,
  IndepMarkerStyle,
  LabelFormatMode,
  ONLY_ORIGIN_VISIBLE,
  OriginIpSourceMode,
  SimulatedTradeSetup,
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

function describeRolesBadge(roles: BoxRoleVisibility): string {
  const active = ROLE_CHIPS.filter((c) => Boolean(roles[c.key]));
  if (active.length === ROLE_CHIPS.length) return 'همه';
  if (active.length === 0) return '۰';
  if (active.length === 1) return active[0].label;
  return `${active.length}/${ROLE_CHIPS.length}`;
}

interface AccordionSectionCardProps {
  title: string;
  subtitle?: string;
  badge?: string;
  accent: string;
  icon: React.ReactNode;
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

/** Distinct collapsible section card with high-contrast header, icon badge, and status pill. */
const AccordionSectionCard: React.FC<AccordionSectionCardProps> = ({
  title,
  subtitle,
  badge,
  accent,
  icon,
  isOpen,
  onToggle,
  children,
}) => (
  <div
    className="rounded-xl border transition-colors overflow-hidden shadow-sm"
    style={{
      borderColor: isOpen ? `${accent}66` : '#263042',
      backgroundColor: '#151b26',
    }}
  >
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={isOpen}
      style={{
        borderRightColor: accent,
        background: isOpen
          ? `linear-gradient(270deg, ${accent}24 0%, #192131 68%)`
          : '#192131',
      }}
      className="w-full px-2.5 py-2.5 flex items-center justify-between gap-2 text-right border-r-4 hover:brightness-110 transition-all cursor-pointer"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0 border"
          style={{
            backgroundColor: `${accent}20`,
            borderColor: `${accent}55`,
            color: accent,
          }}
        >
          {icon}
        </span>
        <div className="min-w-0">
          <div className="text-[12px] font-extrabold text-white leading-tight truncate">
            {title}
          </div>
          {subtitle && (
            <div className="text-[9.5px] text-slate-400 leading-tight truncate mt-0.5">
              {subtitle}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {badge && (
          <span className="px-1.5 py-0.5 rounded-md bg-[#0b0f17]/90 border border-white/10 text-[9.5px] font-bold text-slate-200">
            {badge}
          </span>
        )}
        <span
          className="w-5 h-5 rounded-md flex items-center justify-center border"
          style={{
            backgroundColor: isOpen ? `${accent}25` : '#0d121c',
            borderColor: isOpen ? `${accent}66` : '#2d3748',
            color: isOpen ? accent : '#94a3b8',
          }}
        >
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronLeft className="w-3.5 h-3.5" />
          )}
        </span>
      </div>
    </button>

    {isOpen && (
      <div className="p-2.5 space-y-2.5 bg-[#121722] border-t border-[#252e40]">
        {children}
      </div>
    )}
  </div>
);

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
    proximity_radar: false,
    trades_kings: true,
    zigzag: false,
    boxes_naming: false,
  });

  const [expandedTfs, setExpandedTfs] = useState<Record<string, boolean>>({});

  const toggleSec = (key: string) =>
    setOpenSec((prev) => ({ ...prev, [key]: !prev[key] }));

  const toggleTfPanel = (tf: FlagProTimeframe) =>
    setExpandedTfs((prev) => ({ ...prev, [tf]: !prev[tf] }));

  const setAllTfPanels = (open: boolean) => {
    const next: Record<string, boolean> = {};
    for (const tf of TF_TOP_DOWN_ORDER) next[tf] = open;
    setExpandedTfs(next);
  };

  const anyTfExpanded = TF_TOP_DOWN_ORDER.some((tf) => Boolean(expandedTfs[tf]));
  const activeShowBoxesCount = TF_TOP_DOWN_ORDER.filter(
    (tf) => settings.timeframes[tf].showBoxes
  ).length;
  const activePivotCount = TF_TOP_DOWN_ORDER.filter(
    (tf) => settings.timeframes[tf].useAsIndepPivot
  ).length;

  const snap = snapshotsByPane[activePaneId] || snapshotsByPane['pane-1'] || null;
  const isComputing = Boolean(isComputingByPane[activePaneId]);
  const digits = symbolInfo?.digits ?? 2;

  const [topView, setTopView] = useState<'settings' | 'trades' | 'zones'>('settings');
  const [tradeListFilter, setTradeListFilter] = useState<'all' | 'open' | 'closed'>('all');
  const [zoneListMode, setZoneListMode] = useState<'live' | 'all_visible'>('live');

  const openTradesCount = useMemo(
    () => (snap ? snap.trades.filter((t) => !t.isClosed).length : 0),
    [snap]
  );

  const filteredTopTrades = useMemo(() => {
    if (!snap) return [];
    const reversed = snap.trades.slice().reverse();
    if (tradeListFilter === 'open') return reversed.filter((t) => !t.isClosed);
    if (tradeListFilter === 'closed') return reversed.filter((t) => t.isClosed);
    return reversed;
  }, [snap, tradeListFilter]);

  const liveZones = useMemo(() => {
    if (!snap) return [];
    const pool =
      snap.visibleBoxes.length > 0
        ? snap.visibleBoxes
        : snap.boxes.filter((b) => b.passesRoleFilter && settings.timeframes[b.tf]?.showBoxes);
    return pool
      .filter((b) => !b.isMitigated || b.pricePositionVsBox === 'inside')
      .slice()
      .sort((a, b) => {
        const aInside = a.pricePositionVsBox === 'inside' ? 0 : 1;
        const bInside = b.pricePositionVsBox === 'inside' ? 0 : 1;
        if (aInside !== bInside) return aInside - bInside;
        const distDiff = (a.distanceToLivePips ?? 9999) - (b.distanceToLivePips ?? 9999);
        if (Math.abs(distDiff) > 0.05) return distDiff;
        return (b.reactedByIps?.length ?? 0) - (a.reactedByIps?.length ?? 0);
      });
  }, [snap, settings.timeframes]);

  const displayedZones = useMemo(() => {
    if (!snap) return [];
    if (zoneListMode === 'live') return liveZones;
    const pool = snap.visibleBoxes.length > 0 ? snap.visibleBoxes : liveZones;
    return pool.slice().sort((a, b) => {
      const aMit = a.isMitigated ? 1 : 0;
      const bMit = b.isMitigated ? 1 : 0;
      if (aMit !== bMit) return aMit - bMit;
      return (a.distanceToLivePips ?? 9999) - (b.distanceToLivePips ?? 9999);
    });
  }, [snap, zoneListMode, liveZones]);

  const renderTradeRow = (tr: SimulatedTradeSetup) => {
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
        (tr.hitTP > 0 ? `TP${tr.hitTP} (${netR >= 0 ? `+${netR}` : netR}R)` : `SL (${netR}R)`);
    return (
      <button
        key={tr.id}
        type="button"
        onClick={() => setFocusedBoxId(active ? null : tr.boxId)}
        className={`w-full px-2 py-1 rounded border text-right flex flex-col gap-0.5 transition-colors cursor-pointer ${
          active
            ? 'bg-[#ffd700]/15 border-[#ffd700]'
            : 'bg-[#131722] border-[#2a2e39] hover:border-[#434651]'
        }`}
      >
        <div className="flex items-center justify-between gap-1 w-full">
          <div className="flex items-center gap-1 min-w-0">
            <Crosshair className="w-3 h-3 shrink-0 text-[#787b86]" />
            <span dir="ltr" className="truncate text-[10.5px] font-medium text-white">
              {tr.nodeName ?? `${tr.tfTag} ${tr.conciseRole}`}
            </span>
          </div>
          <span dir="ltr" className={`text-[10px] font-bold shrink-0 ${outcomeColor}`}>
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
  };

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

        {/* Top Quick Buttons (Replacing Visible Boxes & Indep Pivots) */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            aria-pressed={topView === 'trades'}
            onClick={() => setTopView((prev) => (prev === 'trades' ? 'settings' : 'trades'))}
            className={`px-2 py-1.5 rounded-md border flex items-center justify-between gap-1 text-[10.5px] font-bold transition-all cursor-pointer ${
              topView === 'trades'
                ? 'bg-[#0284c7]/25 border-[#38bdf8] text-white shadow-sm'
                : 'bg-[#1e222d] border-[#2a2e39] text-[#d1d4dc] hover:border-[#38bdf8]/60 hover:text-white'
            }`}
          >
            <span className="flex items-center gap-1 min-w-0 truncate">
              <Target className="w-3.5 h-3.5 shrink-0 text-[#00e676]" />
              <span className="truncate">لیست معاملات زنده</span>
            </span>
            <span
              dir="ltr"
              className={`px-1.5 py-0.2 rounded text-[9.5px] font-mono shrink-0 ${
                openTradesCount > 0
                  ? 'bg-[#089981]/25 text-[#00e676] border border-[#00e676]/40'
                  : 'bg-[#0b0f17] text-slate-300'
              }`}
            >
              {snap ? snap.trades.length : 0}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={topView === 'zones'}
            onClick={() => setTopView((prev) => (prev === 'zones' ? 'settings' : 'zones'))}
            className={`px-2 py-1.5 rounded-md border flex items-center justify-between gap-1 text-[10.5px] font-bold transition-all cursor-pointer ${
              topView === 'zones'
                ? 'bg-[#f59e0b]/20 border-[#f59e0b] text-white shadow-sm'
                : 'bg-[#1e222d] border-[#2a2e39] text-[#d1d4dc] hover:border-[#f59e0b]/60 hover:text-white'
            }`}
          >
            <span className="flex items-center gap-1 min-w-0 truncate">
              <Layers className="w-3.5 h-3.5 shrink-0 text-[#ff9800]" />
              <span className="truncate">لیست نواحی زنده</span>
            </span>
            <span
              dir="ltr"
              className="px-1.5 py-0.2 rounded bg-[#0b0f17] text-[9.5px] font-mono text-[#ffb74d] shrink-0"
            >
              {liveZones.length}
            </span>
          </button>
        </div>

        {/* Remaining Telemetry Summary Strip (Radar / Reaction & Trades WinRate) */}
        <div className="grid grid-cols-2 gap-1 text-center">
          <div className="rounded bg-[#1e222d] border border-[#38bdf8]/35 py-0.5 px-1.5 flex items-center justify-between">
            <span className="text-[9px] text-[#38bdf8]">رادار / واکنش</span>
            <span dir="ltr" className="font-bold text-[10.5px] text-[#38bdf8]">
              {snap
                ? `${snap.stats.proximityRadarBoxes ?? 0} / ⚡${snap.stats.reactedRadarBoxes ?? 0}`
                : '0'}
            </span>
          </div>
          <div className="rounded bg-[#1e222d] border border-[#2a2e39] py-0.5 px-1.5 flex items-center justify-between">
            <span className="text-[9px] text-[#787b86]">معاملات</span>
            <span dir="ltr" className="font-bold text-[10.5px] text-[#00e676]">
              {snap && snap.stats.totalTrades > 0
                ? `${snap.stats.totalTrades} (${snap.stats.winRate}%)`
                : '0'}
            </span>
          </div>
        </div>

        {/* Quick Display Toggles for RTP & ENG overlays (instant canvas repaint, zero recompute) */}
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            aria-pressed={settings.showRtpLines !== false}
            onClick={() => updateSettings({ showRtpLines: settings.showRtpLines === false })}
            className={`px-2 py-0.5 rounded border text-[9.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              settings.showRtpLines !== false
                ? 'bg-[#3b82f6]/20 border-[#3b82f6]/70 text-[#93c5fd]'
                : 'bg-[#1e222d] border-[#2a2e39] text-[#787b86] hover:text-white'
            }`}
          >
            {settings.showRtpLines !== false ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            <span>نمایش RTP</span>
          </button>
          <button
            type="button"
            aria-pressed={settings.showEngulfLabels !== false}
            onClick={() => updateSettings({ showEngulfLabels: settings.showEngulfLabels === false })}
            className={`px-2 py-0.5 rounded border text-[9.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              settings.showEngulfLabels !== false
                ? 'bg-[#f59e0b]/20 border-[#f59e0b]/70 text-[#fcd34d]'
                : 'bg-[#1e222d] border-[#2a2e39] text-[#787b86] hover:text-white'
            }`}
          >
            {settings.showEngulfLabels !== false ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            <span>نمایش ENG</span>
          </button>
        </div>
      </div>

      {/* Dedicated Live Trades Panel (Opened from Top Button) */}
      {topView === 'trades' ? (
        <div className="flex-1 flex flex-col min-h-0 bg-[#0b0f17]">
          <div className="px-2.5 py-2 bg-[#131722] border-b border-[#2a2e39] flex items-center justify-between gap-1.5 shrink-0">
            <div className="flex items-center gap-1.5">
              <Target className="w-3.5 h-3.5 text-[#00e676]" />
              <span className="font-bold text-[11.5px] text-white">
                لیست معاملات زنده ({snap ? snap.trades.length : 0})
              </span>
            </div>
            <div className="flex items-center gap-1">
              {snap && snap.trades.length > 0 && (
                <button
                  type="button"
                  onClick={handleDownloadCsv}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#2962ff] hover:bg-[#1e53e5] text-white text-[10px] font-semibold cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>CSV</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setTopView('settings')}
                className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#1e222d] hover:bg-[#2a2e39] border border-[#2a2e39] text-[10px] text-slate-200 cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>تنظیمات</span>
              </button>
            </div>
          </div>

          <div className="px-2.5 py-1.5 bg-[#111622] border-b border-[#252e40] flex items-center justify-between gap-1 shrink-0">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'all', label: `همه (${snap?.trades.length ?? 0})` },
                  { id: 'open', label: `باز (${openTradesCount})` },
                  { id: 'closed', label: `بسته (${(snap?.trades.length ?? 0) - openTradesCount})` },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setTradeListFilter(pill.id)}
                  className={`px-2 py-0.5 rounded border text-[9.5px] font-semibold cursor-pointer transition-colors ${
                    tradeListFilter === pill.id
                      ? 'bg-[#0284c7]/25 border-[#38bdf8] text-white'
                      : 'bg-[#192131] border-[#2a2e39] text-slate-400 hover:text-white'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
            {focusedBoxId && (
              <button
                type="button"
                onClick={() => setFocusedBoxId(null)}
                className="text-[9.5px] text-[#ffd700] hover:underline cursor-pointer"
              >
                رفع تمرکز
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {filteredTopTrades.length === 0 ? (
              <div className="p-4 text-center text-[11px] text-[#787b86] rounded-lg border border-dashed border-[#2a2e39]">
                معامله‌ای مطابق این فیلتر روی چارت ثبت نشده است.
              </div>
            ) : (
              filteredTopTrades.map(renderTradeRow)
            )}
          </div>
        </div>
      ) : topView === 'zones' ? (
        /* Dedicated Live Zones Panel (Opened from Top Button) */
        <div className="flex-1 flex flex-col min-h-0 bg-[#0b0f17]">
          <div className="px-2.5 py-2 bg-[#131722] border-b border-[#2a2e39] flex items-center justify-between gap-1.5 shrink-0">
            <div className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-[#ff9800]" />
              <span className="font-bold text-[11.5px] text-white">
                لیست نواحی زنده ({liveZones.length})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setTopView('settings')}
              className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#1e222d] hover:bg-[#2a2e39] border border-[#2a2e39] text-[10px] text-slate-200 cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>تنظیمات</span>
            </button>
          </div>

          <div className="px-2.5 py-1.5 bg-[#111622] border-b border-[#252e40] flex items-center justify-between gap-1 shrink-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setZoneListMode('live')}
                className={`px-2 py-0.5 rounded border text-[9.5px] font-semibold cursor-pointer transition-colors ${
                  zoneListMode === 'live'
                    ? 'bg-[#f59e0b]/20 border-[#f59e0b] text-white'
                    : 'bg-[#192131] border-[#2a2e39] text-slate-400 hover:text-white'
                }`}
              >
                زنده / نسوخته ({liveZones.length})
              </button>
              <button
                type="button"
                onClick={() => setZoneListMode('all_visible')}
                className={`px-2 py-0.5 rounded border text-[9.5px] font-semibold cursor-pointer transition-colors ${
                  zoneListMode === 'all_visible'
                    ? 'bg-[#f59e0b]/20 border-[#f59e0b] text-white'
                    : 'bg-[#192131] border-[#2a2e39] text-slate-400 hover:text-white'
                }`}
              >
                همه باکس‌های چارت ({snap?.visibleBoxes.length ?? 0})
              </button>
            </div>
            {focusedBoxId && (
              <button
                type="button"
                onClick={() => setFocusedBoxId(null)}
                className="text-[9.5px] text-[#ffd700] hover:underline cursor-pointer"
              >
                رفع تمرکز
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {displayedZones.length === 0 ? (
              <div className="p-4 text-center text-[11px] text-[#787b86] rounded-lg border border-dashed border-[#2a2e39]">
                ناحیهٔ فعالی برای نمایش روی چارت وجود ندارد.
              </div>
            ) : (
              displayedZones.map((b) => {
                const focused = focusedBoxId === b.id;
                const hasIpReaction = Boolean(b.reactedByIps?.length);
                const isReacted = Boolean(b.hasReaction);
                const isInside = b.pricePositionVsBox === 'inside';
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setFocusedBoxId(focused ? null : b.id)}
                    className={`w-full px-2 py-1.5 rounded border text-right space-y-0.5 transition-colors cursor-pointer ${
                      focused
                        ? 'bg-[#ffd700]/15 border-[#ffd700]'
                        : isInside
                        ? 'bg-[#089981]/15 border-[#00e676]/55 hover:border-[#00e676]'
                        : hasIpReaction
                        ? 'bg-[#251807] border-[#ff9800]/50 hover:border-[#ff9800]'
                        : isReacted
                        ? 'bg-[#261f0d] border-[#ffd700]/40 hover:border-[#ffd700]'
                        : 'bg-[#131722] border-[#2a2e39] hover:border-[#434651]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        dir="ltr"
                        className="truncate text-[10.5px] font-bold"
                        style={{ color: b.drawColor }}
                      >
                        {hasIpReaction ? '🎯 ' : isReacted ? '⚡ ' : ''}
                        {b.displayLabel}
                      </span>
                      <span
                        dir="ltr"
                        className={`text-[9.5px] font-mono font-bold shrink-0 ${
                          isInside
                            ? 'text-[#00e676]'
                            : (b.distanceToLivePips ?? 9999) <= 25
                            ? 'text-[#38bdf8]'
                            : 'text-slate-300'
                        }`}
                      >
                        {isInside
                          ? 'INSIDE 🔥'
                          : b.distanceToLivePips !== undefined
                          ? `${b.distanceToLivePips}p`
                          : b.tfTag}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[9.5px] text-slate-400">
                      <span className={b.isBullish ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                        {b.isBullish ? '▲ خرید (حمایت)' : '▼ فروش (مقاومت)'}
                        {b.isMitigated && (
                          <span className="mr-1 text-slate-500">· مصرف‌شده</span>
                        )}
                      </span>
                      <span dir="ltr" className="font-mono text-[9.5px] text-slate-300">
                        {b.bottom.toFixed(digits)} – {b.top.toFixed(digits)}
                      </span>
                    </div>
                    {hasIpReaction && b.passport?.descriptionFa && (
                      <div className="text-[9.5px] text-slate-300 leading-snug line-clamp-2">
                        {b.passport.descriptionFa}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* Scrollable Accordion Cards */
        <div className="flex-1 overflow-y-auto p-2 space-y-2.5 bg-[#0b0f17]">
        {/* ===================================================================== */}
        {/* SECTION 1: TIMEFRAME MATRIX + GRANULAR NAMED BOX ROLE SELECTOR        */}
        {/* ===================================================================== */}
        <AccordionSectionCard
          title="تایم‌فریم‌ها، پیوت مستقل و باکس‌ها"
          subtitle="کنترل نمایش باکس‌ها، پیوت مرجع و نقش‌های مجاز"
          badge={`${activeShowBoxesCount} باکس · ${activePivotCount} پیوت`}
          accent="#f59e0b"
          icon={<Layers className="w-3.5 h-3.5" />}
          isOpen={Boolean(openSec.tf_matrix)}
          onToggle={() => toggleSec('tf_matrix')}
        >
          {/* Expand/Collapse All Timeframes Strip */}
          <div className="flex items-center justify-between gap-1 px-1 text-[9.5px] text-slate-400">
            <span>روی نام هر تایم‌فریم بزنید تا تنظیمات باکس باز شود</span>
            <button
              type="button"
              onClick={() => setAllTfPanels(!anyTfExpanded)}
              className="px-1.5 py-0.5 rounded bg-[#1a2232] hover:bg-[#232d42] border border-[#2d384d] text-[#f59e0b] font-semibold shrink-0 cursor-pointer"
            >
              {anyTfExpanded ? 'بستن همه' : 'باز کردن همه'}
            </button>
          </div>

          {/* Matrix Header */}
          <div className="grid grid-cols-12 items-center px-1.5 text-[10px] text-[#787b86] font-semibold">
            <span className="col-span-4">تایم / باکس‌ها</span>
            <span className="col-span-2 text-center">باکس</span>
            <span className="col-span-2 text-center text-[#ff9800]">پیوت</span>
            <span className="col-span-2 text-center text-[#ffd54f]">دهانه</span>
            <span className="col-span-2 text-left">خط</span>
          </div>

          {/* All Timeframe Cards (All 7 TFs are collapsible!) */}
          <div className="space-y-1.5">
            {TF_TOP_DOWN_ORDER.map((tf: FlagProTimeframe) => {
              const row = settings.timeframes[tf];
              const roles = row.visibleRoles || ALL_ROLES_VISIBLE;
              const isExpanded = Boolean(expandedTfs[tf]);
              const roleBadge = describeRolesBadge(roles);
              const isM1Disabled = tf === '1m' && settings.entryTimeframe === '5m';

              return (
                <div
                  key={tf}
                  className={`rounded-lg border transition-colors ${
                    isM1Disabled
                      ? 'bg-[#121620] border-[#252e40] opacity-55'
                      : row.showBoxes
                      ? 'bg-[#171d2b] border-[#2962ff]/55'
                      : row.useAsIndepPivot
                      ? 'bg-[#171d2b] border-[#ff9800]/50'
                      : 'bg-[#141925] border-[#252e40]'
                  }`}
                >
                  <div className="grid grid-cols-12 items-center px-1.5 py-1.5 gap-0.5">
                    <div className="col-span-4 flex items-center gap-1 min-w-0">
                      <input
                        type="color"
                        value={row.color}
                        onChange={(e) =>
                          updateTimeframe(tf, { color: e.target.value })
                        }
                        title={`رنگ باکس ${FLAGPRO_TF_LABELS[tf]}`}
                        className="w-3 h-3 rounded cursor-pointer bg-transparent border-0 p-0 shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => toggleTfPanel(tf)}
                        aria-expanded={isExpanded}
                        title={`باز/بسته کردن تنظیمات باکس‌های مجاز ${FLAGPRO_TF_LABELS[tf]}`}
                        className="flex items-center gap-1 min-w-0 px-1 py-0.5 rounded hover:bg-white/5 transition-colors cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-3 h-3 text-[#f59e0b] shrink-0" />
                        ) : (
                          <ChevronLeft className="w-3 h-3 text-slate-400 shrink-0" />
                        )}
                        <span dir="ltr" className="font-bold text-[11px] text-white shrink-0">
                          {FLAGPRO_TF_LABELS[tf]}
                        </span>
                        <span
                          dir="ltr"
                          className={`px-1 rounded text-[8.5px] font-semibold truncate ${
                            isM1Disabled
                              ? 'bg-[#2a2112] text-[#fbbf24]'
                              : roleBadge === 'همه'
                              ? 'bg-[#0b0f17] text-slate-400'
                              : 'bg-[#f59e0b]/15 text-[#fbbf24]'
                          }`}
                        >
                          {isM1Disabled ? '۵m+' : roleBadge}
                        </span>
                      </button>
                    </div>

                    <div className="col-span-2 flex justify-center">
                      <input
                        type="checkbox"
                        disabled={isM1Disabled}
                        checked={isM1Disabled ? false : row.showBoxes}
                        onChange={(e) =>
                          updateTimeframe(tf, { showBoxes: e.target.checked })
                        }
                        className="w-3.5 h-3.5 accent-[#2962ff] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      />
                    </div>

                    <div className="col-span-2 flex justify-center">
                      <input
                        type="checkbox"
                        disabled={isM1Disabled}
                        checked={isM1Disabled ? false : row.useAsIndepPivot}
                        onChange={(e) =>
                          updateTimeframe(tf, {
                            useAsIndepPivot: e.target.checked,
                          })
                        }
                        className="w-3.5 h-3.5 accent-[#ff9800] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      />
                    </div>

                    <div className="col-span-2 flex justify-center">
                      <input
                        type="checkbox"
                        disabled={isM1Disabled || !row.useAsIndepPivot}
                        checked={!isM1Disabled && row.showMouth && row.useAsIndepPivot}
                        onChange={(e) =>
                          updateTimeframe(tf, { showMouth: e.target.checked })
                        }
                        title={
                          isM1Disabled
                            ? 'در حالت ورود ۵ دقیقه، تایم ۱ دقیقه کاملاً غیرفعال است'
                            : row.useAsIndepPivot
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

                  {/* Granular Named Box Filter & Origin IP Source (Collapsible for ALL timeframes) */}
                  {isExpanded && (
                    <div
                      className={`px-2 pb-2 pt-1.5 border-t border-[#2a2e39]/80 bg-[#0d111a] space-y-1.5 rounded-b-lg ${
                        !row.showBoxes ? 'opacity-80 hover:opacity-100 transition-opacity' : ''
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
              <span>نمایش فلش پیوت مستقل روی چارت</span>
              <input
                type="checkbox"
                checked={settings.showIndepPivotMarkers}
                onChange={(e) =>
                  updateSettings({ showIndepPivotMarkers: e.target.checked })
                }
                className="w-3.5 h-3.5 accent-[#ff9800]"
              />
            </label>

            {settings.showIndepPivotMarkers && (
              <div className="rounded-lg bg-[#0d111a] border border-[#252e40] p-2 space-y-1.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-0.5">
                    <span className="block text-[9.5px] text-[#94a3b8]">مدل فلش:</span>
                    <select
                      value={settings.indepMarkerStyle ?? 'triangle'}
                      onChange={(e) =>
                        updateSettings({
                          indepMarkerStyle: e.target.value as IndepMarkerStyle,
                        })
                      }
                      className="w-full px-1.5 py-1 rounded bg-[#182030] border border-[#2a3346] text-[10px] text-white font-semibold outline-none cursor-pointer"
                    >
                      <option value="triangle">۱. فلش مثلثی کلاسیک</option>
                      <option value="stemmed">۲. فلش ساقه‌دار</option>
                      <option value="chevron">۳. فلش تیز کمانی</option>
                      <option value="badge">۴. فلش + کپسول تایم</option>
                    </select>
                  </label>

                  <label className="space-y-0.5">
                    <span className="block text-[9.5px] text-[#94a3b8]">رنگ فلش:</span>
                    <select
                      value={settings.indepMarkerColorMode ?? 'side'}
                      onChange={(e) =>
                        updateSettings({
                          indepMarkerColorMode: e.target.value as IndepMarkerColorMode,
                        })
                      }
                      className="w-full px-1.5 py-1 rounded bg-[#182030] border border-[#2a3346] text-[10px] text-white font-semibold outline-none cursor-pointer"
                    >
                      <option value="side">سقف / کف</option>
                      <option value="tf">هم‌رنگ تایم‌فریم</option>
                    </select>
                  </label>
                </div>

                {(settings.indepMarkerColorMode ?? 'side') === 'side' && (
                  <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px] text-slate-300">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="color"
                        value={settings.indepHighColor}
                        onChange={(e) =>
                          updateSettings({ indepHighColor: e.target.value })
                        }
                        className="w-3.5 h-3.5 rounded cursor-pointer bg-transparent border-0 p-0"
                      />
                      <span>رنگ سقف</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="color"
                        value={settings.indepLowColor}
                        onChange={(e) =>
                          updateSettings({ indepLowColor: e.target.value })
                        }
                        className="w-3.5 h-3.5 rounded cursor-pointer bg-transparent border-0 p-0"
                      />
                      <span>رنگ کف</span>
                    </label>
                  </div>
                )}
              </div>
            )}

            <label className="flex items-center justify-between cursor-pointer">
              <span>نمایش تایم‌فریم کنار فلش (مثلاً H4)</span>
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
        </AccordionSectionCard>

        {/* ===================================================================== */}
        {/* SECTION 1.5: SMART PRICE-PROXIMITY HISTORICAL RADAR & ANTI-CLUTTER    */}
        {/* ===================================================================== */}
        <AccordionSectionCard
          title="رادار هوشمند و ضد شلوغی چارت"
          subtitle="باکس‌های نزدیک قیمت و گره‌های واکنش IP"
          badge={settings.smartDisplayMode ? 'فوق‌خلوت روشن' : 'فوق‌خلوت خاموش'}
          accent="#38bdf8"
          icon={<Radar className="w-3.5 h-3.5" />}
          isOpen={Boolean(openSec.proximity_radar)}
          onToggle={() => toggleSec('proximity_radar')}
        >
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
        </AccordionSectionCard>

        {/* ===================================================================== */}
        {/* SECTION 2: TRADE SIMULATOR, 4-MODE SL & GOLDEN KINGS                  */}
        {/* ===================================================================== */}
        <AccordionSectionCard
          title="شبیه‌ساز معاملات، SL/TP و قفل باکس"
          subtitle="مدیریت حد ضرر، مدل خروج و قوانین سبد"
          badge={settings.zoneLock ? 'قفل فعال' : SL_MODE_SHORT_LABELS_FA[settings.slMode]}
          accent="#eab308"
          icon={<Crown className="w-3.5 h-3.5" />}
          isOpen={Boolean(openSec.trades_kings)}
          onToggle={() => toggleSec('trades_kings')}
        >
              {/* Entry & Execution Timeframe Selector (1m vs 5m, parity with Deep Backtest) */}
              <div className="rounded-lg bg-[#0f172a] border border-[#2962ff]/40 p-2 space-y-1">
                <label className="flex items-center justify-between gap-2 text-[10.5px] font-bold text-[#93c5fd]">
                  <span>تایم ورود و اجرا:</span>
                  <select
                    aria-label="تایم ورود و اجرا"
                    value={settings.entryTimeframe === '5m' ? '5m' : '1m'}
                    onChange={(e) =>
                      updateSettings({
                        entryTimeframe: e.target.value as EntryExecutionTimeframe,
                      })
                    }
                    className="px-2 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-[10.5px] text-white font-bold outline-none cursor-pointer"
                  >
                    <option value="1m">۱ دقیقه (1m+)</option>
                    <option value="5m">۵ دقیقه (5m+ بدون 1m)</option>
                  </select>
                </label>
                {settings.entryTimeframe === '5m' && (
                  <div className="text-[9.5px] text-[#7dd3fc] leading-snug">
                    هم‌تراز با بک‌تست ۵m+: ساختار، ورود و SL/TP فقط روی کندل‌های ۵ دقیقه اجرا می‌شوند (۱ دقیقه غیرفعال).
                  </div>
                )}
              </div>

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

                <div className="grid grid-cols-2 gap-1.5">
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
                  <div>
                    <label
                      className="block text-[9.5px] text-amber-300 font-semibold mb-0.5"
                      title="جلوگیری از ورود معاملات با استاپ ریزتر از این مقدار (پیش‌فرض ۲.۲ پیپ؛ ۰ = بدون محدودیت)"
                    >
                      حداقل استاپ (پیپ)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={settings.minStopPips}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        updateSettings({
                          minStopPips: Number.isFinite(val) ? Math.max(0, val) : 0,
                        });
                      }}
                      dir="ltr"
                      className="w-full px-1 py-0.5 rounded bg-[#131722] border border-amber-500/40 text-center text-amber-300 font-bold"
                    />
                  </div>
                </div>
              </div>

              {/* Zone lock apply mode (M-06): moved here into the zone-lock & simulator section */}
              <div className="pt-1.5 border-t border-[#2a2e39] space-y-1">
                <div className="text-[10px] text-[#9598a1]">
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
                        className={`px-2 py-1 rounded border text-[10px] whitespace-nowrap transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#2962ff]/20 text-[#38bdf8] border-[#2962ff]/70 font-bold'
                            : 'bg-[#131722] text-[#d1d4dc] border-[#2a2e39] hover:bg-[#2962ff]/10'
                        }`}
                      >
                        {ZONE_LOCK_APPLY_MODE_LABELS_FA[mode]}
                      </button>
                    );
                  })}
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

              {/* Recent Simulated Trades List & CSV Export */}
              {snap && snap.trades.length > 0 && (
                <div className="pt-2 border-t border-[#2a2e39] space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10.5px] font-bold text-white">
                      لیست معاملات روی چارت ({snap.trades.length})
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setTopView('trades')}
                        className="px-1.5 py-0.5 rounded bg-[#1e222d] hover:bg-[#2a2e39] border border-[#2a2e39] text-[9.5px] text-[#38bdf8] cursor-pointer"
                      >
                        نمایش کامل
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadCsv}
                        className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#2962ff] hover:bg-[#1e53e5] text-white text-[10px] font-semibold cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>خروجی CSV</span>
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[160px] overflow-y-auto space-y-1 pr-0.5">
                    {snap.trades.slice(-15).reverse().map(renderTradeRow)}
                  </div>
                </div>
              )}
        </AccordionSectionCard>

        {/* ===================================================================== */}
        {/* SECTION 3: ZIGZAG ENGINE SETTINGS                                     */}
        {/* ===================================================================== */}
        <AccordionSectionCard
          title="موتور زیگزاگ و ساختار پایه"
          subtitle="الگوریتم سوئینگ و عمق تاریخی"
          badge={
            settings.zigzag.mode === 'tv_standard'
              ? `TV · D${settings.zigzag.depth}`
              : `FlagPro · ${settings.zigzag.swingBars}`
          }
          accent="#3b82f6"
          icon={<Sliders className="w-3.5 h-3.5" />}
          isOpen={Boolean(openSec.zigzag)}
          onToggle={() => toggleSec('zigzag')}
        >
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
        </AccordionSectionCard>

        {/* ===================================================================== */}
        {/* SECTION 4: BOX EXTENSION, OVERLAP & FLAG NAMING                       */}
        {/* ===================================================================== */}
        <AccordionSectionCard
          title="امتداد باکس‌ها، DP و نام‌گذاری"
          subtitle="مدل امتداد، هم‌پوشانی و فرمت برچسب"
          badge={settings.labelFormat === 'concise' ? 'کوتاه' : 'زنجیره کامل'}
          accent="#10b981"
          icon={<Sparkles className="w-3.5 h-3.5" />}
          isOpen={Boolean(openSec.boxes_naming)}
          onToggle={() => toggleSec('boxes_naming')}
        >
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

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.enableRTP !== false}
                      onChange={(e) => updateSettings({ enableRTP: e.target.checked })}
                      className="w-3.5 h-3.5 accent-[#3b82f6]"
                    />
                    <span>تشخیص و رسم RTP (M5 به بالا)</span>
                  </label>
                  <div className="flex items-center gap-1 text-[10px] text-slate-300">
                    <span>حداقل٪:</span>
                    <input
                      type="number"
                      min={50}
                      max={98}
                      value={settings.rtpMinRetracePct ?? 80}
                      onChange={(e) =>
                        updateSettings({
                          rtpMinRetracePct: Math.min(98, Math.max(50, Number(e.target.value) || 80)),
                        })
                      }
                      dir="ltr"
                      className="w-12 px-1 py-0.5 rounded bg-[#131722] border border-[#2a2e39] text-center text-white outline-none"
                    />
                  </div>
                </div>
                <label className="flex items-center justify-between pr-5 text-[10px] text-[#9598a1] cursor-pointer">
                  <span>نمایش خطوط RTP روی چارت</span>
                  <input
                    type="checkbox"
                    checked={settings.showRtpLines !== false}
                    onChange={(e) => updateSettings({ showRtpLines: e.target.checked })}
                    className="w-3.5 h-3.5 accent-[#3b82f6]"
                  />
                </label>
              </div>

              <div className="space-y-1">
                <label className="flex items-center justify-between cursor-pointer">
                  <span>تشخیص و نمایش ENG (Engulf)</span>
                  <input
                    type="checkbox"
                    checked={settings.enableEngulf !== false}
                    onChange={(e) => updateSettings({ enableEngulf: e.target.checked })}
                    className="w-3.5 h-3.5 accent-[#f59e0b]"
                  />
                </label>
                <label className="flex items-center justify-between pr-5 text-[10px] text-[#9598a1] cursor-pointer">
                  <span>نمایش برچسب‌های ENG روی چارت</span>
                  <input
                    type="checkbox"
                    checked={settings.showEngulfLabels !== false}
                    onChange={(e) => updateSettings({ showEngulfLabels: e.target.checked })}
                    className="w-3.5 h-3.5 accent-[#f59e0b]"
                  />
                </label>
              </div>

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
        </AccordionSectionCard>
      </div>
      )}
    </div>
  );
};
