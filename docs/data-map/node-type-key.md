# node-type-key — کلید نوع گره (گروه‌بندی داشبورد)

- Meaning: The node type key is a text name of a node type with every reference timeframe, for example `M5 Origin(H4) BU`; it is the grouping key of dashboard tables, filters and the optimizer. It is built by `formatNodeName(identity, {showRefTf: true})` and stored on the box as `nodeTypeKey`, then copied to each trade.
- Detect: `node_?type_?key|node_?group_?key|role_?family`

## Flow

- `chainEngine` (`refreshBoxIdentitiesWithSwapGen`, `buildBoxPassportsAndChains`), `flagNamingEngine` (`finalizeBoxLabelsAndStyles`) and `mouthEngine` (`assignMouthLinks`) set `box.nodeTypeKey` from `buildNodeIdentity` plus `formatNodeName` with showRefTf true.
- FTR base nodes are skipped by those three (no `nodeTypeKey` set).
- `simulateSingleNodeTrade` copies it to `SimulatedTradeSetup.nodeTypeKey` (fallback `box.displayLabel`); backtest `tradePass` copies it from `NodeInterval.nodeTypeKey`, which `TimelineRecorder` took from the box or built with the same call.
- Backtest runs store it in the run records; `normalizeStoredTrade` in `dataSource` reads it back without a fallback.
- `nodeTypeKeyOf` (fallback `tfTag | conciseRole`) is the single reader; `nodeGroupKeyOf` and `roleFamilyOf` derive group keys (modes `exact`, `pure_genus`, `scale_genus`, `role_family`, `tf_role_family`).
- Used by node type table, loss-intel leaderboard, analyzer zone selection, zone lock and `isQualifiedGoldenKing` (allowed kings list).
- Shown in the node type table, trade journal and trade inspection label.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | show | `nodeTypeKey` | Groups filtered discovery opportunities by node type and direction before research starts. |
| `frontend/src/flagpro/dashboard/patternLab/research.ts` | use | `research` | Runs time-sliced discovery, frozen model replay and out-of-sample risk accounting. |
| `frontend/src/flagpro/backtest/nodeTimeline.ts` | compute, carry | `signatureOf`, `NodeInterval`, `TimelineRecorder` | Uses box.nodeTypeKey or builds it with formatNodeName showRefTf true; it is part of the interval signature. |
| `frontend/src/flagpro/backtest/tradePass.ts` | carry | `nodeTypeKey` | Copies the interval nodeTypeKey onto each backtest trade. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | use | `nodeTypeKeyOf` | Groups evaluated trades into pattern buckets by the key. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `NodeGroupingMode` | Stores the grouping mode (`exact` / `role_family` / `tf_role_family`) in the validation-lab config and fixed market filter. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | use | `scanAllModelsTruthMatrix`, `buildForensicDiagnostics`, `runFullTruthAudit`, `nodeGroupKeyOf`, `nodeTypeKeyOf` | Groups trades by `exact` (`nodeTypeKeyOf`) and `tf_role_family` (`nodeGroupKeyOf`) in the 36-model scan, permutation check, and re-entry diagnostics. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | use | `discoverContextualSetups`, `nodeGroupKeyOf`, `nodeTypeKeyOf` | Scans both `exact` (`nodeTypeKeyOf`) and `tf_role_family` (`nodeGroupKeyOf`) zone groupings for contextual trader recipes. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | use | `NodeGroupingMode` | Grouping select feeding the validation-lab config and fixed market filter. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use | `nodeTypeKeyOf`, `nodeGroupKeyOf`, `analyzeBacktestRun` | Uses the key as the zone id in the optimizer and report; grouping defaults to tf_role_family. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | use, show | `nodeGroupKeyOf`, `grouping` | Lets the user pick zones by key or group key and counts zones. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | show | `onInspectTrade`, `nodeTypeKey` | Displays `row.setup.nodeTypeKey` in the busy loading overlay while preparing a trade inspection on chart. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `nodeName` | Shows and sorts the journal node column by nodeTypeKey. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry | `normalizeStoredTrade` | Copies nodeTypeKey from a stored backtest record without a fallback. |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show | `EquityCurveCanvas` | Displays nodeName or nodeTypeKey (fallback conciseRole) in the hover tooltip. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, define, use | `nodeTypeKeyOf`, `nodeGroupKeyOf`, `roleFamilyOf`, `NodeGroupingMode` | Defines the key reader, group keys and role family and builds the node type table from them. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | use, show | `grouping`, `NodeGroupingMode` | Switches grouping mode (default tf_role_family) and shows rows by key. |
| `frontend/src/flagpro/engine/chainEngine.ts` | compute | `refreshBoxIdentitiesWithSwapGen`, `buildBoxPassportsAndChains` | Sets box.nodeTypeKey from identity with the real swap generation. |
| `frontend/src/flagpro/engine/entryContextEngine.ts` | use | `computeEntryMarketContext`, `nodeTypeKey` | Reads `nodeTypeKey` of opposing walls and HTF launch boxes into `opposingWallRole` and `launchedFromHtfRole`. |
| `frontend/src/flagpro/engine/flagNamingEngine.ts` | compute | `finalizeBoxLabelsAndStyles` | Sets box.nodeTypeKey from identity in final labelling. |
| `frontend/src/flagpro/engine/mouthEngine.ts` | compute | `assignMouthLinks`, `assignMouthReactionBoxes` | Rebuilds nodeTypeKey for mouth and mouth-reaction nodes. |
| `frontend/src/flagpro/engine/pipeline.ts` | compute | `runFlagProPipeline` | Rebuilds identity and nodeTypeKey after MouthRx, RTP, and ENG tagging before labelsOnly exit. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | carry, use | `simulateSingleNodeTrade` | Copies the key to the trade (fallback displayLabel) and passes it to isQualifiedGoldenKing. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | use | `mineRecurringSubChains`, `nodeTypeKeyOf`, `nodeGroupKeyOf`, `baseRoleFamily` | Groups setups by both exact `nodeTypeKeyOf` and `tf_role_family` (`nodeGroupKeyOf`) before mining recurring parent/ancestry sub-chains. |
| `frontend/src/flagpro/engine/tradeFilters.ts` | use | `isQualifiedGoldenKing` | Matches nodeTypeKey exactly against the custom allowed kings list. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | show | `buildFlagProTradesCsv` | Writes the key into the trades CSV. |
| `frontend/src/flagpro/engine/zoneLock.ts` | use | `tradeMatchesZoneFilter`, `tradeAllowedByZoneLock` | Matches selectedZoneKeys against the exact key or the group key. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | show | `label` | Uses nodeName, then nodeTypeKey, then roleTag as the inspection label. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | show | `FlagProChartHud` | Shows nodeName or nodeTypeKey in the replay toast. |
| `frontend/src/flagpro/types.ts` | define | `FlagBoxItem`, `SimulatedTradeSetup` | Declares the optional nodeTypeKey on box and trade. |
| `frontend/src/flagpro/ui/ZoneLockRulesCard.tsx` | use, show | `ZoneLockRulesCard`, `role_family`, `tf_role_family` | Selects exact vs `role_family` vs `tf_role_family` grouping when picking node keys in a rule. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | use | `collectAvailableBoxChoices`, `nodeGroupKeyOf`, `nodeTypeKeyOf`, `roleFamilyFromParts`, `nodeTypeKey` | Derives selectable zone group keys from boxes and setups for the sidebar rule editor. |
| `frontend/src/flagpro/dashboard/reactionTable.ts` | use | `buildReactionTable` | Groups closed setups by `nodeTypeKey` to compute per-type reaction rates. |
| `frontend/src/flagpro/dashboard/patternLab/source.ts` | use | `buildLabSource`, `nodeTypeKey` | Flags rows lacking `nodeTypeKey` inside the Pattern Lab source quality audit. |
| `frontend/src/flagpro/dashboard/patternLab/combinations.ts` | use | `generateContextCandidates`, `combineBaseRules`, `exactNodeTypeKey` | Excludes inherent side/TF axes when expanding an `exactNodeTypeKey` rule. |
| `frontend/src/flagpro/dashboard/patternLab/rolePatterns.ts` | carry | `enumerateRoles`, `nodeTypeKey`, `exactNodeTypeKey` | Emits exact `nodeTypeKey` as a local baseline rule alongside shared role patterns. |
| `frontend/src/flagpro/dashboard/patternLab/searchBudget.ts` | use | `buildSearchUniverse`, `exactNodeTypeKey` | Caps exact `nodeTypeKey` rules at `maxExact = 4` inside Group 1 quota. |
| `frontend/src/flagpro/engine/patternEligibility.ts` | use | `extractNodeRoles`, `isDuplicateOpportunityConflict`, `nodeTypeKey` | Parses fallback roles (excluding brackets) and flags conflicting duplicate keys. |
| `frontend/src/flagpro/engine/patternFeatures.ts` | carry | `toPatternFacts`, `nodeTypeKey` | Copies `nodeTypeKey` into frozen `PatternFacts` for exact-name baseline matching. |
| `frontend/src/flagpro/engine/patternRule.ts` | define, use | `PatternRuleV1`, `matchesPattern`, `exactNodeTypeKey`, `nodeTypeKey`, `missing_node_type_key` | Matches exact `nodeTypeKey` rules with `unknown` on missing key and marks scope `local`. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use | `screenMonthlyZonesAndChains`, `nodeGroupKeyOf`, `tf_role_family`, `resolveCoreRoleOfTarget` | Groups 80% discovery buckets by `core_role` (anti-fragmentation via `selfCoreRole`), `tf_role_family`, or `exact`. |
| `frontend/src/flagpro/dashboard/DashboardMonthlyScreenerTab.tsx` | show, carry | `DashboardMonthlyScreenerTab`, `tf_role_family` | Provides grouping selector (`core_role`, `tf_role_family`, `exact`) for the 80% monthly screener. |

