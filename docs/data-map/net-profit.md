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
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computePortfolioSimulation`, `EvaluatedMoneyTrade`, `PortfolioKpis`, `classifyOutcome`, `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `computeWeeklyStats`, `buildAntiSlFilterAudit` | Main money formula (R times riskMoney minus commission, open = 0) and KPI sums; breakdown builders re-sum closed-trade `netMoney` per group (open trades only count in `openTrades`). |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use | `analyzeBacktestRun`, `searchStrategies`, `OptimizerProfile`, `sortCategoryProfiles` | Re-sums closed-trade `netMoney` for the report and what-if; stage 1 recomputes net money by hand with the same formula; ranks profiles by `netProfit`. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `selectSliceStrategy`, `evaluateSliceFilter` | Selects train zones with `netMoney > 0` and reports slice `netProfit` from the portfolio simulation. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | show | `netMoney`, `oosNetMoney` | Shows OOS / baseline / per-fold / per-zone net money via `formatWholeDollar`. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, use | `overallNetMoney`, `whatIfRecommended`, `netProfit`, `baseSim` | Shows report and optimizer profit; reruns `computePortfolioSimulation` to compare filtered and unfiltered `netProfit`. |
| `frontend/src/flagpro/dashboard/DashboardChainsTab.tsx` | show | `netMoney` | Shows net money per chain breakdown row. |
| `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` | show | `metricsSummary`, `netMoney` | Shows saved scenario net money. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `kpis`, `netProfit`, `netProfitPct`, `isProfitable` | Shows the headline net profit and percent. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `netMoney`, `grossLoss`, `byWeek` | Shows weekly, journal and loss tables with net money and sorts by it. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, use | `netProfit`, `netMoney` | Shows and sorts stop-loss comparison and breakdown rows by net money. |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show | `hoveredPoint`, `netMoney` | Shows the net money of the hovered curve point. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `metricsSummary`, `netMoney` | Copies `sim.kpis.netProfit` into a saved scenario `metricsSummary.netMoney` and filters rows with `netMoney` > 0. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | compute | `buildMouthDpTable`, `addTrade`, `netMoney` | Sums closed-trade `netMoney` per mouth/DP bucket; open trades skipped. |
| `frontend/src/flagpro/dashboard/MouthDpTableView.tsx` | show, use | `netMoney` | Shows and sorts mouth/DP rows by net money. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute | `buildNodeTypeTable`, `buildTimeframeSummary`, `netMoney` | Sums closed-trade `netMoney` per node type and per timeframe; open trades skipped. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `netMoney` | Shows and sorts node-type rows by net money. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | define | `classifyOutcome`, `netMoney` | Uses `netMoney` in `classifyOutcome(netMoney, effectiveR)` to decide win vs loss vs breakeven. |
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

## Known differences

- Commission (intentional, owner decision 2026-12-03 â€” do not "fix"): paper trading (`replayEngine.ts` `simulatePaperBarTick`, `useChartStore.ts` `closePaperTrade`) and the backend `backtest_service.py` `compute_and_export_backtest` use `R * risk_amount` with no commission or swap. The FlagPro dashboard (`analyticsEngine.ts` `computePortfolioSimulation`) subtracts `commissionPerLot * lot` per closed trade, and the real journal (`journal_service.py` `_fetch_mt5_closed_trades`) carries the broker's commission, swap and fee.

## Inconsistencies
- Duplicated formula: `backtestAnalyzer.ts` `searchStrategies` stage 1 re-implements effective R and money by hand (same `max(1.5, riskPips)` and commission) instead of calling `computePortfolioSimulation`; a change to the formula in `analyticsEngine.ts` must be copied there.
