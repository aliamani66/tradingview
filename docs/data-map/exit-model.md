# exit-model — مدل خروج

- Meaning: How a trade is closed when computing the dashboard result. Active selectors, Scale-Out comparison, Node Table recommendation (`bestExitModel`), and Smart Analyzer search only include the **9 scale-out models** in `EXIT_STRATEGY_MODELS`: `scale_out_be` (6 tranches 25/25/15/15/10/10 with trailing stop, default) and 8 partial scale-out models `scale_25|50_tp1_75|50_tp2|3|5|6` (fraction at TP1 + BE then runner at TP2/3/5/6). Legacy `be_tp1_full_tpN` (3) and `fixed_Nr` (6) types/evaluators remain supported only for historical evaluator calculations (`resolveEffectiveRForExitModel`/`evaluateTradeWithExitModel`) and are pruned from `EXIT_STRATEGY_MODELS` and `VALID_EXIT_MODELS`. It only changes which R is read from the simulated tracks; it does not change the simulation.
- Detect: `exit_?(strategy_?)?models?`

## Flow

- Definitions and single evaluation logic live in `engine/exitModelEvaluator.ts`: `ExitStrategyModel`, `EXIT_STRATEGY_MODELS`, `PARTIAL_EXIT_CONFIGS`, `FIXED_EXIT_CONFIGS`, `resolveEffectiveRForExitModel`, `evaluateTradeWithExitModel`, and `getActiveTpConfigForExitModel`; `analyticsEngine.ts` re-exports them and short labels live in `nodeTypeTable.EXIT_MODEL_SHORT_LABELS`.
- Dashboard global `exitModel` (default `scale_out_be`, in `FlagProDashboardApp`) goes into `DashboardMoneyConfig` and from there into `computePortfolioSimulation`; when a `zoneFilter` with per-rule specs is active (`usePerRuleModels`), `resolveTradeExecutionSpec` + `evaluateTradeWithExitModel` evaluate each trade under its matching rule's `slMode` and `exitModel`.
- `extractTopStrategies` in `backtestAnalyzer.ts` loops over all models inline; `buildNodeTypeTable` sums closed R per model to find `bestExitModel` per node type.
- Live chart side: `FlagProSettings.exitModel` + `ZoneLockSettings` (`rules[i].exitModel` / `zoneLock.exitModel`) drive `tradeSimulator.ts`, `tradeLedger.ts`, `flagProCanvasLayer.ts` (active TP lines + dynamic profit shading via `maxTargetR`), `FlagProSidebarPanel.tsx`, `ZoneLockRulesCard.tsx`, and `inspectTrade.ts`.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | use, compute | `ExitStrategyModel`, `PARTIAL_EXIT_CONFIGS`, `FIXED_EXIT_CONFIGS`, `EXIT_STRATEGY_MODELS`, `resolveEffectiveRForExitModel`, `buildScaleOutComparison`, `DashboardMoneyConfig` | Re-exports exit-model definitions from `exitModelEvaluator.ts`, runs per-rule or global portfolio simulation, and builds the exit-model comparison table. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use, compute, show | `extractTopStrategies`, `OptimizerProfile`, `exitModelTitleFa`, `EXIT_STRATEGY_MODELS` | Optimizer tries every exit model per SL mode and stores the best one in each profile; inline copy of the R rules. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, carry | `BacktestAnalyzerView`, `onChangeExitModel`, `EXIT_MODEL_SHORT_LABELS` | Exit-model select and short label on strategy cards and basket rules; applies a profile or basket rule exit model to the dashboard. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show, carry | `DashboardHeaderKpis`, `onChangeExitModel` | Select box for the dashboard exit model. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show | `DashboardMonitoringTabs`, `EXIT_MODEL_SHORT_LABELS`, `appliedExitModel` | Shows per-trade applied exit-model pills and basket rule filter in the journal table. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, carry | `DashboardOptimizationTabs`, `onSelectExitModel`, `ScaleOutRow` | Table of KPIs per exit model with a button to select one. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `FlagProDashboardApp`, `exitModel`, `setExitModel` | Holds the exit model state (default scale_out_be), passes it and per-rule basket specs to the money config, inspect command and zone lock. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | use, show | `EXIT_MODEL_SHORT_LABELS`, `bestExitModel`, `exitSumR`, `buildNodeTypeTable` | Sums closed R of every exit model per node type and keeps the best model and its short label; simulates zone drawdown per trade/global exit model. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show | `NodeTypeTableView`, `bestExitModel` | Shows the best exit model column of the node table. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | define, compute | `ExitStrategyModel`, `EXIT_STRATEGY_MODELS`, `PARTIAL_EXIT_CONFIGS`, `FIXED_EXIT_CONFIGS`, `resolveEffectiveRForExitModel`, `evaluateTradeWithExitModel`, `getActiveTpConfigForExitModel` | Single source of truth exposing the 9 active scale-out models in `EXIT_STRATEGY_MODELS`, and computing exact R, outcome, exit price/reason, and active TP targets per setup/SL/exit model. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | use, carry | `applyTradeLedger`, `tradeLedgerScopeKey`, `evaluateTradeWithExitModel` | Puts global `exitModel` in the ledger lock part, re-evaluates maintained trades in `'keep'` mode when `exitModel` changes, and preserves per-rule execution fields. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | use, carry | `simulateFlagProTrades`, `cloneTradeWithExecution`, `evaluateTradeWithExitModel` | Evaluates each active chart trade under its matched rule or global exit model onto a shallow clone so `allEvaluatedTrades` remains raw. |
| `frontend/src/flagpro/engine/zoneLock.ts` | carry, use | `normalizeZoneLock`, `buildZoneLockFromSelection`, `resolveTradeExecutionSpec` | Validates and carries per-rule and fallback `exitModel` on zone locks and resolves execution specs for first-match-wins rules. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | use, show | `evaluateTradeWithExitModel`, `getActiveTpConfigForExitModel` | Evaluates focused fallback trades cleanly, renders active TP levels, and scales profit shading dynamically to `maxTargetR`. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | use, show | `buildInspectOverlay`, `inspectExitModel` | Picks exit price, time, reason, and active TP levels of the inspected trade using `evaluateTradeWithExitModel` and `getActiveTpConfigForExitModel`. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | carry | `useFlagProChartMount`, `inspectExitModel` | Attaches the exit model of the inspect command to the inspected trade and shows applied exit-model pills in the hover HUD. |
| `frontend/src/flagpro/store/useFlagProStore.ts` | define, carry | `EXIT_STRATEGY_MODELS`, `hydratePendingExternalSettingsPatch`, `sanitizeExternalSettingsPatch` | Validates persisted and synced `exitModel` values against `EXIT_STRATEGY_MODELS` and hydrates pending dashboard settings patches. |
| `frontend/src/flagpro/sync/flagProSyncBus.ts` | carry | `FlagProBroadcastMessage`, `sendDashboardCommandToChart` | Carries `exitModel` in both `apply_settings_to_chart` patches and `inspect_backtest_trade` commands. |
| `frontend/src/flagpro/types.ts` | define, carry | `ExitStrategyModel`, `ZoneLockSettings`, `ZoneFilterRule`, `FlagProSettings` | Defines `ExitStrategyModel` and carries global `FlagProSettings.exitModel`, `ZoneLockSettings.exitModel`, and per-rule `ZoneFilterRule.exitModel`. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show, carry | `FlagProSidebarPanel`, `EXIT_STRATEGY_MODELS`, `EXIT_MODEL_SHORT_LABELS` | Global Exit Model selector in the chart sidebar and per-trade exit-model badges. |
| `frontend/src/flagpro/ui/ZoneLockRulesCard.tsx` | show, carry | `ZoneLockRulesCard`, `EXIT_STRATEGY_MODELS`, `EXIT_MODEL_SHORT_LABELS` | Per-rule exit model selector and badge inside the ZoneLock rule card. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | show | `describeZoneLockFa`, `buildZoneLockSummaryModel`, `EXIT_MODEL_SHORT_LABELS` | Prints the exit model summary of the zone lock and rules. |

## Inconsistencies

- `dashboard/backtestAnalyzer.ts` `extractTopStrategies` duplicates the partial / fixed rules of `resolveEffectiveRForExitModel`; the closed flag differs for legacy records without `scaleOutClosed` (analyzer also treats scaleHit at TP6 or scaleAvg below 0 as closed, the partial-exit branch of `resolveEffectiveRForExitModel` uses `isClosed` only).
