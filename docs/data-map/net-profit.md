# net-profit â€” Ø³ÙˆØ¯ Ùˆ Ø²ÛŒØ§Ù† Ù¾ÙˆÙ„ÛŒ (Ø®Ø§Ù„Øµ Ùˆ Ù†Ø§Ø®Ø§Ù„Øµ)

- Meaning: Money result of trades after costs. FlagPro dashboard: per closed trade `netMoney = round(effectiveR * riskMoney - commissionPerLot*lot - tradeSwap, 2)` with `riskMoney = max(1.5, riskPips) * pipValuePerStdLot * lot` and optional overnight swap `tradeSwap = nights * swapPerLotPerNight * lot` (weekend nights skipped, Wednesday Ã—3, default 0 â€” see money-config.md); open trades count 0 money and no commission; `netProfit = finalBalance - startingBalance`. Manual-trading journal and paper trading use other formulas (see Flow). `effectiveR` here is already volume-step adjusted for partial scale-out models (fractions floored to the 0.01 broker lot step, remainder closed at the runner price â€” see money-config.md).
- Detect: `net_?money|net_?profit|net_?pnl|gross_?(profit|loss|money)|pnl_?money|total_?pnl|cum(ulative)?_?pnl`

## Flow

FlagPro dashboard (frontend, no backend):
- `resolveEffectiveRForExitModel` gives effective R per setup, then `computePortfolioSimulation` turns it into `EvaluatedMoneyTrade.netMoney` and sums `PortfolioKpis.netProfit`, `grossProfit`, `grossLoss`.
- Every breakdown (kings, period, chain, node-type table, mouth/DP table, analyzer report, optimizer) re-sums `netMoney` of the same `EvaluatedMoneyTrade` list in its own loop.
- `FlagProDashboardApp` passes `kpis` and rows to the tab components that show them; `metricsSummary.netMoney` stores `kpis.netProfit` in a saved scenario.
- The optimizer stage 1 in `backtestAnalyzer.ts` has a second hand-written money loop (same formula) for speed.

Paper trading (chart, manual): `replayEngine.simulatePaperBarTick` and `useChartStore` (`closePaperTrade`, `bulkPaperClose`) set `PaperTrade.pnl_money = round(R * risk_amount, 2)`; no commission, no pip value. The backend `backtest_service` and `journal_service` (paper source via `cache_service`) sum `pnl_money` as `net_pnl`/`net_profit`.

Live MT5 journal: `journal_service` `net_pnl = profit + commission + swap + fee` from MT5 deals, shown in `TradingAnalyticsModal`.

