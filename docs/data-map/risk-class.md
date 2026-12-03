# risk-class — دسته‌بندی ریسک (کم / متوسط / زیاد)

- Meaning: Risk class is `low`, `medium` or `high` for a strategy or a node type, decided by `classifyRisk` from win rate, max drawdown percent and number of active weeks against six user limits (`RiskThresholds`, defaults 60 / 5 / 3 for low and 50 / 12 / 2 for medium); a wiped account is always high.
- Detect: `risk_?class|risk_?threshold`

## Flow

- `DEFAULT_RISK_THRESHOLDS` and `sanitizeRiskThresholds` (`riskClasses.ts`) define and clamp the limits (medium never stricter than low).
- The user edits them in `BacktestAnalyzerView` (`commitRiskDraft`, `saveRiskThresholds`); they are saved in localStorage key `flagpro_analyzer_rules_v1` (field `risk`) by `saveAnalyzerRules` and read by `loadAnalyzerRules`.
- Optimizer: `searchStrategies` uses the limits to gate candidates; `finalize` in `searchStrategies` sets `OptimizerProfile.riskClass` through `classifyRisk`; `extractStrategyCategories` groups profiles into low, medium, high tabs.
- Node type table: `buildNodeTypeTable` calls `classifyRisk` per zone (null when drawdown unknown or net money <= 0); `FlagProDashboardApp` passes `riskThresholds` through `DashboardKingsTab` to `NodeTypeTableView`.
- Shown as badges with `RISK_CLASS_LABELS_FA` in the analyzer rows and in the node type table.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use | `classifyRisk`, `OptimizerProfile`, `searchStrategies`, `extractTopStrategies`, `extractStrategyCategories`, `loadAnalyzerRules`, `saveAnalyzerRules`, `LS_ANALYZER_RULES_KEY`, `AnalyzerRulesConfig` | Gates candidates by the limits, sets riskClass on each profile, sorts profiles into risk tabs and loads and saves the limits. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | compute, show | `riskThresholds`, `saveRiskThresholds`, `commitRiskDraft`, `RISK_CLASS_LABELS_FA` | Edits and saves the limits, reruns the search and shows the class label of a strategy. |
| `frontend/src/flagpro/dashboard/DashboardKingsTab.tsx` | carry | `riskThresholds` | Passes the limits down to the node type table. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `riskThresholds`, `nodeTypeRows` | Loads the limits once from storage and passes them to the node type table and kings tab. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute | `buildNodeTypeTable`, `riskClass` | Computes a risk class for each zone row with classifyRisk and the zone drawdown. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show | `riskThresholds`, `RISK_BADGE_CLASS`, `RISK_CLASS_LABELS_FA` | Shows the risk badge of each row and recomputes rows when the limits change. |
| `frontend/src/flagpro/dashboard/riskClasses.ts` | define, compute | `RiskClass`, `RiskThresholds`, `DEFAULT_RISK_THRESHOLDS`, `sanitizeRiskThresholds`, `commitRiskField`, `classifyRisk`, `RISK_CLASS_LABELS_FA` | Defines the type, defaults, clamping and the classification rule (limits inclusive). |

## Inconsistencies

- `extractTopStrategies` (`dashboard/backtestAnalyzer.ts`) calls `searchStrategies` with `DEFAULT_RISK_THRESHOLDS`, so its profiles (used by the dashboard auto-apply in `FlagProDashboardApp`) ignore the limits the user saved, while `extractStrategyCategories` uses the saved `riskThresholds`.
- `FlagProDashboardApp` reads `loadAnalyzerRules().risk` once (`useMemo` with empty deps), so limits edited later in `BacktestAnalyzerView` reach the node type table badges only after reload.
- The drawdown fed to `classifyRisk` differs: the optimizer uses `maxEquityDdPct` from `computePortfolioSimulation` (equity drawdown), while `buildNodeTypeTable` computes a realized-money drawdown of the zone closed trades over `max(10, startingBalance)`.
