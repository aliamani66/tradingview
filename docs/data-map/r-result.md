# r-result — نتیجهٔ معامله به R

- Meaning: Result of a trade in R units (1R = the stop distance). For FlagPro it is `effectiveR` = R of the chosen exit model on the chosen SL mode (`resolveEffectiveRForExitModel`); the default exit model `scale_out_be` gives `scaleOutAvgR` = sum(weight x TP multiple) of closed tranches (equal `1/6` per TP1..TP6) + remaining weight x trailing-stop R (TP1 +0.17 ... TP6 +4.33, stop -1, open 0).
- Detect: `effective_?r(for|\b)|avg_?r\b|sum_?r\b|expectancy_?r|r_?multiple`

## Flow

FlagPro dashboard world:
- `singleNodeSim.ts` simulates 3 tracks per SL mode (fixed, scale_out, be_only) and stores `scaleOutAvgR` (via `computeScaleOutAvgR`) and `standardR` (fixed-track R: +10 at TP6, 0 otherwise, or the stop R — the stop price, or the bar open when a candle gaps through the stop, so it can be below -1) in `SingleSlModeOutcome`, inside `SimulatedTradeSetup.slModes`.
- `analyticsEngine.resolveEffectiveRForExitModel` turns one setup + exit model + SL mode into `effectiveR`; `computePortfolioSimulation` stores it in `EvaluatedMoneyTrade.effectiveR` (0 when the trade is not closed); money = `effectiveR` x riskMoney - commission.
- `classifyOutcome(netMoney, effectiveR)` decides win / loss / breakeven (R = 0 is breakeven); the tables sum `effectiveR` into `sumR` / `netR` / `avgR`.
- `backtestAnalyzer.extractTopStrategies` re-implements the same R rules inline with typed arrays (4 SL modes x 18 exit models).
- Shown in: journal column, equity-curve tooltip, node-type table (Average R, sumR), timeframe / hour / direction summaries, analyzer view.

Chart / stored-run snapshot world (independent of the dashboard money model): `summarizeTradeStats` (called by `pipeline.ts`, `tradeLedger.ts` and `dataSource.runToSnapshot`) builds `stats.netR` as the sum of `scaleOutAvgR` of closed trades; the sidebar shows `scaleOutAvgR` per trade.

