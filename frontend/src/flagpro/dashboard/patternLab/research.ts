import { labReasonFa } from './reasons';
import { STOP_LOSS_MODES_ORDER, type SimulatedTradeSetup, type StopLossMode } from '../../types';
import { toPatternFacts, type PatternFacts } from '../../engine/patternFeatures';
import { matchesPattern } from '../../engine/patternRule';
import { buildOpportunityKey, classifyNodeFamilies, extractNodeRoles, assignEventFamily, isDuplicateOpportunityConflict, resolveEligibleSlModesAtEntry, type NodeFamily } from '../../engine/patternEligibility';
import { buildSchedule, type TodayBasketWindow } from './calendar';
import { getAllowedSessionHoursUtc } from './combinations';
import { buildConditionContrast } from './contrast';
import { evaluateFrozenRules, type FrozenRuleEntry, type ExecutedTradeRecord } from './execute';
import { buildModelOutcomes, type CompactOutcomeTrade } from './outcomes';
import { applyPortfolioRiskCaps } from './risk';
import { buildSearchUniverse } from './searchBudget';
import { sliceDatasetAsOf } from './split';
import { trainWindow, toRiskCapSpec, type TrainWindowResult } from './train';
import { runWalkForward } from './walkForward';
import { buildStressReport } from './stress';
import { evaluateFamilyTransfer, type TransferFamilyRunInput } from './transfer';
import type { ResearchProfile } from './profile';
import type { PatternTableRow } from './PatternTable';
import type { PlateauGridDisplayCell } from './PlateauGrid';
import type { SearchStageCounts } from './trialRegistry';
import { runAdaptiveWorkerPool } from './workerPool';

export interface ResearchInput {
  runId: string;
  symbol: string;
  originMs: number;
  cutoffMs: number;
  profile: ResearchProfile;
  rows: SimulatedTradeSetup[];
}
const sessions = getAllowedSessionHoursUtc();
const limits = (p: ResearchProfile) => ({
  startingBalance: p.money.startingBalance,
  maxOpenRisk: toRiskCapSpec(p.risk.maxOpenRisk),
  maxEquityDd: toRiskCapSpec(p.risk.maxEquityDrawdown),
});

function indexRows(input: ResearchInput, rows: SimulatedTradeSetup[]) {
  const setups = new Map<string, SimulatedTradeSetup>();
  const facts = new Map<string, PatternFacts>();
  const eligible: Record<string, StopLossMode[]> = Object.create(null);
  const { profile, symbol } = input;
  for (const row of rows) {
    if (!profile.allowedDirections.includes(row.isBuy ? 'BUY' : 'SELL') ||
      !profile.allowedTimeframes.includes(row.tf)) continue;
    const f = toPatternFacts(row, { symbol, decisionTimeMs: row.entryTimeMs });
    const old = setups.get(f.opportunityKey);
    if (old) {
      if (isDuplicateOpportunityConflict(old, row)) throw new Error('تعارض هویت فرصت معاملاتی');
      continue;
    }
    eligible[f.opportunityKey] = resolveEligibleSlModesAtEntry(row, profile.money.minStopPips).eligibleSlModes;
    setups.set(f.opportunityKey, row);
    facts.set(f.opportunityKey, f);
  }
  return { setups, facts, eligible };
}

type Progress = (pct: number) => void;

// Each worker owns one immutable input. Never reuse data across runs or profiles.
function prepare(input: ResearchInput) {
  const index = indexRows(input, input.rows);
  const keys = new Map([...index.setups].map(([key,row]) => [row.id,key]));
  if(keys.size!==index.setups.size) throw Error('شناسهٔ تکراری فرصت در دادهٔ پژوهش');
  const mask = Object.fromEntries([...keys].map(([id,key]) => [id,index.eligible[key]]));
  const table = buildModelOutcomes({ setups:[...index.setups.values()], money:input.profile.money,
    symbol:input.symbol, cutoffExclusiveMs:input.cutoffMs });
  function windowIndex(rows: SimulatedTradeSetup[]) {
    const facts = new Map<string,PatternFacts>();
    for (const row of rows) {
      const key = keys.get(row.id);
      if (key) facts.set(key,index.facts.get(key)!);
    }
    return { ...index, facts };
  }
  return { mask, table, windowIndex };
}
const prepared = new WeakMap<ResearchInput,ReturnType<typeof prepare>>();
function cached(input:ResearchInput) {
  let data=prepared.get(input);
  if (!data) prepared.set(input,data=prepare(input));
  return data;
}

