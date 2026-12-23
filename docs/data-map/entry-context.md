# entry-context — زمینهٔ لحظهٔ ورود و فضای باز تا مانع روبرو

- Meaning: Strictly causal (Zero Look-Ahead) market context computed at `entryTimeMs` from closed candles (`timestamp + barMs <= entryTimeMs`) and boxes already confirmed and unbroken at `entryTimeMs`: nearest opposing live wall distance (`wallDistPrice`, `roomPips`, `roomR`, `roomBucket`), live `H1`/`M15` swing trend & alignment (`h1Trend`, `m15Trend`, `trendAlignment`), 3-bar approach speed (`approachSpeed`), and 48h prior HTF launch origin (`launchedFromHtfTf`, `launchedFromHtfRole`).
- Detect: `entry_?market_?context|entry_?context|room_?to_?wall|opposing_?wall`

## Flow

- `computeEntryMarketContext` (`engine/entryContextEngine.ts`) computes `EntryMarketContext`; `resolveRoomRForSlMode` rescales `wallDistPrice` against any stop-loss mode's `riskPrice`.
- `types.ts` defines `EntryMarketContext` and attaches `entryContext?: EntryMarketContext` to `SimulatedTradeSetup`.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/engine/entryContextEngine.ts` | compute, show | `computeEntryMarketContext`, `resolveRoomRForSlMode`, `formatEntryContextSummaryFa`, `classifyRoomBucket` | Causal calculation of opposing wall distance/R, live H1/M15 trend alignment, approach speed, HTF launch origin, and SL-rescaled Persian summary formatter. |
| `frontend/src/flagpro/backtest/tradePass.ts` | compute, carry | `simulateTimelineTrades`, `computeEntryMarketContext`, `entryContext` | Computes causal `entryContext` at `entryTimeMs` from the timeline's alive boxes and `m1` candles onto each `BacktestTrade`. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | compute, show | `simulateFlagProTrades`, `buildFlagProTradesCsv`, `computeEntryMarketContext`, `entryContext` | Computes causal `entryContext` on chart/replay setups and exports the 12 context columns to CSV. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry | `normalizeStoredTrade`, `entryContext` | Preserves `entryContext` when loading stored backtest trades from SQLite. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | use, show | `buildJournalCsvRows`, `buildDashboardJournalCsv`, `filterJournalRows` | Re-exports journal CSV builders and delegates journal filtering to `journalExportUtils.ts`. |
| `frontend/src/flagpro/dashboard/journalExportUtils.ts` | use, show | `buildJournalCsvRows`, `buildDashboardJournalCsv`, `filterJournalRows`, `resolveRoomRForSlMode`, `formatEntryContextSummaryFa`, `opposingWallTf`, `opposingWallRole` | Shared journal CSV/filter helpers for browser dashboard and Node analytics sidecar. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show | `formatEntryContextSummaryFa`, `journalCtxFa` | Displays `🧭 زمینهٔ ورود` per trade row inside the dashboard Trade Journal table. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | show | `formatEntryContextSummaryFa`, `hoverCtxFa`, `focusCtxFa`, `inspectCtxFa` | Displays `entryContext` summary inside chart hover cards, focus banners, and journal inspection banners. |
| `frontend/src/flagpro/dashboard/reactionTable.ts` | use | `FEATURES`, `roomToWall`, `entryContext` | Buckets reaction rates across room-to-wall, live H1/M15 trend, HTF launch origin, and approach speed. |
| `frontend/src/flagpro/engine/zoneLock.ts` | use, carry | `singleRuleMatchesTrade`, `sanitizeContextFilters`, `minRoomToWallR`, `entryContext` | Enforces and normalizes entry-context filter fields (`minRoomToWallR`, `trendFilter`, `requireLaunchedFromHtf`, `forbidSharpSpike`) on trades/rules without hiding chart boxes. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | show | `describeContextFiltersFa`, `minRoomToWallR` | Formats active entry-context filter tags into Persian summaries on sidebar rule cards. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | use | `discoverContextualSetups`, `minRoomToWallR`, `missing_entry_context`, `entryContext` | Scans entry-context filters across zones/SL/exit models to discover H1/H2-consistent trader recipes and build ready `ZoneFilterRule` objects. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | use | `ruleSpecificityScore`, `minRoomToWallR`, `trendFilter`, `requireLaunchedFromHtf`, `forbidSharpSpike` | Scores optional entry-context constraint fields when ordering rules in `upsertRuleSortedBySpecificity`. |
| `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx` | show | `discoveryRes`, `missing_entry_context` | Displays discovered contextual setups, `missing_entry_context` notice, chart preview (`👁️`), and one-click add-to-basket action in the standalone truth-scan tab. |
| `frontend/src/flagpro/dashboard/regimeValidationEngine.ts` | use, define | `analyzeMarketRegimePerformance`, `hasEntryContext`, `entryContext` | Consumes `entryContext.h1Trend` and `entryContext.trendAlignment` to bucket closed OOS trades across trend/range direction and wave-alignment regimes. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | show | `hasEntryContext` | Shows an explanatory warning badge on the Market Regimes pillar when `regimes.hasEntryContext` is false. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `runCpcvSplitShard`, `minRoomToWallR` | Checks whether a benchmark rule carries `minRoomToWallR` (or other entry-context gates) before using the fast pre-bucketed OOS benchmark path. |
| `frontend/src/flagpro/dashboard/validation.worker.ts` | carry | `slimTradesForPostOosWire`, `entryContext` | Preserves `setup.entryContext` on slim OOS trade wire payloads sent to the Market Regimes worker (`pillar_regimes`). |
| `frontend/src/flagpro/types.ts` | define | `EntryMarketContext`, `SimulatedTradeSetup`, `RoomToWallBucket` | Declares `EntryMarketContext` and `SimulatedTradeSetup.entryContext`. |
| `frontend/src/flagpro/dashboard/patternLab/source.ts` | use | `buildLabSource`, `entryContext` | Counts missing `entryContext` rows inside the allowed span and disables context-dependent patterns when absent. |
| `frontend/src/flagpro/engine/patternFeatures.ts` | use, carry | `toPatternFacts`, `entryContext`, `hasEntryContext`, `opposingWallTf` | Projects entry-time context into frozen outcome-free `PatternFacts`, distinguishing absent wall from missing context. |
| `frontend/src/flagpro/engine/patternRule.ts` | use | `matchesPattern`, `hasEntryContext` | Checks context predicates against `PatternFacts` and returns `unknown` when context is missing. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use | `generateCandidatesForBucket`, `evaluateCandidateOnTrack`, `resolveRoomRForSlMode`, `minRoomToWallR`, `entryContext`, `hasEntryContext` | Generates causal `entryContext` candidates (`minRoomToWallR`, `launchedFromHtf`, `trendAlignment`) and rescales `roomR` per SL mode. |
