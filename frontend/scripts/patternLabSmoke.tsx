import React from 'react';
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/flagpro/dashboard/dashboard.css';
import { DashboardPatternLabTab } from '../src/flagpro/dashboard/DashboardPatternLabTab';
import { buildFullSpanPatternLabFixture } from '../src/flagpro/__tests__/fixtures/patternLab';
import { splitPatternLabDataset } from '../src/flagpro/dashboard/patternLab/split';
import { buildLabSource } from '../src/flagpro/dashboard/patternLab/source';
import { runToSnapshot } from '../src/flagpro/dashboard/dataSource';
import { backtestApi } from '../src/flagpro/backtest/backtestApi';

const f = buildFullSpanPatternLabFixture();
const end = f.researchEndMs + Math.round((f.researchEndMs - f.originMs) / 4);
const vault = f.setups.slice(0, 40).map(t => ({
  ...t, id: 'v' + t.id, entryTimeMs: t.entryTimeMs + f.researchEndMs - f.originMs,
  slModes: Object.fromEntries(Object.entries(t.slModes).map(([m, c]) => [m, Object.fromEntries(Object.entries(c).map(([k, v]) => [k,
    typeof v === 'number' && k.endsWith('TimeMs') && v > 0 ? v + f.researchEndMs - f.originMs : v]))]))
}));
const run = { id: 'fixture', rawStatus: 'completed', status: 'completed', symbol: 'EURUSD', meta: {}, trades: [], fromMs: f.originMs, toMs: end, stepSec: 60, spreadPips: 1, createdAtMs: 1, tradesCount: f.setups.length };
const rawSnapshot = { ...runToSnapshot(run), trades: f.setups, allEvaluatedTrades: f.setups };
const split = splitPatternLabDataset({ pool: [...f.setups, ...vault], minTimeMs: f.originMs, maxTimeMs: end });
const sourceCheck = buildLabSource({ run, rawSnapshot, sourceKind: 'run', loadGeneration: 1, requestId: 'smoke', allowedMaxTimeMs: split.cutoffMs });
const root=createRoot(document.getElementById('lab')!);
if (location.search === '?backend') {
  root.render(<p>در حال دریافت بک‌تست محلی EURUSD</p>);
  void (async()=>{
    const runs=await backtestApi.listRuns('EURUSD');
    const chosen=runs.filter(r=>r.status==='completed').sort((a,b)=>a.fromMs-b.fromMs)[0];
    if (!chosen) throw new Error('اجرای کامل یافت نشد');
    const run=await backtestApi.getRun(chosen.id,{includeCarry:false});
    const rawSnapshot=runToSnapshot(run);
    const split=splitPatternLabDataset({pool:rawSnapshot.allEvaluatedTrades??rawSnapshot.trades,
      minTimeMs:rawSnapshot.minTimeMs,maxTimeMs:rawSnapshot.maxTimeMs});
    const sourceCheck=buildLabSource({run,rawSnapshot,sourceKind:'run',loadGeneration:1,requestId:'local',
      allowedMaxTimeMs:split.cutoffMs});
    root.render(<DashboardPatternLabTab liveContext={{
      sourceCheck,runId:run.id,runName:run.symbol+' · '+run.trades.length,symbol:run.symbol,isRunSource:true,
      sourceMarket:'local',lockboxEnabled:true,minTimeMs:rawSnapshot.minTimeMs,maxTimeMs:split.cutoffMs-1,
      vaultEndMs:split.exclusiveEndMs,exposureStatus:'unknown',devTrades:split.devDataset.rows,
      moneyCfg:{...f.moneyConfig,startingBalance:200,sizingMode:'fixed_risk_usd',riskPerTradeUsd:10,
        lotSize:0.06,commissionPerLot:6,pipValuePerStdLot:10,minStopPips:0,swapBuyPerLotPerNight:0,swapSellPerLotPerNight:0},
      onPreview:()=>{},onExposure:()=>{},globalOverride:false,
      saveScenario:async()=>{throw new Error('ذخیره در آزمون غیرفعال است')}
    }}/>);
  })().catch(error=>root.render(<p>{String(error)}</p>));
} else root.render(<DashboardPatternLabTab liveContext={{
  runId: run.id, runName: 'دادهٔ آزمایشی', symbol: run.symbol, isRunSource: true, sourceCheck,
  sourceMarket: 'fixture', lockboxEnabled: true, minTimeMs: f.originMs, maxTimeMs: split.cutoffMs - 1,
  vaultEndMs: end + 1, exposureStatus: 'unknown', moneyCfg: f.moneyConfig, devTrades: split.devDataset.rows,
  readVaultTrades: () => split.vaultRows, onPreview: () => { }, onExposure: () => { }, globalOverride: false,
  saveScenario: async () => { throw new Error('ذخیره در محیط آزمایش غیرفعال است.'); }
}} />);
