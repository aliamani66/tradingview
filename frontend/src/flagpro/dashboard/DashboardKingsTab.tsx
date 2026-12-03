import React from 'react';
import { CheckSquare, Crown, Send } from 'lucide-react';
import { StopLossMode } from '../types';
import { DashboardMoneyConfig, EvaluatedMoneyTrade, PatternKingRow } from './analyticsEngine';
import { MouthDpRow } from './mouthDpTable';
import { MouthDpTableView } from './MouthDpTableView';
import { NodeTypeRow, splitTimeMs } from './nodeTypeTable';
import { NodeTypeTableView } from './NodeTypeTableView';
import { RiskThresholds } from './riskClasses';
import { sortByKey, TableSortState } from './tableSort';

export interface DashboardKingsTabProps {
  isRunSource: boolean;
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
  kingsRows: PatternKingRow[];
  pickedKingKeys: string[];
  onPickKings: (keys: string[], switchToCustom: boolean) => void;
  onPushPickedKingsToChart: () => void;
  sortState?: TableSortState;
  onToggleSort: (key: string) => void;
  sortArrow: (key: string) => string;
  /** Explains which trade pool feeds the tables and lets the user switch to the active-filter pool. */
  poolNote?: {
    rawCount: number;
    activeCount: number;
    useActiveFilter: boolean;
    onToggleActiveFilter: (v: boolean) => void;
  };
}

const PoolNote: React.FC<{ note: NonNullable<DashboardKingsTabProps['poolNote']> }> = ({ note }) => (
  <div className="fp-card px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-300">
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
        className="accent-[#38bdf8]"
      />
      <span>نمایش با فیلتر فعال</span>
    </label>
  </div>
);

/**
 * Node Type Breakdown + Mouth/DP (Backtest Run) OR Picked Golden Kings Leaderboard (Live).
 */
