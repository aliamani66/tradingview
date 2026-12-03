# Strategy Basket Full-Dashboard Sync & Per-Rule FlagPro Indicator Execution — Implementation Plan

> **For execution agents (optimized for step-by-step execution):**
> Follow each task strictly in order (`Task 1` -> `Task 9`). Read the target lines of each file before editing, follow TDD (write failing test first, run it, implement minimal clean fix, verify test passes + `npx tsc --noEmit`), and keep functions small without duplicating formulas (`ponytail` discipline). **Do NOT run `git commit` unless explicitly instructed by the user.**

**Goal:** Ensure selecting strategies with `+ افزودن` into the Strategy Basket (`سبد انتخاب`) executes each rule's own `slMode` and `exitModel` independently with First-Match-Wins single entry per node across the entire Dashboard (Equity, KPIs, Trade Journal, Week-by-Week Report, Kings/Node-Types/Mouth-DP, Loss Intel, Chains, Optimization Tabs, CSV export, Saved Scenarios) AND on the live/replay `FlagPro` Chart Indicator (sync bus, store, MTF fetch, box visibility, simulator, ledger, canvas overlay, hover HUD, sidebar, and `ZoneLockRulesCard`).

**Architecture:** Extract exit-model evaluation into pure shared engine module `frontend/src/flagpro/engine/exitModelEvaluator.ts`, pair it with ordered First-Match-Wins rule matching in `engine/zoneLock.ts`, lift persistent Basket state from `BacktestAnalyzerView` into `FlagProDashboardApp`, propagate unified `EvaluatedMoneyTrade` outputs across all dashboard tabs, and enforce rule-priority execution + reliable command delivery across `mtfDataManager.ts`, `pipeline.ts`, `smartProximityEngine.ts`, `tradeSimulator.ts`, `tradeLedger.ts`, `flagProCanvasLayer.ts`, `useFlagProChartMount.tsx`, `FlagProSidebarPanel.tsx`, and `docs/data-map/*.md`.

**Tech Stack:** React 18, TypeScript, Vite, Zustand, Vitest (`frontend/`), FastAPI + SQLite/DuckDB (`backend/` — no DB migration required).

**Spec Reference:** `docs/superpowers/specs/2026-12-03-flagpro-strategy-basket-sync-design.md`
**Working Directory:** `d:\work\tradingview\Pro-Charts\frontend`

---

## Global Rules & Invariants (Read Before Starting)

1. **First-Match-Wins Single Trade Per Node:** If a node/setup matches `rules[0]` and `rules[2]`, **only `rules[0]` owns and executes it**. Never duplicate a node across multiple rules in Equity, Weekly, Journal, Tables, Ledger, or Chart.
2. **Never Mutate Raw `allEvaluatedTrades`:** Keep `allEvaluatedTrades` raw (all 4 `slModes` intact, unfiltered by `zoneLock`) so Live Dashboard analysis & Optimizer can re-slice pools dynamically. Whenever attaching rule/exit fields to chart `trades`, shallow-clone `{ ...tradeItem, ... }`.
3. **Preserve Existing `zoneLock.test.ts` & `inspectTrade.test.ts` & `tradeStatsSummary.test.ts` Contracts:**
   - `allowedTfs: []` MUST still normalize to `null` / match 0 trades (`FlagProTimeframe` uses uppercase `'1D'` and `'1W'`). Analyzer "All TFs" must explicitly list all tradable TF tags (`['M1','M5','M15','H1']` etc.) instead of `[]`.
   - `buildInspectOverlay` MUST still return all 8 lines (`entry`, `sl`, `tp1..tp6`) in `ov.lines`; visually hide/dim inactive targets inside `flagProCanvasLayer.ts` instead of stripping `ov.lines`.
   - `summarizeTradeStats` MUST use `const r = t.rResult ?? t.scaleOutAvgR` so existing unit tests passing `{ isClosed, scaleOutAvgR }` without `rResult` keep passing unchanged.
4. **Data Map Guardrail:** `node scripts/dataMapCheck.mjs` checks `docs/data-map/*.md` against regex patterns on every `.ts`/`.tsx`/`.py` file. **Task 9 updates all affected `docs/data-map/*.md` files so `dataMap.test.js` exits with 0 problems.**

---

## Task 1: Data Contracts (`types.ts`) & Shared `exitModelEvaluator.ts`

**Interfaces:**
- Modify `frontend/src/flagpro/types.ts`:
  - On `ZoneFilterRule`:
    ```ts
    slMode?: StopLossMode;
    exitModel?: ExitStrategyModel;
    profileKeys?: string[];
    ```
  - On `FlagProSettings` & `DEFAULT_FLAGPRO_SETTINGS`:
    ```ts
    exitModel: ExitStrategyModel; // default: 'scale_out_be'
    ```
  - On `SimulatedTradeSetup` (optional metadata only written onto cloned executed/ledger chart `trades`, NOT raw `allEvaluatedTrades`):
    ```ts
    matchedRuleId?: string;
    matchedRuleLabel?: string;
    appliedSlMode?: StopLossMode;
    appliedExitModel?: ExitStrategyModel;
    rResult?: number;
    outcome?: 'win' | 'loss' | 'be' | 'open';
    exitReason?: string;
    exitPrice?: number;
    ```
