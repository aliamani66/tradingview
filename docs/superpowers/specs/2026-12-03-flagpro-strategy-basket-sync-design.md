# Design Spec: Strategy Basket Full-Dashboard Sync & Per-Rule FlagPro Indicator Execution

Date: 2026-12-03
Status: Ready for User Approval (Builder-Reviewed)
Branch Context: Built on existing FlagPro workspace (`ZoneFilterRule` / `zoneLock` / `BacktestAnalyzerView`)

## 1. Problem Statement & Goals

Users select multiple top strategies in the Optimizer (`BacktestAnalyzerView`) and add them with `+ افزودن` into the Selection Basket (`سبد انتخاب`), then apply that basket to both:
1. **Equity Curve & Full Dashboard** (Equity, Header KPIs, Trade Journal, Week-by-Week Report, Kings/Node-Types/Mouth-DP tables, Loss Intelligence, Chains, Scale-out/SL-Battle/Timeframes optimization tabs, CSV export, and Saved Scenarios).
2. **The FlagPro Indicator on the Chart** (MTF data loading, box detection & visibility, trade simulation, `tradeLedger`, per-rule SL/Exit model execution, target/exit overlays, hover HUD, inspector, and sidebar stats).

Today, five structural gaps break parity between what the user adds to the basket and what runs in the dashboard and on the chart:
1. **Per-rule `slMode` and `exitModel` are dropped:** `ZoneFilterRule` only stores TF/hour/side/zone/grouping; `buildRuleFromProfile`, `mergeProfile`, and `normalizeZoneRule` omit `slMode` and `exitModel`. Portfolio simulation and the indicator fall back to a single global `slMode` / `exitModel`.
2. **`profileSelectionKey` collision:** `profileSelectionKey` omits `selectedZoneKeys`, causing distinct strategies (different `zoneTier` / zones) to collide and disable `+ افزودن`. Also `rulesSig` omits per-rule `slMode` / `exitModel`.
3. **Ephemeral basket state & Live-mode `chart_filtered` trap:** Basket state lives locally inside `BacktestAnalyzerView`, so switching dashboard tabs unmounts it and wipes basket state. In Live mode (`!isRunSource`), `scopeMode` defaults to `'chart_filtered'` (`snapshot.trades`), so applying a new basket filters already-locked chart trades and silently drops zones outside the chart's prior `zoneLock`. Meanwhile, the live auto-smart `useEffect` can overwrite user selections on snapshot updates.
4. **Incomplete dashboard propagation:** `tablesUseActiveFilter` defaults to `false` (leaving `kings` / `nodeTypeTable` / `MouthDpTableView` unfiltered), `loss_intel` mixes filtered `kpis` with unfiltered `kingsRows`, `nodeTypeTable` evaluates one single `opts.slMode`, the Trade Journal lacks `D1`/`W1` TF filter values and per-rule SL/Exit columns/resolved SL price, CSV export uses raw setups, and `handleSaveCurrentScenario` / `onApplyScenario` omit active basket/lock state.
5. **Indicator disconnects (`FlagPro` engine, ledger, UI & sync):**
   - TFs with `showBoxes: false` (e.g. `1m`, `1h`) are skipped by `mtfDataManager.ts` (including `fineTfs` discovery), `pipeline.ts` (`activeBoxes`), `smartProximityEngine.ts`, and `tradeSimulator.ts`.
   - Legacy sidebar filters (`passesRoleFilter`, `tradeMacroTFs`, `boxDisplayFilter`, `rejectedByChartFilter` checkboxes such as `filterNightHours` or `onlyTradeKings`) hide or reject boxes/trades belonging to active `zoneLock` rules.
   - `tradeLedger.ts` rebuilds `snapshot.trades` from raw `allEvaluatedTrades` without applying per-rule `(slMode, exitModel)`, omits `'exitModel'` from `LOCK_PART_SETTINGS`, and keeps stale outcomes on `'keep'` mode edits.
   - The Indicator lacks a global `exitModel` setting/dropdown; `flagProCanvasLayer.ts`, `useFlagProChartMount.tsx` hover HUD, `FlagProSidebarPanel.tsx`, and `tradeStatsSummary.ts` hardcode `TP6 (10R)` / `scaleOutAvgR` / `TPn (+nR)`.
   - `handleApplyZoneLockToChart` aborts early when `!await isChartTabOpen()`, preventing persisted `localStorage` delivery when the chart tab is closed.

