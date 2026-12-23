# reaction-rate — احتمال واکنش گره (رسیدن به 1R قبل از استاپ)

- Meaning: For each feature value (node type, timeframe, roles, direction, mother-node alignment `passport.mtfAlignment`, swap generation, anchor pivot `passport.anchorIp`, session/hour, node size buckets, wait time to entry) the share of closed trades whose **fixed** track of the chosen stop-loss mode hit TP1 (+1R) before the stop, i.e. `slModes[slMode].hitTP >= 1`. Open trades (`slModes[slMode].isClosed === false`) are excluded from the denominator. Baseline is ≈ 50% (reaching 1R before the stop is near 50% even for random entry, slightly less with spread). Each row also shows the same % and count inside the last 30% of the run's time span (`splitAtMs = minTimeMs + 0.7 × (maxTimeMs − minTimeMs)`, times from `entryTimeMs`). Buckets with fewer than `REACTION_LOW_SAMPLE_MIN` (10) samples are marked, never removed (owner decision).
- Detect: `buildReactionTable|reactionSlMode|REACTION_LOW_SAMPLE_MIN|DashboardReactionTab`

## Flow

- `buildReactionTable` (`dashboard/reactionTable.ts`) is a pure function: input = list of `SimulatedTradeSetup` + `StopLossMode`; output = per feature value: samples, reactions, reaction %, distance from the overall baseline %, and the same % / count in the last 30% of the time span. Feature buckets reuse the chains-tab keys (alignment, swap generation, anchor TF).
- The dashboard tab: `FlagProDashboardApp` computes the table with `buildReactionTable` on `tablePoolTrades` (same pool as the other tables, raw or active-filter) under the tab-local `reactionSlMode` state (default `fixed_pips`) and passes it to `DashboardReactionTab`.
- `DashboardReactionTab` shows one card per feature with the sample count next to every %, a ⚠️ marker on low-sample buckets, a 50%-baseline reminder line and the 4 stop-type switch buttons.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/reactionTable.ts` | define, compute | `buildReactionTable`, `ReactionRow`, `ReactionTableResult`, `REACTION_LOW_SAMPLE_MIN` | Pure function; reads reaction from `slModes[slMode].hitTP >= 1` (fixed track), excludes open trades, splits the time span 70/30, sorts values by distance from the mean. |
| `frontend/src/flagpro/dashboard/DashboardReactionTab.tsx` | show | `DashboardReactionTab`, `SL_MODE_LABELS` | Renders the per-feature tables, the low-sample ⚠️ marker, the baseline reminder and the stop-type switch. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | carry, use | `reactionTable`, `reactionSlMode`, `DashboardReactionTab` | Holds the tab-local stop-type state, computes the table on the dashboard trade pool, renders the `reaction` tab. |

## Known differences

- Reaction here is judged on the **fixed** track of the chosen stop mode only (`hitTP >= 1`); it ignores exit models and the other two tracks on purpose — this table measures the node, not the exit strategy (plan W-01).
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | use | `computeRunTab`, `buildReactionTable`, `reactionSlMode` | Serves reaction table computations for stored runs from the Node sidecar. |
| `frontend/src/flagpro/dashboard/runAnalyticsApi.ts` | carry | `RunTabClientRequest`, `RunTabResponse`, `reactionSlMode` | Carries reaction SL mode and server reaction table results. |