These three worlds (FlagPro dashboard, paper/backtest session, MT5 journal) are independent.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show | `net_profit`, `net_profit_pct` | Shows net profit and percent of the paper backtest report as a KPI tile. |
| `frontend/src/components/BottomTradingDock.tsx` | show | `pnl_money`, `formatSignedMoney` | Shows each paper trade money result in the dock list. |
| `frontend/src/components/ChartContainer.tsx` | use | `paperEditorPos`, `activeEditorProfit` | Reads `pnl_money` of the edited paper position as the profit shown in the position editor. |
| `frontend/src/components/InteractiveTradeLayer.tsx` | carry | `pnl_money`, `profit` | Maps paper trade `pnl_money` to the `profit` field of the on-chart position object. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | show, compute | `net_pnl`, `net_profit`, `gross_profit`, `gross_loss`, `monthSummary`, `weekPnl` | Shows journal KPIs and calendar; sums daily `net_pnl` into calendar week and month totals. |
| `frontend/src/flagpro/dashboard/patternLab/SpreadPanel.tsx` | use | `SpreadPanel` | Fetches warm-up and discovery candles for an isolated spread check and displays matched net results. |
| `frontend/src/flagpro/dashboard/patternLab/research.ts` | use | `research` | Runs time-sliced discovery, frozen model replay and out-of-sample risk accounting. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computePortfolioSimulation`, `scanPortfolioOutcomes`, `simulatePortfolio`, `closedTradeMetrics`, `EvaluatedMoneyTrade`, `PortfolioKpis`, `classifyOutcome`, `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `computeWeeklyStats` | Portfolio and monthly screening use the same sizing, exit, commission and swap calculation. Group totals include only closed trades. |
| `frontend/src/flagpro/backtest/headlessRunner.ts` | show, carry | `executeHeadlessBacktest`, `netProfit` | Copies `sim.kpis.netProfit` into `HeadlessRunSummary` and prints it in the headless summary output. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use | `analyzeBacktestRun`, `searchStrategies`, `OptimizerProfile`, `sortCategoryProfiles` | Re-sums closed-trade `netMoney` for the report and what-if; stage 1 recomputes net money by hand with the same formula; ranks profiles by `netProfit`. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `selectSliceStrategy`, `evaluateSliceFilter` | Selects train zones with `netMoney > 0` and reports slice `netProfit` from the portfolio simulation. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | carry | `scanAllModelsTruthMatrix`, `SurvivorZoneRow`, `netMoney` | Copies `sim.kpis.netProfit` onto each survivor row's `netMoney`. |
| `frontend/src/flagpro/dashboard/NodeInspectorModal.tsx` | show | `BreakdownSection`, `netMoney` | Shows whole-dollar net money per inspected bucket via `formatWholeDollar`. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | use, show | `discoverContextualSetups`, `netMoney`, `netProfit` | Compares baseline vs filtered `netProfit` and formats whole-dollar `comparisonFa` via `formatWholeDollar`. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | show | `netMoney`, `oosNetMoney` | Shows OOS / baseline / per-fold / per-zone net money via `formatWholeDollar`. |
| `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx` | show | `netMoney`, `formatWholeDollar` | Shows whole-dollar net money on 36-model survivors, sub-chains, and discovered setups via `formatWholeDollar`. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, use | `overallNetMoney`, `whatIfRecommended`, `netProfit`, `baseSim` | Shows report and optimizer profit; reruns `computePortfolioSimulation` to compare filtered and unfiltered `netProfit`. |
| `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` | show | `metricsSummary`, `netMoney` | Shows saved scenario net money. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `kpis`, `netProfit`, `netProfitPct`, `isProfitable`, `oversizedTradesNetMoney` | Shows the headline net profit, percent, and the oversized-stop banner's net-profit share via `formatWholeDollar`. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `netMoney`, `byWeek` | Shows weekly and journal tables with net money and sorts by it. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, use | `netProfit`, `netMoney` | Shows and sorts stop-loss comparison and breakdown rows by net money. |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show | `hoveredPoint`, `netMoney` | Shows the net money of the hovered curve point. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `metricsSummary`, `netMoney` | Copies `sim.kpis.netProfit` into a saved scenario `metricsSummary.netMoney` and filters rows with `netMoney` > 0. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | compute | `buildMouthDpTable`, `addTrade`, `netMoney` | Sums closed-trade `netMoney` per mouth/DP bucket; open trades skipped. |
| `frontend/src/flagpro/dashboard/MouthDpTableView.tsx` | show, use | `netMoney` | Shows and sorts mouth/DP rows by net money. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute | `buildNodeTypeTable`, `buildTimeframeSummary`, `netMoney` | Sums closed-trade `netMoney` per node type and per timeframe; open trades skipped. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `netMoney` | Shows and sorts node-type rows by net money. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | define | `classifyOutcome`, `netMoney` | Uses `netMoney` in `classifyOutcome(netMoney, effectiveR)` to decide win vs loss vs breakeven. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | carry | `mineRecurringSubChains`, `netMoney`, `netProfit` | Copies `sim.kpis.netProfit` onto each surviving sub-chain hit as `netMoney`. |
| `frontend/src/flagpro/dashboard/monteCarloEngine.ts` | compute, define | `runMonteCarloStressTest`, `p50NetMoney`, `p95WorstNetMoney`, `netMoney` | Computes median (`p50NetMoney`) and 5th-percentile worst net PnL after injected slippage and missed fills. |
| `frontend/src/flagpro/dashboard/regimeValidationEngine.ts` | compute, define | `analyzeMarketRegimePerformance`, `netMoney`, `grossMoney`, `grossLoss` | Accumulates closed-trade netMoney, grossMoney wins, and grossLoss per direction, causal volatility, and alignment regime. |
| `frontend/src/flagpro/engine/tradeFilters.ts` | unrelated | â€” | `minNetProfitRatioTP1` is a friction setting (reward vs spread plus commission in pips), not a money result. |
| `frontend/src/flagpro/types.ts` | define, unrelated | `netMoney`, `metricsSummary` | Defines `metricsSummary.netMoney` of a saved scenario; also holds the unrelated `minNetProfitRatioTP1` setting. |
| `frontend/src/services/replayEngine.ts` | compute | `simulatePaperBarTick`, `pnlMoney`, `pnl_money` | Paper trade money = R multiple times `risk_amount` at close and floating; no commission. |
| `frontend/src/store/useChartStore.ts` | compute | `placePaperOrder`, `closePaperTrade`, `bulkPaperClose`, `pnl_money` | Sets `pnl_money` to 0 at order creation and to R times `risk_amount` on manual close; adds it to paper balance. |
| `frontend/src/types/chart.ts` | define | `PaperTrade`, `BacktestAnalytics`, `JournalTrade`, `CalendarDayStat`, `pnl_money`, `net_profit`, `net_pnl` | Types of paper `pnl_money`, backtest and journal KPI fields. |
| `backend/backtest_service.py` | compute | `compute_and_export_backtest`, `pnl_money`, `net_profit`, `gross_profit`, `gross_loss` | Net profit = sum of closed paper `pnl_money`; wins are > 0 and losses < 0; break-even (0) is counted separately (`breakeven`). |
| `backend/cache_service.py` | carry, define | `pnl_money`, `get_all_paper_closed_trades` | Stores `pnl_money` in the `backtest_trades` table and exposes it as `net_pnl` to the journal. |
| `backend/journal_service.py` | compute | `get_journal_analytics`, `_fetch_mt5_closed_trades`, `_fetch_paper_closed_trades`, `net_pnl`, `net_profit`, `gross_profit`, `gross_loss` | MT5 net = profit + commission + swap + fee; paper source sets gross = net with 0 commission; KPIs sum `net_pnl`. |
| `backend/models.py` | define | `BacktestTradeModel`, `BacktestAnalyticsResponse`, `JournalTradeItem`, `CalendarDaySummary`, `pnl_money`, `net_profit`, `net_pnl` | Pydantic shapes for paper trade money and the money KPI fields. |
| `backend/mt5_service.py` | unrelated | â€” | `total_pnl` is the floating profit of mock open positions in the account snapshot. |
| `frontend/src/flagpro/engine/patternFeatures.ts` | define | `PatternOutcomeRef`, `netMoney` | Declares separate outcome carrier holding `netMoney` outside `PatternFacts`. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use, carry | `buildScreenerOutcomeMatrix`, `evaluateCandidateOnTrack`, `evaluateMonthlyScreenerVault`, `netMoney`, `netProfit` | Screening aggregates closed outcomes from the development pool in stable order. Full simulations provide scores and drawdown. Vault reporting remains separate. |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show | `DashboardMonthlyScreenerTab`, `netMoney`, `formatWholeDollar` | Renders whole-dollar 80% net profit, monthly tooltips, and 20% vault breakdown via `formatWholeDollar`. |