## 2. Validated Behavioral Decisions

1. **Per-Rule `slMode` & `exitModel` Independence (Decision 1A):** Every rule in the basket retains and executes its own `slMode` and `exitModel` independently across Dashboard simulation, Ledger, and Chart Indicator. The Indicator also exposes a global `exitModel` field in `FlagProSettings` + sidebar (alongside `slMode`) used when unlocked or when a rule omits overrides.
2. **First-Match-Wins Single Execution Per Node (Decision 2A):** If a node/box matches multiple rules in the basket, **only the first matching rule** in ordered `rules[]` priority owns and executes that node. Each node is traded and counted **once** across Equity, Weekly, Journal, KPIs, Tables, Ledger, and Chart.
3. **Indicator Authority When `zoneLock` Is Active:** When `settings.zoneLock` is active, locked rules automatically load their required timeframes and override stale sidebar blockers (`showBoxes: false`, `tradeMacroTFs: false`, `passesRoleFilter`, `boxDisplayFilter`, `rejectedByChartFilter`) so every selected rule computes, renders, and trades on the chart (while keeping `allEvaluatedTrades` raw/unfiltered for Live Dashboard analysis).
4. **Full Dashboard Default Sync:** Applying or editing a basket automatically aligns all dashboard tabs (`tablesUseActiveFilter = true` by default while a basket/analyzer filter is active, keeping a manual toggle back to unfiltered market).

## 3. Architecture Overview (Approach 1: Shared Rule & Exit Evaluator)

Extract exit-model execution logic out of `dashboard/analyticsEngine.ts` into a pure shared module inside `flagpro/engine/` so **one single source of truth** governs:
- First-match-wins rule ownership in `rules[]` order,
- Resolving effective `(slMode, exitModel)`,
- Computing SL price/pips, `outcome` (`win | loss | be | open`), `rResult`, `exitReason`, `exitPrice`, `exitTimeMs`, and active TP level visibility.

Lift Analyzer + Basket state from `BacktestAnalyzerView` into `FlagProDashboardApp` so switching dashboard tabs never wipes or desyncs basket selections.

```
BacktestAnalyzerView (Selection UI + Reorder/Delete + Preview Sim)
        │ (+ افزودن / تغییر ترتیب / حذف / اعمال)
        ▼
FlagProDashboardApp (Lifted Basket State + Persisted Storage)
   ├──► Shared Engine (engine/zoneLock.ts + engine/exitModelEvaluator.ts)
   │       ├── findMatchingZoneLockRule / resolveTradeExecutionSpec
   │       └── evaluateTradeWithExitModel(setup, slMode, exitModel)
   │
   ├──► Dashboard Consumers (unified on resolved EvaluatedTrades)
   │       ├── computePortfolioSimulation ──► Equity Tab, Preview & Header KPIs
   │       ├── buildPeriodBreakdowns      ──► Weekly Report & Period Tabs
   │       ├── Journal & CSV Export       ──► Rule Badge, SL/Exit, Resolved SL, D1/W1
   │       ├── tablesUseActiveFilter=true ──► Kings, NodeTypes (per-rule SL/R), Mouth-DP, Loss Intel
   │       ├── buildChainAnalytics        ──► Chains Tab
   │       ├── Scaleout / SL-Battle / TFs ──► Optimization Tabs
   │       └── Saved Scenarios            ──► Stored in settingsPatch.{zoneLock,slMode,exitModel}
   │
   └──► FlagProSyncBus (BroadcastChannel + merged localStorage patch, no early abort)
           ▼
        FlagPro Chart Store, Engine & Ledger
           ├── Hydrate persisted patch on init/focus (persisted lastAppliedCmdTs)
           ├── Force-fetch & activate TFs required by zoneLock (mtfDataManager + pipeline)
           ├── Unlock visibility & bypass stale sidebar blockers (smartProximityEngine + tradeSimulator)
           ├── Keep allEvaluatedTrades raw; annotate shallow-cloned activeTrades & ledger entries
           └── Render rule-accurate SL/active-TP/exit/HUD/stats/rules card
```

