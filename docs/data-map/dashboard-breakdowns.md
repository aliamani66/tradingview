# dashboard-breakdowns — جدول‌های تفکیکی داشبورد (شاه‌الگوها، دوره‌ای، زنجیره)

- Meaning: Grouped tables on the FlagPro dashboard built from `EvaluatedMoneyTrade`: pattern-king leaderboard per node type, period breakdowns (timeframe, session, week, hour, wait bucket), and chain analytics (fractal alignment, chain text, swap generation, causal chain, anchor pivot). Each row sums `netMoney`, `netR`, wins, losses and profit factor of the group's closed trades; open trades only add to the row's `openTrades` (a group with only open trades keeps its row with `trades` 0).
- Detect: `pattern_?king|period_?breakdown|chain_?analytics`

## Flow

- `FlagProDashboardApp` builds `activeSetups` (scope and manual analyzer/basket filter), runs `computePortfolioSimulation` and gets `sim.evaluatedTrades`.
- `buildPatternKingsLeaderboard(tablePoolTrades)` builds `kingsRows`; verdict king/profitable/toxic/neutral comes from profit factor, win rate and net money.
- `buildPeriodBreakdowns` and `buildChainAnalytics` take `sim.evaluatedTrades` and give `PeriodBreakdownRow` lists for the optimization, monitoring and chains tabs.
- Backend and the manual-trading journal have no such tables.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define, use | `buildPatternKingsLeaderboard`, `PatternKingRow`, `buildPeriodBreakdowns`, `PeriodBreakdownRow`, `buildChainAnalytics` | Builders for the three table families. The builders skip still-open trades (`isTradeStillOpen`) in every sum; `trades` counts closed trades only and `openTrades` counts the open ones. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `PeriodBreakdownRow`, `byWeek` | Shows the weekly breakdown table. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show | `byTimeframe`, `bySession`, `byWaitBucket`, `byHour` | Shows the timeframe, session, wait and hour breakdowns. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns` | Calls the builders and passes results to tabs. |

## Inconsistencies

- Different input pools: `kingsRows` uses `tablePoolTrades` (raw leaderboard sim when `tablesUseActiveFilter` is off), while `buildPeriodBreakdowns` and `buildChainAnalytics` always use `sim.evaluatedTrades` (active filters applied), so the same trade can be counted in one table and not in another.
