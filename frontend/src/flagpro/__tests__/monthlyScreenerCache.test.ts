import { describe, expect, it, vi } from 'vitest';
import * as analytics from '../dashboard/analyticsEngine';
import * as entryCtx from '../engine/entryContextEngine';
import { screenMonthlyZonesAndChains as screen, buildAutoMonthlyScreenerConfig, prepareMonthlyScreenerSplit,
  MONTHLY_SCREENER_TRACKS_ORDER } from '../dashboard/monthlyConsistentScreener';
import { allModes, makeTrade, MONEY_CFG } from './fixtures/monthlyTrades';
import { runMonthlyScreenerWorkerTask, type ValidationWorkerLike } from '../dashboard/validationWorkerClient';
import { handleValidationWorkerMessage } from '../dashboard/validation.worker';

const day = 86400000;
function sample() {
  const minTimeMs = Date.UTC(2024,0,1);
  const maxTimeMs = minTimeMs + 420 * day;
  const rawPool = Array.from({length:420}, (_,i) => makeTrade({
    id:'trade-'+i, entryTimeMs:minTimeMs + i*day, fixedExitMs:minTimeMs+(i+1)*day+3600000,
    nodeTypeKey: i%7 ? 'M5 ▲ Origin' : 'M5 ▼ DP', conciseRole:i%7?'Origin':'DP', isBuy:!!(i%7),
    hitTPByMode:{...allModes(i%5 && i%7 ? 6 : 0), pure_atr:i%3 ? 5 : 0, fixed_pips: i%4 ? 3 : 0},
    parents:[{tf:'1h',tfTag:'H1',role:i%3 ? 'Origin':'DP',aligned:i%4!==0}],
    wallDistPrice:i%3 ? 12 : 1,
  }));
  const {devPool,cutoffMs,vaultPool}=prepareMonthlyScreenerSplit({rawPool,minTimeMs,maxTimeMs,vaultMonths:2});
  const config={...buildAutoMonthlyScreenerConfig({minTimeMs,cutoffMs}),minTrainTrades:8,
    minActiveMonths:2,minProfitableMonthsPct:30,minHighWrPct:35,includeChains:true};
  return {devPool,cutoffMs,minTimeMs,config,moneyCfg:MONEY_CFG,vaultPool};
}