## 4. Detailed Component Design

### 4.1 Type Extensions (`frontend/src/flagpro/types.ts`)
- `ZoneFilterRule`: add optional fields:
  - `slMode?: StopLossMode`
  - `exitModel?: ExitStrategyModel`
  - `profileKeys?: string[]` (canonical optimizer selection keys linked to this rule; preserved on merge/reorder)
- `FlagProSettings` & `DEFAULT_FLAGPRO_SETTINGS`:
  - Add `exitModel: ExitStrategyModel` (global Indicator exit model; defaults cleanly to `'scale_out_be'` — matching the current chart default `scaleOutAvgR` behavior — when unlocked).
- `SimulatedTradeSetup` (optional execution metadata populated ONLY on shallow-cloned active/ledger chart `trades`, never mutating raw `allEvaluatedTrades`):
  - `matchedRuleId?: string`
  - `matchedRuleLabel?: string`
  - `appliedSlMode?: StopLossMode`
  - `appliedExitModel?: ExitStrategyModel`

### 4.2 Basket Identity, Ordering & Lifted State (`BacktestAnalyzerView.tsx` & `FlagProDashboardApp.tsx`)
1. **Fix `profileSelectionKey(prof)` (`BacktestAnalyzerView.tsx`):**
   - `OptimizerProfile` does NOT have `grouping`, so compute key solely from existing `OptimizerProfile` fields including sorted `selectedZoneKeys`:
     `${prof.slMode}|${prof.exitModel}|${prof.sessionId}|${prof.side}|${prof.allowedTfs.join(',')}|${prof.selectedZoneKeys.slice().sort().join(',')}`.
   - Update `__tests__/analyzerSelection.test.ts` for the new key format and add non-collision tests when two profiles differ only in `selectedZoneKeys`.
2. **Preserve Per-Rule Metadata & Priority Order (`buildRuleFromProfile`, `mergeProfile`, `mergeRuleIntoBasket`, `rulesSig`):**
   - `buildRuleFromProfile` populates `{ slMode: prof.slMode, exitModel: prof.exitModel, profileKeys: [profileSelectionKey(prof)], ... }`.
   - `mergeRuleIntoBasket` merges two rules ONLY when `slMode`, `exitModel`, `allowedTfs`, `allowedHours`, `side`, and `grouping` all match (unioning `selectedZoneKeys` and `profileKeys`). Rules with different `slMode` or `exitModel` remain separate ordered entries.
   - Include `slMode`, `exitModel`, `profileKeys`, and rule order in `rulesSig` so any basket modification immediately triggers `onSyncFilter`.
   - Add move-up / move-down priority buttons + remove button per rule in both the Analyzer Basket and `ZoneLockRulesCard` so users explicitly control First-Match-Wins precedence.
   - Derive `mergedProfileKeys` directly from `basketRules.flatMap(r => r.profileKeys ?? [])` so deleting a rule cleanly re-enables `+ افزودن` on its Optimizer card.
