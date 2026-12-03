# FlagPro Zone Lock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A button in the smart zone analyzer pushes the current selection (zones, timeframes, hours, side, SL mode, exit model) into the FlagPro indicator settings, so the live chart only takes trades inside those zones.

**Architecture:** A new `zoneLock` field on `FlagProSettings` (null = off). One pure matcher in `engine/zoneLock.ts` is used both by the dashboard filter and by the live-chart trade list (`simulateFlagProTrades`). The lock travels dashboard -> chart over the existing `apply_settings_to_chart` broadcast message. The backtest never sees it: `buildBacktestSettings` forces it to null.

**Tech Stack:** React + TypeScript + Vite, Vitest, zustand store. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-flagpro-zone-lock-design.md` (Persian). Read it and `CLAUDE.md` in the repo root before starting; do not explore beyond the files named in each task.

## Global Constraints

- Work on a new branch `feat/flagpro-zone-lock` cut from `main`, in a separate git worktree. The main checkout is on `feat/flagpro-risk-categories` with another session's uncommitted work: do not touch, stage or commit those files.
- Do not change `TRADE_FILTERS_ACTIVE` (stays `false`), `engine/singleNodeSim.ts`, the optimizer, or any dashboard number.
- Backtest output must be identical with the lock on or off.
- All boxes are still drawn; only trades are restricted.
- Test first: failing test in `frontend/src/flagpro/__tests__/`, then the code.
- UI text in Persian; code, comments and commit messages in English; commit body explains why. One local commit per task. Never push.
- Run from `frontend/`: `npx vitest run src/flagpro/__tests__/<file>.test.ts` for the task's files and `npx tsc --noEmit`. Run the full suite (`npx vitest run`) only once, at the end of Task 4.
- Known red under full-suite load, unrelated: `smartOptimizer.test.ts` "2,000 trades under 250 ms", sometimes `dashboardNodeTypes.test.ts` "20 000 trades under 200 ms". Each passes alone. Do not loosen them.
- Vitest hides `console.log`; assert on values instead.
- Suggested models: Tasks 1 and 4 a small model (haiku-class), Tasks 2 and 3 a mid model (sonnet-class).

## Review Focus

1. A stored `zoneLock` that is malformed (old shape, a string, arrays missing) must load as `null`, not crash the chart. Test in Task 1.
2. A selection with no timeframe or no hour ticked would block every trade: the button must refuse to send it and say why. Test in Task 3 (`buildZoneLockFromSelection` returns `null`).
3. Chart tab closed when the button is pressed: the user must get a warning, not a false "applied". Handled in Task 3 with `isChartTabOpen`.
4. Changing or removing the lock must not leave earlier out-of-lock trades on the chart. Test in Task 2 (ledger scope key changes with the lock).
5. Zone keys chosen under a grouped mode (`role_family`, `tf_role_family`) must match on the chart exactly as on the dashboard. Test in Task 1.

---

### Task 1: Lock data shape, shared matcher, dashboard uses it

**Files:**
- Create: `frontend/src/flagpro/engine/zoneLock.ts`
- Create: `frontend/src/flagpro/__tests__/zoneLock.test.ts`
- Modify: `frontend/src/flagpro/types.ts` (`FlagProSettings` near line 594, `DEFAULT_FLAGPRO_SETTINGS` near line 763)
- Modify: `frontend/src/flagpro/store/useFlagProStore.ts` (`mergeLoadedSettings`, lines 38-73)
- Modify: `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx:43-49` (`AnalyzerDashboardFilter`)
- Modify: `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx:336-354`

**Interfaces:**
- Produces, in `types.ts` (use `import type` for `NodeGroupingMode` from `./dashboard/nodeTypeTable` and `ExitStrategyModel` from `./dashboard/analyticsEngine`):

```ts
export interface ZoneFilterFields {
  allowedTfs: string[];          // tfTag values, e.g. 'M5'
  allowedHours: number[];        // 0..23, UTC hour of entry
  side: 'ALL' | 'BUY' | 'SELL';
  selectedZoneKeys: string[];    // empty = every zone matching TF/hour/side
  grouping: NodeGroupingMode;
}
export interface ZoneLockSettings extends ZoneFilterFields {
  exitModel: ExitStrategyModel;  // stored and shown only
  appliedAtMs: number;
  sourceLabel?: string;
}
// in FlagProSettings:
zoneLock: ZoneLockSettings | null;   // default null
```

- Produces, in `engine/zoneLock.ts`:

```ts
export function tradeMatchesZoneFilter(setup: SimulatedTradeSetup, filter: ZoneFilterFields): boolean;
export function tradeAllowedByZoneLock(setup: SimulatedTradeSetup, lock: ZoneLockSettings | null | undefined): boolean; // true when lock is null/undefined
export function normalizeZoneLock(raw: unknown): ZoneLockSettings | null;
```

- `AnalyzerDashboardFilter` becomes `export type AnalyzerDashboardFilter = ZoneFilterFields;` (same fields as today, so no caller changes).

- [ ] **Step 1: Write the failing tests** in `zoneLock.test.ts`. Build setups with a small helper `setup(extra: Partial<SimulatedTradeSetup>)` cast `as SimulatedTradeSetup`, defaults: `tfTag: 'M5'`, `isBuy: true`, `entryTimeMs: Date.UTC(2026, 0, 5, 10, 30)`, `nodeTypeKey: 'M5 Origin(H4) BU'`, `conciseRole: 'Origin'`. Base filter: `{ allowedTfs: ['M5'], allowedHours: [10], side: 'ALL', selectedZoneKeys: [], grouping: 'exact' }`.

  - `tradeMatchesZoneFilter`: base -> true; `allowedTfs: ['M15']` -> false; `allowedHours: [11]` -> false; `side: 'SELL'` with a buy -> false, `side: 'BUY'` -> true; `selectedZoneKeys: ['M5 Origin(H4) BU']` -> true; `selectedZoneKeys: ['M5 DP BU']` -> false; a setup with `tfTag: ''` matches `allowedTfs: ['M5']` (today's `t.tfTag || 'M5'` fallback).
  - Grouped key: with `grouping: 'tf_role_family'` and `selectedZoneKeys: [nodeGroupKeyOf(s, 'tf_role_family')]` -> true (import `nodeGroupKeyOf` from `../dashboard/nodeTypeTable`).
  - `tradeAllowedByZoneLock(s, null)` -> true; with a lock whose `allowedTfs` is `['H1']` -> false.
  - `normalizeZoneLock`: `null`, `undefined`, `'x'`, `{}`, `{ allowedTfs: 'M5' }` -> `null`; a full valid object -> deep-equal copy; a valid object with `side: 'UP'` -> `null`; missing `selectedZoneKeys` -> `null`.
  - Settings: `DEFAULT_FLAGPRO_SETTINGS.zoneLock` is `null`; `mergeLoadedSettings` is not exported, so test through `useFlagProStore.getState().applyExternalSettingsPatch({ zoneLock: validLock, slMode: 'pure_atr' })` then expect `getState().settings.zoneLock` to equal `validLock` and `slMode` `'pure_atr'`; then patch `{ zoneLock: 'garbage' as never }` and expect `null`.

- [ ] **Step 2: Run** `npx vitest run src/flagpro/__tests__/zoneLock.test.ts` — expected: FAIL (module not found).

- [ ] **Step 3: Implement.**
  - Types and default as in Interfaces.
  - `tradeMatchesZoneFilter`: exactly the rule now inline at `FlagProDashboardApp.tsx:341-352` (TF with `|| 'M5'` fallback, side, `new Date(entryTimeMs).getUTCHours()`, then if `selectedZoneKeys` is non-empty: `nodeTypeKeyOf(setup)` or `nodeGroupKeyOf(setup, filter.grouping)` must be in it).
  - `normalizeZoneLock`: accept only an object whose `allowedTfs`, `allowedHours`, `selectedZoneKeys` are arrays, `side` is one of the three values, `grouping` is one of `'exact' | 'role_family' | 'tf_role_family'`, `exitModel` is a string, `appliedAtMs` is a number; otherwise `null`.
  - `mergeLoadedSettings`: after the spread, set `zoneLock: normalizeZoneLock(raw.zoneLock)`.
  - `FlagProDashboardApp.tsx:336-354`: replace the inline filter body with `base = base.filter((t) => tradeMatchesZoneFilter(t, analyzerFilter));`. Behaviour must not change.

- [ ] **Step 4: Run** `npx vitest run src/flagpro/__tests__/zoneLock.test.ts src/flagpro/__tests__/dashboardSource.test.ts src/flagpro/__tests__/smartOptimizer.test.ts` and `npx tsc --noEmit` — expected: PASS, no type errors. If an import cycle (`engine` -> `dashboard/nodeTypeTable` -> `engine`) breaks module loading, stop and report it instead of restructuring files.

- [ ] **Step 5: Commit** — `feat(flagpro): zone lock setting and shared zone matcher`; body: the analyzer's zones must reach the indicator, and dashboard and chart must use one matching rule so they cannot drift.

---

### Task 2: Live chart respects the lock; backtest and ledger isolation

**Files:**
- Modify: `frontend/src/flagpro/engine/tradeSimulator.ts:231-240`
- Modify: `frontend/src/flagpro/backtest/runSettings.ts` (`buildBacktestSettings`)
- Test: `frontend/src/flagpro/__tests__/zoneLockChart.test.ts` (new)
- Test: `frontend/src/flagpro/__tests__/backtestSettings.test.ts` (add one case)

**Interfaces:**
- Consumes: `tradeAllowedByZoneLock(setup, lock)` and `ZoneLockSettings` from Task 1.
- Produces: no new exports. `simulateFlagProTrades` puts a trade in `activeTrades` (and sets `box.hasTradeEntered`) only if it also passes `tradeAllowedByZoneLock(tradeItem, settings.zoneLock)`. `allEvaluatedTrades` is unchanged. `buildBacktestSettings(x).zoneLock` is always `null`.

- [ ] **Step 1: Write the failing tests.**

  `zoneLockChart.test.ts` — reuse the scenario from `backtestSettings.test.ts` lines 8-37 (`buildOriginScenario({ mouthAtBreak: true })`, resampled candles, `runFlagProPipeline`), but pass plain settings (`base`, not `buildBacktestSettings`) plus `enableTradeSimulation: true`. Helper `run(zoneLock)` returns the snapshot.
  - Baseline `run(null)`: `expect(snap.trades.length).toBeGreaterThan(0)` (if the fixture gives zero active trades, turn on `showBoxes` for more timeframes until it does; do not weaken the assertion).
  - Lock matching nothing (`allowedTfs: ['W1']`, all 24 hours, `side: 'ALL'`, `selectedZoneKeys: []`, `grouping: 'exact'`, `exitModel` any valid model, `appliedAtMs: 1`): `snap.trades` is empty, `snap.allEvaluatedTrades.length` equals the baseline's, `snap.boxes.length` equals the baseline's, and no box has `hasTradeEntered`.
  - Lock built from the first baseline trade `t` (`allowedTfs: [t.tfTag]`, `allowedHours: [new Date(t.entryTimeMs).getUTCHours()]`, `side: t.isBuy ? 'BUY' : 'SELL'`, `selectedZoneKeys: [nodeTypeKeyOf(t)]`): every trade in `snap.trades` satisfies `tradeMatchesZoneFilter`, and `t.id` is among them.
  - Ledger: `tradeLedgerScopeKey('XAUUSD', '5m', { ...d, zoneLock: lockA }, false)` differs from the same call with `zoneLock: null` and from one with `lockB` (different `appliedAtMs`).

  `backtestSettings.test.ts` — new case: `buildBacktestSettings({ ...DEFAULT_FLAGPRO_SETTINGS, zoneLock: someLock }).zoneLock` is `null`; and `runWith({})` (which goes through `buildBacktestSettings`) gives the same `allEvaluatedTrades.length` and `trades.length` whether `base` carries a block-everything lock or not (extend `runWith` with an optional `zoneLock` param).

- [ ] **Step 2: Run** both test files — expected: the lock cases FAIL (trades not filtered; `zoneLock` not nulled). The ledger scope-key case may already pass; that is fine, it pins the behaviour.

- [ ] **Step 3: Implement.** Add the `tradeAllowedByZoneLock` condition to the `if` at `tradeSimulator.ts:231-237`. In `buildBacktestSettings` set `zoneLock: null` on the returned settings and extend its doc comment with one line saying the lock is live-chart only.

- [ ] **Step 4: Run** `npx vitest run src/flagpro/__tests__/zoneLockChart.test.ts src/flagpro/__tests__/backtestSettings.test.ts src/flagpro/__tests__/tradeLedger.test.ts src/flagpro/__tests__/flagProEngine.test.ts src/flagpro/__tests__/backtestTrades.test.ts` and `npx tsc --noEmit` — expected: PASS.

- [ ] **Step 5: Commit** — `feat(flagpro): live chart trades only inside the zone lock`; body: the lock gates the chart's active trade list only; backtest settings drop it so the analyzer always sees every zone.

---

### Task 3: "Apply to FlagPro indicator" button in the analyzer

**Files:**
- Modify: `frontend/src/flagpro/engine/zoneLock.ts`
- Modify: `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` (props at 51-65, handlers near 459, button row at 501-512)
- Modify: `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` (handler next to `handlePushPickedKingsToChart` at 488; props at 673-695)
- Test: `frontend/src/flagpro/__tests__/zoneLock.test.ts`

**Interfaces:**
- Consumes: `ZoneFilterFields`, `ZoneLockSettings` (Task 1); `sendDashboardCommandToChart`, `isChartTabOpen` from `sync/flagProSyncBus.ts`.
- Produces, in `engine/zoneLock.ts`:

```ts
/** null when the selection would block every trade (no timeframe or no hour ticked). */
export function buildZoneLockFromSelection(p: {
  filter: ZoneFilterFields;
  exitModel: ExitStrategyModel;
  nowMs: number;
  sourceLabel?: string;
}): ZoneLockSettings | null;
```

- Produces: new optional prop on `BacktestAnalyzerViewProps`: `onApplyToChart?: (lock: ZoneLockSettings) => void;`

- [ ] **Step 1: Write the failing tests** (append to `zoneLock.test.ts`): a full selection returns the same five filter fields (arrays copied, hours sorted ascending), `exitModel`, `appliedAtMs === nowMs`, `sourceLabel`; `allowedTfs: []` -> `null`; `allowedHours: []` -> `null`; empty `selectedZoneKeys` is allowed (not null).

- [ ] **Step 2: Run** `npx vitest run src/flagpro/__tests__/zoneLock.test.ts` — expected: FAIL (`buildZoneLockFromSelection` is not exported).

- [ ] **Step 3: Implement.**
  - `buildZoneLockFromSelection` as specified.
  - `BacktestAnalyzerView.tsx`: add `handleApplyToChart` next to `handleApplyToEquity`. It builds the lock from the same state `handleApplyToEquity` reads (`enabledTfs`, `enabledHours`, `sideFilter`, `selectedZoneKeys`, `grouping`), `moneyCfg.exitModel`, `Date.now()`, and `sourceLabel` = `` `رتبه #${selectedStrategyRank}` `` when `selectedStrategyRank` is not null, otherwise `'انتخاب دستی'`. If the builder returns `null`: `onNotify('حداقل یک تایم‌فریم و یک ساعت باید تیک خورده باشد.')` and stop. Otherwise call `onApplyToChart?.(lock)`.
  - Button: placed right after the "اعمال روی نمودار اکوئیتی" button, same markup and sizing, a different colour from the existing two, an icon already imported in the file, rendered only when `onApplyToChart` is passed. Label: `اعمال روی اندیکاتور فلگ‌پرو` followed by `` ` (${selectedZoneKeys.size} ناحیه)` `` when the set is non-empty, as the neighbouring button does.
  - `FlagProDashboardApp.tsx`: `handleApplyZoneLockToChart = async (lock: ZoneLockSettings)`: `if (!(await isChartTabOpen())) { notify('تب چارت باز نیست؛ اول چارت را باز کنید و دوباره بزنید.'); return; }`; then `sendDashboardCommandToChart({ type: 'apply_settings_to_chart', settingsPatch: { zoneLock: lock, ...(moneyCfg.slModeOverride ? { slMode: moneyCfg.slModeOverride } : {}) } })`; then notify `` `قفل نواحی روی اندیکاتور اعمال شد: ${lock.selectedZoneKeys.length || 'همه'} ناحیه · ${lock.allowedTfs.join('، ')} · ${lock.allowedHours.length} ساعت · ${lock.side === 'ALL' ? 'خرید و فروش' : lock.side === 'BUY' ? 'فقط خرید' : 'فقط فروش'}` ``. Pass it as `onApplyToChart`.
  - Leave the old kings button (`handlePushPickedKingsToChart`) as it is.

