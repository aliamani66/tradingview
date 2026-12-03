# dashboard-breakdowns — جدول‌های تفکیکی داشبورد (شاه‌الگوها، فیلتر ضد استاپ، دوره‌ای، زنجیره)

- Meaning: Grouped tables on the FlagPro dashboard built from `EvaluatedMoneyTrade`: pattern-king leaderboard per node type, period breakdowns (timeframe, session, week, hour, wait bucket), chain analytics (fractal alignment, chain text, swap generation, causal chain, anchor pivot), and the anti-stop filters (rules that remove setups, plus an audit of what each would save). Each row sums `netMoney`, `netR`, wins, losses and profit factor of the group's closed trades; open trades only add to the row's `openTrades` (a group with only open trades keeps its row with `trades` 0).
- Detect: `pattern_?king|anti_?sl|period_?breakdown|chain_?analytics`

## Flow

- `FlagProDashboardApp` builds `activeSetups` (scope, analyzer filter, anti-stop filters via `setupMatchesAnyAntiSlFilter`), runs `computePortfolioSimulation` and gets `sim.evaluatedTrades`.
- `buildPatternKingsLeaderboard(tablePoolTrades)` makes `kingsRows` (shown by `DashboardKingsTab` and the monitoring tabs); verdict king/profitable/toxic/neutral comes from profit factor, win rate and net money.
- `buildPeriodBreakdowns` and `buildChainAnalytics` take `sim.evaluatedTrades` and give `PeriodBreakdownRow` lists for the optimization, monitoring and chains tabs.
- `buildAntiSlFilterAudit(rawPool, moneyCfg)` runs its own simulation and reports `removedCount`, `savedStops`, `missedWins`, `moneySavedImpact` per filter.
- Enabled anti-stop filter ids live in React state and in localStorage key `flagpro_antisl_filters_v1`.
- Backend and the manual-trading journal have no such tables.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define, use | `buildPatternKingsLeaderboard`, `PatternKingRow`, `ANTI_SL_FILTER_DEFS`, `AntiSlFilterId`, `setupMatchesAnyAntiSlFilter`, `buildAntiSlFilterAudit`, `buildPeriodBreakdowns`, `PeriodBreakdownRow`, `buildChainAnalytics` | Builders for the three table families and the anti-stop filter definitions, matcher and audit. The three builders skip still-open trades (`isTradeStillOpen`) in every sum; `trades` counts closed trades only and `openTrades` counts the open ones. |
| `frontend/src/flagpro/dashboard/DashboardChainsTab.tsx` | show | `ChainAnalyticsData`, `chainAnalytics` | Shows the five chain analytics tables. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show, use | `enabledAntiSlFilters`, `onClearAntiSlFilters` | Shows how many anti-stop filters are on and a clear button. |
| `frontend/src/flagpro/dashboard/DashboardKingsTab.tsx` | show | `kingsRows`, `PatternKingRow` | Shows and sorts the pattern-king rows. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `enabledAntiSlFilters`, `onToggleAntiSlFilter`, `byWeek`, `kingsRows` | Shows weekly rows and kings, lists filters with audit and toggles them. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show | `byTimeframe`, `bySession`, `byWaitBucket`, `byHour` | Shows the timeframe, session, wait and hour breakdowns. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `enabledAntiSlFilters`, `setupMatchesAnyAntiSlFilter`, `rawAntiSlPool`, `buildPatternKingsLeaderboard`, `buildPeriodBreakdowns`, `buildChainAnalytics`, `buildAntiSlFilterAudit` | Wires filters into the trade pool, calls the builders and passes results to tabs; persists filter ids in localStorage. |

## Inconsistencies

- Different input pools: `kingsRows` uses `tablePoolTrades` (raw leaderboard sim when `tablesUseActiveFilter` is off), `buildPeriodBreakdowns` and `buildChainAnalytics` always use `sim.evaluatedTrades` (active filters applied), and `buildAntiSlFilterAudit` uses `rawPool` without scope or analyzer filters, so the same trade can be counted in one table and not in another.
