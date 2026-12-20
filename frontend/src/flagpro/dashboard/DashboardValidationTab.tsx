import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Loader2,
  Lock,
  Play,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Unlock,
} from 'lucide-react';
import { ValidationHelpModal, ValidationHelpTopicId, ValidationInfoTrigger } from './ValidationHelpModal';
import { NodeInspectorModal } from './NodeInspectorModal';
import { DashboardLoadingOverlay, useDashboardBusy } from './DashboardLoadingOverlay';
import { runValidationCheckupTask, ValidationTaskCancelledError } from './validationWorkerClient';
import { ExitStrategyModel, SimulatedTradeSetup, StopLossMode, ZoneFilterRule } from '../types';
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
  buildAutoValidationConfig,
  buildBasketRulesFromStabilityRows,
  buildBasketRuleFromStableZones,
  CpcvValidationResult,
  FixedMarketFilter,
  loadValidationConfig,
  LockboxUiReport,
  PboRiskVerdict,
  saveValidationConfig,
  ValidationEvalTarget,
  ValidationLabConfig,
  ValidationPresetLevel,
  WalkForwardResult,
  ZoneStabilityRow,
} from './validationLab';
import { MonteCarloStressResult } from './monteCarloEngine';
import {
  analyzeMarketRegimePerformance,
  MarketRegimeAnalysisResult,
  RegimeBucketRow,
  RegimeOverallVerdict,
} from './regimeValidationEngine';
import { useTableSort } from './tableSort';

export type ValidationPillarId = 'wf' | 'cpcv' | 'mc' | 'regime';
export type CheckupVerdictId = 'approved' | 'conditional' | 'rejected';

export function resolveActivePillar(raw?: unknown): ValidationPillarId {
  if (raw === 'cpcv' || raw === 'mc' || raw === 'regime' || raw === 'wf') return raw;
  return 'wf';
}

export function resolveDefaultEvalTarget(basketRuleCount: number): ValidationEvalTarget {
  return basketRuleCount > 0 ? 'active_basket' : 'discover_stable';
}

export interface CheckupHealthScoreInput {
  wfRollingNet: number;
  wfAnchoredNet: number;
  wfProfitableSteps: number;
  wfTotalSteps: number;
  pboPct: number;
  pboVerdict: PboRiskVerdict;
  cpcvProfitablePaths: number;
  cpcvTotalPaths: number;
  mcP95DdPct: number;
  mcMaxAllowedDdPct: number;
  mcRiskOfRuinPct: number;
  mcP50NetMoney: number;
  regimeVerdict: RegimeOverallVerdict;
  weakRegimeCount: number;
}

export function computeCheckupHealthScore(input: CheckupHealthScoreInput): {
  score: number;
  verdict: CheckupVerdictId;
  summaryFa: string;
} {
  // 1) Walk-Forward (0..25 pts)
  let wfPts = 0;
  if (input.wfTotalSteps > 0) {
    const stepRatio = input.wfProfitableSteps / input.wfTotalSteps;
    if (input.wfRollingNet > 0 && input.wfAnchoredNet > 0) {
      wfPts = 14 + Math.round(stepRatio * 11);
    } else if (input.wfRollingNet > 0 || input.wfAnchoredNet > 0) {
      wfPts = 8 + Math.round(stepRatio * 8);
    } else {
      wfPts = Math.round(stepRatio * 6);
    }
  }

  // 2) CPCV + PBO (0..25 pts)
  const pathRatio =
    input.cpcvTotalPaths > 0 ? input.cpcvProfitablePaths / input.cpcvTotalPaths : 0;
  let cpcvPts = Math.round(pathRatio * 12);
  if (input.pboVerdict === 'low_risk') cpcvPts += Math.round(Math.max(4, 13 - input.pboPct * 0.25));
  else if (input.pboVerdict === 'moderate_risk') cpcvPts += 6;

  // 3) Monte Carlo (0..25 pts)
  let mcPts = 0;
  if (input.mcP50NetMoney > 0) {
    mcPts = Math.max(0, Math.round(25 - input.mcRiskOfRuinPct * 0.35));
    if (input.mcP95DdPct <= input.mcMaxAllowedDdPct) mcPts = Math.max(20, mcPts);
  } else {
    mcPts = Math.max(0, Math.round(8 - input.mcRiskOfRuinPct * 0.1));
  }

  // 4) Regimes (0..25 pts)
  const regPts =
    input.regimeVerdict === 'all_weather'
      ? 25
      : input.regimeVerdict === 'insufficient_sample'
      ? 14
      : Math.max(4, 18 - input.weakRegimeCount * 6);

  const score = Math.max(0, Math.min(100, wfPts + cpcvPts + mcPts + regPts));

  let verdict: CheckupVerdictId;
  if (
    score >= 70 &&
    input.wfRollingNet > 0 &&
    input.pboVerdict !== 'high_risk' &&
    input.mcRiskOfRuinPct <= 25
  ) {
    verdict = 'approved';
  } else if (score >= 45 && (input.wfRollingNet > 0 || input.cpcvProfitablePaths >= 3)) {
    verdict = 'conditional';
  } else {
    verdict = 'rejected';
  }

  const summaryFa =
    verdict === 'approved'
      ? 'تست ۴گانه نشان می‌دهد لبهٔ معاملاتی روی دادهٔ دیده‌نشده واقعی و قابل اتکاست.'
      : verdict === 'conditional'
      ? 'استراتژی دارای لبهٔ نسبی است اما برای اعتماد کامل به رعایت سقف لات یا فیلتر رژیم حساس نیاز دارد.'
      : 'در آزمون سخت‌گیرانهٔ خارج از نمونه یا شانس‌پذیری مردود شد — با لات فعلی پیشنهاد نمی‌شود.';

  return { score, verdict, summaryFa };
}

export interface DashboardValidationTabProps {
  pool: SimulatedTradeSetup[];
  minTimeMs?: number;
  maxTimeMs?: number;
  moneyCfg: DashboardMoneyConfig;
  excludeH4Plus: boolean;
  riskThresholds: RiskThresholds;
  basketRules?: ZoneFilterRule[];
  onApplyStableBasket: (rule: ZoneFilterRule) => void;
  onApplyStableBasketRules?: (rules: ZoneFilterRule[]) => void;
  onPreviewTradesOnChart?: (
    tradeIds: string[],
    label?: string,
    slMode?: StopLossMode,
    exitModel?: ExitStrategyModel
  ) => void;
  onSendZonesToSmartAnalyzer?: (payload: {
    zoneKeys: string[];
    grouping: NodeGroupingMode;
    sourceLabel: string;
  }) => void;
  themeId?: DashboardThemeId;
  cachedResult?: ValidationCachedResult | null;
  onSaveResult?: (result: ValidationCachedResult) => void;
  lockboxEnabled?: boolean;
  activeRunSpanInfo?: {
    minTimeMs: number;
    cutoffMs: number;
    maxTimeMs: number;
    devCount: number;
    vaultCount: number;
    purgedCount: number;
  } | null;
  lockboxRevealed?: boolean;
  basketModifiedAfterReveal?: boolean;
  lockboxReport?: LockboxUiReport | null;
  onRevealLockbox?: () => void;
}

/** Cached 4-pillar checkup result persisted in parent across dashboard tab navigation. */
export interface ValidationCachedResult {
  wf: WalkForwardResult | null;
  cpcv: CpcvValidationResult | null;
  mc: MonteCarloStressResult | null;
  regimes: MarketRegimeAnalysisResult | null;
  evalTarget: ValidationEvalTarget;
  maxAllowedDdPct: number;
  executedSig: string;
}

export interface ValidationExecSigParams {
  config: ValidationLabConfig;
  evalTarget?: ValidationEvalTarget;
  basketSig?: string;
  market: FixedMarketFilter;
  poolCount: number;
  minTimeMs?: number;
  maxTimeMs?: number;
  moneyCfg: DashboardMoneyConfig;
  excludeH4Plus: boolean;
}

