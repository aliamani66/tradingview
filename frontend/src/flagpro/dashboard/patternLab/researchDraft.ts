import type { BasketPolicy } from './basket';
import { canonicalJson } from './profile';

export interface ImmutableBasketVersion {
  readonly signature: string;
  readonly policy: BasketPolicy;
  readonly executionKeys: readonly string[];
  readonly netMoney: number;
  readonly maxDdMoney: number;
}

export interface ResearchDraftState {
  readonly sourceSignature: string;
  readonly signature: string;
  readonly policy: BasketPolicy;
  readonly executionKeys: readonly string[];
  readonly isModifiedDraft: boolean;
  readonly inheritsIndependentLabel: boolean;
}

function hashDraft(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `pldr_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function createResearchDraft(source: ImmutableBasketVersion): ResearchDraftState {
  return Object.freeze({
    sourceSignature: source.signature,
    signature: source.signature,
    policy: source.policy,
    executionKeys: Object.freeze([...source.executionKeys]),
    isModifiedDraft: false,
    inheritsIndependentLabel: true,
  });
}

/**
 * Create a new modified research copy without mutating the source version or active manual basket (PL-37).
 * Any post-result edit strictly revokes `inheritsIndependentLabel`.
 */
export function editResearchDraft(
  draft: ResearchDraftState,
  patch: { policy?: BasketPolicy; executionKeys?: readonly string[] }
): ResearchDraftState {
  const nextPolicy = patch.policy ?? draft.policy;
  const nextKeys = patch.executionKeys ? [...patch.executionKeys] : [...draft.executionKeys];
  const signature = hashDraft(
    canonicalJson({
      sourceSignature: draft.sourceSignature,
      policy: nextPolicy,
      executionKeys: nextKeys,
    })
  );
  return Object.freeze({
    sourceSignature: draft.sourceSignature,
    signature,
    policy: nextPolicy,
    executionKeys: Object.freeze(nextKeys),
    isModifiedDraft: true,
    inheritsIndependentLabel: false,
  });
}