- Create `frontend/src/flagpro/engine/exitModelEvaluator.ts`:
  - Move `ExitStrategyModel`, `EXIT_STRATEGY_MODELS`, `PARTIAL_EXIT_CONFIGS`, `FIXED_EXIT_CONFIGS`, `resolveEffectiveRForExitModel`, `classifyOutcome`, `isTradeStillOpen` from `frontend/src/flagpro/dashboard/analyticsEngine.ts` (and re-export them from `analyticsEngine.ts` so no caller imports break!).
  - Export new shared type & evaluator:
    ```ts
    export interface EvaluatedTradeExecution {
      slMode: StopLossMode;
      exitModel: ExitStrategyModel;
      rResult: number;
      outcome: 'win' | 'loss' | 'be' | 'open';
      isClosed: boolean;
      exitReason: string;
      exitPrice: number;
      exitTimeMs: number;
      effectiveSlPrice: number;
      effectiveSlPips: number;
      maeR: number;
      hitTP: number;
      activeTpLevels: number[]; // e.g. [2] for fixed_2r, [1, 5] for scale_50_tp1_50_tp5, [1..6] for scale_out_be
      maxTargetR: number;       // e.g. 2 for fixed_2r, 10 for scale_out_be
      matchedRuleId?: string;
      matchedRuleLabel?: string;
    }

    export function getActiveTpConfigForExitModel(exitModel: ExitStrategyModel): {
      activeTpLevels: number[];
      maxTargetR: number;
    };

    export function evaluateTradeWithExitModel(
      setup: SimulatedTradeSetup,
      slMode: StopLossMode,
      exitModel: ExitStrategyModel,
      matchedRule?: ZoneFilterRule | null,
    ): EvaluatedTradeExecution;
    ```

**Steps (TDD):**
1. Write `frontend/src/flagpro/__tests__/exitModelEvaluator.test.ts` covering:
   - Evaluating all 4 `slMode`s (`fixed_pips`, `atr_buffer`, `pure_atr`, `box_percent`) across `fixed_2r`, `scale_50_tp1_50_tp5`, `be_tp1_full_tp3`, and `scale_out_be`.
   - **Same-bar SL close edge case (`entryBarHitSl`):** mock setup where `exitTimeMs === entryTimeMs` (`> 0`) and stop was hit -> verify `isClosed === true`, `outcome === 'loss'`, `rResult === -1`, `exitTimeMs === entryTimeMs` (not treated as open!).
   - **Breakeven (`be`) classification:** when `Math.abs(rResult) <= 1e-6` and `isClosed === true` -> `outcome === 'be'`.
   - **Legacy stored run fallback (`dataSource.ts`):** setup with missing `slModes` or missing `tp5`/`tp6` computes target prices cleanly via `entryPrice ± risk * TP_R_MULTIPLIERS[level - 1]`.
   - `getActiveTpConfigForExitModel('fixed_2r')` -> `activeTpLevels: [2]`, `maxTargetR: 2`.
2. Run test to verify it fails:
   `npx vitest run src/flagpro/__tests__/exitModelEvaluator.test.ts`
3. Update `frontend/src/flagpro/types.ts` (read lines around `ZoneFilterRule`, `SimulatedTradeSetup`, `FlagProSettings`, `DEFAULT_FLAGPRO_SETTINGS` first). Note: ensure `ExitStrategyModel` is imported cleanly from `./engine/exitModelEvaluator` or defined in `types.ts` without circular-import issues!
   - **Tip to avoid circular dependency:** Keep the `ExitStrategyModel` union type (if not already in `types.ts`) in `types.ts` (or move `ExitStrategyModel` string literal union into `types.ts` and re-export from `exitModelEvaluator.ts` & `analyticsEngine.ts`). Check where `ExitStrategyModel` is currently defined before moving!
4. Implement `frontend/src/flagpro/engine/exitModelEvaluator.ts`:
   - Read `resolveEffectiveRForExitModel`, `PARTIAL_EXIT_CONFIGS`, `FIXED_EXIT_CONFIGS`, `EXIT_STRATEGY_MODELS`, and `classifyOutcome` in `dashboard/analyticsEngine.ts` before moving.
   - Standardize closed-time check everywhere: `exitTimeMs > 0 && exitTimeMs >= setup.entryTimeMs`.
   - Reconstruct `exitPrice` cleanly for `scaleOut` and `beOnly` tracks (since `SingleSlModeOutcome` stores `exitPrice` for `fixed` only): use `entryPrice`, resolved `slPrice`, `TP_R_MULTIPLIERS`, `hitTP` / `beOnlyHitTP`, `isClosed`, and `rResult` (e.g., stopped -> `slPrice`; closed BE -> `entryPrice`; runner closed at level `k` -> `tpPrice(k)`; closed `scale_out_be` -> weighted/final level price; open -> `0` or last touched target).
   - Re-export all moved symbols from `frontend/src/flagpro/dashboard/analyticsEngine.ts`.
5. Run tests & typecheck:
   `npx vitest run src/flagpro/__tests__/exitModelEvaluator.test.ts src/flagpro/__tests__/dashboardAnalytics.test.ts && npx tsc --noEmit`

**Review Focus:**
- Zero circular imports between `types.ts`, `engine/exitModelEvaluator.ts`, and `dashboard/analyticsEngine.ts`.
- Verify `tpLevelToR` / `TP_R_MULTIPLIERS` from `types.ts` are reused instead of hardcoded R multipliers.
- Verify `entryBarHitSl` (`exitTimeMs === entryTimeMs`) classifies as `isClosed: true` everywhere.

---

## Task 2: Priority Rule Matcher & Normalized `ZoneFilterRule` (`zoneLock.ts`, `zoneLockSummary.ts`)