export function asOfTrade(t:CompactOutcomeTrade,end:number): CompactOutcomeTrade {
  return t.exitTimeMs >= end ? { ...t,isClosed:false,exitTimeMs:0,netMoney:0,netR:null } : t;
}

function fit(input: ResearchInput, w: TodayBasketWindow, excludedFamily?: NodeFamily, includeAlternatives = false, report?: Progress) {
  const { profile, rows, symbol, runId } = input;
  const purgeMs = profile.purgeHours * 3600000;
  const {mask,table,windowIndex}=cached(input);
  const discovery = sliceDatasetAsOf({
    rows, startMs: w.discoveryStartMs, endMs: w.innerStartMs,
    purgeMs, mode: 'discovery', eligibleSlMaskById: mask
  });
  const dev = windowIndex(discovery.rows);
  const validation = windowIndex(rows.filter(r => r.entryTimeMs >= w.innerStartMs && r.entryTimeMs < w.innerEndMs - purgeMs));
  const counts: { -readonly [K in keyof SearchStageCounts]?: number } = {};
  function outcomes(index: typeof dev, subset: readonly PatternFacts[], end: number) {
    const keys = new Set(subset.map(f=>f.opportunityKey));
    return [...table.cells.values()].map(c => ({
      ...c, cutoffExclusiveMs:end, exactMaxEquityDdMoney:0, exactMaxEquityDdPct:0,
      trades:c.trades.filter(t=>keys.has(t.opportunityKey) && index.eligible[t.opportunityKey]?.includes(c.slMode))
        .map(t=>asOfTrade(t,end))
    }));
  }
  report?.(8);
  const result = trainWindow({
    onSelectionProgress: fraction => report?.(50 + fraction * 40),
    runId, windowId: String(w.innerEndMs), windowStartMs: w.discoveryStartMs,
    confirmStartMs: w.innerStartMs, windowEndMs: w.innerEndMs, excludedFamily, profile,
    facts: [...dev.facts.values()], validationFacts: [...validation.facts.values()],
    setupsById: new Map(discovery.rows.map(s => [s.id, s])),
    buildDiscoveryOutcomes: (f, end) => outcomes(dev, f, end),
    readValidationOutcomes: (f, end) => outcomes(validation, f, end),
    stageCountsOverride: counts, includeAlternatives,
    candidatesBuilder(facts) {
      report?.(18);
      const universe = buildSearchUniverse({
        onProgress: fraction => report?.(18 + fraction * 32),
        facts, profile, windowStartMs: w.discoveryStartMs,
        effectiveEndMs: discovery.effectiveEndMs, eligibleSlModesByOpp: dev.eligible
      });
      if (universe.incomplete) throw new Error('جست‌وجو ناقص ماند. هیچ نسخه‌ای تثبیت نشد.');
      counts.extracted = universe.rules.length + universe.excluded.length;
      counts.equivalent = universe.excluded.filter(x => x.reason === 'equivalent').length;
      counts.insufficientSupport = universe.excluded.filter(x => x.reason.startsWith('insufficient')).length;
      counts.outsideQuota = universe.excluded.filter(x => x.reason === 'outside_quota').length;
      // Search masks follow code-point order. Validation always rematches on its own rows.
      const keys = facts.map(f => f.opportunityKey).sort();
      return universe.rules.map(x => {
        const sets = new Map<string, Set<string>>();
        const discoveryMembers = new Map<StopLossMode, Set<string>>();
        for (const mode of STOP_LOSS_MODES_ORDER) {
          const mask = x.matchMasks[mode];
          if (!sets.has(mask)) {
            const members = new Set<string>();
            for (let i=mask.indexOf('1'); i>=0; i=mask.indexOf('1',i+1)) members.add(keys[i]);
            sets.set(mask,members);
          }
          discoveryMembers.set(mode,sets.get(mask)!);
        }
        return { canonicalKey:x.key, scope:x.scope, rule:x.rule, discoveryMembers };
      });
    },
  });
  const rules = result.finalExecutionKeys.map(key => result.proposedBasket.orderedRules.find(r => r.executionKey === key)!);
  return { result, rules, dev };
}

