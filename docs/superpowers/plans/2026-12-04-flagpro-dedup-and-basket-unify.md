# Deduplicated Strategy Categories & Unified Basket SL/TP Optimizer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate duplicate same-zone/same-trade-set rows across each Top-20 category (keeping the highest `netProfit` variant) and add a 1-click "یکپارچه‌سازی با بهترین SL/TP واحد" button to merge all basket rules into one rule with the highest-profit non-wiped `(SL, Exit)` pair.

**Architecture:** Keep `extractTopStrategies` completely untouched for backward compatibility. In `backtestAnalyzer.ts`, add Stage-1 per-list diversity capping by `(side, zones, session)` and Stage-2 per-category trade-set deduplication (`netProfit` winner) inside `extractStrategyCategories`, plus a pure `unifyBasketWithBestModels` evaluator reusing `computePortfolioSimulation` and `tradeMatchesZoneFilter`. Wire the unify button into `BacktestAnalyzerView.tsx`.

**Tech Stack:** TypeScript, React, Vitest.

**Spec:** `Pro-Charts/docs/superpowers/specs/2026-12-04-flagpro-dedup-and-basket-unify-design.md`

## Global Constraints

- Do NOT alter `extractTopStrategies` output or break `smartOptimizer.test.ts`.
- Do NOT change `singleNodeSim.ts` or `computePortfolioSimulation` math.
- Deduplication in `extractStrategyCategories` MUST run per risk category AFTER Stage-2 `riskClass` classification (never globally before Stage 2).
- Follow strict TDD: failing test -> verify failure -> minimal code -> verify pass -> full Vitest + `tsc` + `npm run build`.
- All UI text must be simple, trader-friendly Persian RTL.

## Review Focus

- `minStopPips > 0` causing two SL modes on identical `(zones, session, side)` to have different Stage-1 `tot` counts: Stage-1 `baseSetKey` MUST NOT include `tot` (`${sideIdx}|${zoneSig}|${sessIdx}`).
- Cross-category risk isolation: a high-profit high-DD variant must NOT evict a valid low-risk variant from `low` before Stage-2 classification.
- All-wiped or DD-cap-exceeded edge case in `unifyBasketWithBestModels`: non-wiped pairs always beat `accountWiped`, and DD cap is respected when feasible with clean fallback metadata.
- Mixed `grouping` modes across basket rules when unifying: expand exact matched `nodeTypeKey`s if groupings differ (unless a wildcard `[]` rule exists).
- Empty matched trade pool on unify: return `null` and keep existing basket untouched with a friendly notice.

---

### Task 1: Per-Category Deduplication (Highest Profit) & Stage-1 Diversity in `backtestAnalyzer.ts`

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts:660-1756`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/strategyCategories.test.ts`

**Interfaces:**
- Consumes: `searchStrategies`, `extractStrategyCategories`, `Stage1Candidate`, `Stage2Eval`, `strategyTieBreak`.
- Produces: deduplicated `low`, `medium`, `high`, `topProfit` lists in `extractStrategyCategories` keeping the highest-`netProfit` non-wiped variant per unique trade set inside each category.

- [ ] **Step 1: Write failing tests in `strategyCategories.test.ts`**

Add two distinct low-risk zones (`M5 SteadyA BU`, `M5 SteadyB BU`) to the ordering test so ordering does not depend on duplicate SL/TP clones of 1 zone, and add tests proving:
1. Inside each category (`low`, `medium`, `high`, `topProfit`), multiple `(slMode, exitModel)` variants of the exact same `(zones, TF, hours, side)` collapse to **1 row**, selecting the one with the highest `netProfit` in that category.
2. When `minStopPips > 0` filters some trades on `box_percent` (`tot` differs from `atr_buffer`), they still share `baseSetKey` and deduplicate to the higher-profit one.
3. Cross-category preservation: a zone whose `fixed_10r` is high-profit (`high` / `topProfit`) and whose `scale_out_be` is `low` risk keeps `scale_out_be` in `low` and `fixed_10r` in `topProfit`.
4. Stage-1 diversity: 15 variants of one dominant zone cannot crowd out a second distinct low-risk zone from `low`.

- [ ] **Step 2: Run Vitest on `strategyCategories.test.ts` to verify FAIL**

Run: `npx --prefix Pro-Charts/frontend vitest run src/flagpro/__tests__/strategyCategories.test.ts`
Expected: FAIL because duplicate `(SL, Exit)` variants of the same zone still appear in the category list.

- [ ] **Step 3: Implement Stage-1 diversity cap & Stage-2 per-category `dedupeCategoryByTradeSet` in `backtestAnalyzer.ts`**