**Interfaces:**
- Modify `frontend/src/flagpro/engine/zoneLock.ts`:
  ```ts
  export interface TradeExecutionSpec {
    rule: ZoneFilterRule | null; // null only when no zoneLock is active
    slMode: StopLossMode;
    exitModel: ExitStrategyModel;
  }

  export function findMatchingZoneLockRule(
    setup: SimulatedTradeSetup,
    filter: ZoneFilterFields | null | undefined,
  ): ZoneFilterRule | null;

  /**
   * Returns `null` if `filter` is active and NO rule matches the trade.
   * When `filter` is null/undefined, returns `{ rule: null, slMode: fallbackSlMode, exitModel: fallbackExitModel }`.
   */
  export function resolveTradeExecutionSpec(
    setup: SimulatedTradeSetup,
    filter: ZoneFilterFields | null | undefined,
    fallbackSlMode: StopLossMode,
    fallbackExitModel: ExitStrategyModel,
    overrideWithGlobals?: boolean,
  ): TradeExecutionSpec | null;

  /**
   * Maps explicit `allowedTfs` across `filter` and `filter.rules` into canonical `FlagProTimeframe[]`
   * (`'1m' | '5m' | '15m' | '1h' | '4h' | '1D' | '1W'`). Does NOT treat empty `allowedTfs: []` as all TFs.
   */
  export function collectZoneLockRequiredTfs(
    filter: ZoneFilterFields | null | undefined,
  ): FlagProTimeframe[];
  ```

**Steps (TDD):**
1. Add failing unit tests in `frontend/src/flagpro/__tests__/zoneLock.test.ts` and `zoneLockSummary.test.ts`:
   - `findMatchingZoneLockRule`: rule 0 (`M5 Origin`, `fixed_pips`, `fixed_2r`) and rule 1 (`M5 ALL`, `atr_buffer`, `scale_50_tp1_50_tp5`) both match a trade -> returns rule 0! Reordering `[rule1, rule0]` returns rule 1!
   - `resolveTradeExecutionSpec`: returns `{ rule: rule0, slMode: 'fixed_pips', exitModel: 'fixed_2r' }` in normal mode, or uses fallback globals when `overrideWithGlobals = true`. Returns `null` when lock is active and no rule matches.
   - `normalizeZoneLock`: preserves `slMode`, `exitModel`, and `profileKeys` on each `ZoneFilterRule`, AND still returns `null` when `allowedTfs: []` (`zoneLock.test.ts` invariant preserved!).
   - `collectZoneLockRequiredTfs`: maps `['M1', 'D1', 'W1']` -> `['1m', '1D', '1W']` (exact uppercase `'1D'`, `'1W'`).
   - `zoneLockSummary.ts`: fallback exit model uses `settings.exitModel` (passed parameter, NOT hardcoded `'scale_out_be'`), AND when rules have NO `slMode`/`exitModel`, `describeZoneLockFa` keeps existing `lines[0..3]` assertions passing unchanged!
2. Run: `npx vitest run src/flagpro/__tests__/zoneLock.test.ts src/flagpro/__tests__/zoneLockSummary.test.ts`
3. Read `frontend/src/flagpro/engine/zoneLock.ts` and `frontend/src/flagpro/ui/zoneLockSummary.ts` cleanly, then implement:
   - Update `normalizeZoneRule` to validate/preserve optional `slMode`, `exitModel`, and `profileKeys`.
   - Implement `findMatchingZoneLockRule`, `resolveTradeExecutionSpec`, and `collectZoneLockRequiredTfs` using the existing `singleRuleMatchesTrade` logic and existing `FLAGPRO_TF_LABELS` / canonical map.
   - Route `tradeMatchesZoneFilter` and `tradeAllowedByZoneLock` through `findMatchingZoneLockRule(...) !== null`.
   - Update `buildZoneLockSummaryModel` / `describeZoneLockFa` in `zoneLockSummary.ts` to take optional fallback `exitModel` (default `DEFAULT_FLAGPRO_SETTINGS.exitModel` or passed value) and expose per-rule `{ slLabel, exitLabel }` safely for `ZoneLockRulesCard` without shifting `lines[0..3]` indices when rules lack models.
4. Verify tests & typecheck pass:
   `npx vitest run src/flagpro/__tests__/zoneLock.test.ts src/flagpro/__tests__/zoneLockSummary.test.ts && npx tsc --noEmit`

**Review Focus:**
- `'D1'` maps to `'1D'`, `'W1'` maps to `'1W'` (matching `types.ts` `FlagProTimeframe`).
- Rules with different `slMode` or `exitModel` are NOT deduplicated together in `normalizeZoneRule` / `normalizeZoneLock`.

---

## Task 3: Per-Rule Portfolio Simulation & Table Aggregators (`analyticsEngine.ts`, `nodeTypeTable.ts`)

**Interfaces:**
- Modify `frontend/src/flagpro/dashboard/analyticsEngine.ts`:
  - Extend `EvaluatedMoneyTrade` with:
    ```ts
    matchedRuleId?: string;
    matchedRuleLabel?: string;
    appliedSlMode: StopLossMode;
    appliedExitModel: ExitStrategyModel;
    resolvedSlPrice: number;
    resolvedExitPrice: number;
    resolvedExitReason: string;
    resolvedR: number;
    ```
  - Extend `DashboardMoneyConfig` (or second options argument on `computePortfolioSimulation`):
    ```ts
    zoneFilter?: ZoneFilterFields | null;
    usePerRuleModels?: boolean; // true = each rule picks its own slMode/exitModel; false = override with moneyCfg globals
    ```
- Modify `frontend/src/flagpro/dashboard/nodeTypeTable.ts`:
  - `buildNodeTypeTable`: accept optional `evaluatedTrades?: EvaluatedMoneyTrade[]` (or read resolved fields when `EvaluatedMoneyTrade[]` is supplied alongside setups) so `zoneDdPct`, `slPips`, `bestExitModel`, `winRate`, `netMoney`, and `weeklyStats` reflect each trade's actual `appliedSlMode` and `appliedExitModel` instead of single hardcoded `opts.slMode`!

