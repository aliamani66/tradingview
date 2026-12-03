# FlagPro Risk Categories + Weekly Stats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The smart analyzer ("بررسی هوشمند") shows four tabs (low risk, medium risk, high risk, most profitable), each with its own ranking, plus weekly statistics on every strategy and every zone; the risk limits are editable settings.

**Architecture:** Two small pure modules come first (weekly statistics, risk classification). The existing two-stage optimizer in `backtestAnalyzer.ts` gets a second entry point, `extractStrategyCategories`, that shares the search core with `extractTopStrategies`, adds two stage-1 quota lists, and classifies the stage-2 results. The node-type table gets the same weekly/risk fields. The views only render what the pure functions return.

**Tech Stack:** React + TypeScript + Vite, Vitest. All work is under `frontend/src/flagpro/`.

**Spec:** `docs/superpowers/specs/2026-12-03-flagpro-risk-categories-weekly-design.md` (Persian). Read it before starting; where this plan and the spec disagree, the spec wins. Project orientation: `CLAUDE.md` in the repo root.

## Global Constraints

- Work on a new local branch `feat/flagpro-risk-categories` created from `main`. Never push.
- Test first: write the failing test, see it fail, then implement. One local commit per task; commit message in English, body says why; end it with `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Do not change box/zigzag detection, `engine/singleNodeSim.ts`, or any number produced by `computePortfolioSimulation`.
- `extractTopStrategies` keeps its signature and its output for the same input: every existing test in `__tests__/smartOptimizer.test.ts` stays green **unchanged**.
- Do not loosen any speed-test ceiling ("2,000 trades under 250 ms" in `smartOptimizer.test.ts`, "20 000 trades under 200 ms" in `dashboardNodeTypes.test.ts`). Both can be red under full-suite load on this machine independent of this work; judge them by running the file alone.
- Week = UTC calendar week starting Monday; a trade belongs to the week of its `entryTimeMs`. Only closed trades count. A week without trades is not a bad week.
- Risk is decided by exact stage-2 numbers: `kpis.winRate`, `kpis.maxEquityDdPct`, and active weeks.
- Default limits: low risk = win rate >= 60, equity drawdown <= 5, active weeks >= 3; medium risk = win rate >= 50, equity drawdown <= 12, active weeks >= 2.
- UI text is Persian, plain, no jargon. Use the labels given in the tasks verbatim.
- Do not judge logic from locally stored data; use small hand-made cases. Vitest hides `console.log`.
- Leave `frontend/src/__probe__.test.ts` and `frontend/vitest.probe.config.ts` alone.
- Commands (run from `frontend/`): `npx vitest run src/flagpro/__tests__/<file>.test.ts`, `npx tsc --noEmit`. Run the full suite only once, in Task 7.

## Suggested model per task (owner wants cheap models where possible)

| Task | Model | Depends on |
|---|---|---|
| 1 Weekly stats | haiku | - |
| 2 Risk limits + classification + settings storage | haiku | - |
| 3 `collectTrades` option | sonnet | - |
| 4 `extractStrategyCategories` | sonnet | 1, 2, 3 |
| 5 Node-type table fields | sonnet | 1, 2 |
| 6 Analyzer view (tabs, sort, settings) | sonnet | 4 |
| 7 Node table view + features log + final checks | haiku | 5, 6 |

Tasks 1, 2, 3 can run in parallel; then 4 and 5 in parallel.

## Review Focus

1. Settings saved before this change (no `risk` field in `flagpro_analyzer_rules_v1`) load with the default limits and nothing else changes. -> test in Task 2.
2. All trades at one moment / inside one week: `totalWeeks` is 1, nothing divides by zero, every strategy lands in high risk. -> tests in Tasks 1 and 4.
3. A category with no strategies: its tab shows the empty message and the default tab is the first non-empty one. -> test of `pickDefaultCategory` in Task 6.
4. Contradictory limits typed by the owner (medium win rate above low win rate, medium drawdown below low drawdown): the medium value is pulled to the low value and the input shows the corrected value. -> test in Task 2, wiring in Task 6.
5. A zone with only open trades: weekly numbers are 0, `zoneDdPct` and `riskClass` are `null`, the view shows "—". -> test in Task 5, rendering in Task 7.

---

### Task 1: Weekly statistics

**Files:**
- Modify: `frontend/src/flagpro/dashboard/analyticsEngine.ts` (add near `buildPeriodBreakdowns`, ~line 1223; `byWeek` at ~1291 reuses the new helper)
- Test: create `frontend/src/flagpro/__tests__/weeklyStats.test.ts`

**Interfaces:**
- Produces:

```ts
export function weekStartMsUtc(ms: number): number; // 00:00 UTC of the Monday of that week
export interface WeeklyStats {
  activeWeeks: number;
  profitableWeeks: number;
  totalWeeks: number;
  worstWeekMoney: number;
  profitableWeeksPct: number | null;
}
export function computeWeeklyStats(
  trades: EvaluatedMoneyTrade[],
  rangeFromMs: number,
  rangeToMs: number
): WeeklyStats;
```

- [ ] **Step 1: Write the failing tests** in `weeklyStats.test.ts`. Build `EvaluatedMoneyTrade` objects with only the fields the function reads (`setup.entryTimeMs`, `netMoney`, `isClosed`), cast with `as EvaluatedMoneyTrade`. Use `Date.UTC(2026, 0, 5)` (a Monday) as week 1.
  - `weekStartMsUtc`: Monday 00:00 -> itself; Sunday 2026-01-11 23:59 -> `Date.UTC(2026,0,5)`; Monday 2026-01-12 00:00 -> `Date.UTC(2026,0,12)`.
  - "a week without trades is not counted": trades in weeks 1, 2 and 4 with week sums `+8`, `-4`, `+2`, range = week 1 .. week 4 -> `{ activeWeeks: 3, profitableWeeks: 2, totalWeeks: 4, worstWeekMoney: -4, profitableWeeksPct: 66.7 }`.
  - "open trades are not counted": add a trade with `isClosed: false`, `netMoney: -100` in week 3 -> same result as above.
  - "worst week can be positive": week sums `+8`, `+2` -> `worstWeekMoney: 2`, `profitableWeeksPct: 100`.
  - "week sum of exactly 0 is active but not profitable": `+4` and `-4` in one week -> `activeWeeks: 1, profitableWeeks: 0`.
  - "no trades": `[]` with a 3-week range -> `{ activeWeeks: 0, profitableWeeks: 0, totalWeeks: 3, worstWeekMoney: 0, profitableWeeksPct: null }`.
  - "range inside one week": `rangeFromMs === rangeToMs` -> `totalWeeks: 1`.
  - "invalid range": `rangeToMs < rangeFromMs` -> `totalWeeks: 0`.
- [ ] **Step 2: Run** `npx vitest run src/flagpro/__tests__/weeklyStats.test.ts` — expected: FAIL (functions not exported).
- [ ] **Step 3: Implement** both functions. `isClosed === false` means open; `undefined` counts as closed (same convention as the rest of the file). `totalWeeks = (weekStartMsUtc(rangeToMs) - weekStartMsUtc(rangeFromMs)) / 604_800_000 + 1`. `worstWeekMoney` and week sums rounded to 2 decimals, `profitableWeeksPct` to 1 decimal.
- [ ] **Step 4: Make `byWeek` use `weekStartMsUtc`** for its key; the key and label strings must stay exactly as they are now (`YYYY-MM-DD` of the Monday).
- [ ] **Step 5: Run** the new file and `npx vitest run src/flagpro/__tests__/dashboardAnalytics.test.ts` — expected: PASS.
- [ ] **Step 6: Commit** ("Analytics: shared weekly statistics helper").

### Task 2: Risk limits, classification, settings storage

**Files:**
- Create: `frontend/src/flagpro/dashboard/riskClasses.ts`
- Modify: `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` (`AnalyzerRulesConfig`, `loadAnalyzerRules`, ~lines 1514-1548)
- Test: create `frontend/src/flagpro/__tests__/riskClasses.test.ts`

**Interfaces:**
- Produces (in `riskClasses.ts`):

```ts
export type RiskClass = 'low' | 'medium' | 'high';
export interface RiskThresholds {
  lowMinWinRate: number; lowMaxEquityDdPct: number; lowMinActiveWeeks: number;
  medMinWinRate: number; medMaxEquityDdPct: number; medMinActiveWeeks: number;
}
export const DEFAULT_RISK_THRESHOLDS: RiskThresholds; // 60, 5, 3, 50, 12, 2
export function sanitizeRiskThresholds(raw: Partial<RiskThresholds> | undefined | null): RiskThresholds;
export function classifyRisk(
  m: { winRate: number; maxDdPct: number; activeWeeks: number; accountWiped?: boolean },
  t: RiskThresholds
): RiskClass;
export const RISK_CLASS_LABELS_FA: Record<RiskClass, string>; // low: 'کم‌ریسک', medium: 'ریسک متوسط', high: 'پرریسک'
```

- Produces (in `backtestAnalyzer.ts`): `AnalyzerRulesConfig` gains `risk: RiskThresholds`; `loadAnalyzerRules()` always returns it sanitized.

- [ ] **Step 1: Write the failing tests** in `riskClasses.test.ts`:
  - `classifyRisk` with defaults: `{winRate:60, maxDdPct:5, activeWeeks:3}` -> `'low'` (limits are inclusive); `{59.9, 5, 3}` -> `'medium'`; `{60, 5.1, 3}` -> `'medium'`; `{60, 5, 2}` -> `'medium'`; `{50, 12, 2}` -> `'medium'`; `{49.9, 1, 9}` -> `'high'`; `{90, 12.1, 9}` -> `'high'`; `{100, 0, 1}` -> `'high'`; `{90, 1, 9, accountWiped:true}` -> `'high'`.
  - `sanitizeRiskThresholds(undefined)` equals `DEFAULT_RISK_THRESHOLDS`.
  - Invalid values fall back to the default of that field: `{ lowMinWinRate: NaN, lowMaxEquityDdPct: -3, lowMinActiveWeeks: 0 }` -> `60, 5, 3`.
  - Ranges: win rates clamp to 0..100, drawdowns to 0.1..100, weeks are integers 1..52 (`2.7` -> `3`).
  - Consistency: `{ lowMinWinRate: 55, medMinWinRate: 70 }` -> `medMinWinRate: 55`; `{ lowMaxEquityDdPct: 8, medMaxEquityDdPct: 4 }` -> `medMaxEquityDdPct: 8`; `{ lowMinActiveWeeks: 2, medMinActiveWeeks: 5 }` -> `medMinActiveWeeks: 2`.
  - Storage (stub `globalThis.localStorage` with a small in-memory object if the test environment has none): after `localStorage.setItem('flagpro_analyzer_rules_v1', JSON.stringify({ excludeH4Plus: false, minSample: 5 }))`, `loadAnalyzerRules()` returns `excludeH4Plus: false`, `minSample: 5` and `risk` equal to the defaults; after `saveAnalyzerRules({...rules, risk: {...DEFAULT_RISK_THRESHOLDS, lowMinWinRate: 65}})`, `loadAnalyzerRules().risk.lowMinWinRate` is `65`.
- [ ] **Step 2: Run** the file — expected: FAIL.
- [ ] **Step 3: Implement** `riskClasses.ts`, then extend `AnalyzerRulesConfig` / `loadAnalyzerRules` (both return paths). `riskClasses.ts` must not import from `backtestAnalyzer.ts`.
- [ ] **Step 4: Fix compile errors** at the existing `saveAnalyzerRules({...})` call sites in `BacktestAnalyzerView.tsx` (~lines 122, 141, 151) by passing `risk: loadAnalyzerRules().risk` for now (Task 6 replaces this with state). Run `npx tsc --noEmit` — expected: no errors.
- [ ] **Step 5: Run** the new file — expected: PASS.
- [ ] **Step 6: Commit** ("Analyzer: risk limits, risk classification and their stored settings").

### Task 3: `collectTrades` option of the portfolio simulation

**Files:**
- Modify: `frontend/src/flagpro/dashboard/analyticsEngine.ts` (`computePortfolioSimulation`, starts ~line 638; `evaluatedTrades` is filled only inside `if (!opts?.kpisOnly)` at ~841-870)
- Test: `frontend/src/flagpro/__tests__/dashboardAnalytics.test.ts` (add a `describe`)

**Interfaces:**
- Produces: `opts?: { kpisOnly?: boolean; alreadySorted?: boolean; collectTrades?: boolean }`. With `kpisOnly: true, collectTrades: true` the returned `evaluatedTrades` is filled exactly as without `kpisOnly`, `curve` stays `[]`.

- [ ] **Step 1: Write the failing test.** Reuse the setup builder already in that test file. With one input of at least 6 trades (wins, losses, one open):
  - `a = computePortfolioSimulation(setups, cfg)`; `b = computePortfolioSimulation(setups, cfg, { kpisOnly: true, collectTrades: true })`; `c = computePortfolioSimulation(setups, cfg, { kpisOnly: true })`.
  - `expect(b.kpis).toEqual(a.kpis)`; `expect(c.kpis).toEqual(a.kpis)`.
  - `expect(b.curve).toEqual([])`.
  - `expect(b.evaluatedTrades.map(t => [t.setup.id, t.netMoney, t.isClosed]))` equals the same map of `a.evaluatedTrades`.
  - `expect(c.evaluatedTrades).toEqual([])` (today's behaviour is kept).
- [ ] **Step 2: Run** the file — expected: the new test FAILS (`b.evaluatedTrades` is empty).
- [ ] **Step 3: Implement.** Push the evaluated trade when `!opts?.kpisOnly || opts?.collectTrades`; keep every curve/equity-point block behind `!opts?.kpisOnly`. If the trade object needs values that are only computed on the non-`kpisOnly` path, compute them when `collectTrades` is set; do not change any KPI arithmetic.
- [ ] **Step 4: Run** `dashboardAnalytics.test.ts` and `smartOptimizer.test.ts` — expected: PASS.
- [ ] **Step 5: Commit** ("Portfolio simulation: collectTrades returns per-trade results without building the curve").

### Task 4: `extractStrategyCategories`

**Files:**
- Modify: `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` (`OptimizerProfile` ~476, `OptimizerDebug` ~585, `extractTopStrategies` ~593-1471)
- Test: create `frontend/src/flagpro/__tests__/strategyCategories.test.ts` (copy the helpers `makeSlMode`, `makeSetup`, `BASE_MONEY_CFG` from the top of `smartOptimizer.test.ts`)

**Interfaces:**
- Consumes: `computeWeeklyStats`, `weekStartMsUtc` (Task 1); `RiskThresholds`, `RiskClass`, `classifyRisk`, `DEFAULT_RISK_THRESHOLDS` (Task 2); `collectTrades` (Task 3).
- Produces:

```ts
// new fields on OptimizerProfile
riskClass: RiskClass;
activeWeeks: number;
profitableWeeks: number;
totalWeeks: number;
worstWeekMoney: number;
profitableWeeksPct: number | null;

