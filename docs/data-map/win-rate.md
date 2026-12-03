# win-rate — وین‌ریت (درصد برد)

- Meaning: Percentage of winning trades among decided trades, rounded to 1 decimal in the frontend. In the FlagPro dashboard it is wins / (wins + losses), where break-even (effectiveR == 0 or netMoney == 0) and open trades are excluded; the Python backend uses wins / all closed trades with break-even counted as a loss.
- Detect: `win_?rate`

## Flow

FlagPro dashboard (world 1): `computePortfolioSimulation` classifies each `EvaluatedMoneyTrade` with `classifyOutcome`, counts wins and losses, and returns `kpis.winRate`. The same rule is repeated in `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `buildTimeframeSummary`, `buildNodeTypeTable`, `buildMouthDpTable` and `analyzeBacktestRun`, each building its own `winRate` field. The `Dashboard*Tab` components, `NodeTypeTableView`, `MouthDpTableView` and `BacktestAnalyzerView` only display or sort these fields.
FlagPro optimizer (part of world 1): `searchStrategies` recomputes wins and losses per candidate in typed arrays, uses `wr` for the risk class (thresholds in `riskClasses.ts`) and for the composite score (`winRateNorm`), and returns `OptimizerProfile.winRate` from `sim.kpis.winRate`.
FlagPro chart snapshot (world 2, independent of world 1): `runFlagProPipeline` and `applyTradeLedger` compute `stats.winRate` from the sign of R; `runToSnapshot` does the same for stored backtest runs; `FlagProSidebarPanel` shows it; `flagProSyncBus` and `save_flagpro_snapshot` store it (SQLite column `win_rate`).
Manual-trading journal (world 3, independent): `get_journal_analytics` computes `win_rate_pct` and breakdowns from `net_pnl`; `TradingAnalyticsModal` shows it.
Paper backtest report (world 4, independent): `compute_and_export_backtest` computes `win_rate` from `pnl_money`; `BacktestReportModal` shows it.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show | `latestAnalytics`, `win_rate`, `session_breakdown`, `tag_breakdown` | Shows the backend paper-backtest win rate and per-session and per-tag win rates; green when at least 50. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | show | `win_rate_pct`, `long_win_rate_pct`, `short_win_rate_pct`, `win_rate` | Shows journal KPI win rate, long/short split, and per-symbol and per-day rates from the backend. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computePortfolioSimulation`, `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `PatternKingRow`, `PeriodBreakdownRow`, `winRate` | wins / (wins + losses) via classifyOutcome, break-even and open excluded, 1 decimal, 0 when none decided; 4 compute sites. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use, define | `analyzeBacktestRun`, `searchStrategies`, `overallWinRate`, `winRateNorm`, `OptimizerProfile`, `sortCategoryProfiles` | wins / (wins + losses), break-even and open excluded, null when none decided; also scores and sorts strategies by it. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, use | `overallWinRate`, `winRate`, `lowMinWinRate`, `medMinWinRate` | Displays analyzer win rates and edits the risk-class win-rate thresholds. |
| `frontend/src/flagpro/dashboard/DashboardChainsTab.tsx` | show | `winRate` | Shows win rate per chain row from buildChainAnalytics. |
| `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` | show | `winRate`, `metricsSummary` | Shows the win rate saved inside each stored scenario summary. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `winRate`, `kpis` | Header card showing simulation kpis.winRate. |
| `frontend/src/flagpro/dashboard/DashboardKingsTab.tsx` | show, use | `winRate`, `onToggleSort` | Shows and sorts pattern-king rows by winRate. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `winRate`, `onToggleSort`, `kingsRows` | Shows the weekly breakdown win rate (sortable) and the worst-patterns table. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, use | `winRate`, `kpis`, `onToggleSlSort` | Shows win rate of exit-model rows, the four stop-loss mode battle, and period cards. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | compute | `runToSnapshot`, `winRate`, `decided` | Stored backtest run: wins / (wins + losses) by scaleOutAvgR sign, break-even and open excluded, 1 decimal. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `winRate`, `metricsSummary`, `handleSaveCurrentScenario` | Copies sim.kpis.winRate into the saved scenario summary and its default title. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | compute, define | `toRow`, `MouthDpRow`, `winRate`, `decided` | wins / (wins + losses) via classifyOutcome, open trades counted separately, null when none decided. |
| `frontend/src/flagpro/dashboard/MouthDpTableView.tsx` | show, use | `formatWinRate`, `winRate` | Formats and sorts the mouth-DP win rate column. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, define | `finalizeSplit`, `buildTimeframeSummary`, `buildNodeTypeTable`, `TypeSplitStats`, `NodeTypeRow`, `winRate` | wins / (wins + losses) via classifyOutcome, null when none decided; 3 compute sites (split, timeframe, zone row), zone winRate also feeds the risk class. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `formatWinRate`, `winRate`, `zoneSortValue` | Formats, shows and sorts zone and split win rates. |
| `frontend/src/flagpro/dashboard/riskClasses.ts` | define, use | `lowMinWinRate`, `medMinWinRate` | Default thresholds 60 and 50; a zone needs winRate at or above them to be low or medium risk. |
| `frontend/src/flagpro/engine/pipeline.ts` | compute, define | `runFlagProPipeline`, `emptyFlagProSnapshot`, `winRate` | Chart snapshot stats: win when scaleOutAvgR or realizedR above 0 (open partial-profit trades count), loss only if closed, wins / (wins + losses). |
| `frontend/src/flagpro/engine/tradeLedger.ts` | compute | `applyTradeLedger`, `winRate` | Recomputes stats after the ledger merge: closed trades only, win by R sign, wins / (wins + losses), 1 decimal. |
| `frontend/src/flagpro/sync/flagProSyncBus.ts` | carry, define | `StoredSymbolSummary`, `win_rate` | Type of the backend per-symbol summary returned by the snapshot API. |
| `frontend/src/flagpro/types.ts` | define | `SavedDashboardScenario`, `winRate` | Types of snapshot stats.winRate and scenario metricsSummary.winRate. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show | `snap`, `winRate` | Shows total trades with the snapshot win rate in the sidebar. |
| `frontend/src/types/chart.ts` | define | `BacktestAnalytics`, `CalendarDayStat`, `MyfxbookReportData`, `win_rate` | API response types for backend win rates (backtest, journal, calendar day). |
| `backend/backtest_service.py` | compute | `compute_and_export_backtest`, `win_rate` | wins (pnl_money above 0) / all closed trades, break-even counted as loss; 2 decimals overall, 1 decimal in session, direction and tag breakdowns. |
| `backend/flagpro_service.py` | carry | `save_flagpro_snapshot`, `win_rate` | Stores the frontend stats.winRate unchanged in the win_rate column and payload JSON. |
| `backend/journal_service.py` | compute | `get_journal_analytics`, `win_rate`, `win_rate_pct` | wins (net_pnl above 0) / all trades, break-even counted as loss; 2 decimals overall, 1 decimal in breakdowns; about 8 compute sites. |
| `backend/models.py` | define | `BacktestAnalyticsResponse`, `CalendarDaySummary`, `win_rate` | Pydantic response models with a win_rate float. |

## Inconsistencies

- `backend/backtest_service.py:compute_and_export_backtest` and `backend/journal_service.py:get_journal_analytics` count pnl <= 0 as a loss, so break-even is in the denominator; the dashboard functions in `analyticsEngine.ts`, `nodeTypeTable.ts`, `mouthDpTable.ts` and `backtestAnalyzer.ts` exclude break-even (`classifyOutcome`).
- `engine/pipeline.ts:runFlagProPipeline` counts a trade as a win when scaleOutAvgR or realizedR is above 0 even if still open, while `engine/tradeLedger.ts:applyTradeLedger` requires isClosed, so the sidebar number can change after the ledger merge. Both count a closed trade with R == 0 as a loss (`scaleOutAvgR <= 0 && realizedR <= 0`). Both also classify by the sign of R, whereas the dashboard `classifyOutcome` uses netMoney after commission (R == 0 is break-even).
- `dashboard/dataSource.ts:runToSnapshot` classifies by scaleOutAvgR sign and sets totalTrades to the closed count (wins + losses + break-even), while `runFlagProPipeline` sets totalTrades to all active trades including open ones.
- No-data value differs: `analyticsEngine.ts` returns 0, while `nodeTypeTable.ts`, `mouthDpTable.ts` and `backtestAnalyzer.ts` return null (shown as a dash).
- Rounding differs: the Python overall win rate has 2 decimals, Python breakdowns and all TypeScript values have 1 decimal.