**Steps (TDD):**
1. Add tests to `frontend/src/flagpro/__tests__/dashboardAnalytics.test.ts`:
   - Build a 2-rule basket filter: Rule 1 (`M5 Origin`, `fixed_pips`, `fixed_2r`), Rule 2 (`M1 Flag`, `atr_buffer`, `fixed_1r`), plus an overlapping trade matching both Rule 1 & Rule 2.
   - Verify `computePortfolioSimulation`:
     - Counts the overlapping trade **once** (Rule 1 wins, `appliedSlMode === 'fixed_pips'`, `appliedExitModel === 'fixed_2r'`).
     - Computes Rule 2's M1 trade using `atr_buffer` risk pips & `fixed_1r` payout (`+1R` / `-1R`).
     - When `usePerRuleModels: false`, overrides both trades with global `(moneyCfg.slModeOverride, moneyCfg.exitModel)`.
     - Same-bar stopouts (`entryBarHitSl`: `exitTimeMs === entryTimeMs`) close properly on the equity curve and in `buildPeriodBreakdowns` (`byWeek`)!
   - Verify `buildNodeTypeTable` on that mixed `sim.evaluatedTrades` pool honors per-trade `appliedSlMode` / `netMoney` and only sums closed `effectiveIsClosed` trades in `exitSumR`.
2. Run: `npx vitest run src/flagpro/__tests__/dashboardAnalytics.test.ts`
3. Read `computePortfolioSimulation` & `buildPeriodBreakdowns` in `analyticsEngine.ts`, and `buildNodeTypeTable` in `nodeTypeTable.ts` before editing.
   - In `computePortfolioSimulation`:
     - For each setup, compute `spec = resolveTradeExecutionSpec(setup, moneyCfg.zoneFilter, globalSlMode, globalExitModel, !(moneyCfg.usePerRuleModels ?? true))`. If `moneyCfg.zoneFilter && spec === null`, skip cleanly.
     - Run `ev = evaluateTradeWithExitModel(setup, spec.slMode, spec.exitModel, spec.rule)`.
     - Derive risk distance / pips from `ev.effectiveSlPrice` vs `setup.entryPrice` (with `pipSize` fallback consistent with existing `computePortfolioSimulation` risk-pips math!), compute lot size, `netMoney = ev.isClosed ? ev.rResult * riskMoney - commission : 0`, `maeMoney` from `ev.maeR * riskMoney`, and pass `ev.exitTimeMs` (fixing `>= setup.entryTimeMs && > 0` in close heaps!).
     - Attach `{ matchedRuleId: spec.rule?.id, matchedRuleLabel: spec.rule?.label, appliedSlMode: spec.slMode, appliedExitModel: spec.exitModel, resolvedSlPrice: ev.effectiveSlPrice, resolvedExitPrice: ev.exitPrice, resolvedExitReason: ev.exitReason, resolvedR: ev.rResult }`.
   - Fix `exitTimeMs > entryTimeMs` -> `exitTimeMs > 0 && exitTimeMs >= entryTimeMs` across `analyticsEngine.ts` close-time checks and `buildPeriodBreakdowns`.
   - Update `buildNodeTypeTable` (`nodeTypeTable.ts`) to optionally accept `evaluatedTrades` map by setup identity (`id` / `tf|side|entryTimeMs|entryPrice`) and compute zone drawdown using those exact resolved `(appliedSlMode, appliedExitModel)` rules, plus guard `exitSumR` with `res.effectiveIsClosed`.
4. Run tests & check types:
   `npx vitest run src/flagpro/__tests__/dashboardAnalytics.test.ts && npx tsc --noEmit`

---

## Task 4: Analyzer Basket Selection Key, Rule Ordering & Preview Parity (`BacktestAnalyzerView.tsx`)

**Interfaces:**
- Modify `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx`:
  - Controlled/lifted props (with local fallbacks if standalone rendered in tests):
    ```ts
    basketRules?: ZoneFilterRule[];
    onBasketRulesChange?: (next: ZoneFilterRule[]) => void;
    zoneSources?: Record<string, string[]>;
    onZoneSourcesChange?: (next: Record<string, string[]>) => void;
    basketOverrideMode?: 'per_rule' | 'global_override';
    onBasketOverrideModeChange?: (mode: 'per_rule' | 'global_override') => void;
    ```
  - Export updated helpers:
    - `profileSelectionKey(prof: OptimizerProfile): string`
    - `buildRuleFromProfile(prof: OptimizerProfile, label?: string): ZoneFilterRule`
    - `mergeRuleIntoBasket(existing: ZoneFilterRule[], rule: ZoneFilterRule): ZoneFilterRule[]`
    - `moveBasketRule(rules: ZoneFilterRule[], ruleId: string, delta: -1 | 1): ZoneFilterRule[]`
  - Explicit TF list constant for Optimizer `"ALL TFs"` rules (reuse `['M1', 'M5', 'M15', 'H1']` or active analyzer TF tags so `allowedTfs` is NEVER `[]`).

