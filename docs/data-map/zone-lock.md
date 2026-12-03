# zone-lock — قفل ناحیه

- Meaning: The zone lock (`ZoneLockSettings`) is a saved trade filter for the live chart: allowed timeframes, UTC entry hours, side, selected zone keys, grouping mode, plus `exitModel`, `appliedAtMs` and `sourceLabel` that are only stored and shown. When set, the chart lists only trades that match it.
- Detect: `zone_?lock`

## Flow

- The user picks the filter in `BacktestAnalyzerView`; `buildZoneLockFromSelection` makes the lock (null when no timeframe or no hour is ticked) and `onApplyToChart` hands it to `FlagProDashboardApp.handleApplyZoneLockToChart`.
- The dashboard sends `apply_settings_to_chart` with `settingsPatch.zoneLock` over the sync bus; `useFlagProChartMount` merges it into `FlagProSettings.zoneLock` via the store.
- The store saves all settings in localStorage key `pro_charts_flagpro_settings_v3`; `mergeLoadedSettings` runs `normalizeZoneLock` on load, so malformed values become null.
- `tradeAllowedByZoneLock` (one rule, shared with the dashboard filter through `tradeMatchesZoneFilter`) is applied in `simulateFlagProTrades` and in `applyTradeLedger` to decide which trades are listed.
- `tradesToInspectForBox` is used by the canvas layer and the hover and click logic to pick the trades of a box (active, else evaluated ones the lock allows).
- `FlagProSidebarPanel` shows the lock card with `describeZoneLockFa` and clears it with `updateSettings({ zoneLock: null })`; `buildBacktestSettings` forces it to null for backtests.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/backtest/runSettings.ts` | compute | `buildBacktestSettings` | Sets zoneLock to null so the backtest sees every zone. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | compute | `buildZoneLockFromSelection`, `onApplyToChart`, `handleApplyToChart` | Builds the lock from the current analyzer filter and strategy and sends it to the chart. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `handleApplyZoneLockToChart`, `tradeMatchesZoneFilter` | Sends the lock to the chart as a settings patch and reuses the same match rule for the dashboard filter. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | use | `applyTradeLedger`, `tradeAllowedByZoneLock` | Re-checks the lock on recorded trades before listing them. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | use | `simulateFlagProTrades`, `tradeAllowedByZoneLock` | Pushes a trade to activeTrades only when the lock allows it. |
| `frontend/src/flagpro/engine/zoneLock.ts` | compute, define | `tradeMatchesZoneFilter`, `tradeAllowedByZoneLock`, `tradesToInspectForBox`, `normalizeZoneLock`, `buildZoneLockFromSelection` | Holds the match rule, the validation of stored locks and the lock builder. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | use | `tradesToInspectForBox` | Picks the trades to draw for a focused box and hides the trade dot for boxes the lock removes. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | use | `tradesToInspectForBox` | Picks the trade shown for a clicked box. |
| `frontend/src/flagpro/store/useFlagProStore.ts` | carry, use | `mergeLoadedSettings` | Validates the stored lock with normalizeZoneLock and persists it with the settings. |
| `frontend/src/flagpro/types.ts` | define | `ZoneLockSettings`, `ZoneFilterFields`, `DEFAULT_FLAGPRO_SETTINGS` | Defines the lock shape and its default null in settings. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show | `describeZoneLockFa`, `updateSettings` | Shows the lock card and a button that clears it. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | show | `describeZoneLockFa` | Turns a lock into Persian summary lines. |

## Inconsistencies

- `tradeLedgerScopeKey` (`engine/tradeLedger.ts`) does not list `zoneLock` as display-only, so applying or clearing a lock resets the trade ledger (entered trades recorded before are forgotten) although the lock only filters the list.
- `ZoneLockSettings.exitModel` is stored and shown but no trade filter reads it; the exit model of the chart is not changed by the lock (only `slMode` is sent along in `handleApplyZoneLockToChart`).
