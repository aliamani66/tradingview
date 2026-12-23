# stagnation-monthly — حداکثر رکورد اکوییتی و آمار ماه‌به‌ماه

- Meaning: `maxStagnationDays` = longest time (rounded days) for realised closed-trade equity to reach a new high-water mark, including the tail from the last peak to `rangeToMs`. `profitableMonths` / `activeMonths` / `totalMonths` / `profitableMonthsPct` come from calendar-month (UTC, keyed by entry time) sums of closed-trade `netMoney`; a month is `profit` when sum > 0, `loss_or_flat` when it has trades and sum <= 0, `no_trade` otherwise. `profitableMonthsPct` is null when no month has trades.
- Detect: `max_?stagnation|profitable_?months|compute_?stagnation_?stats`

## Flow

- `computeStagnationStats(trades, rangeFromMs, rangeToMs)` in `analyticsEngine.ts` is the only calculation: closed trades (`isClosed !== false`) sorted by `exitTimeMs || entryTimeMs`, running `netMoney` vs peak, plus UTC month buckets between the range's first and last month.
- Consumers (validation lab / dashboard) are wired in later tasks of this plan.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computeStagnationStats`, `StagnationMonthlyStats`, `MonthlyCell` | Computes `maxStagnationDays` from the peak-to-new-peak gaps over closed trades and builds `monthlyCells` per UTC entry month. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use, carry, define | `buildZoneStabilityRows`, `ZoneStabilityRow`, `maxStagnationDays` / `stableMinProfitableMonthsPct`, `oosStagnation` | Consumes `computeStagnationStats` per zone (Walk-Forward `oosStartMs..oosEndMs`, K-Fold `minTimeMs..maxTimeMs`); `stagnationOk` + `monthsOk` (exempt when `activeMonths < 3`) gate the `'stable'` status; auto presets scale both thresholds by `spanDays`. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | show, use | `monthlyCells`, `maxStagnationDays`, `profitableMonths`, `stabilitySortValue` | Renders per-zone `monthlyCells` strip and max stagnation / profitable-months tooltips in the 4-pillar stability table, sortable via `useTableSort`. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute, use, define | `searchStrategies` (`maxStagnationDaysCap` stage-2 filter + `stagBySig` cache), `finalize`, `OptimizerProfile` (`maxStagnationDays` / `profitableMonths` / `profitableMonthsPct`), `sortCategoryProfiles` (`min_stagnation` / `monthly_consistency`) | When the cap is active (`> 0`) forces `collectTrades` in stage 2, computes `computeStagnationStats` per trade signature and drops candidates above the cap; `finalize` fills the five stagnation/monthly fields on every profile; the two new `StrategyRankSortBy` cases sort by stagnation then profit, and by `profitableMonthsPct` desc then stagnation. |
| `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` | show | `stagnationStats` badge «طولانی‌ترین درجا زدن اکوئیتی» + monthly square strip | Receives optional `stagnationStats`; renders `maxStagnationDays` + `profitableMonths/totalMonths` above the equity curve and one square per `monthlyCells` entry with `formatWholeDollar(netMoney, { signed: true })` tooltips. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | use | `stagnationStats` useMemo | Computes `computeStagnationStats(sim.evaluatedTrades, snapshot?.minTimeMs, snapshot?.maxTimeMs)` once and passes it to `DashboardEquityTab`. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | use, carry | `scanAllModelsTruthMatrix`, `computeStagnationStats`, `profitableMonths`, `maxStagnationDays` | Runs `computeStagnationStats` on every survivor row and copies `profitableMonths` and `maxStagnationDays`. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | use, carry | `discoverContextualSetups`, `computeStagnationStats`, `maxStagnationDaysCap`, `profitableMonths` | Enforces optional `maxStagnationDaysCap` and formats `profitableMonths`/`activeMonths` into `comparisonFa`. |
| `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx` | show | `DashboardTruthScanTab`, `profitableMonths`, `maxStagnationDays` | Shows `profitableMonths/activeMonths` for 36-model survivors and `maxStagnationDays` for discovered contextual setups. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use, carry | `evaluateCandidateOnTrack`, `evaluateMonthlyScreenerVault`, `computeStagnationStats`, `minProfitableMonthsPct`, `profitableMonths`, `profitableMonthsPct`, `maxStagnationDays` | Computes UTC monthly consistency across `[minTimeMs, cutoffMs - 1]` for both 1:2 high-WR and 1:6 high-RR tracks and on the 20% vault. |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show, carry | `DashboardMonthlyScreenerTab`, `MonthlyStrip`, `profitableMonthsPct`, `profitableMonths`, `minProfitableMonthsPct` | Renders monthly quick-preset buttons, green/red/gray monthly strips, and sortable profitable-month percentages. |
| `frontend/src/flagpro/dashboard/setupPoolUtils.ts` | define | `EMPTY_STAGNATION_STATS` | Shared empty `StagnationMonthlyStats` constant used by browser dashboard and server core. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | use | `computeRunOverview`, `computeStagnationStats` | Computes server-side `stagnationStats` for stored run overviews. |