**Steps (TDD):**
1. Update `frontend/src/flagpro/__tests__/analyzerSelection.test.ts` (note existing lines 54–58 asserted the old `profileSelectionKey` string without `selectedZoneKeys` — update that expectation AND add tests for):
   - Two `OptimizerProfile`s with identical `slMode`, `exitModel`, `sessionId`, `side`, `allowedTfs` but different `selectedZoneKeys` -> distinct `profileSelectionKey` values (no collision!).
   - `buildRuleFromProfile` retains `slMode`, `exitModel`, `profileKeys: [profileSelectionKey(prof)]`.
   - `mergeRuleIntoBasket`: keeps rules with different `slMode` OR `exitModel` as separate ordered entries (does NOT collapse them!); merges only when `slMode`, `exitModel`, `allowedTfs`, `allowedHours`, `side`, `grouping` match (unioning `selectedZoneKeys` and `profileKeys`).
   - `moveBasketRule(rules, id, -1)` moves a rule up in priority order cleanly.
2. Run: `npx vitest run src/flagpro/__tests__/analyzerSelection.test.ts`
3. Read target sections of `BacktestAnalyzerView.tsx` (`profileSelectionKey`, `buildRuleFromProfile`, `mergeProfile`, `rulesSig`, `filteredReport`, `applyProfile`, `clearBasketRulesMode`, Basket UI render) before editing:
   - Fix `profileSelectionKey`, `buildRuleFromProfile`, `mergeRuleIntoBasket`, add `moveBasketRule`.
   - Derive `mergedProfileKeys` directly from `(activeBasketRules.flatMap((r) => r.profileKeys ?? []))` so removing any rule in the basket immediately unlocks `+ افزودن` on its card!
   - Update `rulesSig` to include `slMode`, `exitModel`, `profileKeys`, and index order so edits trigger `onSyncFilter`.
   - In `filteredReport` / `filteredSim`, pass active `zoneFilter` & `usePerRuleModels` into `computePortfolioSimulation`, ensuring the Analyzer basket summary card matches Equity KPIs!
   - Ensure `applyProfile` sets `onBasketOverrideModeChange?.('per_rule')` when syncing basket/profile rules (do NOT flip to `'global_override'` during `applyProfile`).
   - Add ▲/▼ priority reorder arrows and `SL + Exit` badges onto every row in the rendered Basket list (`سبد انتخاب`), plus clear tooltip noting first-rule priority on overlaps.
4. Run: `npx vitest run src/flagpro/__tests__/analyzerSelection.test.ts && npx tsc --noEmit`

---

## Task 5: Full Dashboard State Lift, All-Tab Synchronization, CSV & Scenarios (`FlagProDashboardApp.tsx` + Tabs)

**Files:**
- Modify: `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx`
- Modify: `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx`
- Modify: `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx`
- Modify: `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx`
- Create: `frontend/src/flagpro/__tests__/dashboardBasketSync.test.ts` (testing state helpers: Live rawPool selection with active filter, scenario round-trip serialization/hydration, Weekly KPI alignment, CSV row resolution).

**Steps (TDD):**
1. Write unit/integration tests in `frontend/src/flagpro/__tests__/dashboardBasketSync.test.ts` testing extracted pure helper functions (export cleanly from `FlagProDashboardApp.tsx` or small helper file if cleaner):
   - **`resolveActiveSetupPool(params)`:** when `isRunSource === false` (`live` mode), `scopeMode === 'chart_filtered'`, and `analyzerFilter !== null`, uses **`rawAntiSlPool` / `rawPool` (`snapshot.allEvaluatedTrades`)** instead of clipped `snapshot.trades`! Only uses `snapshot.trades` when `analyzerFilter === null` and `scopeMode === 'chart_filtered'`.
   - **Scenario serialization (`buildScenarioSettingsPatch` & `extractDashboardBasketFromScenario`):** serializes active `analyzerFilter` (rules + `slMode`/`exitModel`/`profileKeys`), `slModeOverride`, `exitModel` cleanly into `SavedDashboardScenario.settingsPatch` (with no extra non-`FlagProSettings` keys!), and restores both `zoneLock`, `basketRules`, `tablesUseActiveFilter = true`, and models on load.
   - **`buildJournalCsvRows` / `handleExportCsv`:** outputs per-trade resolved `appliedSlMode`, `appliedExitModel`, `resolvedSlPrice`, `resolvedExitPrice`, `resolvedR`, `netMoney`, `matchedRuleLabel`.
2. Run: `npx vitest run src/flagpro/__tests__/dashboardBasketSync.test.ts`
3. Update `FlagProDashboardApp.tsx`:
   - Lift `basketRules`, `zoneSources`, `basketOverrideMode`, `analyzerUiState` (persisted safely to `localStorage`), passing controlled props to `<BacktestAnalyzerView>`.
   - Auto-set `tablesUseActiveFilter(true)` when a non-null `analyzerFilter` or basket is applied/activated (still toggleable manually).
   - Guard live auto-smart `useEffect` (`rawPool.length`): skip auto-run overwrite if `basketRules.length > 0` or `analyzerFilter !== null`.
   - Use `resolveActiveSetupPool`, pass `{ zoneFilter: analyzerFilter, usePerRuleModels: basketOverrideMode === 'per_rule' }` into `computePortfolioSimulation`.
   - Pass `tablePoolTrades`-based `kingsRows` consistently to `DashboardKingsTab` AND `loss_intel` (`DashboardMonitoringTabs`), AND pass `sim.evaluatedTrades` into `buildNodeTypeTable`!
   - When user manually changes top-bar `slModeOverride` or `exitModel` while a multi-rule mixed basket is active, set `basketOverrideMode('global_override')` and show a clear badge/toggle `"بازگشت به مدل مستقل هر ردیف"` in `DashboardHeaderKpis` / `DashboardEquityTab`.
   - Fix `handleApplyZoneLockToChart`: **delete early abort `if (!(await isChartTabOpen())) return;`**; always call `sendDashboardCommandToChart({ type: 'apply_settings_to_chart', settingsPatch: { zoneLock, exitModel, ...(uniformSlMode ? { slMode: uniformSlMode } : {}) } })`. Report accurate status (applied live vs queued for next chart open/focus).
   - Update `handleExportCsv`, `handleSaveCurrentScenario`, and `onApplyScenario`.
