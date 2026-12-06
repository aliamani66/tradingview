# FlagPro Validation Lab (`Walk-Forward` & `Purged K-Fold`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Repo rule (`GEMINI.md`):** Do **NOT** run `git commit` or `git push` unless the user explicitly asks for it.

**Goal:** Build a bias-free Strategy Validation Lab tab (`آزمون اعتبارسنجی`) in the FlagPro dashboard with both `Walk-Forward` (`Rolling` & `Anchored`) and `Purged K-Fold` cross-validation on top of continuous backtest trades, replacing the unimplemented 80/20 `F-07` holdout design.

**Architecture:** All validation logic lives in a pure, deterministic TypeScript module (`frontend/src/flagpro/dashboard/validationLab.ts`) that consumes `rawAntiSlPool` setups and reuses existing simulation (`computePortfolioSimulation`), grouping (`buildNodeTypeTable`, `nodeGroupKeyOf`), zone matching (`tradeMatchesZoneFilter`), and smart analyzer (`extractStrategyCategories`, `pickDefaultCategory`, `buildRuleFromProfile`) primitives. A React tab (`DashboardValidationTab.tsx`) exposes editable/persisted period and threshold controls, `Rolling | Anchored` and `Walk-Forward | Purged K-Fold` views, `EquityCurveCanvas` multi-series comparison against baseline, and one-click export of stable zones to the dashboard basket.

**Tech Stack:** React, TypeScript, Vite, Vitest, Zustand/localStorage, existing FlagPro dashboard CSS & `EquityCurveCanvas`.

**Spec:** `docs/superpowers/specs/2026-12-05-flagpro-validation-lab-design.md`

## Global Constraints

- **Whole Dollars Only:** All dollar displays (`$`) in UI and text summaries MUST pass through `formatWholeDollar` (`dashboardFormat.ts`).
- **Real Boxes & Existing Primitives:** Never alter `backtest/runner.ts` or create synthetic trades; reuse `computePortfolioSimulation`, `buildNodeTypeTable`, `resolveEffectiveRForExitModel`, `extractStrategyCategories`, `pickDefaultCategory`, and `buildRuleFromProfile`.
- **No Unfiltered Fallback:** When a training slice selects `0` zones (or `0` non-`accountWiped` profiles in `smart_analyzer`), that test slice MUST take `0` trades (`$0`), never falling back to all zones.
- **No Sample Hiding:** Keep OOS slices/zones with `< 5` trades visible and mark them `نمونه کم`.
- **Configurable & Persistent:** All learning/test parameters (`trainDays`, `stepDays`, `kFolds`, `embargoHours`, `minTrainTrades`, `minTrainPf`, `stableMinSelectPct`, `stableMinOosWinPct`, `stableMinOosTrades`) are editable via numeric inputs (with quick presets) and persisted in `localStorage` (`flagpro_validation_lab_config_v1`).
- **Data Map Integrity:** Any new file using tracked numbers (`win-rate`, `net-profit`, `profit-factor`, `drawdown`, `equity-balance`, `optimizer`, etc.) MUST be registered in `docs/data-map/*.md` so `cd frontend && node scripts/dataMapCheck.mjs` exits `0`.
- **TDD:** Write failing tests first in `frontend/src/flagpro/__tests__/`, verify failure, implement minimal clean code, verify pass.

## Review Focus

1. **Zero-leakage purging on boundary/open trades (`purgeTrainingSetups`):** A training trade whose `resolvedExitMs >= testStartMs` (or is still open `!effectiveIsClosed`) must be purged in `Walk-Forward`, and any trade overlapping `[testStartMs, testEndMs)` (plus `embargoMs` after `testEndMs`) must be purged in `Purged K-Fold`—including across all 4 SL/exit tracks in `smart_analyzer` mode. (Pinned in Task 1.)
2. **Empty selected zone set in a training slice:** When `minTrainTrades` / `minTrainPf` produces `0` qualifying zones (or `extractStrategyCategories` yields only `accountWiped`), the OOS slice must return `0` trades and `$0`, never falling back to all zones. (Pinned in Task 2.)
3. **0-trade OOS slices in zone stability ratio:** Quiet OOS windows where a selected zone had `0` closed OOS trades must NOT enter `activeSelectedOosCount`, so low-frequency `M15`/`H1` zones are not marked unstable for 0-trade 2-week windows. (Pinned in Task 4.)
4. **Corrupt or extreme `localStorage` config values:** Invalid JSON, `NaN`, negative numbers, `kFolds < 2`, or `trainDays < 1` must sanitize safely to valid bounded values without crashes or division-by-zero. (Pinned in Task 1.)
5. **Insufficient history span or live non-run snapshot:** When `maxTimeMs - minTimeMs < trainDays + stepDays` (Walk-Forward) or `setups.length === 0`, return a clean insufficient-data result without throwing or mutating dashboard state. (Pinned in Task 3 & Task 4.)

