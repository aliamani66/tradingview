/**
 * One rule for the chart-side trade numbers (`snapshot.stats`), shared by `runFlagProPipeline`,
 * `applyTradeLedger` and the stored-run `runToSnapshot`.
 *
 * - Only closed trades are a win or a loss; by the sign of the scale-out R (> 0 win, < 0 loss, 0 break-even).
 * - winRate = wins / (wins + losses), 1 decimal, 0 when nothing is decided. Break-even and open trades are outside it.
 * - netR = sum of scaleOutAvgR of closed trades, 2 decimals (owner decision 2026-12-03: scale-out exit).
 * - openTrades = every trade that is not closed; totalTrades = all trades, closed and open.
 */
export interface TradeStatsInput {
  isClosed: boolean;
  scaleOutAvgR: number;
  rResult?: number;
  outcome?: 'win' | 'loss' | 'be' | 'open';
}

export interface TradeStatsSummary {
  wins: number;
  losses: number;
  openTrades: number;
  winRate: number;
  netR: number;
  totalTrades: number;
}

export function summarizeTradeStats(trades: readonly TradeStatsInput[]): TradeStatsSummary {
  let wins = 0;
  let losses = 0;
  let openTrades = 0;
  let netR = 0;
  for (const t of trades) {
    if (!t.isClosed) {
      openTrades++;
      continue;
    }
    const r = t.rResult ?? t.scaleOutAvgR;
    if (r > 0) wins++;
    else if (r < 0) losses++;
    netR += r;
  }
  const decided = wins + losses;
  return {
    wins,
    losses,
    openTrades,
    winRate: decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0,
    netR: Number(netR.toFixed(2)),
    totalTrades: trades.length,
  };
}
