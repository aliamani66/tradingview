import type { ExposureStatus } from './contracts';
import type { StorageLike } from './session';

export const PATTERN_LAB_EXPOSURE_STORAGE_KEY = 'flagpro_pattern_lab_exposure_v1';

export interface ExposureLogEntry {
  readonly sourceMarket: string;
  readonly symbol: string;
  readonly runId: string;
  readonly rangeStartMs: number;
  readonly rangeEndMs: number;
  readonly reason: 'unlocked_view' | 'legacy_reveal' | 'final_evaluation';
  readonly recordedAtMs: number;
  readonly versionId: string | null;
}

export interface ExposureLedger {
  readonly version: 1;
  readonly complete: boolean;
  readonly entries: readonly ExposureLogEntry[];
}

export interface ExposureCheckResult {
  readonly status: ExposureStatus;
  readonly overlappingEntries: readonly ExposureLogEntry[];
}

export function createEmptyExposureLedger(): ExposureLedger {
  return { version: 1, complete: true, entries: [] };
}

function readLedger(storage: StorageLike | null | undefined): ExposureLedger | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PATTERN_LAB_EXPOSURE_STORAGE_KEY);
    if (!raw) return createEmptyExposureLedger();
    const parsed = JSON.parse(raw) as Partial<ExposureLedger>;
    if (
      !parsed ||
      parsed.version !== 1 ||
      parsed.complete !== true ||
      !Array.isArray(parsed.entries)
    ) {
      return null;
    }
    return {
      version: 1,
      complete: true,
      entries: parsed.entries,
    };
  } catch {
    return null;
  }
}

/**
 * Check monitored local exposure history for overlapping (sourceMarket, symbol, timeRange) (PL-38).
 * Ignores runId/model/filename so renaming a run never fakes freshness.
 * Any missing/corrupt/unreadable ledger strictly returns `'unknown'` (never `'fresh'`).
 */
export function checkVaultExposure(params: {
  storage: StorageLike | null | undefined;
  sourceMarket: string;
  symbol: string;
  rangeStartMs: number;
  rangeEndMs: number;
}): ExposureCheckResult {
  const { storage, sourceMarket, symbol, rangeStartMs, rangeEndMs } = params;
  const ledger = readLedger(storage);
  if (!ledger) {
    return { status: 'unknown', overlappingEntries: [] };
  }
  const overlappingEntries = ledger.entries.filter(
    (e) =>
      e.sourceMarket === sourceMarket &&
      e.symbol === symbol &&
      e.rangeStartMs < rangeEndMs &&
      rangeStartMs < e.rangeEndMs
  );
  return {
    status: overlappingEntries.length > 0 ? 'previously_seen' : 'fresh',
    overlappingEntries,
  };
}

/**
 * Record an observation into the versioned local exposure ledger. Returns `false` if storage fails.
 */
export function recordVaultExposure(params: {
  storage: StorageLike | null | undefined;
  entry: ExposureLogEntry;
}): boolean {
  const { storage, entry } = params;
  if (!storage) return false;
  const current = readLedger(storage);
  if (!current) return false;
  const next: ExposureLedger = {
    version: 1,
    complete: true,
    entries: [...current.entries, entry],
  };
  try {
    storage.setItem(PATTERN_LAB_EXPOSURE_STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}
