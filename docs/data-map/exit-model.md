# exit-model — مدل خروج

- Meaning: How a trade is closed when computing the dashboard result (`ExitStrategyModel`, 18 values): `scale_out_be` (6 tranches 25/25/15/15/10/10 with trailing stop, default), 8 partial models `scale_25|50_tp1_75|50_tpN` (fraction at TP1 then the rest at TP2/3/5/6, stop at entry after TP1), 3 `be_tp1_full_tpN` (0 at TP1, all at TPN), and 6 `fixed_Nr` (all out at TP of N R, else -1). It only changes which R is read from the simulated tracks; it does not change the simulation.
- Detect: `exit_?(strategy_?)?models?`

## Flow

- Definitions live in `analyticsEngine.ts`: `ExitStrategyModel`, `EXIT_STRATEGY_MODELS` (titles), `PARTIAL_EXIT_CONFIGS` (tp1Frac, runnerLevel, runnerR), `FIXED_EXIT_CONFIGS` (targetLevel, targetR); short labels in `nodeTypeTable.EXIT_MODEL_SHORT_LABELS`.
- `resolveEffectiveRForExitModel(setup, exitModel, slMode)` reads the 3 simulated tracks of `slModes[slMode]` (fixed, scale_out, be_only) and returns R, closed flag, exit time and MAE.
- The dashboard state `exitModel` (default `scale_out_be`, in `FlagProDashboardApp`) goes into `DashboardMoneyConfig` and from there into `computePortfolioSimulation`; the header select, the optimization tab (`buildScaleOutComparison`, one portfolio per model) and the analyzer view change it.
- `extractTopStrategies` loops over all models and re-implements the same rules inline; `buildNodeTypeTable` sums R per model to find `bestExitModel` per node type.
- Chart side: only `inspectTrade` (replay overlay, via sync bus field `exitModel`) and the zone lock (stored and shown, never used for trade selection) see it; the live chart simulation is independent of it.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | define, compute, use | `ExitStrategyModel`, `PARTIAL_EXIT_CONFIGS`, `FIXED_EXIT_CONFIGS`, `EXIT_STRATEGY_MODELS`, `resolveEffectiveRForExitModel`, `buildScaleOutComparison`, `DashboardMoneyConfig` | Defines the 18 models and their parameters; resolveEffectiveRForExitModel turns the tracks into R per model; the comparison runs one portfolio per model. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use, compute, show | `extractTopStrategies`, `OptimizerProfile`, `exitModelTitleFa`, `EXIT_STRATEGY_MODELS` | Optimizer tries every exit model per SL mode and stores the best one in each profile; inline copy of the R rules. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, carry | `BacktestAnalyzerView`, `onChangeExitModel`, `EXIT_MODEL_SHORT_LABELS` | Exit-model select and short label on strategy cards; applies a profile exit model to the dashboard. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show, carry | `DashboardHeaderKpis`, `onChangeExitModel` | Select box for the dashboard exit model. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, carry | `DashboardOptimizationTabs`, `onSelectExitModel`, `ScaleOutRow` | Table of KPIs per exit model with a button to select one. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `FlagProDashboardApp`, `exitModel`, `setExitModel` | Holds the exit model state (default scale_out_be), passes it to the money config, inspect command and zone lock. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | use, show | `EXIT_MODEL_SHORT_LABELS`, `bestExitModel`, `exitSumR`, `buildNodeTypeTable` | Sums R of every exit model per node type and keeps the best model and its short label; the zone drawdown is simulated with the dashboard exit model (`moneyCfg.exitModel`). |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show | `NodeTypeTableView`, `bestExitModel` | Shows the best exit model column of the node table. |
| `frontend/src/flagpro/engine/zoneLock.ts` | carry | `normalizeZoneLock`, `buildZoneLockFromSelection` | Stores the exit model in the zone lock; comment says stored and shown only. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | use, show | `buildInspectOverlay`, `inspectExitModel` | Picks exit price, time and label of the replayed trade from the chosen exit model. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | carry | `useFlagProChartMount`, `inspectExitModel` | Attaches the exit model of the inspect command to the inspected trade. |
| `frontend/src/flagpro/sync/flagProSyncBus.ts` | carry | `FlagProBroadcastMessage`, `sendDashboardCommandToChart` | Optional exitModel field in the inspect-trade command. |
| `frontend/src/flagpro/types.ts` | define, carry | `ZoneLockSettings` | Type import and the exitModel field of the zone lock. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | show | `describeZoneLockFa`, `EXIT_MODEL_SHORT_LABELS` | Prints the exit model line of the zone lock summary. |

## Inconsistencies

- `dashboard/backtestAnalyzer.ts` `extractTopStrategies` duplicates the partial / fixed rules of `resolveEffectiveRForExitModel`; the closed flag differs for legacy records without `scaleOutClosed` (analyzer also treats scaleHit at TP6 or scaleAvg below 0 as closed, the partial-exit branch of `resolveEffectiveRForExitModel` uses `isClosed` only).
- The zone lock (`engine/zoneLock.ts`) stores `exitModel` but nothing uses it for trade selection; the chart's live trades never apply the exit model.
