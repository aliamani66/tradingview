import { describe, expect, it } from 'vitest';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { STOP_LOSS_MODES_ORDER, type StopLossMode } from '../types';
import type { ExitStrategyModel } from '../dashboard/analyticsEngine';
import type { CompactOutcomeTrade, ModelOutcomeCell } from '../dashboard/patternLab/outcomes';
import {
  buildShortlist,
  selectStableModel,
  type SetupModelCandidateInput,
} from '../dashboard/patternLab/shortlist';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import type { PatternRuleV1 } from '../engine/patternRule';

const MON_W1 = Date.UTC(2025, 0, 6, 0, 0, 0);
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const START = MON_W1;
const END = MON_W1 + 16 * WEEK;
const MID = MON_W1 + 8 * WEEK;

const DEFAULT_RULE: PatternRuleV1 = {
  version: 1,
  nodeRoles: ['DP'],
};

function makeCellTrades(
  slMode: StopLossMode,
  exitModel: ExitStrategyModel,
  baseR: number,
  spreadR = 0.25,
  count = 24
): CompactOutcomeTrade[] {
  // Spread across 16 weeks, 2 months+, positive in H1 & H2, resilient to top-1/top-3/month drop and costs
  return Array.from({ length: count }, (_, i) => {
    const weekIdx = i % 16;
    const isH2 = weekIdx >= 8;
    const entry = MON_W1 + weekIdx * WEEK + (i >= 16 ? DAY : 0);
    // Vary weekly R deterministically so bootstrap has non-zero variance
    const r = baseR + ((weekIdx % 3) - 1) * spreadR + (isH2 ? 0.02 : 0);
    const riskMoney = 10;
    const netMoney = r * riskMoney;
    return {
      setupId: `s_${i}`,
      opportunityKey: `o_${i}`,
      entryTimeMs: entry,
      exitTimeMs: entry + 6 * 3600_000,
      isClosed: true,
      appliedLot: 0.1,
      riskMoney,
      netMoney,
      netR: r,
      invalidRisk: false,
      slMode,
      exitModel,
    };
  });
}

function makeAll36Outcomes(
  rFn: (sl: StopLossMode, ex: ExitStrategyModel) => number,
  ddFn?: (sl: StopLossMode, ex: ExitStrategyModel) => number,
  spreadFn?: (sl: StopLossMode, ex: ExitStrategyModel) => number
): ModelOutcomeCell[] {
  const out: ModelOutcomeCell[] = [];
  for (const slMode of STOP_LOSS_MODES_ORDER) {
    for (const meta of EXIT_STRATEGY_MODELS) {
      const r = rFn(slMode, meta.model);
      const sp = spreadFn ? spreadFn(slMode, meta.model) : 0.2;
      out.push({
        key: `${slMode}::${meta.model}`,
        slMode,
        exitModel: meta.model,
        trades: makeCellTrades(slMode, meta.model, r, sp, 24),
        missingModelCount: 0,
        exactMaxEquityDdMoney: ddFn ? ddFn(slMode, meta.model) : 10,
        exactMaxEquityDdPct: ddFn ? ddFn(slMode, meta.model) : 1,
        cutoffExclusiveMs: END,
      });
    }
  }
  return out;
}

