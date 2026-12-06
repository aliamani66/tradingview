# trade-setups — لیست معامله‌های شبیه‌سازی‌شده

- Meaning: A trade setup is one `SimulatedTradeSetup`: the simulated limit-order trade of one node (entry, stop loss, TP1..TP6, outcome per stop-loss mode in `slModes`, node name and `nodeTypeKey`). The dashboard wraps each one into an `EvaluatedMoneyTrade` (R and money for the chosen exit model and stop mode).
- Detect: `simulated_?trade_?setup|evaluated_?money_?trade|active_?setups`

## Flow

- `simulateFlagProTrades` (`engine/tradeSimulator.ts`) loops over boxes and calls `simulateSingleNodeTrade` (`engine/singleNodeSim.ts`), which builds one `SimulatedTradeSetup` per node; result is `activeTrades` (shown) and `allEvaluatedTrades` (all simulated).
- `applyTradeLedger` replaces both lists with the recorded trades (see trade-ledger) and applies the zone lock to `trades`; the lists live in `FlagProComputedSnapshot.trades` and `.allEvaluatedTrades`.
- Backtest: `tradePass` calls `simulateSingleNodeTrade` per node interval and builds `BacktestTrade` (adds nodeKey, dp and mouth fields); runs are stored in the backend and read back by `normalizeStoredTrade` in `dataSource`.
- Backtest spread model (E-03, `backtest/spreadModel.ts`): the fixed `spread_pips` stays the base; `tradePass` multiplies it by `BACKTEST_WIDE_SPREAD_MULTIPLIER` (3) on candles inside the nightly rollover window (23:55–00:10, UTC timestamp frame) or the first 15 minutes after the week's first candle (detected by a >6h weekend gap in the m1 series). Chart/replay never receives `spreadPriceOverride`, so this widening is backtest-only. A run without `spread_pips` throws in `mapRunSummary` instead of silently using 0.
- Dashboard: `FlagProDashboardApp` builds `rawPool` (allEvaluatedTrades, else trades), `rawAntiSlPool` (anti-SL filters) and `activeSetups` (run source: raw pool; custom kings: filtered by key; else snapshot.trades, then further analyzer filters).
- `computePortfolioSimulation` turns `activeSetups` into `EvaluatedMoneyTrade[]` (effectiveR, riskMoney, netMoney, isWin) using `DashboardMoneyConfig`.
- All dashboard tables, KPIs, journal, optimizer and zone filters read either the setups or the evaluated trades; the chart draws `snapshot.trades` and `allEvaluatedTrades` for inspection.
- Nothing is persisted on the chart side; backtest trades persist in the backend run store.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/backtest/tradePass.ts` | compute, define | `BacktestTrade` | Builds one BacktestTrade per node interval from simulateSingleNodeTrade and adds node, dp and mouth fields. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define, use | `EvaluatedMoneyTrade`, `computePortfolioSimulation`, `resolveEffectiveRForExitModel` | Wraps each setup into an EvaluatedMoneyTrade with effective R, risk money, net money and win flag. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `purgeTrainingSetups` | Splits `SimulatedTradeSetup` pools into train/test slices per validation fold, purging leaking/open boundary trades (entry/exit-time based only, no R math). |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | use | `SimulatedTradeSetup` | Consumes the dashboard pool (`baseValidationPool`) for walk-forward and purged K-fold runs. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use, compute | `rawSetups`, `subSetups`, `extractTopStrategies`, `analyzeBacktestRun` | Reads setups to search strategies and builds per-candidate subSetups filtered by timeframe, session and zones. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | use, show | `rawSetups`, `EvaluatedMoneyTrade` | Takes the evaluated trades and raw setups as props and shows analyzer cards and strategy lists. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `activeSetupsCount` | Shows how many setups are active out of the raw pool. |
| `frontend/src/flagpro/dashboard/DashboardKingsTab.tsx` | use | `EvaluatedMoneyTrade` | Receives evaluated trades for the kings tables. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show | `EvaluatedMoneyTrade`, `filteredJournal` | Shows the trade journal and lets the user focus or inspect a trade on the chart. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | compute, define | `normalizeStoredTrade` | Rebuilds a SimulatedTradeSetup from a stored run record and fills defaults for old records. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | compute, use | `rawPool`, `rawAntiSlPool`, `activeSetups` | Selects which setups are active (source, king keys, anti-SL filters, analyzer filter) before simulating money. |
| `frontend/src/flagpro/dashboard/mouthDpTable.ts` | use | `buildMouthDpTable` | Groups evaluated trades by mouth and DP bucket. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | use | `nodeTypeKeyOf`, `roleFamilyOf`, `isTradeStillOpen`, `buildNodeTypeTable` | Groups evaluated trades by node type and counts wins and losses per group. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | carry, show | `trades` | Receives evaluated trades and shows the node type table. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | use | `evaluateTradeWithExitModel`, `resolveEffectiveRForExitModel`, `SimulatedTradeSetup` | Evaluates any `SimulatedTradeSetup` under a chosen `StopLossMode` and `ExitStrategyModel` without mutating raw setups. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | compute | `simulateSingleNodeTrade` | Creates the trade setup of one node: departure, entry, SL, TPs, outcome in every SL mode. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | compute, carry | `applyTradeLedger`, `withFreshOutcome` | Keeps the first recorded entry of each trade and updates only its outcome from fresh simulation; recomputes snapshot stats with `summarizeTradeStats`. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | compute | `simulateFlagProTrades`, `advanceEnteredTrade` | Simulates a trade per box into activeTrades and allEvaluatedTrades; advances a recorded trade on new candles. |
| `frontend/src/flagpro/engine/zoneLock.ts` | use | `tradeMatchesZoneFilter`, `tradeAllowedByZoneLock`, `tradesToInspectForBox` | Filters setups by timeframe, hour, side and zone key. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | use | `buildInspectOverlay`, `SimulatedTradeSetup` | Reads `SimulatedTradeSetup` execution metadata and builds the replay inspection overlay. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | carry, show | `FlagProChartHud` | Passes the snapshot trades to the chart and shows a trade in the hover HUD. |
| `frontend/src/flagpro/store/useFlagProStore.ts` | carry | `HoveredFlagBoxState` | Holds the trade of the hovered box. |
| `frontend/src/flagpro/types.ts` | define | `SimulatedTradeSetup`, `FlagProComputedSnapshot` | Defines the setup shape and the snapshot lists trades and allEvaluatedTrades. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show | `renderTradeRow`, `SimulatedTradeSetup` | Renders each simulated trade row in the sidebar live-trades drawer and recent trades preview. |
| `frontend/src/flagpro/ui/ZoneLockRulesCard.tsx` | use | `ZoneLockRulesCard`, `SimulatedTradeSetup` | Passes evaluated trades into `collectAvailableBoxChoices` for rule box picking. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | use | `collectAvailableBoxChoices`, `SimulatedTradeSetup` | Aggregates box counts from boxes and `SimulatedTradeSetup[]` for rule picking. |
| `frontend/src/flagpro/dashboard/reactionTable.ts` | use, compute | `buildReactionTable` | Consumes `SimulatedTradeSetup[]` (closed setups, entryTimeMs, slModes) to build per-feature reaction rows. |

## Inconsistencies

- `FlagProDashboardApp` builds `rawPool` from `allEvaluatedTrades` (all simulated, including trades hidden by chart filters) but the default (non run, non raw) `activeSetups` branch uses `snapshot.trades` only; the same snapshot gives two different pools depending on `scopeMode`.
- The fallback node key `${tfTag} | ${conciseRole}` is written inline in `FlagProDashboardApp` `activeSetups` instead of calling `nodeTypeKeyOf` (see node-type-key).
