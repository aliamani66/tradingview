# sl-modes — چهار حالت استاپ‌لاس

- Meaning: The four ways to place the stop (`StopLossMode`): `fixed_pips` (pattern extreme + fixed pip buffer), `atr_buffer` (pattern extreme + ATR x multiplier, default), `pure_atr` (entry +/- ATR x max(0.8, 2 x multiplier)), `box_percent` (pattern extreme + box height x percent). Every simulated trade is run in all four modes at once and stored in `slModes`.
- Detect: `sl_?modes\b|stop_?loss_?mode`

## Flow

- `tradeStopLoss.calculateSetupStopLoss` returns the SL price for a mode (`overrideMode` or `settings.slMode`), then applies `slMinPips` / `slMaxPips` clamps.
- ATR (`tradeStopLoss.calculateHistoricalAtr`) is causal everywhere (P-02): only bars fully closed by `evalTimeMs` (`timestamp + tfMs <= evalTimeMs`) enter the mean-TR window, so the bar still forming at formation time is excluded on the chart too — matching the backtest reference `tradePass.buildCausalAtrSeries`. ATR = mean of TR over the last `slAtrPeriod` closed bars; with fewer than 2 closed bars it returns 0 and `atr_buffer` / `pure_atr` fall back to `slFixedPips`.
- E-08: `tradePass.buildCausalAtrSeries` merges HTF candles carried from before the loaded 1m window (`seedHtf` / htfCarry) in front of the buckets built from 1m (seed bars strictly older than the first built bucket, no duplicates, no future leak). `simulateTimelineTrades` flags each trade `atrInsufficient: true` when the resulting ATR series has fewer than `slAtrPeriod + 1` bars, and `singleNodeSim` no longer silently substitutes 1m bars as the ATR series — the ATR modes just take the `slFixedPips` fallback described above.
- `singleNodeSim.simulateSingleNodeTrade` loops over `STOP_LOSS_MODES_ORDER`, calls `simulateSingleModeLifecycle` for each mode and stores the results in `SimulatedTradeSetup.slModes`; the top-level setup fields (hitTP, risk, scaleOutAvgR, ...) copy the mode chosen on the chart (`settings.slMode`).
- `tradeSimulator.advanceEnteredTrade` and `tradeLedger.withFreshOutcome` carry / refresh `slModes` as candles arrive; `dataSource.normalizeStoredTrade` loads them from stored backtest runs.
- Dashboard: `slModeOverride` (state in `FlagProDashboardApp`, picked in `DashboardHeaderKpis`) is passed in `DashboardMoneyConfig` to `computePortfolioSimulation`, which reads `setup.slModes[mode]`; `buildFourSlModeBattle` and `extractTopStrategies` evaluate all four modes side by side.
- Chart side: the sidebar select changes `settings.slMode`; the dashboard can push a mode to the chart with the sync bus message `apply_settings_to_chart`; `inspectTrade` uses `inspectSlMode` to draw the chosen mode.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/patternLab/researchTransport.ts` | use | `packResearch` | Transfers finite model data in Float64 columns and preserves missing values. |
| `frontend/src/flagpro/dashboard/patternLab/spreadExperiment.ts` | use | `compareSpread` | Replays fixed stop and exit ownership on the eligible discovery slice before comparing spread scenarios. |
| `frontend/src/flagpro/dashboard/patternLab/research.ts` | use | `research` | Runs time-sliced discovery, frozen model replay and out-of-sample risk accounting. |
| `frontend/src/flagpro/backtest/runner.ts` | use, carry | `finalizeWithOpenTradeExtension`, `advanceExitBlock` | Follows unfinished fixed, scale-out and break-even tracks for every SL mode through the run's exit horizon. Boundary counters describe the active fixed track. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | use, show | `computePortfolioSimulation`, `resolveEffectiveRForExitModel`, `buildFourSlModeBattle`, `slModeOverride` | Reads slModes[mode] for R, risk and exit data; falls back to atr_buffer; builds the four-mode battle table. |
| `frontend/src/flagpro/backtest/headlessRunner.ts` | carry, use | `executeHeadlessBacktest`, `StopLossMode`, `slModeOverride` | Reads `activeSettings.slMode` from the stored snapshot, passes it as `slModeOverride` to `computePortfolioSimulation`, and records it in `HeadlessRunSummary`. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `STOP_LOSS_MODES_ORDER`, `StopLossMode`, `resolveTradeExitMs` | In `smart_analyzer` mode resolves exit times across all 4 SL modes (max, or Infinity if any track is open) for leakage purging. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | use | `scanAllModelsTruthMatrix`, `buildForensicDiagnostics`, `STOP_LOSS_MODES_ORDER`, `StopLossMode`, `slModes` | Scans all 4 SL modes in `STOP_LOSS_MODES_ORDER` across all exit models and reads `slModes[slMode]` for diagnostics. |
| `frontend/src/flagpro/dashboard/NodeInspectorModal.tsx` | show, carry | `NodeInspectorModal`, `STOP_LOSS_MODES_ORDER`, `StopLossMode` | Quick 4-mode SL switcher inside the single-zone inspector modal. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | use | `discoverContextualSetups`, `STOP_LOSS_MODES_ORDER`, `StopLossMode` | Scans all 4 SL modes in `STOP_LOSS_MODES_ORDER` with rescaled `roomR` and embeds the winning `slMode` into the output rule. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | use | `StopLossMode` | SL-mode selector for the fixed market; stored in `FixedMarketFilter.slMode`. |
| `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx` | show, carry | `DashboardTruthScanTab`, `StopLossMode`, `bestSlMode`, `slMode` | Displays each survivor's and sub-chain's winning SL mode and passes `slMode` into inspector, chart preview, and basket creation. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use, show | `extractTopStrategies`, `SL_MODE_LABELS_FA`, `OptimizerProfile` | Optimizer loops over every SL mode and carries the winning mode in each profile; has Persian labels. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | use, carry | `BacktestAnalyzerView`, `onChangeSlMode` | Applies the SL mode of a chosen optimizer profile to the dashboard. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show, carry | `DashboardHeaderKpis`, `slModeOverride`, `onChangeSlMode` | Select box for the dashboard SL mode. |
| `frontend/src/flagpro/dashboard/DashboardKingsTab.tsx` | carry | `DashboardKingsTab`, `slMode` | Passes the SL mode down to the node-type table. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show | `DashboardMonitoringTabs`, `slModes`, `appliedSlMode` | Shows each trade's resolved SL mode badge and rule SL comparison in the journal table. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, carry | `DashboardOptimizationTabs`, `onApplySlModeToChart` | Shows the SL battle and a button that applies a mode to the chart. |
| `frontend/src/flagpro/dashboard/dashboardTypes.ts` | define | `SL_BATTLE_COLORS` | Colour per SL mode for the battle charts. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry | `normalizeStoredTrade`, `slModes` | Keeps slModes of stored runs; undefined for old runs so the battle skips them. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `FlagProDashboardApp`, `slModeOverride`, `setSlModeOverride` | Holds the dashboard SL mode state (default atr_buffer), feeds money config, anti-SL filters, tables, inspect and push-to-chart. |
| `frontend/src/flagpro/dashboard/reactionTable.ts` | use, compute | `buildReactionTable` | Reads the reaction from `slModes[slMode].hitTP >= 1` and the closed/open flag of the chosen `StopLossMode`. |
| `frontend/src/flagpro/dashboard/DashboardReactionTab.tsx` | show | `SL_MODE_LABELS`, `DashboardReactionTab` | Renders the per-feature reaction tables and the 4-mode stop-type switch. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | use | `buildNodeTypeTable`, `slMode` | Reads hit TP and MFE of the chosen mode (default atr_buffer) for node-type rows and runs the zone drawdown simulation with it as `slModeOverride`. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | carry | `NodeTypeTableView`, `slMode` | Passes the chosen SL mode into buildNodeTypeTable. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | use, compute | `resolveEffectiveRForExitModel`, `evaluateTradeWithExitModel`, `StopLossMode`, `slModes` | Reads `slModes[slMode]` for risk, SL price, hit TP, MAE, and exit outcomes. |
| `frontend/src/flagpro/engine/entryContextEngine.ts` | use | `resolveRoomRForSlMode`, `StopLossMode`, `slModes` | Reads `setup.slModes[slMode].riskPrice` to rescale opposing-wall distance into `roomR` per SL mode. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | compute | `simulateSingleNodeTrade`, `simulateSingleModeLifecycle`, `slModesMap` | Simulates every SL mode and builds the slModes map; the active mode feeds the top-level setup fields. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | use | `mineRecurringSubChains`, `STOP_LOSS_MODES_ORDER`, `StopLossMode`, `slModes` | Scans `STOP_LOSS_MODES_ORDER` x `EXIT_STRATEGY_MODELS` to pick the highest-stability `(slMode, exitModel)` pair for each sub-chain. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | carry | `withFreshOutcome` | Replaces slModes of an unclosed recorded trade with the fresh ones. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | carry, compute | `advanceEnteredTrade`, `slModes` | Re-simulates each stored mode from its saved SL price and rewrites slModes. |
| `frontend/src/flagpro/engine/tradeStopLoss.ts` | compute | `calculateSetupStopLoss`, `calculateHistoricalAtr` | Implements the four stop placement formulas via the mode switch and overrideMode; `calculateHistoricalAtr` is the causal ATR over bars closed by evalTimeMs. |
| `frontend/src/flagpro/engine/zoneLock.ts` | carry, use | `resolveTradeExecutionSpec`, `STOP_LOSS_MODES_ORDER`, `StopLossMode` | Validates per-rule `slMode` values and resolves which stop-loss mode applies per zone rule. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | use, show | `buildInspectOverlay`, `inspectSlMode` | Draws SL, TP lines and exit of the chosen mode (default atr_buffer). |
| `frontend/src/flagpro/sync/flagProSyncBus.ts` | carry | `FlagProBroadcastMessage`, `sendDashboardCommandToChart` | Optional slMode field in the inspect-trade command from dashboard to chart. |
| `frontend/src/flagpro/types.ts` | define | `StopLossMode`, `STOP_LOSS_MODES_ORDER`, `SingleSlModeOutcome`, `SimulatedTradeSetup`, `FlagProSettings` | Defines the mode type and order, the per-mode outcome, the slModes record and the settings fields. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show, carry | `FlagProSidebarPanel`, `StopLossMode` | Select that changes settings.slMode for the chart. |
| `frontend/src/flagpro/ui/ZoneLockRulesCard.tsx` | show, carry | `ZoneLockRulesCard`, `StopLossMode` | Per-rule stop-loss mode picker inside the ZoneLock rule editor card. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | show | `SL_MODE_SHORT_LABELS_FA`, `StopLossMode` | Defines short Persian SL mode labels used in sidebar cards, hover HUD, and journal badges. |
| `frontend/src/flagpro/dashboard/patternLab/contracts.ts` | define | `PatternLabConfig`, `StopLossMode`, `stopLossModes` | Declares allowed stop-loss modes in Pattern Lab config. |
| `frontend/src/flagpro/dashboard/patternLab/config.ts` | carry, use | `createDefaultPatternLabConfig`, `STOP_LOSS_MODES_ORDER`, `stopLossModes` | Seeds all 4 stop-loss modes from `STOP_LOSS_MODES_ORDER` for Pattern Lab. |
| `frontend/src/flagpro/dashboard/patternLab/profile.ts` | carry | `buildResearchProfile`, `allowedModelPairs`, `StopLossMode` | Freezes sorted `(slMode, exitModel)` candidate pairs inside the research profile signature. |
| `frontend/src/flagpro/dashboard/patternLab/source.ts` | use | `buildLabSource`, `STOP_LOSS_MODES_ORDER`, `slModes` | Audits missing SL mode tracks and ATR insufficiency flags on allowed Pattern Lab rows. |
| `frontend/src/flagpro/dashboard/patternLab/split.ts` | use | `maskSetupAsOf`, `sliceDatasetAsOf`, `STOP_LOSS_MODES_ORDER`, `slModes` | Masks crossing SL tracks and enforces discovery closure across eligible SL modes. |
| `frontend/src/flagpro/dashboard/patternLab/patternIndex.ts` | use | `maskSignature`, `STOP_LOSS_MODES_ORDER`, `StopLossMode` | Builds per-SL match and unknown mask signatures for post-quota deduplication. |
| `frontend/src/flagpro/dashboard/patternLab/searchBudget.ts` | use | `evaluateRuleSupport`, `STOP_LOSS_MODES_ORDER`, `StopLossMode` | Evaluates return-blind support and masks per SL mode across all 4 stop modes. |
| `frontend/src/flagpro/engine/patternEligibility.ts` | use | `resolveEligibleSlModesAtEntry`, `STOP_LOSS_MODES_ORDER`, `StopLossMode`, `eligibleSlModes`, `slModes` | Computes entry-time eligible SL mode mask without reading trade outcomes. |
| `frontend/src/flagpro/engine/patternFeatures.ts` | carry | `toPatternFacts`, `StopLossMode`, `slModes` | Extracts entry-time `slRiskPrices` per SL mode into frozen `PatternFacts`. |
| `frontend/src/flagpro/engine/patternRule.ts` | use, carry | `executionKey`, `matchesPattern`, `StopLossMode` | Uses per-SL `riskPrice` for exact `minRoomR` comparison and tags `executionKey`. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use | `prepareMonthlyScreenerSplit`, `evaluateCandidateOnTrack`, `STOP_LOSS_MODES_ORDER`, `StopLossMode`, `slModes` | Checks leakage across all 4 SL modes and enforces sibling-SL profitability anti-luck shield. |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show, carry | `DashboardMonthlyScreenerTab`, `StopLossMode` | Shows winning SL mode label and passes `slMode` into chart preview and basket insertion. |

## Inconsistencies

- Two independent selectors: the chart uses `settings.slMode` (top-level setup fields, sidebar trade list, `pipeline.ts` stats) while the dashboard uses `slModeOverride`; they are equal only by default (`atr_buffer`) or after `apply_settings_to_chart`, so chart numbers and dashboard numbers can describe different SL modes.
- The fallback mode `atr_buffer` is hard-coded in `dashboard/analyticsEngine.ts` (`computePortfolioSimulation`), `dashboard/nodeTypeTable.ts` (`buildNodeTypeTable`), `overlay/inspectTrade.ts` (`buildInspectOverlay`) and `dashboard/FlagProDashboardApp.tsx`, not read from `settings.slMode`.
| `frontend/src/flagpro/dashboard/patternLab/basket.ts` | use | `basket` | Pattern Lab (StopLossMode) |
| `frontend/src/flagpro/dashboard/patternLab/execute.ts` | use | `FrozenRuleEntry` | Pattern Lab (StopLossMode) |
| `frontend/src/flagpro/dashboard/patternLab/modelGrid.ts` | use | `ExitPeerStatus` | Pattern Lab (STOP_LOSS_MODES_ORDER, StopLossMode) |
| `frontend/src/flagpro/dashboard/patternLab/outcomes.ts` | use | `CompactOutcomeTrade` | Pattern Lab (STOP_LOSS_MODES_ORDER, StopLossMode, allowedSlModes) |
| `frontend/src/flagpro/dashboard/patternLab/PatternDetails.tsx` | show | `PatternDetails` | Pattern Lab (StopLossMode) |
| `frontend/src/flagpro/dashboard/patternLab/PlateauGrid.tsx` | show | `PlateauGrid` | Pattern Lab (StopLossMode) |
| `frontend/src/flagpro/dashboard/patternLab/selectStableModel.ts` | use | `selectStableModel` | Pattern Lab (StopLossMode) |
| `frontend/src/flagpro/dashboard/patternLab/shortlist.ts` | use | `shortlist` | Pattern Lab (StopLossMode) |
| `frontend/src/flagpro/dashboard/patternLab/trialRegistry.ts` | use | `SearchStageCounts` | Pattern Lab (StopLossMode) |
| `frontend/src/flagpro/engine/patternRisk.ts` | use | `RiskCapSpec` | Pattern Lab (StopLossMode) |
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | use | `PatternLabWorkspace` | Pattern Lab (slModes) |
| `frontend/src/flagpro/dashboard/journalExportUtils.ts` | carry, show | `buildJournalCsvRows`, `toInspectableBacktestTrade`, `StopLossMode`, `slModes` | Carries resolved SL mode and per-SL MFE into CSV rows and inspectable trades. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | use | `computeRunTab`, `computeRunInspectTrades`, `StopLossMode` | Forwards SL mode selections for reaction tables and chart trade inspection. |
| `frontend/src/flagpro/dashboard/runAnalyticsApi.ts` | carry | `RunTabClientRequest`, `RunInspectTradesClientRequest`, `StopLossMode` | Carries SL mode selection across server tab and trade-inspection API requests. |
| `frontend/src/flagpro/server/runResearchJobsServer.ts` | use | `computeNodeInspect`, `StopLossMode`, `slModes` | Strips `slModes` from slim validation series and forwards SL mode to `inspectSingleZone`. |