export interface StrategyCategories {
  low: OptimizerProfile[];
  medium: OptimizerProfile[];
  high: OptimizerProfile[];
  topProfit: OptimizerProfile[];
  totalWeeks: number;
}
export function extractStrategyCategories(params: {
  rawSetups: SimulatedTradeSetup[];
  moneyCfg: DashboardMoneyConfig;
  excludeH4AndAbove: boolean;
  minSample: number;
  maxEquityDdCapPct?: number;
  riskThresholds: RiskThresholds;
  topNPerCategory?: number; // default 20
  debug?: OptimizerDebug;
}): StrategyCategories;
// OptimizerDebug.stage1Lists gains optional keys: byLowRisk?, byMedRisk?
```

**How to restructure (decided):** move the body of `extractTopStrategies` into one internal function that returns **all** scored, deduplicated profiles (before the final sort and `slice(0, topN)`), parameterised by `{ quotas: { byScore, byProfit, byPf, byWr, byLowGl, byLowRisk, byMedRisk }, riskThresholds }`. `extractTopStrategies` calls it with quotas `35/25/15/15/15/0/0` and `DEFAULT_RISK_THRESHOLDS`, then applies today's sort and `topN` — output unchanged. `extractStrategyCategories` calls it with quotas `25/20/10/10/10/15/15` (sum 105 = today's maximum, so stage 2 does not get heavier).

- Stage-1 list `byLowRisk`: only candidates with `wr >= riskThresholds.lowMinWinRate`, ordered by `retRatio` descending (the value already computed at ~line 1175; store it on the candidate), then `netProfit` descending. `byMedRisk`: same with `medMinWinRate`. A quota of 0 switches a list off. Merge all seven lists with the existing round-robin; `stage2Cap` stays 150.
- Stage 2: call `computePortfolioSimulation` with `{ kpisOnly: true, alreadySorted: true, collectTrades: true }`; `computeWeeklyStats(sim.evaluatedTrades, minEntryMs, maxEntryMs)` where min/max are the pool's first and last `entryTimeMs` (already computed at ~629); `classifyRisk({ winRate: sim.kpis.winRate, maxDdPct: sim.kpis.maxEquityDdPct, activeWeeks, accountWiped }, riskThresholds)`.
- Category order (ties end with the existing `slMode`, `exitModel`, `sessionId` comparison; `null` percentage sorts last):
  - `low`: `oosConsistent` first, `profitableWeeksPct` desc, `returnToDdRatio` desc, `netProfit` desc.
  - `medium`: `oosConsistent` first, `returnToDdRatio` desc, `netProfit` desc.
  - `high`: `netProfit` desc, `profitFactor` desc.
  - `topProfit`: all classes, `netProfit` desc, `profitFactor` desc.
- Each list is cut to `topNPerCategory` and each profile object in a list gets `rank` = its position (1-based) in that list. A profile that is in both its risk list and `topProfit` must be two separate objects (copy it) so the ranks do not overwrite each other.
- Empty pool -> all four lists empty, `totalWeeks: 0`.

- [ ] **Step 1: Write the failing tests** in `strategyCategories.test.ts`. Money per 1R with `BASE_MONEY_CFG` is $4 (riskPips 10 x pip value 10 x lot 0.04). Week 1 starts `Date.UTC(2026, 0, 5)`; put entries at 13:00 UTC so every session preset includes them.
  - Fixture `steadyAndLumpy()`: zone A `'M5 Origin(H4) BU'`, 8 weeks, each week 4 trades on different days in the order win, win, loss, win (win = `hitTP 1`, loss = closed `hitTP 0`); zone B `'M15 Origin(H4) BU'` (tfTag `M15`), same 8 weeks, each week 3 trades in the order loss, loss, win with `hitTP 4`. All four SL modes get the same outcome per trade.
  - "is deterministic": two calls with the same input are `toEqual`.
  - "every row obeys its category": for every profile in `low`: `winRate >= 60`, `maxEquityDdPct <= 5`, `activeWeeks >= 3`, `riskClass === 'low'`; in `medium`: `riskClass === 'medium'`; in `high`: `riskClass === 'high'`.
  - "the steady zone is found as low risk": `low.length > 0` and every `low` profile has `selectedZoneKeys` equal to `['M5 Origin(H4) BU']`.
  - "weekly fields are filled": `low[0].totalWeeks === 8`, `low[0].activeWeeks === 8`, `low[0].profitableWeeks === 8`, `low[0].profitableWeeksPct === 100`, `low[0].worstWeekMoney > 0`; `categories.totalWeeks === 8`.
  - "most profitable is ordered by money only": `topProfit` net profits are non-increasing, and `topProfit[0].netProfit` is >= the net profit of every profile in the other three lists.
  - "ranks restart per list": in each non-empty list `list.map(p => p.rank)` equals `[1, 2, ..., list.length]`.
  - "quota lists exist and stage 2 is not heavier": pass `debug`; `debug.stage1Lists.byLowRisk.length > 0`, every entry there has `winRate >= 60`; `debug.stage2Candidates.length <= 105`.
  - "limits move rows between categories": with `riskThresholds` `{...DEFAULT_RISK_THRESHOLDS, lowMinWinRate: 99, medMinWinRate: 99}` -> `low` and `medium` are empty and `high.length > 0`.
  - "one active week is high risk" (Review Focus 2): 6 winning trades (`hitTP 2`) all inside week 1 -> `low` and `medium` empty, every `high` profile has `activeWeeks === 1` and `totalWeeks === 1`.
  - "empty input": `rawSetups: []` -> `{ low: [], medium: [], high: [], topProfit: [], totalWeeks: 0 }`.
  - "extractTopStrategies also fills the new fields": on `steadyAndLumpy()` every returned profile has a defined `riskClass` and `totalWeeks === 8`.
- [ ] **Step 2: Run** the file — expected: FAIL (`extractStrategyCategories` not exported).
- [ ] **Step 3: Implement** as decided above.
- [ ] **Step 4: Run** `strategyCategories.test.ts` — expected: PASS. If "the steady zone is found as low risk" fails because the floating drawdown of zone A exceeds 5%, do not change the limits or the engine: lower the fixture's risk per trade (`riskPips` 5 in `makeSlMode`) and keep the assertions.
- [ ] **Step 5: Run** `npx vitest run src/flagpro/__tests__/smartOptimizer.test.ts` alone — expected: PASS with no edits to that file (the 250 ms test judged from this single-file run).
- [ ] **Step 6: Run** `npx tsc --noEmit` — expected: no errors.
- [ ] **Step 7: Commit** ("Optimizer: per-risk-category strategy lists with weekly statistics").

### Task 5: Node-type table fields

**Files:**
- Modify: `frontend/src/flagpro/dashboard/nodeTypeTable.ts` (`NodeTypeRow` ~41, `buildNodeTypeTable` ~249)
- Test: `frontend/src/flagpro/__tests__/dashboardNodeTypes.test.ts` (add a `describe`; reuse that file's trade builder)

**Interfaces:**
- Consumes: `computeWeeklyStats` (Task 1), `RiskThresholds`, `RiskClass`, `classifyRisk` (Task 2).
- Produces: `buildNodeTypeTable` options gain `startingBalance?: number` and `riskThresholds?: RiskThresholds`; `NodeTypeRow` gains

```ts
activeWeeks: number;
profitableWeeks: number;
totalWeeks: number;
worstWeekMoney: number;
profitableWeeksPct: number | null;
zoneDdPct: number | null;
riskClass: RiskClass | null;
```

- Weekly range = first and last `entryTimeMs` of **all** trades passed in, before `tfFilter` is applied.
- `zoneDdPct`: over the zone's closed trades in `entryTimeMs` order, the largest peak-to-valley drop of the running sum of `netMoney` (the running sum starts at 0, so an opening loss counts), divided by `Math.max(10, startingBalance || 100)`, x100, 1 decimal. `null` when `startingBalance` is not given or the zone has no closed trade.
- `riskClass = classifyRisk({ winRate: row.winRate ?? 0, maxDdPct: zoneDdPct, activeWeeks }, riskThresholds ?? DEFAULT_RISK_THRESHOLDS)`; `null` whenever `zoneDdPct` is `null`.

- [ ] **Step 1: Write the failing tests:**
  - "weekly fields per zone": zone X has closed trades in weeks 1, 2, 4 with week sums `+8`, `-4`, `+4`; zone Y has one trade in week 6 -> row X: `activeWeeks 3`, `profitableWeeks 2`, `totalWeeks 6`, `worstWeekMoney -4`; row Y: `activeWeeks 1`, `totalWeeks 6`.
  - "zone drawdown": zone with net moneys in time order `+4, -4, -4, +4, -4` and `startingBalance: 100` -> `zoneDdPct === 8`; opening with `-4, -4, +4` -> `zoneDdPct === 8`.
  - "risk class of a zone": a zone with 8 active weeks, win rate 75, `zoneDdPct` 4 -> `'low'`; the same zone with `riskThresholds` `{...DEFAULT_RISK_THRESHOLDS, lowMaxEquityDdPct: 3}` -> `'medium'`.
  - "no starting balance": same input without `startingBalance` -> `zoneDdPct === null`, `riskClass === null`, weekly fields still filled.
  - "only open trades" (Review Focus 5): zone with two open trades -> `activeWeeks 0`, `profitableWeeksPct null`, `zoneDdPct null`, `riskClass null`.
  - "total weeks ignore tfFilter": the same input with a `tfFilter` that hides zone Y's timeframe -> row X still has `totalWeeks 6`.
- [ ] **Step 2: Run** the file — expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Collect each zone's closed trades during the existing accumulation pass; do not add a second pass over all trades per zone.
- [ ] **Step 4: Run** `npx vitest run src/flagpro/__tests__/dashboardNodeTypes.test.ts` alone and `npx tsc --noEmit` — expected: PASS / no errors.
- [ ] **Step 5: Commit** ("Node-type table: weekly statistics, zone drawdown and risk class per zone").

### Task 6: Analyzer view — tabs, sort, columns, settings

**Files:**
- Modify: `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` (`StrategyRankSortBy` ~461; two new pure helpers)
- Modify: `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` (state ~86-97, rule savers ~120-155, optimizer calls ~198 and ~326, sort ~297-320, settings inputs ~550-600, sort buttons ~630-650, strategy rows ~700-760)
- Test: `frontend/src/flagpro/__tests__/strategyCategories.test.ts` (add a `describe`)

**Interfaces:**
- Consumes: `extractStrategyCategories`, `StrategyCategories` (Task 4); `RiskThresholds`, `sanitizeRiskThresholds`, `DEFAULT_RISK_THRESHOLDS`, `RISK_CLASS_LABELS_FA` (Task 2).
- Produces (in `backtestAnalyzer.ts`):

```ts
export type StrategyCategoryId = 'low' | 'medium' | 'high' | 'topProfit';
export const STRATEGY_CATEGORY_ORDER: StrategyCategoryId[]; // ['low','medium','high','topProfit']
export const STRATEGY_CATEGORY_LABELS_FA: Record<StrategyCategoryId, string>;
// low: 'کم‌ریسک', medium: 'ریسک متوسط', high: 'پرریسک', topProfit: 'پرسودترین'
export type StrategyRankSortBy = /* existing six */ | 'category_default' | 'weekly_consistency' | 'worst_week';
export function pickDefaultCategory(c: StrategyCategories): StrategyCategoryId | null; // first non-empty in STRATEGY_CATEGORY_ORDER, null when all are empty
export function sortCategoryProfiles(list: OptimizerProfile[], sortBy: StrategyRankSortBy): OptimizerProfile[]; // returns a new array
```

- `sortCategoryProfiles`: `'category_default'` keeps the given order (by `rank`); `'weekly_consistency'` = `profitableWeeksPct` desc (`null` last), then `activeWeeks` desc, then `rank`; `'worst_week'` = `worstWeekMoney` desc, then `rank`; `'composite'` = `compositeScore` desc, then `rank`; the other five keep the comparisons that are in the view today (~lines 301-310).

- [ ] **Step 1: Write the failing tests** for the two helpers (hand-made `OptimizerProfile` objects via a small factory with overrides):
  - `pickDefaultCategory`: low empty and medium non-empty -> `'medium'`; all empty -> `null`; low non-empty -> `'low'`.
  - `sortCategoryProfiles(..., 'weekly_consistency')`: pct `[50, null, 100, 100]` with active weeks `[4, 0, 2, 6]` -> order of active weeks `[6, 2, 4, 0]`.
  - `'worst_week'`: worst weeks `[-12, 3, -1]` -> `[3, -1, -12]`.
  - `'category_default'`: ranks `[3, 1, 2]` -> `[1, 2, 3]`; the input array is not mutated.
  - `'net_profit'` still orders by `netProfit` desc.
- [ ] **Step 2: Run** the file — expected: new tests FAIL.
- [ ] **Step 3: Implement the helpers**, run the file — expected: PASS.
- [ ] **Step 4: Wire the view.**
  - State: `riskThresholds` (initial `initialRules.risk`), `activeCategory: StrategyCategoryId | null`, `rankSortBy` default `'category_default'`. Every `saveAnalyzerRules` call includes the current `risk`.
  - Replace both `extractTopStrategies` calls in this view with `extractStrategyCategories({ ..., riskThresholds })`; add `riskThresholds` to the memo dependencies so a changed limit reruns the search. Where the old code used the first profile of the single list (e.g. `applySmartPreset`), use the first profile of the active category, falling back to `pickDefaultCategory`.
  - Tabs above the strategy list in `STRATEGY_CATEGORY_ORDER`, label + count, e.g. `کم‌ریسک (۷)`. When the active category is `null` or becomes empty after a rerun, set it with `pickDefaultCategory`. Empty tab text, verbatim: `با مرزهای فعلی استراتژی‌ای در این دسته پیدا نشد؛ مرزها را در تنظیمات تغییر دهید.`
  - Sort buttons: add `ترتیب پیشنهادی` (`category_default`, first), `پایدارترین هفتگی` (`weekly_consistency`), `کمترین ضرر در بدترین هفته` (`worst_week`); keep the six existing buttons. Rows shown = `sortCategoryProfiles(categories[activeCategory], rankSortBy)`.
  - Each row additionally shows: `هفته‌های سودده: {profitableWeeks} از {activeWeeks} فعال (کل {totalWeeks})` and `بدترین هفته: {worstWeekMoney as $ with sign}`; in the `topProfit` tab also a badge with `RISK_CLASS_LABELS_FA[riskClass]`. Use the existing `fp-badge*` classes and the file's existing Persian-digit / money formatting helpers.
  - Settings: next to «حداقل تعداد معامله» a block titled `مرزهای ریسک` with two rows (`کم‌ریسک`, `ریسک متوسط`) x three number inputs (`حداقل وین‌ریت ٪`, `سقف افت حساب ٪`, `حداقل هفتهٔ فعال`) and a button `برگشت به پیش‌فرض`. On change: `sanitizeRiskThresholds({...current, [field]: value})`, set state to the sanitized result (so a corrected value shows at once — Review Focus 4), save.
  - Clicking a row applies the profile exactly as today.
- [ ] **Step 5: Run** `npx tsc --noEmit`, `strategyCategories.test.ts`, `smartOptimizer.test.ts` — expected: no errors / PASS.
- [ ] **Step 6: Commit** ("Analyzer view: risk-category tabs, weekly columns and editable risk limits").

### Task 7: Node table view, features log, final checks

**Files:**
- Modify: `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` (props ~17, `buildNodeTypeTable` call ~98, columns)
- Modify: `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (`buildNodeTypeTable` call ~438, `<NodeTypeTableView>` props ~739, and any other place that renders `NodeTypeTableView`, e.g. `DashboardKingsTab.tsx`)
- Modify: `docs/FLAGPRO_FEATURES_LOG.md` (new section at the end, same style as sections 15-16)

