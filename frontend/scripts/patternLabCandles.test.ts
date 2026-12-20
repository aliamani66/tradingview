import { execFileSync } from 'node:child_process';
import { it, expect } from 'vitest';
import { backtestApi } from '../src/flagpro/backtest/backtestApi';
import { runBacktestSync } from '../src/flagpro/backtest/runner';
import { runToSnapshot } from '../src/flagpro/dashboard/dataSource';
import { buildDashboardJournalCsv, extractDashboardBasketFromScenario } from '../src/flagpro/dashboard/FlagProDashboardApp';
import { buildZoneLockFromRules } from '../src/flagpro/ui/zoneLockSummary';
import { admitPatternTrades } from '../src/flagpro/engine/tradeSimulator';
import { computePortfolioSimulation } from '../src/flagpro/dashboard/analyticsEngine';
import { createDefaultPatternLabConfig } from '../src/flagpro/dashboard/patternLab/config';
import { buildResearchProfile } from '../src/flagpro/dashboard/patternLab/profile';
import { replayRules } from '../src/flagpro/dashboard/patternLab/research';
import { compareSpread } from '../src/flagpro/dashboard/patternLab/spreadExperiment';

it.runIf(process.env.PL_REAL === '1')('replays real M1 under the current engine and round-trips a diagnostic rule',async()=>{
  const run=(await backtestApi.listRuns('EURUSD')).find(r=>r.status==='completed' && r.stepSec===60)!;
  const raw=runToSnapshot({...run,trades:[]});
  const day=86400000;
  const fromMs=run.fromMs+90*day, toMs=fromMs+2*day;
  const spec={id:'local',symbol:run.symbol,fromMs,toMs,warmupMs:2*day,runoffMs:0,stepSec:60 as const,
    spreadPips:run.spreadPips,htfAlignment:run.htfAlignment,digits:raw.digits,pointSize:raw.pointSize,settings:raw.activeSettings};
  const m1=await backtestApi.loadM1(run.symbol,fromMs-spec.warmupMs,toMs-1);
  expect(m1.length).toBeGreaterThan(1000);
  const generate=(m:number)=>runBacktestSync({spec:{...spec,spreadPips:spec.spreadPips*m},m1}).trades;
  const rows=generate(1);
  const withLineage=rows.filter(t=>t.passport?.lineage?.version===1);
  console.log('current lineage',withLineage.length,'of',rows.length);
  expect(withLineage.length).toBe(rows.length);
  const config=createDefaultPatternLabConfig();
  const profile=buildResearchProfile({...config,risk:{maxOpenRisk:{unit:'pct',value:5},maxEquityDrawdown:{unit:'pct',value:20}}});
  const input={runId:spec.id,symbol:spec.symbol,originMs:fromMs,cutoffMs:toMs,profile,rows};
  const rule={executionKey:'probe',rule:{version:1 as const,context:{side:'BUY' as const}},slMode:'fixed_pips' as const,exitModel:'scale_out_be' as const};
  const replay=replayRules(input,[rule]);
  console.log('candles, setups, admitted',m1.length,rows.length,replay.accepted.length);
  expect(replay.accepted.length).toBeGreaterThan(0);
  const zoneLock=buildZoneLockFromRules([{id:rule.executionKey,grouping:'exact',side:'ALL',selectedZoneKeys:[],
    allowedTfs:[...new Set(rows.map(t=>t.tfTag))],allowedHours:Array.from({length:24},(_,i)=>i),patternRule:rule.rule,
    slMode:rule.slMode,exitModel:rule.exitModel,patternRisk:{version:1,order:'entry_then_opportunity',money:profile.money,
      maxOpenRisk:{unit:'PCT',value:5},maxEquityDd:{unit:'PCT',value:20}}}],null,1);
  const python=process.platform==='win32'?'../backend/.venv/Scripts/python.exe':'../backend/.venv/bin/python';
  const restored=extractDashboardBasketFromScenario(JSON.parse(execFileSync(python,['../backend/tests/pattern_lab_scenario_probe.py'],{
    input:JSON.stringify({id:'local',name:'probe',settingsPatch:{zoneLock}}),encoding:'utf8'})));
  expect(restored.basketRules[0].patternRisk).toEqual(zoneLock?.rules?.[0].patternRisk);
  const dashboard=computePortfolioSimulation(rows,{...profile.money,exitModel:rule.exitModel,zoneFilter:restored.zoneLock});
  const chart=admitPatternTrades(rows,{...raw.activeSettings,zoneLock:restored.zoneLock});
  const ids=replay.accepted.map(t=>t.setupId).sort();
  expect(chart.map(t=>t.id).sort()).toEqual(ids);
  expect(dashboard.evaluatedTrades.map(t=>t.setup.id).sort()).toEqual(ids);
  const moneyById=new Map(dashboard.evaluatedTrades.map(t=>[t.setup.id,t.netMoney]));
  for (const trade of replay.accepted.filter(t=>t.isClosed)) {
    expect(moneyById.get(trade.setupId)).toBeCloseTo(trade.netMoney,8);
  }
  const journal=buildDashboardJournalCsv(run.symbol,dashboard.evaluatedTrades,raw.digits);
  expect(journal.split('probe').length-1).toBe(ids.length);
  const stress=compareSpread(input,[rule],generate);
  console.log('spread',stress.status,stress.baseline?.tradeCount,stress.plus25?.tradeCount,stress.plus50?.tradeCount);
  expect(stress.status).toBe('ok');
},600000);
