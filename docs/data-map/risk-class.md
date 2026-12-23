# risk-class â€” Ø¯Ø³ØªÙ‡â€ŒØ¨Ù†Ø¯ÛŒ Ø±ÛŒØ³Ú© (Ú©Ù… / Ù…ØªÙˆØ³Ø· / Ø²ÛŒØ§Ø¯)

- Meaning: Risk class is `low`, `medium`, `high` or `null` for a strategy or a node type, decided by `classifyRisk` from win rate, floating drawdown (`%` via `maxDdPct` or `$` via `maxDdMoney` depending on each tier's `ddUnit`) and number of active weeks against three tiers of user limits (`RiskThresholds`: `low` defaults 60 / 5% / 3w, `medium` defaults 50 / 12% / 2w, `high` defaults 0 / 100% / 1w). Strategies/zones failing `high` limits get `null` (excluded from `high` tab and get no node badge, while still remaining in `topProfit`); a wiped account can never be `low` or `medium` and gets `high` only if it passes `high` limits.
- Detect: `risk_?class|risk_?threshold`

## Flow

- `DEFAULT_RISK_THRESHOLDS` and `sanitizeRiskThresholds` (`riskClasses.ts`) define and clamp the limits (`low >= medium >= high` for win rate and active weeks; drawdown monotonic across tiers sharing the same active `pct`/`usd` unit; dollar drawdowns uncapped above 100).
- The user edits them in `BacktestAnalyzerView` (`commitRiskDraft`, `switchRiskDdUnit`, `saveRiskThresholds`); they are saved in localStorage key `flagpro_analyzer_rules_v1` (field `risk`) by `saveAnalyzerRules` and read by `loadAnalyzerRules`.
- Optimizer: `searchStrategies` uses the limits (with `byLowRisk`, `byMedRisk`, and `byHighRisk` bands) to gate candidates; `finalize` in `searchStrategies` sets `OptimizerProfile.riskClass` through `classifyRisk` (passing `maxEquityDdPct` and `maxEquityDdMoney`); `extractStrategyCategories` groups `low`, `medium`, `high` profiles (dropping `null`) while `topProfit` keeps all profitable rows.
- Node type table: `buildNodeTypeTable` calls `classifyRisk` per zone with the same floating drawdown the optimizer uses (`maxEquityDdPct` and `maxEquityDdMoney` of `computePortfolioSimulation` on the zone's trades, with the dashboard `moneyCfg`); null when the drawdown is unknown (no `moneyCfg` or no closed trade), net money <= 0, or the zone misses `high` limits. `FlagProDashboardApp` passes `riskThresholds` and `moneyCfg` through `DashboardKingsTab` to `NodeTypeTableView`.
- Shown as badges with `RISK_CLASS_LABELS_FA` in the analyzer rows (omitted when `null`) and in the node type table.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use | `classifyRisk`, `OptimizerProfile`, `searchStrategies`, `extractTopStrategies`, `extractStrategyCategories`, `loadAnalyzerRules`, `saveAnalyzerRules`, `LS_ANALYZER_RULES_KEY`, `AnalyzerRulesConfig` | Gates candidates by the limits (`extractTopStrategies` takes optional limits, default `DEFAULT_RISK_THRESHOLDS`), sets `riskClass` on each profile (passing both `%` and `$` drawdown), sorts profiles into risk tabs (excluding `null` from `high`, keeping in `topProfit`) and loads/saves the limits. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `RiskThresholds` | Passes owner risk thresholds into the node-type table and optimizer category search. |
| `frontend/src/flagpro/dashboard/validation.worker.ts` | carry | `executeCheckupCore`, `RiskThresholds`, `riskThresholds` | Forwards `riskThresholds` from the checkup worker payload into `runWalkForwardValidation` and `runCpcvValidation`. |
| `frontend/src/flagpro/dashboard/validationWorkerClient.ts` | carry | `runValidationCheckupTask`, `riskThresholds` | Forwards `riskThresholds` to parallel Walk-Forward and CPCV shard workers. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | carry | `RiskThresholds` | Carries owner risk thresholds into the validation-lab run params. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | compute, show | `riskThresholds`, `saveRiskThresholds`, `commitRiskDraft`, `switchRiskDdUnit` | Edits and saves the limits for all 3 tiers (`low`/`medium`/`high`) with `%`/`$` unit toggle and notifies the dashboard through `onRiskThresholdsChange`. |
| `frontend/src/flagpro/dashboard/DashboardKingsTab.tsx` | carry | `riskThresholds` | Passes the limits down to the node type table. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `riskThresholds`, `nodeTypeRows` | Holds the limits as state (loaded from storage once, updated when the analyzer view saves them), passes them to the auto-apply search, the node type table and the kings tab. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute | `buildNodeTypeTable`, `riskClass` | Computes a risk class for each zone row with `classifyRisk` and the zone floating drawdown (`maxEquityDdPct` and `maxEquityDdMoney`, as in the optimizer; 100%+ = wiped account). |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show | `riskThresholds`, `RISK_BADGE_CLASS`, `RISK_CLASS_LABELS_FA` | Shows the risk badge of each row (when non-null) and recomputes rows when the limits or the money config change. |
| `frontend/src/flagpro/dashboard/riskClasses.ts` | define, compute | `RiskClass`, `DrawdownLimitUnit`, `RiskThresholds`, `RiskNumericField`, `DEFAULT_RISK_THRESHOLDS`, `sanitizeRiskThresholds`, `commitRiskField`, `classifyRisk`, `RISK_CLASS_LABELS_FA` | Defines the type, defaults, clamping (`pct` and `usd` units) and the 3-tier classification rule returning `RiskClass` or `null`. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | carry | `RunTabRequest`, `computeRunTab`, `RiskThresholds` | Passes user risk thresholds into `buildNodeTypeTable` on the sidecar. |
| `frontend/src/flagpro/dashboard/runAnalyticsApi.ts` | carry | `RunTabClientRequest`, `RiskThresholds`, `riskThresholds` | Sends risk thresholds for server-side node-type table badges. |
| `frontend/src/flagpro/server/runResearchJobsServer.ts` | carry | `StartResearchJobPayload`, `RiskThresholds`, `riskThresholds` | Forwards risk thresholds into server-side validation checkup jobs. |
