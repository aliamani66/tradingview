# weekly-stats — آمار هفتگی

- Meaning: Share of profitable weeks and the worst week, from closed trades only. A trade belongs to the UTC Monday-based week of its entry time; week money = sum of `netMoney`; `activeWeeks` = weeks with at least one closed trade; `profitableWeeks` = weeks with sum > 0; `worstWeekMoney` = lowest weekly sum (0 if no active week); `profitableWeeksPct` = profitableWeeks / activeWeeks (null if none). `totalWeeks` only comes from the time range.
- Detect: `weekly_?stats|profitable_?weeks|worst_?week`

## Flow

- `computeWeeklyStats(trades, rangeFromMs, rangeToMs)` in `analyticsEngine.ts` is the only calculation; `weekStartMsUtc` gives the week key.
- Node-type table: `buildNodeTypeTable` calls it with the zone closed trades and the range of all trades before the timeframe filter; the result is stored on `NodeTypeRow` and shown by `NodeTypeTableView`.
- Optimizer: `searchStrategies` calls it on each candidate sim trades with the pool entry range; fields are copied to `OptimizerProfile`, used for risk class and for sorting (`worst_week`, profitable-weeks percent) and shown by `BacktestAnalyzerView`.
- Calendar-week sums in `TradingAnalyticsModal` (journal) and `buildPeriodBreakdowns` `byWeek` are separate, not this number.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computeWeeklyStats`, `WeeklyStats`, `weekStartMsUtc` | Sums closed-trade `netMoney` per entry week and derives the five fields; no trade filtering by range. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | carry, use, define | `computeWeeklyStats`, `OptimizerProfile`, `searchStrategies`, `sortCategoryProfiles`, `pctDesc` | Calls it per optimizer candidate, copies results into `OptimizerProfile`, uses them for risk class and ranking. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `DashboardMonitoringTabs`, `computeWeeklyStats`, `weeklyStats`, `profitableWeeks`, `profitableWeeksPct` | Displays the live filtered weekly KPI strip (`activeWeeks`, `profitableWeeks`, `worstWeekMoney`) in the Weekly tab. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | carry, use, define | `buildNodeTypeTable`, `NodeTypeRow`, `computeWeeklyStats`, `profitableWeeksPct` | Calls it per zone on its closed trades and stores the five fields on the row; weeks feed `classifyRisk`. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `renderWorstWeekCell`, `zoneSortValue`, `profitableWeeksPct`, `worstWeekMoney` | Shows weekly columns and sorts them; zones with no active week sort last. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | carry, use, define | `computeWeeklyStats`, `MonthlyScreenerRow`, `EvaluatedCandidateStats`, `evaluateCandidateOnTrack` | Computes weekly counts (`activeWeeks`, `profitableWeeks`, `totalWeeks`) per screener candidate on the 80% dev window for display only (never used in pass/fail or score). |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show | `WeeklySummary`, `activeWeeks`, `profitableWeeks`, `totalWeeks` | Displays colored weekly positive/loss/inactive counts under the monthly strip when `totalWeeks > 0`. |

## Inconsistencies

- `buildPeriodBreakdowns` (`byWeek`) in `analyticsEngine.ts` uses the same `weekStartMsUtc` week but includes open trades (0 money) in a week row, so a week with only open trades appears there and not in `computeWeeklyStats` active weeks.
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | use | `computeRunTab`, `computeWeeklyStats`, `weeklyStats` | Computes server-side `weeklyStats` for the weekly tab on stored runs. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `DashboardMonitoringTabs`, `weeklyStatsOverride`, `weeklyStats` | Passes server-computed `weeklyStats` to the weekly tab in remote run mode. |
| `frontend/src/flagpro/dashboard/runAnalyticsApi.ts` | carry | `RunTabResponse`, `WeeklyStats`, `weeklyStats` | Transports server-computed `weeklyStats` for the weekly tab. |
