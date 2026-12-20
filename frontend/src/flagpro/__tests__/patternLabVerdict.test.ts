import { describe, expect, it } from 'vitest';
import { evaluateVerdict } from '../dashboard/patternLab/verdict';

describe('patternLab 5-state verdict precedence (PL-31)', () => {
  const base = {
    runState: 'completed' as const,
    scope: 'inner_validation' as const,
    exposure: 'fresh' as const,
    closedCount: 18,
    minTrades: 12,
    activeWeeks: 9,
    minWeeks: 6,
    netMoney: 50,
    meanNetR: 0.4,
    passesPf: true,
    passesCiLow: true,
    passesBothHalves: true,
    passesHolm: true,
    plateauPositive: true,
    stressPassed: true,
    riskCapPassed: true,
    hasRequiredComplementaryEvidence: true,
    winRatePct: 40,
  };

  it('allows 40% WR positive edge, rejects 80% WR negative net, separates 0/shortage/loss, caps seen vault at promising, and returns null on cancelled', () => {
    expect(evaluateVerdict(base).evidenceStatus).toBe('verified_in_test');
    expect(evaluateVerdict({ ...base, winRatePct: 80, netMoney: -10, meanNetR: -0.1 }).evidenceStatus).toBe('rejected');
    expect(evaluateVerdict({ ...base, runState: 'cancelled' }).evidenceStatus).toBeNull();

    const zero = evaluateVerdict({ ...base, closedCount: 0, netMoney: 0, meanNetR: null });
    const shortLoss = evaluateVerdict({ ...base, closedCount: 11, netMoney: -25, meanNetR: -0.2 });
    const neg = evaluateVerdict({ ...base, netMoney: -25, meanNetR: -0.2 });
    expect(zero.evidenceStatus).toBe('insufficient_data');
    expect(shortLoss.evidenceStatus).toBe('insufficient_data');
    expect(shortLoss.primaryReasonCode).not.toBe(zero.primaryReasonCode);
    expect(neg.evidenceStatus).toBe('rejected');

    // Equity DD cap breached -> fragile
    expect(evaluateVerdict({ ...base, riskCapPassed: false }).evidenceStatus).toBe('fragile');

    // Previously seen vault caps positive result at promising
    const seenVault = evaluateVerdict({
      ...base,
      scope: 'vault',
      exposure: 'previously_seen',
    });
    expect(seenVault.evidenceStatus).toBe('promising');
    expect(seenVault.isHistoricalReview).toBe(true);

    // Transfer special rules
    expect(
      evaluateVerdict({
        ...base,
        scope: 'family_transfer',
        transferSufficientFamilies: 1,
      }).evidenceStatus
    ).toBe('insufficient_data');
    expect(
      evaluateVerdict({
        ...base,
        scope: 'family_transfer',
        transferSufficientFamilies: 2,
        transferMixedConflict: true,
        netMoney: -50,
        meanNetR: -0.3,
      }).evidenceStatus
    ).toBe('fragile');
    expect(
      evaluateVerdict({
        ...base,
        scope: 'family_transfer',
        transferSufficientFamilies: 2,
        transferAllNegative: true,
        netMoney: -50,
        meanNetR: -0.3,
      }).evidenceStatus
    ).toBe('rejected');
    expect(
      evaluateVerdict({
        ...base,
        scope: 'family_transfer',
        transferSufficientFamilies: 2,
        passesCiLow: false,
      }).evidenceStatus
    ).toBe('promising');
  });
});
