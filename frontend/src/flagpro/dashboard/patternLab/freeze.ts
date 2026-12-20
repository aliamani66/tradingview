import { canonicalJson } from './profile';

export interface FrozenBasketVersion {
  readonly versionId: string;
  readonly runId: string;
  readonly sourceMarket: string;
  readonly symbol: string;
  readonly vaultStartMs: number;
  readonly vaultEndMs: number;
  readonly selectedExecutionKeys: readonly string[];
  readonly previewOnly: boolean;
  readonly trainNetMoney: number;
  readonly frozenAtMs: number;
  readonly signature: string;
}

function hashFreeze(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `plfz_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Freeze an immutable basket version ready for explicit final 20% vault evaluation (PL-39).
 */
export function freezeBasketVersion(params: {
  profileSignature?: string;
  versionId: string;
  runId: string;
  sourceMarket: string;
  symbol: string;
  vaultStartMs: number;
  vaultEndMs: number;
  selectedExecutionKeys: readonly string[];
  previewOnly: boolean;
  trainNetMoney: number;
  frozenAtMs: number;
}): FrozenBasketVersion {
  const keys = Object.freeze([...params.selectedExecutionKeys]);
  const signature = hashFreeze(
    canonicalJson({
      versionId: params.versionId,
      runId: params.runId,
      profileSignature: params.profileSignature ?? null,
      sourceMarket: params.sourceMarket,
      symbol: params.symbol,
      vaultStartMs: params.vaultStartMs,
      vaultEndMs: params.vaultEndMs,
      selectedExecutionKeys: keys,
      previewOnly: params.previewOnly,
    })
  );

  return Object.freeze({
    versionId: params.versionId,
    runId: params.runId,
    sourceMarket: params.sourceMarket,
    symbol: params.symbol,
    vaultStartMs: params.vaultStartMs,
    vaultEndMs: params.vaultEndMs,
    selectedExecutionKeys: keys,
    previewOnly: params.previewOnly,
    trainNetMoney: params.trainNetMoney,
    frozenAtMs: params.frozenAtMs,
    signature,
  });
}