describe('patternLab selectStableModel & shortlist (PL-20)', () => {
  const profile = buildResearchProfile(createDefaultPatternLabConfig());

  it('matches direct filtering with sparse, reordered and duplicate model rows', () => {
    const outcomes = makeAll36Outcomes(()=>1).map((cell,i)=>({
      ...cell, trades: i===1 ? [...cell.trades].reverse() :
        i===2 ? [...cell.trades,cell.trades[1]] : cell.trades
    }));
    const candidate: SetupModelCandidateInput = {
      canonicalKey:'sparse',scope:'local',rule:DEFAULT_RULE,outcomes,windowStartMs:START,effectiveEndMs:END,
      allowedOpportunityKeysBySl:new Map(STOP_LOSS_MODES_ORDER.map((mode,i)=>[mode,new Set(['o_7','o_1','o_'+(i+2)])]))
    };
    const direct=selectStableModel({...candidate,profile});
    expect(buildShortlist({candidates:[candidate],profile}).selections[0]).toEqual(direct);
  });

  it('can crown EVERY ONE of the 36 (SL x Exit) pairs independently with compatible positive plateau', () => {
    for (const slTarget of STOP_LOSS_MODES_ORDER) {
      for (const meta of EXIT_STRATEGY_MODELS) {
        const outcomes = makeAll36Outcomes((sl, ex) =>
          sl === slTarget && ex === meta.model ? 1.8 : 0.9
        );
        const res = selectStableModel({
          canonicalKey: `canon_${slTarget}_${meta.model}`,
          scope: 'local',
          rule: DEFAULT_RULE,
          outcomes,
          windowStartMs: START,
          effectiveEndMs: END,
          profile,
        });
        expect(res.winner, `${slTarget}::${meta.model}`).not.toBeNull();
        expect(res.winner!.slMode).toBe(slTarget);
        expect(res.winner!.exitModel).toBe(meta.model);
      }
    }
  });

  it('favors higher CI95 low over higher total net, handles isolated failure, all-fail, and exact tie-breakers', () => {
    // Stable 6R (lower mean net 0.8R, tiny variance -> high CI low) beats noisy 2R (mean 1.1R, huge variance -> low CI low)
    const outcomes = makeAll36Outcomes(
      (sl, ex) => {
        if (sl === 'atr_buffer' && ex === 'scale_25_tp1_75_tp5') return 0.95;
        if (sl === 'atr_buffer' && ex === 'scale_50_tp1_50_tp2') return 1.15;
        return 0.6;
      },
      undefined,
      (sl, ex) => {
        if (sl === 'atr_buffer' && ex === 'scale_25_tp1_75_tp5') return 0.05;
        if (sl === 'atr_buffer' && ex === 'scale_50_tp1_50_tp2') return 0.85;
        return 0.1;
      }
    );
    const picked = selectStableModel({
      canonicalKey: 'c_stable_6r',
      scope: 'local',
      rule: DEFAULT_RULE,
      outcomes,
      windowStartMs: START,
      effectiveEndMs: END,
      profile,
    });
    expect(picked.winner!.exitModel).toBe('scale_25_tp1_75_tp5');
    expect(picked.decidedBy).toBe('ci95_low');
    expect(picked.runnerUp).not.toBeNull();

    // Isolated high-profit cell loses to stable neighbors
    const isolated = makeAll36Outcomes((sl, ex) =>
      sl === 'pure_atr' && ex === 'scale_50_tp1_50_tp6' ? 3.0 : -0.5
    );
    const isoRes = selectStableModel({
      canonicalKey: 'c_iso',
      scope: 'local',
      rule: DEFAULT_RULE,
      outcomes: isolated,
      windowStartMs: START,
      effectiveEndMs: END,
      profile,
    });
    expect(isoRes.winner).toBeNull();

    // Exact unrounded drawdown tie-breaker (identical trades, diff exactMaxEquityDdPct)
    const tied = makeAll36Outcomes(() => 1.0, (sl, ex) =>
      sl === 'box_percent' && ex === 'scale_out_be' ? 1.041 : 1.049
    );
    const tiedRes = selectStableModel({
      canonicalKey: 'c_tie',
      scope: 'local',
      rule: DEFAULT_RULE,
      outcomes: tied,
      windowStartMs: START,
      effectiveEndMs: END,
      profile,
    });
    expect(tiedRes.winner!.executionKey).toBe('c_tie|box_percent|scale_out_be');
    expect(tiedRes.decidedBy).toBe('exact_max_dd_pct');

    // Shortlist enforces max 20 distinct canonicalKeys
    const candidates: SetupModelCandidateInput[] = Array.from({ length: 25 }, (_, i) => ({
      canonicalKey: `setup_${String(i).padStart(2, '0')}`,
      scope: 'local',
      rule: { ...DEFAULT_RULE, nodeRoles: ['DP'] },
      outcomes: makeAll36Outcomes((sl, ex) =>
        sl === 'atr_buffer' && ex === 'scale_25_tp1_75_tp2' ? 1.2 + i * 0.01 : 0.7
      ),
      windowStartMs: START,
      effectiveEndMs: END,
    }));
    const slRes = buildShortlist({ candidates, profile });
    expect(slRes.shortlist).toHaveLength(20);
    const uniqCanons = new Set(slRes.shortlist.map((x) => x.canonicalKey));
    expect(uniqCanons.size).toBe(20);
    expect(MID).toBeGreaterThan(START);
  });
});