Manual-trading backtest world (Python, independent): `backend/backtest_service.py` computes `expectancy_r` from paper-trade `realized_r`; shown in `BacktestReportModal`.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show, use | `BacktestReportModal`, `expectancy_r` | Shows Expectancy in R and uses expectancy_r above 0 together with profit factor for the profitable verdict. |
| `frontend/src/flagpro/dashboard/patternLab/researchTransport.ts` | use | `packResearch` | Transfers finite model data in Float64 columns and preserves missing values. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define, use | `resolveEffectiveRForExitModel`, `classifyOutcome`, `computePortfolioSimulation`, `effectiveR`, `totalNetR` | Main R calculation per exit model; effectiveR is booked only when the trade is closed, then summed into netR groupings. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `resolveEffectiveRForExitModel`, `resolveTradeExitMs` | Uses the closed/open state and exit timestamp of the resolved R tracks (never the R value) to detect open trades during train/test purging. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | compute, use | `weeklyBlockBootstrapCi95`, `runPermutationNullCheck`, `scanAllModelsTruthMatrix`, `buildForensicDiagnostics`, `resolveEffectiveRForExitModel` | Reads `effectiveR` per SL mode and exit model, computes mean R, weekly bootstrap CI95, and permutation null checks. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | use | `discoverContextualSetups`, `resolveEffectiveRForExitModel`, `effectiveR` | Pre-resolves `effectiveR` per SL and exit model for fast H1/H2 filtering and bootstrap CI95 checks. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use | `extractTopStrategies`, `analyzeBacktestRun`, `slScaleAvgRArr`, `sumR` | Inline copy of the exit-model R rules for the optimizer, plus sumR per timeframe / hour / direction. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, use | `BacktestAnalyzerView`, `sumR` | Shows sumR per timeframe, hour and direction and flags bad hours by sumR. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `DashboardMonitoringTabs`, `effectiveR` | Journal column Result in R with sorting and win / loss colour. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry, compute | `normalizeStoredTrade`, `runToSnapshot`, `scaleOutAvgR` | Loads scaleOutAvgR from stored runs; snapshot stats come from `summarizeTradeStats`. |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show | `EquityCurveCanvas`, `hoveredPoint` | Tooltip prints the R of the hovered equity point. |
| `frontend/src/flagpro/dashboard/journalExportUtils.ts` | use | `filterJournalRows`, `journalSortValue`, `effectiveR` | Shared journal WIN/LOSS filter and sort key using effective/resolved R. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | compute | `computeRunJournal`, `sumR`, `effectiveR` | Sums `sumR` across all filtered journal rows on the server. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | use | `addTrade`, `classifyOutcome` | Classifies each trade with classifyOutcome (netMoney and effectiveR) for the bucket tables. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, use | `buildNodeTypeTable`, `buildTimeframeSummary`, `exitSumR`, `avgR` | avgR = sumR / closed trades; exitSumR sums effectiveR of every exit model to find the best exit model per node type. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `NodeTypeTableView`, `formatAvgR`, `avgR` | Shows and sorts the Average R column and the timeframe sumR. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | compute | `resolveEffectiveRForExitModel`, `evaluateTradeWithExitModel`, `effectiveR`, `scaleOutAvgR` | Shared R calculation per exit model and SL mode; turns fixed, scale-out, and BE tracks into `effectiveR` / `rResult`. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | use, compute | `mineRecurringSubChains`, `resolveEffectiveRForExitModel`, `summarizeRSets`, `h1SumR`, `h2SumR`, `sumR` | Evaluates closed trade `effectiveR` per `(slMode, exitModel)` pair across H1/H2 halves and verifies uplift & bootstrap CI95. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | compute | `simulateSingleModeLifecycle`, `scaleOutAvgR`, `standardR` | Creates scaleOutAvgR (computeScaleOutAvgR of the scale_out track) and standardR (stop R of the fixed track — the bar open when a candle gaps through the stop, so it can be below -1; +10 on TP6, else 0) per SL mode. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | carry, compute | `withFreshOutcome`, `applyTradeLedger`, `scaleOutAvgR` | Copies scaleOutAvgR and re-evaluated `rResult` onto recorded trades; snapshot stats come from `summarizeTradeStats`. |
| `frontend/src/flagpro/engine/tradeStatsSummary.ts` | compute | `summarizeTradeStats`, `scaleOutAvgR`, `rResult` | netR = sum of closed trade `rResult ?? scaleOutAvgR`, 2 decimals; win above 0, loss below 0, 0 break-even. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | carry, show | `advanceEnteredTrade`, `cloneTradeWithExecution`, `scaleOutAvgR`, `rResult` | Attaches evaluated `rResult` on cloned active trades while keeping raw `scaleOutAvgR` untouched, and writes R to CSV export. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | use, show | `buildInspectOverlay`, `evaluateTradeWithExitModel`, `rResult`, `scaleOutAvgR` | Builds the exit label (+R or SL -1R) for the replay overlay from `evaluateTradeWithExitModel`, or `rResult ?? scaleOutAvgR` when no exit model is set. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | show, use | `FlagProChartHud`, `rResult`, `scaleOutAvgR` | Displays exact `rResult ?? scaleOutAvgR` and exit reason in the box hover HUD. |
| `frontend/src/flagpro/types.ts` | define, compute | `computeScaleOutAvgR`, `SingleSlModeOutcome`, `SimulatedTradeSetup` | Defines scaleOutAvgR, realizedR, and evaluated `rResult` fields plus the scale-out formula. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show, use | `FlagProSidebarPanel`, `scaleOutAvgR` | Chart trade list shows `tr.rResult ?? tr.scaleOutAvgR` / `tr.exitReason` when closed, green/amber/red or OPEN. |
| `frontend/src/types/chart.ts` | define | `BacktestAnalytics`, `expectancy_r` | Type of the analytics response from the backend. |
| `backend/backtest_service.py` | compute | `compute_and_export_backtest`, `expectancy_r`, `avg_win_r` | expectancy_r = win_prob x avg_win_r - loss_prob x avg_loss_r from paper-trade realized_r; a loss is pnl_money at or below 0. |
| `frontend/src/flagpro/dashboard/monteCarloEngine.ts` | define | `emptyEquityPoint`, `effectiveR` | Zeroes synthetic `effectiveR` on Monte Carlo equity-curve points built from resampled trade streams. |
| `frontend/src/flagpro/dashboard/regimeValidationEngine.ts` | compute, define | `analyzeMarketRegimePerformance`, `avgR`, `sumR`, `effectiveR` | Averages `effectiveR` into per-regime `avgR`. |
| `backend/models.py` | define | `BacktestAnalyticsResponse`, `expectancy_r` | Response model field for expectancy in R. |
| `frontend/src/flagpro/dashboard/patternLab/split.ts` | use, compute | `maskSlTrackAsOf`, `sliceDatasetAsOf`, `resolveEffectiveRForExitModel`, `scaleOutAvgR` | Strips future R outcomes on masked clones and validates closure before `endMs - purgeMs`. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use, carry | `prepareMonthlyScreenerSplit`, `evaluateCandidateOnTrack`, `resolveEffectiveRForExitModel`, `avgR` | Checks exit closure across all active models during 80/20 purge and carries `avgTradeR` as `avgR` onto rows. |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show | `DashboardMonthlyScreenerTab`, `avgR` | Displays and sorts mean R (`avgR`) on both 1:2 high-WR and 1:6 high-RR screener tables. |

## Inconsistencies

- Win / loss rule: `backend/backtest_service.py` counts `pnl_money` at or below 0 as loss (breakeven is a loss), while the dashboard `classifyOutcome` has a separate breakeven class.
- `dashboard/backtestAnalyzer.ts` `extractTopStrategies` duplicates `resolveEffectiveRForExitModel`; for legacy records without `scaleOutClosed` the closed flag differs (analyzer: `isClosed` or scaleHit at TP6 or scaleAvg below 0; `resolveEffectiveRForExitModel` partial-exit branch: `isClosed` only).
| `frontend/src/flagpro/dashboard/patternLab/confidence.ts` | use | `BootstrapTradeInput` | Pattern Lab (sumR, totalSumR) |