3. **Lift State to `FlagProDashboardApp.tsx` & Precedence Control:**
   - Lift `basketRules`, `zoneSources`, `selectedStrategy`, `activeCategory`, `maxEqDdCapPct`, `rankSortBy`, and `basketOverrideMode` (`'per_rule' | 'global_override'`) to `FlagProDashboardApp` (persisted in `localStorage`).
   - Calling `applyProfile` / syncing basket defaults `basketOverrideMode` to `'per_rule'` (never accidentally flips to `'global_override'` when `applyProfile` syncs preview dropdowns). Changing global top-bar SL/Exit manually while a multi-rule basket is active switches to `'global_override'` with a 1-click button to return to `'per_rule'`.
   - Guard the auto-smart `useEffect` (`rawPool.length`) so live snapshot updates never overwrite an existing user basket (`basketRules.length > 0`) or paused state.
4. **Eliminate Live-Mode `chart_filtered` Trap (`FlagProDashboardApp.tsx`):**
   - When `analyzerFilter` (or `basketRules.length > 0`) is active, resolve `activeSetups` against **`rawPool`** (`snapshot.allEvaluatedTrades` in Live mode, full run setups in Backtest Run mode) instead of stale `snapshot.trades`. Only use `snapshot.trades` when `scopeMode === 'chart_filtered'` and no `analyzerFilter` is active.

### 4.3 Shared Rule Matcher & Exit Evaluator (`engine/zoneLock.ts` & `[NEW] engine/exitModelEvaluator.ts`)
1. **First-Match-Wins Rule Matcher & Contracts (`engine/zoneLock.ts`):**
   - Preserve exact existing TF casing (`FlagProTimeframe`: `'1m'`, `'5m'`, `'15m'`, `'1h'`, `'4h'`, `'1D'`, `'1W'`) and preserve the existing `zoneLock.test.ts` invariant that `allowedTfs: []` is invalid/matches zero (`normalizeZoneRule` / `buildZoneLockFromSelection` reject empty `allowedTfs`; Analyzer `"همه تایم‌ها"` explicitly populates eligible TF tags).
   - Update `normalizeZoneRule` to preserve and validate `slMode`, `exitModel`, and `profileKeys`.
   - `[NEW] findMatchingZoneLockRule(trade, filter): ZoneFilterRule | null`: iterates `filter.rules` in order (`0 .. n-1`) and returns the first matching rule; if `rules` is omitted/empty, evaluates top-level flat `ZoneFilterFields` as a single rule (still enforcing `allowedTfs.length > 0`).
   - `tradeAllowedByZoneLock(trade, filter)` delegates directly to `findMatchingZoneLockRule(trade, filter) !== null`.
   - `[NEW] resolveTradeExecutionSpec(trade, filter, fallbackSlMode, fallbackExitModel, overrideGlobal?)`:
     - If `filter` is active: finds `rule = findMatchingZoneLockRule(trade, filter)`. If `!rule`, returns `null` (trade excluded).
     - Otherwise resolves `{ matchedRule: rule, slMode: overrideGlobal ? fallbackSlMode : (rule?.slMode ?? fallbackSlMode), exitModel: overrideGlobal ? fallbackExitModel : (rule?.exitModel ?? filter?.exitModel ?? fallbackExitModel) }`.
   - `[NEW] collectZoneLockRequiredTfs(filter): FlagProTimeframe[]`: returns unique mapped uppercase `FlagProTimeframe` entries (`'D1' -> '1D'`, `'W1' -> '1W'`, etc.) across all explicit `allowedTfs` in `filter` / `filter.rules`.