describe('monthly screening parity and bounded cache',()=>{
  it('matches the complete five reports for fixed lots, swap, fixed risk, filters and threshold changes',()=>{
    const {vaultPool,...input}=sample();
    expect(vaultPool.length).toBeGreaterThan(0);
    const vaultIds=new Set(vaultPool.map(t=>t.id));
    for (const exitSearchScope of ['pure_rr','with_partials','fixed_current'] as const) {
      for (const moneyCfg of [MONEY_CFG,{...MONEY_CFG,lotSize:.03,commissionPerLot:7,swapBuyPerLotPerNight:3},
         {...MONEY_CFG,sizingMode:'fixed_risk_usd' as const,riskPerTradeUsd:42,commissionPerLot:5,swapSellPerLotPerNight:4}]) {
        const p={...input,config:{...input.config,exitSearchScope},moneyCfg};
        const expected=screen({...p,useMatrix:false});
        const actual=screen(p);
        expect(actual).toStrictEqual(expected);
        for (const track of MONTHLY_SCREENER_TRACKS_ORDER) {
          expect(actual.tracks[track].rows.length).toBeGreaterThan(0);
          for (const row of actual.tracks[track].rows)
            expect(row.matchedDevTradeIds.some(id=>vaultIds.has(id))).toBe(false);
        }
      }
    }
  },60000);

  it('skips full simulations on rejected pairs, reuses columns, invalidates money and cutoff',()=>{
    const {vaultPool,...input}=sample();
    const sim=vi.spyOn(analytics,'computePortfolioSimulation');
    const fill=vi.spyOn(analytics,'scanPortfolioOutcomes');
    try {
      const strict={...input.config,minTrainTrades:10000};
      const first=screen({...input,config:strict,useMatrix:false});
      expect(sim.mock.calls.length).toBeGreaterThan(0);
      sim.mockClear();
      expect(screen({...input,config:strict})).toStrictEqual(first);
      expect(sim).not.toHaveBeenCalled();
      expect(fill.mock.calls.length).toBeGreaterThan(0);
      fill.mockClear();
      const p={...input,config:{...strict,grouping:'exact' as const,minHighWrPct:91}};
      expect(screen(p)).toStrictEqual(screen({...p,useMatrix:false}));
      expect(fill).not.toHaveBeenCalled();
      const moneyCfg={...input.moneyCfg,commissionPerLot:19};
      screen({...p,moneyCfg});
      expect(fill.mock.calls.length).toBeGreaterThan(0);
      fill.mockClear();
      screen({...p,moneyCfg,cutoffMs:p.cutoffMs-1});
      expect(fill.mock.calls.length).toBeGreaterThan(0);
      expect(fill.mock.calls.every(([pool])=>pool.length===input.devPool.length)).toBe(true);
    } finally {vi.restoreAllMocks();}
  });

  it('reuses unchanged passing reports without sharing mutable rows or confusing filtered subsets',()=>{
    const {vaultPool,...input}=sample();
    const config={...input.config,exitSearchScope:'pure_rr' as const,minHighWrPct:2};
    const p={...input,config};
    const next={...input,config:{...config,minHighWrPct:3}};
    const expected=screen({...next,useMatrix:false});
    const sim=vi.spyOn(analytics,'computePortfolioSimulation');
    try {
      const first=screen(p);
      const count=sim.mock.calls.length;
      expect(count).toBeGreaterThan(0);
      first.highWrRows[0].matchedDevTradeIds.length=0;
      first.highWrRows[0].monthlyCells[0].netMoney=987654;
      sim.mockClear();
      expect(screen(next)).toStrictEqual(expected);
      expect(sim.mock.calls.length).toBeLessThan(count);
      const subset={...input,config:{...config,side:'BUY' as const}};
      expect(screen(subset)).toStrictEqual(screen({...subset,useMatrix:false}));
    } finally {vi.restoreAllMocks();}
  });

  it('keeps only a matching dev worker and sends no vault or repeated pool',async()=>{
    const {vaultPool,...input}=sample();
    const sent:number[]=[];
    const terminated=vi.fn();
    const factory=vi.fn(():ValidationWorkerLike=>({
      onmessage:null,onerror:null,terminate:terminated,
      postMessage(msg){
        if(msg.type!=='monthly_screener') throw Error(msg.type);
        sent.push(msg.payload.devPool.length);
        handleValidationWorkerMessage(structuredClone(msg),data=>this.onmessage?.({data} as MessageEvent<typeof data>));
      },
    }));
    const opts={workerFactory:factory,monthlySource:input.devPool,monthlyScope:'run-v1'};
    const second={...input,config:{...input.config,minHighWrPct:98}};
    expect(await runMonthlyScreenerWorkerTask(input,opts)).toStrictEqual(screen({...input,useMatrix:false}));
    expect(await runMonthlyScreenerWorkerTask(second,opts)).toStrictEqual(screen({...second,useMatrix:false}));
    expect(factory).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([input.devPool.length,0]);
    await runMonthlyScreenerWorkerTask(input,{...opts,monthlyScope:'run-v2'});
    expect(terminated).toHaveBeenCalledOnce();
    expect(sent[2]).toBe(input.devPool.length);
  });

  it('precomputes roomR at most once per trade/slMode and keeps 100% parity across groupings and rich motifs', () => {
    const minTimeMs = Date.UTC(2024, 0, 1);
    const maxTimeMs = minTimeMs + 360 * day;
    const rawPool = Array.from({ length: 360 }, (_, i) => {
      const base = makeTrade({
        id: 'rich-' + i,
        entryTimeMs: minTimeMs + i * day,
        fixedExitMs: minTimeMs + (i + 1) * day + 3600000,
        nodeTypeKey: i % 3 === 0 ? 'M5 ▲ Origin(H1)' : i % 3 === 1 ? 'M5 ▲ Swap1[Flag]' : 'M1 ▼ DP',
        conciseRole: i % 3 === 0 ? 'Origin' : i % 3 === 1 ? 'Swap1[Flag]' : 'DP',
        isBuy: i % 3 !== 2,
        hitTPByMode: { ...allModes(i % 4 ? 6 : 0), pure_atr: i % 3 ? 4 : 0, fixed_pips: i % 5 ? 3 : 0 },
        parents: [
          { tf: '1h' as const, tfTag: 'H1', role: i % 2 ? 'Origin' : 'DP', aligned: true },
          { tf: '1h' as const, tfTag: 'H1', role: 'Origin', aligned: true }, // duplicate parent on same trade
          ...(i % 2 === 0 ? [{ tf: '15m' as const, tfTag: 'M15', role: 'LS', aligned: i % 4 === 0 }] : []),
        ],
        wallDistPrice: i % 5 === 0 ? null : i % 2 === 0 ? 12 : 2.5,
      });
      if (base.identity) {
        base.identity.swapGeneration = i % 3 === 1 ? 1 : 0;
        base.identity.swapSourceRole = i % 3 === 1 ? 'Flag' : '';
        base.identity.mouthParentTfTag = i % 4 === 0 ? 'H1' : '';
        base.identity.dpRefTfTag = i % 5 === 0 ? 'M15' : '';
      }
      if (base.passport) {
        base.passport.anchorIp = i % 3 === 0 ? ({ tfLabel: 'H1+M15', isHigh: false, price: 100, timestampMs: minTimeMs, relation: 'LS_BEFORE_IP' } as const) : null;
        base.passport.causalChainNodes = i % 2 === 0 ? ['H1 ▲ Origin', 'M5 ▲ Flag'] : ['M5 ▲ Flag'];
      }
      return base;
    });
    const { devPool, cutoffMs } = prepareMonthlyScreenerSplit({ rawPool, minTimeMs, maxTimeMs, vaultMonths: 2 });
    const baseCfg = {
      ...buildAutoMonthlyScreenerConfig({ minTimeMs, cutoffMs }),
      minTrainTrades: 6,
      minActiveMonths: 2,
      minProfitableMonthsPct: 30,
      minHighWrPct: 35,
      includeChains: true,
    };

    const roomSpy = vi.spyOn(entryCtx, 'resolveRoomRForSlMode');
    try {
      for (const grouping of ['core_role', 'tf_role_family', 'exact'] as const) {
        const p = { devPool, minTimeMs, cutoffMs, config: { ...baseCfg, grouping }, moneyCfg: MONEY_CFG };
        const expected = screen({ ...p, useMatrix: false });
        roomSpy.mockClear();
        const actual = screen(p);
        expect(actual).toStrictEqual(expected);
        // Must precompute at most once per (trade, slMode) on first grouping, and 0 on subsequent groupings!
        const maxCalls = grouping === 'core_role' ? devPool.length * 4 : 0;
        expect(roomSpy.mock.calls.length).toBeLessThanOrEqual(maxCalls);
      }
    } finally {
      roomSpy.mockRestore();
    }
  }, 60000);
});
