import { describe, expect, it } from 'vitest';
import { MARKET_SESSION_PRESETS } from '../dashboard/backtestAnalyzer';
import type { PatternFacts } from '../engine/patternFeatures';
import { canonicalKey, matchesPattern } from '../engine/patternRule';

const combModules = import.meta.glob('../dashboard/patternLab/combinations.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

describe('PL-14: level-3 structure + closed market context combinations (max 2 context conditions)', () => {
  it('builds base + single-context + compatible two-context pairs without repeating an axis or exceeding contextLimit=2', () => {
    const mod = combModules['../dashboard/patternLab/combinations.ts'];
    expect(mod?.generateContextCandidates).toBeTypeOf('function');
    expect(mod?.expandRuleWithContexts).toBeTypeOf('function');

    const baseRule = {
      version: 1 as const,
      ancestors: [{ offset: 1, roles: ['Origin'], refTfs: ['H4'] }],
    };
    const expanded = mod!.expandRuleWithContexts(baseRule, {
      contextLimit: 2,
      allowedTimeframes: ['M5', 'M15'],
      allowedDirections: ['BUY', 'SELL'],
      allowedSessionIds: ['london_ny', 'london_overlap'],
    });

    // Must include base (0 ctx), singles (1 ctx), and pairs (2 ctx) — NEVER 3 ctx!
    expect(expanded.some((r: any) => !r.context || Object.keys(r.context).length === 0)).toBe(true);
    expect(expanded.some((r: any) => r.context && Object.keys(r.context).length === 1)).toBe(true);
    expect(expanded.some((r: any) => r.context && Object.keys(r.context).length === 2)).toBe(true);
    for (const r of expanded) {
      expect(Object.keys(r.context ?? {}).length).toBeLessThanOrEqual(2);
    }

    // Must respect session presets from backtestAnalyzer
    const londonNy = MARKET_SESSION_PRESETS.find((p) => p.id === 'london_ny');
    expect(londonNy).toBeDefined();
  });

  it('produces different membership under two SL modes for minRoomR and treats 1.999R as miss / 2.0R as match', () => {
    const facts: PatternFacts = {
      opportunityKey: 'XAUUSD|b|M5|B|1000',
      eventKey: 'XAUUSD|2025-01-10|b',
      rootNodeId: 'b',
      symbol: 'XAUUSD',
      boxId: 'b',
      tfTag: 'M5',
      isBuy: true,
      nodeTypeKey: 'M5 ▲ Origin(H4)',
      roles: ['Origin'],
      families: ['Origin'],
      refTfs: ['H4'],
      swapGeneration: 0,
      entryTimeMs: Date.UTC(2025, 0, 10, 13, 0, 0),
      decisionTimeMs: Date.UTC(2025, 0, 10, 13, 0, 0),
      entryHourUtc: 13,
      entryDayUtc: '2025-01-10',
      ancestors: [],
      nestedParents: [],
      lineageComplete: true,
      hasEntryContext: true,
      trendAlignment: 'aligned',
      approachSpeed: 'normal',
      launchedFromHtfTf: 'H1',
      wallState: 'present',
      wallDistPrice: 20, // 2.0R on atr_buffer (risk=10), 1.33R on fixed_pips (risk=15)
      slRiskPrices: { atr_buffer: 10, fixed_pips: 15 },
    };

    const rule = {
      version: 1 as const,
      nodeRoles: ['Origin'],
      context: { trend: 'aligned_only' as const, minRoomR: 2 as const },
    };
    expect(matchesPattern(rule, facts, { slMode: 'atr_buffer' }).status).toBe('match');
    expect(matchesPattern(rule, facts, { slMode: 'fixed_pips' }).status).toBe('miss');
    expect(
      matchesPattern(rule, { ...facts, wallDistPrice: 19.99 }, { slMode: 'atr_buffer' }).status
    ).toBe('miss');
    expect(
      matchesPattern(rule, { ...facts, wallState: 'unknown', wallDistPrice: null }, { slMode: 'atr_buffer' }).status
    ).toBe('unknown');
    expect(
      matchesPattern(rule, { ...facts, wallState: 'absent_verified', wallDistPrice: null }, { slMode: 'atr_buffer' }).status
    ).toBe('match');
  });

  it('prevents duplicating inherent side/tf/context keys when combining two rules', () => {
    const mod = combModules['../dashboard/patternLab/combinations.ts'];
    const r = { version: 1 as const, exactNodeTypeKey: 'M5 ▲ Origin(H4)' };
    const expanded = mod!.expandRuleWithContexts(r, {
      contextLimit: 2,
      allowedTimeframes: ['M5', 'M15'],
      allowedDirections: ['BUY', 'SELL'],
      allowedSessionIds: ['london_ny'],
    });
    const hasSideOrTf = expanded.some(
      (cand: any) => cand.context?.side !== undefined || cand.context?.tfTag !== undefined
    );
    expect(hasSideOrTf).toBe(false);
    expect(new Set(expanded.map((x: any) => canonicalKey(x))).size).toBe(expanded.length);
  });
});