| `frontend/src/flagpro/dashboard/patternLab/basket.ts` | use | `basket` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/BasketPanel.tsx` | show | `BasketPanel` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/concentration.ts` | use | `concentration` | Pattern Lab (netMoney, baseNetMoney, remainingNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/confidence.ts` | use | `BootstrapTradeInput` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/confirmation.ts` | use | `ConfirmationTradeInput` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/contrast.ts` | use | `contrast` | Pattern Lab (netMoney, netMoneyDiff) |
| `frontend/src/flagpro/dashboard/patternLab/costStress.ts` | use | `CostStressTradeInput` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/execute.ts` | use | `FrozenRuleEntry` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/FamilyMatrix.tsx` | show | `FamilyMatrix` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/finalEvaluation.ts` | use | `VaultTradeInput` | Pattern Lab (netMoney, trainNetMoney, vaultNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/FinalPanel.tsx` | show | `FinalPanel` | Pattern Lab (trainNetMoney, vaultNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/forward.ts` | use | `forward` | Pattern Lab (netMoney, closedNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/ForwardPanel.tsx` | show | `ForwardPanel` | Pattern Lab (closedNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/freeze.ts` | use | `freeze` | Pattern Lab (trainNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/modelGrid.ts` | use | `ExitPeerStatus` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/netQuality.ts` | use | `ProfitFactorKind` | Pattern Lab (netMoney, grossProfit, grossLossAbs) |
| `frontend/src/flagpro/dashboard/patternLab/outcomes.ts` | use | `CompactOutcomeTrade` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/packedData.ts` | use | `PackedOutcomeColumnar` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/PatternDetails.tsx` | show | `PatternDetails` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/PatternTable.tsx` | show | `PatternTable` | Pattern Lab (trainNetMoney, oosNetMoney, transferNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/plateau.ts` | use | `plateau` | Pattern Lab (cellH1NetMoney, cellH2NetMoney, peerH1NetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/PlateauGrid.tsx` | show | `PlateauGrid` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/researchDraft.ts` | use | `ImmutableBasketVersion` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/spreadReplay.ts` | use | `SpreadReplayTradeRow` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/stress.ts` | use | `stress` | Pattern Lab (baseNetMoney, netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/transfer.ts` | use | `transfer` | Pattern Lab (netMoney, uniqueNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/verdict.ts` | use | `verdict` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/walkForward.ts` | use | `WalkForwardStepInput` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/engine/patternRisk.ts` | use | `RiskCapSpec` | Pattern Lab (netMoney) |
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | use | `PatternLabWorkspace` | Pattern Lab (netMoney, trainNetMoney, oosNetMoney) |
| `frontend/src/flagpro/dashboard/patternLab/headlessPatternLab.ts` | use | `runHeadlessPatternLabCli` | Apply CLI money and risk inputs and report frozen basket metrics. |
| `frontend/src/flagpro/dashboard/patternLab/patternLabApi.ts` | carry | `LabSummary` | Transport the saved research metrics separately from vault evaluation. |
| `frontend/src/flagpro/dashboard/patternLab/SavedRuns.tsx` | show | `SavedRuns` | Show the saved training result in whole dollars. |
| `backend/flagpro_service.py` | carry | `_lab_summary` | Persist PatternLab training profit and drawdown in the run index. |
## Known differences

- Commission (intentional, owner decision 2026-12-03 â€” do not "fix"): paper trading (`replayEngine.ts` `simulatePaperBarTick`, `useChartStore.ts` `closePaperTrade`) and the backend `backtest_service.py` `compute_and_export_backtest` use `R * risk_amount` with no commission or swap. The FlagPro dashboard (`analyticsEngine.ts` `computePortfolioSimulation`) subtracts `commissionPerLot * lot` per closed trade, and the real journal (`journal_service.py` `_fetch_mt5_closed_trades`) carries the broker's commission, swap and fee.

## Inconsistencies
- Duplicated formula: `backtestAnalyzer.ts` `searchStrategies` stage 1 re-implements effective R and money by hand (same `max(1.5, riskPips)` and commission) instead of calling `computePortfolioSimulation`; a change to the formula in `analyticsEngine.ts` must be copied there.
| `frontend/src/flagpro/dashboard/journalExportUtils.ts` | show, carry | `buildJournalCsvRows`, `journalSortValue`, `netMoney` | Rounds net money for CSV export and provides the journal sort value. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | compute | `computeRunJournal`, `netMoney` | Sums `netMoney` across all filtered journal rows on the server. |
| `frontend/src/flagpro/dashboard/runAnalyticsApi.ts` | carry | `evaluatePatternLabVaultRemote`, `trainNetMoney` | Sends frozen `trainNetMoney` to the server PatternLab vault endpoint. |
| `frontend/src/flagpro/server/runResearchJobsServer.ts` | carry | `computePatternLabVault`, `trainNetMoney` | Forwards frozen `trainNetMoney` into `freezeBasketVersion` on the sidecar. |