---

### Task 1: Config Persistence, Fixed-Market Filter & Zero-Leakage Boundary Purging

**Files:**
- Create: `frontend/src/flagpro/dashboard/validationLab.ts`
- Test: `frontend/src/flagpro/__tests__/validationLabPurge.test.ts`

**Interfaces:**
- Consumes: `SimulatedTradeSetup`, `StopLossMode`, `ExitStrategyModel`, `ZoneFilterFields` (`../types`), `NodeGroupingMode` (`./nodeTypeTable`), `resolveEffectiveRForExitModel` (`../engine/exitModelEvaluator`), `tradeMatchesZoneFilter` (`../engine/zoneLock`), `DashboardMoneyConfig` (`./analyticsEngine`).
- Produces in `validationLab.ts`:
  - `LS_VALIDATION_LAB_CONFIG_KEY = 'flagpro_validation_lab_config_v1'`
  - `ValidationTestKind = 'walk_forward' | 'purged_kfold'`
  - `ValidationSelectionMode = 'pure_zones' | 'smart_analyzer'`
  - `WalkForwardSeriesKind = 'rolling' | 'anchored'`
  - `ValidationLabConfig` (includes `testKind`, `selectionMode`, `trainDays`, `stepDays`, `kFolds`, `embargoHours`, `minTrainTrades`, `minTrainPf`, `stableMinSelectPct`, `stableMinOosWinPct`, `stableMinOosTrades`, `grouping`, `lockSmartToMarketFilter`, `activeWfSeries`)
  - `DEFAULT_VALIDATION_LAB_CONFIG: ValidationLabConfig`
  - `sanitizeValidationConfig(raw: unknown): ValidationLabConfig`
  - `loadValidationConfig(): ValidationLabConfig`
  - `saveValidationConfig(cfg: ValidationLabConfig): void`
  - `FixedMarketFilter` (`allowedTfs: string[]`, `allowedHours: number[]`, `side: 'ALL' | 'BUY' | 'SELL'`, `grouping: NodeGroupingMode`, `slMode: StopLossMode`, `exitModel: ExitStrategyModel`)
  - `resolveTradeExitMs(setup: SimulatedTradeSetup, mode: ValidationSelectionMode, slMode: StopLossMode, exitModel: ExitStrategyModel): number` (returns `Infinity` when open or unresolved)
  - `purgeTrainingSetups(params: { pool: SimulatedTradeSetup[]; trainStartMs: number; testStartMs: number; testEndMs: number; kind: ValidationTestKind; embargoMs?: number; selectionMode: ValidationSelectionMode; slMode: StopLossMode; exitModel: ExitStrategyModel }): { train: SimulatedTradeSetup[]; test: SimulatedTradeSetup[]; purgedCount: number }`

- [x] **Step 1: Write failing tests in `frontend/src/flagpro/__tests__/validationLabPurge.test.ts`**

Cover:
1. `sanitizeValidationConfig` clamps invalid/negative/NaN/`kFolds < 2` values and corrupt `localStorage` JSON cleanly.
2. `resolveTradeExitMs`: returns exact `effectiveExitTimeMs` in `pure_zones` mode, `Infinity` for open trades, and max exit across all 4 SL modes + `scaleOut`/`beOnly`/fixed tracks (or `Infinity` if open in any track) in `smart_analyzer` mode.
3. `purgeTrainingSetups` for `walk_forward`: drops trades with `entryTimeMs < testStartMs` whose `resolvedExitMs >= testStartMs` or `Infinity`, keeping earlier closed trades and incrementing `purgedCount`.
4. `purgeTrainingSetups` for `purged_kfold`: keeps non-overlapping trades both before and after `[testStartMs, testEndMs)`, purges trades crossing into `[testStartMs, testEndMs)`, and drops post-test trades inside `[testEndMs, testEndMs + embargoMs)`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabPurge.test.ts`
Expected: FAIL (`Cannot find module '../dashboard/validationLab'`).

- [x] **Step 3: Implement config types, sanitizer/storage helpers, `resolveTradeExitMs`, and `purgeTrainingSetups` in `frontend/src/flagpro/dashboard/validationLab.ts`**

- [x] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabPurge.test.ts`
Expected: PASS (all cases green).