## Inconsistencies

- `nodeTypeKeyOf` (`dashboard/nodeTypeTable.ts`) falls back to `tfTag | conciseRole`, but `simulateSingleNodeTrade` (`engine/singleNodeSim.ts`) falls back to `box.displayLabel`, `signatureOf` and `TimelineRecorder.observe` (`backtest/nodeTimeline.ts`) fall back to `formatNodeName(identity, {showRefTf: true})`, and `isQualifiedGoldenKing` gets `box.nodeTypeKey || box.displayLabel`; displayLabel depends on showOriginSourceTag and labelFormat, so the same node can get different keys.
- `normalizeStoredTrade` (`dashboard/dataSource.ts`) keeps `nodeTypeKey` undefined when a stored record lacks it, while `simulateSingleNodeTrade` always sets it.
- `roleFamilyOf` (`dashboard/nodeTypeTable.ts`) uses `identity.roles` joined by "/" when identity exists (can give "LS/Origin"), but otherwise guesses from substrings of the key and returns only the first match (Origin, DP, Mouth, Swap, RS, LS), so the same node can land in different groups.
- Default grouping differs: `analyzeBacktestRun` (`dashboard/backtestAnalyzer.ts`) and `NodeTypeTableView` use `tf_role_family`; `BacktestAnalyzerView` starts at `activeFilter?.grouping ?? 'exact'` and the auto run in `FlagProDashboardApp` applies `exact`.
| `frontend/src/flagpro/dashboard/patternLab/familySplit.ts` | use | `FamilySplitResult` | Pattern Lab (allowedNodeTypeKeys, excludedNodeTypeKeys, novelNodeTypeKeys) |
| `frontend/src/flagpro/dashboard/patternLab/train.ts` | use | `train` | Pattern Lab (allowedNodeTypeKeys, nodeTypeKey, excludedNodeTypeKeys) |
| `frontend/src/flagpro/dashboard/patternLab/formatPatternRuleFa.ts` | show | `formatPatternRuleFa` | Display the exact node type in a Persian rule description. |
| `frontend/src/flagpro/dashboard/journalExportUtils.ts` | use | `journalSortValue`, `nodeTypeKey` | Sorts journal rows by `nodeTypeKey` with name/role fallback. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | use | `applyLockedZoneScope`, `nodeGroupKeyOf` | Filters stored-run setups by locked zone scope key on the analytics sidecar. |
| `frontend/src/flagpro/engine/nodeIdentity.ts` | compute | `resolveCachedNodeIdentity`, `formatPureGenusKey`, `formatScaleGenusKey` | Caches immutable `identity`, `nodeTypeKey` (`formatNodeName` with `showRefTf: true`), and `displayLabel` templates for role naming, plus pure/scale genus formatters. |