export const DashboardKingsTab: React.FC<DashboardKingsTabProps> = ({
  isRunSource,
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
  kingsRows,
  pickedKingKeys,
  onPickKings,
  onPushPickedKingsToChart,
  sortState,
  onToggleSort,
  sortArrow,
  poolNote,
}) => {
  if (isRunSource) {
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
        />
        <MouthDpTableView rows={mouthDpRows} />
      </div>
    );
  }

  return (
    <div className="fp-card p-4 space-y-3">
      {poolNote && <PoolNote note={poolNote} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[14.5px] font-bold text-amber-300 flex items-center gap-2">
            <Crown className="w-4 h-4 shrink-0" />
            <span>جدول رتبه‌بندی ساختارها و سلاطین برگزیده ({kingsRows.length} ساختار)</span>
          </h2>
          <p className="text-[11.5px] text-slate-400 mt-0.5">
            الگوهای برتر را تیک بزنید تا هم در داشبورد شبیه‌سازی شوند و هم با یک کلیک روی چارت زنده قفل گردند.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const top = kingsRows
                .filter((r) => r.verdict === 'king' || r.verdict === 'profitable')
                .map((r) => r.key);
              onPickKings(top, true);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11.5px] font-bold cursor-pointer"
          >
            <CheckSquare className="w-3.5 h-3.5" />
            <span>تیک خودکار تمام الگوهای سودده</span>
          </button>
          <button
            type="button"
            onClick={onPushPickedKingsToChart}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0284c7] hover:bg-[#0369a1] text-white text-[11.5px] font-bold cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>ارسال الگوهای تیک‌خورده به چارت زنده ({pickedKingKeys.length})</span>
          </button>
        </div>
      </div>

      <div className="fp-table-wrap">
        <table className="fp-table">
          <thead>
            <tr>
              <th className="text-center">انتخاب</th>
              <th onClick={() => onToggleSort('key')} className="text-right cursor-pointer hover:text-white">
                تایم‌فریم و نام باکس{sortArrow('key')}
              </th>
              <th onClick={() => onToggleSort('verdict')} className="text-center cursor-pointer hover:text-white">
                وضعیت{sortArrow('verdict')}
              </th>
              <th onClick={() => onToggleSort('trades')} className="text-center cursor-pointer hover:text-white">
                تعداد{sortArrow('trades')}
              </th>
              <th onClick={() => onToggleSort('winRate')} className="text-center cursor-pointer hover:text-white">
                وین‌ریت{sortArrow('winRate')}
              </th>
              <th className="text-center">TP1 / TP2 / TP3 / TP4 / TP5 / TP6</th>
              <th onClick={() => onToggleSort('avgMfeR')} className="text-center cursor-pointer hover:text-white">
                اوج حرکت (MFE){sortArrow('avgMfeR')}
              </th>
              <th onClick={() => onToggleSort('profitFactor')} className="text-center cursor-pointer hover:text-white">
                پرافیت فاکتور{sortArrow('profitFactor')}
              </th>
              <th onClick={() => onToggleSort('netR')} className="text-center cursor-pointer hover:text-white">
                مجموع R{sortArrow('netR')}
              </th>
              <th onClick={() => onToggleSort('netMoney')} className="text-center cursor-pointer hover:text-white">
                سود خالص ($){sortArrow('netMoney')}
              </th>
            </tr>
          </thead>
          <tbody>
            {sortByKey(kingsRows, sortState, (r, k) => (r as unknown as Record<string, string | number>)[k]).map((r) => {
              const checked = pickedKingKeys.includes(r.key);
              return (
                <tr key={r.key}>
                  <td className="text-center">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...pickedKingKeys, r.key]
                          : pickedKingKeys.filter((x) => x !== r.key);
                        onPickKings(next, next.length > 0);
                      }}
                      className="w-4 h-4 accent-amber-400 cursor-pointer"
                    />
                  </td>
                  <td dir="ltr" className="text-right font-bold text-white fp-num">
                    {r.key}
                  </td>
                  <td className="text-center">
                    {r.verdict === 'king' && <span className="fp-badge fp-badge-warn">سلطان طلایی</span>}
                    {r.verdict === 'profitable' && <span className="fp-badge fp-badge-profit">سودده</span>}
                    {r.verdict === 'neutral' && <span className="fp-badge fp-badge-neutral">مرزی</span>}
                    {r.verdict === 'toxic' && <span className="fp-badge fp-badge-loss">فرسایشی</span>}
                  </td>
                  <td dir="ltr" className="text-center fp-num font-semibold">
                    {r.trades}
                    {r.openTrades > 0 && (
                      <span className="text-amber-300 text-[10px] font-normal" title="معاملات باز؛ در تعداد و نسبت‌ها شمرده نمی‌شوند">
                        {' '}+{r.openTrades} باز
                      </span>
                    )}
                  </td>
                  <td dir="ltr" className="text-center fp-num font-bold text-emerald-400">
                    {r.winRate}%
                  </td>
                  <td dir="ltr" className="text-center fp-num text-slate-300 text-[11px]">
                    {r.tp1Hits} / {r.tp2Hits} / {r.tp3Hits} / {r.tp4Hits} /{' '}
                    <span className="text-violet-300 font-semibold">{r.tp5Hits}</span> /{' '}
                    <span className="text-fuchsia-300 font-bold">{r.tp6Hits}</span>
                  </td>
                  <td dir="ltr" className="text-center fp-num text-[11px] whitespace-nowrap">
                    <span className="text-amber-300">Ø {r.avgMfeR.toFixed(2)}R</span>
                    <span className="text-slate-600"> · </span>
                    <span className="text-fuchsia-300 font-bold">Max {r.maxMfeR.toFixed(1)}R</span>
                  </td>
                  <td dir="ltr" className="text-center fp-num font-bold text-sky-400">
                    {r.profitFactor}
                  </td>
                  <td
                    dir="ltr"
                    className={`text-center fp-num font-bold ${
                      r.netR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {r.netR >= 0 ? '+' : ''}{r.netR}R
                  </td>
                  <td
                    dir="ltr"
                    className={`text-center fp-num font-extrabold ${
                      r.netMoney >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {r.netMoney >= 0 ? '+' : ''}${r.netMoney}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