// Rule ownership is resolved before checking executability. Never substitute a different stop or exit.
export function replayRules(input: ResearchInput, rules: readonly FrozenRuleEntry[], source?: ReturnType<typeof prepare>) {
  const { profile, symbol, cutoffMs } = input;
  const index = source ? source.windowIndex(input.rows) : indexRows(input, input.rows.filter(r => r.entryTimeMs >= input.originMs && r.entryTimeMs < cutoffMs));
  const outcomesByExecKey = new Map<string, Map<string, CompactOutcomeTrade>>();
  const cache = new Map<string, Map<string, CompactOutcomeTrade>>();
  for (const r of rules) {
    const key = r.slMode + '::' + r.exitModel;
    if (!cache.has(key)) {
      const grid = source?.table ?? buildModelOutcomes({
        setups: [...index.setups.values()], symbol, money: profile.money,
        cutoffExclusiveMs: cutoffMs, allowedSlModes: [r.slMode], allowedExitModels: [r.exitModel]
      });
      cache.set(key, new Map(grid.cells.get(key)!.trades.filter(t=>index.facts.has(t.opportunityKey)).map(t => [t.opportunityKey, t])));
    }
    outcomesByExecKey.set(r.executionKey, cache.get(key)!);
  }
  const execution = evaluateFrozenRules({
    rules, opportunityKeys: [...index.facts.keys()],
    matchFn: (r, k) => matchesPattern(r.rule, index.facts.get(k)!, { slMode: r.slMode, sessionHoursById: sessions }).status,
    isExecutableFn: (r, k) => index.eligible[k].includes(r.slMode),
    outcomesByExecKey, cutoffExclusiveMs: cutoffMs,
    opportunityEntryTimeMs: new Map([...index.facts].map(([k, f]) => [k, f.entryTimeMs])),
  });
  const trades = [...execution.closedTrades, ...execution.openTrades];
  const risk = applyPortfolioRiskCaps({ ...limits(profile), trades, cutoffExclusiveMs: cutoffMs });
  const accepted = new Set(risk.accepted.map(t => t.opportunityKey));
  return { trades, risk, accepted: trades.filter(t => accepted.has(t.opportunityKey)), facts: index.facts };
}

function computeStep(input: ResearchInput, stepIndex:number, excludedFamily?:NodeFamily, report?:Progress) {
  const w = buildSchedule({originMs:input.originMs,researchEndMs:input.cutoffMs,profile:input.profile}).steps[stepIndex];
  const {result,rules}=fit(input,w,excludedFamily,false,report);
  const transferable=excludedFamily ? rules.filter(r=>!r.rule.exactNodeTypeKey && !r.rule.nodeRoles?.length) : rules;
  const trades:ExecutedTradeRecord[]=[];
  const families:Record<string,readonly NodeFamily[]>={};
  if (transferable.length) {
    const data=cached(input);
    const test=input.rows.filter(r=>r.entryTimeMs>=w.oosStartMs && r.entryTimeMs<w.oosEndMs);
    const facts=data.windowIndex(test).facts;
    const allowed = new Set([...facts.values()].filter(f=>!excludedFamily ||
      (f.families.includes(excludedFamily) && !result.allowedNodeTypeKeys.has(f.nodeTypeKey ?? ''))).map(f=>f.opportunityKey));
    const rows=excludedFamily ? test.filter(r=>allowed.has(buildOpportunityKey({...r,symbol:input.symbol}))) : test;
    const replay=replayRules({...input,rows},transferable,data);
    for(const t of replay.trades) {
      trades.push(t);
      families[t.opportunityKey]=replay.facts.get(t.opportunityKey)!.families;
    }
  }
  return { basket:{signature:result.registry.signature,executionKeys:transferable.map(r=>r.executionKey)},trades,families };
}