- [ ] **Step 4: Run** `npx vitest run src/flagpro/__tests__/zoneLock.test.ts` and `npx tsc --noEmit` — expected: PASS.

- [ ] **Step 5: Commit** — `feat(flagpro): analyzer button applies the selection to the indicator`; body: this closes the loop backtest -> analysis -> indicator; refuses empty selections and warns when no chart tab is listening.

---

### Task 4: Lock summary and "remove lock" in the FlagPro panel; features log

**Files:**
- Create: `frontend/src/flagpro/ui/zoneLockSummary.ts`
- Modify: `frontend/src/flagpro/ui/FlagProSidebarPanel.tsx` (insert just above the comment `{/* Golden Kings & Smart Anti-SL Filters */}` at line 989)
- Modify: `docs/FLAGPRO_FEATURES_LOG.md` (new numbered section after the last one)
- Test: `frontend/src/flagpro/__tests__/zoneLockSummary.test.ts`

**Interfaces:**
- Consumes: `ZoneLockSettings` (Task 1); `utcHourToIranLabel(hourUtc: number): string` from `dashboard/backtestAnalyzer.ts`; the panel's existing `settings` and `updateSettings`.
- Produces:

```ts
/** Lines for the lock card, in order: zones, timeframes, hours (Iran time), side, exit model, source. */
export function describeZoneLockFa(lock: ZoneLockSettings): string[];
```