export function buildValidationExecSig(params: ValidationExecSigParams): string {
  const { config, market, poolCount, minTimeMs, maxTimeMs, moneyCfg, excludeH4Plus } = params;
  const evalTarget = params.evalTarget ?? config.evalTarget ?? 'discover_stable';
  const basketSig = params.basketSig ?? '';
  const { activeWfSeries: _ignored, ...configRest } = config;
  const money = {
    startingBalance: moneyCfg.startingBalance,
    lotSize: moneyCfg.lotSize,
    sizingMode: moneyCfg.sizingMode,
    riskPerTradeUsd: moneyCfg.riskPerTradeUsd,
    commissionPerLot: moneyCfg.commissionPerLot,
    pipValuePerStdLot: moneyCfg.pipValuePerStdLot,
    minStopPips: moneyCfg.minStopPips,
    swapBuyPerLotPerNight: moneyCfg.swapBuyPerLotPerNight,
    swapSellPerLotPerNight: moneyCfg.swapSellPerLotPerNight,
  };
  return JSON.stringify([
    configRest,
    evalTarget,
    evalTarget === 'active_basket' ? basketSig : '',
    market,
    poolCount,
    minTimeMs ?? 0,
    maxTimeMs ?? 0,
    money,
    excludeH4Plus,
  ]);
}

export type ValidationRunButtonState = 'initial' | 'dirty' | 'up_to_date';

export function resolveRunButtonState(
  executedSig: string | null,
  currentSig: string,
  isRunning: boolean
): ValidationRunButtonState {
  if (executedSig === null) return 'initial';
  void isRunning;
  return executedSig === currentSig ? 'up_to_date' : 'dirty';
}

const TF_OPTIONS = ['M1', 'M5', 'M15', 'H1', 'H4'] as const;
const MAX_DD_PRESETS = [5, 8, 10, 20] as const;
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
const PBO_BADGES: Record<PboRiskVerdict, { label: string; cls: string }> = {
  low_risk: { label: 'کم‌خطر', cls: 'fp-profit' },
  moderate_risk: { label: 'مرزی', cls: 'fp-warn' },
  high_risk: { label: 'پرخطر', cls: 'fp-loss' },
};
const AUTO_LEVELS: { id: ValidationPresetLevel; label: string }[] = [
  { id: 'balanced', label: 'متعادل (پیشنهادی)' },
  { id: 'strict', label: 'سخت‌گیرانه' },
  { id: 'relaxed', label: 'آزادتر' },
];

interface NumFieldSpec {
  key: keyof ValidationLabConfig;
  label: string;
  min: number;
  max?: number;
  step?: number;
  presets?: number[];
}

const NUM_FIELDS: NumFieldSpec[] = [
  { key: 'trainDays', label: 'پنجرهٔ آموزش WF (روز)', min: 1, presets: [14, 30, 60] },
  { key: 'stepDays', label: 'گام پیشروی (روز)', min: 1, presets: [7, 14, 30] },
  { key: 'kFolds', label: 'تعداد قطعه CPCV', min: 4, max: 8, presets: [4, 6, 8] },
  { key: 'embargoHours', label: 'فاصلهٔ ایمنی مرزی (ساعت)', min: 0, presets: [0, 24, 48] },
  { key: 'extraSlippagePips', label: 'اسلیپیج بدبینانهٔ مونت‌کارلو (پیپ)', min: 0, max: 20, step: 0.1, presets: [0.5, 1, 1.5] },
  { key: 'minTrainTrades', label: 'حداقل معاملهٔ آموزش', min: 0, presets: [5, 10, 15] },
  { key: 'minTrainPf', label: 'حداقل PF آموزش', min: 1, step: 0.1, presets: [1.05, 1.15, 1.3] },
  { key: 'stableMinSelectPct', label: 'حداقل ٪ تکرار انتخاب', min: 0, max: 100, presets: [50, 65] },
  { key: 'stableMinOosWinPct', label: 'حداقل ٪ موفقیت OOS', min: 0, max: 100, presets: [50, 60] },
  { key: 'stableMinOosTrades', label: 'حداقل معاملهٔ OOS', min: 0, presets: [3, 5, 10] },
  { key: 'maxStagnationDays', label: 'حداکثر رکود (روز، ۰=خاموش)', min: 0, presets: [0, 60, 90] },
  { key: 'stableMinProfitableMonthsPct', label: 'حداقل ٪ ماه‌های مثبت', min: 0, max: 100, presets: [0, 60, 70] },
];

type StabilitySortKey = 'zoneKey' | 'selectedPct' | 'oosWinSlicesPct' | 'oosTrades' | 'oosWinRate' | 'oosProfitFactor' | 'oosNetMoney' | 'status';

export function stabilitySortValue(row: ZoneStabilityRow, key: string): string | number {
  switch (key) {
    case 'zoneKey':
      return row.displayLabelFa || row.zoneKey;
    case 'selectedPct':
      return row.selectedPct;
    case 'oosWinSlicesPct':
      return row.oosWinSlicesPct;
    case 'oosTrades':
      return row.oosTrades;
    case 'oosWinRate':
      return row.oosWinRate;
    case 'oosProfitFactor':
      return Number.isFinite(row.oosProfitFactor) ? row.oosProfitFactor : 999999;
    case 'oosNetMoney':
      return row.oosNetMoney;
    case 'maxStagnationDays':
      return row.maxStagnationDays;
    case 'profitableMonthsPct':
      return row.profitableMonthsPct ?? -1;
    case 'status': {
      const rank = row.status === 'stable' ? 2e12 : row.status === 'mixed' ? 1e12 : 0;
      return rank + row.oosNetMoney;
    }
    default:
      return row.oosNetMoney;
  }
}

function exitModelTitleFa(model?: ExitStrategyModel): string {
  if (!model) return '—';
  const meta = EXIT_STRATEGY_MODELS.find((m) => m.model === model);
  if (!meta) return model;
  return meta.title.replace(/^[^\u0600-\u06FFa-zA-Z0-9]+/, '').slice(0, 28);
}

const r1 = (v: number): number => Math.round(v * 10) / 10;