function mergeSteps(input:ResearchInput, units:ReturnType<typeof computeStep>[], excludedFamily?:NodeFamily) {
  const {originMs,cutoffMs,profile}=input;
  const calendar=buildSchedule({originMs,researchEndMs:cutoffMs,profile});
  const steps=calendar.steps.map(w=>({stepId:String(w.stepIndex),testStartMs:w.oosStartMs,testEndMs:w.oosEndMs,isComplete:true}));
  const history=runWalkForward({...limits(profile),steps,
    selectBasketForStep:step=>units[Number(step.stepId)].basket,
    executeStepTrades:step=>units[Number(step.stepId)].trades
  });
  const families=new Map(units.flatMap(u=>Object.entries(u.families)));
  const transfer=excludedFamily ? {excludedFamily,hasCandidate:units.some(u=>u.basket.executionKeys.length>0),
    trades:history.completeLedger.closedTrades.map(t=>({...t,families:families.get(t.opportunityKey)??[]}))
  }:null;
  return {history,transfer};
}

export function runHistory(input:ResearchInput,excludedFamily?:NodeFamily,report?:Progress) {
  const steps=buildSchedule({originMs:input.originMs,researchEndMs:input.cutoffMs,profile:input.profile}).steps;
  return mergeSteps(input,steps.map(w=>computeStep(input,w.stepIndex,excludedFamily,
    pct=>report?.((w.stepIndex*100+pct)/steps.length))),excludedFamily);
}

function summaries(result: TrainWindowResult, dev: ReturnType<typeof indexRows>) {
  const evidence = result.confirmation.rows;
  return result.shortlistResult.selections.map(s => {
    const c = s.winner ?? s.evaluatedCells[0];
    const confirmed = evidence.find(e => e.executionKey === c.executionKey);
    const selected = result.finalExecutionKeys.includes(c.executionKey);
    const reason = selected ? 'پذیرش داخلی و انتخاب در سبد' : confirmed?.passed ? 'تأیید داخلی، خارج از سبد' :
      confirmed ? 'رد در تأیید داخلی' : s.winner ? 'خارج از فهرست کوتاه' : !c.support.passed ? 'نمونه ناکافی' : 'رد در کشف';
    const rule = c.rule;
    const label = rule.exactNodeTypeKey || rule.nodeRoles?.join(' + ') ||
      (rule.ancestors?.length ? 'زنجیره' : 'والد تودرتو');
    const row: PatternTableRow = {
      label: label + ' · ' + c.slMode + ' · ' + c.exitModel, scope: c.scope,
      level: rule.context ? 'combined' : rule.ancestors ? 'sequence' : rule.nestedParents ? 'nesting' : 'role',
      executionKey: c.executionKey, evidenceStatus: confirmed?.passed ? 'verified_in_test' :
        s.winner && !confirmed ? 'promising' : !c.support.passed ? 'insufficient_data' : 'rejected',
      stageLabel: confirmed ? 'تأیید داخلی' : 'کشف', trainNetMoney: c.net.netMoney,
      oosNetMoney: null, transferNetMoney: null, closedCount: c.support.closedCount, activeWeeks: c.activeWeeks,
      primaryReasonFa: reason, allReasonsFa: [reason, ...c.rejectionReasons.map(labReasonFa), ...(confirmed ? [labReasonFa(confirmed.reasonCode)] : [])],
    };
    const cells: PlateauGridDisplayCell[] = s.evaluatedCells.map(x => ({
      executionKey: x.executionKey, slMode: x.slMode, exitModel: x.exitModel,
      status: x === s.winner ? 'winner' : x.eligible ? 'qualified' : x.support.passed ? 'rejected' : 'missing_data',
      netMoney: x.net.netMoney, ci95Low: x.ci95Low, weakHalfMeanNetR: x.weakHalfMeanNetR,
      worstStressMeanNetR: x.worstStressMeanNetR, pfLabel: String(x.net.pfValue ?? '—'),
      commonN: Math.min(x.support.closedCount, ...[...x.plateau.exitPeerResults, ...x.plateau.stopPeerResults].map(p => p.commonN)),
      reasonFa: x.rejectionReasons.map(labReasonFa).join(' · ') || 'عبور',
    }));
    const members = new Set(c.memberOpportunityKeys);
    const matching = [...dev.facts.values()].filter(f => members.has(f.opportunityKey));
    const names = [...new Set(matching.map(f => f.nodeTypeKey ?? 'نامعلوم'))];
    return {
      row, cells, names, rule, runnerUp: s.runnerUp?.executionKey, winner: s.winner?.executionKey,
      decidedBy: s.decidedBy && labReasonFa(s.decidedBy), slMode: c.slMode, exitModel: c.exitModel, confirmation: confirmed
    };
  });
}

