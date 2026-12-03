# r-result — نتیجهٔ معامله به R

- Meaning: Result of a trade in R units (1R = the stop distance). For FlagPro it is `effectiveR` = R of the chosen exit model on the chosen SL mode (`resolveEffectiveRForExitModel`); the default exit model `scale_out_be` gives `scaleOutAvgR` = sum(weight x TP multiple) of closed tranches + remaining weight x trailing-stop R (TP1 +0.25 ... TP6 +3.40, stop -1, open 0).
- Detect: `effective_?r(for|\b)|avg_?r\b|sum_?r\b|expectancy_?r|r_?multiple`

## Flow

FlagPro dashboard world:
- `singleNodeSim.ts` simulates 3 tracks per SL mode (fixed, scale_out, be_only) and stores `scaleOutAvgR` (via `computeScaleOutAvgR`) and `standardR` (-1, 0 or +10) in `SingleSlModeOutcome`, inside `SimulatedTradeSetup.slModes`.
- `analyticsEngine.resolveEffectiveRForExitModel` turns one setup + exit model + SL mode into `effectiveR`; `computePortfolioSimulation` stores it in `EvaluatedMoneyTrade.effectiveR` (0 when the trade is not closed); money = `effectiveR` x riskMoney - commission.
- `classifyOutcome(netMoney, effectiveR)` decides win / loss / breakeven (R = 0 is breakeven); the tables sum `effectiveR` into `sumR` / `netR` / `avgR`.
- `backtestAnalyzer.extractTopStrategies` re-implements the same R rules inline with typed arrays (4 SL modes x 18 exit models).
- Shown in: journal column, equity-curve tooltip, node-type table (Average R, sumR), timeframe / hour / direction summaries, analyzer view.

Chart / stored-run snapshot world (independent of the dashboard money model): `pipeline.ts` and `tradeLedger.ts` build `stats.netR` from `realizedR` (= `standardR`, fixed track); the sidebar shows `scaleOutAvgR` per trade; `dataSource.runToSnapshot` (stored backtest runs) builds `netR` from `scaleOutAvgR`.

