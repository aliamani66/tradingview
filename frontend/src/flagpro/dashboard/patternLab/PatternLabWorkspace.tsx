import './patternLab.css';
import {SavedRuns} from './SavedRuns';
import {beginCheckpoints,identity,checkIdentity,patternLabApi,type LabRun} from './patternLabApi';
import {formatWholeDollar} from '../dashboardFormat';
import {formatPatternRuleFa} from './formatPatternRuleFa';
import {SL_MODE_LABELS_FA} from '../backtestAnalyzer';
import {EXIT_MODEL_SHORT_LABELS} from '../nodeTypeTable';
import {Download,Save,LockKeyhole,X,Upload} from 'lucide-react';
import { fetchFlagProSnapshotFromDb, subscribeFlagProSync } from '../../sync/flagProSyncBus';
import { buildOpportunityKey, isDuplicateOpportunityConflict } from '../../engine/patternEligibility';
import { SpreadPanel } from './SpreadPanel';
import { toRiskCapSpec } from './train';
import React, { useEffect, useRef, useState } from 'react';
import { TF_TOP_DOWN_ORDER, FLAGPRO_TF_LABELS, type ZoneFilterRule, type SavedDashboardScenario, type SimulatedTradeSetup } from '../../types';
import { buildZoneLockFromRules } from '../../ui/zoneLockSummary';
import type { LabSourceResult } from './source';
import { researchPlan, discoveryRows, inspectRule, replayRules, type ResearchInput, type ResearchResult } from './research';
import { runResearch } from './runResearch';
import { FamilyMatrix } from './FamilyMatrix';
import { PlateauGrid } from './PlateauGrid';
import { buildManualScenarioExport } from './exportBasket';
import { createResearchDraft, editResearchDraft, type ResearchDraftState } from './researchDraft';
import type { ForwardTradeInput } from './forward';
import type { DashboardMoneyConfig } from '../analyticsEngine';

import {
  copyMoneyConfigForPatternLab,
  createDefaultPatternLabConfig,
  loadPatternLabConfig,
  savePatternLabConfig,
} from './config';
import type { PatternLabCapUnit, ExposureStatus, PatternLabConfig, RunState } from './contracts';
import { RunPanel } from './RunPanel';
import { PatternTable } from './PatternTable';
import { SearchCounts } from './SearchCounts';
import { buildMaskedPreviewRows, PatternDetails } from './PatternDetails';
import { BasketPanel } from './BasketPanel';
import { FinalPanel } from './FinalPanel';
import { ForwardPanel } from './ForwardPanel';
import { buildResearchProfile, canonicalJson } from './profile';

import { buildSchedule } from './calendar';
import { evaluateFinalVault, type FinalVaultEvaluationResult } from './finalEvaluation';
import { freezeBasketVersion } from './freeze';
import { trackForwardDemo } from './forward';
import { buildReproducibleReportJson } from './report';

import { usePatternLab } from './usePatternLab';
import { runAnalyticsApi } from '../runAnalyticsApi';
import { recordVaultExposure } from './exposure';

export interface PatternLabLiveContext {
  sourceCheck?: LabSourceResult;
  sourceMarket: string;
  vaultEndMs: number;
  globalOverride: boolean;
  onExposure: () => void;
  onPreview: (ids: string[], label: string, sl?: import('../../types').StopLossMode, exit?: import('../../types').ExitStrategyModel) => void;
  saveScenario: (scenario: SavedDashboardScenario) => Promise<void>;
  readonly runId: string | null;
  readonly remoteRunId?: string | null;
  readonly runName: string;
  readonly symbol: string;
  readonly isRunSource: boolean;
  readonly minTimeMs: number;
  readonly maxTimeMs: number;
  readonly lockboxEnabled: boolean;
  readonly exposureStatus: ExposureStatus;
  readonly moneyCfg: DashboardMoneyConfig;
  readonly devTrades: SimulatedTradeSetup[];
  readonly readVaultTrades?: () => SimulatedTradeSetup[];
  readonly onNotify?: (msg: string) => void;
}

function fmtDateShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Interactive RTL workspace connecting F-10 modular engines directly to the active completed backtest source.
 * Strictly idle on mount (never runs automatically) and never mutates the active manual basket or chart.
 */