export function discoveryRows(input: ResearchInput, end: number) {
  const rows = sliceDatasetAsOf({
    rows: input.rows, startMs: input.originMs, endMs: end, purgeMs: 0, mode: 'discovery',
    eligibleSlMaskById: Object.fromEntries(input.rows.map(r => [r.id, resolveEligibleSlModesAtEntry(r, input.profile.money.minStopPips).eligibleSlModes]))
  }).rows;
  return rows;
}

export function inspectRule(input: ResearchInput, rule: FrozenRuleEntry, end: number) {
  const index = indexRows(input, discoveryRows(input, end));
  const table = buildModelOutcomes({
    setups: [...index.setups.values()], symbol: input.symbol, money: input.profile.money,
    cutoffExclusiveMs: end, allowedSlModes: [rule.slMode], allowedExitModels: [rule.exitModel]
  });
  const candidates = [...table.cells.values()][0].trades.flatMap(t => {
    const f = index.facts.get(t.opportunityKey)!;
    if (!index.eligible[f.opportunityKey].includes(rule.slMode)) return [];
    const status = matchesPattern(rule.rule, f, { slMode: rule.slMode, sessionHoursById: sessions }).status;
    return status === 'unknown' ? [] : [{ ...t, tfTag: f.tfTag, isBuy: f.isBuy, axes: { membership: status } }];
  });
  const contrast = buildConditionContrast({ rows: candidates, testedAxis: 'membership', treatedValue: 'match' });
  const labels: Record<string,string> = {
    trend:'روند', minRoomR:'فضای حرکت', launchedFromHtf:'شروع از تایم بالاتر', noSpikeApproach:'ورود بدون جهش',
    sessionId:'جلسه', side:'جهت', tfTag:'تایم‌فریم', exactNodeTypeKey:'نوع ناحیه', nodeRoles:'نقش',
    refTfs:'تایم مرجع', exactSwapGen:'نسل تبدیل', minSwapGen:'حداقل نسل تبدیل', ancestors:'زنجیره', nestedParents:'والد تودرتو'
  };
  const without = new Map<string, typeof rule.rule>();
  for (const key of Object.keys(rule.rule)) {
    if (key === 'context' || key === 'version') continue;
    const reduced = { ...rule.rule };
    Reflect.deleteProperty(reduced, key);
    without.set(key, reduced);
  }
  for (const key of Object.keys(rule.rule.context ?? {})) {
    const context = { ...rule.rule.context };
    Reflect.deleteProperty(context, key);
    without.set(key, { ...rule.rule, context });
  }
  const conditions = [...without].map(([key,reduced]) => {
    const rows = candidates.filter(t => matchesPattern(reduced, index.facts.get(t.opportunityKey)!,
      { slMode: rule.slMode, sessionHoursById: sessions }).status === 'match')
      .map(t => ({ ...t, axes: { [key]: t.axes.membership } }));
    const result = buildConditionContrast({ rows, testedAxis:key, treatedValue:'match' });
    return { label:labels[key] ?? key, treated:result.treatedCount, controls:result.controlCount, delta:result.meanNetRDiff };
  });
  const sample = candidates.filter(t => t.isClosed && t.axes.membership === 'match');
  return {
    wins: sample.filter(t => t.netMoney > 0).slice(0, 5), losses: sample.filter(t => t.netMoney < 0).slice(0, 5),
    conditions, delta: contrast.meanNetRDiff
  };
}

