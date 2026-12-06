import React, { useMemo, useState } from 'react';
import { Play, ShieldCheck } from 'lucide-react';
import { ExitStrategyModel, StopLossMode, ZoneFilterRule } from '../types';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { NodeGroupingMode } from './nodeTypeTable';
import { EquityCurveCanvas } from './EquityCurveCanvas';
import { DashboardMoneyConfig, EquityPoint } from './analyticsEngine';
import { RiskThresholds } from './riskClasses';
import { DashboardThemeId } from './dashboardThemes';
import { formatWholeDollar } from './dashboardFormat';
import { FpNumberField } from './FpNumberField';
import { MARKET_SESSION_PRESETS, MarketSessionId } from './backtestAnalyzer';
import {
  buildBasketRuleFromStableZones,
  loadValidationConfig,
  PurgedKFoldResult,
  runPurgedKFoldValidation,
  runWalkForwardValidation,
  saveValidationConfig,
  FixedMarketFilter,
  ValidationLabConfig,
  WalkForwardResult,
} from './validationLab';
import { SimulatedTradeSetup } from '../types';

export interface DashboardValidationTabProps {
  pool: SimulatedTradeSetup[];
  minTimeMs?: number;
  maxTimeMs?: number;
  moneyCfg: DashboardMoneyConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  onApplyStableBasket: (rule: ZoneFilterRule) => void;
  themeId?: DashboardThemeId;
}

const TF_OPTIONS = ['M1', 'M5', 'M15', 'H1', 'H4'] as const;
const GROUPING_LABELS: Record<NodeGroupingMode, string> = {
  exact: 'دقیق (کلید کامل)',
  role_family: 'خانواده نقش',
  tf_role_family: 'تایم‌فریم + خانواده نقش',
};
const SL_MODE_LABELS: Record<StopLossMode, string> = {
  fixed_pips: 'پیپ ثابت',
  atr_buffer: 'ATR + بافر',
  pure_atr: 'ATR خالص',
  box_percent: 'درصد باکس',
};
const STABLE_BADGES: Record<string, { label: string; cls: string }> = {
  stable: { label: 'پایدار', cls: 'fp-profit' },
  mixed: { label: 'نیمه‌پایدار', cls: 'fp-warn' },
  unstable: { label: 'ناپایدار', cls: 'fp-loss' },
};

interface NumFieldSpec {
  key: keyof ValidationLabConfig;
  label: string;
  min: number;
  max?: number;
  step?: number;
  presets?: number[];
}

const NUM_FIELDS: NumFieldSpec[] = [
  { key: 'trainDays', label: 'طول پنجرهٔ آموزش (روز)', min: 1, presets: [7, 14, 30] },
  { key: 'stepDays', label: 'گام حرکت (روز)', min: 1, presets: [1, 7, 14] },
  { key: 'kFolds', label: 'تعداد فولد (K)', min: 2, presets: [3, 5, 10] },
  { key: 'embargoHours', label: 'حفاظت زمانی Embargo (ساعت)', min: 0, presets: [0, 24, 48] },
  { key: 'minTrainTrades', label: 'حداقل معاملهٔ آموزش برای ناحیه', min: 0, presets: [5, 10, 20] },
  { key: 'minTrainPf', label: 'حداقل PF آموزش', min: 1, step: 0.1, presets: [1.1, 1.3, 1.5] },
  { key: 'stableMinSelectPct', label: 'حداقل ٪ انتخاب در گام‌ها (پایداری)', min: 0, max: 100, presets: [50, 70] },
  { key: 'stableMinOosWinPct', label: 'حداقل ٪ وین‌ریت OOS (پایداری)', min: 0, max: 100, presets: [50, 60, 70] },
  { key: 'stableMinOosTrades', label: 'حداقل معاملهٔ OOS (پایداری)', min: 0, presets: [3, 5, 10] },
];

