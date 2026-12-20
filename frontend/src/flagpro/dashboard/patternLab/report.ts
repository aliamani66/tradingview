import type { ForwardDemoSummary } from './forward';

export interface ReproducibleReportInput {
  readonly versionId: string;
  readonly profileSignature: string;
  readonly seed: number;
  readonly vaultRevealed: boolean;
  readonly vaultData?: unknown;
  readonly forward?: ForwardDemoSummary | null;
  readonly extra?: Readonly<Record<string, unknown>>;
}

/**
 * Serialize a reproducible JSON report omitting vault data unless explicitly revealed (PL-44).
 */
export function buildReproducibleReportJson(input: ReproducibleReportInput): string {
  const payload: Record<string, unknown> = {
    versionId: input.versionId,
    profileSignature: input.profileSignature,
    seed: input.seed,
    vaultRevealed: input.vaultRevealed,
    ...(input.vaultRevealed && input.vaultData !== undefined
      ? { vaultData: input.vaultData }
      : {}),
    ...(input.forward ? { forward: input.forward } : {}),
    ...(input.extra ? { extra: input.extra } : {}),
  };
  return JSON.stringify(payload, null, 2);
}