---

### Task 2: Pure-Zone & Smart-Analyzer Fold Selector and Single-Slice Evaluator

**Files:**
- Modify: `frontend/src/flagpro/dashboard/validationLab.ts`
- Test: `frontend/src/flagpro/__tests__/validationLabSelector.test.ts`

**Interfaces:**
- Consumes: Task 1 exports, `computePortfolioSimulation`, `DashboardMoneyConfig`, `EvaluatedMoneyTrade`, `classifyOutcome` (`./analyticsEngine`), `buildNodeTypeTable`, `nodeGroupKeyOf` (`./nodeTypeTable`), `extractStrategyCategories`, `pickDefaultCategory`, `loadAnalyzerRules` (`./backtestAnalyzer`), `buildRuleFromProfile` (`./BacktestAnalyzerView`), `RiskThresholds` (`./riskClasses`).
- Produces in `validationLab.ts`:
  - `SliceEvalSummary` (`trades`, `wins`, `losses`, `winRate`, `profitFactor`, `netMoney`, `maxDdPct`, `evaluatedTrades`, `setupToZoneKey`)
  - `selectSliceStrategy(params: { trainPool: SimulatedTradeSetup[]; market: FixedMarketFilter; moneyCfg: DashboardMoneyConfig; config: ValidationLabConfig; excludeH4Plus: boolean; riskThresholds: RiskThresholds }): { selectedZoneKeys: string[]; filter: ZoneFilterFields | null; effectiveSlMode: StopLossMode; effectiveExitModel: ExitStrategyModel }`
  - `evaluateSliceFilter(params: { testPool: SimulatedTradeSetup[]; filter: ZoneFilterFields | null; market: FixedMarketFilter; moneyCfg: DashboardMoneyConfig; slMode: StopLossMode; exitModel: ExitStrategyModel }): SliceEvalSummary`

- [x] **Step 1: Write failing tests in `frontend/src/flagpro/__tests__/validationLabSelector.test.ts`**

Cover:
1. `pure_zones` selects only zones meeting `total >= minTrainTrades && profitFactor >= minTrainPf && netMoney > 0` under fixed `market` (`slMode`, `exitModel`, `allowedHours`, `allowedTfs`, `side`).
2. When 0 zones qualify, `selectSliceStrategy` returns `selectedZoneKeys: []` and `filter: null`, and `evaluateSliceFilter` returns `0` trades and `$0` `netMoney` (never falls back to all zones).
3. `smart_analyzer` mode calls `extractStrategyCategories` + `pickDefaultCategory`, ignores `accountWiped` profiles, honors `lockSmartToMarketFilter` when enabled, and uses `loadAnalyzerRules().minSample` cleanly without peeking outside `trainPool`.

- [x] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabSelector.test.ts`
Expected: FAIL (`selectSliceStrategy` / `evaluateSliceFilter` not exported).

- [x] **Step 3: Implement `selectSliceStrategy` and `evaluateSliceFilter` in `frontend/src/flagpro/dashboard/validationLab.ts`**

Note: In `pure_zones`, build a single `ZoneFilterFields` with `selectedZoneKeys` and `market`'s `allowedTfs`, `allowedHours`, `side`, `grouping` when `selectedZoneKeys.length > 0`, or `null` when empty (where `null` inside `evaluateSliceFilter` means `0` trades!). For baseline evaluation, pass a filter with `selectedZoneKeys: []` + `allowAllZones` flag (or filter `testPool` directly by `allowedTfs`, `allowedHours`, `side`). Keep that distinction explicit via a helper `filterTestSetupsByMarket`.

- [x] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabSelector.test.ts`
Expected: PASS.

---

### Task 3: Walk-Forward Engine (`Rolling` & `Anchored` + Baseline + Stitched OOS Equity)

**Files:**
- Modify: `frontend/src/flagpro/dashboard/validationLab.ts`
- Test: `frontend/src/flagpro/__tests__/validationLabWalkForward.test.ts`