**Interfaces:**
- Consumes: Task 5 fields; `RiskThresholds`, `RISK_CLASS_LABELS_FA`; `loadAnalyzerRules().risk`.
- Produces: `NodeTypeTableView` props `startingBalance: number` and `riskThresholds: RiskThresholds`, passed down from `FlagProDashboardApp` (`moneyCfg.startingBalance`, `loadAnalyzerRules().risk` read once with `useMemo`).

- [ ] **Step 1: Pass the two new options** into both `buildNodeTypeTable` calls and the two new props through every parent of `NodeTypeTableView`.
- [ ] **Step 2: Add to the table:** a risk badge next to the zone name (`RISK_CLASS_LABELS_FA[riskClass]`; nothing when `null`), and two sortable columns: `هفته‌های سودده` showing `{profitableWeeks} از {activeWeeks} (کل {totalWeeks})` sorted by `profitableWeeksPct` (`null` last), and `بدترین هفته` showing signed dollars sorted by `worstWeekMoney`. A zone with `activeWeeks === 0` shows `—` in both columns. Column header tooltip for the badge, verbatim: `افت این ناحیه به‌تنهایی، روی معامله‌های بسته`. Follow the existing column/sort pattern of this file.
- [ ] **Step 3: Features log.** Add a section describing, in the owner's plain Persian: the four categories and their default limits, that risk = win rate + account drawdown, that a week without trades is not a bad week, the two weekly columns, where the limits are edited, and that losing strategies still appear in no tab.
- [ ] **Step 4: Verify.** Run `npx tsc --noEmit` — expected: no errors. Run `npx vitest run` once — expected: everything passes except, possibly, the two speed tests named in Global Constraints; rerun each of those two files alone and report the single-file result. Report the exact test counts.
- [ ] **Step 5: Commit** ("Node table view: weekly columns and risk badge; record the feature in the log").
