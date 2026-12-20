# win-rate â€” ÙˆÛŒÙ†â€ŒØ±ÛŒØª (Ø¯Ø±ØµØ¯ Ø¨Ø±Ø¯)

- Meaning: Percentage of winning trades among decided trades, rounded to 1 decimal in the frontend. In the FlagPro dashboard it is wins / (wins + losses), where break-even (effectiveR == 0 or netMoney == 0) and open trades are excluded; the Python backend does the same (wins / (wins + losses), pnl == 0 is break-even and returned as `breakeven`).
- Detect: `win_?rate`

## Flow

FlagPro dashboard (world 1): `computePortfolioSimulation` classifies each `EvaluatedMoneyTrade` with `classifyOutcome`, counts wins and losses, and returns `kpis.winRate`. The same rule is repeated in `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `buildTimeframeSummary`, `buildNodeTypeTable`, `buildMouthDpTable` and `analyzeBacktestRun`, each building its own `winRate` field. The `Dashboard*Tab` components, `NodeTypeTableView`, `MouthDpTableView` and `BacktestAnalyzerView` only display or sort these fields.
FlagPro optimizer (part of world 1): `searchStrategies` recomputes wins and losses per candidate in typed arrays, uses `wr` for the risk class (thresholds in `riskClasses.ts`) and for the composite score (`winRateNorm`), and returns `OptimizerProfile.winRate` from `sim.kpis.winRate`.
FlagPro chart snapshot (world 2, independent of world 1): `runFlagProPipeline`, `applyTradeLedger` and `runToSnapshot` (stored backtest runs) all call `summarizeTradeStats`, which computes `stats.winRate` from the sign of `scaleOutAvgR` of closed trades; `FlagProSidebarPanel` shows it; `flagProSyncBus` and `save_flagpro_snapshot` store it (SQLite column `win_rate`).
Manual-trading journal (world 3, independent): `get_journal_analytics` computes `win_rate_pct` and breakdowns from `net_pnl`; `TradingAnalyticsModal` shows it.
Paper backtest report (world 4, independent): `compute_and_export_backtest` computes `win_rate` from `pnl_money`; `BacktestReportModal` shows it.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show | `latestAnalytics`, `win_rate`, `session_breakdown`, `tag_breakdown` | Shows the backend paper-backtest win rate and per-session and per-tag win rates; green when at least 50. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | show | `win_rate_pct`, `long_win_rate_pct`, `short_win_rate_pct`, `win_rate` | Shows journal KPI win rate, long/short split, and per-symbol and per-day rates from the backend. |
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | use | `PatternLabWorkspace` | Exports the frozen rules and replay statistics in a separate scenario. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computePortfolioSimulation`, `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `PatternKingRow`, `PeriodBreakdownRow`, `winRate` | wins / (wins + losses) via classifyOutcome, break-even and open excluded, 1 decimal, 0 when none decided; 4 compute sites. |
| `frontend/src/flagpro/backtest/headlessRunner.ts` | show, carry | `executeHeadlessBacktest`, `winRate` | Copies `sim.kpis.winRate` into `HeadlessRunSummary` and prints it in the headless summary output. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use, define | `analyzeBacktestRun`, `searchStrategies`, `overallWinRate`, `winRateNorm`, `OptimizerProfile`, `sortCategoryProfiles` | wins / (wins + losses), break-even and open excluded, null when none decided; also scores and sorts strategies by it. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `evaluateSliceFilter` | Reports slice `winRate` from `computePortfolioSimulation` KPIs. |
| `frontend/src/flagpro/dashboard/regimeValidationEngine.ts` | compute, define | `analyzeMarketRegimePerformance`, `buildRows`, `winRate` | Computes 1-decimal decided `winRate` (`wins / (wins + losses)`) per regime row. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | compute, carry | `scanAllModelsTruthMatrix`, `summarizeRSlice`, `SurvivorZoneRow`, `winRate` | Carries `sim.kpis.winRate` onto survivor rows and computes win rate in forensic slice summaries. |
| `frontend/src/flagpro/dashboard/NodeInspectorModal.tsx` | show | `BreakdownSection`, `winRate` | Shows win rate % in the single-zone inspection tables and cards. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | carry | `discoverContextualSetups`, `DiscoveredContextualSetup`, `winRate` | Copies `sim.kpis.winRate` onto each discovered contextual setup row. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | show | `winRate`, `oosWinRate` | Shows OOS / baseline / per-fold / per-zone win rates (%). |
| `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx` | show | `DashboardTruthScanTab`, `winRate` | Displays win rates across forensic re-entry cards, recurring sub-chain rows, and contextual setup cards. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, use | `overallWinRate`, `winRate`, `lowMinWinRate`, `medMinWinRate` | Displays analyzer win rates and edits the risk-class win-rate thresholds. |
| `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` | show | `winRate`, `metricsSummary` | Shows the win rate saved inside each stored scenario summary. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `winRate`, `kpis` | Header card showing simulation kpis.winRate. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `winRate`, `onToggleSort` | Shows the weekly breakdown win rate (sortable). |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, use | `winRate`, `kpis`, `onToggleSlSort` | Shows win rate of exit-model rows, the four stop-loss mode battle, and period cards. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `winRate`, `metricsSummary`, `handleSaveCurrentScenario` | Copies sim.kpis.winRate into the saved scenario summary and its default title. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | compute, define | `toRow`, `MouthDpRow`, `winRate`, `decided` | wins / (wins + losses) via classifyOutcome, open trades counted separately, null when none decided. |
| `frontend/src/flagpro/dashboard/MouthDpTableView.tsx` | show, use | `formatWinRate`, `winRate` | Formats and sorts the mouth-DP win rate column. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, define | `finalizeSplit`, `buildTimeframeSummary`, `buildNodeTypeTable`, `TypeSplitStats`, `NodeTypeRow`, `winRate` | wins / (wins + losses) via classifyOutcome, null when none decided; 3 compute sites (split, timeframe, zone row), zone winRate also feeds the risk class. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | compute | `mineRecurringSubChains`, `summarizeRSets`, `winRate` | Computes R-sign `winRate` for each recurring sub-chain candidate. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `formatWinRate`, `winRate`, `zoneSortValue` | Formats, shows and sorts zone and split win rates. |
| `frontend/src/flagpro/dashboard/riskClasses.ts` | define, use | `lowMinWinRate`, `medMinWinRate` | Default thresholds 60 and 50; a zone needs winRate at or above them to be low or medium risk. |
| `frontend/src/flagpro/engine/pipeline.ts` | define | `emptyFlagProSnapshot`, `winRate` | Initial snapshot with winRate 0; the live stats come from `summarizeTradeStats`. |
| `frontend/src/flagpro/engine/tradeStatsSummary.ts` | compute, define | `summarizeTradeStats`, `TradeStatsSummary`, `winRate` | One shared rule for the chart snapshot stats: only closed trades count, scaleOutAvgR above 0 is a win, below 0 a loss, 0 is break-even; wins / (wins + losses), 1 decimal, 0 when none decided. Called by `runFlagProPipeline`, `applyTradeLedger` and `runToSnapshot`. |
| `frontend/src/flagpro/sync/flagProSyncBus.ts` | carry, define | `StoredSymbolSummary`, `win_rate` | Type of the backend per-symbol summary returned by the snapshot API. |
| `frontend/src/flagpro/types.ts` | define | `SavedDashboardScenario`, `winRate` | Types of snapshot stats.winRate and scenario metricsSummary.winRate. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show | `snap`, `winRate` | Shows total trades with the snapshot win rate in the sidebar. |
| `frontend/src/types/chart.ts` | define | `BacktestAnalytics`, `CalendarDayStat`, `MyfxbookReportData`, `win_rate` | API response types for backend win rates (backtest, journal, calendar day). |
| `backend/backtest_service.py` | compute | `compute_and_export_backtest`, `win_rate` | wins (pnl_money above 0) / (wins + losses), losses are pnl_money below 0, break-even (0) counted separately as `breakeven` and kept out of the denominator; 2 decimals overall, 1 decimal in session, direction and tag breakdowns. |
| `backend/flagpro_service.py` | carry | `save_flagpro_snapshot`, `win_rate` | Stores the frontend stats.winRate unchanged in the win_rate column and payload JSON. |
| `backend/journal_service.py` | compute | `get_journal_analytics`, `win_rate`, `win_rate_pct` | wins (net_pnl above 0) / (wins + losses), losses are net_pnl below 0, break-even (0) counted separately (`breakeven_count`, `breakeven`) and kept out of the denominator; 2 decimals overall, 1 decimal in breakdowns; about 8 compute sites. |
| `backend/models.py` | define | `BacktestAnalyticsResponse`, `CalendarDaySummary`, `win_rate` | Pydantic response models with a win_rate float and a breakeven count. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use, carry | `evaluateCandidateOnTrack`, `winRate`, `failedWinRate` | Enforces `minHighWrPct` (default 50%) strictly on the `high_wr_1to2` track while allowing `WR < 50%` on `high_rr_1to6`. |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show | `DashboardMonthlyScreenerTab`, `FunnelEmptyCard`, `winRate`, `failedWinRate` | Displays and sorts win rate across both tracks and reports `failedWinRate` in the 1:2 funnel card. |

## Inconsistencies

- No-data value differs: `analyticsEngine.ts` returns 0, while `nodeTypeTable.ts`, `mouthDpTable.ts` and `backtestAnalyzer.ts` return null (shown as a dash).
- Rounding differs: the Python overall win rate has 2 decimals, Python breakdowns and all TypeScript values have 1 decimal.

| `frontend/src/flagpro/dashboard/patternLab/verdict.ts` | use | `verdict` | Pattern Lab (winRatePct) |
## Known differences

- The chart snapshot (`summarizeTradeStats`) classifies a closed trade by the sign of `scaleOutAvgR`, while the dashboard `classifyOutcome` uses net money after commission (R == 0 is break-even there), so a tiny win eaten by commission is a win on the chart side and a loss on the dashboard; intentional: the chart side has no money settings.
