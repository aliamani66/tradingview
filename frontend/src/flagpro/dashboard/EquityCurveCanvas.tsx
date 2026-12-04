import React, { useEffect, useRef, useState } from 'react';
import { EquityPoint } from './analyticsEngine';
import { formatWholeDollar } from './dashboardFormat';
import { DashboardThemeId, getDashboardTheme } from './dashboardThemes';
import { buildEquityDateTicks, formatEquityDateTime } from './equityDateAxis';

const PAD_L = 56;
const PAD_R = 24;
const PAD_T = 20;
const PAD_B = 34;

interface MultiCurveSeries {
  label: string;
  color: string;
  points: EquityPoint[];
}

interface EquityCurveCanvasProps {
  curve: EquityPoint[];
  showDrawdown?: boolean;
  startingBalance: number;
  height?: number;
  comparisonSeries?: MultiCurveSeries[];
  themeId?: DashboardThemeId;
}

export interface CanvasPoint2D {
  x: number;
  y: number;
}

export interface CubicBezierSegment {
  start: CanvasPoint2D;
  cp1: CanvasPoint2D;
  cp2: CanvasPoint2D;
  end: CanvasPoint2D;
}

/**
 * Computes Fritsch-Carlson monotone cubic Hermite segments for smooth, rounded curves
 * without overshooting flat equity plateaus or local peaks/valleys.
 */
export function buildMonotoneCubicSegments(
  points: ReadonlyArray<CanvasPoint2D>
): CubicBezierSegment[] {
  const n = points.length;
  if (n < 2) return [];

  const dx: number[] = new Array(n - 1);
  const slopes: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const spanX = points[i + 1].x - points[i].x;
    dx[i] = spanX;
    slopes[i] = Math.abs(spanX) < 1e-9 ? 0 : (points[i + 1].y - points[i].y) / spanX;
  }

  const m: number[] = new Array(n).fill(0);
  m[0] = slopes[0];
  m[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    const sPrev = slopes[i - 1];
    const sNext = slopes[i];
    if (sPrev * sNext <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      m[i] = (w1 + w2) / (w1 / sPrev + w2 / sNext);
    }
  }

  for (let i = 0; i < n - 1; i++) {
    const s = slopes[i];
    if (Math.abs(s) < 1e-9) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const alpha = m[i] / s;
    const beta = m[i + 1] / s;
    const mag = alpha * alpha + beta * beta;
    if (mag > 9) {
      const tau = 3 / Math.sqrt(mag);
      m[i] = tau * alpha * s;
      m[i + 1] = tau * beta * s;
    }
  }

  const segments: CubicBezierSegment[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const thirdDx = dx[i] / 3;
    segments.push({
      start: p0,
      cp1: { x: p0.x + thirdDx, y: p0.y + m[i] * thirdDx },
      cp2: { x: p1.x - thirdDx, y: p1.y - m[i + 1] * thirdDx },
      end: p1,
    });
  }
  return segments;
}

function traceSmoothSpline(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<CanvasPoint2D>,
  reverse = false
): void {
  if (points.length === 0) return;
  const segs = buildMonotoneCubicSegments(points);
  if (!reverse) {
    ctx.moveTo(points[0].x, points[0].y);
    for (const seg of segs) {
      ctx.bezierCurveTo(seg.cp1.x, seg.cp1.y, seg.cp2.x, seg.cp2.y, seg.end.x, seg.end.y);
    }
  } else {
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
    for (let i = segs.length - 1; i >= 0; i--) {
      const seg = segs[i];
      ctx.bezierCurveTo(seg.cp2.x, seg.cp2.y, seg.cp1.x, seg.cp1.y, seg.start.x, seg.start.y);
    }
  }
}

function readDomThemeId(): DashboardThemeId | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector('.fp-dashboard');
  const attr = el?.getAttribute('data-theme');
  return attr ? (attr as DashboardThemeId) : null;
}

