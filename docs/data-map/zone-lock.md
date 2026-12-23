# zone-lock â€” Ù‚ÙÙ„ Ù†Ø§Ø­ÛŒÙ‡

- Meaning: The zone lock (`ZoneLockSettings`) is a saved trade filter for the live chart: allowed timeframes, UTC entry hours, side, selected zone keys, grouping mode, plus `exitModel`, `appliedAtMs` and `sourceLabel` that are only stored and shown. When set, the chart lists only trades that match it. The separate top-level setting `zoneLockApplyMode` (M-06) decides what applying, changing or removing the lock does to trades that already entered: `'reset'` (default, Â«Ù¾Ø§Ú© Ú©Ø±Ø¯Ù† Ù‚Ø¨Ù„ÛŒâ€ŒÙ‡Ø§Â») clears them and the current lock decides every listed trade; `'keep'` (Â«Ù†Ú¯Ù‡ Ø¯Ø§Ø´ØªÙ† Ù‚Ø¨Ù„ÛŒâ€ŒÙ‡Ø§Â») keeps them, and the lock in force when a trade was first recorded decides it, so the lock applies to new trades only.
- Detect: `zone_?lock`

## Flow

- The user picks the filter in `BacktestAnalyzerView`; `buildZoneLockFromSelection` makes the lock (null when no timeframe or no hour is ticked) and `onApplyToChart` hands it to `FlagProDashboardApp.handleApplyZoneLockToChart`.
- The dashboard sends `apply_settings_to_chart` with `settingsPatch.zoneLock` over the sync bus; `useFlagProChartMount` merges it into `FlagProSettings.zoneLock` via the store.
- The store saves all settings in localStorage key `pro_charts_flagpro_settings_v3`; `mergeLoadedSettings` runs `normalizeZoneLock` on load, so malformed values become null, and `normalizeZoneLockApplyMode`, so a missing or unknown mode becomes `'reset'`. `applyExternalSettingsPatch` drops `zoneLockApplyMode` from any patch, so the dashboard cannot change the mode.
- `resolveTradeExecutionSpec` (first-match-wins over `rules[]`, shared with dashboard `computePortfolioSimulation`) resolves both box filtering and per-rule `slMode`/`exitModel`; `collectZoneLockRequiredTfs` ensures `mtfDataManager.ts`, `pipeline.ts`, and `smartProximityEngine.ts` load/promote/display locked timeframes (such as `1m`) even when `showBoxes` is false, while `tradeAllowedByZoneLock` / `applyTradeLedger` apply `'reset'` vs `'keep'` rules.
- `tradeLedgerScopeKey` puts `zoneLock`, `slMode`, and `exitModel` in the separate lock part of the key; a change there clears the ledger only in `'reset'` mode (see `trade-ledger.md`).
- `tradesToInspectForBox` is used by the canvas layer and the hover and click logic to pick the trades of a box (active, else evaluated ones the lock allows).
- `FlagProSidebarPanel` shows the two mode buttons inside the trade simulator / zone-lock section (right above `ZoneLockRulesCard`), ZoneLock override notices, global SL/Exit selectors, and `ZoneLockRulesCard` (create/edit/reorder rules with per-rule SL & Exit); `buildBacktestSettings` forces the lock to null and the mode to `'reset'` for backtests.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | use | `PatternLabWorkspace` | Exports the frozen rules and replay statistics in a separate scenario. |
| `frontend/src/flagpro/backtest/runSettings.ts` | compute | `buildBacktestSettings` | Sets zoneLock to null so the backtest sees every zone, and zoneLockApplyMode to 'reset'. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | use | `computePortfolioSimulation`, `resolveTradeExecutionSpec`, `DashboardMoneyConfig`, `zoneFilter` | Evaluates each dashboard trade under its matching `zoneFilter` rule `slMode`/`exitModel` when `usePerRuleModels` is enabled. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use | `unifyBasketWithBestModels`, `tradeMatchesZoneFilter` | Merges multi-rule basket rules via `tradeMatchesZoneFilter` into one unified rule and picks the highest-profit `(slMode, exitModel)` pair. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `tradeMatchesZoneFilter`, `ZoneFilterFields` | Applies selected-zone plus TF/hour/side filters to test-slice trades. |
| `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx` | use | `DashboardTruthScanTab`, `tradeMatchesZoneFilter` | Filters `pool` with `tradeMatchesZoneFilter` for previewing contextual setup matches on the chart. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | compute | `buildZoneLockFromSelection`, `onApplyToChart`, `handleApplyToChart` | Builds the unified ordered basket / zone lock from selected optimizer strategies and sends it to the chart. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `DashboardHeaderKpis`, `SL_MODE_SHORT_LABELS_FA` | Displays the active single-rule SL/Exit execution badge or multi-rule basket override status in the dashboard header bar. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show | `DashboardMonitoringTabs`, `SL_MODE_SHORT_LABELS_FA` | Displays matched rule, SL, and Exit pills and rule filters in the dashboard journal using shared zone-lock summary labels. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `handleApplyZoneLockToChart`, `tradeMatchesZoneFilter` | Persists and syncs the unified strategy basket to the chart via settings patches and filters active dashboard setups consistently. |
| `frontend/src/flagpro/engine/mtfDataManager.ts` | use | `getRequiredTimeframes`, `loadMtfCandleBundle`, `collectZoneLockRequiredTfs` | Includes locked timeframes (e.g. `1m`, `D1->1D`, `W1->1W`) in required MTF candles even when `showBoxes` is false. |
| `frontend/src/flagpro/engine/pipeline.ts` | use | `runFlagProPipeline`, `collectZoneLockRequiredTfs` | Computes and promotes boxes of timeframes required by active `zoneLock` rules. |
| `frontend/src/flagpro/engine/smartProximityEngine.ts` | use | `selectSmartVisibleBoxes`, `boxAllowedByZoneLock` | Promotes locked boxes in smart selection/proximity pools even when role filters or box display filters would hide them. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | use | `applyTradeLedger`, `tradeAllowedByZoneLock`, `tradeLedgerScopeKey`, `LEDGER_LOCK_PART_SEPARATOR`, `lockBlocked` | Keeps `zoneLock`, `slMode`, and `exitModel` in the lock part of the ledger key; in 'reset' re-checks current lock, in 'keep' re-evaluates maintained unlocked trades on exitModel change. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | use | `simulateFlagProTrades`, `resolveTradeExecutionSpec`, `boxAllowedByZoneLock`, `collectZoneLockRequiredTfs` | Resolves per-rule `slMode`/`exitModel` execution onto cloned `activeTrades` and unlocks macro/locked-TF simulation when allowed by `zoneLock`. |
| `frontend/src/flagpro/engine/zoneLock.ts` | compute, define | `tradeMatchesZoneFilter`, `tradeAllowedByZoneLock`, `tradesToInspectForBox`, `resolveTradeExecutionSpec`, `collectZoneLockRequiredTfs`, `normalizeZoneLock`, `normalizeZoneLockApplyMode`, `buildZoneLockFromSelection` | Holds the match rule, first-match-wins execution resolver, required TF collector, validation, and lock builder. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | use | `tradesToInspectForBox`, `resolveTradeExecutionSpec` | Picks and evaluates fallback trades for focused boxes cleanly without mutating `allEvaluatedTrades`. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | use | `tradesToInspectForBox` | Picks the trade shown for a clicked box and hydrates synced zoneLock/settings patches on mount/focus/storage. |
| `frontend/src/flagpro/store/useFlagProStore.ts` | carry, use | `mergeLoadedSettings`, `applyExternalSettingsPatch`, `hydratePendingExternalSettingsPatch` | Validates stored locks and modes, persists them, ignores dashboard applyMode overrides, and drains durable pending patches. |
| `frontend/src/flagpro/types.ts` | define | `ZoneLockSettings`, `ZoneFilterFields`, `ZoneFilterRule`, `SubChainMotifSpec`, `requiredMotif`, `ZoneLockApplyMode`, `zoneLockApplyMode`, `DEFAULT_FLAGPRO_SETTINGS` | Defines the lock, optional `requiredMotif` sub-chain constraints, and rule shapes (including optional per-rule `slMode`/`exitModel`/`profileKeys`) and apply mode. |
| `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` | show | `ZONE_LOCK_APPLY_MODE_LABELS_FA`, `SL_MODE_SHORT_LABELS_FA`, `updateSettings` | Shows the apply-mode buttons, global SL/Exit selectors, ZoneLock override notice, and `ZoneLockRulesCard`. |
| `frontend/src/flagpro/ui/ZoneLockRulesCard.tsx` | show, use | `ZoneLockRulesCard`, `ZoneLockSettings`, `ZoneLockApplyMode`, `extractZoneLockRules`, `moveZoneLockRule` | Renders interactive per-rule ZoneLock creation, editing (SL/Exit included), reordering (first-match-wins priority), and removal. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | show, use | `describeZoneLockFa`, `buildZoneLockSummaryModel`, `moveZoneLockRule`, `ZONE_LOCK_APPLY_MODE_LABELS_FA` | Turns a lock and its ordered rules into Persian summaries and provides rule upsert/remove/reorder helpers. |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show, carry | `DashboardMonthlyScreenerTab`, `zoneLockSummary`, `SL_MODE_SHORT_LABELS_FA` | Displays short Persian SL labels from `zoneLockSummary` and emits prioritized `ZoneFilterRule[]` for live ZoneLock execution. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | use | `prepareRunContext`, `tradeMatchesZoneFilter` | Applies zone/basket filter rules identically to stored runs on the Node analytics sidecar. |

## Inconsistencies

None currently tracked in this topic; live chart and dashboard use the same first-match-wins rule matching, per-rule SL mode, and exit model evaluation via `resolveTradeExecutionSpec` and `evaluateTradeWithExitModel`.
| `frontend/src/flagpro/server/runResearchJobsServer.ts` | use | `ResearchJobManager`, `tradeMatchesZoneFilter` | Computes `matchedTradeIds` for server-side contextual discovery setups. |