- [ ] **Step 1: Write the failing test** in `zoneLockSummary.test.ts` for a lock `{ allowedTfs: ['M5','M15'], allowedHours: [7,8,9], side: 'BUY', selectedZoneKeys: ['a','b','c'], grouping: 'exact', exitModel: <any valid model>, appliedAtMs: 1, sourceLabel: 'رتبه #3' }`:
  - line 0 is `'3 ناحیه'` (Latin digits, as the rest of the UI uses); with `selectedZoneKeys: []` it is `'همه نواحی'`.
  - line 1 is `'تایم‌فریم: M5، M15'`.
  - line 2 starts with `'ساعت (ایران): '` and contains `utcHourToIranLabel(7)` and `utcHourToIranLabel(9)`; three consecutive hours are written as one range `first تا last`, non-consecutive hours are listed separated by `، `.
  - line 3 is `'جهت: فقط خرید'` (`'فقط فروش'` for SELL, `'خرید و فروش'` for ALL).
  - line 4 starts with `'خروج: '` and contains the exit model's label from `EXIT_MODEL_SHORT_LABELS` (exported where `BacktestAnalyzerView.tsx` imports it from) or the raw id if the map has no entry.
  - line 5 is `'منبع: رتبه #3'`; absent when `sourceLabel` is undefined (array length 5).

