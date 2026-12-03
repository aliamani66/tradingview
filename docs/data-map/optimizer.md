# optimizer — بررسی هوشمند / بهینه‌ساز

- Meaning: The optimizer ("smart review") searches combinations of timeframes, sessions, stop-loss mode, exit model and zone sets over the raw setups and returns ranked `OptimizerProfile` rows (net profit, win rate, drawdown, weekly stats, risk class, selected zone keys). `extractTopStrategies` returns one ranked list; `extractStrategyCategories` returns four lists (low, medium, high risk and top profit).
- Detect: `optimizer_?profile|top_?strateg|strategy_?categor|analyze_?backtest_?run`

## Flow

- Input is the raw setup pool (`rawAntiSlPool` in the dashboard, `effectiveRawSetups` in the analyzer view), `DashboardMoneyConfig`, `excludeH4AndAbove`, `minSample`, optional drawdown cap.
- `searchStrategies` runs stage 1 (cheap scoring of candidates with quotas such as `TOP_STRATEGIES_QUOTAS`) and stage 2 (full `computePortfolioSimulation` on the kept candidates), then sorts and ranks.
- `finalize` fills weekly stats and the risk class (see risk-class).
- Dashboard: an effect calls `extractTopStrategies` (topN 20) when auto-run is on and applies the first profile that is not `accountWiped` (SL mode, exit model and `analyzerFilter`).
- Analyzer view: `extractStrategyCategories` fills the tabs; the user selects a row and `applySmartPreset` or `handleApplyToChart` applies it (see zone-lock).
- `analyzeBacktestRun` is the separate per-run report (hours, timeframes, zones, recommendations) shown beside the optimizer.
- Settings (`excludeH4Plus`, `minSample`, `autoRunSmart`, `preferredGoal`, risk limits) are stored in localStorage key `flagpro_analyzer_rules_v1`; results are not persisted.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, define | `OptimizerProfile`, `searchStrategies`, `extractTopStrategies`, `extractStrategyCategories`, `StrategyCategories`, `STRATEGY_CATEGORY_ORDER`, `pickDefaultCategory`, `analyzeBacktestRun`, `TOP_STRATEGIES_QUOTAS` | Defines the profile shape, runs the two-stage search, ranks and groups results and builds the run report. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | use, show | `extractStrategyCategories`, `analyzeBacktestRun`, `OptimizerProfile`, `StrategyCategoryId`, `STRATEGY_CATEGORY_LABELS_FA` | Runs the category search, shows the tabs and rows and applies the selected profile. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | use | `extractTopStrategies` | Auto-runs the top strategy search with the saved risk limits (not the drawdown cap, which is not saved) and applies the first non-wiped profile to the dashboard filter. |

## Inconsistencies

- `extractTopStrategies` (dashboard auto-apply in `FlagProDashboardApp`) is called without `maxEquityDdCapPct` (the analyzer view keeps that cap only as component state, so it is not saved in the rules) and ranks by `oosConsistent` then composite score, while `BacktestAnalyzerView` passes `maxEqDdCapPct` to `extractStrategyCategories` and its default tab is the first non-empty of low, medium, high, topProfit; so the same data can auto-apply a different strategy than the analyzer view would pick.
