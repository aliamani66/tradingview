# node-boxes — دادهٔ گره‌ها / ناحیه‌ها (باکس‌ها)

- Meaning: A node (box) is one `FlagBoxItem`: the price zone between two zigzag pivots on one timeframe, with its time span, roles (Origin, LS, RS, Swap, DP, Mouth), links, names and mitigation state. The pipeline detects boxes per timeframe and then mutates the same objects stage by stage.
- Detect: `flag_?box_?item|flag_?boxes`

## Flow

- `runFlagProPipeline` (`engine/pipeline.ts`) calls `detectTimeframeFlagBoxes` per timeframe, which creates the raw `FlagBoxItem` objects from zigzag pivots.
- `applyForwardExtensionAndSwaps` extends boxes to the right until mitigated and tags swaps; `flagNamingEngine` sets Origin, LS and RS roles; `edgeBreakEngine` sets `dpLinks`; `mouthEngine` sets `mouthLinks`; `reactionEngine` promotes reaction boxes.
- `chainEngine` and `flagNamingEngine` then build identity, `nodeTypeKey`, `displayLabel` and the passport on each box (see node-type-key).
- `selectSmartVisibleBoxes` picks `visibleBoxes`; `simulateFlagProTrades` simulates one trade per box and sets `hasTradeEntered`.
- Result is `FlagProComputedSnapshot.boxes` and `.visibleBoxes`; `applyTradeLedger` appends frozen copies of removed nodes (`isFrozenTradeBox`).
- Chart: `useFlagProChartMount` stores the snapshot in the pane payload, `flagProCanvasLayer` draws the boxes using `resolveBoxDrawExtent` and records hit rects for hover and click.
- Backtest: `TimelineRecorder.observe` reads boxes at each step and stores clones (no passport) inside `NodeInterval`.
- Boxes are never persisted; they are recomputed on every candle.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/backtest/nodeTimeline.ts` | use, carry | `TimelineRecorder`, `NodeInterval`, `nodeKeyOf`, `signatureOf`, `cloneBoxWithoutPassport` | Reads boxes each backtest step and stores a clone of each node per interval. |
| `frontend/src/flagpro/backtest/tradePass.ts` | compute | `buildCausalPassportForTrade`, `simulateTimelineTrades`, `FlagBoxItem` | Builds a causal `allComputedBoxes` pool at `entryTimeMs` from interval boxes to restore each backtest trade's passport. |
| `frontend/src/flagpro/engine/boxDetector.ts` | compute | `detectTimeframeFlagBoxes` | Creates the raw boxes (id, tf, pivot times, price edges, direction) from zigzag pivots. |
| `frontend/src/flagpro/engine/boxExtension.ts` | compute, use | `applyForwardExtensionAndSwaps`, `getEffectiveBoxBullish` | Extends box end time until mitigation and sets swap flags and tags; also resolves effective polarity. |
| `frontend/src/flagpro/engine/chainEngine.ts` | compute | `refreshBoxIdentitiesWithSwapGen`, `buildBoxPassportsAndChains`, `resolveBestSwapAncestors` | Rebuilds box identity and names with the swap generation and builds passports and chains. |
| `frontend/src/flagpro/engine/edgeBreakEngine.ts` | compute, use | `computeEdgeBreakEvents`, `assignDpLinks` | Reads parent boxes to find edge breaks and sets dpLinks on the child boxes. |
| `frontend/src/flagpro/engine/engulfEngine.ts` | compute, use | `detectEngulfEventsAndTagBoxes`, `FlagBoxItem` | Detects ENG and Pure ENG sweep-and-return events on mitigated M5+ non-swap boxes and marks consumed/created boxes. |
| `frontend/src/flagpro/engine/entryContextEngine.ts` | use | `computeEntryMarketContext`, `FlagBoxItem` | Filters causal live `FlagBoxItem[]` at `entryTimeMs` to find the nearest opposing wall and prior HTF launch box. |
| `frontend/src/flagpro/engine/flagNamingEngine.ts` | compute | `processOriginAndLSBoxes`, `processRSLinesAndTags`, `finalizeBoxLabelsAndStyles`, `doesBoxPassRoleFilter` | Sets Origin, LS and RS roles and tags, final labels and passesRoleFilter on boxes. |
| `frontend/src/flagpro/engine/mouthEngine.ts` | compute | `assignMouthLinks` | Sets mouthLinks and renames mouth nodes. |
| `frontend/src/flagpro/engine/nodeIdentity.ts` | use | `resolveTradeDirection`, `buildNodeIdentity` | Reads box role flags to decide trade direction and build the node identity. |
| `frontend/src/flagpro/engine/nodeKey.ts` | use | `stableBoxKey` | Builds a stable key from timeframe and pivot bar opens so a node keeps one key across recomputes. |
| `frontend/src/flagpro/engine/nodeExplanation.ts` | compute, use | `explanationBoxesForSnapshot`, `resolveExplanationNodes` | Keeps referenced background boxes outside trading candidates and resolves real box and pivot targets for the explanation panel. |
| `frontend/src/flagpro/engine/pipeline.ts` | compute, carry | `runFlagProPipeline`, `activeBoxes`, `backgroundBoxes` | Runs the whole box pipeline and returns the snapshot with boxes and visibleBoxes. |
| `frontend/src/flagpro/engine/reactionEngine.ts` | compute, use | `resolveIndepPivotSourceNodes`, `detectBoxStructuralReactions`, `getReactionRoleWeight` | Finds and promotes reaction and source nodes and marks reactions on boxes. |
| `frontend/src/flagpro/engine/rtpEngine.ts` | compute, use | `detectRtpLinksAndTagBoxes`, `FlagBoxItem` | Detects Return to Pivot (RTP) links on confirmed M5+ boxes using the immediately preceding same-TF pivot and populates `box.rtpLink` and snapshot `rtpLines`. |
| `frontend/src/flagpro/engine/scaleHierarchyEngine.ts` | compute, use | `buildBoxScaleHierarchy`, `FlagBoxItem` | Builds nested Scale 1/2/3 hierarchies and discovers inner reaction nodes inside W1..M15 parent boxes. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | use | `simulateSingleNodeTrade`, `resolveSimulationRoleTag` | Reads one box to simulate its trade. |
| `frontend/src/flagpro/engine/smartProximityEngine.ts` | use | `selectSmartVisibleBoxes`, `getRolePriorityScore` | Ranks boxes by proximity and role to choose visibleBoxes. |
| `frontend/src/flagpro/engine/swapMatcher.ts` | use | `findBestSwapCandidateIndex`, `FlagBoxItem` | Matches the best opposite-direction Swap candidate within ±2 TF steps for each broken box. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | use | `matchesSubChainMotif`, `FlagBoxItem` | Matches structural sub-chain motifs against live chart `FlagBoxItem` properties (`identity`, `passport`, `mouthLinks`, `dpLinks`). |
| `frontend/src/flagpro/engine/tradeLedger.ts` | compute, carry | `applyTradeLedger`, `LedgerEntry` | Keeps the last seen box of each entered trade and adds frozen copies when the node disappears. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | compute, use | `simulateFlagProTrades` | Simulates one trade per box and sets hasTradeEntered on the box. |
| `frontend/src/flagpro/engine/zoneLock.ts` | use | `FlagBoxItem`, `boxAllowedByZoneLock` | Evaluates whether a `FlagBoxItem` matches an active zone lock rule so locked boxes bypass visibility filters. |
| `frontend/src/flagpro/overlay/boxDrawExtent.ts` | use | `resolveBoxDrawExtent` | Decides how far right a box is drawn. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | show | `RenderedBoxHitRect`, `getFlagProHitBoxAtPoint` | Draws boxes on the canvas and keeps hit rectangles per pane. |
| `frontend/src/flagpro/overlay/useFlagProChartMount.tsx` | show, carry | `FlagProChartHud` | Passes the snapshot to the canvas layer and shows the hover and focus HUD for a box. |
| `frontend/src/flagpro/store/useFlagProStore.ts` | carry | `HoveredFlagBoxState` | Holds the hovered box in the store. |
| `frontend/src/flagpro/types.ts` | define | `FlagBoxItem`, `FlagProComputedSnapshot` | Defines the box shape and the snapshot lists boxes and visibleBoxes. |
| `frontend/src/flagpro/ui/ZoneLockRulesCard.tsx` | carry, use | `ZoneLockRulesCard`, `FlagBoxItem` | Passes live chart `FlagBoxItem[]` into `collectAvailableBoxChoices` for the rule zone picker. |
| `frontend/src/flagpro/ui/zoneLockSummary.ts` | use | `collectAvailableBoxChoices`, `FlagBoxItem` | Collects available box choices from `FlagBoxItem[]` and simulated trades for rule editing. |

## Inconsistencies

- `getEffectiveBoxBullish` (`engine/boxExtension.ts`) repeats the priority logic of `resolveTradeDirection` (`engine/nodeIdentity.ts`) with a different settings default (missing settings means every role enabled); the two can drift if one is edited.
