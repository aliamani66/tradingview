# tp-levels — سطوح تی‌پی

- Meaning: The six take-profit levels of a trade: TP1..TP6 at 1R, 2R, 3R, 4R, 6R, 10R from entry (`TP_R_MULTIPLIERS`, `TP_COUNT` = 6), price = entry +/- risk x multiple. `hitTP` is the highest level touched (0..6); `tpLevelToR(level)` converts a level to its R; scale-out weights are equal `1/6` tranches (`0.01` lot per TP at `0.06` standard lot, max `+4.33R`).
- Detect: `tp_?levels?|tp_?count|tp_?(r_?)?multipl|tp_?hits?|tps_?hit`

## Flow

- `types.ts` defines `TP_R_MULTIPLIERS`, `TP_COUNT`, `SCALE_OUT_WEIGHTS`, `tpLevelToR` and `computeScaleOutAvgR`.
- `singleNodeSim.simulateSlTrack` walks the candles after entry, sets `hitTP`, per-level time (`tpTimes`) and moves the trailing stop; `simulateSingleModeLifecycle` builds the three tracks (fixed, scale_out, be_only); `simulateSingleNodeTrade` writes `tp1..tp6` prices and `tp1TimeMs..tp6TimeMs` into the setup.
- Dashboard reads `hitTP` per SL mode and exit model in `resolveEffectiveRForExitModel`; node-type table counts `tp1Hits..tp6Hits`; journal and tables use `tpLevelToR(rawHitTP)` as the fallback for MFE in R.
- `overlay/inspectTrade.ts` recomputes the TP prices of the inspected SL mode from `TP_R_MULTIPLIERS`.
- Not matched by the Detect line because they write the multiples as plain numbers: `engine/tradeSimulator.ts` (CSV export) and `dashboard/dataSource.ts` (default tp prices) — see Inconsistencies.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BottomTradingDock.tsx` | unrelated | — | bulkSlTpCount is the number of SL/TP rows in the manual-trading bulk editor, not a FlagPro TP level. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | use | `resolveEffectiveRForExitModel`, `computePortfolioSimulation`, `tpLevelToR` | Uses `resolveEffectiveRForExitModel` and `tpLevelToR(rawHitTP)` as MFE fallback when per-trade `mfeR` is missing. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | use | `buildForensicDiagnostics`, `tpLevelToR` | Uses `tpLevelToR(rawHit)` as MFE fallback when `mfeR` is missing in forensic MFE giveback counts. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use | `extractTopStrategies`, `TP_COUNT` | Optimizer closed-state rule: scale-out is closed when scaleHit reaches TP_COUNT. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `DashboardMonitoringTabs`, `tpLevelToR` | Journal MFE column falls back to tpLevelToR of the highest TP hit. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, use | `buildNodeTypeTable`, `tpLevelToR` | Counts tp1Hits..tp6Hits from the raw hitTP of the chosen SL mode and uses tpLevelToR as MFE fallback. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | define, use | `TP_COUNT`, `TP_R_MULTIPLIERS`, `getActiveTpConfigForExitModel`, `activeTpLevels` | Resolves active TP levels (`[1..6]`, `[1, runnerLevel]`, `[targetLevel]`) and computes TP prices for `evaluateTradeWithExitModel`. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | compute | `simulateSlTrack`, `simulateSingleModeLifecycle`, `TP_COUNT`, `tpLevelToR` | Detects TP touches, trailing stop moves per level, standardR at TP6 and the Win label from tpLevelToR. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | show | `getActiveTpConfigForExitModel`, `activeTpLevels` | Draws only the active TP lines on the canvas for live/inspected trades while `buildInspectOverlay` keeps all 8 lines. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | compute, show | `buildInspectOverlay`, `TP_R_MULTIPLIERS` | Rebuilds TP prices as entry +/- risk x multiple for the SL mode being inspected and draws them. |
| `frontend/src/flagpro/types.ts` | define, compute | `TP_R_MULTIPLIERS`, `TP_COUNT`, `SCALE_OUT_WEIGHTS`, `tpLevelToR`, `computeScaleOutAvgR` | Single source of the TP R multiples, level count, weights and the scale-out R formula. |

## Inconsistencies

- The multipliers are not always read from `TP_R_MULTIPLIERS`: `dashboard/dataSource.ts` `normalizeStoredTrade` hard-codes tp1..tp4 as 1R..4R and never fills tp5 / tp6, and `engine/tradeSimulator.ts` (CSV export) hard-codes 6 and 10 for the tp5 / tp6 fallback; changing the table in `types.ts` will not change these.
- `engine/exitModelEvaluator.ts` `FIXED_EXIT_CONFIGS` (targetLevel and targetR) and `PARTIAL_EXIT_CONFIGS` (runnerLevel and runnerR) repeat the level-to-R pairs (5 -> 6R, 6 -> 10R) as literals instead of calling `tpLevelToR`.
| `frontend/src/flagpro/dashboard/journalExportUtils.ts` | use | `journalSortValue`, `tpLevelToR` | Falls back to `tpLevelToR` when sorting journal rows by MFE/TP. |