export function runToday(input: ResearchInput, report?: Progress) {
  const { originMs, cutoffMs, profile } = input;
  const schedule = buildSchedule({ originMs, researchEndMs: cutoffMs, profile });
  if (!schedule.todayWindow) return null;
  const { result, rules, dev } = fit(input, schedule.todayWindow, undefined, true, report);
  const risk = result.prunedBasket.riskResult;
  const approved = new Set(result.confirmation.acceptedExecutionKeys);
  const alternatives = (['conservative', 'max_coverage'] as const).map(policy => ({
    policy, keys: (result.alternativeOrders[policy] ?? []).filter(key => approved.has(key))
  }));
  const available = result.shortlistResult.shortlist.filter(s => approved.has(s.executionKey))
    .map(({ executionKey, rule, slMode, exitModel }) => ({ executionKey, rule, slMode, exitModel }));
  return {
    rules, alternatives, available, registry: result.registry, details: summaries(result, dev),
    stopReason: result.stopReason, end: result.discoveryEffectiveEndMs,
    netMoney: rules.length ? risk.finalBalance - profile.money.startingBalance : 0,
    maxDdMoney: rules.length ? (risk.measuredEquityDdMoney ?? risk.maxRealizedDdMoney) : 0,
    maxOpenRisk: risk.maxObservedOpenRisk, rejected: risk.rejected.length,
    contribution: rules.map(r => ({ key: r.executionKey, net: risk.accepted.filter(t => t.ownerExecutionKey === r.executionKey && t.isClosed).reduce((a, t) => a + t.netMoney, 0) })),
    previewOnly: result.previewOnly
  };
}

export type ResearchTask = 'today' | `history:${number}` | `transfer:${NodeFamily}:${number}`;
export type UnitOutput = {today:ReturnType<typeof runToday>} | {step:ReturnType<typeof computeStep>};
export function performTask(input:ResearchInput,task:ResearchTask,report?:Progress):UnitOutput {
  if (input.rows.some(r=>r.entryTimeMs>=input.cutoffMs || r.entryTimeMs<input.originMs))
    throw new Error('داده خارج از بازهٔ پژوهش است.');
  if (task==='today') return {today:runToday(input,report)};
  const parts=task.split(':');
  return {step:computeStep(input,Number(parts[parts.length-1]),parts.length===3 ? parts[1] as NodeFamily : undefined,report)};
}

export function researchPlan(input:ResearchInput) {
  const {profile,originMs,cutoffMs}=input;
  const {steps}=buildSchedule({originMs,researchEndMs:cutoffMs,profile});
  const present=new Set(input.rows.flatMap(r=>classifyNodeFamilies(extractNodeRoles(r))));
  const families=steps.length ? profile.familyOrder.filter(f=>present.has(f)) : [];
  const tasks:ResearchTask[]=['today'];
  for(const w of steps) tasks.push(`history:${w.stepIndex}`);
  for(const f of families) for(const w of steps) tasks.push(`transfer:${f}:${w.stepIndex}`);
  return {steps,families,tasks};
}