2. **Pure Shared Exit Evaluator (`[NEW] engine/exitModelEvaluator.ts`):**
   - Extract `EXIT_STRATEGY_MODELS` metadata + per-trade SL/exit evaluation (`resolveEffectiveRForExitModel`, target R limits, outcome/exitReason/exitPrice resolution) from `dashboard/analyticsEngine.ts` into `engine/exitModelEvaluator.ts`, and re-export from `analyticsEngine.ts` to keep existing dashboard callers and data-map contracts intact.
   - Export `[NEW] evaluateTradeWithExitModel(setup, slMode, exitModel)`:
     - Reads `setup.slModes?.[slMode]` (falling back gracefully to base `setup` fields on legacy data missing `slModes`).
     - Reconstructs `exitPrice` cleanly for `fixed`, `scaleOut`, and `beOnly` tracks using `entryPrice`, `slPrice`, `tp1..tp6` (or `entryPrice +/- risk * TP_R_MULTIPLIERS` when `tp5`/`tp6` are omitted on normalized legacy trades from `dataSource.ts`), `hitTP`, `beOnlyHitTP`, `isClosed`, and `exitTimeMs`.
     - Standardizes closed-trade timestamp validity as `exitTimeMs > 0 && exitTimeMs >= entryTimeMs` so same-bar stopouts (`entryBarHitSl`, where `exitTimeMs === entryTimeMs`) ALWAYS count as closed exits across `exitModelEvaluator`, `analyticsEngine` close-heaps, `flagProCanvasLayer`, and `inspectTrade`.
     - Classifies closed outcomes uniformly (`'be'` when `Math.abs(rResult) <= 1e-6`, `'win'` when `> 1e-6`, `'loss'` when `< -1e-6`, `'open'` otherwise) and exposes `activeTpKinds` (`Set<'tp1'|...|'tp6'>`) and `maxTargetR` for chart visualization.

### 4.4 Full Dashboard Tab Synchronization
1. **Per-Rule Portfolio Simulation (`analyticsEngine.ts` & `BacktestAnalyzerView.tsx` & `FlagProDashboardApp.tsx`):**
   - Update `computePortfolioSimulation` options with optional `zoneFilter?: ZoneFilterFields | null` and `useRuleExecution?: boolean`.
   - For each setup, call `resolveTradeExecutionSpec` -> `evaluateTradeWithExitModel(setup, slMode, exitModel)` -> compute heterogeneous position risk pips (from resolved SL mode price), lot sizing, `netMoney`, `maeMoney`, running equity curve, Max Equity DD, PF, Win Rate, and attach `{ matchedRuleId, matchedRuleLabel, appliedSlMode, appliedExitModel, resolvedSlPrice, resolvedExitPrice }` onto the evaluated trade.
   - Update `BacktestAnalyzerView`'s `filteredReport` / `filteredSim` to pass the same active `zoneFilter` into `computePortfolioSimulation` so Optimizer basket preview KPIs match Equity 100%.