1. Add `diversifyStage1?: boolean` parameter (default `false`; `true` in `extractStrategyCategories`, `false` in `extractTopStrategies`) and `baseSetKey: string` (`${sideIdx}|${zoneSig}|${sessIdx}`) on `Stage1Candidate`.
2. Add clean `tryInsertDiverseTop` / `insertDiverseTop` helpers inside `searchStrategies`: when `diversifyStage1` is true, enforce `maxPerBaseSet = 1` on `byScore`, `byProfit`, `byPf`, `byWr`, `byLowGl` and `maxPerBaseSet = 2` on `byLowRisk`, `byMedRisk`, `byHighRisk` (replacing the worst matching `baseSetKey` in-place when a strictly better candidate arrives).
3. In Stage 2 (`searchStrategies`), return `baseSigMap: Map<OptimizerProfile, string>` mapping each profile to `${subSetups.length}|${h1}|${h2}`.
4. In `extractStrategyCategories`, before `cut(...)`, deduplicate each category (`topProfit`, `low`, `medium`, `high`) using `dedupeCategoryByTradeSet(list, baseSigMap)` selecting `!accountWiped` first, then highest `netProfit`, then `oosConsistent` / `returnToDdRatio` / `profitFactor` / `strategyTieBreak`.

- [ ] **Step 4: Run Vitest across `strategyCategories.test.ts`, `smartOptimizer.test.ts`, and `dashboardBasketSync.test.ts`**

Run: `npx --prefix Pro-Charts/frontend vitest run src/flagpro/__tests__/strategyCategories.test.ts src/flagpro/__tests__/smartOptimizer.test.ts src/flagpro/__tests__/dashboardBasketSync.test.ts`
Expected: PASS (all tests green).

---

### Task 2: Pure `unifyBasketWithBestModels` & UI Button in `BacktestAnalyzerView.tsx`

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/backtestAnalyzer.ts`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx:2232-2285`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/analyzerSelection.test.ts`

**Interfaces:**
- Consumes: `tradeMatchesZoneFilter` (`../engine/zoneLock`), `computePortfolioSimulation`, `STOP_LOSS_MODES_ORDER`, `EXIT_STRATEGY_MODELS`.
- Produces: `UnifiedBasketResult` and `unifyBasketWithBestModels(...)` in `backtestAnalyzer.ts`, plus the «یکپارچه‌سازی با بهترین SL/TP واحد» button in `BacktestAnalyzerView.tsx`.

- [ ] **Step 1: Write failing tests in `analyzerSelection.test.ts`**

Add tests for `unifyBasketWithBestModels` and UI rendering:
1. Merges 3 duplicate-zone rules (same `M15`, same hours, same 3 zones, different `SL/TP`) into 1 rule and picks the `(slMode, exitModel)` pair with highest non-wiped `netProfit`.
2. Merges rules with differing zones/TFs/sides into 1 unified rule (widening `BUY` + `SELL` -> `ALL`, unioning TFs/hours/zones/profileKeys), and respects mixed `grouping` by expanding exact `nodeTypeKey`s.
3. Respects `lockedSlMode` / `lockedExitModel`, prefers non-wiped over `accountWiped`, and prefers pairs within `maxEquityDdCapPct` (with fallback flag `withinDdCap: false` if none fits).
4. Returns `null` cleanly when `basketRules` is empty or matched trades = `0`.
5. `BacktestAnalyzerView` renders the «یکپارچه‌سازی با بهترین SL/TP واحد» button when `basketRules.length > 1` and hides it when `basketRules.length <= 1`.

- [ ] **Step 2: Run Vitest on `analyzerSelection.test.ts` to verify FAIL**

Run: `npx --prefix Pro-Charts/frontend vitest run src/flagpro/__tests__/analyzerSelection.test.ts`
Expected: FAIL with missing `unifyBasketWithBestModels` export / missing button in markup.

- [ ] **Step 3: Implement `unifyBasketWithBestModels` in `backtestAnalyzer.ts` and wire button in `BacktestAnalyzerView.tsx`**

1. Implement `unifyBasketWithBestModels` cleanly in `backtestAnalyzer.ts`, reusing `tradeMatchesZoneFilter` and `computePortfolioSimulation`.
2. In `BacktestAnalyzerView.tsx`, add `handleUnifyBasket` and render the «یکپارچه‌سازی با بهترین SL/TP واحد» button in «سبد انتخابی فعلی» whenever `basketRules.length > 1`, updating `basketRules`, `basketOverrideMode` (`'per_rule'`), `selectedStrategy` (`null`), `zoneSources`, local union controls, and showing an informative Persian toast with before/after net profit and winning SL/TP.

- [ ] **Step 4: Run full frontend verification suite**

Run:
- `npx --prefix Pro-Charts/frontend tsc --noEmit`
- `npx --prefix Pro-Charts/frontend vitest run`
- `npm --prefix Pro-Charts/frontend run build`
Expected: 0 TypeScript errors, all Vitest suites pass, production Vite build succeeds.
