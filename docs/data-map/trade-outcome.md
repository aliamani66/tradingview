# trade-outcome — برد / باخت / سربه‌سر شدن هر معامله

- Meaning: The single rule that labels a FlagPro dashboard trade as `win`, `loss` or `breakeven`. effectiveR == 0 is break-even (even if commission makes netMoney slightly negative); otherwise netMoney above 0 is a win, below 0 a loss, exactly 0 break-even; open trades carry 0R and so are break-even.
- Detect: `classify_?outcome|trade_?outcome`

## Flow

`classifyOutcome(netMoney, effectiveR)` is defined once in `analyticsEngine.ts` and returns `TradeOutcome`.
`computePortfolioSimulation` calls it per trade to drive wins, losses, the break-even count and the streaks; the aggregators `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns` and `buildChainAnalytics` call it per grouped trade.
`analyzeBacktestRun`, `searchStrategies`, `buildTimeframeSummary`, `buildNodeTypeTable` and `buildMouthDpTable` call it to count wins and losses for win rate and profit factor; the label itself is not stored, only the counts.
Not covered by this rule (own R-sign rule via `summarizeTradeStats`, see win-rate): `runFlagProPipeline`, `applyTradeLedger`, `runToSnapshot`, and the Python backend.
Since E-02 a stopped trade can realize below -1R (candle gapping through the stop fills at the bar open), but the label is unaffected: anything below 0 is still a loss.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | use | `classifyOutcome`, `TradeOutcome`, `computePortfolioSimulation`, `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics` | Re-exports and applies the rule in the portfolio simulation, kings, period and chain breakdowns. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use | `classifyOutcome`, `analyzeBacktestRun`, `searchStrategies` | Counts wins and losses in the analyzer report, what-if block, hour and direction summaries, and the optimizer. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | use | `classifyOutcome`, `addTrade` | Counts wins and losses per mouth-DP bucket for closed trades only. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | use | `classifyOutcome`, `buildTimeframeSummary`, `buildNodeTypeTable` | Counts wins and losses per timeframe, zone and 70/30 split bucket for closed trades only. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | define | `classifyOutcome`, `TradeOutcome`, `evaluateTradeWithExitModel` | Defines `TradeOutcome` and `classifyOutcome` once as the single shared win/loss/breakeven rule. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | use | `buildBucketRow`, `classifyOutcome` | Classifies wins/losses in single-zone inspection buckets using `classifyOutcome`. |

## Inconsistencies

- `backend/backtest_service.py` and `backend/journal_service.py` use pnl above 0 as win and everything else as loss (no break-even class).

## Known differences

- `engine/tradeStatsSummary.ts:summarizeTradeStats` (used by `runFlagProPipeline`, `applyTradeLedger`, `runToSnapshot`) classifies by the sign of scaleOutAvgR, without commission, so a tiny win eaten by commission is a win in the snapshot stats and a loss in the dashboard; intentional: the chart side has no money settings.
