# node-type-key — کلید نوع گره (گروه‌بندی داشبورد)

- Meaning: The node type key is a text name of a node type with every reference timeframe, for example `M5 Origin(H4) BU`; it is the grouping key of dashboard tables, filters and the optimizer. It is built by `formatNodeName(identity, {showRefTf: true})` and stored on the box as `nodeTypeKey`, then copied to each trade.
- Detect: `node_?type_?key|node_?group_?key|role_?family`

## Flow

- `chainEngine` (`refreshBoxIdentitiesWithSwapGen`, `buildBoxPassportsAndChains`), `flagNamingEngine` (`finalizeBoxLabelsAndStyles`) and `mouthEngine` (`assignMouthLinks`) set `box.nodeTypeKey` from `buildNodeIdentity` plus `formatNodeName` with showRefTf true.
- FTR base nodes are skipped by those three (no `nodeTypeKey` set).
- `simulateSingleNodeTrade` copies it to `SimulatedTradeSetup.nodeTypeKey` (fallback `box.displayLabel`); backtest `tradePass` copies it from `NodeInterval.nodeTypeKey`, which `TimelineRecorder` took from the box or built with the same call.
- Backtest runs store it in the run records; `normalizeStoredTrade` in `dataSource` reads it back without a fallback.
- `nodeTypeKeyOf` (fallback `tfTag | conciseRole`) is the single reader; `nodeGroupKeyOf` and `roleFamilyOf` derive group keys (modes `exact`, `role_family`, `tf_role_family`).
- Used by node type table, loss-intel leaderboard, analyzer zone selection, zone lock and `isQualifiedGoldenKing` (allowed kings list).
- Shown in the node type table, trade journal and trade inspection label.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/backtest/nodeTimeline.ts` | compute, carry | `signatureOf`, `NodeInterval`, `TimelineRecorder` | Uses box.nodeTypeKey or builds it with formatNodeName showRefTf true; it is part of the interval signature. |
| `frontend/src/flagpro/backtest/tradePass.ts` | carry | `nodeTypeKey` | Copies the interval nodeTypeKey onto each backtest trade. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | use | `nodeTypeKeyOf` | Groups evaluated trades into pattern buckets by the key. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `NodeGroupingMode` | Stores the grouping mode (`exact` / `role_family` / `tf_role_family`) in the validation-lab config and fixed market filter. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | use | `NodeGroupingMode` | Grouping select feeding the validation-lab config and fixed market filter. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use | `nodeTypeKeyOf`, `nodeGroupKeyOf`, `analyzeBacktestRun` | Uses the key as the zone id in the optimizer and report; grouping defaults to tf_role_family. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | use, show | `nodeTypeKeyOf`, `nodeGroupKeyOf`, `grouping` | Lets the user pick zones by key or group key and counts zones. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `nodeName` | Shows and sorts the journal node column by nodeTypeKey. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry | `normalizeStoredTrade` | Copies nodeTypeKey from a stored backtest record without a fallback. |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show | `EquityCurveCanvas` | Displays nodeName or nodeTypeKey (fallback conciseRole) in the hover tooltip. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute, define, use | `nodeTypeKeyOf`, `nodeGroupKeyOf`, `roleFamilyOf`, `NodeGroupingMode` | Defines the key reader, group keys and role family and builds the node type table from them. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | use, show | `grouping`, `NodeGroupingMode` | Switches grouping mode (default tf_role_family) and shows rows by key. |
| `frontend/src/flagpro/engine/chainEngine.ts` | compute | `refreshBoxIdentitiesWithSwapGen`, `buildBoxPassportsAndChains` | Sets box.nodeTypeKey from identity with the real swap generation. |
| `frontend/src/flagpro/engine/flagNamingEngine.ts` | compute | `finalizeBoxLabelsAndStyles` | Sets box.nodeTypeKey from identity in final labelling. |
| `frontend/src/flagpro/engine/mouthEngine.ts` | compute | `assignMouthLinks` | Rebuilds nodeTypeKey for mouth nodes with the mouth role. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | carry, use | `simulateSingleNodeTrade` | Copies the key to the trade (fallback displayLabel) and passes it to isQualifiedGoldenKing. |
| `frontend/src/flagpro/engine/tradeFilters.ts` | use | `isQualifiedGoldenKing` | Matches nodeTypeKey exactly against the custom allowed kings list. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | show | `buildFlagProTradesCsv` | Writes the key into the trades CSV. |
| `frontend/src/flagpro/engine/zoneLock.ts` | use | `tradeMatchesZoneFilter`, `tradeAllowedByZoneLock` | Matches selectedZoneKeys against the exact key or the group key. |
| `frontend/src/flagpro/overlay/inspectTrade.ts` | show | `label` | Uses nodeName, then nodeTypeKey, then roleTag as the inspection label. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | show | `FlagProChartHud` | Shows nodeName or nodeTypeKey in the replay toast. |
| `frontend/src/flagpro/types.ts` | define | `FlagBoxItem`, `SimulatedTradeSetup` | Declares the optional nodeTypeKey on box and trade. |
| `frontend/src/flagpro/ui/ZoneLockRulesCard.tsx` | use, show | `ZoneLockRulesCard`, `role_family`, `tf_role_family` | Selects exact vs `role_family` vs `tf_role_family` grouping when picking node keys in a rule. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | use | `collectAvailableBoxChoices`, `nodeGroupKeyOf`, `nodeTypeKeyOf`, `roleFamilyFromParts`, `nodeTypeKey` | Derives selectable zone group keys from boxes and setups for the sidebar rule editor. |
| `frontend/src/flagpro/dashboard/reactionTable.ts` | use | `buildReactionTable` | Groups closed setups by `nodeTypeKey` to compute per-type reaction rates. |

## Inconsistencies

- `nodeTypeKeyOf` (`dashboard/nodeTypeTable.ts`) falls back to `tfTag | conciseRole`, but `simulateSingleNodeTrade` (`engine/singleNodeSim.ts`) falls back to `box.displayLabel`, `signatureOf` and `TimelineRecorder.observe` (`backtest/nodeTimeline.ts`) fall back to `formatNodeName(identity, {showRefTf: true})`, and `isQualifiedGoldenKing` gets `box.nodeTypeKey || box.displayLabel`; displayLabel depends on showOriginSourceTag and labelFormat, so the same node can get different keys.
- `normalizeStoredTrade` (`dashboard/dataSource.ts`) keeps `nodeTypeKey` undefined when a stored record lacks it, while `simulateSingleNodeTrade` always sets it.
- `roleFamilyOf` (`dashboard/nodeTypeTable.ts`) uses `identity.roles` joined by "/" when identity exists (can give "LS/Origin"), but otherwise guesses from substrings of the key and returns only the first match (Origin, DP, Mouth, Swap, RS, LS), so the same node can land in different groups.
- Default grouping differs: `analyzeBacktestRun` (`dashboard/backtestAnalyzer.ts`) and `NodeTypeTableView` use `tf_role_family`; `BacktestAnalyzerView` starts at `activeFilter?.grouping ?? 'exact'` and the auto run in `FlagProDashboardApp` applies `exact`.