export const EquityCurveCanvas: React.FC<EquityCurveCanvasProps> = ({
  curve,
  showDrawdown = true,
  startingBalance,
  height = 360,
  comparisonSeries,
  themeId: themeIdProp,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [mousePos, setMousePos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [domThemeId, setDomThemeId] = useState<DashboardThemeId | null>(() => readDomThemeId());

  useEffect(() => {
    if (themeIdProp || typeof document === 'undefined') return;
    const target = document.querySelector('.fp-dashboard');
    if (!target) return;
    setDomThemeId(readDomThemeId());
    const obs = new MutationObserver(() => {
      setDomThemeId(readDomThemeId());
    });
    obs.observe(target, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, [themeIdProp]);

  const activeTheme = getDashboardTheme(themeIdProp ?? domThemeId);
  const pal = activeTheme.canvas;

  useEffect(() => {
    const draw = () => {
      const wrap = wrapRef.current;
      const canvas = canvasRef.current;
      if (!wrap || !canvas) return;

      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(260, wrap.clientWidth);
      const h = height;

      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Theme-matched Canvas Background
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, w, h);

      const allSeries: MultiCurveSeries[] =
        comparisonSeries && comparisonSeries.length > 0
          ? comparisonSeries
          : [{ label: 'رشد بالانس', color: pal.growthLine, points: curve }];

      const primary = allSeries[0]?.points || [];
      if (primary.length < 2) {
        ctx.fillStyle = pal.axisText;
        ctx.font = '13px Vazirmatn, Tahoma, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('هنوز معامله‌ای در این سناریو ثبت نشده است', w / 2, h / 2);
        return;
      }

      const padL = PAD_L;
      const padR = PAD_R;
      const padT = PAD_T;
      const padB = PAD_B;
      const plotW = Math.max(40, w - padL - padR);
      const totalPlotH = Math.max(60, h - padT - padB);
      const includeFloating =
        showDrawdown && (!comparisonSeries || comparisonSeries.length <= 1);

      // Clean split-zone layout: top 76% equity curve, bottom 19% dedicated drawdown strip
      const ddGap = includeFloating ? 10 : 0;
      const ddBandH = includeFloating ? Math.max(32, Math.min(54, Math.round(totalPlotH * 0.19))) : 0;
      const eqPlotH = totalPlotH - ddBandH - ddGap;
      const eqBottom = padT + eqPlotH;
      const ddTop = eqBottom + ddGap;
      const axisY = padT + totalPlotH;

      let minBal = startingBalance;
      let maxBal = startingBalance;
      let maxDd = 1;

      for (const s of allSeries) {
        for (const p of s.points) {
          if (p.balance < minBal) minBal = p.balance;
          if (includeFloating && p.floatingEquity !== undefined && p.floatingEquity < minBal) {
            minBal = p.floatingEquity;
          }
          if (p.balance > maxBal) maxBal = p.balance;
          if (p.hwm > maxBal) maxBal = p.hwm;
          if (p.ddMoney > maxDd) maxDd = p.ddMoney;
          if (includeFloating && p.equityDdMoney !== undefined && p.equityDdMoney > maxDd) {
            maxDd = p.equityDdMoney;
          }
        }
      }

      const span = Math.max(5, maxBal - minBal);
      const yMin = minBal - span * 0.1;
      const yMax = maxBal + span * 0.08;

      const toX = (idx: number, total: number) =>
        padL + (total <= 1 ? 0 : (idx / (total - 1)) * plotW);
      const toY = (val: number) =>
        padT + eqPlotH - ((val - yMin) / Math.max(1e-6, yMax - yMin)) * eqPlotH;

      // Subtle Horizontal Gridlines
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      ctx.font = '10.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = pal.axisText;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      for (let g = 0; g <= 4; g++) {
        const val = yMin + ((yMax - yMin) * g) / 4;
        const gy = toY(val);
        ctx.beginPath();
        ctx.moveTo(padL, gy);
        ctx.lineTo(w - padR, gy);
        ctx.stroke();
        const label = formatWholeDollar(val);
        ctx.fillText(label, padL - 8, gy);
      }

      // Vertical Date Grid & X-Axis Baseline
      ctx.strokeStyle = pal.axisLine;
      ctx.beginPath();
      ctx.moveTo(padL, axisY);
      ctx.lineTo(w - padR, axisY);
      ctx.stroke();

      const dateTicks = buildEquityDateTicks({
        points: primary,
        padL,
        plotW,
      });
      ctx.font = '10.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      for (const tick of dateTicks) {
        if (tick.index > 0 && tick.index < primary.length - 1) {
          ctx.strokeStyle = pal.grid;
          ctx.beginPath();
          ctx.moveTo(tick.x, padT);
          ctx.lineTo(tick.x, axisY);
          ctx.stroke();
        }
        ctx.strokeStyle = pal.axisLine;
        ctx.beginPath();
        ctx.moveTo(tick.x, axisY);
        ctx.lineTo(tick.x, axisY + 4);
        ctx.stroke();

        ctx.fillStyle = pal.axisText;
        ctx.textAlign = tick.align;
        ctx.fillText(tick.label, tick.x, axisY + 17);
      }

      // Starting Balance Baseline
      const yBase = toY(startingBalance);
      ctx.save();
      ctx.strokeStyle = pal.baseline;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, yBase);
      ctx.lineTo(w - padR, yBase);
      ctx.stroke();
      ctx.restore();

      // Dedicated Underwater Drawdown Sub-Panel (clean single coral-rose family, separated below equity)
      if (includeFloating) {
        ctx.strokeStyle = pal.divider;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, ddTop);
        ctx.lineTo(w - padR, ddTop);
        ctx.stroke();

        ctx.font = '9.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = pal.axisText;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillText('DD', padL - 8, ddTop + 2);

        const barW = Math.max(2, Math.min(9, plotW / primary.length - 1));
        const balBarW = Math.max(1.2, barW * 0.56);
        for (let i = 1; i < primary.length; i++) {
          const p = primary[i];
          const x = toX(i, primary.length);
          const eqDd = p.equityDdMoney ?? p.ddMoney;
          if (eqDd > 0) {
            const eqDdH = Math.max(1.5, Math.min(ddBandH, (eqDd / maxDd) * ddBandH));
            ctx.fillStyle = pal.ddFloatingBar;
            ctx.fillRect(x - barW / 2, ddTop, barW, eqDdH);
          }
          if (p.ddMoney > 0) {
            const ddH = Math.max(1.5, Math.min(ddBandH, (p.ddMoney / maxDd) * ddBandH));
            ctx.fillStyle = pal.ddRealizedBar;
            ctx.fillRect(x - balBarW / 2, ddTop, balBarW, ddH);
          }
        }

        // High Water Mark subtle dashed line
        ctx.save();
        ctx.strokeStyle = pal.hwmLine;
        ctx.lineWidth = 1.15;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        for (let i = 0; i < primary.length; i++) {
          const x = toX(i, primary.length);
          const y = toY(primary[i].hwm);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Render Equity Curves (silky-smooth monotone cubic splines)
      for (let sIdx = 0; sIdx < allSeries.length; sIdx++) {
        const s = allSeries[sIdx];
        const pts = s.points;
        if (pts.length < 2) continue;

        const balancePts: CanvasPoint2D[] = pts.map((p, i) => ({
          x: toX(i, pts.length),
          y: toY(p.balance),
        }));

        if (allSeries.length === 1) {
          // Soft vertical growth gradient following the exact rounded spline
          const grad = ctx.createLinearGradient(0, padT, 0, eqBottom);
          grad.addColorStop(0, pal.growthFillTop);
          grad.addColorStop(1, pal.growthFillBottom);
          ctx.beginPath();
          traceSmoothSpline(ctx, balancePts, false);
          ctx.lineTo(balancePts[balancePts.length - 1].x, eqBottom);
          ctx.lineTo(balancePts[0].x, eqBottom);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();

          if (includeFloating) {
            const bandLowPts: CanvasPoint2D[] = pts.map((p, i) => ({
              x: toX(i, pts.length),
              y: toY(Math.min(p.balance, p.floatingEquity ?? p.balance)),
            }));
            // Subtle shaded excursion band between realized balance & intra-trade trough
            ctx.beginPath();
            traceSmoothSpline(ctx, balancePts, false);
            traceSmoothSpline(ctx, bandLowPts, true);
            ctx.closePath();
            ctx.fillStyle = pal.floatingBand;
            ctx.fill();

            // Thin muted floating equity line (smoothly rounded)
            const floatingPts: CanvasPoint2D[] = pts.map((p, i) => ({
              x: toX(i, pts.length),
              y: toY(p.floatingEquity ?? p.balance),
            }));
            ctx.save();
            ctx.beginPath();
            traceSmoothSpline(ctx, floatingPts, false);
            ctx.strokeStyle = pal.floatingLine;
            ctx.lineWidth = 1.25;
            ctx.setLineDash([2.5, 2.5]);
            ctx.stroke();
            ctx.restore();
          }
        }

        ctx.beginPath();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = sIdx === 0 ? 2.4 : 1.85;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        traceSmoothSpline(ctx, balancePts, false);
        ctx.stroke();
      }

      // Hover Crosshair & Active Point Dot(s)
      if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < primary.length) {
        const pt = primary[hoverIdx];
        const hx = toX(hoverIdx, primary.length);
        const hy = toY(pt.balance);

        ctx.save();
        ctx.strokeStyle = pal.crosshair;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, axisY);
        ctx.stroke();
        ctx.restore();

        if (includeFloating && pt.floatingEquity !== undefined && pt.floatingEquity < pt.balance) {
          const hfy = toY(pt.floatingEquity);
          ctx.beginPath();
          ctx.fillStyle = pal.ddRealizedBar;
          ctx.arc(hx, hfy, 3.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = pal.dotStroke;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.fillStyle = allSeries[0]?.color ?? pal.growthLine;
        ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = pal.dotStroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Active date pill anchored to the X-axis under the crosshair
        const activeDate = formatEquityDateTime(primary[hoverIdx].timestampMs);
        if (activeDate) {
          ctx.font = 'bold 10.5px "Segoe UI", Tahoma, sans-serif';
          const textW = ctx.measureText(activeDate).width;
          const badgeW = textW + 14;
          const badgeH = 18;
          const badgeX = Math.max(
            padL,
            Math.min(w - padR - badgeW, hx - badgeW / 2)
          );
          const badgeY = axisY + 6;
          ctx.fillStyle = pal.badgeBg;
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 4);
          } else {
            ctx.rect(badgeX, badgeY, badgeW, badgeH);
          }
          ctx.fill();
          ctx.fillStyle = pal.badgeText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(activeDate, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);
        }
      }
    };

    draw();
    window.addEventListener('resize', draw);
    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null;
    if (ro && wrapRef.current) ro.observe(wrapRef.current);
    return () => {
      window.removeEventListener('resize', draw);
      ro?.disconnect();
    };
  }, [curve, showDrawdown, startingBalance, height, hoverIdx, comparisonSeries, pal]);

  const primary =
    comparisonSeries && comparisonSeries.length > 0
      ? comparisonSeries[0].points
      : curve;

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const wrap = wrapRef.current;
    if (!wrap || primary.length < 2) return;
    const rect = wrap.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const padL = PAD_L;
    const padR = PAD_R;
    const plotW = Math.max(40, rect.width - padL - padR);
    const ratio = Math.max(0, Math.min(1, (mx - padL) / plotW));
    const idx = Math.round(ratio * (primary.length - 1));
    setHoverIdx(idx);
    setMousePos({ x: mx, y: my });
  };

  const hoveredPoint =
    hoverIdx !== null && primary[hoverIdx] ? primary[hoverIdx] : null;
  const hoverDateLabel = hoveredPoint
    ? formatEquityDateTime(hoveredPoint.timestampMs)
    : '';

  return (
    <div ref={wrapRef} className="relative w-full select-none">
      <canvas
        ref={canvasRef}
        dir="ltr"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
        style={{
          borderColor: 'var(--fp-border)',
          borderRadius: 'var(--fp-card-radius, 0.5rem)',
        }}
        className="block w-full border cursor-crosshair"
      />

      {hoveredPoint && (
        <div
          dir="rtl"
          style={{
            left: Math.min(
              (wrapRef.current?.clientWidth || 500) - 270,
              Math.max(12, mousePos.x + 14)
            ),
            top: Math.max(12, mousePos.y - 75),
            backgroundColor: pal.tooltipBg,
            borderColor: pal.tooltipBorder,
            color: pal.tooltipText,
          }}
          className="absolute z-20 pointer-events-none w-[264px] rounded-lg backdrop-blur border p-2.5 shadow-2xl text-[11.5px] space-y-1"
        >
          <div
            style={{ borderColor: 'var(--fp-border)' }}
            className="flex items-center justify-between border-b pb-1"
          >
            <span className="font-bold" style={{ color: pal.tooltipTitle }}>
              {hoveredPoint.index === 0
                ? 'نقطه شروع حساب'
                : hoveredPoint.event === 'exit'
                ? `خروج معامله #${hoveredPoint.index}`
                : `معامله #${hoveredPoint.index}`}
            </span>
            <span dir="ltr" className="fp-num font-bold fp-warn">
              {formatWholeDollar(hoveredPoint.balance)}
            </span>
          </div>

          {hoverDateLabel && (
            <div className="flex justify-between text-[10.5px]" style={{ color: pal.tooltipMuted }}>
              <span>{hoveredPoint.index === 0 ? 'تاریخ شروع:' : hoveredPoint.event === 'exit' ? 'تاریخ خروج:' : 'تاریخ معامله:'}</span>
              <span dir="ltr" className="font-mono fp-accent">
                {hoverDateLabel}
              </span>
            </div>
          )}

          {hoveredPoint.trade && (
            <>
              <div className="flex justify-between" style={{ color: pal.tooltipMuted }}>
                <span>ساختار:</span>
                <span dir="ltr" className="font-semibold" style={{ color: pal.tooltipText }}>
                  {hoveredPoint.trade.setup.nodeName ||
                    hoveredPoint.trade.setup.nodeTypeKey ||
                    `${hoveredPoint.trade.setup.tfTag} ${hoveredPoint.trade.setup.conciseRole}`}
                </span>
              </div>
              <div className="flex justify-between" style={{ color: pal.tooltipMuted }}>
                <span>سود/زیان ترید:</span>
                <span
                  dir="ltr"
                  className={`font-bold ${
                    hoveredPoint.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                  }`}
                >
                  {formatWholeDollar(hoveredPoint.netMoney, { signed: true })} ({hoveredPoint.effectiveR}R)
                </span>
              </div>
              <div className="flex justify-between text-[10.5px]" style={{ color: pal.tooltipMuted }}>
                <span>افت شناور تا SL:</span>
                <span
                  dir="ltr"
                  className={
                    (hoveredPoint.tradeMaeR ?? 0) >= 0.7
                      ? 'fp-loss font-bold'
                      : (hoveredPoint.tradeMaeR ?? 0) > 0
                      ? 'fp-warn font-semibold'
                      : 'fp-text-secondary'
                  }
                >
                  -{formatWholeDollar(hoveredPoint.tradeMaeMoney ?? 0)} ({(hoveredPoint.tradeMaeR ?? 0).toFixed(2)}R)
                </span>
              </div>
              <div className="flex justify-between text-[10.5px]" style={{ color: pal.tooltipMuted }}>
                <span>اکوئیتی شناور:</span>
                <span dir="ltr" className="fp-loss font-semibold">
                  {formatWholeDollar(hoveredPoint.floatingEquity ?? hoveredPoint.balance)}
                </span>
              </div>
              <div className="flex justify-between text-[10.5px]" style={{ color: pal.tooltipMuted }}>
                <span>دراوداون کل (شناور / بالانس):</span>
                <span dir="ltr" style={{ color: pal.tooltipText }}>
                  <span className="fp-loss font-semibold">-{hoveredPoint.equityDdPct ?? hoveredPoint.ddPct}%</span>
                  {' / '}
                  <span className="fp-accent font-semibold">-{hoveredPoint.ddPct}%</span>
                  {` | ${hoveredPoint.concurrentOpen} باز`}
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {showDrawdown && (!comparisonSeries || comparisonSeries.length <= 1) && primary.length >= 2 && (
        <div
          dir="rtl"
          className="flex flex-wrap items-center gap-4 pt-2 px-1 text-[11px] fp-muted"
        >
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-3.5 h-0.5 rounded" style={{ backgroundColor: pal.growthLine }} />
            <span>بالانس بسته‌شده</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-3.5 border-t border-dashed" style={{ borderColor: pal.floatingLine }} />
            <span>اکوئیتی شناور (حداقل لحظه‌ای نزدیک به SL)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-3.5 border-t border-dashed" style={{ borderColor: pal.hwmLine }} />
            <span>سقف حساب (HWM)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: pal.ddFloatingBar }} />
            <span>افت شناور (نوار پایین)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: pal.ddRealizedBar }} />
            <span>افت بالانس (نوار پایین)</span>
          </span>
        </div>
      )}
    </div>
  );
};