function SummaryCard(props: { title: string; trades: number; winRate: number; pf: number; netMoney: number; maxDdPct: number }) {
  return (
    <div className="fp-card p-3 space-y-1">
      <div className="text-[11px] font-bold fp-accent">{props.title}</div>
      <div className="flex justify-between text-[11.5px]">
        <span className="fp-muted">معامله</span>
        <span dir="ltr" className="fp-num fp-text font-bold">{props.trades}</span>
      </div>
      <div className="flex justify-between text-[11.5px]">
        <span className="fp-muted">وین‌ریت</span>
        <span dir="ltr" className="fp-num fp-text font-bold">{props.winRate.toFixed(1)}%</span>
      </div>
      <div className="flex justify-between text-[11.5px]">
        <span className="fp-muted">PF</span>
        <span dir="ltr" className="fp-num fp-text font-bold">
          {Number.isFinite(props.pf) ? props.pf.toFixed(2) : '∞'}
        </span>
      </div>
      <div className="flex justify-between text-[11.5px]">
        <span className="fp-muted">سود خالص</span>
        <span
          dir="ltr"
          className={`fp-num font-bold ${props.netMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}
        >
          {formatWholeDollar(props.netMoney, { signed: true })}
        </span>
      </div>
      <div className="flex justify-between text-[11.5px]">
        <span className="fp-muted">حداکثر افت</span>
        <span dir="ltr" className="fp-num fp-warn font-bold">
          -{props.maxDdPct.toFixed(1)}%
        </span>
      </div>
    </div>
  );
}

/**
 * آزمون اعتبارسنجی — Walk-Forward (rolling/anchored) & Purged K-Fold OOS validation lab.
 * Strategy selection runs per-slice on train data only; the test slice never falls back to all zones.
 */
export const DashboardValidationTab: React.FC<DashboardValidationTabProps> = ({
  pool,
  minTimeMs,
  maxTimeMs,
  moneyCfg,
  excludeH4Plus,
  riskThresholds,
  onApplyStableBasket,
  themeId,
}) => {
  const [config, setConfig] = useState<ValidationLabConfig>(() => loadValidationConfig());
  const [sessionPresetId, setSessionPresetId] = useState<MarketSessionId>('all_24h');
  const [allowedTfs, setAllowedTfs] = useState<string[]>(['M1', 'M5', 'M15', 'H1']);
  const [side, setSide] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [slMode, setSlMode] = useState<StopLossMode>('atr_buffer');
  const [exitModel, setExitModel] = useState<ExitStrategyModel>('scale_out_be');
  const [wf, setWf] = useState<WalkForwardResult | null>(null);
  const [kfold, setKfold] = useState<PurgedKFoldResult | null>(null);

  const patchConfig = (patch: Partial<ValidationLabConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      saveValidationConfig(next);
      return next;
    });
  };

  const market: FixedMarketFilter = useMemo(() => {
    const preset = MARKET_SESSION_PRESETS.find((p) => p.id === sessionPresetId);
    return {
      allowedTfs,
      allowedHours: preset ? preset.hoursUtc : [],
      side,
      grouping: config.grouping,
      slMode,
      exitModel,
    };
  }, [sessionPresetId, allowedTfs, side, config.grouping, slMode, exitModel]);

  const stableZoneKeys =
    config.testKind === 'walk_forward'
      ? wf?.[config.activeWfSeries].stableZoneKeys ?? []
      : kfold?.stableZoneKeys ?? [];
  const basketReady = config.selectionMode === 'pure_zones' && stableZoneKeys.length > 0;

  const runValidation = () => {
    if (!minTimeMs || !maxTimeMs || pool.length === 0) return;
    const params = { pool, minTimeMs, maxTimeMs, market, moneyCfg, config, excludeH4Plus, riskThresholds };
    if (config.testKind === 'walk_forward') {
      setWf(runWalkForwardValidation(params));
      setKfold(null);
    } else {
      setKfold(runPurgedKFoldValidation(params));
      setWf(null);
    }
  };

  const activeSeries = config.activeWfSeries === 'anchored' ? wf?.anchored : wf?.rolling;
  const sliceRows =
    config.testKind === 'walk_forward' ? activeSeries?.steps ?? [] : kfold?.folds ?? [];
  const oosSim = config.testKind === 'walk_forward' ? activeSeries?.oosSim : kfold?.oosSim;
  const baselineSim = config.testKind === 'walk_forward' ? wf?.baselineSim : kfold?.baselineSim;
  const summaryLinesFa =
    config.testKind === 'walk_forward'
      ? wf?.summaryLinesFa ?? []
      : kfold?.summaryLinesFa ?? [];
  const statusReason =
    config.testKind === 'walk_forward' ? wf?.reasonFa : kfold?.reasonFa;
  const totalPurged =
    config.testKind === 'walk_forward' ? activeSeries?.totalPurged ?? 0 : kfold?.totalPurged ?? 0;

  const wfComparison: { label: string; color: string; points: EquityPoint[] }[] =
    wf && wf.status === 'ready'
      ? [
          { label: 'Rolling OOS', color: '#38bdf8', points: wf.rolling.oosSim.curve },
          { label: 'Anchored OOS', color: '#a855f7', points: wf.anchored.oosSim.curve },
          { label: 'همهٔ نواحی', color: '#f59e0b', points: wf.baselineSim.curve },
        ]
      : [];
  const maxFoldAbs = Math.max(
    1,
    ...sliceRows.map((r) => Math.abs(r.strategy.netMoney))
  );

  return (
    <div className="space-y-4">
      <div
        style={{ borderRightColor: 'var(--fp-cyan)' }}
        className="fp-card p-4 space-y-3 border-r-2"
      >
        <h2 className="text-[14.5px] font-bold fp-cyan flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>آزمون اعتبارسنجی (خارج از نمونه) — Walk-Forward و Purged K-Fold</span>
        </h2>
        <p className="text-[11.5px] fp-muted leading-5">
          استراتژی فقط روی دادهٔ «آموزش» هر پنجره انتخاب می‌شود و روی دادهٔ «آزمون» اجرا می‌گردد؛
          معاملات مرزی که به پنجرهٔ آزمون نشت می‌کنند حذف (purge) می‌شوند. اگر برشی هیچ ناحیه‌ای
          انتخاب نکند، آن برش صفر معامله می‌گیرد — هرگز به همهٔ نواحی برنمی‌گردد.
        </p>

        {/* test kind & selection mode selectors */}
        <div className="flex flex-wrap gap-4">
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => patchConfig({ testKind: 'walk_forward' })}
              data-active={config.testKind === 'walk_forward'}
              className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer border"
            >
              گام‌به‌گام Walk-Forward
            </button>
            <button
              type="button"
              onClick={() => patchConfig({ testKind: 'purged_kfold' })}
              data-active={config.testKind === 'purged_kfold'}
              className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer border"
            >
              تکه‌های پراکنده Purged K-Fold
            </button>
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => patchConfig({ selectionMode: 'pure_zones' })}
              data-active={config.selectionMode === 'pure_zones'}
              className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer border"
            >
              انتخاب خالص نواحی
            </button>
            <button
              type="button"
              onClick={() => patchConfig({ selectionMode: 'smart_analyzer' })}
              data-active={config.selectionMode === 'smart_analyzer'}
              className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer border"
            >
              تحلیلگر هوشمند کامل
            </button>
          </div>
        </div>
      </div>

      {/* numeric config + fixed market controls */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="fp-card p-4 space-y-2.5">
          <h3 className="text-[12.5px] font-bold fp-accent">پارامترهای آزمون</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {NUM_FIELDS.map((f) => (
              <div key={f.key} className="space-y-1">
                <div className="text-[11px] fp-muted">{f.label}</div>
                <div className="flex items-center gap-1.5">
                  <FpNumberField
                    value={config[f.key] as number}
                    ariaLabel={f.label}
                    min={f.min}
                    max={f.max}
                    step={f.step ?? 1}
                    widthClass="w-16"
                    onChange={(raw) => {
                      const v = Number(raw);
                      if (Number.isFinite(v)) patchConfig({ [f.key]: v } as Partial<ValidationLabConfig>);
                    }}
                  />
                  {(f.presets ?? []).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => patchConfig({ [f.key]: p } as Partial<ValidationLabConfig>)}
                      className="fp-btn-secondary px-1.5 py-0.5 rounded text-[10px] fp-num cursor-pointer"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="space-y-1">
            <div className="text-[11px] fp-muted">گروه‌بندی نواحی</div>
            <select
              value={config.grouping}
              onChange={(e) => patchConfig({ grouping: e.target.value as NodeGroupingMode })}
              className="fp-btn-secondary text-[11.5px] rounded-lg cursor-pointer"
            >
              {(Object.keys(GROUPING_LABELS) as NodeGroupingMode[]).map((g) => (
                <option key={g} value={g}>
                  {GROUPING_LABELS[g]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="fp-card p-4 space-y-2.5">
          <h3 className="text-[12.5px] font-bold fp-accent">بازار ثابت آزمون</h3>
          <div className="space-y-1.5">
            <div className="text-[11px] fp-muted">سشن بازار (ساعت ورود)</div>
            <div className="flex flex-wrap gap-1.5">
              {MARKET_SESSION_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={p.iranRangeFa}
                  onClick={() => setSessionPresetId(p.id)}
                  data-active={sessionPresetId === p.id}
                  className="fp-btn-secondary px-2 py-0.5 rounded-lg text-[10.5px] font-bold cursor-pointer border"
                >
                  {p.titleFa}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] fp-muted">تایم‌فریم‌های مجاز</div>
            <div className="flex flex-wrap gap-1.5">
              {TF_OPTIONS.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() =>
                    setAllowedTfs((prev) =>
                      prev.includes(tf) ? prev.filter((t) => t !== tf) : [...prev, tf]
                    )
                  }
                  data-active={allowedTfs.includes(tf)}
                  dir="ltr"
                  className="fp-btn-secondary px-2 py-0.5 rounded-lg text-[10.5px] fp-num font-bold cursor-pointer border"
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="space-y-1">
              <div className="text-[11px] fp-muted">جهت</div>
              <div className="flex gap-1.5">
                {(['ALL', 'BUY', 'SELL'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSide(s)}
                    data-active={side === s}
                    dir="ltr"
                    className="fp-btn-secondary px-2 py-0.5 rounded-lg text-[10.5px] font-bold cursor-pointer border"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[11px] fp-muted">مدل استاپ‌لاس</div>
              <div className="flex gap-1.5">
                {(Object.keys(SL_MODE_LABELS) as StopLossMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSlMode(m)}
                    data-active={slMode === m}
                    className="fp-btn-secondary px-2 py-0.5 rounded-lg text-[10.5px] font-bold cursor-pointer border"
                  >
                    {SL_MODE_LABELS[m]}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[11px] fp-muted">مدل خروج</div>
            <select
              value={exitModel}
              onChange={(e) => setExitModel(e.target.value as ExitStrategyModel)}
              className="fp-btn-secondary text-[11px] rounded-lg cursor-pointer max-w-full"
            >
              {EXIT_STRATEGY_MODELS.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.title}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={runValidation}
            disabled={!minTimeMs || !maxTimeMs || pool.length === 0}
            className="fp-btn-primary px-3 py-1.5 rounded-lg text-[12px] font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Play className="w-3.5 h-3.5" />
            اجرای آزمون اعتبارسنجی
          </button>
        </div>
      </div>

      {statusReason && (
        <div className="fp-card p-3 text-[12px] fp-warn font-bold">{statusReason}</div>
      )}

      {oosSim && baselineSim && (
        <>
          {/* summary cards */}
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {config.testKind === 'walk_forward' && wf && wf.status === 'ready' ? (
              <>
                <SummaryCard
                  title="Rolling OOS"
                  trades={wf.rolling.oosSim.kpis.totalTrades}
                  winRate={wf.rolling.oosSim.kpis.winRate}
                  pf={wf.rolling.oosSim.kpis.profitFactor}
                  netMoney={wf.rolling.oosSim.kpis.netProfit}
                  maxDdPct={wf.rolling.oosSim.kpis.maxDdPct}
                />
                <SummaryCard
                  title="Anchored OOS"
                  trades={wf.anchored.oosSim.kpis.totalTrades}
                  winRate={wf.anchored.oosSim.kpis.winRate}
                  pf={wf.anchored.oosSim.kpis.profitFactor}
                  netMoney={wf.anchored.oosSim.kpis.netProfit}
                  maxDdPct={wf.anchored.oosSim.kpis.maxDdPct}
                />
                <SummaryCard
                  title="همهٔ نواحی (مبنا)"
                  trades={wf.baselineSim.kpis.totalTrades}
                  winRate={wf.baselineSim.kpis.winRate}
                  pf={wf.baselineSim.kpis.profitFactor}
                  netMoney={wf.baselineSim.kpis.netProfit}
                  maxDdPct={wf.baselineSim.kpis.maxDdPct}
                />
              </>
            ) : kfold ? (
              <>
                <SummaryCard
                  title="OOS کل تکه‌ها"
                  trades={kfold.oosSim.kpis.totalTrades}
                  winRate={kfold.oosSim.kpis.winRate}
                  pf={kfold.oosSim.kpis.profitFactor}
                  netMoney={kfold.oosSim.kpis.netProfit}
                  maxDdPct={kfold.oosSim.kpis.maxDdPct}
                />
                <SummaryCard
                  title="همهٔ نواحی (مبنا)"
                  trades={kfold.baselineSim.kpis.totalTrades}
                  winRate={kfold.baselineSim.kpis.winRate}
                  pf={kfold.baselineSim.kpis.profitFactor}
                  netMoney={kfold.baselineSim.kpis.netProfit}
                  maxDdPct={kfold.baselineSim.kpis.maxDdPct}
                />
              </>
            ) : null}
            <div className="fp-card p-3 space-y-1">
              <div className="text-[11px] font-bold fp-cyan">نتیجهٔ فارسی</div>
              {summaryLinesFa.map((line, i) => (
                <div key={i} className="text-[11.5px] fp-text leading-5">
                  • {line}
                </div>
              ))}
              <div className="text-[11px] fp-muted pt-1">
                معاملات حذف‌شدهٔ مرزی: <bdi dir="ltr" className="fp-num">{totalPurged}</bdi>
              </div>
              <button
                type="button"
                disabled={!basketReady}
                onClick={() => {
                  const rule = buildBasketRuleFromStableZones({
                    stableZoneKeys,
                    market,
                    sourceLabel: 'نواحی پایدار آزمون اعتبارسنجی',
                  });
                  if (rule) onApplyStableBasket(rule);
                }}
                className="fp-btn-primary px-3 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer w-full disabled:opacity-50 disabled:cursor-not-allowed"
              >
                ساخت سبد از نواحی پایدار ({stableZoneKeys.length})
              </button>
            </div>
          </div>

          {/* chart */}
          {config.testKind === 'walk_forward' && wfComparison.length > 0 && (
            <div className="fp-card p-3">
              <EquityCurveCanvas
                curve={wfComparison[0].points}
                showDrawdown={false}
                startingBalance={moneyCfg.startingBalance}
                comparisonSeries={wfComparison}
                themeId={themeId}
              />
              <div className="flex flex-wrap gap-4 pt-2 text-[11px] fp-muted">
                {wfComparison.map((s) => (
                  <span key={s.label} className="flex items-center gap-1.5">
                    <span className="inline-block w-3.5 h-0.5 rounded" style={{ backgroundColor: s.color }} />
                    <span>{s.label}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {config.testKind === 'purged_kfold' && sliceRows.length > 0 && (
            <div className="fp-card p-4 space-y-2">
              <h3 className="text-[12.5px] font-bold fp-accent">خلاصهٔ سود خالص هر فولد (OOS)</h3>
              {sliceRows.map((r) => {
                const net = r.strategy.netMoney;
                return (
                  <div key={r.label} className="flex items-center gap-2 text-[11px]">
                    <span dir="ltr" className="fp-num fp-muted w-8">#{r.label}</span>
                    <div className="flex-1 h-3.5 rounded overflow-hidden flex justify-center" style={{ backgroundColor: 'var(--fp-border)' }}>
                      <div
                        className={net >= 0 ? 'fp-profit-bg' : 'fp-loss-bg'}
                        style={{
                          width: `${(Math.abs(net) / maxFoldAbs) * 50}%`,
                          backgroundColor: net >= 0 ? 'var(--fp-profit)' : 'var(--fp-loss)',
                        }}
                      />
                    </div>
                    <span
                      dir="ltr"
                      className={`fp-num font-bold w-20 text-left ${net >= 0 ? 'fp-profit' : 'fp-loss'}`}
                    >
                      {formatWholeDollar(net, { signed: true })}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* rolling | anchored switcher + tables */}
          {config.testKind === 'walk_forward' && (
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => patchConfig({ activeWfSeries: 'rolling' })}
                data-active={config.activeWfSeries === 'rolling'}
                dir="ltr"
                className="fp-btn-secondary px-3 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer border"
              >
                Rolling
              </button>
              <button
                type="button"
                onClick={() => patchConfig({ activeWfSeries: 'anchored' })}
                data-active={config.activeWfSeries === 'anchored'}
                dir="ltr"
                className="fp-btn-secondary px-3 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer border"
              >
                Anchored
              </button>
            </div>
          )}

          {sliceRows.length > 0 && (
            <div className="fp-card p-3 space-y-2">
              <h3 className="text-[12.5px] font-bold fp-accent">
                جدول {config.testKind === 'walk_forward' ? 'گام‌ها' : 'فولدها'} (خارج از نمونه)
              </h3>
              <div className="fp-table-wrap max-h-[360px] overflow-y-auto">
                <table className="fp-table">
                  <thead>
                    <tr>
                      <th className="text-center">#</th>
                      <th className="text-center">آموزش</th>
                      <th className="text-center">Purge</th>
                      <th className="text-center">نواحی انتخابی</th>
                      <th className="text-center">معامله</th>
                      <th className="text-center">وین‌ریت</th>
                      <th className="text-center">PF</th>
                      <th className="text-center">سود خالص</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sliceRows.map((r) => (
                      <tr key={r.label}>
                        <td dir="ltr" className="text-center fp-num">{r.label}</td>
                        <td dir="ltr" className="text-center fp-num">{r.trainTrades}</td>
                        <td dir="ltr" className="text-center fp-num fp-warn">{r.purgedCount}</td>
                        <td dir="ltr" className="text-center fp-num">{r.selectedZoneKeys.length}</td>
                        <td dir="ltr" className="text-center fp-num">
                          {r.strategy.trades}
                          {r.lowSample && <span className="fp-warn mr-1" title="نمونهٔ کم">⚠️</span>}
                        </td>
                        <td dir="ltr" className="text-center fp-num">{r.strategy.winRate.toFixed(0)}%</td>
                        <td dir="ltr" className="text-center fp-num">
                          {Number.isFinite(r.strategy.profitFactor) ? r.strategy.profitFactor.toFixed(2) : '∞'}
                        </td>
                        <td
                          dir="ltr"
                          className={`text-center fp-num font-bold ${r.strategy.netMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}
                        >
                          {formatWholeDollar(r.strategy.netMoney, { signed: true })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* stability table */}
          {(config.testKind === 'walk_forward' ? activeSeries?.stabilityRows : kfold?.stabilityRows)?.length ? (
            <div className="fp-card p-3 space-y-2">
              <h3 className="text-[12.5px] font-bold fp-accent">پایداری نواحی در سراسر برش‌ها</h3>
              <div className="fp-table-wrap max-h-[360px] overflow-y-auto">
                <table className="fp-table">
                  <thead>
                    <tr>
                      <th className="text-right">ناحیه</th>
                      <th className="text-center">٪ انتخاب</th>
                      <th className="text-center">معاملهٔ OOS</th>
                      <th className="text-center">وین‌ریت OOS</th>
                      <th className="text-center">PF</th>
                      <th className="text-center">سود خالص</th>
                      <th className="text-center">وضعیت</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(config.testKind === 'walk_forward'
                      ? activeSeries!.stabilityRows
                      : kfold!.stabilityRows
                    ).map((r) => {
                      const badge = STABLE_BADGES[r.status];
                      return (
                        <tr key={r.zoneKey}>
                          <td dir="ltr" className="text-right fp-num text-[10.5px]">{r.zoneKey}</td>
                          <td dir="ltr" className="text-center fp-num">{r.selectedPct.toFixed(0)}%</td>
                          <td dir="ltr" className="text-center fp-num">{r.oosTrades}</td>
                          <td dir="ltr" className="text-center fp-num">{r.oosWinRate.toFixed(0)}%</td>
                          <td dir="ltr" className="text-center fp-num">
                            {Number.isFinite(r.oosProfitFactor) ? r.oosProfitFactor.toFixed(2) : '∞'}
                          </td>
                          <td
                            dir="ltr"
                            className={`text-center fp-num font-bold ${r.oosNetMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}
                          >
                            {formatWholeDollar(r.oosNetMoney, { signed: true })}
                          </td>
                          <td className={`text-center text-[11px] font-bold ${badge.cls}`}>
                            {badge.label}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
};
