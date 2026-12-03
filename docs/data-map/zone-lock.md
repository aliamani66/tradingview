# zone-lock — قفل ناحیه

- Meaning: The zone lock (`ZoneLockSettings`) is a saved trade filter for the live chart: allowed timeframes, UTC entry hours, side, selected zone keys, grouping mode, plus `exitModel`, `appliedAtMs` and `sourceLabel` that are only stored and shown. When set, the chart lists only trades that match it. The separate top-level setting `zoneLockApplyMode` (M-06) decides what applying, changing or removing the lock does to trades that already entered: `'reset'` (default, «پاک کردن قبلی‌ها») clears them and the current lock decides every listed trade; `'keep'` («نگه داشتن قبلی‌ها») keeps them, and the lock in force when a trade was first recorded decides it, so the lock applies to new trades only.
- Detect: `zone_?lock`

## Flow

- The user picks the filter in `BacktestAnalyzerView`; `buildZoneLockFromSelection` makes the lock (null when no timeframe or no hour is ticked) and `onApplyToChart` hands it to `FlagProDashboardApp.handleApplyZoneLockToChart`.
- The dashboard sends `apply_settings_to_chart` with `settingsPatch.zoneLock` over the sync bus; `useFlagProChartMount` merges it into `FlagProSettings.zoneLock` via the store.
- The store saves all settings in localStorage key `pro_charts_flagpro_settings_v3`; `mergeLoadedSettings` runs `normalizeZoneLock` on load, so malformed values become null, and `normalizeZoneLockApplyMode`, so a missing or unknown mode becomes `'reset'`. `applyExternalSettingsPatch` drops `zoneLockApplyMode` from any patch, so the dashboard cannot change the mode.
- `tradeAllowedByZoneLock` (one rule, shared with the dashboard filter through `tradeMatchesZoneFilter`) is applied in `simulateFlagProTrades` to the fresh trades and in `applyTradeLedger` to decide which recorded trades are listed: in `'reset'` mode against the current lock, in `'keep'` mode once, when the trade is first recorded (`lockBlocked`).
- `tradeLedgerScopeKey` puts `zoneLock` and `slMode` (sent with the lock) in a separate lock part of the key; a change there clears the ledger only in `'reset'` mode (see `trade-ledger.md`).
- `tradesToInspectForBox` is used by the canvas layer and the hover and click logic to pick the trades of a box (active, else evaluated ones the lock allows).
- `FlagProSidebarPanel` shows the two mode buttons in its fixed top strip (always), the lock card with `describeZoneLockFa(lock, mode)` and clears the lock with `updateSettings({ zoneLock: null })`; `buildBacktestSettings` forces the lock to null and the mode to `'reset'` for backtests.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/backtest/runSettings.ts` | compute | `buildBacktestSettings` | Sets zoneLock to null so the backtest sees every zone, and zoneLockApplyMode to 'reset'. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | compute | `buildZoneLockFromSelection`, `onApplyToChart`, `handleApplyToChart` | Builds the lock from the current analyzer filter and strategy and sends it to the chart. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `handleApplyZoneLockToChart`, `tradeMatchesZoneFilter` | Sends the lock to the chart as a settings patch and reuses the same match rule for the dashboard filter. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | use | `applyTradeLedger`, `tradeAllowedByZoneLock`, `tradeLedgerScopeKey`, `LEDGER_LOCK_PART_SEPARATOR`, `lockBlocked` | Keeps the lock (and slMode) in a separate part of the ledger key; in 'reset' mode re-checks the current lock on recorded trades, in 'keep' mode uses the lock in force when each trade was first recorded. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | use | `simulateFlagProTrades`, `tradeAllowedByZoneLock` | Pushes a trade to activeTrades only when the lock allows it. |
| `frontend/src/flagpro/engine/zoneLock.ts` | compute, define | `tradeMatchesZoneFilter`, `tradeAllowedByZoneLock`, `tradesToInspectForBox`, `normalizeZoneLock`, `normalizeZoneLockApplyMode`, `buildZoneLockFromSelection` | Holds the match rule, the validation of stored locks and of the apply mode, and the lock builder. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | use | `tradesToInspectForBox` | Picks the trades to draw for a focused box and hides the trade dot for boxes the lock removes. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | use | `tradesToInspectForBox` | Picks the trade shown for a clicked box. |
| `frontend/src/flagpro/store/useFlagProStore.ts` | carry, use | `mergeLoadedSettings`, `applyExternalSettingsPatch` | Validates the stored lock with normalizeZoneLock and the mode with normalizeZoneLockApplyMode, persists both, and ignores a mode sent in a dashboard patch. |
| `frontend/src/flagpro/types.ts` | define | `ZoneLockSettings`, `ZoneFilterFields`, `ZoneLockApplyMode`, `zoneLockApplyMode`, `DEFAULT_FLAGPRO_SETTINGS` | Defines the lock shape (default null) and the apply mode setting (default 'reset'). |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show | `ZONE_LOCK_APPLY_MODE_LABELS_FA`, `describeZoneLockFa`, `updateSettings` | Shows the two apply-mode buttons in the top strip, the lock card with the mode, and a button that clears the lock. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | show | `describeZoneLockFa`, `ZONE_LOCK_APPLY_MODE_LABELS_FA` | Turns a lock into Persian summary lines, the apply mode last; holds the two mode labels. |

## Inconsistencies

- `ZoneLockSettings.exitModel` is stored and shown but no trade filter reads it; the exit model of the chart is not changed by the lock (only `slMode` is sent along in `handleApplyZoneLockToChart`).
