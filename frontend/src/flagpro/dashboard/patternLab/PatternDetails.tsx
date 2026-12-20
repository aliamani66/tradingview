import React from 'react';
import { formatWholeDollar } from '../dashboardFormat';
import type { ExitStrategyModel } from '../analyticsEngine';
import type { StopLossMode } from '../../types';

export interface PreviewCandidateRow {
  readonly setupId: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly netMoney: number;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
}

export interface MaskedPreviewRow {
  readonly setupId: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly netMoney: number;
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
}

/**
 * Strip every post-cutoff entry and any post-cutoff exit/outcome before chart preview (PL-36).
 * Prevents any vault/hidden outcome leakage into tooltip, plot, or CSV preview.
 */
export function buildMaskedPreviewRows(
  rows: readonly PreviewCandidateRow[],
  cutoffExclusiveMs: number
): MaskedPreviewRow[] {
  const out: MaskedPreviewRow[] = [];
  for (const r of rows) {
    if (r.entryTimeMs >= cutoffExclusiveMs) continue;
    const closedBefore = r.exitTimeMs > 0 && r.exitTimeMs < cutoffExclusiveMs;
    out.push({
      setupId: r.setupId,
      entryTimeMs: r.entryTimeMs,
      exitTimeMs: closedBefore ? r.exitTimeMs : 0,
      isClosed: closedBefore,
      netMoney: closedBefore ? r.netMoney : 0,
      slMode: r.slMode,
      exitModel: r.exitModel,
    });
  }
  return out;
}

export interface PatternDetailsProps {
  readonly label: string;
  readonly chainSummary: string;
  readonly coveredNames: readonly string[];
  readonly conditionDeltaLabel: string;
  readonly sampleWins: readonly MaskedPreviewRow[];
  readonly sampleLosses: readonly MaskedPreviewRow[];
  readonly onPreviewOnChart?: (rows: readonly MaskedPreviewRow[]) => void;
}

export const PatternDetails: React.FC<PatternDetailsProps> = ({
  label,
  chainSummary,
  coveredNames,
  conditionDeltaLabel,
  sampleWins,
  sampleLosses,
  onPreviewOnChart,
}) => {
  const combined = [...sampleWins, ...sampleLosses];
  return (
    <section dir="rtl" className="fp-card p-4 space-y-2 text-[12px]">
      <header className="flex items-center justify-between gap-2">
        <div>
          <h4 className="font-extrabold">{label}</h4>
          <p className="text-[11px] fp-muted">{chainSummary} · بخش کشف</p>
        </div>
        {onPreviewOnChart && (
          <button
            type="button"
            onClick={() => onPreviewOnChart(combined)}
            className="fp-btn-secondary px-2.5 py-1 rounded text-[11px] font-bold bg-violet-600 text-white"
          >
            مشاهده روی چارت
          </button>
        )}
      </header>

      <div className="fp-subcard p-2 text-[11px]">
        <div>اثر حذف شرط (توصیفی): <span className="pl-num font-bold">{conditionDeltaLabel}</span></div>
        <div className="mt-1 fp-muted">
          نام‌های تحت پوشش: <span className="pl-num">{coveredNames.join(', ') || '—'}</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-[11px]">
        <div className="fp-subcard p-2">
          <div className="font-bold mb-1">نمونهٔ سودده ({sampleWins.length})</div>
          {sampleWins.map((w) => (
            <div key={w.setupId} className="pl-num">
              {w.setupId}: {w.isClosed ? formatWholeDollar(w.netMoney) : 'باز'}
            </div>
          ))}
        </div>
        <div className="fp-subcard p-2">
          <div className="font-bold mb-1">نمونهٔ زیان‌ده ({sampleLosses.length})</div>
          {sampleLosses.map((l) => (
            <div key={l.setupId} className="pl-num">
              {l.setupId}: {l.isClosed ? formatWholeDollar(l.netMoney) : 'باز'}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