4. Update Dashboard Tab views:
   - `DashboardMonitoringTabs.tsx`:
     - **Weekly Report (`weekly`):** render top summary KPI strip computed via `computeWeeklyStats(sim.evaluatedTrades, rangeFromMs, rangeToMs)` (`activeWeeks`, `profitableWeeks`, `profitableWeeksPct`, `worstWeekMoney`, best week) synced with `byWeek` rows.
     - **Trade Journal (`journal`):** add `'1D'` / `'1W'` (or `'D1'` / `'W1'` matching `tfTag`) TF filter options dynamically/explicitly, add `ruleFilter` dropdown (list unique `matchedRuleLabel`s), render `resolvedSlPrice`, MFE for `appliedSlMode`, `matchedRuleLabel`, `appliedSlMode`, and `appliedExitModel` pills on each row, and render filtered totals footer (`تعداد معاملات`, `جمع R`, `سود خالص`).
   - `DashboardEquityTab.tsx` & `DashboardOptimizationTabs.tsx`: show active Basket rule count + `مستقل هر ردیف / سراسری` pill and quick Apply-to-Chart trigger.
5. Verify: `npx vitest run src/flagpro/__tests__/dashboardBasketSync.test.ts src/flagpro/__tests__/dashboardAnalytics.test.ts && npx tsc --noEmit`

---

## Task 6: Sync Bus Atomic Merge & Persistent Store Timestamp (`flagProSyncBus.ts`, `useFlagProStore.ts`)

**Files:**
- Modify: `frontend/src/flagpro/sync/flagProSyncBus.ts`
- Modify: `frontend/src/flagpro/store/useFlagProStore.ts`
- Create: `frontend/src/flagpro/__tests__/flagProSyncBus.test.ts`

**Steps (TDD):**
1. Write tests in `frontend/src/flagpro/__tests__/flagProSyncBus.test.ts` (mocking `localStorage` cleanly if node/jsdom):
   - Sequential calls to `sendDashboardCommandToChart({ type: 'apply_settings_to_chart', settingsPatch: { zoneLock } })` then `{ settingsPatch: { exitModel: 'fixed_2r' } }` atomically merge both keys into the pending `localStorage` payload rather than losing `zoneLock`.
   - `applyExternalSettingsPatch` strips `zoneLockApplyMode` (preserving `docs/data-map/zone-lock.md` invariant!) and strips non-`FlagProSettings` dashboard keys.
   - Calling store `updateSettings` or `updateTimeframe` or `resetToDefaults` advances persisted `lastAppliedCmdTs` in `localStorage` so re-reading pending commands later does NOT overwrite newer manual sidebar edits!
2. Run: `npx vitest run src/flagpro/__tests__/flagProSyncBus.test.ts`
3. Read `flagProSyncBus.ts` & `useFlagProStore.ts` cleanly and implement:
   - Export `readPendingChartSettingsCommand()` / `writeMergedPendingChartSettingsCommand()` in `flagProSyncBus.ts` with atomic merge & monotonic `appliedAtMs`.
   - Persist `LAST_APPLIED_CMD_TS_KEY` in `localStorage` in `useFlagProStore.ts`; update it inside `applyExternalSettingsPatch`, `updateSettings`, `updateTimeframe`, `resetToDefaults`.
   - Add `hydratePendingExternalSettingsPatch()` helper on store called at store creation and on `focus` / `visibilitychange` / `storage` events in `useFlagProChartMount.tsx` (Task 8).
   - Ensure `mergeLoadedSettings` validates `exitModel` (`EXIT_STRATEGY_MODELS` fallback `'scale_out_be'`).
4. Verify: `npx vitest run src/flagpro/__tests__/flagProSyncBus.test.ts && npx tsc --noEmit`

---

## Task 7: Indicator MTF Loader, Pipeline, Visibility, Simulator & Ledger (`mtfDataManager.ts`, `pipeline.ts`, `smartProximityEngine.ts`, `tradeSimulator.ts`, `tradeLedger.ts`, `tradeStatsSummary.ts`)

**Files:**
- Modify: `frontend/src/flagpro/engine/mtfDataManager.ts`
- Modify: `frontend/src/flagpro/engine/pipeline.ts`
- Modify: `frontend/src/flagpro/engine/smartProximityEngine.ts`
- Modify: `frontend/src/flagpro/engine/tradeSimulator.ts`
- Modify: `frontend/src/flagpro/engine/tradeLedger.ts`
- Modify: `frontend/src/flagpro/engine/tradeStatsSummary.ts`
- Update & add tests: `zoneLockChart.test.ts`, `tradeLedger.test.ts`, `tradeStatsSummary.test.ts`

