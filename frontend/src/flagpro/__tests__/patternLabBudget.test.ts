import { describe, expect, it } from 'vitest';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import type { PatternFacts } from '../engine/patternFeatures';
import { matchesPattern } from '../engine/patternRule';
import { STOP_LOSS_MODES_ORDER } from '../types';
import { buildSearchUniverse } from '../dashboard/patternLab/searchBudget';
import { getAllowedSessionHoursUtc } from '../dashboard/patternLab/combinations';

const budgetModules = import.meta.glob('../dashboard/patternLab/searchBudget.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

const WEEK = 7 * 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

it('preserves match, miss and unknown masks when reusing structural results', () => {
  const start = Date.UTC(2024,0,1);
  const facts = Array.from({length:192},(_,i)=>makeFactRow(i,start,i%20,'DP',[i%2?'Origin':'Swap'],{
    entryHourUtc: i%3 ? 13 : 1, launchedFromHtfTf:i%3?'H1':null, approachSpeed:i%3?'normal':'unknown',
    trendAlignment: i%3 ? 'aligned' : 'unknown', isBuy:i%4!==0, wallState:i%5?'present':'unknown',
    wallDistPrice:3, slRiskPrices:{fixed_pips:1,atr_buffer:2,pure_atr:4,box_percent:2}
  })).sort((a,b)=>a.opportunityKey < b.opportunityKey ? -1 : 1);
  const result=buildSearchUniverse({facts,windowStartMs:start,effectiveEndMs:start+20*WEEK,
    profile:buildResearchProfile(createDefaultPatternLabConfig())});
  expect(result.rules.some(r=>r.rule.context)).toBe(true);
  const sessionHoursById=getAllowedSessionHoursUtc();
  for (const r of result.rules) for (const slMode of STOP_LOSS_MODES_ORDER) {
    const statuses=facts.map(f=>matchesPattern(r.rule,f,{slMode,sessionHoursById}).status);
    expect(r.matchMasks[slMode]).toBe(statuses.map(x=>x==='match'?'1':'0').join(''));
    expect(r.unknownMasks[slMode]).toBe(statuses.map(x=>x==='unknown'?'1':'0').join(''));
  }
});

function makeFactRow(
  idx: number,
  originMs: number,
  weekIdx: number,
  ancRole: string,
  ownRoles: string[] = ['Origin'],
  extra: Partial<PatternFacts> = {}
): PatternFacts {
  const entryTimeMs = originMs + weekIdx * WEEK + (idx % 3) * DAY + 13 * 3600 * 1000;
  return {
    opportunityKey: `XAUUSD|b_${idx}|M5|B|${entryTimeMs}`,
    eventKey: `XAUUSD|${new Date(entryTimeMs).toISOString().slice(0, 10)}|root_${idx}`,
    rootNodeId: `root_${idx}`,
    symbol: 'XAUUSD',
    boxId: `b_${idx}`,
    tfTag: 'M5',
    isBuy: true,
    nodeTypeKey: `M5 ▲ ${ownRoles.join('/')}(H4)`,
    roles: ownRoles,
    families: ownRoles as any,
    refTfs: ['H4'],
    swapGeneration: 0,
    entryTimeMs,
    decisionTimeMs: entryTimeMs,
    entryHourUtc: 13,
    entryDayUtc: new Date(entryTimeMs).toISOString().slice(0, 10),
    ancestors: [
      {
        nodeId: `anc_${idx}`,
        tfTag: 'M15',
        roles: [ancRole],
        refTfs: [],
        direction: 'bull',
        swapGeneration: 0,
        edgeFromChild: 'swap_parent',
        knownAtMs: entryTimeMs - 1000,
        parentNodeId: null,
      },
    ],
    nestedParents: [],
    lineageComplete: true,
    hasEntryContext: true,
    trendAlignment: 'aligned',
    approachSpeed: 'normal',
    launchedFromHtfTf: 'H1',
    wallState: 'absent_verified',
    wallDistPrice: null,
    slRiskPrices: { fixed_pips: 10, atr_buffer: 10, pure_atr: 10, box_percent: 10 },
    ...extra,
  };
}

describe('PL-15A: return-blind quota budget (64 bases, 512 rules, 18,432 pairs)', () => {
  it('picks identical 16 sequence keys regardless of input reversal when 17 equal-support distinct paths compete, and enforces 2-family rule only on shared patterns', () => {
    const mod = budgetModules['../dashboard/patternLab/searchBudget.ts'];
    expect(mod?.buildSearchUniverse).toBeTypeOf('function');

    const profile = buildResearchProfile(createDefaultPatternLabConfig());
    const originMs = Date.UTC(2024, 0, 1, 0, 0, 0);
    const effectiveEndMs = originMs + 20 * WEEK;
    const facts: PatternFacts[] = [];
    let seq = 0;

    // 17 distinct ancestor role patterns with identical support (24 rows across 12 weeks, 2 families)
    for (let p = 1; p <= 17; p += 1) {
      const ancRole = `R${String(p).padStart(2, '0')}`;
      for (let i = 0; i < 24; i += 1) {
        seq += 1;
        const weekIdx = i % 12; // spreads evenly across both halves (first half < 10, second >= 10 -> adjust!)
        const adjustedWeek = i < 12 ? i % 10 : 10 + (i % 10);
        const ownRoles = i % 2 === 0 ? ['Origin'] : ['Swap'];
        facts.push(makeFactRow(seq, originMs, adjustedWeek, ancRole, ownRoles, { entryTimeMs: originMs + adjustedWeek * WEEK + ((seq % 4) + 1) * 3600_000 }));
        void weekIdx;
      }
    }

    const fwd = mod!.buildSearchUniverse({
      facts,
      windowStartMs: originMs,
      effectiveEndMs,
      profile,
    });
    const rev = mod!.buildSearchUniverse({
      facts: [...facts].reverse(),
      windowStartMs: originMs,
      effectiveEndMs,
      profile,
    });

    expect(fwd.incomplete).toBe(false);
    expect(fwd.bases.length).toBeLessThanOrEqual(64);
    expect(fwd.rules.length).toBeLessThanOrEqual(512);
    expect(fwd.maxRuleModelPairs).toBeLessThanOrEqual(18432);

    const fwdSeqKeys = fwd.quotaGroups.sequences.map((b: any) => b.key);
    const revSeqKeys = rev.quotaGroups.sequences.map((b: any) => b.key);
    expect(fwdSeqKeys).toHaveLength(16);
    expect(fwdSeqKeys).toEqual(revSeqKeys);

    // At least 1 sequence was dropped as outside_quota
    expect(fwd.excluded.some((e: any) => e.reason === 'outside_quota')).toBe(true);
  });

  it('exempts single-family local exact keys while rejecting single-family shared structures as insufficient_families, and marks emergency abort incomplete', () => {
    const mod = budgetModules['../dashboard/patternLab/searchBudget.ts'];
    const profile = buildResearchProfile(createDefaultPatternLabConfig());
    const originMs = Date.UTC(2024, 0, 1, 0, 0, 0);
    const effectiveEndMs = originMs + 20 * WEEK;
    const facts: PatternFacts[] = [];

    // 24 trades, ALL single family ['Origin'], across 20 weeks, sharing ancestor role 'SoloAnc'
    for (let i = 0; i < 24; i += 1) {
      const w = i < 12 ? i % 10 : 10 + (i % 10);
      facts.push(makeFactRow(i + 1, originMs, w, 'SoloAnc', ['Origin']));
    }

    const res = mod!.buildSearchUniverse({
      facts,
      windowStartMs: originMs,
      effectiveEndMs,
      profile,
    });
    // Local exact name passes without 2nd family
    expect(res.bases.some((b: any) => b.scope === 'local' && b.rule.exactNodeTypeKey)).toBe(true);
    // Shared ancestor structure fails insufficient_families
    expect(
      res.excluded.some((e: any) => e.reason === 'insufficient_families' && e.rule?.ancestors?.length)
    ).toBe(true);

    // Emergency operation cap -> incomplete = true
    const aborted = mod!.buildSearchUniverse({
      facts,
      windowStartMs: originMs,
      effectiveEndMs,
      profile,
      maxOps: 1,
    });
    expect(aborted.incomplete).toBe(true);
  });
});
