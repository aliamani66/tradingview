import { it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DashboardPatternLabTab } from '../src/flagpro/dashboard/DashboardPatternLabTab';
import { backtestApi } from '../src/flagpro/backtest/backtestApi';
import { runToSnapshot } from '../src/flagpro/dashboard/dataSource';
import { buildLabSource } from '../src/flagpro/dashboard/patternLab/source';
import { splitPatternLabDataset } from '../src/flagpro/dashboard/patternLab/split';
import { createDefaultPatternLabConfig } from '../src/flagpro/dashboard/patternLab/config';
import { buildResearchProfile } from '../src/flagpro/dashboard/patternLab/profile';
import { research, runToday } from '../src/flagpro/dashboard/patternLab/research';

it.runIf(process.env.PL_REAL === '1')('checks completed local backtest through the dashboard pipeline', async () => {
  const runs = await backtestApi.listRuns();
  const chosen = runs.filter(r=>r.status==='completed' && r.symbol==='EURUSD').sort((a,b)=>a.fromMs-b.fromMs)[0];
  expect(chosen).toBeDefined();
  const chooser=renderToStaticMarkup(React.createElement(DashboardPatternLabTab,{runs,onChooseRun:()=>{}}));
  expect(chooser).toContain('انتخاب EURUSD');
  const run = await backtestApi.getRun(chosen.id,{includeCarry:false});
  const raw = runToSnapshot(run);
  const split = splitPatternLabDataset({pool: raw.allEvaluatedTrades?.length ? raw.allEvaluatedTrades : raw.trades, minTimeMs:raw.minTimeMs,maxTimeMs:raw.maxTimeMs});
  const check=buildLabSource({run,rawSnapshot:raw,sourceKind:'run',loadGeneration:1,activeRunId:run.id,activeLoadGeneration:1,requestId:'local',allowedMaxTimeMs:split.cutoffMs});
  console.log('source',run.trades.length,split.devDataset.rows.length,split.vaultRows.length,check.quality,check.blockerCode);
  expect(check.canStart).toBe(true);
  expect(check.quality.missingIdentityCount).toBe(0);
  expect(check.quality.duplicateIdCount).toBe(0);
  const hourly=process.env.PL_HOURLY === '1';
  const config=createDefaultPatternLabConfig(hourly ? {sizingMode:'fixed_risk_usd',riskPerTradeUsd:10} : undefined);
  if (hourly) config.allowedTimeframes=['1h'];
  const profile=buildResearchProfile({...config,risk:{maxOpenRisk:{unit:'pct',value:5},maxEquityDrawdown:{unit:'pct',value:20}}});
  const input={runId:run.id,symbol:run.symbol,originMs:raw.minTimeMs,cutoffMs:split.cutoffMs,profile,rows:split.devDataset.rows};
  const selected=renderToStaticMarkup(React.createElement(DashboardPatternLabTab,{runs,onChooseRun:()=>{},liveContext:{
    runId:run.id,runName:run.id,symbol:run.symbol,sourceMarket:'local',isRunSource:true,lockboxEnabled:true,
    minTimeMs:raw.minTimeMs,maxTimeMs:split.cutoffMs-1,vaultEndMs:split.exclusiveEndMs,
    moneyCfg:{...profile.money,exitModel:'scale_out_be'},sourceCheck:check,devTrades:input.rows,exposureStatus:'unknown',
    onPreview:()=>{},onExposure:()=>{},globalOverride:false,saveScenario:async()=>{throw new Error('read only')}
  }}));
  expect(selected).toContain('فرصت‌های بخش پژوهش پیش از آزمون');
  const startButton=selected.match(/<button[^>]*aria-label="کشف و ساخت خودکار سبد"[^>]*>/)?.[0];
  expect(startButton).toBeDefined();
  expect(startButton).not.toContain(' disabled=');
  console.log('menu rows',selected.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1].match(/<tr>/g)?.length);
  if (hourly || process.env.PL_SAMPLE === '1') {
    const sample={...input,rows:input.rows.filter((t,i)=>hourly ? t.tf==='1h' : i%100===0)};
    console.log('profile',profile.money.sizingMode,profile.allowedTimeframes,sample.rows.length);
    expect(sample.rows.length).toBeGreaterThan(0);
    const result=await research(sample,{progress:p=>console.log('progress',p)});
    console.log('sample',sample.rows.length,result.history.completeStepsCount,result.transfer.familyRows.length,result.counts,result.selectedKeys.length);
    expect(result.history.completeStepsCount).toBeGreaterThan(0);
    expect(result.transfer.familyRows.length).toBeGreaterThan(0);
    expect(result.counts?.pairsTested).toBeGreaterThan(0);
    return;
  }
  const today=runToday(input);
  console.log('today',today?.registry.stageCounts,today?.rules.length,today?.stopReason,process.resourceUsage().maxRSS);
  expect(today?.registry.stageCounts.pairsTested).toBeGreaterThan(0);
},1200000);
