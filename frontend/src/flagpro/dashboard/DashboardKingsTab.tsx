import React from 'react';
import { StopLossMode } from '../types';
import { DashboardMoneyConfig, EvaluatedMoneyTrade } from './analyticsEngine';
import { MouthDpRow } from './mouthDpTable';
import { MouthDpTableView } from './MouthDpTableView';
import { NodeGroupingMode, NodeTypeRow, splitTimeMs, TimeframeSummaryRow } from './nodeTypeTable';
import { NodeTypeTableView } from './NodeTypeTableView';
import { RiskThresholds } from './riskClasses';

export interface DashboardKingsTabProps {
  nodeTypeRows: NodeTypeRow[];
  evaluatedTrades: EvaluatedMoneyTrade[];
  mouthDpRows: MouthDpRow[];
  minTimeMs?: number;
  maxTimeMs?: number;
  minSample: number;
  onChangeMinSample: (n: number) => void;
  slMode: StopLossMode;
  moneyCfg: DashboardMoneyConfig;
  riskThresholds: RiskThresholds;
  /** Explains which trade pool feeds the tables and lets the user switch to the active-filter pool. */
  poolNote?: {
    rawCount: number;
    activeCount: number;
    useActiveFilter: boolean;
    onToggleActiveFilter: (v: boolean) => void;
  };
  tfSummaryOverride?: TimeframeSummaryRow[];
  groupingOverride?: NodeGroupingMode;
  onGroupingChange?: (g: NodeGroupingMode) => void;
  tfFilterOverride?: string;
  onTfFilterChange?: (tf: string) => void;
  showGroupingControls?: boolean;
}

const PoolNote: React.FC<{ note: NonNullable<DashboardKingsTabProps['poolNote']> }> = ({ note }) => (
  <div className="fp-card px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] fp-text-secondary">
    <span>
      {note.useActiveFilter
        ? `این جدول‌ها روی معاملات فیلتر فعال هستند (${note.activeCount} معامله)؛ همان معاملاتی که کارت‌های بالا را می‌سازند.`
        : `این جدول‌ها روی همهٔ معاملات خام هستند (${note.rawCount} معامله)؛ کارت‌های بالا روی فیلتر فعال (${note.activeCount} معامله).`}
    </span>
    <label className="flex items-center gap-1.5 cursor-pointer">
      <input
        type="checkbox"
        checked={note.useActiveFilter}
        onChange={(e) => note.onToggleActiveFilter(e.target.checked)}
        style={{ accentColor: 'var(--fp-primary)' }}
      />
      <span>نمایش با فیلتر فعال</span>
    </label>
  </div>
);

/**
 * Node Type Breakdown + Mouth/DP tables (unified across Backtest Run and Live Chart).
 */
export const DashboardKingsTab: React.FC<DashboardKingsTabProps> = ({
  nodeTypeRows,
  evaluatedTrades,
  mouthDpRows,
  minTimeMs,
  maxTimeMs,
  minSample,
  onChangeMinSample,
  slMode,
  moneyCfg,
  riskThresholds,
  poolNote,
  tfSummaryOverride,
  groupingOverride,
  onGroupingChange,
  tfFilterOverride,
  onTfFilterChange,
  showGroupingControls,
}) => {
  const hasSpan = Boolean(minTimeMs && maxTimeMs && maxTimeMs > minTimeMs);
  return (
    <div className="space-y-4">
      {poolNote && <PoolNote note={poolNote} />}
      <NodeTypeTableView
        rows={nodeTypeRows}
        trades={evaluatedTrades}
        splitAtMs={
          hasSpan && minTimeMs !== undefined && maxTimeMs !== undefined
            ? splitTimeMs(minTimeMs, maxTimeMs)
            : undefined
        }
        minSample={minSample}
        onMinSampleChange={onChangeMinSample}
        showSplits={hasSpan}
        slMode={slMode}
        moneyCfg={moneyCfg}
        riskThresholds={riskThresholds}
        tfSummaryOverride={tfSummaryOverride}
        groupingOverride={groupingOverride}
        onGroupingChange={onGroupingChange}
        tfFilterOverride={tfFilterOverride}
        onTfFilterChange={onTfFilterChange}
        showGroupingControls={showGroupingControls}
      />
      <MouthDpTableView rows={mouthDpRows} />
    </div>
  );
};
