import React, { useEffect, useRef, useState } from 'react';
import { EquityPoint } from './analyticsEngine';
import { buildEquityDateTicks, formatEquityDateTime } from './equityDateAxis';

const PAD_L = 54;
const PAD_R = 24;
const PAD_T = 22;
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
}

export const EquityCurveCanvas: React.FC<EquityCurveCanvasProps> = ({
  curve,
  showDrawdown = true,
  startingBalance,
  height = 360,
  comparisonSeries,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [mousePos, setMousePos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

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

      // OLED Terminal Canvas Background
      ctx.fillStyle = '#060911';
      ctx.fillRect(0, 0, w, h);

      const allSeries: MultiCurveSeries[] =
        comparisonSeries && comparisonSeries.length > 0
          ? comparisonSeries
          : [{ label: 'رشد بالانس', color: '#38bdf8', points: curve }];

      const primary = allSeries[0]?.points || [];
      if (primary.length < 2) {
        ctx.fillStyle = '#64748b';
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
      const plotH = Math.max(40, h - padT - padB);

      let minBal = startingBalance;
      let maxBal = startingBalance;
      let maxDd = 1;
      const includeFloating =
        showDrawdown && (!comparisonSeries || comparisonSeries.length <= 1);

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
      const yMin = minBal - span * 0.12;
      const yMax = maxBal + span * 0.1;

      const toX = (idx: number, total: number) =>
        padL + (total <= 1 ? 0 : (idx / (total - 1)) * plotW);
      const toY = (val: number) =>
        padT + plotH - ((val - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;

      // Grid lines
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.10)';
      ctx.lineWidth = 1;
      ctx.font = '10.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      for (let g = 0; g <= 4; g++) {
        const val = yMin + ((yMax - yMin) * g) / 4;
        const gy = toY(val);
        ctx.beginPath();
        ctx.moveTo(padL, gy);
        ctx.lineTo(w - padR, gy);
        ctx.stroke();
        ctx.fillText(`$${val.toFixed(0)}`, padL - 6, gy);
      }

      // X-Axis Baseline & Date Ticks
      const axisY = padT + plotH;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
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
          ctx.strokeStyle = 'rgba(51, 65, 85, 0.25)';
          ctx.beginPath();
          ctx.moveTo(tick.x, padT);
          ctx.lineTo(tick.x, axisY);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.7)';
        ctx.beginPath();
        ctx.moveTo(tick.x, axisY);
        ctx.lineTo(tick.x, axisY + 4);
        ctx.stroke();

        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = tick.align;
        ctx.fillText(tick.label, tick.x, axisY + 17);
      }

      // Starting Balance Baseline
      const yBase = toY(startingBalance);
      ctx.save();
      ctx.strokeStyle = '#475569';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, yBase);
      ctx.lineTo(w - padR, yBase);
      ctx.stroke();
      ctx.restore();

      // Underwater Drawdown Bars (Floating Intra-Trade = Orange, Realized Balance DD = Sky Blue)
      if (includeFloating) {
        const barW = Math.max(2, Math.min(10, plotW / primary.length - 1));
        const balBarW = Math.max(1.2, barW * 0.55);
        for (let i = 1; i < primary.length; i++) {
          const p = primary[i];
          const x = toX(i, primary.length);
          const eqDd = p.equityDdMoney ?? p.ddMoney;
          if (eqDd > 0) {
            const eqDdH = Math.min(plotH * 0.28, (eqDd / maxDd) * (plotH * 0.24));
            ctx.fillStyle = 'rgba(251, 146, 60, 0.5)';
            ctx.fillRect(x - barW / 2, padT + plotH - eqDdH, barW, eqDdH);
          }
          if (p.ddMoney > 0) {
            const ddH = Math.min(plotH * 0.28, (p.ddMoney / maxDd) * (plotH * 0.24));
            ctx.fillStyle = 'rgba(56, 189, 248, 0.9)';
            ctx.fillRect(x - balBarW / 2, padT + plotH - ddH, balBarW, ddH);
          }
        }

        // High Water Mark dashed line
        ctx.save();
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
        ctx.lineWidth = 1.2;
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

      // Render Equity Curves
      for (let sIdx = 0; sIdx < allSeries.length; sIdx++) {
        const s = allSeries[sIdx];
        const pts = s.points;
        if (pts.length < 2) continue;

        if (allSeries.length === 1) {
          const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
          grad.addColorStop(0, 'rgba(56, 189, 248, 0.24)');
          grad.addColorStop(1, 'rgba(56, 189, 248, 0.01)');
          ctx.beginPath();
          for (let i = 0; i < pts.length; i++) {
            const x = toX(i, pts.length);
            const y = toY(pts[i].balance);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.lineTo(toX(pts.length - 1, pts.length), padT + plotH);
          ctx.lineTo(toX(0, pts.length), padT + plotH);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();

          if (includeFloating) {
            // Shaded intra-trade risk zone between realized balance and floating equity trough
            ctx.beginPath();
            for (let i = 0; i < pts.length; i++) {
              const x = toX(i, pts.length);
              const y = toY(pts[i].balance);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            for (let i = pts.length - 1; i >= 0; i--) {
              const x = toX(i, pts.length);
              const lowVal = Math.min(
                pts[i].balance,
                pts[i].floatingEquity ?? pts[i].balance
              );
              ctx.lineTo(x, toY(lowVal));
            }
            ctx.closePath();
            ctx.fillStyle = 'rgba(251, 146, 60, 0.16)';
            ctx.fill();

            // Vertical MAE dip stems when an open trade moved significantly toward Stop Loss
            ctx.strokeStyle = 'rgba(251, 146, 60, 0.5)';
            ctx.lineWidth = 1;
            for (let i = 1; i < pts.length; i++) {
              const flEq = pts[i].floatingEquity ?? pts[i].balance;
              if (flEq < pts[i].balance) {
                const x = toX(i, pts.length);
                ctx.beginPath();
                ctx.moveTo(x, toY(pts[i].balance));
                ctx.lineTo(x, toY(flEq));
                ctx.stroke();
              }
            }

            // Floating equity curve line (MT5 intra-trade worst excursion)
            ctx.beginPath();
            ctx.strokeStyle = '#fb923c';
            ctx.lineWidth = 1.65;
            for (let i = 0; i < pts.length; i++) {
              const x = toX(i, pts.length);
              const y = toY(pts[i].floatingEquity ?? pts[i].balance);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();
          }
        }

        ctx.beginPath();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = sIdx === 0 ? 2.4 : 1.7;
        for (let i = 0; i < pts.length; i++) {
          const x = toX(i, pts.length);
          const y = toY(pts[i].balance);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Hover Crosshair & Active Point Dot(s)
      if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < primary.length) {
        const pt = primary[hoverIdx];
        const hx = toX(hoverIdx, primary.length);
        const hy = toY(pt.balance);

        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, padT + plotH);
        ctx.stroke();
        ctx.restore();

        if (includeFloating && pt.floatingEquity !== undefined && pt.floatingEquity < pt.balance) {
          const hfy = toY(pt.floatingEquity);
          ctx.beginPath();
          ctx.fillStyle = '#fb923c';
          ctx.arc(hx, hfy, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.fillStyle = '#38bdf8';
        ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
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
          const badgeY = padT + plotH + 6;
          ctx.fillStyle = '#0284c7';
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 4);
          } else {
            ctx.rect(badgeX, badgeY, badgeW, badgeH);
          }
          ctx.fill();
          ctx.fillStyle = '#ffffff';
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
  }, [curve, showDrawdown, startingBalance, height, hoverIdx, comparisonSeries]);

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
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
        className="block w-full rounded-lg border border-[rgba(148,163,184,0.16)] cursor-crosshair"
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
          }}
          className="absolute z-20 pointer-events-none w-[262px] rounded-lg bg-[#0c1220]/95 backdrop-blur border border-[#38bdf8]/55 p-2.5 shadow-2xl text-[11.5px] text-slate-100 space-y-1"
        >
          <div className="flex items-center justify-between border-b border-slate-700/80 pb-1">
            <span className="font-bold text-[#38bdf8]">
              {hoveredPoint.index === 0
                ? 'نقطه شروع حساب'
                : hoveredPoint.event === 'exit'
                ? `خروج معامله #${hoveredPoint.index}`
                : `معامله #${hoveredPoint.index}`}
            </span>
            <span dir="ltr" className="fp-num font-bold text-amber-300">
              ${hoveredPoint.balance.toFixed(2)}
            </span>
          </div>

          {hoverDateLabel && (
            <div className="flex justify-between text-slate-400 text-[10.5px]">
              <span>{hoveredPoint.index === 0 ? 'تاریخ شروع:' : hoveredPoint.event === 'exit' ? 'تاریخ خروج:' : 'تاریخ معامله:'}</span>
              <span dir="ltr" className="font-mono text-sky-300">
                {hoverDateLabel}
              </span>
            </div>
          )}

          {hoveredPoint.trade && (
            <>
              <div className="flex justify-between text-slate-400">
                <span>ساختار:</span>
                <span dir="ltr" className="text-white font-semibold">
                  {hoveredPoint.trade.setup.nodeName ||
                    hoveredPoint.trade.setup.nodeTypeKey ||
                    `${hoveredPoint.trade.setup.tfTag} ${hoveredPoint.trade.setup.conciseRole}`}
                </span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>سود/زیان ترید:</span>
                <span
                  dir="ltr"
                  className={
                    hoveredPoint.netMoney >= 0
                      ? 'text-emerald-400 font-bold'
                      : 'text-rose-400 font-bold'
                  }
                >
                  {hoveredPoint.netMoney >= 0 ? '+' : ''}$
                  {hoveredPoint.netMoney.toFixed(2)} ({hoveredPoint.effectiveR}R)
                </span>
              </div>
              <div className="flex justify-between text-slate-400 text-[10.5px]">
                <span>افت شناور تا SL:</span>
                <span
                  dir="ltr"
                  className={
                    (hoveredPoint.tradeMaeR ?? 0) >= 0.7
                      ? 'text-rose-400 font-bold'
                      : (hoveredPoint.tradeMaeR ?? 0) > 0
                      ? 'text-amber-300 font-semibold'
                      : 'text-slate-300'
                  }
                >
                  -${(hoveredPoint.tradeMaeMoney ?? 0).toFixed(2)} ({(hoveredPoint.tradeMaeR ?? 0).toFixed(2)}R)
                </span>
              </div>
              <div className="flex justify-between text-slate-400 text-[10.5px]">
                <span>اکوئیتی شناور:</span>
                <span dir="ltr" className="text-orange-300 font-semibold">
                  ${(hoveredPoint.floatingEquity ?? hoveredPoint.balance).toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between text-slate-400 text-[10.5px]">
                <span>دراوداون کل (شناور / بالانس):</span>
                <span dir="ltr" className="text-slate-200">
                  <span className="text-orange-300 font-semibold">-{hoveredPoint.equityDdPct ?? hoveredPoint.ddPct}%</span>
                  {' / '}
                  <span className="text-sky-300 font-semibold">-{hoveredPoint.ddPct}%</span>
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
          className="flex flex-wrap items-center gap-4 pt-2 px-1 text-[11px] text-slate-300"
        >
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-3.5 h-0.5 bg-[#38bdf8] rounded" />
            <span>بالانس بسته‌شده</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-3.5 h-0.5 bg-[#fb923c] rounded" />
            <span>اکوئیتی شناور (حداقل لحظه‌ای نزدیک به SL)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-3.5 border-t border-dashed border-yellow-400/80" />
            <span>سقف حساب (HWM)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-sm bg-orange-400/75" />
            <span>میله دراوداون شناور (نارنجی)</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-sm bg-[#38bdf8]" />
            <span>میله دراوداون بالانس (آبی)</span>
          </span>
        </div>
      )}
    </div>
  );
};
