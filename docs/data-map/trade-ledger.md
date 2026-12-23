# trade-ledger — دفتر معامله‌های واردشده (باکس‌های فریزشده)

- Meaning: The trade ledger records every trade the first time it is seen and keeps it (entry, SL, targets, node name stay as they were; only the outcome follows price), because the pipeline rebuilds all nodes and trades on each candle. When the node of a recorded trade disappears the ledger keeps a frozen copy of the box (`isFrozenTradeBox`, id `frozen_<key>`) beside the trade.
- Detect: `trade_?ledger|frozen`

## Flow

- `useFlagProChartMount` owns one ledger per chart in `tradeLedgerRef` (`createTradeLedger`), memory only, never persisted.
- After each pipeline run it calls `applyTradeLedger` with `tradeLedgerScopeKey(symbol, chartTf, settings, isReplay)`; a changed scope key or market time moving backward clears the ledger. No recording while the replay cut point is being picked.
- The key has two parts split by `LEDGER_LOCK_PART_SEPARATOR`: the trade scope (all settings except the display-only list, `zoneLockApplyMode`, `zoneLock` and `slMode`) and the lock part (`zoneLock`, `slMode`, which the dashboard sends together when it applies a lock). With `zoneLockApplyMode` `'reset'` any change clears the ledger; with `'keep'` a change of the lock part only keeps it (M-06). The mode itself is not in the key.
- Each entry stores `lockBlocked` (the lock in force at first recording did not allow it). Listing: `'reset'` = active and allowed by the current lock; `'keep'` = active and not `lockBlocked`, so trades recorded before a lock stay and a setup the lock blocked stays out after the lock is removed.
- When the engine now uses another stop for a recorded open trade (SL mode changed in `'keep'` mode), `withFreshOutcome` takes the outcome from the fresh `slModes` track whose stop equals the recorded one, so the trade keeps the stop it entered with.
- Entries are keyed by `tf|side|entryTimeMs|entryPrice`; a fresh trade updates only the outcome (`withFreshOutcome`), a missing one is advanced by `advanceEnteredTrade` on 1m candles.
- If the node is gone and unbroken inside the window, `applyTradeLedger` adds a frozen `FlagBoxItem` to `boxes` and `visibleBoxes` and sets `nodeRemovedAtMs` on the trade; closed trades drop the frozen box but stay in the stats.
- It returns a snapshot with `trades` (active entries that pass the zone lock), `allEvaluatedTrades` (all entries) and recomputed stats.
- `flagProCanvasLayer` dims frozen boxes and labels them with a scissors mark; the chart HUD in `useFlagProChartMount` explains the frozen node on focus and hover.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/patternLab/spreadExperiment.ts` | use | `compareSpread` | Replays fixed stop and exit ownership on the eligible discovery slice before comparing spread scenarios. |
| `frontend/src/flagpro/dashboard/patternLab/research.ts` | use | `research` | Runs time-sliced discovery, frozen model replay and out-of-sample risk accounting. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | compute, define | `TradeLedger`, `createTradeLedger`, `tradeLedgerScopeKey`, `LEDGER_LOCK_PART_SEPARATOR`, `applyTradeLedger`, `LedgerEntry`, `lockBlocked`, `ownStopOutcome`, `frozenBoxes` | Defines the ledger, records trades and builds the frozen boxes; keeps or clears it on a zone-lock / SL change by `zoneLockApplyMode`; stats are recomputed with `summarizeTradeStats` (closed trades only). |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | show | `isFrozenTradeBox` | Dims frozen boxes and prefixes their label. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | carry, show | `tradeLedgerRef`, `applyTradeLedger`, `tradeLedgerScopeKey`, `FlagProChartHud` | Owns the ledger, applies it to every snapshot and explains frozen nodes in the HUD. |
| `frontend/src/flagpro/types.ts` | define | `isFrozenTradeBox`, `FlagBoxItem`, `zoneLockApplyMode` | Declares the frozen flag, removedAtMs and nodeRemovedAtMs fields, and the setting that decides whether a zone-lock change clears the ledger. |
| `frontend/src/flagpro/dashboard/patternLab/basket.ts` | use | `basket` | Pattern Lab (evaluateFrozenRules, ExecuteFrozenRulesResult, FrozenRuleEntry) |
| `frontend/src/flagpro/dashboard/patternLab/execute.ts` | use | `FrozenRuleEntry` | Pattern Lab (FrozenRuleEntry, ExecuteFrozenRulesResult, evaluateFrozenRules) |
| `frontend/src/flagpro/dashboard/patternLab/finalEvaluation.ts` | use | `VaultTradeInput` | Pattern Lab (FrozenBasketVersion) |
| `frontend/src/flagpro/dashboard/patternLab/forward.ts` | use | `forward` | Pattern Lab (frozenAtMs) |
| `frontend/src/flagpro/dashboard/patternLab/freeze.ts` | use | `freeze` | Pattern Lab (FrozenBasketVersion, frozenAtMs) |
| `frontend/src/flagpro/dashboard/patternLab/train.ts` | use | `train` | Pattern Lab (onRegistryFrozen) |
| `frontend/src/flagpro/dashboard/patternLab/trialRegistry.ts` | use | `SearchStageCounts` | Pattern Lab (frozenExecutionKeys, frozenHypotheses, frozenSet) |
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | use | `PatternLabWorkspace` | Pattern Lab (frozenAtMs, frozen) |
| `frontend/src/flagpro/dashboard/runAnalyticsApi.ts` | carry | `evaluatePatternLabVaultRemote`, `frozenAtMs` | Sends frozen timestamp metadata to the server PatternLab vault endpoint. |
| `frontend/src/flagpro/server/runResearchJobsServer.ts` | carry | `computePatternLabVault`, `frozenAtMs` | Forwards frozen timestamp metadata into `freezeBasketVersion` on the sidecar. |