**Steps (TDD):**
1. Write failing tests across `zoneLockChart.test.ts` and `tradeLedger.test.ts` and `tradeStatsSummary.test.ts`:
   - `zoneLockChart.test.ts`: configure `settings.tfConfigs['1m'].showBoxes = false`, `settings.tradeMacroTFs = false`, `settings.filterNightHours = true`, `box.passesRoleFilter = false`, plus `1m` candles in `mtfCandles`, and apply `zoneLock` allowing `M1` + `H1` night hours with Rule 1 (`M1`, `fixed_pips`, `fixed_2r`) and Rule 2 (`H1`, `atr_buffer`, `fixed_1r`):
     - Verify `M1` & `H1` locked boxes ARE included in `snapshot.activeBoxes`/`snapshot.visibleBoxes` AND `snapshot.trades` (bypassing `showBoxes: false`, `tradeMacroTFs: false`, `passesRoleFilter: false`, and `rejectedByChartFilter`).
     - Verify `snapshot.trades` items carry shallow-cloned resolved `appliedSlMode`, `appliedExitModel`, `matchedRuleId`, `rResult`, `outcome`, `exitPrice`, `exitReason` matching `evaluateTradeWithExitModel` while **`snapshot.allEvaluatedTrades` remains raw/unmutated**!
   - `tradeLedger.test.ts`:
     - When `applyTradeLedger` runs on `runFlagProPipeline` snapshot, rebuilt `snapshot.trades` entries preserve per-rule `(appliedSlMode, appliedExitModel, rResult, outcome, exitPrice, matchedRuleLabel)`.
     - Changing `settings.exitModel` triggers lock-part change (`LOCK_PART_SETTINGS` includes `'exitModel'`), so `'reset'` resets and `'keep'` preserves prior trades AND re-evaluates maintained trades against updated fallback/rule exit models!
   - `tradeStatsSummary.test.ts`:
     - Verify existing mock `{ isClosed: true, scaleOutAvgR: 1.5, realizedR: 99 }` test still passes identically (`1.5`), AND new test with `{ isClosed: true, rResult: 2, outcome: 'win', scaleOutAvgR: 0.4 }` uses `rResult` (`2`)!
2. Run: `npx vitest run src/flagpro/__tests__/zoneLockChart.test.ts src/flagpro/__tests__/tradeLedger.test.ts src/flagpro/__tests__/tradeStatsSummary.test.ts`
3. Implement step-by-step after reading the exact target functions in each file:
   - `mtfDataManager.ts`: add `requiredLockTfs = new Set(collectZoneLockRequiredTfs(settings.zoneLock))` inside TF load condition AND inside `loadMtfCandleBundle`'s `fineTfs` window loop (around lines 578-580).
   - `pipeline.ts`: treat `requiredLockTfs.has(tf)` as active-box eligible (`activeBoxes` instead of `backgroundBoxes`), even if `tfCfg.showBoxes === false`.
   - `smartProximityEngine.ts` (`selectSmartVisibleBoxes`): when `settings.zoneLock` is non-null, allow any box matching `boxAllowedByZoneLock(box, settings.zoneLock)` regardless of `passesRoleFilter` / `boxDisplayFilter` / `!showBoxes` (while keeping non-matching boxes excluded!).
   - `tradeSimulator.ts`:
     - Allow box if `!tfCfg?.showBoxes` ONLY if promoted/mouth OR in `requiredLockTfs`; same for `tradeMacroTFs` bypass if `boxAllowedByZoneLock`.
     - Keep pushing raw `tradeItem` onto `allEvaluatedTrades` without mutating it.
     - For `activeTrades`: resolve `spec = resolveTradeExecutionSpec(tradeItem, settings.zoneLock, settings.slMode, settings.exitModel)`. If `settings.zoneLock !== null` and `spec === null`, skip; otherwise if `settings.zoneLock !== null`, bypass legacy `rejectedByChartFilter` & `passesRoleFilter` checks for matched locked rule! Evaluate `ev = evaluateTradeWithExitModel(tradeItem, spec?.slMode ?? settings.slMode, spec?.exitModel ?? settings.exitModel, spec?.rule)` and push shallow-cloned resolved `SimulatedTradeSetup` onto `activeTrades`.
     - Unlocked (`zoneLock === null`): still evaluate `evaluateTradeWithExitModel(tradeItem, settings.slMode, settings.exitModel, null)` onto shallow-cloned `activeTrades`!
     - Update `advanceEnteredTrade` and `buildFlagProTradesCsv` cleanly.
   - `tradeLedger.ts`:
     - Add `'exitModel'` to `LOCK_PART_SETTINGS` and include `settings.exitModel` inside lock-part of `tradeLedgerScopeKey`.
     - Update `ownStopOutcome` & `withFreshOutcome` to recompute resolved fields via `evaluateTradeWithExitModel`.
     - Re-run `resolveTradeExecutionSpec` + `evaluateTradeWithExitModel` on every listed `ledger` trade returned inside `snapshot.trades` (including kept `'keep'` trades!) before recomputing `stats = summarizeTradeStats(trades)`.
   - `tradeStatsSummary.ts`: update cleanly (`const r = t.rResult ?? t.scaleOutAvgR`) preserving exact fallback behavior.
4. Run all three test suites + `tsc --noEmit`:
   `npx vitest run src/flagpro/__tests__/zoneLockChart.test.ts src/flagpro/__tests__/tradeLedger.test.ts src/flagpro/__tests__/tradeStatsSummary.test.ts && npx tsc --noEmit`

---

## Task 8: Canvas Overlay, Inspector, Hover HUD, Sidebar Panel & `ZoneLockRulesCard`

**Files:**
- Modify: `frontend/src/flagpro/overlay/inspectTrade.ts`
- Modify: `frontend/src/flagpro/overlay/flagProCanvasLayer.ts`
- Modify: `frontend/src/flagpro/overlay/useFlagProChartMount.tsx`
- Modify: `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx`
- Modify: `frontend/src/flagpro/ui/ZoneLockRulesCard.tsx`
- Update tests: `frontend/src/flagpro/__tests__/inspectTrade.test.ts` (preserve all existing 8-line assertions + add new rule/exit metadata tests!)

