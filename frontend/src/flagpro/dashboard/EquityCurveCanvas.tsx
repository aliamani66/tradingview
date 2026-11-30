import React, { useEffect, useRef, useState } from 'react';
import { EquityPoint } from './analyticsEngine';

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

      // Background
      ctx.fillStyle = '#0b1120';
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

      const padL = 54;
      const padR = 20;
      const padT = 22;
      const padB = 30;
      const plotW = Math.max(40, w - padL - padR);
      const plotH = Math.max(40, h - padT - padB);

      let minBal = startingBalance;
      let maxBal = startingBalance;
      let maxDd = 1;

      for (const s of allSeries) {
        for (const p of s.points) {
          if (p.balance < minBal) minBal = p.balance;
          if (p.balance > maxBal) maxBal = p.balance;
          if (p.hwm > maxBal) maxBal = p.hwm;
          if (p.ddMoney > maxDd) maxDd = p.ddMoney;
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
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
      ctx.lineWidth = 1;
      ctx.font = '10.5px "Segoe UI", Tahoma, sans-serif';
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

      // Underwater Drawdown Bars (when single primary curve)
      if (showDrawdown && (!comparisonSeries || comparisonSeries.length <= 1)) {
        const barW = Math.max(2, Math.min(10, plotW / primary.length - 1));
        for (let i = 1; i < primary.length; i++) {
          const p = primary[i];
          if (p.ddMoney <= 0) continue;
          const x = toX(i, primary.length);
          const ddH = Math.min(plotH * 0.28, (p.ddMoney / maxDd) * (plotH * 0.24));
          ctx.fillStyle = 'rgba(239, 68, 68, 0.28)';
          ctx.fillRect(x - barW / 2, padT + plotH - ddH, barW, ddH);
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
          grad.addColorStop(0, 'rgba(56, 189, 248, 0.28)');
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

      // Hover Crosshair & Active Point Dot
      if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < primary.length) {
        const hx = toX(hoverIdx, primary.length);
        const hy = toY(primary[hoverIdx].balance);

        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, padT);
        ctx.lineTo(hx, padT + plotH);
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.fillStyle = '#38bdf8';
        ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    };

    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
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
    const padL = 54;
    const padR = 20;
    const plotW = Math.max(40, rect.width - padL - padR);
    const ratio = Math.max(0, Math.min(1, (mx - padL) / plotW));
    const idx = Math.round(ratio * (primary.length - 1));
    setHoverIdx(idx);
    setMousePos({ x: mx, y: my });
  };

  const hoveredPoint =
    hoverIdx !== null && primary[hoverIdx] ? primary[hoverIdx] : null;

  return (
    <div ref={wrapRef} className="relative w-full select-none">
      <canvas
        ref={canvasRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
        className="block w-full rounded-lg border border-[#1e293b] cursor-crosshair"
      />

      {hoveredPoint && (
        <div
          dir="rtl"
          style={{
            left: Math.min(
              (wrapRef.current?.clientWidth || 500) - 230,
              Math.max(12, mousePos.x + 14)
            ),
            top: Math.max(12, mousePos.y - 60),
          }}
          className="absolute z-20 pointer-events-none w-[215px] rounded-lg bg-[#0f172a]/95 border border-[#38bdf8] p-2.5 shadow-2xl text-[11.5px] text-slate-100 space-y-1"
        >
          <div className="flex items-center justify-between border-b border-slate-700 pb-1">
            <span className="font-bold text-[#38bdf8]">
              {hoveredPoint.index === 0
                ? 'نقطه شروع حساب'
                : `معامله #${hoveredPoint.index}`}
            </span>
            <span dir="ltr" className="font-bold text-amber-300">
              ${hoveredPoint.balance.toFixed(2)}
            </span>
          </div>

          {hoveredPoint.trade && (
            <>
              <div className="flex justify-between text-slate-400">
                <span>ساختار:</span>
                <span dir="ltr" className="text-white font-semibold">
                  {hoveredPoint.trade.setup.tfTag} {hoveredPoint.trade.setup.conciseRole}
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
                <span>افت از سقف / همزمان:</span>
                <span dir="ltr" className="text-slate-200">
                  -{hoveredPoint.ddPct}% | {hoveredPoint.concurrentOpen} باز
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