Manual-trading backtest world (Python, independent): `backend/backtest_service.py` computes `expectancy_r` from paper-trade `realized_r`; shown in `BacktestReportModal`.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show, use | `BacktestReportModal`, `expectancy_r` | Shows Expectancy in R and uses expectancy_r above 0 together with profit factor for the profitable verdict. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define, use | `resolveEffectiveRForExitModel`, `classifyOutcome`, `computePortfolioSimulation`, `effectiveR`, `totalNetR` | Main R calculation per exit model; effectiveR is booked only when the trade is closed, then summed into netR groupings. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use | `extractTopStrategies`, `analyzeBacktestRun`, `slScaleAvgRArr`, `sumR` | Inline copy of the exit-model R rules for the optimizer, plus sumR per timeframe / hour / direction. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, use | `BacktestAnalyzerView`, `sumR` | Shows sumR per timeframe, hour and direction and flags bad hours by sumR. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `DashboardMonitoringTabs`, `effectiveR` | Journal column Result in R with sorting and win / loss colour. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry, compute | `normalizeStoredTrade`, `runToSnapshot`, `scaleOutAvgR` | Loads scaleOutAvgR from stored runs and sums it into snapshot netR (win = R above 0, loss = R below 0). |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show | `EquityCurveCanvas`, `hoveredPoint` | Tooltip prints the R of the hovered equity point. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | use | `FlagProDashboardApp`, `filteredJournal`, `journalOutcomeFilter` | Journal WIN / LOSS filter uses the sign of effectiveR. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | use | `addTrade`, `classifyOutcome` | Classifies each trade with classifyOutcome (netMoney and effectiveR) for the bucket tables. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, use | `buildNodeTypeTable`, `buildTimeframeSummary`, `exitSumR`, `avgR` | avgR = sumR / closed trades; exitSumR sums effectiveR of every exit model to find the best exit model per node type. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `NodeTypeTableView`, `formatAvgR`, `avgR` | Shows and sorts the Average R column and the timeframe sumR. |
| `frontend/src/flagpro/engine/pipeline.ts` | compute | `netR`, `scaleOutAvgR`, `realizedR` | Live snapshot stats: win when scaleOutAvgR or realizedR is above 0; netR is the sum of realizedR (fixed track). |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | compute | `simulateSingleModeLifecycle`, `scaleOutAvgR`, `standardR` | Creates scaleOutAvgR (computeScaleOutAvgR of the scale_out track) and standardR (-1 on stop, +10 on TP6, else 0) per SL mode. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | carry, compute | `withFreshOutcome`, `applyTradeLedger`, `netR` | Copies scaleOutAvgR from the fresh outcome into recorded trades; recomputes stats.netR as the sum of realizedR over closed trades. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | carry, show | `advanceEnteredTrade`, `scaleOutAvgR` | Copies scaleOutAvgR of the active SL mode into the open trade and writes it to the CSV export. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | use, show | `buildInspectOverlay`, `resolveEffectiveRForExitModel` | Builds the exit label (+R or SL -1R) for the replay overlay from effectiveR, or from scaleOutAvgR when no exit model is given. |
| `frontend/src/flagpro/types.ts` | define, compute | `computeScaleOutAvgR`, `SingleSlModeOutcome`, `SimulatedTradeSetup` | Defines scaleOutAvgR and realizedR fields and the scale-out formula with SCALE_OUT_WEIGHTS and TP_R_MULTIPLIERS. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show, use | `FlagProSidebarPanel`, `scaleOutAvgR` | Chart trade list: green with +R when scaleOutAvgR is above 0, otherwise SL -1R or OPEN. |
| `frontend/src/types/chart.ts` | define | `BacktestAnalytics`, `expectancy_r` | Type of the analytics response from the backend. |
| `backend/backtest_service.py` | compute | `compute_and_export_backtest`, `expectancy_r`, `avg_win_r` | expectancy_r = win_prob x avg_win_r - loss_prob x avg_loss_r from paper-trade realized_r; a loss is pnl_money at or below 0. |
| `backend/models.py` | define | `BacktestAnalyticsResponse`, `expectancy_r` | Response model field for expectancy in R. |

## Inconsistencies

- `engine/pipeline.ts` (`netR`) and `engine/tradeLedger.ts` (`applyTradeLedger`, `netR`) sum `realizedR` (fixed track: -1, 0 or +10), while `dashboard/dataSource.ts` (`runToSnapshot`) sums `scaleOutAvgR` and the dashboard sums `effectiveR` of the chosen exit model; the three net R numbers differ for the same trades.
- `engine/pipeline.ts` counts `wins` for any trade with `scaleOutAvgR` or `realizedR` above 0 even if still open, while `engine/tradeLedger.ts` `applyTradeLedger` requires `isClosed`.
- Win / loss rule: dashboard `classifyOutcome` uses net money after commission (R = 0 is breakeven); `dashboard/dataSource.ts` `runToSnapshot` and `engine/pipeline.ts` use only the sign of R (a tiny win eaten by commission is a win there but a loss on the dashboard); `backend/backtest_service.py` counts `pnl_money` at or below 0 as loss (breakeven is a loss).
- `dashboard/backtestAnalyzer.ts` `extractTopStrategies` duplicates `resolveEffectiveRForExitModel`; for legacy records without `scaleOutClosed` the closed flag differs (analyzer: `isClosed` or scaleHit at TP6 or scaleAvg below 0; `resolveEffectiveRForExitModel` partial-exit branch: `isClosed` only).
- `dashboard/nodeTypeTable.ts` `buildNodeTypeTable` (`exitSumR`) adds `effectiveR` from `resolveEffectiveRForExitModel` without checking `effectiveIsClosed`, whereas `computePortfolioSimulation` books R only when the trade is closed.
