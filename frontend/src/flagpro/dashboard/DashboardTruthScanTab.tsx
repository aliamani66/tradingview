import React, { useRef, useState } from 'react';
import { Eye, Link2, Loader2, Search, Sparkles } from 'lucide-react';
import { ExitStrategyModel, SimulatedTradeSetup, StopLossMode, ZoneFilterRule } from '../types';
import { tradeMatchesZoneFilter } from '../engine/zoneLock';
import { mineRecurringSubChains, RecurringSubChainHit } from '../engine/subChainMotifEngine';
import { DashboardMoneyConfig } from './analyticsEngine';
import { DashboardLoadingOverlay, useDashboardBusy } from './DashboardLoadingOverlay';
import { runTruthScanWorkerTask, ValidationTaskCancelledError } from './validationWorkerClient';
import { runAnalyticsApi, type RunOverviewParams } from './runAnalyticsApi';
import type { TruthScanWorkerResult } from './validation.worker';
import { formatWholeDollar } from './dashboardFormat';
import { EXIT_MODEL_SHORT_LABELS, NodeGroupingMode } from './nodeTypeTable';
import { NodeInspectorModal } from './NodeInspectorModal';
import { discoverContextualSetups, SetupDiscoveryResult } from './setupDiscoveryEngine';
import { useTableSort } from './tableSort';
import {
  FullTruthAuditResult,
  runFullTruthAudit,
  SurvivorZoneRow,
} from './truthAuditEngine';
import { ValidationHelpModal, ValidationHelpTopicId, ValidationInfoTrigger } from './ValidationHelpModal';

const SL_MODE_LABELS: Record<StopLossMode, string> = {
  fixed_pips: 'پیپ ثابت',
  atr_buffer: 'ATR + بافر',
  pure_atr: 'ATR خالص',
  box_percent: 'درصد باکس',
};

function survivorRowId(r: SurvivorZoneRow): string {
  return `${r.zoneKey}|${r.grouping}|${r.slMode}|${r.exitModel}|${r.baseFilter}`;
}

function survivorSortValue(r: SurvivorZoneRow, key: string): number | string {
  switch (key) {
    case 'zoneKey':
      return r.zoneKey;
    case 'slMode':
      return `${r.slMode}_${r.exitModel}`;
    case 'h1MeanR':
      return r.h1MeanR;
    case 'h2MeanR':
      return r.h2MeanR;
    case 'positiveQuarters':
      return r.positiveQuarters;
    case 'profitableMonths':
      return r.profitableMonths;
    case 'ciLow':
      return Number.isFinite(r.ci95[0]) ? r.ci95[0] : -999;
    case 'netMoney':
    default:
      return r.netMoney;
  }
}

export interface DashboardTruthScanTabProps {
  pool: SimulatedTradeSetup[];
  minTimeMs?: number;
  maxTimeMs?: number;
  moneyCfg: DashboardMoneyConfig;
  excludeH4Plus: boolean;
  cachedTruthAudit?: FullTruthAuditResult | null;
  onSaveTruthAudit?: (result: FullTruthAuditResult) => void;
  cachedSubChains?: RecurringSubChainHit[] | null;
  onSaveSubChains?: (hits: RecurringSubChainHit[]) => void;
  cachedDiscovery?: SetupDiscoveryResult | null;
  onSaveDiscovery?: (result: SetupDiscoveryResult) => void;
  onApplyTruthBasketRules: (rules: ZoneFilterRule[]) => void;
  onAddRuleToBasket: (rule: ZoneFilterRule) => void;
  onAddRulesToBasket?: (rules: ZoneFilterRule[]) => void;
  onPreviewTradesOnChart: (
    tradeIds: string[],
    sourceLabel?: string,
    slMode?: StopLossMode,
    exitModel?: ExitStrategyModel
  ) => void;
  remoteRunId?: string | null;
  remoteCommonParams?: RunOverviewParams | null;
}

/**
 * Standalone forensic hub: 36-model truth audit, recurring sub-chain miner,
 * and contextual setup discovery, with chart preview (`👁️`) and one-click basket insertion.
 */
