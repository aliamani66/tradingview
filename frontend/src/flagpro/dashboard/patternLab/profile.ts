import type { ExitStrategyModel } from '../analyticsEngine';
import type { FlagProTimeframe, StopLossMode } from '../../types';
import type {
  PatternLabConfig,
  PatternLabDirection,
  PatternLabMoneyConfig,
  PatternLabRiskLimits,
  PatternLabThresholdsConfig,
} from './contracts';

export type NodeFamilyId = 'LS' | 'RS' | 'DP' | 'Mouth' | 'Origin' | 'Swap' | 'Flag';

export const DEFAULT_FAMILY_ORDER: readonly NodeFamilyId[] = [
  'LS',
  'RS',
  'DP',
  'Mouth',
  'Origin',
  'Swap',
  'Flag',
];

export interface ModelPairSpec {
  readonly slMode: StopLossMode;
  readonly exitModel: ExitStrategyModel;
  readonly key: string;
}

export interface ResearchProfileOptions {
  /** Operational hint only — excluded from scientific signature so worker count cannot invalidate cache. */
  workerCount?: number;
  plateauRuleVersion?: string;
  tieBreakRuleVersion?: string;
  eventCountVersion?: string;
  calendarMarginVersion?: string;
  samplingMethodVersion?: string;
  basketPolicyVersion?: string;
  familyOrder?: readonly NodeFamilyId[];
}

export interface ResearchProfile {
  readonly protocolVersion: number;
  readonly algorithmVersion: string;
  readonly configVersion: number;
  readonly anchorMonths: number;
  readonly confirmMonths: number;
  readonly stepMonths: number;
  readonly purgeHours: number;
  readonly contextLimit: number;
  readonly quotaPerGroup: number;
  readonly maxExact: number;
  readonly singles: number;
  readonly pairs: number;
  readonly shortlistLimit: number;
  readonly minPfRatio: readonly [number, number];
  readonly thresholds: Readonly<PatternLabThresholdsConfig>;
  readonly money: Readonly<PatternLabMoneyConfig>;
  readonly risk: Readonly<PatternLabRiskLimits>;
  readonly bootstrapSeed: number;
  readonly allowedTimeframes: readonly FlagProTimeframe[];
  readonly allowedDirections: readonly PatternLabDirection[];
  readonly allowedSessionIds: readonly string[];
  readonly allowedModelPairs: readonly ModelPairSpec[];
  readonly familyOrder: readonly NodeFamilyId[];
  readonly plateauRuleVersion: string;
  readonly tieBreakRuleVersion: string;
  readonly eventCountVersion: string;
  readonly calendarMarginVersion: string;
  readonly samplingMethodVersion: string;
  readonly basketPolicyVersion: string;
  readonly units: Readonly<{
    money: 'USD';
    ratio: 'R';
    pct: '0..100';
    time: 'UTC_MS';
  }>;
  readonly signature: string;
}

/**
 * Deterministic JSON serialization with recursively sorted object keys.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys
      .filter((k) => rec[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`)
      .join(',')}}`;
  }
  return 'null';
}

/**
 * Deterministic FNV-1a 64-bit hex digest (paired 32-bit lanes) for pure browser/Node signature generation.
 */
function hashCanonical(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `plp_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    for (const item of obj) deepFreeze(item);
    return Object.freeze(obj);
  }
  const rec = obj as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    deepFreeze(rec[key]);
  }
  return Object.freeze(obj);
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Freeze a pre-registered ResearchProfile before inspecting any outcomes.
 * Worker count is intentionally excluded from the scientific signature.
 */
export function buildResearchProfile(
  config: PatternLabConfig,
  options: ResearchProfileOptions = {}
): ResearchProfile {
  const uniqueSl = Array.from(new Set(config.stopLossModes)).sort(codePointCompare);
  const uniqueExit = Array.from(new Set(config.exitModels)).sort(codePointCompare);
  const allowedModelPairs: ModelPairSpec[] = [];
  for (const slMode of uniqueSl) {
    for (const exitModel of uniqueExit) {
      allowedModelPairs.push({
        slMode,
        exitModel,
        key: `${slMode}::${exitModel}`,
      });
    }
  }
  allowedModelPairs.sort((a, b) => codePointCompare(a.key, b.key));

  const payload = {
    protocolVersion: config.protocolVersion,
    algorithmVersion: config.algorithmVersion,
    configVersion: config.configVersion,
    anchorMonths: config.calendar.anchorMonths,
    confirmMonths: config.calendar.confirmMonths,
    stepMonths: config.calendar.stepMonths,
    purgeHours: config.calendar.purgeHours,
    contextLimit: config.search.contextLimit,
    quotaPerGroup: config.search.quotaPerGroup,
    maxExact: config.search.maxExact,
    singles: config.search.singles,
    pairs: config.search.pairs,
    shortlistLimit: config.search.shortlistLimit,
    minPfRatio: [config.thresholds.minPfRatio[0], config.thresholds.minPfRatio[1]] as const,
    thresholds: {
      ...config.thresholds,
      minPfRatio: [config.thresholds.minPfRatio[0], config.thresholds.minPfRatio[1]] as const,
    },
    money: { ...config.money },
    risk: {
      maxOpenRisk: config.risk.maxOpenRisk ? { ...config.risk.maxOpenRisk } : null,
      maxEquityDrawdown: config.risk.maxEquityDrawdown
        ? { ...config.risk.maxEquityDrawdown }
        : null,
    },
    bootstrapSeed: config.bootstrapSeed,
    allowedTimeframes: Array.from(new Set(config.allowedTimeframes)).sort(codePointCompare),
    allowedDirections: Array.from(new Set(config.allowedDirections)).sort(codePointCompare),
    allowedSessionIds: Array.from(new Set(config.allowedSessionIds)).sort(codePointCompare),
    allowedModelPairs,
    familyOrder: [...(options.familyOrder ?? DEFAULT_FAMILY_ORDER)],
    plateauRuleVersion: options.plateauRuleVersion ?? 'plateau-v1',
    tieBreakRuleVersion: options.tieBreakRuleVersion ?? 'tiebreak-v1',
    eventCountVersion: options.eventCountVersion ?? 'event-v1',
    calendarMarginVersion: options.calendarMarginVersion ?? 'margin-24h-v1',
    samplingMethodVersion: options.samplingMethodVersion ?? 'weekly-mulberry32-v1',
    basketPolicyVersion: options.basketPolicyVersion ?? 'balanced-v1',
    units: {
      money: 'USD' as const,
      ratio: 'R' as const,
      pct: '0..100' as const,
      time: 'UTC_MS' as const,
    },
  };

  const signature = hashCanonical(canonicalJson(payload));
  return deepFreeze({
    ...payload,
    signature,
  });
}