**Interfaces:**
- Consumes: Task 1 & Task 2 exports, `computePortfolioSimulation`, `PortfolioSimulationResult` (`./analyticsEngine`).
- Produces in `validationLab.ts`:
  - `ValidationSliceRow` (`index`, `label`, `trainStartMs`, `trainEndMs`, `testStartMs`, `testEndMs`, `trainTrades`, `purgedCount`, `selectedZoneKeys`, `strategy: SliceEvalSummary`, `baseline: SliceEvalSummary`, `lowSample: boolean`)
  - `WalkForwardSeriesResult` (`kind: WalkForwardSeriesKind`, `steps: ValidationSliceRow[]`, `oosSim: PortfolioSimulationResult`, `profitableSteps: number`, `totalSteps: number`, `totalPurged: number`, `stabilityRows: ZoneStabilityRow[]`, `stableZoneKeys: string[]`)
  - `WalkForwardResult` (`status: 'ready' | 'insufficient_data' | 'empty'`, `reasonFa?: string`, `oosStartMs: number`, `oosEndMs: number`, `rolling: WalkForwardSeriesResult`, `anchored: WalkForwardSeriesResult`, `baselineSim: PortfolioSimulationResult`, `summaryLinesFa: string[]`)
  - `runWalkForwardValidation(params: { pool: SimulatedTradeSetup[]; minTimeMs: number; maxTimeMs: number; market: FixedMarketFilter; moneyCfg: DashboardMoneyConfig; config: ValidationLabConfig; excludeH4Plus: boolean; riskThresholds: RiskThresholds }): WalkForwardResult`

- [x] **Step 1: Write failing tests in `frontend/src/flagpro/__tests__/validationLabWalkForward.test.ts`**