2. **All Dashboard Tabs & Exports Updated Together:**
   - **Equity & Header KPIs (`DashboardEquityTab.tsx`, `DashboardHeaderKpis.tsx`):** Driven by unified per-rule `sim.curve` & `sim.kpis`; show active basket rule/mode pill + quick apply-to-chart action.
   - **Week-by-Week Report (`buildPeriodBreakdowns`, `computeWeeklyStats` & `DashboardMonitoringTabs.tsx`):** Computed from unified per-rule `sim.evaluatedTrades` so every matched rule's `(slMode, exitModel)` feeds directly into weekly P&L, Win Rate, PF, Max DD, and summary KPI cards powered by `computeWeeklyStats` (active weeks, profitable weeks, profitable-weeks %, best/worst closed week — matching Optimizer numbers per `docs/data-map/weekly-stats.md`, while preserving `byWeek` open-trade row visibility) with zero duplicate entries.
   - **Trade Journal & CSV Export (`DashboardMonitoringTabs.tsx`, `FlagProDashboardApp.tsx`):**
     - Add `D1` and `W1` to `journalTfFilter`.
     - Render resolved `slPrice` (matching `appliedSlMode`), resolved MFE in R (using resolved SL track), **Matched Rule badge**, **SL Mode**, and **Exit Model** on every journal row, plus a rule filter dropdown and totals footer (`Net $`, `R`, trade count) matching KPIs.
     - Update `handleExportCsv` to export rule-resolved `(appliedSlMode, appliedExitModel, slPrice, exitPrice, rResult, exitReason, matchedRuleLabel)` instead of raw unfiltered setup fields.
   - **Kings, Node Types, Mouth-DP & Loss Intel (`FlagProDashboardApp.tsx`, `nodeTypeTable.ts`, `mouthDpTable.ts`, `DashboardKingsTab.tsx`, `DashboardMonitoringTabs.tsx`):**
     - Auto-set `tablesUseActiveFilter = true` whenever a basket/analyzer filter is active (keeping manual toggle to raw market).
     - Update `buildNodeTypeTable` (`nodeTypeTable.ts`) to honor per-trade resolved execution outcomes (`appliedSlMode`, `appliedExitModel`, resolved `slPrice`, `rResult`, `netMoney`) when summarizing filtered baskets instead of forcing one `opts.slMode`, and fix `exitSumR` / `computeWeeklyStats` inputs cleanly (`docs/data-map/r-result.md`). `buildMouthDpTable` consumes the same unified `sim.evaluatedTrades` automatically.
     - Pass consistent `kingsRows` derived from the active pool to `loss_intel` whenever active filter / `tablesUseActiveFilter` aligns with `sim.kpis`, eliminating mixed-dataset stats.
   - **Chains & Optimization Tabs (`DashboardChainsTab.tsx`, `DashboardOptimizationTabs.tsx`):** Consume unified `sim.evaluatedTrades` / `activeSetups` cleanly and display an explicit indicator when mixed per-rule SL/Exit execution is active.
   - **Saved Scenarios without Backend Schema Changes (`FlagProDashboardApp.tsx`):**
     - Store active `zoneLock` (preserving ordered `rules[]` with `slMode`/`exitModel`), active `slMode`, and active `exitModel` inside existing `SavedDashboardScenario.settingsPatch` (supported cleanly by SQLite `settings_json` in `backend/flagpro_service.py` with no DB migration needed!).
     - `onApplyScenario` pushes `settingsPatch` to Chart AND hydrates Dashboard `basketRules`, `analyzerFilter`, `tablesUseActiveFilter`, and SL/Exit states from `scenario.settingsPatch`.

### 4.5 FlagPro Indicator Deep Synchronization (Sync Bus, Store, Engine, Ledger, Overlay, UI)
1. **Reliable Persistent Dashboard -> Chart Sync (`flagProSyncBus.ts`, `FlagProDashboardApp.tsx`, `useFlagProStore.ts`, `useFlagProChartMount.tsx`):**
   - Remove the early abort `if (!(await isChartTabOpen())) return;` in `handleApplyZoneLockToChart` so `sendDashboardCommandToChart` ALWAYS persists the command even when the chart tab is closed (reporting accurate feedback to user).
   - In `flagProSyncBus.ts`, atomically **merge** sequential pending `settingsPatch` payloads in `localStorage` with monotonically increasing `appliedAtMs` rather than blind overwrite.
   - In `useFlagProStore.ts`: persist `lastAppliedCmdTs` in `localStorage` (not only a React ref!), advance `lastAppliedCmdTs = Date.now()` on local sidebar mutations (`updateSettings`, `updateTimeframe`, `resetToDefaults`) so reloading never replays older dashboard commands over newer manual edits, keep stripping `zoneLockApplyMode` (preserving chart user authority per `docs/data-map/zone-lock.md`) plus any non-`FlagProSettings` keys cleanly in `applyExternalSettingsPatch`. Hydrate newer patches on store init and window focus (`visibilitychange`/`storage`).