**Steps (TDD):**
1. Add assertions in `inspectTrade.test.ts`: verify `buildInspectOverlay` STILL returns all 8 `lines` (`entry`, `sl`, `tp1..tp6`), while also setting `activeTpLevels`, `maxTargetR`, `matchedRuleLabel`, `appliedSlMode`, `appliedExitModel`, and exact `exitLabel` for same-bar closed (`entryBarHitSl`: `exitTimeMs === entryTimeMs`) and per-rule exits!
2. Run: `npx vitest run src/flagpro/__tests__/inspectTrade.test.ts`
3. Implement cleanly:
   - `inspectTrade.ts`: call `evaluateTradeWithExitModel` when resolving SL/Exit; fix closed time condition to `effectiveExitTimeMs > 0 && effectiveExitTimeMs >= setup.entryTimeMs`; attach `{ matchedRuleLabel, appliedSlMode, appliedExitModel, activeTpLevels, maxTargetR }` without deleting lines from `ov.lines`.
   - `flagProCanvasLayer.ts`:
     - In `tradesToInspectForBox` fallback path (`allEvaluatedTrades`), run `resolveTradeExecutionSpec` + `evaluateTradeWithExitModel` so even inspected fallback boxes reflect rule/indicator SL + Exit.
     - Draw/label active TP lines cleanly (`ov.activeTpLevels`) and fade/omit inactive targets on chart canvas cleanly.
     - Replace hardcoded `yTP6` (`10R`) profit fill top Y with dynamic price at `entry ± risk * ov.maxTargetR` (or exit price).
     - Fix closed end-time check to `tr.isClosed && tr.exitTimeMs > 0 && tr.exitTimeMs >= tr.entryTimeMs` and clamp `endTs` by replay clock (`replayTimeMs`) when in replay.
   - `useFlagProChartMount.tsx`:
     - Update hover HUD (lines ~1119–1123) to display `tr.matchedRuleLabel`, `tr.appliedSlMode`, `tr.appliedExitModel`, and `tr.rResult` / `tr.exitReason` instead of hardcoded `TP${hitTP} (+${hitTP}R)`.
     - Call `hydratePendingExternalSettingsPatch()` on mount and `focus` / `visibilitychange` / `storage` events so closed-tab dashboard commands apply instantaneously on chart activation.
   - `FlagProSidebarPanel.tsx`:
     - Add global `مدل خروج (Exit Model)` `<select>` using `EXIT_STRATEGY_MODELS` alongside `slMode`.
     - Display `tr.rResult ?? tr.scaleOutAvgR` + matched rule/SL/Exit badge on chart trade rows.
     - Show clear info notice when `settings.zoneLock` is active explaining per-rule SL/Exit authority & sidebar filter bypass.
   - `ZoneLockRulesCard.tsx`:
     - Show each rule's `slMode` and `exitModel` badges cleanly + move-up/move-down priority buttons updating `zoneLock.rules`.
4. Run: `npx vitest run src/flagpro/__tests__/inspectTrade.test.ts src/flagpro/__tests__/zoneLock.test.ts src/flagpro/__tests__/zoneLockChart.test.ts src/flagpro/__tests__/zoneLockSummary.test.ts && npx tsc --noEmit`

---

## Task 9: Project Data Map Sync & Full End-to-End Verification

**Files:**
- Update `docs/data-map/*.md`:
  Run `node scripts/dataMapCheck.mjs` first to print exact missing/stale rows (clearing all 11 pre-existing drift rows plus every new reference added in Tasks 1–8), specifically checking:
  - `docs/data-map/exit-model.md` (add `engine/exitModelEvaluator.ts`, `FlagProSidebarPanel.tsx`, `ZoneLockRulesCard.tsx`, `tradeSimulator.ts`, `tradeLedger.ts`, `flagProCanvasLayer.ts`; update `Inconsistencies` now fixed!)
  - `docs/data-map/zone-lock.md` (add `ZoneLockRulesCard.tsx`, `smartProximityEngine.ts`, `mtfDataManager.ts`, `pipeline.ts`; update `FlagProSidebarPanel.tsx` row where `describeZoneLockFa` moved; remove resolved inconsistency!)
  - `docs/data-map/sl-modes.md`, `r-result.md`, `win-rate.md`, `trade-outcome.md`, `tp-levels.md`, `trade-setups.md`, `trade-ledger.md`, `weekly-stats.md`, `dashboard-breakdowns.md`, `node-boxes.md`, `node-type-key.md`, `equity-balance.md`, `dashboard-snapshot.md`, `optimizer.md`
  - **Shortcut tip:** Follow existing table format strictly (`| \`frontend/src/...\` | <role> | \`<symbol>\` | <note> |`) and ensure every symbol listed in the `Where` column actually exists in that file!

**Final Verification Commands (must run sequentially after all edits; ALL must pass 0 failures):**
1. Data-map integrity:
   ```powershell
   Push-Location "d:\work\tradingview\Pro-Charts\frontend"
   node scripts/dataMapCheck.mjs
   ```
   -> Must print **0 problems** (exit 0).
2. TypeScript compiler check:
   ```powershell
   npx tsc --noEmit
   ```
   -> Must exit `0`.
3. Full test suite:
   ```powershell
   npx vitest run
   ```
   -> Verify all Vitest test files and tests pass with 0 failures (`dataMap.test.js` must pass cleanly!). Note: if `smartOptimizer.test.ts` exceeds its `250 ms` timing assertion under parallel CPU load during the full suite, also verify it standalone:
   ```powershell
   npx vitest run src/flagpro/__tests__/smartOptimizer.test.ts
   ```
4. Production Vite build:
   ```powershell
   npm run build
   Pop-Location
   ```
   -> Must complete with 0 errors.
