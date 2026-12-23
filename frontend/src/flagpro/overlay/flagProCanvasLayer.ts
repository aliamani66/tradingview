import { registerIndicator, KLineData } from 'klinecharts';
import { Candle } from '../../types/chart';
import type { BacktestTrade } from '../backtest/tradePass';
import {
  evaluateTradeWithExitModel,
  getActiveTpConfigForExitModel,
} from '../engine/exitModelEvaluator';
import { findBarIndexMs } from '../engine/pivotTimeMapper';
import type { ExplanationOverlay } from '../engine/nodeExplanation';
import { formatEngulfCanvasLabel } from '../engine/engulfEngine';
import { formatRtpCanvasLabel } from '../engine/rtpEngine';
import { cloneTradeWithExecution } from '../engine/tradeSimulator';
import {
  FlagBoxItem,
  FlagLineStyle,
  FlagProComputedSnapshot,
  FlagProSettings,
  IndepMarkerStyle,
} from '../types';
import {
  computeStaggeredLiveRightEdges,
  placeCanvasBadgeRect,
  PlacedBadgeRect,
  resolveBoxDrawExtent,
} from './boxDrawExtent';
import { buildInspectOverlay, InspectOverlayShape } from './inspectTrade';
import { resolveTradeExecutionSpec, tradesToInspectForBox } from '../engine/zoneLock';

export const FLAGPRO_INDICATOR_NAME = 'FLAGPRO_CANVAS_ENGINE';