export const PatternLabWorkspace: React.FC<{ ctx: PatternLabLiveContext }> = ({ ctx }) => {
  const safeStorage = (() => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } })();

  const [config, setConfig] = useState<PatternLabConfig>(() =>
    safeStorage ? loadPatternLabConfig(safeStorage).config : createDefaultPatternLabConfig()
  );
  const [runState, setRunState] = useState<RunState>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [finalResult, setFinalResult] = useState<FinalVaultEvaluationResult | null>(null);
  const [selectedExecKey, setSelectedExecKey] = useState<string | null>(null);
  const [openRiskPctInput, setOpenRiskPctInput] = useState<string>(() =>
    config.risk.maxOpenRisk?.value ? String(config.risk.maxOpenRisk.value) : ''
  );
  const [ddPctInput, setDdPctInput] = useState<string>(() =>
    config.risk.maxEquityDrawdown?.value ? String(config.risk.maxEquityDrawdown.value) : ''
  );

  const [riskUnit,setRiskUnit] = useState<PatternLabCapUnit>(config.risk.maxOpenRisk?.unit ?? 'pct');
  const [ddUnit,setDdUnit] = useState<PatternLabCapUnit>(config.risk.maxEquityDrawdown?.unit ?? 'pct');
  const filtered = React.useMemo(() => ctx.devTrades.filter(t =>
    config.allowedTimeframes.includes(t.tf) && config.allowedDirections.includes(t.isBuy ? 'BUY' : 'SELL')),
    [ctx.devTrades,config.allowedTimeframes,config.allowedDirections]);
  const breakdown = React.useMemo(() => {
    const groups = new Map<string,{buy:number;sell:number}>();
    for (const trade of filtered) {
      const key = trade.nodeTypeKey || trade.conciseRole || 'نامشخص';
      const group = groups.get(key) ?? {buy:0,sell:0};
      if (trade.isBuy) group.buy++; else group.sell++;
      groups.set(key,group);
    }
    return [...groups].sort((a,b)=>(b[1].buy+b[1].sell)-(a[1].buy+a[1].sell));
  },[filtered]);
  const [storedMoney,setStoredMoney]=useState(false);
  const [pending,setPending]=useState<LabRun|null>(null);
  const [revision,setRevision]=useState(0);
  const [tab,setTab]=useState(0);
  const [steps,setSteps]=useState({done:0,total:0});
  const effectiveConfig=storedMoney ? config : {...config,money:copyMoneyConfigForPatternLab(ctx.moneyCfg)};
  const profile=buildResearchProfile(effectiveConfig);
  const cutoffMs = ctx.maxTimeMs + 1;
  const signature = JSON.stringify([ctx.runId, ctx.symbol, ctx.minTimeMs, cutoffMs, ctx.vaultEndMs, profile.signature]);
  const input: ResearchInput = {
    runId: ctx.runId ?? '', symbol: ctx.symbol, originMs: ctx.minTimeMs, cutoffMs,
    profile, rows: filtered
  };
  const session = usePatternLab<ResearchResult & { versionId: string; frozenAtMs: number }>();
  const controller = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState(0);
  const [watchVersion, setWatchVersion] = useState<string | null>(null);
  const [feedMessage, setFeedMessage] = useState('');
  const observed = useRef(new Map<string,{ row:SimulatedTradeSetup; origin:ForwardTradeInput['origin'] }>());
  const observedVersion = useRef<string | null>(null);
  const [demo, setDemo] = useState<ForwardTradeInput[]>([]);
  const [inspection, setInspection] = useState<ReturnType<typeof inspectRule> | null>(null);
  const [draft, setDraft] = useState<ResearchDraftState | null>(null);
  const [draftStats, setDraftStats] = useState<string>('');
  useEffect(() => {
    session.updateSignature(signature);
    setRunState('idle');
    setFinalResult(null);
    setErrorMsg(null);
    setSelectedExecKey(null);
    setDemo([]);
    return () => { controller.current?.abort(); controller.current = null; };
  }, [signature, session.updateSignature]);
  const activeSnap = runState === 'completed' && session.state.activeResultSignature === signature ? session.state.activeResult : null;
  const today = activeSnap?.today;
  const source = ctx.sourceCheck;
  const quality = source?.quality;
  const schedule = buildSchedule({ originMs: ctx.minTimeMs, researchEndMs: cutoffMs, profile });
  const isRemoteExec = Boolean(ctx.remoteRunId && ctx.devTrades.length === 0);
  const blocker = isRemoteExec
    ? (source && !source.canStart
        ? source.blockerMessageFa ?? 'بک‌تست تکمیل‌شده انتخاب کنید.'
        : quality?.duplicateIdCount || quality?.missingIdentityCount
        ? 'شناسهٔ تکراری یا ناقص در داده‌ها وجود دارد.'
        : !schedule.todayWindow
        ? 'سابقهٔ بخش پژوهش کوتاه‌تر از دورهٔ لازم است.'
        : null)
    : !source?.canStart
    ? source?.blockerMessageFa ?? 'بک‌تست تکمیل‌شده انتخاب کنید.'
    : !filtered.length
    ? 'فرصت پژوهشی وجود ندارد.'
    : quality?.duplicateIdCount || quality?.missingIdentityCount
    ? 'شناسهٔ تکراری یا ناقص در داده‌ها وجود دارد.'
    : !schedule.todayWindow
    ? 'سابقهٔ بخش پژوهش کوتاه‌تر از دورهٔ لازم است.'
    : null;
  const sourceCheck = { ok: !blocker, reason: blocker };
  const calendarSummary = schedule.steps.length + ' گام کامل ' + profile.stepMonths + ' ماهه';
  const hasValidRiskCaps = Boolean(profile.risk.maxOpenRisk && profile.risk.maxEquityDrawdown);
  const showError = (err: unknown) => setErrorMsg(err instanceof Error ? err.message : String(err));

  function openRun(row:LabRun) {
    if(controller.current || row.run_id!==ctx.runId) return;
    checkIdentity(row,{...input,profile:buildResearchProfile(row.config)});
    if(row.status==='completed' && (row.result.signature!==row.profile_signature ||
       row.result.previewOnly!==(row.result.today?.previewOnly??true) ||
       (!row.result.previewOnly && (!row.config.risk.maxOpenRisk || !row.config.risk.maxEquityDrawdown))))
      throw Error('نتیجه با تنظیمات پژوهش سازگار نیست.');
    setConfig(row.config);
    setStoredMoney(true);
    setRiskUnit(row.config.risk.maxOpenRisk?.unit??'pct');
    setDdUnit(row.config.risk.maxEquityDrawdown?.unit??'pct');
    setOpenRiskPctInput(String(row.config.risk.maxOpenRisk?.value??''));
    setDdPctInput(String(row.config.risk.maxEquityDrawdown?.value??''));
    setPending(row);
  }
  // Apply the stored filters and signature first. Only a user click sets pending.
  useEffect(()=>{
    if(!pending) return;
    setPending(null);
    if(pending.run_id!==ctx.runId || controller.current) return;
    if(blocker){setErrorMsg(blocker);return}
    if(pending.status!=='completed'){void handleStart(pending.id);return}
    session.beginJob(signature,pending.id);
    session.completeJob(pending.id,signature,{...pending.result,versionId:pending.id,frozenAtMs:pending.created_at_ms});
    setDraft(null);setDraftStats('');setFinalResult(null);setSelectedExecKey(null);
    setDemo([]);setTab(0);setErrorMsg(null);setRunState('completed');
  },[pending]);

  const handleStart = async (resume?:string) => {
    if (blocker || controller.current || !ctx.runId) return;
    const abort = new AbortController();
    controller.current = abort;
    let job:Awaited<ReturnType<typeof beginCheckpoints>>|undefined;
    let offline=false;
    const jobId = 'lab_' + Date.now();
    session.beginJob(signature, jobId);
    setRunState('running'); setProgress(0); setErrorMsg(null); setFinalResult(null);
    setSelectedExecKey(null); setDemo([]); setDraft(null); setDraftStats('');
    try {
      setSteps({done:0,total:researchPlan(input).tasks.length});setTab(0);
      if (isRemoteExec && ctx.remoteRunId) {
        let cancelRemote: (() => void) | null = null;
        abort.signal.addEventListener('abort', () => cancelRemote?.(), { once: true });
        const jobOut = await runAnalyticsApi.runAndPollResearchJob<{
          kind: 'pattern_lab_research';
          result: ResearchResult;
        }>(
          ctx.remoteRunId,
          {
            kind: 'pattern_lab_research',
            commonParams: {
              lockboxEnabled: ctx.lockboxEnabled,
              excludeSimpleFlags: false,
              excludeH4Plus: false,
              scopeMode: 'raw_unfiltered',
              moneyCfg: ctx.moneyCfg,
              analyzerFilter: null,
              basketOverrideMode: 'per_rule',
            },
            patternLab: { config: effectiveConfig },
          },
          {
            onProgress: (pct) => setProgress(pct),
            registerCancel: (fn) => {
              cancelRemote = fn;
            },
          }
        );
        if (abort.signal.aborted) throw Error('لغو شد');
        const remoteRes = jobOut.result;
        void patternLabApi
          .saveRun({ ...identity(input, effectiveConfig), result: remoteRes })
          .catch(() => ctx.onNotify?.('ذخیرهٔ نتیجه انجام نشد. گزارش را دانلود کنید.'))
          .finally(() => setRevision((v) => v + 1));
        const frozenAtMs = Date.now();
        const versionId = jobId + '_' + (remoteRes.today?.registry.signature ?? 'empty');
        if (session.completeJob(jobId, signature, { ...remoteRes, versionId, frozenAtMs })) {
          session.saveSummary({
            id: versionId,
            signature,
            label: ctx.runName + ' · ' + remoteRes.selectedKeys.length + ' قانون',
          });
          setRunState('completed');
        }
        return;
      }
      try {
        job=await beginCheckpoints(input,effectiveConfig,resume);
      } catch(err) {
        if(resume) throw err;
        ctx.onNotify?.('ذخیرهٔ مرحله‌ای در دسترس نیست. پژوهش روی همین صفحه ادامه دارد.');
      }
      if(abort.signal.aborted) throw Error('لغو شد');
      const current=job;
      if(current) setSteps({done:current.initialUnits.size,total:current.units_total});
      const result = await runResearch(input, jobId, abort.signal, setProgress,{
        initialUnits:current?.initialUnits,
        onUnitComplete:async(key,value)=>{
          if(current && !offline) {
            try { await patternLabApi.saveUnit(current.id,key,value); }
            catch { offline=true;ctx.onNotify?.('ارتباط با سرور قطع شد. نتیجه روی صفحه می‌ماند.'); }
          }
          if(!abort.signal.aborted) setSteps(prev=>({...prev,done:prev.done+1}));
        }
      });
      if (abort.signal.aborted) throw Error('لغو شد');
      const save=async()=>{
        if(current && !offline) await patternLabApi.finalizeRun(current.id,result);
        else {
          await patternLabApi.saveRun({...identity(input,effectiveConfig),result});
          if(current) await patternLabApi.updateStatus(current.id,'cancelled');
        }
      };
      void save().catch(()=>ctx.onNotify?.('ذخیرهٔ نتیجه انجام نشد. گزارش را دانلود کنید.'))
        .finally(()=>setRevision(v=>v+1));
      const frozenAtMs = Date.now();
      const versionId = current?.id ?? jobId + '_' + (result.today?.registry.signature ?? 'empty');
      if (session.completeJob(jobId, signature, { ...result, versionId, frozenAtMs })) {
        session.saveSummary({ id: versionId, signature, label: ctx.runName + ' · ' + result.selectedKeys.length + ' قانون' });
        setRunState('completed');
      }
    } catch (err) {
      if(job) void patternLabApi.updateStatus(job.id,abort.signal.aborted?'paused':'error')
        .catch(()=>undefined).finally(()=>setRevision(v=>v+1));
      if (!abort.signal.aborted) { session.cancelActiveJob(); showError(err); setRunState('error'); }
    } finally { if (controller.current === abort) controller.current = null; }
  };
  const handleCancel = () => {
    controller.current?.abort(); controller.current = null;
    session.cancelActiveJob(); setRunState('cancelled');
  };
  const handleEvaluateVault = () => {
    if (!activeSnap || !today?.rules.length || today.previewOnly || !ctx.runId || finalResult) return;
    if (isRemoteExec && ctx.remoteRunId) {
      void (async () => {
        try {
          if (safeStorage) {
            recordVaultExposure({
              storage: safeStorage,
              entry: {
                sourceMarket: ctx.sourceMarket,
                symbol: ctx.symbol,
                runId: ctx.runId!,
                rangeStartMs: cutoffMs,
                rangeEndMs: ctx.vaultEndMs,
                reason: 'final_evaluation',
                recordedAtMs: Date.now(),
                versionId: activeSnap.versionId,
              },
            });
            ctx.onExposure();
          }
          const remoteFinal = await runAnalyticsApi.evaluatePatternLabVaultRemote(ctx.remoteRunId!, {
            sourceMarket: ctx.sourceMarket,
            versionId: activeSnap.versionId,
            frozenAtMs: activeSnap.frozenAtMs,
            selectedKeys: activeSnap.selectedKeys,
            previewOnly: today.previewOnly,
            trainNetMoney: today.netMoney,
            config: effectiveConfig,
            rules: today.rules,
          });
          setFinalResult(remoteFinal);
        } catch (err) {
          showError(err);
        }
      })();
      return;
    }
    if (!ctx.readVaultTrades) return;
    try {
      const version = freezeBasketVersion({
        versionId: activeSnap.versionId, runId: ctx.runId,
        sourceMarket: ctx.sourceMarket, symbol: ctx.symbol, vaultStartMs: cutoffMs, vaultEndMs: ctx.vaultEndMs,
        selectedExecutionKeys: activeSnap.selectedKeys, previewOnly: today.previewOnly,
        trainNetMoney: today.netMoney, frozenAtMs: activeSnap.frozenAtMs, profileSignature: profile.signature
      });
      setFinalResult(evaluateFinalVault({
        version, storage: safeStorage, onExposureRecorded: ctx.onExposure,
        seed: profile.bootstrapSeed,
        readVaultTrades: () => replayRules({
          ...input, originMs: cutoffMs, cutoffMs: ctx.vaultEndMs,
          rows: ctx.readVaultTrades!()
        }, today.rules).accepted
      }));
    } catch (err) { showError(err); }
  };
  const selected = today?.details.find(d => d.row.executionKey === selectedExecKey);
  function inspect(key: string, cellKey?: string) {
    const d = today?.details.find(x => x.row.executionKey === key);
    if (!d || !today) return;
    const cell = d.cells.find(x => x.executionKey === (cellKey ?? key));
    if (!cell) return;
    setSelectedExecKey(key);
    setInspection(inspectRule(input, { ...cell, rule: d.rule }, today.end));
  }
  useEffect(() => {
    observed.current.clear();
    observedVersion.current = activeSnap?.versionId ?? null;
    setWatchVersion(null);
    setFeedMessage('');
    return () => { observedVersion.current = null; };
  }, [activeSnap?.versionId]);

  function ingestDemo(rows: SimulatedTradeSetup[], origin: ForwardTradeInput['origin']) {
    if (!activeSnap || observedVersion.current !== activeSnap.versionId || !today?.rules.length) return;
    const originMs = Math.max(ctx.vaultEndMs, activeSnap.frozenAtMs + 1);
    const now = Date.now();
    const next = new Map(observed.current);
    for (const row of rows) {
      if (!(row.entryTimeMs >= originMs && row.entryTimeMs <= now)) continue;
      const key = buildOpportunityKey({ ...row, symbol:ctx.symbol });
      const old = next.get(key);
      if (old && isDuplicateOpportunityConflict(old.row,row)) throw new Error('تعارض شناسهٔ فرصت دمو');
      if (!old || !old.row.isClosed || row.isClosed) next.set(key,{row,origin:old?.origin ?? origin});
    }
    const replay = replayRules({ ...input, originMs, cutoffMs: now + 1, rows:[...next.values()].map(item=>item.row) }, today.rules);
    observed.current = next;
    setDemo(replay.accepted.map(t => ({ ...t, origin: next.get(t.opportunityKey)!.origin, symbol: ctx.symbol })));
    setFeedMessage('فرصت‌های یکتای پس از تثبیت ' + next.size);
  }

  useEffect(() => {
    if (!watchVersion || watchVersion !== activeSnap?.versionId || !source?.rawSnapshot) return;
    let disposed = false;
    let last = 0;
    const settings = canonicalJson(source.rawSnapshot.activeSettings);
    const receive = (snap: LabSourceResult['rawSnapshot']) => {
      if (disposed || !snap || snap.symbol !== ctx.symbol || snap.computedAtMs <= last) return;
      if (canonicalJson(snap.activeSettings) !== settings) {
        setFeedMessage('تنظیمات چارت با منبع نسخه یکسان نیست. داده وارد نشد.');
        return;
      }
      try {
        ingestDemo(snap.allEvaluatedTrades?.length ? snap.allEvaluatedTrades : snap.trades,'demo');
        last = snap.computedAtMs;
      } catch (error) { showError(error); }
    };
    setFeedMessage('در انتظار دادهٔ سازگار از چارت');
    const unsubscribe = subscribeFlagProSync(msg => { if (msg.type === 'snapshot_updated') receive(msg.snapshot); });
    void fetchFlagProSnapshotFromDb(ctx.symbol).then(receive);
    return () => { disposed = true; unsubscribe(); };
  }, [watchVersion, activeSnap?.versionId, signature]);

  const forwardSummary = activeSnap ? trackForwardDemo({
    versionId: activeSnap.versionId,
    symbol: ctx.symbol, frozenAtMs: activeSnap.frozenAtMs, lastDataTimeMs: ctx.vaultEndMs - 1, records: demo
  }) : null;
  const basket = today && activeSnap ? {
    signature: today.registry.signature, policy: 'balanced' as const,
    executionKeys: activeSnap.selectedKeys, netMoney: today.netMoney, maxDdMoney: today.maxDdMoney
  } : null;
  const changeDraft = (keys: readonly string[], policy: ResearchDraftState["policy"] = "balanced") => {
    if (!basket || !today) return;
    const copy = editResearchDraft(createResearchDraft(basket), { executionKeys: keys, policy });
    setDraft(copy);
    const replay = replayRules({ ...input, rows: discoveryRows(input, today.end), cutoffMs: today.end }, keys.map(key => today.available.find(r => r.executionKey === key)!));
    setDraftStats('سود تحقق‌یافته ' + formatWholeDollar((replay.risk.finalBalance - profile.money.startingBalance),{signed:true}) + ' · افت ' + formatWholeDollar(replay.risk.maxRealizedDdMoney,{signed:true}));
  };
  const exportScenario = async () => {
    if (!activeSnap || !today || !ctx.saveScenario || today.previewOnly) return;
    if (draft?.isModifiedDraft) { setErrorMsg('برای انتقال نسخهٔ اصلی ابتدا ویرایش پژوهشی را ببندید.'); return; }
    try {
      const rules: ZoneFilterRule[] = today.rules.map((r, i) => ({
        patternRisk: {
          version: 1, order: 'entry_then_opportunity', money: profile.money,
          maxOpenRisk: toRiskCapSpec(profile.risk.maxOpenRisk)!, maxEquityDd: toRiskCapSpec(profile.risk.maxEquityDrawdown)!
        },
        id: r.executionKey, label: 'الگوی ' + (i + 1), patternRule: r.rule,
        allowedTfs: profile.allowedTimeframes.map(tf => FLAGPRO_TF_LABELS[tf]),
        allowedHours: Array.from({ length: 24 }, (_, i) => i), side: profile.allowedDirections.length === 1 ? profile.allowedDirections[0] : 'ALL',
        grouping: 'exact', selectedZoneKeys: [], slMode: r.slMode, exitModel: r.exitModel,
      }));
      const scenario = buildManualScenarioExport({
        sourceVersionId: activeSnap.versionId, label: 'پژوهش ' + ctx.runName,
        previewOnly: today.previewOnly, hasGlobalOverride: ctx.globalOverride, rules
      });
      if (!scenario.scenarioId) throw new Error(scenario.reason ?? 'انتقال ممکن نیست.');
      const zoneLock = buildZoneLockFromRules([...scenario.rules], null, Date.now());
      if (zoneLock?.rules?.length !== rules.length || zoneLock?.rules?.some(r => !r.patternRule)) throw new Error('ساختار قوانین حفظ نشد.');
      const risk = replayRules({ ...input, rows: discoveryRows(input, today.end), cutoffMs: today.end }, today.rules).risk;
      const closed = risk.accepted.filter(t => t.isClosed);
      const wins = closed.filter(t => t.netMoney > 0);
      const losses = -closed.reduce((v, t) => v + Math.min(0, t.netMoney), 0);
      await ctx.saveScenario({
        id: scenario.scenarioId + '_' + Date.now(), name: scenario.label, createdAtMs: Date.now(),
        description: 'نسخهٔ پژوهشی ' + activeSnap.versionId + ' · ' + JSON.stringify(profile.risk),
        settingsPatch: { zoneLock, minStopPips: profile.money.minStopPips },
        metricsSummary: {
          trades: closed.length, winRate: 100 * wins.length / Math.max(1, closed.length),
          profitFactor: losses ? wins.reduce((v, t) => v + t.netMoney, 0) / losses : 0,
          netMoney: risk.finalBalance - profile.money.startingBalance, maxDdPct: risk.maxRealizedDdPct
        }
      });
    } catch (err) { showError(err); }
  };
  const handleSaveCaps = () => {
    const r = Number(openRiskPctInput);
    const d = Number(ddPctInput);
    const valid = (value:number, unit:PatternLabCapUnit) => Number.isFinite(value) && value > 0 && (unit === 'usd' || value <= 100);
    if ((openRiskPctInput && !valid(r,riskUnit)) || (ddPctInput && !valid(d,ddUnit))) {
      setErrorMsg('سقف باید مثبت باشد و درصد نمی‌تواند بیش از ۱۰۰ باشد.'); return;
    }
    const next: PatternLabConfig = {
      ...config,
      risk: {
        maxOpenRisk: valid(r,riskUnit) ? { unit: riskUnit, value: r } : null,
        maxEquityDrawdown: valid(d,ddUnit) ? { unit: ddUnit, value: d } : null,
      },
    };
    setConfig(next);
    const saved = savePatternLabConfig(next, safeStorage);
    ctx.onNotify?.(saved ? 'سقف‌های ریسک ذخیره شد.' : 'ذخیره ممکن نبود. سقف‌ها فقط در این تب فعال‌اند.');
  };

  const handleDownloadReport = () => {
    if (!activeSnap || typeof document === 'undefined') return;
    const json = buildReproducibleReportJson({
      versionId: activeSnap.versionId,
      profileSignature: activeSnap.signature,
      seed: profile.bootstrapSeed,
      vaultRevealed: finalResult !== null,
      vaultData: finalResult,
      forward: forwardSummary,
      extra: { runId: ctx.runId, symbol: ctx.symbol, originMs: ctx.minTimeMs, cutoffMs, profile, results: activeSnap },
    });
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pattern_lab_${activeSnap.versionId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div dir="rtl" className="pl-root space-y-3">
      {quality && quality.missingLineageCount > 0 && <div role="status" className="fp-subcard p-3 text-xs">
        برای {quality.missingLineageCount} فرصت، مسیر والدها با زمان تأیید هر رابطه ثبت نشده است.
        {quality.missingLineageCount === quality.rawCount
          ? ' اطلاعات قبلی ناحیه و والدهای تودرتو در صورت وجود همچنان قابل استفاده‌اند.'
          : ' برای این فرصت‌ها زنجیرهٔ نامعلوم به‌معنی نبود والد نیست.'}
        {' '}فقط برای بررسی مسیر زمان‌دار والدها به بک‌تست تازه نیاز است.
      </div>}
      {ctx.runId && <SavedRuns key={ctx.runId} runId={ctx.runId} revision={revision} busy={runState==='running'} open={openRun}/>}
      {storedMoney && <div className="fp-subcard p-3 text-xs">تنظیمات مالی اجرای ذخیره‌شده · موجودی {formatWholeDollar(profile.money.startingBalance)} · لات {profile.money.lotSize}
        <button className="fp-btn-secondary mx-2" disabled={runState==='running'} onClick={()=>setStoredMoney(false)}>بازگشت به تنظیمات مالی داشبورد</button></div>}
      <RunPanel steps={steps}
        filters={<fieldset className="pl-chips flex flex-wrap gap-3 mt-2" disabled={runState==='running'}>
          <legend>تایم‌فریم و جهت فرصت‌ها</legend>
          {TF_TOP_DOWN_ORDER.map(tf => <label key={tf}><input type="checkbox"
            checked={config.allowedTimeframes.includes(tf)}
            disabled={config.allowedTimeframes.length===1 && config.allowedTimeframes.includes(tf)}
            onChange={ev=>setConfig({...config,allowedTimeframes:ev.target.checked
              ? [...config.allowedTimeframes,tf] : config.allowedTimeframes.filter(v=>v!==tf)})} />
            {FLAGPRO_TF_LABELS[tf]}</label>)}
          {(['BUY','SELL'] as const).map(side => <label key={side}><input type="checkbox"
            checked={config.allowedDirections.includes(side)}
            disabled={config.allowedDirections.length===1 && config.allowedDirections.includes(side)}
            onChange={ev=>setConfig({...config,allowedDirections:ev.target.checked
              ? [...config.allowedDirections,side] : config.allowedDirections.filter(v=>v!==side)})} />
            {side==='BUY'?'خرید':'فروش'}</label>)}
        </fieldset>}
        runName={ctx.symbol || ctx.runName || 'بدون اجرا'}
        coverageLabel={`${fmtDateShort(ctx.minTimeMs)} تا ${fmtDateShort(ctx.maxTimeMs)}`}
        qualityLabel={quality ? 'بدون مسیر زمان‌دار والدها ' + quality.missingLineageCount + ' · بدون زمینه ' + quality.missingContextCount + ' · مدل ناقص ' + quality.missingModelCount : 'نامعلوم'}
        sourceKind={ctx.isRunSource ? (sourceCheck.ok ? 'completed_backtest' : 'invalid') : 'live'}
        sourceBlockedReason={sourceCheck.reason}
        exposureStatus={ctx.exposureStatus}
        calendarSummary={calendarSummary}
        costSummary={`کمیسیون $${profile.money.commissionPerLot}/لات`}
        hasValidRiskCaps={hasValidRiskCaps}
        riskCapsLabel={
          hasValidRiskCaps
            ? `ریسک باز ${config.risk.maxOpenRisk?.value}${config.risk.maxOpenRisk?.unit==='usd'?' دلار':'٪'} | افت ${config.risk.maxEquityDrawdown?.value}${config.risk.maxEquityDrawdown?.unit==='usd'?' دلار':'٪'}`
            : 'ثبت نشده (پیش‌نمایش)'
        }
        runState={runState}
        progressPct={progress} isStale={session.state.isStale}
        counts={{
          opportunities: filtered.length, patterns: activeSnap?.counts?.extracted ?? 0,
          tested: activeSnap?.counts?.pairsTested ?? 0, passed: activeSnap?.selectedKeys.length ?? 0,
          rejected: today?.details.filter(d => d.row.evidenceStatus === 'rejected').length ?? 0,
        }}
        onStart={()=>handleStart()}
        onCancel={handleCancel}
      />

      <div className="pl-risk fp-subcard p-3 flex flex-wrap items-end gap-2 text-[11px]">
        <strong className={hasValidRiskCaps?'fp-profit':'fp-warn'}>{hasValidRiskCaps?'وضعیت رسمی':'پیش‌نمایش'}</strong>
        <label className="space-y-0.5">
          <div className="fp-muted">سقف ریسک باز</div>
          <input
            type="number"
            min="0" step="any"
            max={riskUnit==='pct'?100:undefined}
            value={openRiskPctInput}
            onChange={(e) => setOpenRiskPctInput(e.target.value)}
            className="pl-num px-2 py-1 rounded bg-black/20 border border-white/10 w-24"
          />
        </label>
        <select aria-label="واحد ریسک باز" value={riskUnit} onChange={ev=>setRiskUnit(ev.target.value as PatternLabCapUnit)}>
          <option value="pct">درصد</option><option value="usd">دلار</option>
        </select>
        <label className="space-y-0.5">
          <div className="fp-muted">سقف افت اکوییتی</div>
          <input
            type="number"
            min="0" step="any"
            max={ddUnit==='pct'?100:undefined}
            value={ddPctInput}
            onChange={(e) => setDdPctInput(e.target.value)}
            className="pl-num px-2 py-1 rounded bg-black/20 border border-white/10 w-24"
          />
        </label>
        <select aria-label="واحد افت" value={ddUnit} onChange={ev=>setDdUnit(ev.target.value as PatternLabCapUnit)}>
          <option value="pct">درصد</option><option value="usd">دلار</option>
        </select>
        <button
          type="button" disabled={runState==='running'}
          onClick={handleSaveCaps}
          className="fp-btn-primary px-3 py-1 rounded bg-violet-600 text-white font-bold"
        >
          ذخیرهٔ سقف ریسک و فیلترها
        </button>
      </div>

      {!activeSnap && breakdown.length > 0 && <section className="fp-subcard p-3 space-y-2 text-xs">
        <h3 className="font-bold">فرصت‌های بخش پژوهش پیش از آزمون · {breakdown.length.toLocaleString('fa-IR')} نوع ناحیه</h3>
        <p className="fp-muted">این جدول فراوانی ناحیه‌ها را نشان می‌دهد. نتیجهٔ آزمون و علت پذیرش یا رد هر الگو پس از پایان کشف نمایش داده می‌شود.</p>
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-right">
            <thead><tr><th>نوع ناحیه</th><th>خرید</th><th>فروش</th><th>جمع</th></tr></thead>
            <tbody>{breakdown.map(([name,{buy,sell}])=><tr key={name}>
              <td className="py-1"><bdi>{name}</bdi></td><td>{buy.toLocaleString('fa-IR')}</td>
              <td>{sell.toLocaleString('fa-IR')}</td><td>{(buy+sell).toLocaleString('fa-IR')}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>}
      {errorMsg && (
        <div role="alert" className="fp-subcard p-3 text-[12px] text-red-400">
          {errorMsg}
        </div>
      )}

      {activeSnap && <>
        {!activeSnap.selectedKeys.length && <p role="status">هیچ سبد واجد شرایطی پیدا نشد. {
          !activeSnap.counts?.scorable ? 'هیچ قاعده‌ای به مرحلهٔ آزمون مدل نرسید.' :
          !activeSnap.counts.plateauPassed ? 'هیچ مدل در مقایسه با مدل‌های مجاور پایدار نبود.' :
          !activeSnap.counts.setupWinners ? 'هیچ مدل همهٔ معیارهای کشف را پاس نکرد.' :
          'نتیجهٔ تأیید داخلی و علت رد را در جدول الگوها ببینید.'
        }</p>}
        <nav role="tablist" aria-label="نتایج پژوهش" className="flex flex-wrap gap-2">
          {['سبد و خلاصه','الگوها و نقشهٔ ۳۶ مدل','آزمون آینده و انتقال','صندوق ۲۰٪ و رصد دمو'].map((name,i)=>
            <button type="button" key={name} role="tab" aria-selected={tab===i}
              className={tab===i?'fp-btn-primary':'fp-btn-secondary'} onClick={()=>setTab(i)}>{name}</button>)}
        </nav>
        <div role="tabpanel" hidden={tab!==0} className="space-y-3">
        {basket && today && today.rules.length > 0 && <>
          {source && <SpreadPanel key={activeSnap.versionId} source={source} input={{ ...input, cutoffMs: today.end }} rules={today.rules} />}
          <BasketPanel source={basket} draft={draft ?? undefined} previewOnly={today.previewOnly} />
          <p>بیشترین ریسک باز {formatWholeDollar(today.maxOpenRisk,{signed:true})} · رد ریسک {today.rejected} · افت اکوییتی بر اساس بازپخش سبد</p>
          <details><summary>ترتیب اجرای قوانین و مدل‌ها</summary>
            <p>در هم‌پوشانی، اولین قانون منطبق مالک فرصت است.</p>
            {today.rules.map((r, i) => <div className="break-all" key={r.executionKey}>{i + 1} · <bdi>{formatPatternRuleFa(r.rule)} · {SL_MODE_LABELS_FA[r.slMode]} · {EXIT_MODEL_SHORT_LABELS[r.exitModel]}</bdi></div>)}
          </details>
          <details>
            <summary>سهم قوانین و ویرایش نسخهٔ پژوهشی</summary>
            <p>نسخه‌های پژوهشی از همان آموزش استفاده می‌کنند و اعتبار مستقل ندارند.</p>
            {today.alternatives.map(a => <button type="button" className="fp-btn-secondary mx-1" key={a.policy}
              onClick={() => changeDraft(a.keys, a.policy)}>{a.policy === 'conservative' ? 'محافظه‌کار' : 'پوشش بیشتر'} · {a.keys.length} قانون</button>)}
            {today.contribution.map((r, i) => <label className="block" key={r.key}>
              <input type="checkbox" checked={(draft ?? basket).executionKeys.includes(r.key)}
                onChange={ev => changeDraft(basket.executionKeys.filter(k => k === r.key ? ev.target.checked : (draft ?? basket).executionKeys.includes(k)))} />
              قانون {i + 1} · {formatWholeDollar(r.net,{signed:true})}
            </label>)}
            {draftStats}
            {draft && <button className="fp-btn-secondary" type="button" onClick={() => { setDraft(null); setDraftStats(''); setErrorMsg(null); }}><X size={15}/>بستن ویرایش پژوهشی</button>}
          </details>
        </>}
        <div className="flex flex-wrap gap-3">
          {!activeSnap.previewOnly && activeSnap.selectedKeys.length > 0 && <>
            <button className="fp-btn-primary" type="button" disabled={!!finalResult} onClick={()=>{handleEvaluateVault();setTab(3)}}><LockKeyhole size={15}/>ارزیابی مجزای ۲۰٪ پایانی (صندوق)</button>
            <button className="fp-btn-secondary" type="button" onClick={exportScenario}><Save size={15}/>ذخیرهٔ قوانین در سناریوی دستی جداگانه</button>
          </>}
          <button className="fp-btn-secondary" type="button" onClick={handleDownloadReport}><Download size={15}/>دانلود گزارش JSON</button>
        </div>
        </div>
        <div role="tabpanel" hidden={tab!==1} className="space-y-3">
        {activeSnap.counts && <SearchCounts counts={activeSnap.counts} />}
        {today && <PatternTable selectedExecutionKey={selectedExecKey} rows={today.details.map(d => ({...d.row,
          label:[formatPatternRuleFa(d.rule),SL_MODE_LABELS_FA[d.slMode],EXIT_MODEL_SHORT_LABELS[d.exitModel]].join(' · ')
        }))} onSelectRow={k => inspect(k)} />}
        {selected && inspection && today && <>
          <div className="fp-subcard p-3 text-xs">مقایسهٔ توصیفی هر شرط با حفظ سایر شروط
            {inspection.conditions.map(c => <div key={c.label}>{c.label} · {c.treated} نمونه و {c.controls} شاهد · {c.delta === null ? 'شاهد همسان کافی نیست' : 'اختلاف میانگین R برابر ' + c.delta.toFixed(3)}</div>)}
          </div>
          <PlateauGrid cells={selected.cells} winnerKey={selected.winner ?? null} runnerUpKey={selected.runnerUp}
            decidedByLabel={selected.decidedBy} onInspectCell={k => inspect(selected.row.executionKey, k)} />
          {selected.confirmation && <p>تأیید داخلی · تعداد بسته {selected.confirmation.closedCount} · هفته {selected.confirmation.activeWeeks} · سود {formatWholeDollar(selected.confirmation.netMoney,{signed:true})} · احتمال تعدیل‌شده {selected.confirmation.pAdjusted.toFixed(4)}</p>}
          <PatternDetails label={SL_MODE_LABELS_FA[selected.slMode]+' · '+EXIT_MODEL_SHORT_LABELS[selected.exitModel]} chainSummary={formatPatternRuleFa(selected.rule)}
            coveredNames={selected.names} conditionDeltaLabel={inspection.delta === null ? 'شاهد همسان کافی نیست' : 'اختلاف میانگین R با شاهد ' + inspection.delta.toFixed(3)}
            sampleWins={buildMaskedPreviewRows(inspection.wins, today.end)} sampleLosses={buildMaskedPreviewRows(inspection.losses, today.end)}
            onPreviewOnChart={rows => ctx.onPreview(rows.map(r => r.setupId), 'کشف الگو', rows[0]?.slMode, rows[0]?.exitModel)} />
        </>}
        </div>
        <div role="tabpanel" hidden={tab!==2} className="space-y-3">
        <section className="fp-subcard p-3">
          <h3>آزمون بیرونی روش کشف</h3>
          {activeSnap.history.completeStepsCount === 0 ? 'گام کامل برای ارزیابی موجود نیست' :
            <p>{activeSnap.history.completeStepsCount} گام · سود {formatWholeDollar(activeSnap.history.completeLedger.netMoney,{signed:true})} · افت تحقق‌یافته {formatWholeDollar(activeSnap.history.completeLedger.maxRealizedDdMoney,{signed:true})}
              {' · '}فشار هزینه {activeSnap.stress.baseCount === 0 ? 'بدون معامله' : activeSnap.stress.costStress.allApplicablePass ? 'عبور' : 'عدم عبور'}</p>}
          <div className="pl-grid-scroll"><table className="w-full text-right text-xs">
            <thead><tr><th>تاریخ</th><th>ورود</th><th>رد</th><th>تسویه</th></tr></thead>
            <tbody>{activeSnap.history.stepReports.map(step=><tr key={step.stepId}>
              <td><bdi>{fmtDateShort(step.testStartMs)} تا {fmtDateShort(step.testEndMs-1)}</bdi></td>
              <td>{step.enteredCount}</td><td>{step.rejectedCount}</td><td>{step.settledCount}</td>
            </tr>)}</tbody></table></div>
        </section>
        <FamilyMatrix families={activeSnap.transfer.familyRows.map(r => r.excludedFamily)}
          rows={[{
            executionKey: 'method', label: 'انتقال روش کشف', cells: Object.fromEntries(activeSnap.transfer.familyRows.map(r => [r.excludedFamily, {
              count: r.uniqueAssignedCount, netMoney: r.netMoney, status: r.status === 'positive' ? 'promising' : r.status === 'non_positive' ? 'rejected' : r.status === 'insufficient' ? 'insufficient_data' : 'not_testable'
            }]))
          }]} />
        </div>
        <div role="tabpanel" hidden={tab!==3} className="fp-card p-4 space-y-3 text-xs">
          {!finalResult && <p className="fp-muted">{activeSnap.previewOnly?'صندوق در پیش‌نمایش بسته است.':'برای ارزیابی، از سبد و خلاصه اقدام کنید.'}</p>}
        {finalResult && <FinalPanel result={finalResult} />}
        {today?.rules.length ? <div>
          <label><input type="checkbox" checked={watchVersion === activeSnap.versionId}
            onChange={ev => { setWatchVersion(ev.target.checked ? activeSnap.versionId : null); setFeedMessage(''); }} />
            رصد خودکار دمو از چارت همین نماد و تنظیمات، بدون ارسال سفارش</label>
          <div role="status">{feedMessage}</div>
        </div> : null}
        {today?.rules.length ? <label className="fp-btn-secondary cursor-pointer"><Upload size={15}/>ورود دادهٔ فرصت‌های دمو (JSON)
          <input className="sr-only" type="file" accept=".json" onChange={async ev => {
            const file = ev.target.files?.[0]; if (!file) return;
            try {
              const data = JSON.parse(await file.text());
              if (data.symbol !== ctx.symbol || !Array.isArray(data.setups)) throw new Error('نماد یا فهرست setups معتبر نیست.');
              if (!source?.rawSnapshot || canonicalJson(data.settings) !== canonicalJson(source.rawSnapshot.activeSettings))
                throw new Error('تنظیمات فایل با نسخهٔ پژوهش یکسان نیست یا فیلد settings وجود ندارد.');
              ingestDemo(data.setups,data.origin === 'demo' ? 'demo' : 'historical_append');
            } catch (err) { showError(err); }
          }} />
        </label> : null}
        {forwardSummary && <ForwardPanel summary={forwardSummary} />}
        </div>
      </>}
    </div>
  );
};
