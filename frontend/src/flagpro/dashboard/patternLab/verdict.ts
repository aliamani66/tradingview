import type {
  EvaluationScope,
  EvidenceStatus,
  ExposureStatus,
  RunState,
} from './contracts';

export interface VerdictInput {
  readonly runState: RunState;
  readonly scope: EvaluationScope;
  readonly exposure: ExposureStatus;
  readonly closedCount: number;
  readonly minTrades: number;
  readonly activeWeeks: number;
  readonly minWeeks: number;
  readonly netMoney: number;
  readonly meanNetR: number | null;
  readonly passesPf: boolean;
  readonly passesCiLow: boolean;
  readonly passesBothHalves?: boolean;
  readonly passesHolm?: boolean;
  readonly plateauPositive?: boolean;
  readonly stressPassed?: boolean;
  readonly riskCapPassed?: boolean;
  readonly hasRequiredComplementaryEvidence?: boolean;
  readonly completeWalkForwardSteps?: number;
  readonly winRatePct?: number;
  // Transfer-specific fields
  readonly transferSufficientFamilies?: number;
  readonly transferMixedConflict?: boolean;
  readonly transferAllNegative?: boolean;
}

export interface VerdictResult {
  readonly evidenceStatus: EvidenceStatus | null;
  readonly primaryReasonCode: string;
  readonly allReasonCodes: readonly string[];
  readonly isHistoricalReview: boolean;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pure 5-state statistical verdict engine strictly matching spec §5.5 precedence (PL-31).
 * Process states (`cancelled`, `incomplete`, `error`, `running`, `idle`) return `evidenceStatus: null`.
 * Never uses win rate alone as a pass/fail gate.
 */
export function evaluateVerdict(input: VerdictInput): VerdictResult {
  if (input.runState !== 'completed') {
    return {
      evidenceStatus: null,
      primaryReasonCode: `process_${input.runState}`,
      allReasonCodes: [`process_${input.runState}`],
      isHistoricalReview: false,
    };
  }

  const isHistoricalReview =
    input.scope === 'vault' && input.exposure !== 'fresh';

  // Dedicated transfer precedence branch before checking aggregate sign
  if (input.scope === 'family_transfer') {
    const suf = input.transferSufficientFamilies ?? 0;
    if (suf < 2 || input.activeWeeks < input.minWeeks) {
      const code = suf < 2 ? 'insufficient_transfer_families' : 'insufficient_weeks';
      return {
        evidenceStatus: 'insufficient_data',
        primaryReasonCode: code,
        allReasonCodes: [code],
        isHistoricalReview: false,
      };
    }
    if (input.transferAllNegative) {
      return {
        evidenceStatus: 'rejected',
        primaryReasonCode: 'transfer_all_negative',
        allReasonCodes: ['transfer_all_negative'],
        isHistoricalReview: false,
      };
    }
    if (input.transferMixedConflict) {
      return {
        evidenceStatus: 'fragile',
        primaryReasonCode: 'transfer_mixed_conflict',
        allReasonCodes: ['transfer_mixed_conflict'],
        isHistoricalReview: false,
      };
    }
    if (!input.passesCiLow) {
      return {
        evidenceStatus: 'promising',
        primaryReasonCode: 'ci95_low_not_positive',
        allReasonCodes: ['ci95_low_not_positive'],
        isHistoricalReview: false,
      };
    }
    return {
      evidenceStatus: 'verified_in_test',
      primaryReasonCode: 'verified',
      allReasonCodes: [],
      isHistoricalReview: false,
    };
  }

  // 1. Base sample sufficiency
  const insuff: string[] = [];
  if (input.closedCount === 0) insuff.push('no_opportunities');
  else if (input.closedCount < input.minTrades) insuff.push('insufficient_trades');
  if (input.activeWeeks < input.minWeeks) insuff.push('insufficient_weeks');
  if (input.closedCount > 0 && input.meanNetR === null) insuff.push('unmeasurable');
  if (
    input.scope === 'method_oos' &&
    input.completeWalkForwardSteps !== undefined &&
    input.completeWalkForwardSteps < 2
  ) {
    insuff.push('insufficient_walk_forward_steps');
  }
  if (insuff.length > 0) {
    insuff.sort(codePointCompare);
    return {
      evidenceStatus: 'insufficient_data',
      primaryReasonCode: insuff[0],
      allReasonCodes: insuff,
      isHistoricalReview,
    };
  }

  // 2. Rejection (non-positive net, meanNetR, or negative discovery half)
  const rej: string[] = [];
  if (input.netMoney <= 0) rej.push('non_positive_net');
  if (input.meanNetR === null || input.meanNetR <= 0) rej.push('non_positive_mean_r');
  if (input.scope === 'discovery' && input.passesBothHalves === false) {
    rej.push('negative_half');
  }
  if (rej.length > 0) {
    rej.sort(codePointCompare);
    return {
      evidenceStatus: 'rejected',
      primaryReasonCode: rej[0],
      allReasonCodes: rej,
      isHistoricalReview,
    };
  }

  // 3. Fragility (plateau, concentration/cost stress, or risk cap breach)
  const frag: string[] = [];
  if (input.plateauPositive === false) frag.push('plateau_failed');
  if (input.stressPassed === false) frag.push('stress_failed');
  if (input.riskCapPassed === false) frag.push('risk_cap_breached');
  if (frag.length > 0) {
    frag.sort(codePointCompare);
    return {
      evidenceStatus: 'fragile',
      primaryReasonCode: frag[0],
      allReasonCodes: frag,
      isHistoricalReview,
    };
  }

  // 4. Missing complementary mandatory evidence (still insufficient_data per §5.5)
  if (input.hasRequiredComplementaryEvidence === false) {
    return {
      evidenceStatus: 'insufficient_data',
      primaryReasonCode: 'missing_complementary_evidence',
      allReasonCodes: ['missing_complementary_evidence'],
      isHistoricalReview,
    };
  }

  // 5. Promising (positive base but PF, CI95, Holm, or historical exposure cap)
  const prom: string[] = [];
  if (!input.passesPf) prom.push('pf_below_min');
  if (!input.passesCiLow) prom.push('ci95_low_not_positive');
  if (input.scope === 'inner_validation' && input.passesHolm === false) {
    prom.push('holm_rejected');
  }
  if (isHistoricalReview) {
    prom.push('historical_review_cap');
  }
  if (prom.length > 0) {
    prom.sort(codePointCompare);
    return {
      evidenceStatus: 'promising',
      primaryReasonCode: prom[0],
      allReasonCodes: prom,
      isHistoricalReview,
    };
  }

  return {
    evidenceStatus: 'verified_in_test',
    primaryReasonCode: 'verified',
    allReasonCodes: [],
    isHistoricalReview,
  };
}
