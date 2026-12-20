# profit-factor â€” Ù¾Ø±ÙˆÙÛŒØª ÙÚ©ØªÙˆØ±

- Meaning: Gross profit divided by gross loss, rounded to 2 decimals. In the frontend gross profit sums netMoney of closed trades with netMoney >= 0 and gross loss sums the absolute netMoney of closed trades below 0 (commission included, so a stopped-at-entry trade adds to gross loss). When gross loss is 0 the value is 99.9 (frontend) or 99.99 (Python) if there is any profit, else 0.
- Detect: `profit_?factor`

## Flow

FlagPro dashboard (world 1): `computePortfolioSimulation` accumulates `grossProfit` and `grossLoss` from each closed trade netMoney and returns `kpis.profitFactor`. `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `buildTimeframeSummary`, `buildNodeTypeTable`, `buildMouthDpTable` and `analyzeBacktestRun` each repeat the same gp / gl formula for their own rows.
FlagPro optimizer (part of world 1): `searchStrategies` accumulates gp and gl in typed arrays per zone, session and side, computes `pf` per candidate, scores it (`pfNorm`, capped at 4) and returns `OptimizerProfile.profitFactor` from `sim.kpis.profitFactor`.
Views: `DashboardHeaderKpis`, `DashboardMonitoringTabs`, `DashboardOptimizationTabs`, `DashboardChainsTab`, `NodeTypeTableView`, `MouthDpTableView` and `BacktestAnalyzerView` only show or sort the field. `FlagProDashboardApp` saves it in the scenario summary shown by `DashboardEquityTab`.
Manual-trading journal (world 2, independent): `get_journal_analytics` computes `profit_factor` from `net_pnl`; `TradingAnalyticsModal` shows it.
Paper backtest report (world 3, independent): `compute_and_export_backtest` computes `profit_factor` from `pnl_money`, uses it for the verdict; `BacktestReportModal` shows it.
The FlagPro chart snapshot (`stats` in `types.ts`) has no profit factor.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show, use | `latestAnalytics`, `profit_factor`, `isProfitable` | Shows backend profit factor; green at 1.3 or more, and isProfitable needs it at 1.3 or more plus positive expectancy. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | show | `profit_factor` | Shows journal KPI profit factor; green at 1.2 or more. |
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | use | `PatternLabWorkspace` | Exports the frozen rules and replay statistics in a separate scenario. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, use, define | `computePortfolioSimulation`, `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `PatternKingRow`, `PeriodBreakdownRow`, `profitFactor` | gp / gl with gp = netMoney >= 0, gl = abs(netMoney) < 0, 2 decimals, 99.9 if no loss; 4 compute sites; kings verdict uses pf thresholds 1.6, 1.15 and 0.8. |
| `frontend/src/flagpro/backtest/headlessRunner.ts` | show, carry | `executeHeadlessBacktest`, `profitFactor` | Copies `sim.kpis.profitFactor` into `HeadlessRunSummary` and prints it in the headless summary output. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use, define | `analyzeBacktestRun`, `searchStrategies`, `pfNorm`, `OptimizerProfile`, `sortCategoryProfiles`, `profitFactor` | gp / gl, 2 decimals, 99.9 if no loss, null when no trades in report rows; picks keep and drop recommendations by PF and scores strategies by it. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `selectSliceStrategy` | Keeps train zones with `profitFactor >= minTrainPf` as selected validation zones. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | compute, carry | `scanAllModelsTruthMatrix`, `summarizeRSlice`, `SurvivorZoneRow`, `profitFactor` | Computes H1/H2 R-based profit factor for pre-screening and carries `sim.kpis.profitFactor` onto survivor rows and forensic slice summaries. |
| `frontend/src/flagpro/dashboard/NodeInspectorModal.tsx` | show | `BreakdownSection`, `profitFactor` | Displays profit factor for every single-zone inspection breakdown row. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | use, carry | `discoverContextualSetups`, `DiscoveredContextualSetup`, `profitFactor` | Filters candidates by H1/H2 R-based PF and compares filtered vs raw baseline `profitFactor`. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | compute, carry | `mineRecurringSubChains`, `summarizeRSets`, `profitFactor` | Screens recurring sub-chains on H1/H2 R-based PF (`>= 1.05`) and stores overall PF on each hit. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | show | `profitFactor`, `oosProfitFactor` | Shows OOS / baseline / per-fold / per-zone PF (2 decimals, `∞` when no loss). |
| `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx` | show | `DashboardTruthScanTab`, `profitFactor` | Displays profit factor for discovered recurring sub-chain hits. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, use | `profitFactor`, `overallPf`, `whatIfRecommended` | Shows PF in reports, baseline vs filtered comparison, strategy table, and filters zones by PF at least 1.0 and hours below 0.75. |
| `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` | show | `profitFactor`, `metricsSummary` | Shows PF saved inside each stored scenario summary. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `profitFactor`, `kpis` | Header card showing simulation kpis.profitFactor. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `profitFactor`, `onToggleSort` | Shows weekly breakdown PF and allows sorting by it. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, use | `profitFactor`, `kpis`, `onToggleSlSort` | Shows PF of exit-model rows, the four stop-loss mode battle and period cards, with sort. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `profitFactor`, `metricsSummary` | Copies sim.kpis.profitFactor into the saved scenario. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | compute, define | `toRow`, `MouthDpRow`, `profitFactor` | gp / gl via closed trades, 2 decimals, 99.9 if no loss, null when no closed trades. |
| `frontend/src/flagpro/dashboard/MouthDpTableView.tsx` | show, use | `formatPf`, `profitFactor` | Formats and sorts the mouth-DP profit factor column. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, define | `finalizeSplit`, `buildTimeframeSummary`, `buildNodeTypeTable`, `TypeSplitStats`, `NodeTypeRow`, `profitFactor` | gp / gl, 2 decimals, 99.9 if no loss, null when no closed trades; 3 compute sites (split, timeframe, zone row). |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `formatPf`, `profitFactor` | Formats, shows and sorts zone, timeframe and split PF. |
| `frontend/src/flagpro/types.ts` | define | `SavedDashboardScenario`, `profitFactor` | Type of the scenario metricsSummary.profitFactor. |
| `frontend/src/types/chart.ts` | define | `BacktestAnalytics`, `MyfxbookReportData`, `profit_factor` | API response types for the backend backtest, direction breakdown and journal per-symbol profit factor. |
| `backend/backtest_service.py` | compute, use | `compute_and_export_backtest`, `profit_factor` | gross_profit / abs(gross_loss), wins are pnl_money above 0 and losses pnl_money below 0 (break-even is neither), 99.99 if no loss; also direction breakdown; feeds the verdict (1.3 and 1.0 thresholds). |
| `backend/journal_service.py` | compute | `get_journal_analytics`, `profit_factor` | Overall and per-symbol gross win / gross loss from net_pnl, 2 decimals, 99.99 if no loss. |
| `frontend/src/flagpro/dashboard/regimeValidationEngine.ts` | compute, define | `analyzeMarketRegimePerformance`, `buildRows`, `profitFactor` | Computes per-regime grossWin / grossLoss profit factor (capped at 99.9 when grossLoss is 0 and grossWin > 0). |
| `backend/models.py` | define | `BacktestAnalyticsResponse`, `profit_factor` | Pydantic response model with a profit_factor float. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use, carry | `evaluateCandidateOnTrack`, `profitFactor`, `MIN_PROFIT_FACTOR` | Enforces `profitFactor >= MIN_PROFIT_FACTOR` (1.15) and uplift gating on 80% monthly discovery candidates. |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show | `DashboardMonthlyScreenerTab`, `profitFactor` | Displays and sorts profit factor on both 80% reports and the 20% vault breakdown. |

## Inconsistencies

- Cap when there is no loss differs: all TypeScript sites return 99.9, `backend/backtest_service.py:compute_and_export_backtest` and `backend/journal_service.py:get_journal_analytics` return 99.99.
- No-data value differs: `analyticsEngine.ts` returns 0, while `nodeTypeTable.ts`, `mouthDpTable.ts` and `backtestAnalyzer.ts` return null when there are no closed trades.
- Gross-profit boundary: the frontend puts netMoney == 0 into gross profit (>= 0) and Python puts pnl == 0 into losses (<= 0); no effect on the ratio because the amount is 0.
- Thresholds for "good" differ by screen: `BacktestReportModal.tsx` uses 1.3, `TradingAnalyticsModal.tsx` uses 1.2, `buildPatternKingsLeaderboard` verdicts use 1.6 and 1.15, `backtestAnalyzer.ts` uses 1.05 and 1.8.
| `frontend/src/flagpro/dashboard/patternLab/modelGrid.ts` | use | `ExitPeerStatus` | Pattern Lab (ProfitFactorKind) |
| `frontend/src/flagpro/dashboard/patternLab/netQuality.ts` | use | `ProfitFactorKind` | Pattern Lab (ProfitFactorKind) |