- [ ] **Step 2: Run** `npx vitest run src/flagpro/__tests__/zoneLockSummary.test.ts` — expected: FAIL (module not found).

- [ ] **Step 3: Implement** `describeZoneLockFa`, then the panel block:
  - When `settings.zoneLock` is set: a bordered card in the panel's existing style, title `🔒 قفل نواحی فعال است`, the lines from `describeZoneLockFa`, one small note `فقط معامله‌های این نواحی روی چارت باز می‌شوند. بک‌تست همیشه همه نواحی را می‌زند.`, and a button `برداشتن قفل` calling `updateSettings({ zoneLock: null })`.
  - When it is null: one muted line `قفل نواحی خاموش است. از داشبورد ← بررسی هوشمند ← «اعمال روی اندیکاتور فلگ‌پرو» فعال می‌شود.`
  - The block must sit outside the dimmed `opacity-40 pointer-events-none` kings wrapper.
  - Features log: a short Persian entry: what the lock is, what it carries (zones, timeframes, hours, side, SL mode, exit model shown only), that it affects the live chart only and the backtest always runs all zones, how to apply and remove it, and that the old kings lock stays off.

- [ ] **Step 4: Run** `npx vitest run src/flagpro/__tests__/zoneLockSummary.test.ts`, `npx tsc --noEmit`, then the full suite once: `npx vitest run` — expected: PASS except the known speed tests listed in Global Constraints; report the exact counts.

- [ ] **Step 5: Commit** — `feat(flagpro): show and remove the zone lock in the FlagPro panel`; body: the owner must see what the chart is locked to and be able to turn it off without the dashboard.

---

## Final report (after Task 4)

Report to the owner in Persian, short: branch name, the four commits, test counts, and how to try it (open chart and dashboard, run a backtest, pick a strategy row in «بررسی هوشمند», press «اعمال روی اندیکاتور فلگ‌پرو», check the lock card in the FlagPro panel). Do not push or merge.
