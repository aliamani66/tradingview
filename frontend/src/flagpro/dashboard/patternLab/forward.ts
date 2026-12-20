export interface ForwardTradeInput {
  readonly opportunityKey: string;
  readonly symbol: string;
  readonly entryTimeMs: number;
  readonly exitTimeMs: number;
  readonly isClosed: boolean;
  readonly netMoney: number;
  readonly riskMoney: number;
  readonly origin: 'demo' | 'historical_append';
}

export interface ForwardDemoSummary {
  readonly versionId: string;
  readonly symbol: string;
  readonly effectiveStartExclusiveMs: number;
  readonly trades: readonly ForwardTradeInput[];
  readonly closedCount: number;
  readonly openCount: number;
  readonly closedNetMoney: number;
}

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Track strictly post-freeze forward/demo records for a single frozen version (PL-44).
 * - Entry must satisfy `entryTimeMs > max(frozenAtMs, lastDataTimeMs)` (equality excluded!).
 * - Matches symbol strictly.
 * - Deduplicates overlapping files by `opportunityKey`, upgrading open -> closed on the same key.
 */
export function trackForwardDemo(params: {
  versionId: string;
  symbol: string;
  frozenAtMs: number;
  lastDataTimeMs: number;
  records: readonly ForwardTradeInput[];
}): ForwardDemoSummary {
  const effectiveStartExclusiveMs = Math.max(params.frozenAtMs, params.lastDataTimeMs);
  const byKey = new Map<string, ForwardTradeInput>();

  for (const rec of params.records) {
    if (rec.symbol !== params.symbol) continue;
    if (rec.entryTimeMs <= effectiveStartExclusiveMs) continue;

    const existing = byKey.get(rec.opportunityKey);
    if (!existing) {
      byKey.set(rec.opportunityKey, rec);
      continue;
    }
    // Upgrade an open trade record to closed when later overlapping data settles it
    if (!existing.isClosed && rec.isClosed) {
      byKey.set(rec.opportunityKey, rec);
    }
  }

  const trades = Array.from(byKey.values()).sort(
    (a, b) => a.entryTimeMs - b.entryTimeMs || codePointCompare(a.opportunityKey, b.opportunityKey)
  );
  const closed = trades.filter((t) => t.isClosed);
  const closedNetMoney = closed.reduce((s, t) => s + t.netMoney, 0);

  return {
    versionId: params.versionId,
    symbol: params.symbol,
    effectiveStartExclusiveMs,
    trades,
    closedCount: closed.length,
    openCount: trades.length - closed.length,
    closedNetMoney,
  };
}
