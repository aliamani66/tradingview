# drawdown â€” Ø§ÙØª Ø³Ø±Ù…Ø§ÛŒÙ‡ (Ø¯Ø±Ø§ÙˆØ¯Ø§Ù†)

- Meaning: Largest fall of the account from its running high-water mark, as money and as percent of that peak. FlagPro dashboard tracks two variants: balance drawdown on closed trades (`maxDdMoney`, `maxDdPct`) and floating equity drawdown that subtracts the open trades' MAE (`maxEquityDdMoney`, `maxEquityDdPct`); the risk class (analyzer profiles and node type zones alike) uses the floating one. Python backtest and journal use closed-trade balance only (`max_drawdown_money`, `max_drawdown_pct`).
- Detect: `draw_?down|dd_?(money|pct)`

## Flow

Three independent worlds; none shares code or values with another.

- FlagPro dashboard: `computePortfolioSimulation` (analyticsEngine.ts) walks setups by entry time, applies closes by exit time via a heap, keeps `evHwm` (peak realised balance) and `evBal`. Balance DD = `evHwm - evBal`; equity DD = `evHwm - (evBal - openMaeSum)`; pct = DD / `evHwm` * 100. Result goes to `PortfolioKpis` (max values, money r2, pct r1) and `EquityPoint` (per point `ddMoney`, `ddPct`, `equityDdMoney`, `equityDdPct`).
- FlagPro consumers: header KPI card, optimizer tables, `EquityCurveCanvas` (drawdown band and hover), analyzer `searchStrategies` (cap filter by `maxEquityDdPct`, sort, risk class via `classifyRisk`), saved scenario `metricsSummary.maxDdPct`.
- FlagPro node type table: `buildNodeTypeTable` runs `computePortfolioSimulation` once per zone on that zone's setups (closed and open, ordered like the analyzer pool: entry time, then id) with the dashboard `moneyCfg` and the table's SL mode, and takes `kpis.maxEquityDdPct` as `zoneDdPct`; it feeds the zone risk badge, so the table and the analyzer give the same badge for the same zone.
- FlagPro side calculation that does NOT use the simulator: `buildPatternKingsLeaderboard` (`maxDd` money per pattern).
- Manual paper backtest: store posts trades to `/backtest/sync`; `compute_and_export_backtest` (backtest_service.py) walks closed trades by close time, peak starts at starting balance; result `max_drawdown_*` is shown by `BacktestReportModal`.
- Broker journal: `get_journal_analytics` (journal_service.py) does the same walk over MT5 deals; `max_drawdown_*` plus per-point `drawdown_pct` go to `TradingAnalyticsModal`.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show | `max_drawdown_pct`, `max_drawdown_money` | Shows Max Drawdown card from the Python backtest result; percent to 2 decimals, green when below 10. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | show | `max_drawdown_pct`, `max_drawdown_money` | Shows Max Drawdown card from the journal analytics KPIs; percent unrounded as sent, green when below 10. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computePortfolioSimulation`, `PortfolioKpis`, `EquityPoint`, `buildPatternKingsLeaderboard`, `maxDd` | Simulator: balance DD and floating-equity DD both from realised high-water mark, pct of that peak, max pct tracked independently of max money; Kings leaderboard keeps a separate money-only running peak per pattern. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use, carry | `searchStrategies`, `OptimizerProfile`, `sortCategoryProfiles`, `maxEquityDdMoney` | Filters candidates by `maxEquityDdCapPct`, computes return-to-DD ratio, flags wiped account at 100 percent, copies KPIs into the profile, passes `maxEquityDdPct` and `maxEquityDdMoney` to risk class and sorts categories by `maxEquityDdPct`. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `evaluateSliceFilter` | Reads `maxDdPct` from `computePortfolioSimulation` KPIs to summarize each validation OOS/baseline slice. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | show | `maxDdPct` | Shows max drawdown % in the OOS / baseline summary cards. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show, use | `maxEquityDdPct`, `maxEquityDdCapPct`, `lowMaxEquityDdPct`, `lowMaxEquityDdMoney`, `medMaxEquityDdPct`, `medMaxEquityDdMoney`, `highMaxEquityDdPct`, `highMaxEquityDdMoney`, `EquityCurveCanvas` | Shows each profile's equity DD (`%` and `$`), edits 3-tier risk thresholds (`%` or `$` per tier) and the DD cap, and renders the curve with drawdown on. |
| `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` | carry, show | `showDrawdown`, `onToggleShowDrawdown` | Checkbox that toggles the drawdown layer and passes the flag to the canvas. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `maxDdMoney`, `maxDdPct`, `maxEquityDdMoney`, `maxEquityDdPct` | Hero card: balance DD money, balance DD percent, equity DD whole-dollar money and equity DD percent. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show, use | `maxEquityDdMoney`, `maxEquityDdPct`, `maxDdMoney`, `maxDdPct` | Tables show equity DD with balance DD beneath; stop-loss battle table shows balance DD and sorts by `maxDdPct`. |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show, use | `showDrawdown`, `ddMoney`, `ddPct`, `equityDdMoney`, `equityDdPct` | Scales the Y axis by the largest DD, draws the drawdown bars and shows DD percent in the hover tooltip. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry | `showDrawdown`, `maxDdPct` | Holds the drawdown toggle state and copies the simulator `maxDdPct` into a saved scenario summary; gives the node type table the same `moneyCfg` the simulator gets. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, use | `zoneDdPct`, `zoneDdMoney`, `buildNodeTypeTable`, `maxEquityDdPct`, `maxEquityDdMoney` | Zone DD = `computePortfolioSimulation(zone setups, moneyCfg with the table SL mode).kpis` (`maxEquityDdPct` and `maxEquityDdMoney`, floating, open trades included); null without `moneyCfg` or without a closed trade; both feed the risk badge (100%+ counts as a wiped account). |
| `frontend/src/flagpro/dashboard/riskClasses.ts` | define, use | `DEFAULT_RISK_THRESHOLDS`, `lowMaxEquityDdPct`, `lowMaxEquityDdMoney`, `medMaxEquityDdPct`, `medMaxEquityDdMoney`, `highMaxEquityDdPct`, `highMaxEquityDdMoney`, `classifyRisk` | Default `%` limits 5 / 12 / 100 (and `$` limits 5 / 12 / 100); `classifyRisk` compares `maxDdPct` or `maxDdMoney` per tier according to its `ddUnit`. |
| `frontend/src/flagpro/types.ts` | define, carry | `SavedDashboardScenario`, `maxDdPct` | Saved scenario summary stores the balance `maxDdPct` of the simulation. |
| `frontend/src/types/chart.ts` | define | `BacktestAnalytics`, `MyfxbookReportData`, `max_drawdown_money`, `max_drawdown_pct`, `drawdown_pct` | API shapes: max DD money and pct for backtest, per-point `drawdown_pct` in the journal equity curve. |
| `backend/backtest_service.py` | compute | `compute_and_export_backtest`, `max_dd_money`, `max_dd_pct` | Closed trades by close time, peak starts at starting balance; pct is taken at the moment of the largest money DD, not the largest pct. |
| `backend/journal_service.py` | compute | `get_journal_analytics`, `max_dd_money`, `max_dd_pct`, `drawdown_pct` | Same walk over MT5 deals by close time from initial deposit; per-point `drawdown_pct` is rounded to 2 decimals. |
| `backend/models.py` | define | `BacktestAnalyticsResponse`, `max_drawdown_money`, `max_drawdown_pct` | Response schema of the backtest sync endpoint. |

## Inconsistencies

- `backend/backtest_service.py` `compute_and_export_backtest` and `backend/journal_service.py` `get_journal_analytics`: `max_dd_pct` is the percent at the moment of the largest money drawdown, not the largest percent seen. `computePortfolioSimulation` tracks max money and max pct independently, so the two can differ for the same trades.
- `backtestAnalyzer.ts` `searchStrategies` passes `maxEquityDdPct` (floating-equity DD) to `classifyRisk`, while `SavedDashboardScenario.metricsSummary.maxDdPct` (FlagProDashboardApp.tsx) stores the balance DD `maxDdPct`; the field name is the same but the variant differs.
- Rounding differs: simulator percent r1 and money r2, backend percent 2 decimals, `BacktestReportModal` re-formats with `toFixed(2)`, `TradingAnalyticsModal` prints the raw value.