Cover:
1. Returns `insufficient_data` cleanly when `maxTimeMs - minTimeMs < (trainDays + stepDays) * DAY_MS` or `pool.length === 0`.
2. On a deterministic 5-month synthetic dataset (`trainDays: 60`, `stepDays: 30`), produces 3 disjoint OOS steps for both `rolling` (`[t-60d, t)`) and `anchored` (`[minTimeMs, t)`), where `rolling` drops a stale Month-1-only zone once Month 1 leaves the 60-day window while `anchored` retains it.
3. Stitched `oosSim` passes all OOS trades across steps once through `computePortfolioSimulation` chronologically (using each step's `slMode`/`exitModel` via per-trade rules when `smart_analyzer` swapped models), matching the exact sum of OOS trades, and compares fairly against `baselineSim` over `[oosStartMs, oosEndMs)`.
4. Boundary trade overlapping `testStartMs` is purged from training and counted in `purgedCount`.

- [x] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabWalkForward.test.ts`
Expected: FAIL.

- [x] **Step 3: Implement `runWalkForwardValidation` (and shared `buildZoneStabilityRows` stub/implementation) in `frontend/src/flagpro/dashboard/validationLab.ts`**

- [x] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabWalkForward.test.ts`
Expected: PASS.

---

### Task 4: Purged K-Fold Engine, Cross-Slice Zone Stability & Stable-Basket Builder

**Files:**
- Modify: `frontend/src/flagpro/dashboard/validationLab.ts`
- Test: `frontend/src/flagpro/__tests__/validationLabPurgedKFold.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 2, Task 3 exports, `ZoneFilterRule` (`../types`).
- Produces in `validationLab.ts`:
  - `ZoneStabilityStatus = 'stable' | 'mixed' | 'unstable'`
  - `ZoneStabilityRow` (`zoneKey`, `selectedCount`, `totalSlices`, `selectedPct`, `activeSelectedOosCount`, `profitableOosCount`, `oosWinSlicesPct`, `oosTrades`, `oosWinRate`, `oosProfitFactor`, `oosNetMoney`, `status: ZoneStabilityStatus`)
  - `PurgedKFoldResult` (`status: 'ready' | 'insufficient_data' | 'empty'`, `reasonFa?: string`, `folds: ValidationSliceRow[]`, `oosSim: PortfolioSimulationResult`, `baselineSim: PortfolioSimulationResult`, `profitableFolds: number`, `totalFolds: number`, `totalPurged: number`, `stabilityRows: ZoneStabilityRow[]`, `stableZoneKeys: string[]`, `summaryLinesFa: string[]`)
  - `buildZoneStabilityRows(slices: ValidationSliceRow[], config: ValidationLabConfig): ZoneStabilityRow[]`
  - `runPurgedKFoldValidation(params: { pool: SimulatedTradeSetup[]; minTimeMs: number; maxTimeMs: number; market: FixedMarketFilter; moneyCfg: DashboardMoneyConfig; config: ValidationLabConfig; excludeH4Plus: boolean; riskThresholds: RiskThresholds }): PurgedKFoldResult`
  - `buildBasketRuleFromStableZones(params: { stableZoneKeys: string[]; market: FixedMarketFilter; sourceLabel: string }): ZoneFilterRule | null`

- [x] **Step 1: Write failing tests in `frontend/src/flagpro/__tests__/validationLabPurgedKFold.test.ts`**

Cover:
1. Splits `[minTimeMs, maxTimeMs + 1)` into `kFolds` equal slices, purges boundary-overlapping trades in each fold, and aggregates non-overlapping OOS results across all `K` folds.
2. `buildZoneStabilityRows`: excludes 0-trade OOS slices from `activeSelectedOosCount` (so a selected zone with 0 trades in 2 of 4 slices and +money in 2 of 2 active slices achieves `100%` active OOS win rate rather than `50%`), enforces `activeSelectedOosCount >= 2` and `oosTrades >= config.stableMinOosTrades` (default `5`), and classifies `stable` / `mixed` / `unstable` accurately.
3. `buildBasketRuleFromStableZones`: produces a valid `ZoneFilterRule` matching `market.slMode`, `market.exitModel`, `market.allowedHours`, `market.allowedTfs`, `market.side`, `market.grouping`, and `stableZoneKeys` (returns `null` if `stableZoneKeys` is empty).
4. Insufficient data (`pool.length === 0` or `maxTimeMs <= minTimeMs`) returns `insufficient_data` / `empty` without throwing.

- [x] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabPurgedKFold.test.ts`
Expected: FAIL.

- [x] **Step 3: Implement `buildZoneStabilityRows`, `runPurgedKFoldValidation`, and `buildBasketRuleFromStableZones` in `frontend/src/flagpro/dashboard/validationLab.ts`**

- [x] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabPurgedKFold.test.ts`
Expected: PASS.

---

### Task 5: Dashboard Sidebar Tab, `DashboardValidationTab.tsx`, & `FlagProDashboardApp.tsx` Wiring

**Files:**
- Modify: `frontend/src/flagpro/dashboard/dashboardTypes.ts:3-15`
- Modify: `frontend/src/flagpro/dashboard/DashboardSidebar.tsx:31-36`
- Create: `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx`
- Modify: `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx`
- Test: `frontend/src/flagpro/__tests__/validationLabUiSource.test.ts`

**Interfaces:**
- Consumes: `validationLab.ts` exports, `EquityCurveCanvas` (`./EquityCurveCanvas`), `formatWholeDollar` (`./dashboardFormat`), `MARKET_SESSION_PRESETS`, `EXIT_STRATEGY_MODELS`, `STOP_LOSS_MODES_ORDER`, `FpNumberField` (`./FpNumberField`), `useFlagProStore`/dashboard basket handlers (`setBasketRules`, `setZoneSources`, `setBasketOverrideMode`, `setAnalyzerFilter`, `setTablesUseActiveFilter`).
- Produces:
  - `'validation'` in `DashboardTabId` and `NAV_GROUPS[0].items` (`آزمون اعتبارسنجی`) right next to `'analyzer'`.
  - `DashboardValidationTab` React component with:
    - Editable numeric inputs + quick preset chips for `trainDays`, `stepDays`, `kFolds`, `embargoHours`, `minTrainTrades`, `minTrainPf`, and stability thresholds (`stableMinSelectPct`, `stableMinOosWinPct`, `stableMinOosTrades`), persisted automatically via `saveValidationConfig`.
    - Selectors for `testKind` (`گام‌به‌گام Walk-Forward` | `تکه‌های پراکنده Purged K-Fold`), `selectionMode` (`انتخاب خالص نواحی` | `تحلیلگر هوشمند کامل`), and fixed market controls (Session preset, `SL`, `Exit`, TFs, Side, Grouping).
    - Summary cards (`Rolling OOS` | `Anchored OOS` | `همهٔ نواحی` in Walk-Forward; `OOS کل تکه‌ها` | `همهٔ نواحی` in Purged K-Fold), `EquityCurveCanvas` multi-series chart (Walk-Forward) / per-fold bar summary (Purged K-Fold), plain Persian conclusion block, `Rolling | Anchored` switcher for detailed step/stability tables, and **«ساخت سبد از نواحی پایدار»** button (enabled in `pure_zones` when `stableZoneKeys.length > 0`).
    - All `$` values formatted through `formatWholeDollar`.

- [x] **Step 1: Write failing source-verification tests in `frontend/src/flagpro/__tests__/validationLabUiSource.test.ts`**

Verify:
1. `dashboardTypes.ts` includes `'validation'` in `DashboardTabId`.
2. `DashboardSidebar.tsx` includes item `{ id: 'validation', label: 'آزمون اعتبارسنجی' ... }`.
3. `DashboardValidationTab.tsx` imports and uses `formatWholeDollar` for all dollar displays (and has no `.toFixed(` on `$` values), renders both `Walk-Forward` and `Purged K-Fold` modes, includes editable inputs for `trainDays`, `stepDays`, `kFolds`, `minTrainTrades`, `minTrainPf`, `Rolling | Anchored` switcher, and the `ساخت سبد از نواحی پایدار` action.
4. `FlagProDashboardApp.tsx` renders `<DashboardValidationTab ... />` when `activeTab === 'validation'`.

- [x] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabUiSource.test.ts`
Expected: FAIL.

- [x] **Step 3: Add `'validation'` to `dashboardTypes.ts` & `DashboardSidebar.tsx`, create `DashboardValidationTab.tsx`, and wire it in `FlagProDashboardApp.tsx`**

Note: In `FlagProDashboardApp.tsx`, compute `baseValidationPool = useMemo(() => excludeH4Plus ? rawAntiSlPool.filter(...) : rawAntiSlPool, ...)` and pass a clean `onApplyStableBasket(rule)` callback that mirrors existing basket updates (`setBasketRules([rule])`, `setZoneSources(...)`, `setBasketOverrideMode('per_rule')`, `setAnalyzerFilter(filterFromBasketRules([rule]))`, `setTablesUseActiveFilter(true)`, toast notification).

- [x] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run src/flagpro/__tests__/validationLabUiSource.test.ts`
Expected: PASS.

---

### Task 6: Data Map (`docs/data-map/`), Docs (`NEXT_TASKS.md`, `FLAGPRO_FEATURES_LOG.md`), and Final Verification

**Files:**
- Modify: relevant `docs/data-map/*.md` files reported by `dataMapCheck.mjs` (plus `docs/data-map/README.md` if adding a topic or updating tables)
- Modify: `docs/NEXT_TASKS.md` (update `F-07` status to completed `[✓]` referencing this spec & plan, noting replacement of 80/20 holdout)
- Modify: `docs/FLAGPRO_FEATURES_LOG.md` (add numbered entry for the Validation Lab feature)

- [x] **Step 1: Run `dataMapCheck.mjs` to discover every tracked number touched by `validationLab.ts` and `DashboardValidationTab.tsx`**

Run: `cd frontend && node scripts/dataMapCheck.mjs`
Expected: Lists any missing rows in `docs/data-map/*.md`.

- [x] **Step 2: Update `docs/data-map/*.md` tables cleanly and re-run `dataMapCheck.mjs`**

Run: `cd frontend && node scripts/dataMapCheck.mjs`
Expected: Exit code `0` (zero errors/mismatches).

- [x] **Step 3: Update `docs/FLAGPRO_FEATURES_LOG.md` and `docs/NEXT_TASKS.md`**

- [x] **Step 4: Run full frontend checks (`tsc --noEmit`, all validation tests, full `vitest run` and `npm run build`)**

Run:
1. `cd frontend && npx tsc --noEmit`
2. `cd frontend && npx vitest run src/flagpro/__tests__/validationLabPurge.test.ts src/flagpro/__tests__/validationLabSelector.test.ts src/flagpro/__tests__/validationLabWalkForward.test.ts src/flagpro/__tests__/validationLabPurgedKFold.test.ts src/flagpro/__tests__/validationLabUiSource.test.ts src/flagpro/__tests__/dataMap.test.js`
3. `cd frontend && npm run build`

Expected: Typecheck `0` errors, all targeted + `dataMap` tests pass, Vite production build succeeds. (Also run full `npx vitest run` before final handoff, noting `N-11` timing tests if any flake.)

## وضعیت اجرا

- ✅ **پلن کامل شد (۲۰۲۶-۱۲-۰۶).** Task 6: `dataMapCheck` خروج ۰ (بدون ردیف گمشده)، `tsc --noEmit` صفر خطا، ۴۵ تست اعتبارسنجی/dataMap سبز، build موفق. در `vitest` کامل یک‌بار ۴ خطا دیده شد که هر ۳ فایل غیرمرتبط (backtestApi/backtestSettings/directionConsistency) در اجرای مجدد سبز شدند و `smartOptimizer` فقط تست زمانی (N-11) زیر فشار سوییت flake کرد و مستقل پاس شد. `NEXT_TASKS.md` (F-07 ✓) و لاگ ۶۳ به‌روزرسانی شد.
- Task 5 کامل شد: تب «آزمون اعتبارسنجی» (`DashboardValidationTab.tsx`) با سایدبار و `DashboardTabId='validation'`، کنترل‌های پارامتر (trainDays/stepDays/kFolds/embargo/minTrainTrades/minTrainPf/آستانه‌های پایداری) با ذخیره در `flagpro_validation_lab_config_v1`، بازار ثابت (سشن/تایم‌فریم/جهت/SL/Exit)، نمودار EquityCurve سه‌سری Rolling/Anchored/مبنا برای Walk-Forward و نمودار میله‌ای فولدها برای Purged K-Fold، جدول گام/فولد و پایداری نواحی، نتیجهٔ فارسی `summaryLinesFa` و دکمهٔ «ساخت سبد از نواحی پایدار» وصل به `FlagProDashboardApp` (الگوی سبد خودکار + توست). همهٔ مبالغ از `formatWholeDollar`؛ تست منبع `validationLabUiSource.test.ts` ابتدا قرمز و بعد سبز (۴ پاس)؛ `tsc` صفر خطا؛ `dataMapCheck` خروج ۰ (۱۰ ردیف جدید در data-map). بعدی: Task 6 (لاگ ۶۲ + چک‌های کامل).
- Task 4 کامل شد: موتور Purged K-Fold (`runPurgedKFoldValidation` + `PurgedKFoldResult`)، `buildZoneStabilityRows` واقعی (حذف اسلایس‌های ۰-تراکنش از `activeSelectedOosCount`، حداقل‌های نمونه، وضعیت stable/mixed/unstable) و `buildBasketRuleFromStableZones` در `dashboard/validationLab.ts`؛ مسیر Walk-Forward هم به پیاده‌سازی واقعی و `stableZoneKeys` وصل شد. ۱۲ تست سبز در `validationLabPurgedKFold.test.ts`؛ گیت‌های `tsc` و `dataMapCheck` پاس؛ لاگ ۶۱. بعدی: Task 5.
- Task 1 کامل شد: `dashboard/validationLab.ts` (sanitize/storage/`resolveTradeExitMs`/`purgeTrainingSetups`) + ۱۰ تست سبز در `validationLabPurge.test.ts`؛ گیت‌های `tsc` و `dataMapCheck` پاس. بعدی: Task 2.
- Task 3 کامل شد: موتور Walk-Forward (`runWalkForwardValidation` + `ValidationSliceRow`/`WalkForwardSeriesResult`/`WalkForwardResult` + استاب `buildZoneStabilityRows`) در `dashboard/validationLab.ts`؛ ۷ تست سبز در `validationLabWalkForward.test.ts` (insufficient_data بدون throw، ۳ گام OOS مجزا rolling/anchored، حذف زون Month-1 در پنجره‌ی rolling، oosSim دوخته‌شده با مجموع دقیق، پالایش معامله مرزی و smart_analyzer با مدل‌های سواپ‌شده هر گام)؛ گیت‌های `tsc` و `dataMapCheck` پاس؛ لاگ ۶۰. بعدی: Task 4.
- Task 2 کامل شد: `selectSliceStrategy` + `evaluateSliceFilter` + `filterTestSetupsByMarket` در `dashboard/validationLab.ts`؛ ۸ تست سبز در `validationLabSelector.test.ts` (pure_zones، فیلتر null=صفر معامله، baseline بازار-فقط، smart_analyzer/accountWiped/lock)؛ گیت‌های `tsc` و `dataMapCheck` پاس (۷ ردیف در data-map ثبت شد)؛ لاگ ۵۹. بعدی: Task 3.