2. **Guaranteed MTF Fetch, Box Activation & Visibility (`mtfDataManager.ts`, `pipeline.ts`, `smartProximityEngine.ts`):**
   - All callers use shared `collectZoneLockRequiredTfs(settings.zoneLock)`:
     - `mtfDataManager.ts` (including `fineTfs` window discovery around lines 578–580) treats lock-required TFs (`1m`, `1h`, etc.) identically to `showBoxes || useAsIndepPivot`.
     - `pipeline.ts` promotes boxes in lock-required TFs into `activeBoxes` rather than `backgroundBoxes`.
     - `smartProximityEngine.ts` (`selectSmartVisibleBoxes`) keeps any box traded/matched by `boxAllowedByZoneLock(box, settings.zoneLock)` (including `hasMouth`, `hasReaction`, and lock-included `showBoxes: false` / `passesRoleFilter: false` boxes) visible on chart while hiding non-locked boxes cleanly.
3. **Simulator & `tradeLedger.ts` Execution Parity (`tradeSimulator.ts`, `tradeLedger.ts`):**
   - `tradeSimulator.ts`: allow candidate boxes matching `boxAllowedByZoneLock(box, settings.zoneLock)` through `showBoxes` and `tradeMacroTFs` gates; keep `allEvaluatedTrades` completely raw/unfiltered (4 `slModes` intact); shallow-clone `{ ...tradeItem, ... }` for `activeTrades`, bypass `rejectedByChartFilter` booleans when `settings.zoneLock !== null` and `rule !== null`, resolve `(rule, slMode, exitModel)` via `resolveTradeExecutionSpec` -> `evaluateTradeWithExitModel`, and attach resolved SL/exit/TP/outcome/rule metadata to `activeTrades`.
   - `tradeLedger.ts`:
     - Add `'exitModel'` to `LOCK_PART_SETTINGS` (`['zoneLock', 'slMode', 'exitModel']`) so `'keep'` mode handles `exitModel` transitions cleanly.
     - After `applyTradeLedger` rebuilds `snapshot.trades` from `allEvaluatedTrades` + `ledger.entries` (including `'keep'`-mode preserved trades whose source box vanished or whose rules/overrides changed), run the exact same `resolveTradeExecutionSpec` + `evaluateTradeWithExitModel` pass over rebuilt ledger trades!
     - Update `ownStopOutcome` / `withFreshOutcome` (`tradeLedger.ts`) and `advanceEnteredTrade` (`tradeSimulator.ts`) so `rResult`, `outcome`, `exitPrice`, `exitReason`, `exitTimeMs`, and rule metadata update in sync with live ticks.
4. **Canvas Overlay, Hover HUD, Sidebar Panel & Stats Parity (`flagProCanvasLayer.ts`, `inspectTrade.ts`, `useFlagProChartMount.tsx`, `FlagProSidebarPanel.tsx`, `tradeStatsSummary.ts`, `zoneLockSummary.ts`, `ZoneLockRulesCard.tsx`):**
   - `inspectTrade.ts`: preserve all 8 `ov.lines` (`entry`, `sl`, `tp1..tp6`) per `inspectTrade.test.ts` contract, while enriching inspect metadata/header with `{ matchedRuleLabel, appliedSlMode, appliedExitModel, exitPrice, exitReason, rResult }`.
   - `flagProCanvasLayer.ts`:
     - Draw ONLY TP lines active for `appliedExitModel` (dim/omit unused targets cleanly), draw SL at resolved `slPrice`, clamp `endTs` by replay clock (`replayTimeMs`) cleanly, and fix `endTs` condition (`tr.isClosed && tr.exitTimeMs > 0 && tr.exitTimeMs >= tr.entryTimeMs`) for `entryBarHitSl`.
     - Compute dynamic profit shading height from `appliedExitModel`'s max target / exit price rather than hardcoding `yTP6 (10R)`.
     - Resolve `tradesToInspectForBox` fallback (`allEvaluatedTrades`) through `resolveTradeExecutionSpec` + `evaluateTradeWithExitModel` before drawing.
   - `useFlagProChartMount.tsx` hover HUD: display resolved `exitReason` / `rResult` (handling BE / scaleout / fixed exits accurately instead of hardcoded `TP${hitTP} (+${hitTP}R)`).
   - `FlagProSidebarPanel.tsx`: add global `exitModel` selector alongside `slMode`, indicate clearly when `zoneLock` overrides SL/Exit per rule and bypasses legacy sidebar filters, and render `tr.rResult ?? tr.scaleOutAvgR` in the sidebar trade list.
   - `tradeStatsSummary.ts`: compute wins/losses/open/winRate/netR using `const r = t.rResult ?? t.scaleOutAvgR` and preserve exact existing fallback when `t.outcome` is absent (`tradeStatsSummary.test.ts` / `tradeLedger.test.ts` / `dashboardSource.test.ts` parity).
   - `zoneLockSummary.ts` & `ZoneLockRulesCard.tsx`: fall back to `settings.exitModel` (never hardcoded `'scale_out_be'`); display per-rule `slMode`/`exitModel` badges and rule reorder/remove controls cleanly without breaking existing `describeZoneLockFa` line `[0..3]` assertions when per-rule fields are omitted.