export const DashboardTruthScanTab: React.FC<DashboardTruthScanTabProps> = ({
  pool,
  minTimeMs,
  maxTimeMs,
  moneyCfg,
  excludeH4Plus,
  cachedTruthAudit,
  onSaveTruthAudit,
  cachedSubChains,
  onSaveSubChains,
  cachedDiscovery,
  onSaveDiscovery,
  onApplyTruthBasketRules,
  onAddRuleToBasket,
  onAddRulesToBasket,
  onPreviewTradesOnChart,
  remoteRunId = null,
  remoteCommonParams = null,
}) => {
  const [helpTopic, setHelpTopic] = useState<ValidationHelpTopicId | null>(null);
  const [truthAudit, setTruthAudit] = useState<FullTruthAuditResult | null>(
    () => cachedTruthAudit ?? null
  );
  const [isTruthScanning, setIsTruthScanning] = useState(false);
  const [checkedSurvivors, setCheckedSurvivors] = useState<Set<string>>(() => {
    const first = cachedTruthAudit?.matrix.survivors[0];
    return first ? new Set([survivorRowId(first)]) : new Set();
  });
  const [subChains, setSubChains] = useState<RecurringSubChainHit[] | null>(
    () => cachedSubChains ?? null
  );
  const [checkedSubChains, setCheckedSubChains] = useState<Set<string>>(() =>
    cachedSubChains && cachedSubChains.length > 0
      ? new Set(cachedSubChains.map((h) => h.id))
      : new Set()
  );
  const [isMiningSubChains, setIsMiningSubChains] = useState(false);
  const [discoveryRes, setDiscoveryRes] = useState<SetupDiscoveryResult | null>(
    () => cachedDiscovery ?? null
  );
  const [isDiscovering, setIsDiscovering] = useState(false);
  const busy = useDashboardBusy();
  const taskSeqRef = useRef(0);
  const [inspectedTarget, setInspectedTarget] = useState<{
    zoneKey: string;
    grouping: NodeGroupingMode;
    slMode: StopLossMode;
    exitModel: ExitStrategyModel;
  } | null>(null);

  const {
    sortedRows: sortedSurvivors,
    toggleSort: toggleSurvivorSort,
    arrow: survivorArrow,
  } = useTableSort(truthAudit?.matrix.survivors ?? [], survivorSortValue, 'netMoney', true);

  const handleRunTruthScan = () => {
    if ((!remoteRunId && pool.length === 0) || isTruthScanning) return;
    const taskId = `truth_audit_${++taskSeqRef.current}`;
    let cancelFn: (() => void) | null = null;
    setIsTruthScanning(true);
    busy.beginBusy({
      id: taskId,
      titleFa: 'در حال اجرای اسکن حقیقت‌سنج آماری (۳۶ مدل استاپ و خروج)...',
      detailFa: 'محاسبهٔ ماتریس دو نیمهٔ سال، بوت‌استرپ ۹۵٪ هفتگی و ۴ گلوگاه اصلی...',
      onCancel: () => cancelFn?.(),
    });
    void (async () => {
      try {
        const out =
          remoteRunId && remoteCommonParams
            ? await runAnalyticsApi.runAndPollResearchJob<TruthScanWorkerResult>(
                remoteRunId,
                {
                  kind: 'truth_audit',
                  commonParams: { ...remoteCommonParams, moneyCfg, excludeH4Plus },
                },
                {
                  registerCancel: (fn) => {
                    cancelFn = fn;
                  },
                  onProgress: (pct, detailFa) => busy.updateBusy(taskId, { pct, detailFa }),
                }
              )
            : await runTruthScanWorkerTask(
                {
                  kind: 'truth_audit',
                  pool,
                  moneyCfg,
                  minTimeMs,
                  maxTimeMs,
                  excludeH4Plus,
                },
                {
                  registerCancel: (fn) => {
                    cancelFn = fn;
                  },
                  fallbackRun: () =>
                    runFullTruthAudit({
                      pool,
                      moneyCfg,
                      minTimeMs,
                      maxTimeMs,
                      excludeH4Plus,
                    }),
                }
              );
        if (out.kind === 'truth_audit') {
          setTruthAudit(out.result);
          setCheckedSurvivors(
            out.result.matrix.survivors.length > 0
              ? new Set(out.result.matrix.survivors.slice(0, 3).map(survivorRowId))
              : new Set()
          );
          onSaveTruthAudit?.(out.result);
        }
      } catch (err) {
        const cancelled =
          err instanceof ValidationTaskCancelledError ||
          (err instanceof Error && err.message === 'JOB_CANCELLED');
        if (!cancelled) throw err;
      } finally {
        busy.endBusy(taskId);
        setIsTruthScanning(false);
      }
    })();
  };

  const handleRunSubChainMiner = () => {
    if ((!remoteRunId && pool.length === 0) || isMiningSubChains) return;
    const taskId = `subchain_${++taskSeqRef.current}`;
    let cancelFn: (() => void) | null = null;
    setIsMiningSubChains(true);
    busy.beginBusy({
      id: taskId,
      titleFa: 'در حال کاوش زیرزنجیره‌های پرتکرار علّی و تودرتو...',
      detailFa: 'بررسی الگوهای ۲ و ۳ تکه‌ای روی ۳۶ حالت و فیلتر ضدشانس...',
      onCancel: () => cancelFn?.(),
    });
    void (async () => {
      try {
        const out =
          remoteRunId && remoteCommonParams
            ? await runAnalyticsApi.runAndPollResearchJob<TruthScanWorkerResult>(
                remoteRunId,
                {
                  kind: 'subchain_mine',
                  commonParams: { ...remoteCommonParams, moneyCfg, excludeH4Plus },
                },
                {
                  registerCancel: (fn) => {
                    cancelFn = fn;
                  },
                  onProgress: (pct, detailFa) => busy.updateBusy(taskId, { pct, detailFa }),
                }
              )
            : await runTruthScanWorkerTask(
                {
                  kind: 'subchain_mine',
                  pool,
                  moneyCfg,
                  minTimeMs,
                  maxTimeMs,
                },
                {
                  registerCancel: (fn) => {
                    cancelFn = fn;
                  },
                  fallbackRun: () =>
                    mineRecurringSubChains({
                      pool,
                      moneyCfg,
                      minTimeMs,
                      maxTimeMs,
                    }),
                }
              );
        if (out.kind === 'subchain_mine') {
          setSubChains(out.result);
          setCheckedSubChains(new Set(out.result.map((h) => h.id)));
          onSaveSubChains?.(out.result);
        }
      } catch (err) {
        const cancelled =
          err instanceof ValidationTaskCancelledError ||
          (err instanceof Error && err.message === 'JOB_CANCELLED');
        if (!cancelled) throw err;
      } finally {
        busy.endBusy(taskId);
        setIsMiningSubChains(false);
      }
    })();
  };

  const handleRunContextualDiscovery = () => {
    if ((!remoteRunId && pool.length === 0) || isDiscovering) return;
    const taskId = `discovery_${++taskSeqRef.current}`;
    let cancelFn: (() => void) | null = null;
    setIsDiscovering(true);
    busy.beginBusy({
      id: taskId,
      titleFa: 'در حال کشف ستاپ‌های ترکیبی زمینهٔ بازار...',
      detailFa: 'ارزیابی هم‌زمان جهت موج، خاستگاه تایم بالا و فضای باز تا مانع روبرو...',
      onCancel: () => cancelFn?.(),
    });
    void (async () => {
      try {
        const out =
          remoteRunId && remoteCommonParams
            ? await runAnalyticsApi.runAndPollResearchJob<TruthScanWorkerResult>(
                remoteRunId,
                {
                  kind: 'contextual_discovery',
                  commonParams: { ...remoteCommonParams, moneyCfg, excludeH4Plus },
                },
                {
                  registerCancel: (fn) => {
                    cancelFn = fn;
                  },
                  onProgress: (pct, detailFa) => busy.updateBusy(taskId, { pct, detailFa }),
                }
              )
            : await runTruthScanWorkerTask(
                {
                  kind: 'contextual_discovery',
                  pool,
                  moneyCfg,
                  minTimeMs,
                  maxTimeMs,
                  excludeH4Plus,
                },
                {
                  registerCancel: (fn) => {
                    cancelFn = fn;
                  },
                  fallbackRun: () =>
                    discoverContextualSetups({
                      pool,
                      moneyCfg,
                      minTimeMs,
                      maxTimeMs,
                      excludeH4Plus,
                    }),
                }
              );
        if (out.kind === 'contextual_discovery') {
          setDiscoveryRes(out.result);
          onSaveDiscovery?.(out.result);
        }
      } catch (err) {
        const cancelled =
          err instanceof ValidationTaskCancelledError ||
          (err instanceof Error && err.message === 'JOB_CANCELLED');
        if (!cancelled) throw err;
      } finally {
        busy.endBusy(taskId);
        setIsDiscovering(false);
      }
    })();
  };

  const toggleSurvivorCheck = (id: string) => {
    setCheckedSurvivors((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApplySurvivorsBasket = () => {
    if (!truthAudit) return;
    const picked = truthAudit.matrix.survivors.filter((r) => checkedSurvivors.has(survivorRowId(r)));
    if (picked.length === 0) return;
    const allHours = Array.from({ length: 24 }, (_, i) => i);
    const rules: ZoneFilterRule[] = picked.map((r, idx) => ({
      id: `truth-${idx}-${Date.now()}`,
      label: `${r.zoneKey} (${r.slMode} · ${EXIT_MODEL_SHORT_LABELS[r.exitModel]})`,
      allowedTfs:
        r.baseFilter === 'm5_m15_aligned_first_touch' ? ['M5', 'M15'] : ['M1', 'M5', 'M15', 'H1'],
      allowedHours: allHours,
      side: 'ALL',
      selectedZoneKeys: [r.zoneKey],
      grouping: r.grouping,
      slMode: r.slMode,
      exitModel: r.exitModel,
    }));
    onApplyTruthBasketRules(rules);
  };

  return (
    <div className="space-y-4">
      {!busy.hasProvider && <DashboardLoadingOverlay task={busy.standaloneTask} />}
      <ValidationHelpModal openTopic={helpTopic} onClose={() => setHelpTopic(null)} />

      {/* Section 1: 36-Model Truth Audit & Survivors */}
      <div className="space-y-3">
        <div className="fp-card p-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-bold fp-cyan flex items-center gap-1.5">
              <span>🔬 اسکن حقیقت‌سنج آماری (۳۶ مدل استاپ و خروج)</span>
              <ValidationInfoTrigger topicId="truth_verdict" onOpen={setHelpTopic} />
            </div>
            <div className="text-[11px] fp-muted">
              بررسی هم‌زمان پایداری دو نیمهٔ سال (H1 &amp; H2)، بازهٔ اطمینان ۹۵٪ هفتگی، آزمون ضدشانس و ۴ گلوگاه اصلی
            </div>
          </div>
          <button
            type="button"
            onClick={handleRunTruthScan}
            disabled={(!remoteRunId && pool.length === 0) || isTruthScanning}
            className="fp-btn-primary px-3 py-1.5 rounded-lg text-[12px] font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isTruthScanning ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Search className="w-3.5 h-3.5" />
            )}
            🔍 اجرای اسکن حقیقت‌سنج (۳۶ مدل استاپ/خروج + ضدشانس)
          </button>
        </div>

        {!truthAudit ? (
          <div className="fp-card p-4 text-[12px] fp-muted">
            برای بررسی صادقانهٔ کل بک‌تست روی هر ۳۶ ترکیب استاپ و خروج، دکمهٔ «اجرای اسکن حقیقت‌سنج» را بزنید.
          </div>
        ) : (
          <>
            <div
              className={`fp-card p-3.5 space-y-1.5 border-r-4 ${
                truthAudit.verdict === 'confirmed_edge'
                  ? 'border-emerald-500'
                  : truthAudit.verdict === 'marginal_regime_dependent'
                  ? 'border-amber-500'
                  : 'border-rose-500'
              }`}
            >
              <div
                className={`text-[13px] font-bold flex items-center gap-1.5 ${
                  truthAudit.verdict === 'confirmed_edge'
                    ? 'fp-profit'
                    : truthAudit.verdict === 'marginal_regime_dependent'
                    ? 'fp-warn'
                    : 'fp-loss'
                }`}
              >
                <span>
                  {truthAudit.verdict === 'confirmed_edge'
                    ? '✅ حکم نهایی: لبهٔ آماری تأییدشده'
                    : truthAudit.verdict === 'marginal_regime_dependent'
                    ? '⚠️ حکم نهایی: لبهٔ مرزی / وابسته به دوره'
                    : '⛔ حکم نهایی: بدون لبهٔ آماری قطعی'}
                </span>
                <ValidationInfoTrigger topicId="truth_verdict" onOpen={setHelpTopic} />
              </div>
              {truthAudit.verdictSummaryFa.map((line, idx) => (
                <div key={idx} className="text-[11.5px] fp-text">
                  • {line}
                </div>
              ))}
            </div>

            <div className="space-y-1.5">
              <div className="text-[11.5px] font-bold fp-text flex items-center gap-1.5 px-1">
                <span>۴ گلوگاه کلیدی عملکرد</span>
                <ValidationInfoTrigger topicId="truth_forensics" onOpen={setHelpTopic} />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5">
                <div className="fp-card p-3 space-y-1 text-[11px]">
                  <div className="font-bold fp-accent">۱) سودهای خفه‌شده در ریسک‌فری</div>
                  <div>
                    معاملات <bdi dir="ltr" className="fp-num">MFE ≥ 2R</bdi>:{' '}
                    <bdi dir="ltr" className="fp-num font-bold">
                      {truthAudit.forensics.mfeGiveback.reached2RCount}
                    </bdi>
                  </div>
                  <div>
                    بسته‌شده زیر <bdi dir="ltr" className="fp-num">+0.35R</bdi>:{' '}
                    <bdi dir="ltr" className="fp-num fp-warn font-bold">
                      {truthAudit.forensics.mfeGiveback.chokedToSmallCount} (
                      {truthAudit.forensics.mfeGiveback.chokedPct}%)
                    </bdi>
                  </div>
                  <div className="fp-muted">
                    استاپ‌شده پس از <bdi dir="ltr" className="fp-num">+0.5R</bdi>:{' '}
                    <bdi dir="ltr" className="fp-num">
                      {truthAudit.forensics.mfeGiveback.losersVisitedHalfRCount}
                    </bdi>
                  </div>
                </div>

                <div className="fp-card p-3 space-y-1 text-[11px]">
                  <div className="font-bold fp-accent">۲) تأثیر ورود مجدد بعد از استاپ</div>
                  <div>
                    ورود اول روز ({truthAudit.forensics.reEntryDecay.firstTouch.trades}):{' '}
                    <bdi dir="ltr" className="fp-num font-bold">
                      {truthAudit.forensics.reEntryDecay.firstTouch.meanR.toFixed(2)}R (
                      {truthAudit.forensics.reEntryDecay.firstTouch.winRate}%)
                    </bdi>
                  </div>
                  <div>
                    ورود مجدد پس از باخت ({truthAudit.forensics.reEntryDecay.reEntryAfterLoss.trades}):{' '}
                    <bdi dir="ltr" className="fp-num fp-loss font-bold">
                      {truthAudit.forensics.reEntryDecay.reEntryAfterLoss.meanR.toFixed(2)}R (
                      {truthAudit.forensics.reEntryDecay.reEntryAfterLoss.winRate}%)
                    </bdi>
                  </div>
                </div>

                <div className="fp-card p-3 space-y-1 text-[11px]">
                  <div className="font-bold fp-accent">۳) هم‌جهت در برابر خلاف جهت + تلهٔ مادر</div>
                  <div>
                    هم‌جهت ({truthAudit.forensics.alignmentAndParentTrap.aligned.trades}):{' '}
                    <bdi dir="ltr" className="fp-num font-bold">
                      {truthAudit.forensics.alignmentAndParentTrap.aligned.meanR.toFixed(2)}R
                    </bdi>{' '}
                    | خلاف ({truthAudit.forensics.alignmentAndParentTrap.counter.trades}):{' '}
                    <bdi dir="ltr" className="fp-num font-bold">
                      {truthAudit.forensics.alignmentAndParentTrap.counter.meanR.toFixed(2)}R
                    </bdi>
                  </div>
                  <div
                    className={
                      truthAudit.forensics.alignmentAndParentTrap.oldParentTrapWarning
                        ? 'fp-loss font-bold'
                        : 'fp-muted'
                    }
                  >
                    {truthAudit.forensics.alignmentAndParentTrap.trapDetailFa}
                  </div>
                </div>

                <div className="fp-card p-3 space-y-1 text-[11px]">
                  <div className="font-bold fp-accent">۴) آزمون ضدشانس (Permutation Null)</div>
                  <div>
                    ناحیهٔ مثبت در هر ۲ نیمه (واقعی):{' '}
                    <bdi dir="ltr" className="fp-num font-bold">
                      {truthAudit.permCheck.realBothHalvesCount}
                    </bdi>
                  </div>
                  <div>
                    میانگین تصادفی (شانسی):{' '}
                    <bdi dir="ltr" className="fp-num fp-warn font-bold">
                      {truthAudit.permCheck.nullMeanBothHalves.toFixed(2)}
                    </bdi>
                  </div>
                  <div className={truthAudit.permCheck.signalConfirmed ? 'fp-profit font-bold' : 'fp-warn'}>
                    {truthAudit.permCheck.signalConfirmed
                      ? '✓ برچسب نواحی معنی‌دار است'
                      : '⚠️ تفاوت با شانس قطعی نیست'}
                  </div>
                </div>
              </div>
            </div>

            <div className="fp-card p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[12.5px] font-bold fp-accent flex items-center gap-1.5">
                  <span>بازماندگان دو نیمهٔ سال در بین ۳۶ مدل ({truthAudit.matrix.survivors.length})</span>
                  <ValidationInfoTrigger topicId="truth_survivors" onOpen={setHelpTopic} />
                </h3>
                <button
                  type="button"
                  disabled={checkedSurvivors.size === 0}
                  onClick={handleApplySurvivorsBasket}
                  className="fp-btn-primary px-3 py-1 rounded-lg text-[11.5px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  ساخت سبد از بازماندگان انتخابی ({checkedSurvivors.size})
                </button>
              </div>

              {sortedSurvivors.length === 0 ? (
                <div className="text-[11.5px] fp-muted py-2">
                  هیچ ناحیه‌ای در هیچ‌یک از ۳۶ مدل نتوانست هم‌زمان در نیمهٔ اول و دوم سال مثبت بماند.
                </div>
              ) : (
                <div className="fp-table-wrap max-h-[420px] overflow-y-auto">
                  <table className="fp-table">
                    <thead>
                      <tr>
                        <th />
                        <th className="text-right cursor-pointer select-none" onClick={() => toggleSurvivorSort('zoneKey')}>
                          ناحیه{survivorArrow('zoneKey')}
                        </th>
                        <th className="text-center cursor-pointer select-none" onClick={() => toggleSurvivorSort('slMode')}>
                          استاپ و خروج برنده{survivorArrow('slMode')}
                        </th>
                        <th className="text-center">فیلتر پایه</th>
                        <th className="text-center cursor-pointer select-none" onClick={() => toggleSurvivorSort('h1MeanR')}>
                          H1{survivorArrow('h1MeanR')}
                        </th>
                        <th className="text-center cursor-pointer select-none" onClick={() => toggleSurvivorSort('h2MeanR')}>
                          H2{survivorArrow('h2MeanR')}
                        </th>
                        <th className="text-center cursor-pointer select-none" onClick={() => toggleSurvivorSort('positiveQuarters')}>
                          فصل مثبت{survivorArrow('positiveQuarters')}
                        </th>
                        <th className="text-center cursor-pointer select-none" onClick={() => toggleSurvivorSort('profitableMonths')}>
                          ماه‌های مثبت{survivorArrow('profitableMonths')}
                        </th>
                        <th className="text-center cursor-pointer select-none" onClick={() => toggleSurvivorSort('ciLow')}>
                          CI95{survivorArrow('ciLow')}
                        </th>
                        <th className="text-center cursor-pointer select-none" onClick={() => toggleSurvivorSort('netMoney')}>
                          سود کل{survivorArrow('netMoney')}
                        </th>
                        <th className="text-center">بازرس</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedSurvivors.map((r) => {
                        const rowId = survivorRowId(r);
                        return (
                          <tr key={rowId}>
                            <td className="text-center">
                              <input
                                type="checkbox"
                                checked={checkedSurvivors.has(rowId)}
                                onChange={() => toggleSurvivorCheck(rowId)}
                                className="cursor-pointer"
                              />
                            </td>
                            <td dir="ltr" className="text-right fp-num text-[10.5px] font-bold">
                              {r.zoneKey}
                            </td>
                            <td className="text-center text-[10.5px]">
                              {SL_MODE_LABELS[r.slMode]} · {EXIT_MODEL_SHORT_LABELS[r.exitModel]}
                            </td>
                            <td className="text-center text-[10.5px]">
                              {r.baseFilter === 'm5_m15_aligned_first_touch' ? 'هم‌جهت + ورود اول' : 'همه'}
                            </td>
                            <td dir="ltr" className="text-center fp-num fp-profit">
                              +{r.h1MeanR.toFixed(2)}R ({r.h1Trades})
                            </td>
                            <td dir="ltr" className="text-center fp-num fp-profit">
                              +{r.h2MeanR.toFixed(2)}R ({r.h2Trades})
                            </td>
                            <td dir="ltr" className="text-center fp-num">
                              {r.positiveQuarters}/4
                            </td>
                            <td dir="ltr" className="text-center fp-num">
                              {r.profitableMonths}/{r.activeMonths}
                            </td>
                            <td
                              dir="ltr"
                              className={`text-center fp-num font-bold ${
                                r.ci95[0] > 0 ? 'fp-profit' : 'fp-warn'
                              }`}
                            >
                              {Number.isFinite(r.ci95[0])
                                ? `[${r.ci95[0].toFixed(2)}, ${r.ci95[1].toFixed(2)}]`
                                : '—'}
                            </td>
                            <td
                              dir="ltr"
                              className={`text-center fp-num font-bold ${
                                r.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                              }`}
                            >
                              {formatWholeDollar(r.netMoney, { signed: true })}
                            </td>
                            <td className="text-center">
                              <button
                                type="button"
                                title={`کالبدشکافی کامل ${r.zoneKey}`}
                                onClick={() =>
                                  setInspectedTarget({
                                    zoneKey: r.zoneKey,
                                    grouping: r.grouping,
                                    slMode: r.slMode,
                                    exitModel: r.exitModel,
                                  })
                                }
                                className="fp-btn px-1.5 py-0.5 rounded text-[11px] cursor-pointer inline-flex items-center justify-center"
                              >
                                <Search className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Section 2: Recurring Sub-Chain Explorer */}
      <div className="fp-card p-3.5 space-y-2.5 border-r-2 border-violet-500/40">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[12.5px] font-bold fp-violet flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span>🔗 کاوشگر زیرزنجیره‌های مشترک علّی و تودرتو</span>
              <ValidationInfoTrigger topicId="truth_subchains" onOpen={setHelpTopic} />
            </div>
            <div className="text-[11px] fp-muted">
              یافتن الگوهای مشترک ۲ و ۳ تکه‌ای (تودرتو، تبار سواپ و لنگر IP) با سپر ضدشانس و بهترین استاپ/خروج هر زیرزنجیره
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {subChains && subChains.length > 0 && (
              <button
                type="button"
                disabled={checkedSubChains.size === 0}
                onClick={() => {
                  const selectedRules = subChains
                    .filter((h) => checkedSubChains.has(h.id))
                    .map((h) => h.rule);
                  if (selectedRules.length === 0) return;
                  if (onAddRulesToBasket) {
                    onAddRulesToBasket(selectedRules);
                  } else {
                    selectedRules.forEach(onAddRuleToBasket);
                  }
                }}
                className="fp-btn-primary px-3 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                + افزودن انتخابی‌ها به سبد و چارت ({checkedSubChains.size})
              </button>
            )}
            <button
              type="button"
              onClick={handleRunSubChainMiner}
              disabled={(!remoteRunId && pool.length === 0) || isMiningSubChains}
              className="fp-btn-secondary px-3 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer border flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isMiningSubChains ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Link2 className="w-3.5 h-3.5" />
              )}
              🔗 کشف زیرزنجیره‌های مشترک پایدار
            </button>
          </div>
        </div>

        {!subChains ? (
          <div className="text-[11.5px] fp-muted">
            برای کشف زیرزنجیره‌های طلایی مشترک با بهبود واقعی نسبت به تک‌گرهٔ خام، دکمهٔ بالا را بزنید.
          </div>
        ) : subChains.length === 0 ? (
          <div className="text-[11.5px] fp-muted">
            هیچ زیرزنجیرهٔ مشترکی نتوانست هم‌زمان در هر دو نیمهٔ سال با بوت‌استرپ مثبت و بهبود حداقل +0.15R نسبت به تک‌گره تأیید شود.
          </div>
        ) : (
          <div className="fp-table-wrap max-h-[420px] overflow-y-auto">
            <table className="fp-table">
              <thead>
                <tr>
                  <th className="text-center w-8">
                    <input
                      type="checkbox"
                      aria-label="انتخاب یا لغو انتخاب همه زیرزنجیره‌ها"
                      checked={subChains.length > 0 && subChains.every((h) => checkedSubChains.has(h.id))}
                      onChange={() => {
                        const allSelected = subChains.every((h) => checkedSubChains.has(h.id));
                        setCheckedSubChains(
                          allSelected ? new Set() : new Set(subChains.map((h) => h.id))
                        );
                      }}
                      className="cursor-pointer"
                    />
                  </th>
                  <th className="text-right">زیرزنجیره (به زبان ساده)</th>
                  <th className="text-center">بهترین SL / TP</th>
                  <th className="text-center">بهبود نسبت به تک‌گره</th>
                  <th className="text-center">H1 / H2</th>
                  <th className="text-center">وین‌ریت · PF</th>
                  <th className="text-center">سود خالص</th>
                  <th className="text-center">اقدام</th>
                </tr>
              </thead>
              <tbody>
                {subChains.map((h) => (
                  <tr key={h.id}>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        aria-label={`انتخاب ${h.labelFa}`}
                        checked={checkedSubChains.has(h.id)}
                        onChange={() =>
                          setCheckedSubChains((prev) => {
                            const next = new Set(prev);
                            if (next.has(h.id)) next.delete(h.id);
                            else next.add(h.id);
                            return next;
                          })
                        }
                        className="cursor-pointer"
                      />
                    </td>
                    <td className="text-right font-bold fp-text max-w-[300px]">
                      <div>{h.labelFa}</div>
                      <div dir="ltr" className="text-[10px] fp-muted fp-num font-normal">
                        CI95: [{h.ci95[0].toFixed(2)}, {h.ci95[1].toFixed(2)}] · واکنش +1R: {h.reactionPlus1RPct}%
                      </div>
                    </td>
                    <td className="text-center text-[10.5px]">
                      {SL_MODE_LABELS[h.bestSlMode]} · {EXIT_MODEL_SHORT_LABELS[h.bestExitModel]}
                    </td>
                    <td dir="ltr" className="text-center fp-num fp-profit font-bold text-[10.5px]">
                      +{h.upliftMeanR.toFixed(2)}R بهتر از تک‌گره
                    </td>
                    <td dir="ltr" className="text-center fp-num text-[10.5px]">
                      <span className="fp-profit">+{h.h1MeanR.toFixed(2)}R</span> ({h.h1Trades}) /{' '}
                      <span className="fp-profit">+{h.h2MeanR.toFixed(2)}R</span> ({h.h2Trades})
                    </td>
                    <td dir="ltr" className="text-center fp-num text-[10.5px]">
                      {h.winRate}% · PF {h.profitFactor}
                    </td>
                    <td
                      dir="ltr"
                      className={`text-center fp-num font-extrabold ${
                        h.netMoney >= 0 ? 'fp-profit' : 'fp-loss'
                      }`}
                    >
                      {formatWholeDollar(h.netMoney, { signed: true })}
                    </td>
                    <td className="text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onPreviewTradesOnChart(
                              h.matchedTradeIds,
                              h.labelFa,
                              h.bestSlMode,
                              h.bestExitModel
                            )
                          }
                          title="باز کردن معاملات این زیرزنجیره روی چارت با کلیدهای ◀ / ▶"
                          className="fp-btn-secondary px-2 py-1 rounded text-[10.5px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>👁️ دیدن روی چارت ({h.matchedTradeIds.length})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onAddRuleToBasket(h.rule)}
                          className="fp-btn-primary px-2 py-1 rounded text-[10.5px] font-bold cursor-pointer"
                        >
                          + افزودن به سبد و چارت
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Section 3: Contextual Setup Discovery (C-05) */}
      <div className="fp-card p-3.5 space-y-2.5 border-r-2 border-cyan-500/40">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[12.5px] font-bold fp-cyan flex items-center gap-1.5">
              <span>🧭 ستاپ‌های ترکیبی کشف‌شده از زمینهٔ ورود</span>
              <ValidationInfoTrigger topicId="truth_setup_discovery" onOpen={setHelpTopic} />
            </div>
            <div className="text-[11px] fp-muted">
              کشف خودکار ترکیب (گره + جهت موج H1/M15 + خاستگاه تایم بالا + فضای باز تا مانع روبرو) با شرط سوددهی در هر دو نیمهٔ سال
            </div>
          </div>
          <button
            type="button"
            onClick={handleRunContextualDiscovery}
            disabled={(!remoteRunId && pool.length === 0) || isDiscovering}
            className="fp-btn-secondary px-3 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer border flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isDiscovering ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            🧭 کشف ستاپ‌های تریدری (زمینهٔ بازار)
          </button>
        </div>

        {!discoveryRes ? (
          <div className="text-[11.5px] fp-muted">
            برای کشف ستاپ‌های خوانا بر اساس مانع روبرو و روند جاری، دکمهٔ بالا را بزنید.
          </div>
        ) : discoveryRes.status === 'missing_entry_context' ? (
          <div className="fp-card p-3 text-[11.5px] fp-warn font-bold">{discoveryRes.messageFa}</div>
        ) : discoveryRes.setups.length === 0 ? (
          <div className="text-[11.5px] fp-muted">
            هیچ ترکیب زمینه‌ای نتوانست هم‌زمان در نیمهٔ اول و دوم سال با حاشیهٔ اطمینان کافی سودده بماند.
          </div>
        ) : (
          <div className="space-y-2">
            {discoveryRes.setups.map((st) => {
              const serverIds = (st as { matchedTradeIds?: string[] }).matchedTradeIds;
              const matchedIds = serverIds
                ? serverIds
                : pool
                    .filter((t) => tradeMatchesZoneFilter(t, st.rule))
                    .map((t) => t.id);
              return (
                <div
                  key={st.id}
                  className="fp-card p-3 space-y-1.5 border border-emerald-500/25"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[12px] font-bold fp-text">{st.recipeFa}</div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={matchedIds.length === 0}
                        onClick={() =>
                          onPreviewTradesOnChart(matchedIds, st.recipeFa, st.slMode, st.exitModel)
                        }
                        className="fp-btn-secondary px-2 py-1 rounded-lg text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 disabled:opacity-45"
                      >
                        <Eye className="w-3 h-3" />
                        <span>👁️ دیدن روی چارت ({matchedIds.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onAddRuleToBasket(st.rule)}
                        className="fp-btn-primary px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer"
                      >
                        ➕ افزودن به سبد و چارت
                      </button>
                    </div>
                  </div>
                  <div className="text-[11px] fp-cyan">{st.comparisonFa}</div>
                  <div className="flex flex-wrap gap-3 text-[10.5px] fp-muted">
                    <span>
                      H1:{' '}
                      <bdi dir="ltr" className="fp-num fp-profit">
                        +{st.h1MeanR.toFixed(2)}R ({st.h1Trades})
                      </bdi>
                    </span>
                    <span>
                      H2:{' '}
                      <bdi dir="ltr" className="fp-num fp-profit">
                        +{st.h2MeanR.toFixed(2)}R ({st.h2Trades})
                      </bdi>
                    </span>
                    <span>
                      وین‌ریت: <bdi dir="ltr" className="fp-num">{st.winRate.toFixed(1)}%</bdi>
                    </span>
                    <span>
                      سود خالص:{' '}
                      <bdi
                        dir="ltr"
                        className={`fp-num font-bold ${st.netMoney >= 0 ? 'fp-profit' : 'fp-loss'}`}
                      >
                        {formatWholeDollar(st.netMoney, { signed: true })}
                      </bdi>
                    </span>
                    <span>
                      حداکثر رکود: <bdi dir="ltr" className="fp-num">{st.maxStagnationDays}d</bdi>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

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
          remoteRunId={remoteRunId}
          remoteCommonParams={remoteCommonParams}
          onClose={() => setInspectedTarget(null)}
        />
      )}
    </div>
  );
};