export const DashboardValidationTab: React.FC<DashboardValidationTabProps> = ({
  pool,
  minTimeMs,
  maxTimeMs,
  moneyCfg,
  excludeH4Plus,
  riskThresholds,
  basketRules = [],
  onApplyStableBasket,
  onApplyStableBasketRules,
  onPreviewTradesOnChart,
  onSendZonesToSmartAnalyzer,
  themeId,
  cachedResult = null,
  onSaveResult,
  lockboxEnabled = false,
  activeRunSpanInfo = null,
  lockboxRevealed = false,
  basketModifiedAfterReveal = false,
  lockboxReport = null,
  onRevealLockbox,
}) => {
  const autoDefaultConfig = useMemo(
    () => buildAutoValidationConfig({ minTimeMs, maxTimeMs, poolCount: pool.length, level: 'balanced' }),
    [minTimeMs, maxTimeMs, pool.length]
  );
  const [config, setConfig] = useState<ValidationLabConfig>(() => loadValidationConfig(autoDefaultConfig));
  const [evalTarget, setEvalTarget] = useState<ValidationEvalTarget>(
    () => cachedResult?.evalTarget ?? resolveDefaultEvalTarget(basketRules.length)
  );
  const [showTechnicalDrawer, setShowTechnicalDrawer] = useState(false);
  const [activePillar, setActivePillar] = useState<ValidationPillarId>(() => resolveActivePillar(undefined));

  const [allowedTfs, setAllowedTfs] = useState<string[]>(() =>
    excludeH4Plus ? ['M1', 'M5', 'M15', 'H1'] : ['M1', 'M5', 'M15', 'H1', 'H4']
  );
  const [sessionPresetId, setSessionPresetId] = useState<MarketSessionId>('all_24h');
  const [side, setSide] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [slMode, setSlMode] = useState<StopLossMode>(moneyCfg.slModeOverride ?? 'fixed_pips');
  const [exitModel, setExitModel] = useState<ExitStrategyModel>(moneyCfg.exitModel);

  const [wf, setWf] = useState<WalkForwardResult | null>(() => cachedResult?.wf ?? null);
  const [cpcv, setCpcv] = useState<CpcvValidationResult | null>(() => cachedResult?.cpcv ?? null);
  const [mc, setMc] = useState<MonteCarloStressResult | null>(() => cachedResult?.mc ?? null);
  const [regimes, setRegimes] = useState<MarketRegimeAnalysisResult | null>(
    () => cachedResult?.regimes ?? null
  );
  const [executedSig, setExecutedSig] = useState<string | null>(() => cachedResult?.executedSig ?? null);
  const [isRunning, setIsRunning] = useState(false);
  const busy = useDashboardBusy();
  const runCounterRef = useRef(0);
  const [helpTopic, setHelpTopic] = useState<ValidationHelpTopicId | null>(null);
  const [inspectedTarget, setInspectedTarget] = useState<{
    zoneKey: string;
    grouping: NodeGroupingMode;
    slMode: StopLossMode;
    exitModel: ExitStrategyModel;
  } | null>(null);

  useEffect(() => {
    if (basketRules.length === 0 && evalTarget === 'active_basket') {
      setEvalTarget('discover_stable');
    }
  }, [basketRules.length, evalTarget]);

  const maxAllowedDdPct = config.maxAllowedDdPct ?? 10;

  const patchConfig = (patch: Partial<ValidationLabConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      saveValidationConfig(next);
      return next;
    });
  };

  const toggleTf = (tf: string) =>
    setAllowedTfs((prev) =>
      prev.includes(tf) ? (prev.length > 1 ? prev.filter((x) => x !== tf) : prev) : [...prev, tf]
    );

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

  const basketSig = useMemo(
    () => JSON.stringify(basketRules.map((r) => [r.id, r.selectedZoneKeys, r.slMode, r.exitModel])),
    [basketRules]
  );

  const currentSig = useMemo(
    () =>
      buildValidationExecSig({
        config,
        evalTarget,
        basketSig,
        market,
        poolCount: pool.length,
        minTimeMs,
        maxTimeMs,
        moneyCfg,
        excludeH4Plus,
      }),
    [config, evalTarget, basketSig, market, pool.length, minTimeMs, maxTimeMs, moneyCfg, excludeH4Plus]
  );

  const runButtonState = resolveRunButtonState(executedSig, currentSig, isRunning);

  const isAutoLevel = (level: ValidationPresetLevel) =>
    NUM_FIELDS.every((f) => {
      const auto = buildAutoValidationConfig({
        minTimeMs,
        maxTimeMs,
        poolCount: pool.length,
        level,
        base: config,
      });
      return config[f.key] === auto[f.key];
    });

  const applyAuto = (level: ValidationPresetLevel) => {
    setConfig((prev) => {
      const next = buildAutoValidationConfig({
        minTimeMs,
        maxTimeMs,
        poolCount: pool.length,
        level,
        base: prev,
      });
      saveValidationConfig(next);
      return next;
    });
  };

  const handleRunCheckup = () => {
    if (!minTimeMs || !maxTimeMs || pool.length === 0 || isRunning) return;
    const runConfig = config;
    const target = evalTarget;
    const ddCap = runConfig.maxAllowedDdPct ?? 10;
    const taskId = `validation_checkup_${++runCounterRef.current}`;
    let cancelWorker: (() => void) | null = null;

    setIsRunning(true);
    busy.beginBusy({
      id: taskId,
      titleFa: 'در حال اجرای چکاپ ۴گانهٔ اعتبارسنجی روی داده‌های دیده‌نشده...',
      detailFa: 'آماده‌سازی آزمون‌ها بدون مسدودکردن صفحه...',
      pct: 2,
      onCancel: () => cancelWorker?.(),
    });

    void (async () => {
      try {
        const sig = buildValidationExecSig({
          config: runConfig,
          evalTarget: target,
          basketSig,
          market,
          poolCount: pool.length,
          minTimeMs,
          maxTimeMs,
          moneyCfg,
          excludeH4Plus,
        });
        const out = await runValidationCheckupTask(
          {
            pool,
            minTimeMs,
            maxTimeMs,
            market,
            moneyCfg,
            config: runConfig,
            excludeH4Plus,
            riskThresholds,
            evalTarget: target,
            basketRules,
            maxAllowedDdPct: ddCap,
          },
          {
            registerCancel: (fn) => {
              cancelWorker = fn;
            },
            onProgress: (pct, detailFa) => {
              busy.updateBusy(taskId, { pct, detailFa });
            },
          }
        );

        setWf(out.wf);
        setCpcv(out.cpcv);
        setMc(out.mc);
        setRegimes(out.regimes);
        setExecutedSig(sig);
        onSaveResult?.({
          wf: out.wf,
          cpcv: out.cpcv,
          mc: out.mc,
          regimes: out.regimes,
          evalTarget: target,
          maxAllowedDdPct: ddCap,
          executedSig: sig,
        });
      } catch (err) {
        if (!(err instanceof ValidationTaskCancelledError)) {
          throw err;
        }
      } finally {
        busy.endBusy(taskId);
        setIsRunning(false);
      }
    })();
  };

  const activeSeries = config.activeWfSeries === 'anchored' ? wf?.anchored : wf?.rolling;
  const stabilityRows = activeSeries?.stabilityRows ?? [];
  const stableZoneKeys = activeSeries?.stableZoneKeys ?? [];
  const [checkedZones, setCheckedZones] = useState<Set<string>>(() => new Set(stableZoneKeys));
  const stableZoneKeySig = stableZoneKeys.join('|');
  useEffect(() => {
    setCheckedZones(new Set(stableZoneKeySig ? stableZoneKeySig.split('|') : []));
  }, [stableZoneKeySig]);

  const toggleZone = (zoneKey: string) => {
    setCheckedZones((prev) => {
      const next = new Set(prev);
      if (next.has(zoneKey)) next.delete(zoneKey);
      else next.add(zoneKey);
      return next;
    });
  };

  const stabilitySort = useTableSort(stabilityRows, stabilitySortValue, 'status', true);
  const sortedStabilityRows = stabilitySort.sortedRows;

  const wfComparison = useMemo(() => {
    if (!wf || wf.status !== 'ready') return [];
    const list: { label: string; color: string; points: EquityPoint[] }[] = [];
    if (wf.rolling.oosSim.curve.length > 0)
      list.push({ label: 'Rolling OOS (تطبیقی)', color: '#10b981', points: wf.rolling.oosSim.curve });
    if (wf.anchored.oosSim.curve.length > 0)
      list.push({ label: 'Anchored OOS (کل گذشته)', color: '#38bdf8', points: wf.anchored.oosSim.curve });
    if (wf.baselineSim.curve.length > 0)
      list.push({ label: 'همهٔ نواحی (مبنا)', color: '#94a3b8', points: wf.baselineSim.curve });
    return list;
  }, [wf]);

  const cpcvComparison = useMemo(() => {
    if (!cpcv || cpcv.status !== 'ready') return [];
    const palette = ['#10b981', '#38bdf8', '#a78bfa', '#f59e0b', '#f472b6', '#22d3ee', '#fb7185'];
    return cpcv.paths.map((p, idx) => ({
      label: p.label,
      color: palette[idx % palette.length],
      points: p.sim.curve,
    }));
  }, [cpcv]);

  const mcComparison = useMemo(() => {
    if (!mc || mc.status !== 'ready') return [];
    const palette = ['#ef4444', '#f59e0b', '#38bdf8', '#10b981', '#22c55e'];
    return mc.sampleCurves.map((c, idx) => ({
      label: c.label,
      color: palette[idx % palette.length],
      points: c.points,
    }));
  }, [mc]);

  const hasResult = Boolean(wf || cpcv);
  const health = useMemo(() => {
    if (!hasResult) return null;
    return computeCheckupHealthScore({
      wfRollingNet: wf?.rolling.oosSim.kpis.netProfit ?? 0,
      wfAnchoredNet: wf?.anchored.oosSim.kpis.netProfit ?? 0,
      wfProfitableSteps: wf?.rolling.profitableSteps ?? 0,
      wfTotalSteps: wf?.rolling.totalSteps ?? 0,
      pboPct: cpcv?.pboPct ?? 100,
      pboVerdict: cpcv?.pboVerdict ?? 'high_risk',
      cpcvProfitablePaths: cpcv?.profitablePaths ?? 0,
      cpcvTotalPaths: cpcv?.totalPaths ?? 0,
      mcP95DdPct: mc?.p95DdPct ?? 0,
      mcMaxAllowedDdPct: maxAllowedDdPct,
      mcRiskOfRuinPct: mc?.riskOfRuinPct ?? 0,
      mcP50NetMoney: mc?.p50NetMoney ?? 0,
      regimeVerdict: regimes?.verdict ?? 'insufficient_sample',
      weakRegimeCount: regimes?.weakRegimeLabels.length ?? 0,
    });
  }, [hasResult, wf, cpcv, mc, regimes, maxAllowedDdPct]);

  const applySelectedRowsToBasket = () => {
    const selectedRows = stabilityRows.filter((r) => checkedZones.has(r.zoneKey));
    if (selectedRows.length === 0) return;
    if (onApplyStableBasketRules) {
      const rules = buildBasketRulesFromStabilityRows({
        rows: selectedRows,
        market,
        sourcePrefix: 'چکاپ پایدار',
      });
      onApplyStableBasketRules(rules);
      return;
    }
    const rule = buildBasketRuleFromStableZones({
      stableZoneKeys: selectedRows.map((r) => r.baseZoneKey || r.zoneKey),
      market,
      sourceLabel: 'نواحی پایدار چکاپ ۴گانه',
    });
    if (rule) onApplyStableBasket(rule);
  };

  const previewRowTrades = (row: ZoneStabilityRow) => {
    if (!onPreviewTradesOnChart || !activeSeries) return;
    const ids: string[] = [];
    for (const s of activeSeries.steps) {
      for (const et of s.strategy.evaluatedTrades) {
        if (s.strategy.setupToZoneKey.get(et.setup.id) === row.zoneKey) {
          ids.push(et.setup.id);
        }
      }
    }
    onPreviewTradesOnChart(
      ids,
      row.displayLabelFa || row.zoneKey,
      row.recommendedSlMode ?? market.slMode,
      row.recommendedExitModel ?? market.exitModel
    );
  };

  const wfStatusBad =
    !wf || wf.status !== 'ready' || wf.rolling.oosSim.kpis.netProfit <= 0 ? 'bad' : wf.anchored.oosSim.kpis.netProfit <= 0 ? 'warn' : 'ok';
  const cpcvStatus = !cpcv || cpcv.status !== 'ready' ? 'warn' : cpcv.pboVerdict === 'low_risk' ? 'ok' : cpcv.pboVerdict === 'moderate_risk' ? 'warn' : 'bad';
  const mcStatus = !mc || mc.status !== 'ready' ? 'warn' : mc.p95DdPct <= maxAllowedDdPct ? 'ok' : mc.riskOfRuinPct <= 25 ? 'warn' : 'bad';
  const regimeStatus = !regimes || regimes.verdict === 'insufficient_sample' ? 'warn' : regimes.verdict === 'all_weather' ? 'ok' : 'bad';

  return (
    <div dir="rtl" className="space-y-4">
      {!busy.hasProvider && <DashboardLoadingOverlay task={busy.standaloneTask} />}
      <ValidationHelpModal openTopic={helpTopic} onClose={() => setHelpTopic(null)} />

      {lockboxEnabled && activeRunSpanInfo && (
        <div
          data-testid="validation-lockbox-banner"
          className="fp-card p-3 space-y-2.5 border border-amber-500/40"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <Lock className="w-4 h-4 fp-warn shrink-0" />
              <span className="font-bold fp-warn">
                🔒 ۲۰٪ پایانی بک‌تست قفل و از این تب مخفی است (ارزیابی فعلی فقط روی ۸۰٪ اول)
              </span>
              <span className="text-[11px] fp-muted fp-num">
                ۸۰٪: {new Date(activeRunSpanInfo.minTimeMs).toISOString().slice(0, 10)} →{' '}
                {new Date(Math.max(activeRunSpanInfo.minTimeMs, activeRunSpanInfo.cutoffMs - 1)).toISOString().slice(0, 10)}{' '}
                ({activeRunSpanInfo.devCount}) · ۲۰٪ قفل:{' '}
                {new Date(activeRunSpanInfo.cutoffMs).toISOString().slice(0, 10)} →{' '}
                {new Date(activeRunSpanInfo.maxTimeMs).toISOString().slice(0, 10)}{' '}
                ({activeRunSpanInfo.vaultCount}) · حذف مرزی: {activeRunSpanInfo.purgedCount}
              </span>
            </div>
            {!lockboxRevealed && (
              <button
                type="button"
                disabled={basketRules.length === 0}
                title={
                  basketRules.length === 0
                    ? 'ابتدا حداقل یک قانون به سبد انتخاب اضافه کنید'
                    : 'اجرای تست نهایی سبد فعلی روی ۲۰٪ پایانی دیده‌نشده'
                }
                onClick={() => onRevealLockbox?.()}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-bold ${
                  basketRules.length === 0
                    ? 'fp-well fp-soft cursor-not-allowed opacity-55'
                    : 'fp-btn-profit cursor-pointer shadow-sm'
                }`}
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>🔓 باز کردن و تست نهایی سبد فعلی روی ۲۰٪ قفل‌شده</span>
              </button>
            )}
          </div>

          {lockboxRevealed && (
            <div className="space-y-2">
              {basketModifiedAfterReveal && (
                <div className="fp-callout-warn rounded-lg px-3 py-1.5 text-[11.5px] fp-warn font-bold">
                  ⚠️ سبد پس از دیدن صندوق ۲۰٪ تغییر داده شده است — تغییر سبد بعد از دیدن نتیجهٔ نهایی دوباره سوگیری ایجاد می‌کند.
                </div>
              )}
              {lockboxReport && (
                <div className="fp-well rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-3 text-[11.5px]">
                  <div className="flex flex-wrap items-center gap-4">
                    <span>
                      نتیجهٔ ۲۰٪ قفل‌شده:{' '}
                      <b className="fp-num fp-text">{lockboxReport.evaluatedCount}</b> معامله{' '}
                      <span className="fp-muted fp-num">
                        ({lockboxReport.winsCount} برد / {lockboxReport.lossesCount} باخت)
                      </span>
                    </span>
                    <span>
                      درصد برد: <b className="fp-num fp-text">{lockboxReport.wrPctText}</b>
                    </span>
                    <span>
                      PF: <b dir="ltr" className="fp-num fp-accent">{lockboxReport.pfText}</b>
                    </span>
                    <span>
                      سود خالص:{' '}
                      <b dir="ltr" className={`fp-num ${lockboxReport.isPositive ? 'fp-profit' : 'fp-loss'}`}>
                        {lockboxReport.netDollarsText}
                      </b>
                    </span>
                    <span>
                      بیشینه افت شناور: <b className="fp-num fp-warn">{lockboxReport.maxDropPctText}</b>
                    </span>
                    {lockboxReport.monthlyBars.length > 0 && (
                      <div className="flex items-center gap-1">
                        {lockboxReport.monthlyBars.map((bar, idx) => (
                          <span
                            key={idx}
                            title={`${bar.ym}: ${bar.dollarsText} (${bar.count})`}
                            className={`inline-block w-2 h-3 rounded-sm ${
                              bar.state === 'idle'
                                ? 'bg-slate-700/50'
                                : bar.state === 'pos'
                                ? 'bg-emerald-500'
                                : 'bg-rose-500'
                            }`}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                  {onPreviewTradesOnChart && (
                    <button
                      type="button"
                      disabled={lockboxReport.matchedIds.length === 0}
                      onClick={() => onPreviewTradesOnChart(lockboxReport.matchedIds, 'صندوق نهایی ۲۰٪')}
                      className="fp-btn-secondary px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer border inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>👁️ دیدن معاملات ۲۰٪ روی چارت</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 1. نوار فرمان یک‌خطی بالا */}
      <div className="fp-card p-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={basketRules.length === 0}
            title={
              basketRules.length === 0
                ? 'ابتدا حداقل یک قانون به سبد انتخاب اضافه کنید یا از حالت کشف خودکار استفاده کنید'
                : 'ارزیابی قوانین سبد فعلی روی آیندهٔ دیده‌نشده'
            }
            data-active={evalTarget === 'active_basket'}
            onClick={() => setEvalTarget('active_basket')}
            className="fp-btn-secondary px-2.5 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer border disabled:opacity-45 disabled:cursor-not-allowed"
          >
            تست سبد فعلی من ({basketRules.length} قانون)
          </button>
          <button
            type="button"
            data-active={evalTarget === 'discover_stable'}
            onClick={() => setEvalTarget('discover_stable')}
            className="fp-btn-secondary px-2.5 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer border"
          >
            جداکردن خودکار نواحی و زیرزنجیره‌های پایدار
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] fp-muted">سقف افت مجاز حساب/پراپ:</span>
          <div className="flex gap-1">
            {MAX_DD_PRESETS.map((pct) => (
              <button
                key={pct}
                type="button"
                data-active={maxAllowedDdPct === pct}
                onClick={() => patchConfig({ maxAllowedDdPct: pct })}
                className="fp-btn-secondary px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer border"
              >
                {pct}٪
              </button>
            ))}
          </div>

          <button
            type="button"
            data-active={showTechnicalDrawer}
            onClick={() => setShowTechnicalDrawer((v) => !v)}
            className="fp-btn-secondary px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer border flex items-center gap-1"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>⚙️ تنظیمات فنی</span>
            {showTechnicalDrawer ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={isRunning || pool.length === 0 || !minTimeMs || !maxTimeMs}
              onClick={handleRunCheckup}
              className={`${runButtonState === 'dirty' ? 'fp-btn-dirty' : 'fp-btn-primary'} px-4 py-1.5 rounded-lg text-[12px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5`}
            >
              {isRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              <span>
                {isRunning
                  ? 'در حال بررسی ۴گانه...'
                  : runButtonState === 'dirty'
                  ? 'تنظیمات تغییر کرد — اجرای مجدد چکاپ ۴گانه'
                  : '▶ اجرای چکاپ ۴گانه'}
              </span>
            </button>
            <ValidationInfoTrigger topicId="health_score_hero" onOpen={setHelpTopic} />
          </div>
        </div>
      </div>

      {hasResult && runButtonState === 'dirty' && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11.5px] fp-warn">
          نتیجهٔ فعلی مربوط به تنظیمات قبلی است — برای بروزرسانی نتیجه، «تنظیمات تغییر کرد — اجرای مجدد چکاپ ۴گانه» را بزنید.
        </div>
      )}

      {/* کشوی تنظیمات فنی (به‌صورت پیش‌فرض بسته) */}
      {showTechnicalDrawer && (
        <div className="fp-card p-4 space-y-3 border border-slate-700/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-bold fp-accent">پارامترهای فنی و کالیبراسیون</span>
              <button
                type="button"
                onClick={() => applyAuto('balanced')}
                className="fp-btn-secondary px-2 py-0.5 rounded text-[10.5px] cursor-pointer border flex items-center gap-1"
              >
                <Sparkles className="w-3 h-3 text-teal-400" />
                <span>تنظیم خودکار</span>
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {AUTO_LEVELS.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => applyAuto(l.id)}
                  data-active={isAutoLevel(l.id)}
                  className="fp-btn-secondary px-2 py-0.5 rounded-lg text-[11px] font-bold cursor-pointer border"
                >
                  {l.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[11px]">
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.lockSlExitModels === true}
                onChange={(e) => patchConfig({ lockSlExitModels: e.target.checked })}
              />
              <span>قفل استاپ/خروج روی مدل ثابت (بجای جستجوی ۳۶ حالت)</span>
            </label>

            <div className="flex items-center gap-1">
              <span className="fp-muted">تایم‌ها:</span>
              {TF_OPTIONS.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  data-active={allowedTfs.includes(tf)}
                  onClick={() => toggleTf(tf)}
                  dir="ltr"
                  className="fp-btn-secondary px-1.5 py-0.5 rounded text-[10.5px] cursor-pointer border"
                >
                  {tf}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              <span className="fp-muted">سشن:</span>
              <select
                value={sessionPresetId}
                onChange={(e) => setSessionPresetId(e.target.value as MarketSessionId)}
                className="fp-btn-secondary text-[11px] rounded cursor-pointer"
              >
                {MARKET_SESSION_PRESETS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.titleFa}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1">
              <span className="fp-muted">جهت:</span>
              {(['ALL', 'BUY', 'SELL'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSide(s)}
                  data-active={side === s}
                  dir="ltr"
                  className="fp-btn-secondary px-1.5 py-0.5 rounded text-[10.5px] cursor-pointer border"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <div className="flex items-center gap-1">
              <span className="fp-muted">استاپ پایه:</span>
              <select
                value={slMode}
                onChange={(e) => setSlMode(e.target.value as StopLossMode)}
                className="fp-btn-secondary text-[11px] rounded cursor-pointer"
              >
                {(Object.keys(SL_MODE_LABELS) as StopLossMode[]).map((m) => (
                  <option key={m} value={m}>
                    {SL_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1">
              <span className="fp-muted">خروج پایه:</span>
              <select
                value={exitModel}
                onChange={(e) => setExitModel(e.target.value as ExitStrategyModel)}
                className="fp-btn-secondary text-[11px] rounded cursor-pointer max-w-[240px]"
              >
                {EXIT_STRATEGY_MODELS.map((m) => (
                  <option key={m.model} value={m.model}>
                    {m.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1">
              <span className="fp-muted">گروه‌بندی:</span>
              <select
                value={config.grouping}
                onChange={(e) => patchConfig({ grouping: e.target.value as NodeGroupingMode })}
                className="fp-btn-secondary text-[11px] rounded cursor-pointer"
              >
                {(Object.keys(GROUPING_LABELS) as NodeGroupingMode[]).map((g) => (
                  <option key={g} value={g}>
                    {GROUPING_LABELS[g]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 pt-1">
            {NUM_FIELDS.map((f) => (
              <div key={f.key} className="space-y-0.5">
                <label className="text-[10.5px] fp-muted block">{f.label}</label>
                <FpNumberField
                  value={Number(config[f.key] ?? 0)}
                  min={f.min}
                  max={f.max}
                  step={f.step ?? 1}
                  onChange={(raw) => {
                    const parsed = Number(raw);
                    if (Number.isFinite(parsed)) {
                      patchConfig({ [f.key]: parsed } as Partial<ValidationLabConfig>);
                    }
                  }}
                  onStep={(raw) => {
                    const parsed = Number(raw);
                    if (Number.isFinite(parsed)) {
                      patchConfig({ [f.key]: parsed } as Partial<ValidationLabConfig>);
                    }
                  }}
                  inputClassName="fp-input w-full text-[11.5px] px-2 py-1 rounded"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* کارت راهنما پیش از اولین اجرا */}
      {!hasResult && (
        <div className="fp-card p-6 text-center space-y-2">
          <ShieldCheck className="w-8 h-8 mx-auto text-teal-400" />
          <div className="text-[13.5px] font-bold fp-text">
            چکاپ یک‌کلیکی سلامت استراتژی روی داده‌های دیده‌نشده
          </div>
          <p className="text-[12px] fp-muted max-w-2xl mx-auto leading-6">
            با یک کلیک روی «▶ اجرای چکاپ ۴گانه»، استراتژی هم‌زمان از ۴ آزمون پیشروی زمانی، سپر شانسی نبودن (CPCV+PBO)، شبیه‌ساز هزارمسیرهٔ بدشانسی مونت‌کارلو (به‌همراه لات امن)، و رژیم‌های روند/رنج عبور داده می‌شود.
          </p>
        </div>
      )}

      {/* ۲. کارت حکم نهایی یک‌نگاهی (Hero Verdict Card) */}
      {hasResult && health && (
        <div
          className={`fp-card p-4 border-r-4 ${
            health.verdict === 'approved'
              ? 'border-r-emerald-500'
              : health.verdict === 'conditional'
              ? 'border-r-amber-400'
              : 'border-r-rose-500'
          } flex flex-wrap items-center justify-between gap-4`}
        >
          <div className="space-y-1.5 flex-1 min-w-[260px]">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-bold ${
                  health.verdict === 'approved'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : health.verdict === 'conditional'
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {health.verdict === 'approved' ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <ShieldAlert className="w-4 h-4" />
                )}
                <span>
                  {health.verdict === 'approved'
                    ? '✅ تاییدشده'
                    : health.verdict === 'conditional'
                    ? '⚠️ مشروط'
                    : '⛔ رد شده'}
                </span>
              </span>
              <span className="text-[13px] font-bold fp-text">
                امتیاز سلامت: <bdi dir="ltr" className="fp-num">{health.score}</bdi> از ۱۰۰
              </span>
              <ValidationInfoTrigger topicId="health_score_hero" onOpen={setHelpTopic} />
            </div>
            <div className="text-[12px] fp-text">{health.summaryFa}</div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="rounded-lg border border-teal-500/40 bg-teal-500/10 px-3.5 py-2 text-center">
              <div className="text-[10.5px] fp-muted flex items-center justify-center gap-1">
                <span>حجم لات امن پیشنهادی</span>
                <ValidationInfoTrigger topicId="monte_carlo_safe_lot" onOpen={setHelpTopic} />
              </div>
              <div dir="ltr" className="text-[16px] font-extrabold text-teal-300 fp-num">
                {mc && mc.status === 'ready'
                  ? mc.recommendedSafeLot > 0
                    ? `${mc.recommendedSafeLot.toFixed(2)} lot`
                    : 'زیر ۰٫۰۱ لات!'
                  : '—'}
              </div>
              <div className="text-[10px] fp-muted">متناسب با سقف افت {maxAllowedDdPct}٪</div>
            </div>

            {evalTarget === 'discover_stable' && (
              <button
                type="button"
                disabled={checkedZones.size === 0}
                onClick={applySelectedRowsToBasket}
                className="fp-btn-primary px-3.5 py-2 rounded-lg text-[11.5px] font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                + اعمال نواحی و زیرزنجیره‌های پایدار روی سبد و چارت ({checkedZones.size})
              </button>
            )}
          </div>
        </div>
      )}

      {/* ۳. ۴ کارت سلامت قابل‌کلیک کنار هم */}
      {hasResult && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* کارت ۱ */}
          <div
            role="button"
            tabIndex={0}
            data-active={activePillar === 'wf'}
            onClick={() => setActivePillar('wf')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setActivePillar('wf');
            }}
            className={`fp-card p-3 cursor-pointer border transition-all text-right space-y-1.5 ${
              activePillar === 'wf' ? 'border-teal-400 ring-1 ring-teal-400/50' : 'border-transparent hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[12px] font-bold fp-text">۱. پیشروی در آینده</span>
              <div className="flex items-center gap-1.5">
                <span className={`w-2.5 h-2.5 rounded-full ${wfStatusBad === 'ok' ? 'bg-emerald-400' : wfStatusBad === 'warn' ? 'bg-amber-400' : 'bg-rose-400'}`} />
                <ValidationInfoTrigger topicId="rolling_oos" onOpen={setHelpTopic} />
              </div>
            </div>
            <div dir="ltr" className={`text-[15px] font-extrabold fp-num ${(wf?.rolling.oosSim.kpis.netProfit ?? 0) >= 0 ? 'fp-profit' : 'fp-loss'}`}>
              {wf?.status === 'ready' ? formatWholeDollar(wf.rolling.oosSim.kpis.netProfit) : 'داده کم'}
            </div>
            <div className="text-[10.5px] fp-muted">
              {wf?.status === 'ready'
                ? `${wf.rolling.profitableSteps} از ${wf.rolling.totalSteps} گام مثبت | Anchored: ${formatWholeDollar(wf.anchored.oosSim.kpis.netProfit)}`
                : wf?.reasonFa ?? 'بازه کوتاه'}
            </div>
          </div>

          {/* کارت ۲ */}
          <div
            role="button"
            tabIndex={0}
            data-active={activePillar === 'cpcv'}
            onClick={() => setActivePillar('cpcv')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setActivePillar('cpcv');
            }}
            className={`fp-card p-3 cursor-pointer border transition-all text-right space-y-1.5 ${
              activePillar === 'cpcv' ? 'border-teal-400 ring-1 ring-teal-400/50' : 'border-transparent hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[12px] font-bold fp-text">۲. ریسک شانسی بودن (PBO)</span>
              <div className="flex items-center gap-1.5">
                <span className={`w-2.5 h-2.5 rounded-full ${cpcvStatus === 'ok' ? 'bg-emerald-400' : cpcvStatus === 'warn' ? 'bg-amber-400' : 'bg-rose-400'}`} />
                <ValidationInfoTrigger topicId="cpcv_pbo" onOpen={setHelpTopic} />
              </div>
            </div>
            <div className="flex items-center justify-between gap-1">
              <span dir="ltr" className={`text-[15px] font-extrabold fp-num ${cpcv ? PBO_BADGES[cpcv.pboVerdict].cls : 'fp-muted'}`}>
                {cpcv?.status === 'ready' ? `${cpcv.pboPct}٪` : '—'}
              </span>
              {cpcv?.status === 'ready' && (
                <span className={`text-[10.5px] font-bold ${PBO_BADGES[cpcv.pboVerdict].cls}`}>
                  {PBO_BADGES[cpcv.pboVerdict].label}
                </span>
              )}
            </div>
            <div className="text-[10.5px] fp-muted">
              {cpcv?.status === 'ready'
                ? `${cpcv.profitablePaths} از ${cpcv.totalPaths} مسیر کل سال سودده (${cpcv.totalSplits} اسپلیت)`
                : cpcv?.reasonFa ?? '—'}
            </div>
          </div>

          {/* کارت ۳ */}
          <div
            role="button"
            tabIndex={0}
            data-active={activePillar === 'mc'}
            onClick={() => setActivePillar('mc')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setActivePillar('mc');
            }}
            className={`fp-card p-3 cursor-pointer border transition-all text-right space-y-1.5 ${
              activePillar === 'mc' ? 'border-teal-400 ring-1 ring-teal-400/50' : 'border-transparent hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[12px] font-bold fp-text">۳. بدترین بدشانسی و لات امن</span>
              <div className="flex items-center gap-1.5">
                <span className={`w-2.5 h-2.5 rounded-full ${mcStatus === 'ok' ? 'bg-emerald-400' : mcStatus === 'warn' ? 'bg-amber-400' : 'bg-rose-400'}`} />
                <ValidationInfoTrigger topicId="monte_carlo_safe_lot" onOpen={setHelpTopic} />
              </div>
            </div>
            <div dir="ltr" className={`text-[15px] font-extrabold fp-num ${mc && mc.p95DdPct <= maxAllowedDdPct ? 'fp-profit' : 'fp-warn'}`}>
              {mc?.status === 'ready' ? `${mc.p95DdPct}٪ (${formatWholeDollar(mc.p95DdMoney)})` : '—'}
            </div>
            <div className="text-[10.5px] fp-muted">
              {mc?.status === 'ready'
                ? `ریسک رد سقف ضرر: ${mc.riskOfRuinPct}٪ در ${mc.iterations} سناریو`
                : 'معاملهٔ بسته‌شدهٔ OOS کافی نیست'}
            </div>
          </div>

          {/* کارت ۴ */}
          <div
            role="button"
            tabIndex={0}
            data-active={activePillar === 'regime'}
            onClick={() => setActivePillar('regime')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setActivePillar('regime');
            }}
            className={`fp-card p-3 cursor-pointer border transition-all text-right space-y-1.5 ${
              activePillar === 'regime' ? 'border-teal-400 ring-1 ring-teal-400/50' : 'border-transparent hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[12px] font-bold fp-text">۴. وضعیت در روند و رنج</span>
              <div className="flex items-center gap-1.5">
                <span className={`w-2.5 h-2.5 rounded-full ${regimeStatus === 'ok' ? 'bg-emerald-400' : regimeStatus === 'warn' ? 'bg-amber-400' : 'bg-rose-400'}`} />
                <ValidationInfoTrigger topicId="market_regimes" onOpen={setHelpTopic} />
              </div>
            </div>
            <div className={`text-[14px] font-extrabold ${regimeStatus === 'ok' ? 'fp-profit' : regimeStatus === 'warn' ? 'fp-warn' : 'fp-loss'}`}>
              {regimes?.verdict === 'all_weather'
                ? 'چهارفصل و مقاوم'
                : regimes?.verdict === 'regime_vulnerable'
                ? 'حساس به رنج یا رژیم'
                : 'نمونه کم'}
            </div>
            <div className="text-[10.5px] fp-muted truncate">
              {regimes?.weakRegimeLabels.length
                ? `نقطه‌ضعف: ${regimes.weakRegimeLabels.join('، ')}`
                : regimes?.summaryFa ?? '—'}
            </div>
          </div>
        </div>
      )}

      {/* ۴. پنل جزئیات واحد در پایین (فقط مربوط به کارت انتخاب‌شده) */}
      {hasResult && activePillar === 'wf' && wf && (
        <div className="space-y-4">
          <div className="fp-card p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="fp-muted font-bold">نمایش سری زمانی:</span>
              {(['rolling', 'anchored'] as const).map((sk) => (
                <button
                  key={sk}
                  type="button"
                  data-active={config.activeWfSeries === sk}
                  onClick={() => patchConfig({ activeWfSeries: sk })}
                  className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer border"
                >
                  {sk === 'rolling' ? 'Rolling OOS (تطبیقی)' : 'Anchored OOS (تجمعی)'}
                </button>
              ))}
              <ValidationInfoTrigger topicId="anchored_oos" onOpen={setHelpTopic} />
              <ValidationInfoTrigger topicId="baseline" onOpen={setHelpTopic} />
            </div>
            <div className="flex flex-wrap gap-3 text-[11px] fp-muted">
              {wf.summaryLinesFa.map((line, i) => (
                <span key={i}>• {line}</span>
              ))}
            </div>
          </div>

          {wfComparison.length > 0 && (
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

          {/* جدول نواحی و زیرزنجیره‌های پایدار */}
          <div className="fp-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-bold fp-accent">
                نواحی و زیرزنجیره‌های پایدار در آزمون آینده ({stabilityRows.length})
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCheckedZones(new Set(stableZoneKeys))}
                  className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer border"
                >
                  انتخاب فقط پایدارها ({stableZoneKeys.length})
                </button>
                {onSendZonesToSmartAnalyzer && (
                  <button
                    type="button"
                    disabled={checkedZones.size === 0}
                    onClick={() =>
                      onSendZonesToSmartAnalyzer({
                        zoneKeys: Array.from(checkedZones),
                        grouping: config.grouping,
                        sourceLabel: 'نواحی منتخب چکاپ ۴گانه',
                      })
                    }
                    className="fp-btn-secondary px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer border disabled:opacity-45"
                  >
                    ارسال به تحلیلگر ({checkedZones.size})
                  </button>
                )}
                <button
                  type="button"
                  disabled={checkedZones.size === 0}
                  onClick={applySelectedRowsToBasket}
                  className="fp-btn-primary px-3 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer disabled:opacity-45"
                >
                  + اعمال با بهترین SL/TP اختصاصی هر ردیف ({checkedZones.size})
                </button>
              </div>
            </div>

            {sortedStabilityRows.length === 0 ? (
              <div className="text-[12px] fp-muted py-4 text-center">
                در پنجره‌های آموزشی هیچ ناحیه یا زیرزنجیرهٔ واجد شرایط انتخاب نشد.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[11.5px] border-collapse">
                  <thead>
                    <tr className="border-b border-slate-700/60 fp-muted text-right">
                      <th className="py-1.5 px-2">انتخاب</th>
                      <th className="py-1.5 px-2 cursor-pointer" onClick={() => stabilitySort.toggleSort('zoneKey')}>
                        ناحیه / زیرزنجیره {stabilitySort.arrow('zoneKey')}
                      </th>
                      <th className="py-1.5 px-2">بهترین استاپ و خروج پیشنهادی</th>
                      <th className="py-1.5 px-2 cursor-pointer" onClick={() => stabilitySort.toggleSort('selectedPct')}>
                        تکرار انتخاب {stabilitySort.arrow('selectedPct')}
                      </th>
                      <th className="py-1.5 px-2 cursor-pointer" onClick={() => stabilitySort.toggleSort('oosWinSlicesPct')}>
                        گام مثبت OOS {stabilitySort.arrow('oosWinSlicesPct')}
                      </th>
                      <th className="py-1.5 px-2 cursor-pointer" onClick={() => stabilitySort.toggleSort('oosTrades')}>
                        معامله {stabilitySort.arrow('oosTrades')}
                      </th>
                      <th className="py-1.5 px-2 cursor-pointer" onClick={() => stabilitySort.toggleSort('oosWinRate')}>
                        WR {stabilitySort.arrow('oosWinRate')}
                      </th>
                      <th className="py-1.5 px-2 cursor-pointer" onClick={() => stabilitySort.toggleSort('oosProfitFactor')}>
                        PF {stabilitySort.arrow('oosProfitFactor')}
                      </th>
                      <th className="py-1.5 px-2 cursor-pointer" onClick={() => stabilitySort.toggleSort('oosNetMoney')}>
                        سود OOS {stabilitySort.arrow('oosNetMoney')}
                      </th>
                      <th className="py-1.5 px-2">
                        <span className="inline-flex items-center gap-1">
                          <span>روند ماه‌به‌ماه</span>
                          <ValidationInfoTrigger topicId="monthly_trend" onOpen={setHelpTopic} />
                        </span>
                      </th>
                      <th className="py-1.5 px-2 cursor-pointer" onClick={() => stabilitySort.toggleSort('status')}>
                        وضعیت {stabilitySort.arrow('status')}
                      </th>
                      <th className="py-1.5 px-2">اقدامات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedStabilityRows.map((row) => {
                      const badge = STABLE_BADGES[row.status] ?? STABLE_BADGES.unstable;
                      return (
                        <tr key={row.zoneKey} className="border-b border-slate-800/60 hover:bg-white/[0.02]">
                          <td className="py-1.5 px-2">
                            <input
                              type="checkbox"
                              checked={checkedZones.has(row.zoneKey)}
                              onChange={() => toggleZone(row.zoneKey)}
                            />
                          </td>
                          <td className="py-1.5 px-2 font-bold">
                            <div className="flex flex-wrap items-center gap-1">
                              <span>{row.displayLabelFa || row.zoneKey}</span>
                              {row.requiredMotif && (
                                <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[9.5px]">
                                  زیرزنجیره
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-1.5 px-2 text-[10.5px]">
                            <span className="fp-cyan font-bold">
                              {row.recommendedSlMode ? SL_MODE_LABELS[row.recommendedSlMode] : SL_MODE_LABELS[market.slMode]}
                            </span>
                            <span className="fp-muted"> · {exitModelTitleFa(row.recommendedExitModel ?? market.exitModel)}</span>
                          </td>
                          <td dir="ltr" className="py-1.5 px-2 fp-num">{r1(row.selectedPct)}%</td>
                          <td dir="ltr" className="py-1.5 px-2 fp-num">{r1(row.oosWinSlicesPct)}%</td>
                          <td dir="ltr" className="py-1.5 px-2 fp-num">{row.oosTrades}</td>
                          <td dir="ltr" className="py-1.5 px-2 fp-num">{r1(row.oosWinRate)}%</td>
                          <td dir="ltr" className="py-1.5 px-2 fp-num">
                            {Number.isFinite(row.oosProfitFactor) ? row.oosProfitFactor.toFixed(2) : '∞'}
                          </td>
                          <td dir="ltr" className={`py-1.5 px-2 font-bold fp-num ${row.oosNetMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}>
                            {formatWholeDollar(row.oosNetMoney)}
                          </td>
                          <td className="py-1.5 px-2">
                            <div className="flex items-center gap-0.5" title={`حداکثر رکود: ${row.maxStagnationDays} روز | ماه‌های مثبت: ${row.profitableMonths}/${row.activeMonths}`}>
                              {row.monthlyCells.map((mcCell, idx) => (
                                <span
                                  key={idx}
                                  title={`${mcCell.monthKey}: ${formatWholeDollar(mcCell.netMoney, { signed: true })} (${mcCell.trades})`}
                                  className={`inline-block w-2 h-3 rounded-sm ${
                                    mcCell.trades === 0
                                      ? 'bg-slate-700/50'
                                      : mcCell.netMoney >= 0
                                      ? 'bg-emerald-500'
                                      : 'bg-rose-500'
                                  }`}
                                />
                              ))}
                            </div>
                          </td>
                          <td className={`py-1.5 px-2 font-bold ${badge.cls}`}>{badge.label}</td>
                          <td className="py-1.5 px-2">
                            <div className="flex items-center gap-1.5">
                              {onPreviewTradesOnChart && row.oosTrades > 0 && (
                                <button
                                  type="button"
                                  title="ورق‌زدن معاملات روی چارت"
                                  onClick={() => previewRowTrades(row)}
                                  className="fp-btn-secondary px-2 py-0.5 rounded text-[10.5px] cursor-pointer border inline-flex items-center gap-1"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>👁️ روی چارت</span>
                                </button>
                              )}
                              <button
                                type="button"
                                title="کالبدشکافی کامل گره"
                                onClick={() =>
                                  setInspectedTarget({
                                    zoneKey: row.baseZoneKey || row.zoneKey,
                                    grouping: row.grouping ?? config.grouping,
                                    slMode: row.recommendedSlMode ?? market.slMode,
                                    exitModel: row.recommendedExitModel ?? market.exitModel,
                                  })
                                }
                                className="fp-btn-secondary px-2 py-0.5 rounded text-[10.5px] cursor-pointer border inline-flex items-center gap-1"
                              >
                                <Search className="w-3 h-3" />
                                <span>🔍 کالبدشکافی</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {hasResult && activePillar === 'cpcv' && cpcv && (
        <div className="space-y-4">
          <div className="fp-card p-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold fp-accent">جزئیات CPCV و ریسک شانسی بودن (PBO)</span>
              <ValidationInfoTrigger topicId="purged_kfold" onOpen={setHelpTopic} />
              <ValidationInfoTrigger topicId="purge_embargo" onOpen={setHelpTopic} />
            </div>
            <div className="flex flex-wrap gap-3 fp-muted">
              {cpcv.summaryLinesFa.map((line, i) => (
                <span key={i}>• {line}</span>
              ))}
            </div>
          </div>

          {cpcv.paths.length > 0 && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                {cpcv.paths.map((p) => (
                  <div key={p.pathIndex} className="fp-card p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-bold fp-text">{p.label}</span>
                      <span dir="ltr" className={`text-[12.5px] font-extrabold fp-num ${p.sim.kpis.netProfit >= 0 ? 'fp-profit' : 'fp-loss'}`}>
                        {formatWholeDollar(p.sim.kpis.netProfit)}
                      </span>
                    </div>
                    <div className="text-[10.5px] fp-muted flex justify-between">
                      <span>معامله: {p.sim.kpis.totalTrades}</span>
                      <span dir="ltr" className="fp-num">WR: {p.sim.kpis.winRate}%</span>
                    </div>
                    <div className="text-[10.5px] fp-muted flex justify-between">
                      <span dir="ltr" className="fp-num">PF: {p.sim.kpis.profitFactor.toFixed(2)}</span>
                      <span dir="ltr" className="fp-num">DD: {p.sim.kpis.maxDdPct}%</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="fp-card p-3">
                <EquityCurveCanvas
                  curve={cpcvComparison[0].points}
                  showDrawdown={false}
                  startingBalance={moneyCfg.startingBalance}
                  comparisonSeries={cpcvComparison}
                  themeId={themeId}
                />
              </div>
            </>
          )}

          {cpcv.splits.length > 0 && (
            <div className="fp-card p-4 overflow-x-auto">
              <h3 className="text-[12.5px] font-bold fp-accent mb-2">
                کارنامهٔ تک‌تک اسپلیت‌های ترکیبی ({cpcv.splits.length})
              </h3>
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="border-b border-slate-700/60 fp-muted text-right">
                    <th className="py-1 px-2">قطعات تست</th>
                    <th className="py-1 px-2">حذف ضدنشت</th>
                    <th className="py-1 px-2">معامله OOS</th>
                    <th className="py-1 px-2">سود OOS</th>
                    <th className="py-1 px-2">میانهٔ کاندیداها</th>
                    <th className="py-1 px-2">نتیجه</th>
                  </tr>
                </thead>
                <tbody>
                  {cpcv.splits.map((sp) => (
                    <tr key={sp.label} className="border-b border-slate-800/60">
                      <td dir="ltr" className="py-1 px-2 fp-num font-bold">{sp.label}</td>
                      <td dir="ltr" className="py-1 px-2 fp-num fp-muted">{sp.purgedCount}</td>
                      <td dir="ltr" className="py-1 px-2 fp-num">{sp.strategy.trades}</td>
                      <td dir="ltr" className={`py-1 px-2 font-bold fp-num ${sp.strategy.netMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}>
                        {formatWholeDollar(sp.strategy.netMoney)}
                      </td>
                      <td dir="ltr" className="py-1 px-2 fp-num fp-muted">
                        {formatWholeDollar(sp.oosMedianCandidateNet)}
                      </td>
                      <td className={`py-1 px-2 font-bold ${sp.isOverfitSplit ? 'fp-loss' : 'fp-profit'}`}>
                        {sp.isOverfitSplit ? 'افت OOS' : 'تایید'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {hasResult && activePillar === 'mc' && mc && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="fp-card p-3 space-y-1">
              <div className="text-[11px] fp-muted">افت سرمایهٔ میانه (۵۰٪)</div>
              <div dir="ltr" className="text-[14px] font-bold fp-num">
                {mc.p50DdPct}٪ ({formatWholeDollar(mc.p50DdMoney)})
              </div>
            </div>
            <div className="fp-card p-3 space-y-1">
              <div className="text-[11px] fp-muted">افت بدبینانهٔ ۹۵٪ (بدشانسی شدید)</div>
              <div dir="ltr" className={`text-[14px] font-bold fp-num ${mc.p95DdPct <= maxAllowedDdPct ? 'fp-profit' : 'fp-loss'}`}>
                {mc.p95DdPct}٪ ({formatWholeDollar(mc.p95DdMoney)})
              </div>
            </div>
            <div className="fp-card p-3 space-y-1">
              <div className="text-[11px] fp-muted">بدترین ۱٪ (۹۹٪ سناریوها)</div>
              <div dir="ltr" className="text-[14px] font-bold fp-num fp-warn">
                {mc.p99DdPct}٪ ({formatWholeDollar(mc.p99DdMoney)})
              </div>
            </div>
            <div className="fp-card p-3 space-y-1">
              <div className="text-[11px] fp-muted">سود میانه پس از اسلیپیج</div>
              <div dir="ltr" className={`text-[14px] font-bold fp-num ${mc.p50NetMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}>
                {formatWholeDollar(mc.p50NetMoney)}
              </div>
            </div>
          </div>

          {mcComparison.length > 0 && (
            <div className="fp-card p-3 space-y-2">
              <div className="text-[12px] font-bold fp-accent">
                ۵ مسیر نمونه از ۱۰۰۰ شبیه‌سازی مونت‌کارلو (بلوک‌های هفتگی + لغزش + جاافتادن معامله)
              </div>
              <EquityCurveCanvas
                curve={mcComparison[0].points}
                showDrawdown={false}
                startingBalance={moneyCfg.startingBalance}
                comparisonSeries={mcComparison}
                themeId={themeId}
              />
              <div className="flex flex-wrap gap-4 pt-1 text-[11px] fp-muted">
                {mcComparison.map((s) => (
                  <span key={s.label} className="flex items-center gap-1.5">
                    <span className="inline-block w-3.5 h-0.5 rounded" style={{ backgroundColor: s.color }} />
                    <span>{s.label}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {hasResult && activePillar === 'regime' && regimes && (
        <div className="space-y-4">
          <div className="fp-card p-3 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span>{regimes.summaryFa}</span>
            {!regimes.hasEntryContext && (
              <span className="fp-warn text-[11px]">
                ⚠️ معاملات فعلی فاقد برچسب زمینهٔ ورود زنده هستند؛ از چارت یا بک‌تست جدید داده بگیرید.
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <RegimeTableCard title="روند و رنج H1" rows={regimes.directionRegimes} />
            <RegimeTableCard title="سطح نوسان (۱۰۰٪ علیّتی)" rows={regimes.volatilityRegimes} />
            <RegimeTableCard title="هم‌جهتی با موج" rows={regimes.alignmentRegimes} />
          </div>
        </div>
      )}

      {inspectedTarget && (
        <NodeInspectorModal
          zoneKey={inspectedTarget.zoneKey}
          grouping={inspectedTarget.grouping}
          initialSlMode={inspectedTarget.slMode}
          initialExitModel={inspectedTarget.exitModel}
          pool={pool}
          moneyCfg={moneyCfg}
          minTimeMs={minTimeMs}
          maxTimeMs={maxTimeMs}
          excludeH4Plus={excludeH4Plus}
          onClose={() => setInspectedTarget(null)}
        />
      )}
    </div>
  );
};

const RegimeTableCard: React.FC<{ title: string; rows: RegimeBucketRow[] }> = ({ title, rows }) => (
  <div className="fp-card p-3 space-y-2 overflow-x-auto">
    <h4 className="text-[12px] font-bold fp-accent">{title}</h4>
    <table className="w-full text-[11px] border-collapse">
      <thead>
        <tr className="border-b border-slate-700/60 fp-muted text-right">
          <th className="py-1 px-1.5">رژیم</th>
          <th className="py-1 px-1.5">تعداد</th>
          <th className="py-1 px-1.5">WR</th>
          <th className="py-1 px-1.5">PF</th>
          <th className="py-1 px-1.5">سود</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-b border-slate-800/60">
            <td className="py-1 px-1.5 font-bold">
              <span>{r.labelFa}</span>
              {r.lowSample && <span className="mr-1 text-[9.5px] fp-warn">⚠️ نمونه کم</span>}
            </td>
            <td dir="ltr" className="py-1 px-1.5 fp-num">{r.trades}</td>
            <td dir="ltr" className="py-1 px-1.5 fp-num">{r.winRate}%</td>
            <td dir="ltr" className="py-1 px-1.5 fp-num">{r.profitFactor.toFixed(2)}</td>
            <td dir="ltr" className={`py-1 px-1.5 font-bold fp-num ${r.isWeak ? 'fp-loss' : r.netMoney >= 0 ? 'fp-profit' : 'fp-warn'}`}>
              {formatWholeDollar(r.netMoney)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