## 5. Edge Cases & Test Invariants Preserved

- Empty basket / cleared `zoneLock` restores global `(settings.slMode, settings.exitModel)` and normal sidebar filters.
- Overlapping rules resolve strictly in `rules[0..n-1]` order; rule reordering deterministically transfers ownership without duplicating entries.
- Missing optional rule fields (`slMode`, `exitModel`) inherit fallback settings cleanly; missing legacy `slModes[slMode]` or `tp5`/`tp6` fields fall back without crash.
- Pending boxes (`boxAllowedByZoneLock`) stay visible on chart prior to entry time (hour check only applies on entry).
- `zoneLockChart.test.ts` remains valid; new tests explicitly verify candle-present `showBoxes: false` unlocks (`1m`).
- Every touched or added file/symbol must update `docs/data-map/*.md` (clearing the 11 pre-existing uncommitted drift rows on `exit-model.md`, `node-boxes.md`, `node-type-key.md`, `trade-setups.md`, `zone-lock.md`, plus updating `sl-modes.md`, `r-result.md`, `win-rate.md`, `trade-outcome.md`, `tp-levels.md`, `trade-ledger.md`, `weekly-stats.md`, `dashboard-breakdowns.md`, `dashboard-snapshot.md`, `optimizer.md` for `exitModelEvaluator.ts` and new consumers) so `node scripts/dataMapCheck.mjs` and `dataMap.test.js` report `0` problems.

## 6. Verification Plan

1. New & updated Vitest tests covering:
   - `exitModelEvaluator.ts` Dashboard vs Indicator parity (including `entryBarHitSl` same-bar timestamp & `be` classification).
   - First-match-wins overlap resolution, rule reordering, `profileSelectionKey` uniqueness (`analyzerSelection.test.ts`), and `zoneLock` preservation (`zoneLock.test.ts`).
   - Full dashboard propagation (`computePortfolioSimulation`, `buildPeriodBreakdowns`, `buildNodeTypeTable`, `tablesUseActiveFilter`, `loss_intel`, Journal `D1`/`W1`/CSV, `SavedDashboardScenario` round-trip).
   - Indicator MTF unlock (`1m` with `showBoxes: false`), sidebar filter bypass, `applyTradeLedger` per-rule + `'keep'`-mode re-evaluation, persistent sync bus merge/focus hydration, `tradeStatsSummary` fallback compatibility, `flagProCanvasLayer` / HUD / `ZoneLockRulesCard` / `zoneLockSummary`.
2. Clean repo gates:
   - `node scripts/dataMapCheck.mjs` -> 0 problems (`dataMap.test.js` passes).
   - `npx tsc --noEmit` -> 0 errors.
   - `npx vitest run` (plus standalone `smartOptimizer.test.ts` timing verification) -> 0 failures.
   - `npm run build` -> clean build.