export interface RenderedBoxHitRect {
  box: FlagBoxItem;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PaneRenderPayload {
  snapshot: FlagProComputedSnapshot | null;
  settings: FlagProSettings;
  focusedBoxId: string | null;
  digits: number;
  inspectedTrade?: BacktestTrade | null;
  inspectedTrades?: BacktestTrade[];
  replayTimeMs?: number;
  isolatedChainBoxIds?: string[] | null;
  explanation?: ExplanationOverlay | null;
}

const panePayloads = new Map<string, PaneRenderPayload>();
const paneHitRects = new Map<string, RenderedBoxHitRect[]>();
let isRegistered = false;

export function setFlagProPaneRenderPayload(
  paneId: string,
  payload: PaneRenderPayload | null
): void {
  if (!payload) {
    panePayloads.delete(paneId);
    paneHitRects.delete(paneId);
    return;
  }
  panePayloads.set(paneId, payload);
}

export function getFlagProHitBoxAtPoint(
  paneId: string,
  px: number,
  py: number
): FlagBoxItem | null {
  const rects = paneHitRects.get(paneId);
  if (!rects || rects.length === 0) return null;

  // Hit-test in reverse paint order (topmost/smallest box wins)
  // Prefer clicking near border or top label area so inside-box candle panning stays effortless
  for (let i = rects.length - 1; i >= 0; i--) {
    const r = rects[i];
    const inHoriz = px >= r.x - 4 && px <= r.x + r.width + 4;
    const inVert = py >= r.y - 16 && py <= r.y + r.height + 4;
    if (!inHoriz || !inVert) continue;

    const nearTop = Math.abs(py - r.y) <= 14;
    const nearBottom = Math.abs(py - (r.y + r.height)) <= 6;
    const nearLeft = Math.abs(px - r.x) <= 6;
    const nearRight = Math.abs(px - (r.x + r.width)) <= 6;

    if (nearTop || nearBottom || nearLeft || nearRight) {
      return r.box;
    }
  }
  return null;
}

function hexToRgba(color: string, alpha: number): string {
  const clean = (color || '#2962ff').trim();
  if (clean.startsWith('rgba(')) return clean;
  if (clean.startsWith('#')) {
    const hex = clean.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(41, 98, 255, ${alpha})`;
}

// A small, stable difference between overlapping nodes, independent of paint order and focus.
function boxTintStep(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  return (hash >>> 0) % 5 - 2;
}

function boxTint(color: string, alpha: number) {
  const rgb = color.match(/^rgba?\(\s*([^,]+,\s*[^,]+,\s*[^,)]+)/i);
  return rgb ? `rgba(${rgb[1]}, ${alpha})` : hexToRgba(color, alpha);
}

export function getLineDashPattern(style: FlagLineStyle): number[] {
  switch (style) {
    case 'long_dash':
      return [11, 5];
    case 'dashed':
      return [6, 4];
    case 'dash_dot':
      return [9, 3, 2, 3];
    case 'dash_dot_dot':
      return [9, 3, 2, 3, 2, 3];
    case 'dotted':
      return [2, 3];
    case 'solid':
    default:
      return [];
  }
}

function applyDashStyle(ctx: CanvasRenderingContext2D, style: FlagLineStyle): void {
  ctx.setLineDash(getLineDashPattern(style));
}

function tsToPixelX(
  tsMs: number,
  candles: Candle[],
  xAxis: any,
  barSpace: number
): number {
  const n = candles.length;
  if (n === 0) return 0;
  const firstTs = candles[0].timestamp;
  if (tsMs < firstTs && n >= 2) {
    const tfStepMs = Math.max(1000, candles[1].timestamp - firstTs);
    const missingBars = (firstTs - tsMs) / tfStepMs;
    return xAxis.convertToPixel(0) - missingBars * barSpace;
  }
  const lastTs = candles[n - 1].timestamp;
  if (tsMs > lastTs && n >= 2) {
    const tfStepMs = Math.max(1000, lastTs - candles[n - 2].timestamp);
    const extraBars = (tsMs - lastTs) / tfStepMs;
    return xAxis.convertToPixel(n - 1) + extraBars * barSpace;
  }
  const idx = findBarIndexMs(candles, tsMs);
  return xAxis.convertToPixel(Math.max(0, idx));
}

function drawRoundedBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const rad = Math.min(radius, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawIndepPivotArrow(params: {
  ctx: CanvasRenderingContext2D;
  x: number;
  rawY: number;
  isHigh: boolean;
  pending: boolean;
  style: IndepMarkerStyle;
  color: string;
  radius: number;
  tfLabel: string | null;
  viewLeft: number;
  viewRight: number;
}): void {
  const { ctx, x, rawY, isHigh, pending, style, color, radius, tfLabel, viewLeft, viewRight } = params;
  const dir = isHigh ? -1 : 1; // -1 above high wick pointing down; +1 below low wick pointing up
  const tipY = rawY + dir * 4;
  let pts: Array<[number, number]>;
  let labelAnchorY = tipY + dir * (radius * 2.1 + 3);

  if (style === 'stemmed') {
    const neckY = tipY + dir * (radius * 1.45);
    const tailY = tipY + dir * (radius * 3.0);
    const hw = radius + 0.6;
    pts = [[x, tipY], [x - hw, neckY], [x + hw, neckY]];
    ctx.beginPath();
    ctx.moveTo(x, neckY);
    ctx.lineTo(x, tailY);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.stroke();
    labelAnchorY = tailY + dir * 3;
  } else if (style === 'chevron') {
    const wingY = tipY + dir * (radius * 2.2);
    const notchY = tipY + dir * (radius * 1.45);
    const hw = radius + 1.6;
    pts = [[x, tipY], [x - hw, wingY], [x, notchY], [x + hw, wingY]];
    labelAnchorY = wingY + dir * 3;
  } else if (style === 'badge') {
    const baseY = tipY + dir * (radius * 1.45);
    const hw = radius + 0.5;
    pts = [[x, tipY], [x - hw, baseY], [x + hw, baseY]];
    labelAnchorY = baseY;
  } else {
    // 'triangle' (default)
    const baseY = tipY + dir * (radius * 2.1);
    const hw = radius + 1.2;
    pts = [[x, tipY], [x - hw, baseY], [x + hw, baseY]];
    labelAnchorY = baseY + dir * 3;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  if (pending) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    ctx.fill();
  }

  if (!tfLabel) return;

  if (style === 'badge') {
    ctx.font = 'bold 9px "Segoe UI", Tahoma, sans-serif';
    const pillW = Math.max(22, Math.ceil(ctx.measureText(tfLabel).width) + 8);
    const pillH = 13;
    const pillY = isHigh ? labelAnchorY - pillH - 2 : labelAnchorY + 2;
    const pillX = Math.max(viewLeft + 2, Math.min(viewRight - pillW - 14, x - pillW * 0.5));
    drawRoundedBox(ctx, pillX, pillY, pillW, pillH, 3.5);
    if (pending) {
      ctx.fillStyle = 'rgba(13, 17, 26, 0.88)';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = color;
    } else {
      ctx.fillStyle = color;
      ctx.fill();
      ctx.fillStyle = '#090d16';
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tfLabel, pillX + pillW * 0.5, pillY + pillH * 0.5 + 0.5);
    return;
  }

  ctx.font = 'bold 9.5px "Segoe UI", Tahoma, sans-serif';
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = isHigh ? 'bottom' : 'top';
  const halfTagW = ctx.measureText(tfLabel).width * 0.5;
  const tagX = Math.max(viewLeft + halfTagW + 4, Math.min(viewRight - halfTagW - 14, x));
  ctx.fillText(tfLabel, tagX, labelAnchorY);
}

function drawSingleInspectedTradeOverlay(params: {
  ctx: CanvasRenderingContext2D;
  ov: InspectOverlayShape;
  candles: Candle[];
  xAxis: any;
  yAxis: any;
  barSpace: number;
  barStepMs: number;
  viewLeft: number;
  viewRight: number;
  viewTop: number;
  digits: number;
  clockMs: number;
}): void {
  const {
    ctx,
    ov,
    candles,
    xAxis,
    yAxis,
    barSpace,
    barStepMs,
    viewLeft,
    viewRight,
    viewTop,
    digits,
    clockMs,
  } = params;

  // Draw the stored node box with `nodeName` label
  const bxLeft = Math.max(viewLeft, tsToPixelX(ov.box.t1Ms, candles, xAxis, barSpace));
  const bxRight = Math.min(
    viewRight,
    Math.max(bxLeft + 18, tsToPixelX(ov.box.t2Ms, candles, xAxis, barSpace))
  );
  const byTop = yAxis.convertToPixel(ov.box.top);
  const byBot = yAxis.convertToPixel(ov.box.bottom);
  const rectY = Math.min(byTop, byBot);
  const rectH = Math.max(2, Math.abs(byBot - byTop));
  const accent = ov.box.isBuy ? '#38bdf8' : '#f43f5e';

  if (bxRight >= viewLeft && bxLeft <= viewRight) {
    ctx.fillStyle = ov.box.isBuy
      ? 'rgba(56, 189, 248, 0.20)'
      : 'rgba(244, 63, 94, 0.20)';
    ctx.fillRect(bxLeft, rectY, bxRight - bxLeft, rectH);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([]);
    ctx.strokeRect(bxLeft, rectY, bxRight - bxLeft, rectH);

    ctx.font = 'bold 11px "Segoe UI", Tahoma, sans-serif';
    ctx.fillStyle = '#fef08a';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    const inspectRuleSuffix = ov.matchedRuleLabel ? ` · ${ov.matchedRuleLabel}` : '';
    ctx.fillText(`🔍 ${ov.box.label}${inspectRuleSuffix}`, bxLeft + 4, rectY - 3);
  }

  // Draw Entry / SL / active TP lines from `entry.timeMs` up to `min(clockMs, exit.timeMs)`
  const lineStartTs = ov.entry.timeMs;
  const lineEndTs =
    ov.exit && clockMs >= ov.exit.timeMs
      ? ov.exit.timeMs
      : Math.max(ov.entry.timeMs + 6 * barStepMs, clockMs);
  const lx1 = Math.max(viewLeft, tsToPixelX(lineStartTs, candles, xAxis, barSpace));
  const lx2 = Math.min(
    viewRight,
    Math.max(lx1 + 60, tsToPixelX(lineEndTs, candles, xAxis, barSpace))
  );

  if (lx2 >= viewLeft && lx1 <= viewRight) {
    const activeTpSet = ov.activeTpLevels ? new Set(ov.activeTpLevels) : null;
    ctx.font = 'bold 10px "Segoe UI", sans-serif';
    for (const ln of ov.lines) {
      if (
        activeTpSet &&
        ln.kind.startsWith('tp') &&
        !activeTpSet.has(Number(ln.kind.slice(2)))
      ) {
        continue;
      }
      const ly = yAxis.convertToPixel(ln.price);
      const hitReached = Boolean(ln.hitTimeMs && ln.hitTimeMs > 0 && clockMs >= ln.hitTimeMs);
      const segEndTs = hitReached ? Math.min(lineEndTs, ln.hitTimeMs!) : lineEndTs;
      const segX2 = Math.min(
        viewRight,
        Math.max(lx1 + 24, tsToPixelX(segEndTs, candles, xAxis, barSpace))
      );

      ctx.beginPath();
      if (ln.kind === 'entry') {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.9;
        ctx.setLineDash([]);
      } else if (ln.kind === 'sl') {
        ctx.strokeStyle = '#ff6d00';
        ctx.lineWidth = 1.7;
        ctx.setLineDash([5, 3]);
      } else {
        ctx.strokeStyle = hitReached ? '#34d399' : 'rgba(16, 185, 129, 0.55)';
        ctx.lineWidth = hitReached ? 1.8 : 1.2;
        ctx.setLineDash(hitReached ? [] : [3, 3]);
      }
      ctx.moveTo(lx1, ly);
      ctx.lineTo(segX2, ly);
      ctx.stroke();

      if (hitReached && ln.hitTimeMs) {
        const hx = tsToPixelX(ln.hitTimeMs, candles, xAxis, barSpace);
        if (hx >= viewLeft && hx <= viewRight) {
          ctx.beginPath();
          ctx.fillStyle = '#10b981';
          ctx.arc(hx, ly, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }

      ctx.setLineDash([]);
      ctx.fillStyle =
        ln.kind === 'entry'
          ? '#ffffff'
          : ln.kind === 'sl'
          ? '#ff9800'
          : hitReached
          ? '#34d399'
          : '#6ee7b7';
      ctx.textAlign = 'left';
      ctx.textBaseline = ln.kind === 'sl' ? 'top' : 'bottom';
      ctx.fillText(
        `${ln.kind.toUpperCase()} ${ln.price.toFixed(digits)}${hitReached ? ' ✓' : ''}`,
        lx1 + 4,
        ln.kind === 'sl' ? ly + 2 : ly - 2
      );
    }
  }

  // Entry marker
  const exX = tsToPixelX(ov.entry.timeMs, candles, xAxis, barSpace);
  const exY = yAxis.convertToPixel(ov.entry.price);
  if (exX >= viewLeft && exX <= viewRight) {
    ctx.beginPath();
    ctx.fillStyle = ov.box.isBuy ? '#00e676' : '#ff5252';
    ctx.arc(exX, exY, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Exit marker + exit reason badge — drawn ONLY once the clock has reached `ov.exit.timeMs`
  if (ov.exit && clockMs >= ov.exit.timeMs) {
    const outX = tsToPixelX(ov.exit.timeMs, candles, xAxis, barSpace);
    const outY = yAxis.convertToPixel(ov.exit.price);
    if (outX >= viewLeft && outX <= viewRight) {
      ctx.beginPath();
      ctx.fillStyle = ov.exit.isWin ? '#10b981' : '#f43f5e';
      ctx.arc(outX, outY, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      const badge = `خروج: ${ov.exit.reason}`;
      ctx.font = 'bold 10.5px "Segoe UI", Tahoma, sans-serif';
      const tw = ctx.measureText(badge).width + 12;
      const bx = Math.min(viewRight - tw - 4, outX + 6);
      const by = Math.max(viewTop + 4, outY - 22);
      ctx.fillStyle = ov.exit.isWin ? 'rgba(6, 78, 59, 0.92)' : 'rgba(136, 19, 55, 0.92)';
      ctx.fillRect(bx, by, tw, 18);
      ctx.strokeStyle = ov.exit.isWin ? '#34d399' : '#fb7185';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, tw, 18);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge, bx + 6, by + 9);
    }
  }
}

export function ensureFlagProIndicatorRegistered(): void {
  if (isRegistered) return;
  isRegistered = true;

  registerIndicator({
    name: FLAGPRO_INDICATOR_NAME,
    shortName: 'FlagPro',
    calcParams: ['pane-1', 0],
    figures: [],
    calc: (dataList: KLineData[]) => {
      // Lightweight pass-through row array required by KLineCharts to invoke `draw`
      return dataList.map(() => ({}));
    },
    draw: ({ ctx, kLineDataList, bounding, indicator, xAxis, yAxis, visibleRange }: any) => {
      const paneId = String(indicator?.calcParams?.[0] || 'pane-1');
      const payload = panePayloads.get(paneId);
      const hasInspect =
        Boolean(payload?.inspectedTrade) ||
        Boolean(payload?.inspectedTrades && payload.inspectedTrades.length > 0);
      if (
        !payload ||
        (!hasInspect && (!payload.snapshot || !payload.settings.enabled))
      ) {
        paneHitRects.set(paneId, []);
        return false;
      }

      const {
        snapshot,
        settings,
        focusedBoxId,
        digits,
        inspectedTrade,
        inspectedTrades,
        replayTimeMs,
        isolatedChainBoxIds,
      } = payload;
      const explanationNodes = payload.explanation?.nodes ?? null;
      const explanationActive = Boolean(explanationNodes && explanationNodes.length > 0);
      const explanationBoxMap = explanationActive ? new Map<string, FlagBoxItem>() : null;
      if (explanationActive && explanationNodes && explanationBoxMap) {
        for (const node of explanationNodes) {
          if (node.kind !== 'box') continue;
          if (replayTimeMs && Math.max(node.timeMs, node.box.confirmationTimeMs) > replayTimeMs) {
            continue;
          }
          if (!explanationBoxMap.has(node.box.id)) {
            explanationBoxMap.set(node.box.id, node.box);
          }
        }
      }
      const chainSet = explanationBoxMap
        ? new Set(explanationBoxMap.keys())
        : isolatedChainBoxIds && isolatedChainBoxIds.length > 0
        ? new Set(isolatedChainBoxIds)
        : null;
      const chainBoxes = explanationBoxMap
        ? Array.from(explanationBoxMap.values())
        : chainSet && snapshot
        ? snapshot.boxes.filter((b) => chainSet.has(b.id))
        : null;
      const activeInspectedList =
        inspectedTrades && inspectedTrades.length > 0
          ? inspectedTrades
          : inspectedTrade
          ? [inspectedTrade]
          : [];
      const candles = (kLineDataList || []) as Candle[];
      if (candles.length === 0 || !visibleRange) {
        paneHitRects.set(paneId, []);
        return false;
      }

      const viewLeft = bounding?.left ?? 0;
      const viewTop = bounding?.top ?? 0;
      const viewWidth = bounding?.width ?? ctx.canvas.width;
      const viewHeight = bounding?.height ?? ctx.canvas.height;
      const viewRight = viewLeft + viewWidth;
      const viewBottom = viewTop + viewHeight;

      const fromIdx = Math.max(0, visibleRange.from - 2);
      const toIdx = Math.min(candles.length - 1, visibleRange.to + 2);
      const visStartTs = candles[fromIdx]?.timestamp ?? 0;
      const visEndTs = (candles[toIdx]?.timestamp ?? Number.MAX_SAFE_INTEGER) + 86_400_000;

      const barSpace =
        toIdx > fromIdx
          ? Math.max(1, Math.abs(xAxis.convertToPixel(fromIdx + 1) - xAxis.convertToPixel(fromIdx)))
          : 8;

      const hitList: RenderedBoxHitRect[] = [];

      ctx.save();
      ctx.beginPath();
      ctx.rect(viewLeft, viewTop, viewWidth, viewHeight);
      ctx.clip();

      if (snapshot && settings.enabled && !(activeInspectedList.length > 0 && paneId === 'pane-1')) {
      // =========================================================================
      // 1. BASE ZIGZAG & MARKET STRUCTURE LABELS (HH / HL / LH / LL)
      // =========================================================================
      if (settings.showChartZigZag && snapshot.chartZigZag.length >= 2) {
        const zz = snapshot.chartZigZag;
        for (let i = 0; i < zz.length - 1; i++) {
          const p1 = zz[i];
          const p2 = zz[i + 1];
          if (p2.timestampMs < visStartTs || p1.timestampMs > visEndTs) continue;

          const x1 = tsToPixelX(p1.timestampMs, candles, xAxis, barSpace);
          const y1 = yAxis.convertToPixel(p1.price);
          const x2 = tsToPixelX(p2.timestampMs, candles, xAxis, barSpace);
          const y2 = yAxis.convertToPixel(p2.price);

          if ((x1 < viewLeft - 50 && x2 < viewLeft - 50) || (x1 > viewRight + 50 && x2 > viewRight + 50)) {
            continue;
          }

          const isUpLeg = p2.price >= p1.price;
          ctx.beginPath();
          ctx.strokeStyle = isUpLeg ? settings.zigZagBullColor : settings.zigZagBearColor;
          ctx.lineWidth = settings.zigZagLineWidth;
          ctx.setLineDash(p2.confirmed ? [] : [4, 4]);
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }

        if (settings.showStructureLabels) {
          ctx.setLineDash([]);
          ctx.font = 'bold 10px "Segoe UI", Tahoma, sans-serif';
          ctx.textAlign = 'center';

          for (let i = 0; i < zz.length; i++) {
            const p = zz[i];
            if (!p.confirmed) continue;
            if (p.timestampMs < visStartTs || p.timestampMs > visEndTs) continue;

            const x = tsToPixelX(p.timestampMs, candles, xAxis, barSpace);
            if (x < viewLeft || x > viewRight) continue;
            const y = yAxis.convertToPixel(p.price);

            const isBullTag = p.label === 'HH' || p.label === 'HL';
            ctx.fillStyle = isBullTag ? settings.zigZagBullColor : settings.zigZagBearColor;
            ctx.textBaseline = p.isHigh ? 'bottom' : 'top';
            const halfW = ctx.measureText(p.label).width * 0.5;
            const labelX = Math.max(
              viewLeft + halfW + 4,
              Math.min(viewRight - halfW - 14, x)
            );
            ctx.fillText(p.label, labelX, p.isHigh ? y - 6 : y + 6);
          }
        }
      }

      // =========================================================================
      // 2. RS ORIGIN BREAKOUT LINES
      // =========================================================================
      if (settings.enableOriginLines && snapshot.rsLines.length > 0) {
        ctx.font = 'bold 10px "Segoe UI", sans-serif';
        for (const ln of snapshot.rsLines) {
          if (
            chainBoxes &&
            !chainBoxes.some(
              (b) =>
                b.tf === ln.tf &&
                (b.topPivotTimeMs === ln.startTimeMs ||
                  b.bottomPivotTimeMs === ln.startTimeMs ||
                  b.t1Ms === ln.startTimeMs ||
                  (b.rsParentBoxId &&
                    chainSet!.has(b.rsParentBoxId) &&
                    b.rsBreakTimeMs === ln.endTimeMs))
            )
          ) {
            continue;
          }
          if (ln.endTimeMs < visStartTs || ln.startTimeMs > visEndTs) continue;
          const x1 = tsToPixelX(ln.startTimeMs, candles, xAxis, barSpace);
          const x2 = tsToPixelX(ln.endTimeMs, candles, xAxis, barSpace);
          if (x2 < viewLeft || x1 > viewRight) continue;
          const y = yAxis.convertToPixel(ln.price);
          if (y < viewTop - 20 || y > viewBottom + 20) continue;

          ctx.beginPath();
          ctx.strokeStyle = ln.color;
          ctx.lineWidth = ln.width;
          applyDashStyle(ctx, ln.style);
          ctx.moveTo(Math.max(viewLeft, x1), y);
          ctx.lineTo(Math.min(viewRight, x2), y);
          ctx.stroke();

          ctx.setLineDash([]);
          ctx.fillStyle = ln.color;
          ctx.textAlign = 'center';
          ctx.textBaseline = ln.isFromHighTarget ? 'top' : 'bottom';
          const midX = (Math.max(viewLeft, x1) + Math.min(viewRight, x2)) * 0.5;
          ctx.fillText(ln.label, midX, ln.isFromHighTarget ? y + 3 : y - 3);
        }
      }

      // =========================================================================
      // 2.5. RTP (RETURN TO PIVOT) DASHED LINES
      // =========================================================================
      if (
        settings.enableRTP !== false &&
        settings.showRtpLines !== false &&
        snapshot.rtpLines &&
        snapshot.rtpLines.length > 0
      ) {
        ctx.font = 'bold 10px "Segoe UI", sans-serif';
        for (const rtp of snapshot.rtpLines) {
          if (rtp.boxTf === '1m' || rtp.pivotTf === '1m') continue;
          if (chainSet && !chainSet.has(rtp.boxId)) continue;
          if (rtp.returnTimeMs < visStartTs || rtp.anchorTimeMs > visEndTs) continue;
          const x1 = tsToPixelX(rtp.anchorTimeMs, candles, xAxis, barSpace);
          const x2 = tsToPixelX(rtp.returnTimeMs, candles, xAxis, barSpace);
          if ((x1 < viewLeft && x2 < viewLeft) || (x1 > viewRight && x2 > viewRight)) continue;
          const y1 = yAxis.convertToPixel(rtp.anchorPrice);
          const y2 = yAxis.convertToPixel(rtp.returnPrice);

          ctx.beginPath();
          ctx.strokeStyle = '#3b82f6';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 4]);
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.setLineDash([]);

          for (const [cx, cy] of [
            [x1, y1],
            [x2, y2],
          ]) {
            if (cx < viewLeft - 6 || cx > viewRight + 6) continue;
            ctx.beginPath();
            ctx.arc(cx, cy, 4, 0, Math.PI * 2);
            ctx.strokeStyle = '#3b82f6';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }

          const midX = (x1 + x2) * 0.5;
          const midY = (y1 + y2) * 0.5;
          if (midX >= viewLeft && midX <= viewRight) {
            ctx.fillStyle = '#3b82f6';
            ctx.textAlign = 'center';
            ctx.textBaseline = rtp.isBullish ? 'top' : 'bottom';
            ctx.fillText(
              formatRtpCanvasLabel(rtp),
              midX,
              rtp.isBullish ? midY + 5 : midY - 5
            );
          }
        }
        ctx.setLineDash([]);
      }

      // =========================================================================
      // 2.6. ENG / PURE ENG WICK SWEEP LABELS
      // =========================================================================
      if (
        settings.enableEngulf !== false &&
        settings.showEngulfLabels !== false &&
        snapshot.engulfEvents &&
        snapshot.engulfEvents.length > 0
      ) {
        ctx.setLineDash([]);
        ctx.font = 'bold 9.5px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        for (const ev of snapshot.engulfEvents) {
          if (ev.engulfedTf === '1m') continue;
          if (
            chainSet &&
            !chainSet.has(ev.engulfedBoxId) &&
            !(ev.createdBoxId && chainSet.has(ev.createdBoxId))
          ) {
            continue;
          }
          if (ev.wickTimeMs < visStartTs || ev.wickTimeMs > visEndTs) continue;
          const x = tsToPixelX(ev.wickTimeMs, candles, xAxis, barSpace);
          if (x < viewLeft - 50 || x > viewRight + 50) continue;
          const y = yAxis.convertToPixel(ev.wickPrice);
          if (y < viewTop - 25 || y > viewBottom + 25) continue;

          const color = ev.isPureEngulf ? '#f59e0b' : '#a855f7';
          ctx.beginPath();
          ctx.fillStyle = color;
          ctx.arc(x, y, 3, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = color;
          ctx.textBaseline = ev.isBullish ? 'top' : 'bottom';
          ctx.fillText(
            formatEngulfCanvasLabel(ev),
            x,
            ev.isBullish ? y + 14 : y - 10
          );
        }
      }

      // =========================================================================
      // 3. FLAG BOXES (WITH FOCUS MODE, PROXIMITY RADAR & STRUCTURAL NAMING)
      // =========================================================================
      const placedBadges: PlacedBadgeRect[] = [];
      if (settings.boxesVisible && (snapshot.visibleBoxes.length > 0 || focusedBoxId || chainSet)) {
        const liveCandleTs = candles[candles.length - 1]?.timestamp ?? 0;
        const liveCandleX = xAxis.convertToPixel(candles.length - 1);
        const liveRightPixel = liveCandleX + barSpace * 3.5;

        const boxesToRender = chainBoxes
          ? chainBoxes
          : focusedBoxId && !snapshot.visibleBoxes.some((b) => b.id === focusedBoxId)
          ? (() => {
              const extra = snapshot.boxes.find((b) => b.id === focusedBoxId);
              return extra ? [...snapshot.visibleBoxes, extra] : snapshot.visibleBoxes;
            })()
          : snapshot.visibleBoxes;

        const boxRenderItems = boxesToRender.map((box) => {
          const extent = resolveBoxDrawExtent({
            box,
            extensionMode: settings.extensionMode,
            liveCandleTs,
            snapshotMaxTimeMs: snapshot.maxTimeMs,
          });
          const yTop = yAxis.convertToPixel(box.top);
          const yBot = yAxis.convertToPixel(box.bottom);
          const rectTop = Math.min(yTop, yBot);
          const rectHeight = Math.max(2, Math.abs(yBot - yTop));
          const inViewport =
            (extent.extendInfinite || extent.effectiveT2Ms >= visStartTs) &&
            box.t1Ms <= visEndTs &&
            rectTop <= viewBottom &&
            rectTop + rectHeight >= viewTop;
          return { box, ...extent, rectTop, rectHeight, inViewport };
        });

        const staggeredRightMap = computeStaggeredLiveRightEdges({
          items: boxRenderItems.filter((it) => it.inViewport),
          liveCandleX,
          viewRight,
          barSpace,
        });

        for (const item of boxRenderItems) {
          if (!item.inViewport) continue;
          const { box, effectiveT2Ms, extendInfinite, reachesLiveCandle, rectTop, rectHeight } = item;
          const isFocused = focusedBoxId === box.id;
          // Focus suppresses other annotations. Border and fill intensity are independent.
          const dimmed = chainSet
            ? false
            : Boolean(focusedBoxId && !isFocused) || Boolean(box.isFrozenTradeBox && !isFocused);

          const isIpSourceBox = Boolean(box.reactedByIps && box.reactedByIps.length > 0);
          const isRadarBox =
            box.selectionReason === 'proximity_radar' ||
            box.selectionReason === 'both';
          const isReactedBox = Boolean(box.hasReaction && box.lastReactionTimeMs);
          const isMouthBox = Boolean(box.mouthLinks && box.mouthLinks.length > 0);

          const rawX1 = tsToPixelX(box.t1Ms, candles, xAxis, barSpace);
          let rawX2 = extendInfinite
            ? viewRight - 4
            : tsToPixelX(effectiveT2Ms, candles, xAxis, barSpace);

          const staggeredX2 = staggeredRightMap.get(box.id);
          if (staggeredX2 !== undefined) {
            rawX2 = Math.max(rawX1 + 6, staggeredX2);
          } else if (reachesLiveCandle) {
            const liveEnd =
              liveCandleX > viewRight - 4
                ? liveRightPixel
                : Math.min(viewRight - 4, liveRightPixel);
            rawX2 = Math.max(rawX2, liveEnd);
          } else if (!box.isMitigated && isReactedBox && !extendInfinite) {
            rawX2 = Math.max(
              rawX2,
              tsToPixelX(box.lastReactionTimeMs!, candles, xAxis, barSpace) +
                barSpace * 1.5
            );
          }

          if (rawX2 < viewLeft || rawX1 > viewRight) continue;

          const originOffScreenLeft = rawX1 < viewLeft - 4;
          const clampedX1 = Math.max(viewLeft - 2, rawX1);
          const clampedX2 = Math.min(viewRight + 2, Math.max(rawX1 + 4, rawX2));
          const rectWidth = Math.max(4, clampedX2 - clampedX1);

          const strokeColor = isFocused ? '#ffd700' : box.drawColor;
          const pale = !isFocused && !chainSet;
          const step = pale ? boxTintStep(box.id) : 0;
          const fillAlpha = isFocused
            ? Math.max(0.18, settings.boxFillOpacity)
            : pale
            ? settings.boxFillOpacity * (0.25 + step * 0.02)
            : isIpSourceBox || isReactedBox
            ? Math.max(0.14, settings.boxFillOpacity)
            : settings.boxFillOpacity;
          if (fillAlpha > 0) {
            ctx.fillStyle = boxTint(strokeColor, fillAlpha);
            ctx.fillRect(clampedX1, rectTop, rectWidth, rectHeight);
          }

          ctx.beginPath();
          ctx.strokeStyle = pale ? boxTint(strokeColor, 0.22 + step * 0.015) : strokeColor;
          ctx.lineWidth = isFocused
            ? 2.8
            : isMouthBox
            ? Math.max(2, box.drawWidth)
            : isIpSourceBox || isReactedBox
            ? Math.max(1.8, box.drawWidth)
            : box.drawWidth;
          applyDashStyle(
            ctx,
            isFocused || isMouthBox
              ? 'solid'
              : (isIpSourceBox || isReactedBox) && box.drawStyle === 'dotted'
              ? 'dash_dot'
              : box.drawStyle
          );
          ctx.strokeRect(
            Math.round(clampedX1) + 0.5,
            Math.round(rectTop) + 0.5,
            Math.round(rectWidth),
            Math.round(rectHeight)
          );

          // Optional 50% Equilibrium middle line
          if (settings.showMiddleLine && !dimmed) {
            const midY = rectTop + rectHeight * 0.5;
            ctx.beginPath();
            ctx.strokeStyle = hexToRgba(strokeColor, 0.65);
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.moveTo(clampedX1, midY);
            ctx.lineTo(clampedX1 + rectWidth, midY);
            ctx.stroke();
          }

          // Draw Reaction Touch Ring (`◉`) right where the `HH / LH / HL / LL` pivot hit this box!
          if (isReactedBox && !dimmed && box.lastReactionPrice !== undefined) {
            const rx = tsToPixelX(
              box.lastReactionTimeMs!,
              candles,
              xAxis,
              barSpace
            );
            const ry = yAxis.convertToPixel(box.lastReactionPrice);
            if (
              rx >= viewLeft &&
              rx <= viewRight &&
              ry >= viewTop - 10 &&
              ry <= viewBottom + 10
            ) {
              ctx.setLineDash([]);
              ctx.beginPath();
              ctx.fillStyle = hexToRgba(strokeColor, 0.28);
              ctx.arc(rx, ry, 6.5, 0, Math.PI * 2);
              ctx.fill();

              ctx.beginPath();
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = 1.6;
              ctx.arc(rx, ry, 4, 0, Math.PI * 2);
              ctx.stroke();

              ctx.beginPath();
              ctx.fillStyle = '#ffffff';
              ctx.arc(rx, ry, 1.6, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          // Structural Label Badge (Right-anchored near live price or reaction pivot when historical origin is off-screen!)
          if (settings.showBoxLabels && !explanationActive && (!dimmed || isFocused)) {
            ctx.setLineDash([]);
            ctx.font = isFocused
              ? 'bold 10.5px "Segoe UI", Tahoma, sans-serif'
              : '600 9.5px "Segoe UI", Tahoma, sans-serif';

            const baseLbl =
              (isMouthBox ? '◈ ' : '') +
              (box.isFlipReaction ? `S-Flip ${box.displayLabel}` : box.displayLabel);

            let labelText = baseLbl;
            if (isIpSourceBox) {
              const rIp = box.reactedByIps![0];
              const ipCode = `IP-${rIp.isHigh ? 'H' : 'L'}(${rIp.tfTags.join(',')})`;
              labelText = `🎯 ${baseLbl} ➔ علت ${ipCode}`;
            } else if (isReactedBox) {
              const pivTag = box.lastReactionPivotLabel || 'Pivot';
              labelText = `⚡ ${baseLbl} · واکنش ${pivTag}`;
            } else if (isRadarBox) {
              const distSuffix =
                box.distanceToLivePips !== undefined
                  ? box.distanceToLivePips <= 0
                    ? ' · داخل گره'
                    : ` · ${box.distanceToLivePips}p`
                  : '';
              labelText = `📍 ${baseLbl}${distSuffix}`;
            }
            if (box.isFrozenTradeBox) {
              labelText = `✂ ${box.displayLabel}`;
            }

            const textMetrics = ctx.measureText(labelText);
            const padX = 4;
            const badgeW = textMetrics.width + padX * 2;
            const badgeH = 13;

            const anchorNearRight =
              originOffScreenLeft &&
              (!box.isMitigated || isReactedBox || isIpSourceBox);
            const badgeRect = placeCanvasBadgeRect({
              anchorNearRight,
              clampedX1,
              clampedX2,
              rectTop,
              badgeW,
              badgeH,
              viewLeft,
              viewRight,
              viewTop,
              viewBottom,
              placedBadges,
            });
            const badgeX = badgeRect.x;
            const badgeY = badgeRect.y;
            placedBadges.push(badgeRect);

            ctx.fillStyle =
              isRadarBox || isReactedBox
                ? 'rgba(12, 22, 38, 0.78)'
                : 'rgba(15, 23, 42, 0.70)';
            ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
            if (isFocused) {
              ctx.strokeStyle = hexToRgba(strokeColor, 0.9);
              ctx.lineWidth = 1;
              ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, badgeW, badgeH);
            }

            ctx.fillStyle = strokeColor;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(labelText, badgeX + padX, badgeY + badgeH * 0.5 + 0.5);
          }

          // Subtle clickable trade-ready cue dot when `autoDrawTrades === false` (click box to reveal TP1..4!)
          if (
            !focusedBoxId &&
            !settings.autoDrawTrades &&
            settings.enableTradeSimulation &&
            box.hasTradeEntered &&
            (!settings.zoneLock || snapshot.trades.some((t) => t.boxId === box.id))
          ) {
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.fillStyle = (box.identity?.isBullish ?? box.isBullish) ? '#00e676' : '#ff5252';
            ctx.arc(clampedX2 - 5, rectTop + 5, 2.5, 0, Math.PI * 2);
            ctx.fill();
          }

          hitList.push({
            box,
            x: clampedX1,
            y: rectTop,
            width: rectWidth,
            height: rectHeight,
          });
        }

        // 3.5. Highlight 1-2 Inner Reaction Nodes inside focused confirmed W1..M15 parent box
        if (focusedBoxId && !explanationActive) {
          const focusedRoot =
            boxesToRender.find((b) => b.id === focusedBoxId) ??
            snapshot.boxes.find((b) => b.id === focusedBoxId);
          if (
            focusedRoot &&
            !focusedRoot.isMitigated &&
            !focusedRoot.engulfedByEvent &&
            focusedRoot.innerReactionBoxIds &&
            focusedRoot.innerReactionBoxIds.length > 0
          ) {
            ctx.setLineDash([]);
            ctx.font = 'bold 9.5px "Segoe UI", Tahoma, sans-serif';
            const rxIds = focusedRoot.innerReactionBoxIds.slice(0, 2);
            for (let idx = 0; idx < rxIds.length; idx++) {
              const rxBox = snapshot.boxes.find((b) => b.id === rxIds[idx]);
              if (!rxBox) continue;
              if (chainSet && !chainSet.has(rxBox.id)) continue;
              const rxExtent = resolveBoxDrawExtent({
                box: rxBox,
                extensionMode: settings.extensionMode,
                liveCandleTs,
                snapshotMaxTimeMs: snapshot.maxTimeMs,
              });
              const rx1 = Math.max(viewLeft, tsToPixelX(rxBox.t1Ms, candles, xAxis, barSpace));
              const rx2 = Math.min(
                viewRight,
                rxExtent.extendInfinite
                  ? viewRight - 4
                  : rxExtent.reachesLiveCandle
                  ? liveRightPixel
                  : tsToPixelX(rxExtent.effectiveT2Ms, candles, xAxis, barSpace)
              );
              if (rx2 < viewLeft || rx1 > viewRight) continue;
              const ry1 = yAxis.convertToPixel(rxBox.top);
              const ry2 = yAxis.convertToPixel(rxBox.bottom);
              const rTop = Math.min(ry1, ry2);
              const rH = Math.max(2, Math.abs(ry2 - ry1));
              const rW = Math.max(4, rx2 - rx1);

              ctx.strokeStyle = '#06b6d4';
              ctx.lineWidth = 2.2;
              ctx.strokeRect(rx1, rTop, rW, rH);

              const tag = `گره واکنش ${idx === 0 ? '۱' : '۲'}`;
              ctx.fillStyle = '#06b6d4';
              ctx.textAlign = 'left';
              ctx.textBaseline = 'bottom';
              ctx.fillText(tag, rx1 + 3, rTop - 2);
            }
          }
        }
      }

      // =========================================================================
      // 4. INDEPENDENT PIVOT ARROWS (LOCKED HTF BOX EDGES)
      // =========================================================================
      if (!explanationActive && settings.showIndepPivotMarkers && snapshot.independentPivots.length > 0) {
        ctx.setLineDash([]);
        const r = Math.max(3, settings.indepMarkerRadius);
        const markerStyle = settings.indepMarkerStyle ?? 'triangle';
        const colorByTf = settings.indepMarkerColorMode === 'tf';

        for (const ip of snapshot.independentPivots) {
          if (ip.timestampMs < visStartTs || ip.timestampMs > visEndTs) continue;
          const x = tsToPixelX(ip.timestampMs, candles, xAxis, barSpace);
          if (x < viewLeft || x > viewRight) continue;
          const rawY = yAxis.convertToPixel(ip.price);
          if (rawY < viewTop - 30 || rawY > viewBottom + 30) continue;

          const primaryTf = ip.sourceTfs?.[0];
          const clr =
            colorByTf && primaryTf && settings.timeframes[primaryTf]
              ? settings.timeframes[primaryTf].color
              : ip.isHigh
              ? settings.indepHighColor
              : settings.indepLowColor;

          const tfLabel = settings.showIndepPivotLabels
            ? `${ip.tfTags.join(',')}${ip.pending ? '?' : ''}`
            : null;

          drawIndepPivotArrow({
            ctx,
            x,
            rawY,
            isHigh: ip.isHigh,
            pending: Boolean(ip.pending),
            style: markerStyle,
            color: clr,
            radius: r,
            tfLabel,
            viewLeft,
            viewRight,
          });
        }
      }

      // Numbered highlights are transient. They never enter the hit list or change isolation store state.
      if (settings.boxesVisible && payload.explanation && payload.explanation.nodes.length > 0) {
        const { nodes, selectedIndex } = payload.explanation;
        const liveCandleTs = candles[candles.length - 1].timestamp;
        const clipText = (s: string, maxLen = 44) =>
          s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
        ctx.save();
        nodes.forEach((node, i) => {
          const { kind, box, tfTag, title, reason, price, timeMs } = node;
          if (replayTimeMs && Math.max(timeMs, box.confirmationTimeMs) > replayTimeMs) return;
          const selected = i === selectedIndex;
          const accent = selected ? '#ffffff' : kind === 'pivot' ? '#fbbf24' : '#38bdf8';
          let anchorX = tsToPixelX(timeMs, candles, xAxis, barSpace);
          let anchorY = yAxis.convertToPixel(price ?? box.top);
          let badgeText = '';

          if (price != null) {
            if (anchorX < viewLeft || anchorX > viewRight || anchorY < viewTop || anchorY > viewBottom) {
              return;
            }
            // Horizontal price reference line across the local pivot area
            ctx.beginPath();
            ctx.strokeStyle = hexToRgba(accent, selected ? 0.95 : 0.75);
            ctx.lineWidth = selected ? 2 : 1.3;
            ctx.setLineDash([4, 3]);
            ctx.moveTo(Math.max(viewLeft, anchorX - 55), anchorY);
            ctx.lineTo(Math.min(viewRight, anchorX + 75), anchorY);
            ctx.stroke();
            ctx.setLineDash([]);

            // Prominent pivot ring + core dot
            ctx.beginPath();
            ctx.fillStyle = hexToRgba(accent, 0.28);
            ctx.arc(anchorX, anchorY, selected ? 9 : 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.beginPath();
            ctx.strokeStyle = accent;
            ctx.lineWidth = selected ? 2.4 : 1.8;
            ctx.arc(anchorX, anchorY, selected ? 6.5 : 5, 0, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.fillStyle = accent;
            ctx.arc(anchorX, anchorY, 2.2, 0, Math.PI * 2);
            ctx.fill();

            badgeText = clipText(`${title} ${tfTag} @ ${price.toFixed(digits)}`);
          } else {
            const hit = hitList.find((rect) => rect.box.id === box.id);
            const extent = resolveBoxDrawExtent({
              box,
              extensionMode: settings.extensionMode,
              liveCandleTs,
              snapshotMaxTimeMs: snapshot.maxTimeMs,
            });
            const rawRight = hit
              ? hit.x + hit.width
              : extent.extendInfinite
              ? viewRight - 4
              : tsToPixelX(extent.effectiveT2Ms, candles, xAxis, barSpace);
            const rawTop = yAxis.convertToPixel(box.top);
            const rawBottom = yAxis.convertToPixel(box.bottom);
            const topY = Math.min(rawTop, rawBottom);
            const botY = Math.max(rawTop, rawBottom);
            if (rawRight < viewLeft || anchorX > viewRight || botY < viewTop || topY > viewBottom) {
              return;
            }
            const x1 = Math.max(viewLeft, anchorX);
            const x2 = Math.min(viewRight, Math.max(x1 + 4, rawRight));
            const y1 = Math.max(viewTop, topY);
            const y2 = Math.min(viewBottom, Math.max(y1 + 2, botY));
            anchorX = x1;
            anchorY = y1;

            if (selected) {
              ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
              ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
            }
            ctx.strokeStyle = accent;
            ctx.lineWidth = selected ? 2.8 : 1.6;
            ctx.setLineDash(selected ? [] : [5, 3]);
            ctx.strokeRect(
              Math.round(x1) + 0.5,
              Math.round(y1) + 0.5,
              Math.round(x2 - x1),
              Math.round(y2 - y1)
            );
            ctx.setLineDash([]);

            badgeText = clipText(`${title} · ${reason}`);
          }

          // Numbered pill badge with node title & reason
          ctx.font = 'bold 10px "Segoe UI", Tahoma, sans-serif';
          const numW = 19;
          const padX = 6;
          const textW = ctx.measureText(badgeText).width;
          const badgeW = numW + textW + padX * 2;
          const badgeH = 18;
          const badge = placeCanvasBadgeRect({
            anchorNearRight: false,
            clampedX1: anchorX,
            clampedX2: anchorX,
            rectTop: anchorY,
            badgeW,
            badgeH,
            viewLeft,
            viewRight,
            viewTop,
            viewBottom,
            placedBadges,
          });
          placedBadges.push(badge);

          // Dark pill body
          ctx.fillStyle = selected ? 'rgba(15, 23, 42, 0.96)' : 'rgba(13, 17, 26, 0.90)';
          ctx.fillRect(badge.x, badge.y, badge.w, badge.h);
          ctx.strokeStyle = accent;
          ctx.lineWidth = selected ? 1.5 : 1;
          ctx.strokeRect(badge.x + 0.5, badge.y + 0.5, badge.w - 1, badge.h - 1);

          // Number chip on the left side of the pill
          ctx.fillStyle = accent;
          ctx.fillRect(badge.x, badge.y, numW, badge.h);
          ctx.fillStyle = '#0f172a';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(i + 1), badge.x + numW * 0.5, badge.y + badge.h * 0.5 + 0.5);

          // Readable title & reason text
          ctx.fillStyle = selected ? '#ffffff' : '#e2e8f0';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeText, badge.x + numW + padX, badge.y + badge.h * 0.5 + 0.5);
        });
        ctx.restore();
      }

      // =========================================================================
      // 5. PHASE 6: SIMULATED TRADES (CLICK-TO-INSPECT DEFAULT, OR AUTO-DRAW IF ENABLED)
      // =========================================================================
      if (settings.enableTradeSimulation) {
        let tradesToDraw: typeof snapshot.trades = [];
        if (focusedBoxId) {
          tradesToDraw = snapshot.trades.filter((t) => t.boxId === focusedBoxId);
          if (tradesToDraw.length === 0) {
            const rawInspect = tradesToInspectForBox(
              snapshot.trades,
              snapshot.allEvaluatedTrades,
              focusedBoxId,
              settings.zoneLock
            );
            tradesToDraw = rawInspect.map((raw) => {
              const spec = resolveTradeExecutionSpec(
                raw,
                settings.zoneLock,
                settings.slMode,
                settings.exitModel,
                true
              );
              const ev = evaluateTradeWithExitModel(
                raw,
                spec ? spec.slMode : settings.slMode,
                spec ? spec.exitModel : settings.exitModel,
                spec?.rule ?? null
              );
              return cloneTradeWithExecution(raw, ev);
            });
          }
        } else if (settings.autoDrawTrades) {
          tradesToDraw = snapshot.trades;
        }

        if (tradesToDraw.length > 0) {
        const liveLastTs = candles[candles.length - 1].timestamp;

        for (const tr of tradesToDraw) {
          const rawEndTs =
            tr.isClosed && tr.exitTimeMs > 0 && tr.exitTimeMs >= tr.entryTimeMs
              ? tr.exitTimeMs
              : liveLastTs;
          const endTs =
            replayTimeMs && replayTimeMs > 0
              ? Math.min(rawEndTs, replayTimeMs)
              : rawEndTs;
          if (endTs < visStartTs || tr.entryTimeMs > visEndTs) continue;

          const x1 = Math.max(
            viewLeft,
            tsToPixelX(tr.entryTimeMs, candles, xAxis, barSpace)
          );
          const x2 = Math.min(
            viewRight,
            Math.max(x1 + 24, tsToPixelX(endTs, candles, xAxis, barSpace))
          );
          if (x2 < viewLeft || x1 > viewRight) continue;

          const sign = tr.isBuy ? 1 : -1;
          const activeExitModel = tr.appliedExitModel ?? settings.exitModel ?? 'scale_out_be';
          const { activeTpLevels, maxTargetR } = getActiveTpConfigForExitModel(activeExitModel);
          const activeTpSet = new Set(activeTpLevels);
          const tp5Price = tr.tp5 ?? tr.entryPrice + sign * tr.risk * 6;
          const tp6Price = tr.tp6 ?? tr.entryPrice + sign * tr.risk * 10;
          const maxTargetPrice = tr.entryPrice + sign * tr.risk * maxTargetR;
          const yEntry = yAxis.convertToPixel(tr.entryPrice);
          const ySL = yAxis.convertToPixel(tr.slPrice);
          const yMaxTarget = yAxis.convertToPixel(maxTargetPrice);

          if (settings.showTradeShading || focusedBoxId) {
            // Loss zone
            ctx.fillStyle = 'rgba(242, 54, 69, 0.12)';
            ctx.fillRect(
              x1,
              Math.min(yEntry, ySL),
              x2 - x1,
              Math.max(1, Math.abs(ySL - yEntry))
            );
            // Profit zone
            ctx.fillStyle = 'rgba(8, 153, 129, 0.11)';
            ctx.fillRect(
              x1,
              Math.min(yEntry, yMaxTarget),
              x2 - x1,
              Math.max(1, Math.abs(yMaxTarget - yEntry))
            );
          }

          // Entry Marker Dot + Entry Line
          ctx.beginPath();
          ctx.fillStyle = tr.isBuy ? '#00e676' : '#ff5252';
          ctx.arc(x1, yEntry, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.2;
          ctx.stroke();

          ctx.beginPath();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.7;
          ctx.setLineDash([]);
          ctx.moveTo(x1, yEntry);
          ctx.lineTo(x2, yEntry);
          ctx.stroke();

          // Stop Loss Line
          ctx.beginPath();
          ctx.strokeStyle = '#ff6d00';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.moveTo(x1, ySL);
          ctx.lineTo(x2, ySL);
          ctx.stroke();

          // TP1..TP6 Lines
          const tps = [
            { level: 1, price: tr.tp1, hitTs: tr.tp1TimeMs },
            { level: 2, price: tr.tp2, hitTs: tr.tp2TimeMs },
            { level: 3, price: tr.tp3, hitTs: tr.tp3TimeMs },
            { level: 4, price: tr.tp4, hitTs: tr.tp4TimeMs },
            { level: 5, price: tp5Price, hitTs: tr.tp5TimeMs ?? 0 },
            { level: 6, price: tp6Price, hitTs: tr.tp6TimeMs ?? 0 },
          ];

          ctx.font = 'bold 9.5px "Segoe UI", sans-serif';
          for (const tp of tps) {
            if (!activeTpSet.has(tp.level)) continue;
            const tpEndTs =
              tp.hitTs > 0 && tp.hitTs >= tr.entryTimeMs
                ? Math.min(endTs, tp.hitTs)
                : endTs;
            const tpX2 = Math.min(
              viewRight,
              Math.max(x1 + 18, tsToPixelX(tpEndTs, candles, xAxis, barSpace))
            );
            const yTp = yAxis.convertToPixel(tp.price);
            const reached = tr.hitTP >= tp.level;

            ctx.beginPath();
            ctx.strokeStyle = reached ? tr.color : hexToRgba(tr.color, 0.65);
            ctx.lineWidth = reached ? 1.8 : 1.1;
            ctx.setLineDash(reached ? [] : [3, 3]);
            ctx.moveTo(x1, yTp);
            ctx.lineTo(tpX2, yTp);
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.fillStyle = tr.color;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'bottom';
            const tpText = `TP${tp.level} (${tp.price.toFixed(digits)})${reached ? ' ✓' : ''}`;
            const tpTw = ctx.measureText(tpText).width;
            const tpTextX = Math.max(
              viewLeft + 4,
              Math.min(viewRight - tpTw - 14, x1 + 4)
            );
            ctx.fillText(tpText, tpTextX, yTp - 2);
          }

          // Entry & SL labels
          const ruleBadge = tr.matchedRuleLabel ? ` · ${tr.matchedRuleLabel}` : '';
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          const entryText = `${tr.isGoldenKing ? '👑 ' : ''}${tr.isBuy ? 'BUY' : 'SELL'} @ ${tr.entryPrice.toFixed(digits)} [${tr.nodeName ?? tr.roleTag}${ruleBadge}]`;
          const entryTw = ctx.measureText(entryText).width;
          const entryTextX = Math.max(
            viewLeft + 4,
            Math.min(viewRight - entryTw - 14, x1 + 4)
          );
          ctx.fillText(entryText, entryTextX, yEntry - 2);

          ctx.fillStyle = '#ff9800';
          ctx.textBaseline = 'top';
          const slText = `SL ${tr.slPrice.toFixed(digits)} (${tr.riskPips}p)`;
          const slTw = ctx.measureText(slText).width;
          const slTextX = Math.max(
            viewLeft + 4,
            Math.min(viewRight - slTw - 14, x1 + 4)
          );
          ctx.fillText(slText, slTextX, ySL + 2);
        }
        }
      }
      }

      // =========================================================================
      // 6. DEDICATED INSPECTED BACKTEST / JOURNAL TRADE OVERLAY
      // =========================================================================
      if (activeInspectedList.length > 0 && paneId === 'pane-1') {
        const clockMs =
          replayTimeMs && replayTimeMs > 0
            ? replayTimeMs
            : (candles[candles.length - 1]?.timestamp ?? 0) + 60_000;
        const barStepMs =
          candles.length >= 2
            ? Math.max(60_000, candles[candles.length - 1].timestamp - candles[candles.length - 2].timestamp)
            : 60_000;
        const lastLoadedTs = candles[candles.length - 1]?.timestamp ?? 0;

        for (let i = 0; i < activeInspectedList.length; i++) {
          const tr = activeInspectedList[i];
          if (activeInspectedList.length > 1) {
            const tStart = tr.boxGeometry?.t1Ms || tr.boxStartTimeMs || tr.entryTimeMs;
            const tEnd =
              !tr.isOpen && tr.exitTimeMs && tr.exitTimeMs >= tr.entryTimeMs
                ? tr.exitTimeMs
                : Math.max(tr.entryTimeMs, lastLoadedTs);
            if (tEnd < visStartTs || tStart > visEndTs) continue;
          }
          drawSingleInspectedTradeOverlay({
            ctx,
            ov: buildInspectOverlay(tr),
            candles,
            xAxis,
            yAxis,
            barSpace,
            barStepMs,
            viewLeft,
            viewRight,
            viewTop,
            digits,
            clockMs,
          });
        }
      }

      ctx.restore();
      paneHitRects.set(paneId, hitList);
      return false;
    },
  });
}