export interface ResearchOptions {
  signal?:AbortSignal; concurrency?:number; progress?:(value:number)=>void;
  execute?:(task:ResearchTask,report:Progress)=>Promise<UnitOutput>;
  initialUnits?:ReadonlyMap<string,UnitOutput>;
  onUnitComplete?:(key:string,output:UnitOutput)=>Promise<void>|void;
}
export async function research(input:ResearchInput,options:ResearchOptions={}) {
  if(input.rows.some(r=>r.entryTimeMs>=input.cutoffMs || r.entryTimeMs<input.originMs))
    throw new Error('داده خارج از بازهٔ پژوهش است.');
  const {profile}=input;
  const {steps,families,tasks}=researchPlan(input);
  const units=new Map(options.initialUnits);
  for(const [key,value] of units) {
    if(!tasks.includes(key as ResearchTask) || !(key==='today' ? 'today' in value : 'step' in value))
      throw new Error('گام ذخیره‌شده با برنامهٔ پژوهش سازگار نیست.');
  }
  const total=tasks.length;
  const partial = new Map<ResearchTask, number>();
  let last = 0;
  function update(task: ResearchTask, pct: number) {
    if (!options.progress || options.signal?.aborted || pct <= (partial.get(task) ?? 0)) return;
    partial.set(task, pct);
    const sum = tasks.reduce((n, id) => n + (partial.get(id) ?? 0), 0);
    const value = Math.floor(9.9 * sum / total) / 10;
    if (value > last) options.progress(last = value);
  }
  for(const id of tasks) if(units.has(id)) update(id,100);
  const pool = await runAdaptiveWorkerPool({
    tasks: tasks.filter(id=>!units.has(id)).map(id => ({ id })), signal: options.signal,
    maxConcurrency: options.concurrency ?? 1, executor: async ({ id }) => {
      if (options.signal?.aborted) throw new Error('لغو شد');
      const report = (pct: number) => update(id, pct);
      const value = options.execute ? await options.execute(id, report) : performTask(input, id, report);
      if(options.signal?.aborted) throw new Error('لغو شد');
      await options.onUnitComplete?.(id,value);
      units.set(id,value);
      update(id, 100);
      return value;
    }
  });
  const first=units.get('today')!;
  if(!('today' in first)) throw new Error('گام امروز پیدا نشد');
  const today=first.today ? {...first.today,details:first.today.details.map(d=>({...d}))} : first.today;
  function collect(prefix:string,family?:NodeFamily) {
    return mergeSteps(input,steps.map(w=>{
      const value=units.get(prefix+':'+w.stepIndex)!;
      if(!('step' in value)) throw new Error('گام نامعتبر');
      return value.step;
    }),family);
  }
  const history=collect('history').history;
  const runs:TransferFamilyRunInput[]=families.map(f=>collect('transfer:'+f,f).transfer!);
  const transfer = evaluateFamilyTransfer({
    runs, seed: profile.bootstrapSeed, minFamilyTrades: profile.thresholds.minTransferFamilyTrades,
    minFamilies: profile.thresholds.minTransferFamilies, minWeeks: profile.thresholds.minTransferWeeks
  });
  // Only actual owners in the past frozen ledgers may populate these columns.
  // Never apply today's basket retrospectively to manufacture out-of-sample results.
  if (today) {
    const byKey = (trades: readonly { ownerExecutionKey: string; netMoney: number }[]) => {
      const sums = new Map<string, number>();
      for (const t of trades) sums.set(t.ownerExecutionKey, (sums.get(t.ownerExecutionKey) ?? 0) + t.netMoney);
      return sums;
    };
    const external = byKey(history.completeLedger.closedTrades);
    const transferred = byKey(runs.flatMap(r => r.trades.filter(t => t.isClosed && assignEventFamily(t.families) === r.excludedFamily)));
    for (const d of today.details) d.row = {
      ...d.row, oosNetMoney: external.get(d.row.executionKey) ?? null,
      transferNetMoney: transferred.get(d.row.executionKey) ?? null
    };
  }
  const stress = buildStressReport({
    trades: history.completeLedger.closedTrades,
    commissionPerLot: profile.money.commissionPerLot, pipValuePerStdLot: profile.money.pipValuePerStdLot
  });
  options.progress?.(100);
  return {
    today, history, transfer, stress, selectedKeys: today?.rules.map(r => r.executionKey) ?? [],
    previewOnly: today?.previewOnly ?? true, counts: today?.registry.stageCounts,
    signature: profile.signature, peakConcurrency: pool.peakConcurrency
  };
}
export type ResearchResult = Awaited<ReturnType<typeof research>>;
