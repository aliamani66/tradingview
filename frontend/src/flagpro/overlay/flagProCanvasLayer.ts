import { registerIndicator, KLineData } from 'klinecharts';
import { Candle } from '../../types/chart';
import { findBarIndexMs } from '../engine/pivotTimeMapper';
import {
  FlagBoxItem,
  FlagLineStyle,
  FlagProComputedSnapshot,
  FlagProSettings,
} from '../types';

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

function applyDashStyle(ctx: CanvasRenderingContext2D, style: FlagLineStyle): void {
  if (style === 'dashed') {
    ctx.setLineDash([6, 4]);
  } else if (style === 'dotted') {
    ctx.setLineDash([2, 3]);
  } else {
    ctx.setLineDash([]);
  }
}

function tsToPixelX(
  tsMs: number,
  candles: Candle[],
  xAxis: any,
  barSpace: number
): number {
  const n = candles.length;
  if (n === 0) return 0;
  const lastTs = candles[n - 1].timestamp;
  if (tsMs > lastTs && n >= 2) {
    const tfStepMs = Math.max(1000, candles[n - 1].timestamp - candles[n - 2].timestamp);
    const extraBars = (tsMs - lastTs) / tfStepMs;
    return xAxis.convertToPixel(n - 1) + extraBars * barSpace;
  }
  const idx = findBarIndexMs(candles, tsMs);
  return xAxis.convertToPixel(Math.max(0, idx));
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
      if (!payload || !payload.snapshot || !payload.settings.enabled) {
        paneHitRects.set(paneId, []);
        return false;
      }

      const { snapshot, settings, focusedBoxId, digits } = payload;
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
            ctx.fillText(p.label, x, p.isHigh ? y - 6 : y + 6);
          }
        }
      }

      // =========================================================================
      // 2. RS ORIGIN BREAKOUT LINES
      // =========================================================================
      if (settings.enableOriginLines && snapshot.rsLines.length > 0) {
        ctx.font = 'bold 10px "Segoe UI", sans-serif';
        for (const ln of snapshot.rsLines) {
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
      // 3. FLAG BOXES (WITH FOCUS MODE, FILL, EQUILIBRIUM & STRUCTURAL NAMING)
      // =========================================================================
      if (settings.boxesVisible && snapshot.visibleBoxes.length > 0) {
        for (const box of snapshot.visibleBoxes) {
          const isFocused = focusedBoxId === box.id;
          // In Focus Mode, dim non-focused boxes subtly so user keeps context without clutter
          const dimmed = Boolean(focusedBoxId && !isFocused);

          const extendInfinite =
            settings.extensionMode === 'live_infinite' && !box.isMitigated;

          if (!extendInfinite && box.t2Ms < visStartTs) continue;
          if (box.t1Ms > visEndTs) continue;

          const rawX1 = tsToPixelX(box.t1Ms, candles, xAxis, barSpace);
          const rawX2 = extendInfinite
            ? viewRight
            : tsToPixelX(box.t2Ms, candles, xAxis, barSpace);

          if (rawX2 < viewLeft || rawX1 > viewRight) continue;

          const yTop = yAxis.convertToPixel(box.top);
          const yBot = yAxis.convertToPixel(box.bottom);
          const rectTop = Math.min(yTop, yBot);
          const rectHeight = Math.max(2, Math.abs(yBot - yTop));

          if (rectTop > viewBottom || rectTop + rectHeight < viewTop) continue;

          const clampedX1 = Math.max(viewLeft - 2, rawX1);
          const clampedX2 = Math.min(viewRight + 2, Math.max(rawX1 + 4, rawX2));
          const rectWidth = Math.max(4, clampedX2 - clampedX1);

          const strokeColor = isFocused
            ? '#ffd700'
            : dimmed
            ? hexToRgba(box.drawColor, 0.22)
            : box.drawColor;

          // Optional translucent fill
          if (settings.boxFillOpacity > 0 || isFocused) {
            const fillAlpha = isFocused
              ? Math.max(0.16, settings.boxFillOpacity)
              : dimmed
              ? settings.boxFillOpacity * 0.25
              : settings.boxFillOpacity;
            ctx.fillStyle = hexToRgba(isFocused ? '#ffd700' : box.drawColor, fillAlpha);
            ctx.fillRect(clampedX1, rectTop, rectWidth, rectHeight);
          }

          // Border
          ctx.beginPath();
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = isFocused ? 2.8 : box.drawWidth;
          applyDashStyle(ctx, isFocused ? 'solid' : box.drawStyle);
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

          // Structural Label Badge
          if (settings.showBoxLabels && (!dimmed || isFocused)) {
            ctx.setLineDash([]);
            ctx.font = isFocused
              ? 'bold 11px "Segoe UI", Tahoma, sans-serif'
              : '600 10.5px "Segoe UI", Tahoma, sans-serif';
            const labelText = box.displayLabel;
            const textMetrics = ctx.measureText(labelText);
            const padX = 4;
            const badgeW = textMetrics.width + padX * 2;
            const badgeH = 14;
            const badgeX = Math.max(
              viewLeft + 4,
              Math.min(clampedX1 + 4, viewRight - badgeW - 6)
            );
            const badgeY = Math.max(viewTop + 2, rectTop - badgeH - 2);

            ctx.fillStyle = 'rgba(19, 23, 34, 0.82)';
            ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
            ctx.strokeStyle = hexToRgba(strokeColor, 0.55);
            ctx.lineWidth = 1;
            ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, badgeW, badgeH);

            ctx.fillStyle = strokeColor;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(labelText, badgeX + padX, badgeY + badgeH * 0.5 + 0.5);
          }

          hitList.push({
            box,
            x: clampedX1,
            y: rectTop,
            width: rectWidth,
            height: rectHeight,
          });
        }
      }

      // =========================================================================
      // 4. INDEPENDENT PIVOT MARKERS (IP-H / IP-L FROM HTF BOX EDGES)
      // =========================================================================
      if (settings.showIndepPivotMarkers && snapshot.independentPivots.length > 0) {
        ctx.setLineDash([]);
        const r = Math.max(2.5, settings.indepMarkerRadius);

        for (const ip of snapshot.independentPivots) {
          if (ip.timestampMs < visStartTs || ip.timestampMs > visEndTs) continue;
          const x = tsToPixelX(ip.timestampMs, candles, xAxis, barSpace);
          if (x < viewLeft || x > viewRight) continue;
          const rawY = yAxis.convertToPixel(ip.price);
          const cy = ip.isHigh ? rawY - r - 5 : rawY + r + 5;
          if (cy < viewTop - 20 || cy > viewBottom + 20) continue;

          const clr = ip.isHigh ? settings.indepHighColor : settings.indepLowColor;

          // Outer glow halo
          ctx.beginPath();
          ctx.fillStyle = hexToRgba(clr, 0.25);
          ctx.arc(x, cy, r + 3, 0, Math.PI * 2);
          ctx.fill();

          // Core circle
          ctx.beginPath();
          ctx.fillStyle = clr;
          ctx.arc(x, cy, r, 0, Math.PI * 2);
          ctx.fill();

          if (settings.showIndepPivotLabels) {
            const tag = `IP-${ip.isHigh ? 'H' : 'L'} (${ip.tfTags.join('/')})`;
            ctx.font = 'bold 9.5px "Segoe UI", Tahoma, sans-serif';
            ctx.fillStyle = clr;
            ctx.textAlign = 'center';
            ctx.textBaseline = ip.isHigh ? 'bottom' : 'top';
            ctx.fillText(tag, x, ip.isHigh ? cy - r - 3 : cy + r + 3);
          }
        }
      }

      // =========================================================================
      // 5. PHASE 6: SIMULATED TRADES (AUTO-DRAW OR FOCUSED BOX INSPECTOR)
      // =========================================================================
      if (settings.enableTradeSimulation && snapshot.trades.length > 0) {
        const tradesToDraw = focusedBoxId
          ? snapshot.trades.filter((t) => t.boxId === focusedBoxId)
          : settings.autoDrawTrades
          ? snapshot.trades
          : [];

        const liveLastTs = candles[candles.length - 1].timestamp;

        for (const tr of tradesToDraw) {
          const endTs =
            tr.isClosed && tr.exitTimeMs > tr.entryTimeMs
              ? tr.exitTimeMs
              : liveLastTs;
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

          const yEntry = yAxis.convertToPixel(tr.entryPrice);
          const ySL = yAxis.convertToPixel(tr.slPrice);
          const yTP4 = yAxis.convertToPixel(tr.tp4);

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
              Math.min(yEntry, yTP4),
              x2 - x1,
              Math.max(1, Math.abs(yTP4 - yEntry))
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

          // TP1..TP4 Lines
          const tps = [
            { level: 1, price: tr.tp1, hitTs: tr.tp1TimeMs },
            { level: 2, price: tr.tp2, hitTs: tr.tp2TimeMs },
            { level: 3, price: tr.tp3, hitTs: tr.tp3TimeMs },
            { level: 4, price: tr.tp4, hitTs: tr.tp4TimeMs },
          ];

          ctx.font = 'bold 9.5px "Segoe UI", sans-serif';
          for (const tp of tps) {
            const tpEndTs = tp.hitTs > tr.entryTimeMs ? tp.hitTs : endTs;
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
            ctx.fillText(
              `TP${tp.level} (${tp.price.toFixed(digits)})${reached ? ' ✓' : ''}`,
              x1 + 4,
              yTp - 2
            );
          }

          // Entry & SL labels
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(
            `${tr.isGoldenKing ? '👑 ' : ''}${tr.isBuy ? 'BUY' : 'SELL'} @ ${tr.entryPrice.toFixed(digits)} [${tr.roleTag}]`,
            x1 + 4,
            yEntry - 2
          );

          ctx.fillStyle = '#ff9800';
          ctx.textBaseline = 'top';
          ctx.fillText(
            `SL ${tr.slPrice.toFixed(digits)} (${tr.riskPips}p)`,
            x1 + 4,
            ySL + 2
          );
        }
      }

      ctx.restore();
      paneHitRects.set(paneId, hitList);
      return false;
    },
  });
}
