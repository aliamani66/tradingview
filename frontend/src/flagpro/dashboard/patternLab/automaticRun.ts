import type { PatternLabConfig } from './contracts';
import { buildResearchProfile, canonicalJson } from './profile';

export interface AutomaticRunResult {
  readonly status: 'ready' | 'no_eligible_basket';
  readonly policy: 'balanced';
  readonly profileSignature: string;
  readonly signature: string;
  readonly selectedExecutionKeys: readonly string[];
  readonly previewOnly: boolean;
  readonly activeManualBasketMutated: false;
  readonly vaultTouched: false;
  readonly summaryFa: string;
}

function hashAuto(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `plauto_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Single-button automatic research flow producing one immutable balanced basket version (PL-33A).
 * - Completely ignores active manual basket filters/selections.
 * - Never touches vault, active manual basket, chart, or order execution.
 * - Marks missing risk caps strictly as `previewOnly: true`.
 */
export function runAutomaticPatternLab(params: {
  runId: string;
  config: PatternLabConfig;
  activeManualBasketSignature?: string;
  hasValidRiskCaps: boolean;
  candidateExecutionKeys: readonly string[];
  acceptedExecutionKeys: readonly string[];
}): AutomaticRunResult {
  // Explicitly ignore activeManualBasketSignature so manual basket cannot alter research
  void params.activeManualBasketSignature;
  const profile = buildResearchProfile(params.config);
  const acceptedSet = new Set(params.acceptedExecutionKeys);
  const selectedExecutionKeys = params.candidateExecutionKeys.filter((k) => acceptedSet.has(k));

  const previewOnly = !params.hasValidRiskCaps;
  const status = selectedExecutionKeys.length > 0 ? 'ready' : 'no_eligible_basket';
  const signature = hashAuto(
    canonicalJson({
      runId: params.runId,
      profileSignature: profile.signature,
      policy: 'balanced',
      selectedExecutionKeys,
      previewOnly,
    })
  );

  const summaryFa =
    status === 'no_eligible_basket'
      ? 'هیچ سبد واجد شرایطی پیدا نشد.'
      : previewOnly
      ? `پیش‌نمایش سبد متعادل (${selectedExecutionKeys.length} قانون) — سقف ریسک ثبت نشده است.`
      : `سبد متعادل با ${selectedExecutionKeys.length} قانون آمادهٔ تثبیت است.`;

  return Object.freeze({
    status,
    policy: 'balanced' as const,
    profileSignature: profile.signature,
    signature,
    selectedExecutionKeys: Object.freeze([...selectedExecutionKeys]),
    previewOnly,
    activeManualBasketMutated: false as const,
    vaultTouched: false as const,
    summaryFa,
  });
}
