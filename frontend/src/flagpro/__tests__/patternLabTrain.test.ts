import { describe, expect, it, vi } from 'vitest';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildResearchProfile } from '../dashboard/patternLab/profile';
import { trainWindow } from '../dashboard/patternLab/train';
import type { CompactOutcomeTrade, ModelOutcomeCell } from '../dashboard/patternLab/outcomes';
import { EXIT_STRATEGY_MODELS } from '../engine/exitModelEvaluator';
import { STOP_LOSS_MODES_ORDER } from '../types';
import type { PatternFacts } from '../engine/patternFeatures';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const START = Date.UTC(2024, 0, 1, 0, 0, 0);
const CONFIRM_START = Date.UTC(2024, 9, 1, 0, 0, 0); // 9 months discovery
const END = Date.UTC(2025, 0, 1, 0, 0, 0); // 3 months inner validation

function makeFact(id: string, entryTimeMs: number, roles: string[] = ['DP']): PatternFacts {
  return {
    opportunityKey: `EURUSD|${id}|15m|B|${entryTimeMs}`,
    eventKey: `EURUSD|${id}|15m|B|${entryTimeMs}`,
    rootNodeId: null,
    symbol: 'EURUSD',
    boxId: id,
    tfTag: '15m',
    isBuy: true,
    nodeTypeKey: `${roles[0]}|15m|B`,
    roles,
    families: roles as any,
    refTfs: [],
    swapGeneration: 0,
    entryTimeMs,
    decisionTimeMs: entryTimeMs,
    entryHourUtc: 10,
    entryDayUtc: '2024-01-01',
    ancestors: [],
    nestedParents: [],
    lineageComplete: true,
    hasEntryContext: true,
    trendAlignment: 'neutral',
    approachSpeed: 'normal',
    launchedFromHtfTf: null,
    wallState: 'absent_verified',
    wallDistPrice: null,
    slRiskPrices: { fixed_pips: 0.001, atr_buffer: 0.001, pure_atr: 0.001, box_percent: 0.001 },
  };
}

function makeOutcomes(facts: readonly PatternFacts[], rVal: number, cutoffMs: number): ModelOutcomeCell[] {
  const out: ModelOutcomeCell[] = [];
  for (const slMode of STOP_LOSS_MODES_ORDER) {
    for (const m of EXIT_STRATEGY_MODELS) {
      const trades: CompactOutcomeTrade[] = facts.map((f, i) => {
        const r = rVal + ((i % 3) - 1) * 0.15;
        return {
          setupId: f.boxId,
          opportunityKey: f.opportunityKey,
          entryTimeMs: f.entryTimeMs,
          exitTimeMs: f.entryTimeMs + 3600_000,
          isClosed: f.entryTimeMs + 3600_000 < cutoffMs,
          appliedLot: 0.1,
          riskMoney: 10,
          netMoney: r * 10,
          netR: r,
          invalidRisk: false,
          slMode,
          exitModel: m.model,
        };
      });
      out.push({
        key: `${slMode}::${m.model}`,
        slMode,
        exitModel: m.model,
        trades,
        missingModelCount: 0,
        exactMaxEquityDdMoney: 10,
        exactMaxEquityDdPct: 1,
        cutoffExclusiveMs: cutoffMs,
      });
    }
  }
  return out;
}

describe('patternLab trainWindow (PL-26)', () => {
  const profile = buildResearchProfile(createDefaultPatternLabConfig());

  it('freezes registry strictly before reading validation slice and stays invariant to reversed validation profits or excluded family mutations', () => {
    const span = CONFIRM_START - 24 * 3600_000 - START;
    // Only half match DP. Keep 24 qualifying examples after enforcing membership.
    const discFacts = Array.from({ length: 48 }, (_, i) =>
      makeFact(
        `d_${i}`,
        START + Math.floor(((i + 0.5) * span) / 48),
        i % 2 === 0 ? ['DP'] : ['LS']
      )
    );
    const valFacts = Array.from({ length: 12 }, (_, i) =>
      makeFact(`v_${i}`, CONFIRM_START + 2 * DAY + i * WEEK, ['DP'])
    );
    const rsFacts = Array.from({ length: 5 }, (_, i) =>
      makeFact(`rs_${i}`, START + 2 * DAY + i * WEEK, ['RS'])
    );

    const callOrder: string[] = [];
    const readValidationSlicePos = vi.fn(() => {
      callOrder.push('validation_read');
      return makeOutcomes(valFacts, 1.2, END - 24 * 3600_000);
    });

    const r1 = trainWindow({
      runId: 'r1',
      windowId: 'w1',
      windowStartMs: START,
      confirmStartMs: CONFIRM_START,
      windowEndMs: END,
      purgeHours: 24,
      facts: [...discFacts, ...rsFacts],
      validationFacts: valFacts,
      excludedFamily: 'RS',
      profile,
      onRegistryFrozen: () => callOrder.push('registry_frozen'),
      buildDiscoveryOutcomes: (allowed, cutoff) => makeOutcomes(allowed, 1.1, cutoff),
      readValidationOutcomes: readValidationSlicePos,
      candidatesBuilder: () => [
        {
          canonicalKey: 'role:DP',
          scope: 'local',
          rule: { version: 1, nodeRoles: ['DP'] },
        },
      ],
    });

    expect(r1.shortlistResult.shortlist[0].support.closedCount).toBe(24);
    expect(r1.shortlistResult.shortlist[0].memberOpportunityKeys.every(k=>discFacts.some(f=>f.opportunityKey===k && f.roles.includes('DP')))).toBe(true);
    expect(callOrder).toEqual(['registry_frozen', 'validation_read']);
    expect(r1.discoveryEffectiveEndMs).toBe(CONFIRM_START - 24 * 3600_000);
    expect(r1.validationEffectiveEndMs).toBe(END - 24 * 3600_000);

    // Reverse validation profits AND mutate excluded RS data -> discovery registry signature MUST stay identical!
    const r2 = trainWindow({
      runId: 'r1',
      windowId: 'w1',
      windowStartMs: START,
      confirmStartMs: CONFIRM_START,
      windowEndMs: END,
      purgeHours: 24,
      facts: [...discFacts, ...rsFacts.map((f) => ({ ...f, nodeTypeKey: 'RS|MUTATED' }))],
      validationFacts: valFacts,
      excludedFamily: 'RS',
      profile,
      buildDiscoveryOutcomes: (allowed, cutoff) => makeOutcomes(allowed, 1.1, cutoff),
      readValidationOutcomes: () => makeOutcomes(valFacts, -5.0, END - 24 * 3600_000),
      candidatesBuilder: () => [
        {
          canonicalKey: 'role:DP',
          scope: 'local',
          rule: { version: 1, nodeRoles: ['DP'] },
        },
      ],
    });

    expect(r2.registry.signature).toBe(r1.registry.signature);
    expect(r2.previewOnly).toBe(true); // default config has null risk caps
    expect(r2.stopReason).toBe('confirmation_rejected');
  });
});
