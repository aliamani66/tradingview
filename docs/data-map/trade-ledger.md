# trade-ledger — دفتر معامله‌های واردشده (باکس‌های فریزشده)

- Meaning: The trade ledger records every trade the first time it is seen and keeps it (entry, SL, targets, node name stay as they were; only the outcome follows price), because the pipeline rebuilds all nodes and trades on each candle. When the node of a recorded trade disappears the ledger keeps a frozen copy of the box (`isFrozenTradeBox`, id `frozen_<key>`) beside the trade.
- Detect: `trade_?ledger|frozen`

## Flow

- `useFlagProChartMount` owns one ledger per chart in `tradeLedgerRef` (`createTradeLedger`), memory only, never persisted.
- After each pipeline run it calls `applyTradeLedger` with `tradeLedgerScopeKey(symbol, chartTf, settings, isReplay)`; a changed scope key or market time moving backward clears the ledger. No recording while the replay cut point is being picked.
- Entries are keyed by `tf|side|entryTimeMs|entryPrice`; a fresh trade updates only the outcome (`withFreshOutcome`), a missing one is advanced by `advanceEnteredTrade` on 1m candles.
- If the node is gone and unbroken inside the window, `applyTradeLedger` adds a frozen `FlagBoxItem` to `boxes` and `visibleBoxes` and sets `nodeRemovedAtMs` on the trade; closed trades drop the frozen box but stay in the stats.
- It returns a snapshot with `trades` (active entries that pass the zone lock), `allEvaluatedTrades` (all entries) and recomputed stats.
- `flagProCanvasLayer` dims frozen boxes and labels them with a scissors mark; the chart HUD in `useFlagProChartMount` explains the frozen node on focus and hover.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/engine/tradeLedger.ts` | compute, define | `TradeLedger`, `createTradeLedger`, `tradeLedgerScopeKey`, `applyTradeLedger`, `LedgerEntry`, `frozenBoxes` | Defines the ledger, records trades and builds the frozen boxes and recomputed stats. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | show | `isFrozenTradeBox` | Dims frozen boxes and prefixes their label. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | carry, show | `tradeLedgerRef`, `applyTradeLedger`, `tradeLedgerScopeKey`, `FlagProChartHud` | Owns the ledger, applies it to every snapshot and explains frozen nodes in the HUD. |
| `frontend/src/flagpro/types.ts` | define | `isFrozenTradeBox`, `FlagBoxItem` | Declares the frozen flag, removedAtMs and nodeRemovedAtMs fields. |

## Inconsistencies

- `applyTradeLedger` computes wins, losses and netR with its own rule (`scaleOutAvgR > 0 || realizedR > 0` is a win, otherwise loss) while the dashboard classifies by net money with a breakeven class (`classifyOutcome` in `dashboard/analyticsEngine.ts`); the code comment says it is the same rule.
- `tradeLedgerScopeKey` builds the key from all settings except the display-only list, so `zoneLock` is part of it: applying or clearing a zone lock changes the key and clears the ledger, which forgets trades that had already entered.
