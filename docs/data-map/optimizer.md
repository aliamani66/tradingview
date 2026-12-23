# optimizer â€” Ø¨Ø±Ø±Ø³ÛŒ Ù‡ÙˆØ´Ù…Ù†Ø¯ / Ø¨Ù‡ÛŒÙ†Ù‡â€ŒØ³Ø§Ø²

- Meaning: The optimizer ("smart review") searches combinations of timeframes, sessions, stop-loss mode, exit model (the 9 scale-out models in `EXIT_STRATEGY_MODELS`), and zone sets (`sideIdx = 0 / 'ALL'` combined BUY+SELL only; per-direction BUY/SELL splits were removed) over the raw setups and returns ranked `OptimizerProfile` rows (net profit, win rate, drawdown, weekly stats, risk class, selected zone keys). `extractTopStrategies` returns one ranked list; `extractStrategyCategories` returns four lists (low, medium, high risk and top profit).
- Detect: `optimizer_?profile|top_?strateg|strategy_?categor|analyze_?backtest_?run`

## Flow

- Input is the raw setup pool (`rawAntiSlPool` in the dashboard, `effectiveRawSetups` in the analyzer view), `DashboardMoneyConfig` (including `minStopPips`), `excludeH4AndAbove`, `minSample`, optional drawdown cap.
- `searchStrategies` runs stage 1 (cheap scoring of candidates with quotas such as `TOP_STRATEGIES_QUOTAS`) and stage 2 (full `computePortfolioSimulation` on the kept candidates), then sorts and ranks.
- `finalize` fills weekly stats and the risk class (see risk-class).
- Dashboard: an effect calls `extractStrategyCategories` once on load (using `analyzerMaxEqDdCapPct` and `pickDefaultCategory`) when auto-run is on, populates analyzer categories and `analyzerAutoAuditLines`, and applies the first non-`accountWiped` profile as a per-rule `basketRules` entry and `analyzerFilter` (without mutating the global top-bar SL/exit baseline).
- Analyzer view: `extractStrategyCategories` fills the tabs; the user selects a row and `applySmartPreset` or `handleApplyToChart` applies it (see zone-lock).
- `analyzeBacktestRun` is the separate per-run report (hours, timeframes, zones, recommendations) shown beside the optimizer.
- Settings (`excludeH4Plus`, `minSample`, `minStopPips`, `autoRunSmart`, `preferredGoal`, risk limits) are stored in localStorage key `flagpro_analyzer_rules_v1`; results are not persisted.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, define | `OptimizerProfile`, `searchStrategies`, `extractTopStrategies`, `extractStrategyCategories`, `StrategyCategories`, `STRATEGY_CATEGORY_ORDER`, `pickDefaultCategory`, `analyzeBacktestRun`, `TOP_STRATEGIES_QUOTAS` | Defines the profile shape, runs the two-stage search, ranks and groups results and builds the run report. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `extractStrategyCategories`, `pickDefaultCategory`, `loadAnalyzerRules` | `smart_analyzer` fold selection reuses optimizer categories on the train pool only, skipping `accountWiped` profiles. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | use, show | `analyzeBacktestRun` | Builds and shows the per-run manual analysis report (hours, timeframes, zones, recommendations) in the manual basket & filter workbench. |

## Inconsistencies

- Both `FlagProDashboardApp` startup auto-apply and `BacktestAnalyzerView` now use `extractStrategyCategories` with `analyzerMaxEqDdCapPct` and `pickDefaultCategory`; note `analyzerMaxEqDdCapPct` itself is component state rather than persisted in `flagpro_analyzer_rules_v1`.
| `frontend/src/flagpro/dashboard/runAnalyticsApi.ts` | carry | `fetchRunAnalyzerOptimize`, `StrategyCategories` | Transports server-computed optimizer strategy categories to the dashboard. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | use | `computeRunAnalyzer`, `computeRunAnalyzerOptimize`, `analyzeBacktestRun`, `extractStrategyCategories`, `StrategyCategories` | Runs analyzer reports and 70/30 optimizer categories strictly on allowed pool on the Node sidecar. |
