import type { ExitStrategyModel, PositionSizingMode } from '../analyticsEngine';
import type { FlagProTimeframe, StopLossMode } from '../../types';

/** Five-state statistical verdict defined in §5.5 (PL-31A). */
export type EvidenceStatus =
  | 'insufficient_data'
  | 'rejected'
  | 'fragile'
  | 'promising'
  | 'verified_in_test';

/** Process lifecycle state — kept strictly separate from EvidenceStatus. */
export type RunState =
  | 'idle'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'incomplete'
  | 'error';

/** Explicit evaluation scope — never mixes discovery, validation, transfer, OOS, or vault. */
export type EvaluationScope =
  | 'discovery'
  | 'inner_validation'
  | 'method_oos'
  | 'family_transfer'
  | 'today_basket'
  | 'vault'
  | 'demo';

/** Vault/holdout exposure status prior to an explicit final evaluation request. */
export type ExposureStatus = 'fresh' | 'previously_seen' | 'unknown';

export type PatternLabRiskMode = 'enforced' | 'preview_only';

export type PatternLabCapUnit = 'usd' | 'pct';

export interface PatternLabRiskCap {
  unit: PatternLabCapUnit;
  value: number;
}

export interface PatternLabMoneyConfig {
  startingBalance: number;
  lotSize: number;
  sizingMode: PositionSizingMode;
  riskPerTradeUsd: number;
  pipValuePerStdLot: number;
  commissionPerLot: number;
  swapBuyPerLotPerNight: number;
  swapSellPerLotPerNight: number;
  minStopPips: number;
}

export interface PatternLabRiskLimits {
  /** Total open riskMoney cap across concurrent positions; null means missing (preview only). */
  maxOpenRisk: PatternLabRiskCap | null;
  /** Maximum equity drawdown cap; null means missing (preview only). */
  maxEquityDrawdown: PatternLabRiskCap | null;
}

export interface PatternLabCalendarConfig {
  anchorMonths: number;
  confirmMonths: number;
  stepMonths: number;
  purgeHours: number;
}

export interface PatternLabSearchConfig {
  contextLimit: number;
  quotaPerGroup: number;
  maxExact: number;
  singles: number;
  pairs: number;
  shortlistLimit: number;
}

export interface PatternLabThresholdsConfig {
  /** Rational threshold [numerator, denominator] for PF >= 1.10 ([11, 10]). */
  minPfRatio: readonly [number, number];
  minTrainTrades: number;
  minTrainHalfTrades: number;
  minTrainWeeks: number;
  minSharedFamilies: number;
  minFamilyEvents: number;
  minEvalTrades: number;
  minEvalWeeks: number;
  minTransferFamilies: number;
  minTransferFamilyTrades: number;
  minTransferWeeks: number;
  bootstrapIterations: number;
  permIterations: number;
  holmAlpha: number;
}

export type PatternLabDirection = 'BUY' | 'SELL';

export interface PatternLabConfig {
  configVersion: number;
  protocolVersion: number;
  algorithmVersion: string;
  money: PatternLabMoneyConfig;
  risk: PatternLabRiskLimits;
  calendar: PatternLabCalendarConfig;
  bootstrapSeed: number;
  allowedTimeframes: FlagProTimeframe[];
  allowedDirections: PatternLabDirection[];
  allowedSessionIds: string[];
  stopLossModes: StopLossMode[];
  exitModels: ExitStrategyModel[];
  search: PatternLabSearchConfig;
  thresholds: PatternLabThresholdsConfig;
}

export interface RunIdentity {
  runId: string;
  symbol: string;
  fromMs: number;
  toMs: number;
  engineVersion: number;
  lineageVersion?: number;
  loadGeneration: number;
  requestId: string;
}

export interface LabStatus {
  runState: RunState;
  scope: EvaluationScope;
  exposure: ExposureStatus;
  evidenceStatus: EvidenceStatus | null;
  reasonCode: string | null;
  messageFa: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
