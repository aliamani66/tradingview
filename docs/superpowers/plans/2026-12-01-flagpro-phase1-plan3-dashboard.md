# FlagPro Phase 1 — Plan 3 of 3: Dashboard on Backtest Runs and Trade Inspection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user read, in the existing dashboard, the win rate and the other statistics of every node type from a stored backtest run, and open any backtest trade on the chart at the moment it was taken.

**Architecture:** The dashboard gains a data-source switch: the live chart snapshot (as today, with a warning) or a stored backtest run converted into the same snapshot shape, so every existing tab keeps working. Two new tables are added (node types, mouth/DP). A "deep backtest" tab drives the import and the run built in Plan 2. Inspecting a trade copies that trade's 1m window from the backtest store into the chart cache, starts Bar Replay there, and draws the stored trade as its own overlay.

**Tech Stack:** React 18, TypeScript, Zustand, Vitest; FastAPI / DuckDB (one endpoint).

**Spec:** `docs/superpowers/specs/2026-12-01-flagpro-phase1-mouth-walkforward-design.md` — sections 6.6 and 6.7 and decisions 25–28 of section 7. Plans 1 and 2 must be implemented first; this plan uses their interfaces exactly as named in their "Produces" blocks.

## Global Constraints

- Work on branch `feat/flagpro-phase1-dashboard`, created from the Plan 2 branch.
- No new runtime dependency.
- UI text Persian; code, comments, identifiers English. Commit messages English with the WHY. Commit per task; never push unless the user asks.
- **No automatic "king" verdict for a backtest source.** The table shows statistics only; the user decides. (User decision, spec section 2.)
- The live chart's simulator and the live-source dashboard behaviour stay as they are, except the warning banner and the type key (`nodeTypeKey` when present).
- Open trades (`isOpen`) are excluded from win rate and profit factor on a backtest source and counted separately.
- The only write from the backtest side into the chart cache is the inspect-window copy of Task 6, limited to that trade's time window and to timeframes `1m`, `5m`, `15m`, `30m`, `1h`. `4h` and above are never written.
- The dashboard must stay responsive with 20 000 trades.
- The dashboard runs in its own browser tab (`?view=flagpro-dashboard`, `frontend/src/main.tsx:11-25`); it talks to the chart tab through `BroadcastChannel('flagpro_live_sync_v1')` (`sync/flagProSyncBus.ts`).
- Frontend paths are relative to `frontend/src/flagpro/` unless they start with `frontend/`, `backend/` or `docs/`.

## Review Focus

1. A stored run made before a later code change (trade records missing a newer field): the dashboard opens it and shows what it can; it does not crash. (Task 4)
2. A node type with zero closed trades (only open ones): the row shows `—` for win rate and PF, not `NaN` or `0 %`. (Task 2)
3. The user starts a run while an import is still running, or with data gaps in the range: the run is refused, or asks for explicit confirmation and records the accepted gaps. (Task 5)
4. The chart tab is closed, or shows another symbol, when "show on chart" is clicked: the dashboard says the chart tab is not open; with another symbol the chart switches symbol first. (Task 7)
5. Inspecting a trade whose window is already partly in the chart cache from the live feed: after the copy, the chart shows exactly the store's 1m bars for that window. (Task 6)

---

## File Structure

| File | Responsibility |
|---|---|
| `dashboard/analyticsEngine.ts` (modify) | linear-time concurrency count; type key |
| `dashboard/nodeTypeTable.ts` (create) | node-type statistics with min sample and 70/30 split |
| `dashboard/mouthDpTable.ts` (create) | mouth / DP comparison rows |
| `dashboard/dataSource.ts` (create) | source type; stored run → snapshot shape |
| `dashboard/BacktestPanel.tsx` (create) | import, coverage, run form, progress |
| `dashboard/NodeTypeTableView.tsx`, `dashboard/MouthDpTableView.tsx` (create) | the two tables |
| `dashboard/FlagProDashboardApp.tsx` (modify) | source selector, warning, new tab, wiring, journal button |
| `backend/backtest_api.py`, `backend/cache_service.py` (modify) | inspect-window copy |
| `sync/flagProSyncBus.ts` (modify) | `inspect_backtest_trade` command, chart-presence ping |
| `store/useFlagProStore.ts` (modify) | `inspectedTrade` state |
| `overlay/useFlagProChartMount.tsx`, `overlay/flagProCanvasLayer.ts` (modify) | handle the command, draw the overlay |
| `__tests__/dashboard*.test.ts`, `backend/tests/test_backtest_inspect.py` (create) | tests |

---

### Task 1: Linear-time concurrency in `computePortfolioSimulation`

**Files:**
- Modify: `dashboard/analyticsEngine.ts:268-281`
- Test: `__tests__/dashboardAnalytics.test.ts`

**Interfaces:**
- Produces: no signature change. `computePortfolioSimulation(rawSetups, cfg)` returns the same values as before.

Current code counts, for every trade `i`, how many earlier trades `j < i` (in entry order) have `entryTimeMs <= s.entryTimeMs` and are still open at `s.entryTimeMs` (an exit time not after its entry counts as never closing) — an O(n²) loop. Replace it with a min-heap (or sorted array with binary insertion) of the exit times of the trades still open, popping every exit time `<= s.entryTimeMs` before counting.

- [ ] **Step 1: Capture the old behaviour.** Before changing code, copy the current loop into the test file as `referenceConcurrency(sorted)` returning `{ max, sum }`.
- [ ] **Step 2: Failing tests**

```ts
it('gives the same max and average concurrency as the reference on 2 000 random trades', () => {
  // seeded random entry/exit times incl. exit == entry, exit < entry, and equal entry times
  // kpis fields that derive from maxConcurrent / sumConcurrent equal the reference
});
it('all other kpis are unchanged on the legacy fixtures', () => { /* runPassportPipeline trades: deep-equal kpis before/after — record the "before" JSON first */ });
it('20 000 trades finish in under 300 ms', () => {});
```

- [ ] **Step 3:** Run — the timing test FAILS. **Step 4:** Implement. **Step 5:** PASS.
- [ ] **Step 6: Commit** — `perf(dashboard): count concurrent trades in linear time`.

---

### Task 2: Node-type table

**Files:**
- Create: `dashboard/nodeTypeTable.ts`
- Modify: `dashboard/analyticsEngine.ts:367` (grouping key of `buildPatternKingsLeaderboard`)
- Test: `__tests__/dashboardNodeTypes.test.ts`

**Interfaces:**
- Consumes: `EvaluatedMoneyTrade` (`dashboard/analyticsEngine.ts:31`), `SimulatedTradeSetup.nodeTypeKey` (Plan 1), `BacktestTrade.isOpen` (Plan 2).
- Produces:

```ts
export function nodeTypeKeyOf(setup: SimulatedTradeSetup): string; // setup.nodeTypeKey ?? `${setup.tfTag} | ${setup.conciseRole}`
export interface TypeSplitStats { total: number; winRate: number | null; profitFactor: number | null; }
export interface NodeTypeRow {
  key: string; tfTag: string;
  total: number;            // closed trades
  open: number;             // open trades, not in any ratio
  wins: number; losses: number;
  winRate: number | null;   // null when wins + losses === 0
  profitFactor: number | null; // null when total === 0; 99.9 when no losing money and some profit (existing convention)
  netMoney: number; avgR: number | null;
  lowSample: boolean;       // total < minSample
  first: TypeSplitStats | null; last: TypeSplitStats | null; // null when splitAtMs is undefined
}
export function splitTimeMs(fromMs: number, toMs: number, firstShare?: number): number; // fromMs + (toMs - fromMs) * (firstShare ?? 0.7)
export function buildNodeTypeTable(trades: EvaluatedMoneyTrade[], opts: { minSample: number; splitAtMs?: number }): NodeTypeRow[]; // sorted by total desc, then key
```

Win / loss follow the existing rule in `buildPatternKingsLeaderboard` (sign of `effectiveR`). A trade is "open" when `(setup as Partial<BacktestTrade>).isOpen === true`. `first` covers trades with `entryTimeMs < splitAtMs`, `last` the rest. No verdict field. `buildPatternKingsLeaderboard` changes only its key to `nodeTypeKeyOf(t.setup)`; its verdict logic stays for the live source.

- [ ] **Step 1: Failing tests**

```ts
it('groups by nodeTypeKey and falls back to the old key', () => {});
it('excludes open trades from every ratio and counts them', () => { /* 3 closed (2 win) + 2 open -> total 3, open 2, winRate 66.7 */ });
it('a type with only open trades has null ratios', () => { /* winRate null, profitFactor null, avgR null */ });
it('lowSample follows minSample', () => { /* minSample 30: total 29 -> true, 30 -> false */ });
it('70/30 split assigns by entry time', () => { /* splitAtMs between trades -> first.total + last.total === total */ });
it('no split when splitAtMs is undefined', () => { /* first === null && last === null */ });
it('rows carry no verdict', () => { expect('verdict' in buildNodeTypeTable(t, { minSample: 30 })[0]).toBe(false); });
it('legacy leaderboard now keys by nodeTypeKey', () => {});
it('20 000 trades under 200 ms', () => {});
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** — `feat(dashboard): node-type statistics without an automatic verdict`.

---

### Task 3: Mouth and DP table

**Files:**
- Create: `dashboard/mouthDpTable.ts`
- Test: `__tests__/dashboardMouthDp.test.ts`

**Interfaces:**
- Consumes: `BacktestTrade.dpBreakDir`, `mouthBreakDir`, `mouthParentTfTag` (Plan 2), `identity.roles`, `identity.dpRefTfTag` (Plan 1).
- Produces:

```ts
export type MouthDpGroup = 'mouth' | 'not_mouth' | 'mouth_with_break' | 'mouth_against_break' | 'dp' | 'not_dp';
export interface MouthDpRow { group: MouthDpGroup; parentTfTag: string; // '' for the not_* groups and for the all-parents total row
  total: number; open: number; winRate: number | null; profitFactor: number | null; netMoney: number; }
export function buildMouthDpTable(trades: EvaluatedMoneyTrade[]): MouthDpRow[];
```

Rules: a trade is `mouth` when `identity.roles` includes `'Mouth'`; `mouth_with_break` when additionally `(mouthBreakDir === 'up') === isBuy`, else `mouth_against_break`. `dp` when roles include `'DP'`. For `mouth*` and `dp` groups emit one row per parent tag (`mouthParentTfTag` / `identity.dpRefTfTag`) plus one total row with `parentTfTag: ''`. Ratios as in Task 2 (open trades excluded, `null` when empty). Trades without `identity` count as `not_mouth` and `not_dp`.

- [ ] **Step 1: Failing tests**

```ts
it('splits mouth trades by parent timeframe and adds a total row', () => {});
it('with-break and against-break partition the mouth trades', () => { /* totals add up */ });
it('a buy on an up-break mouth is with the break', () => {});
it('dp vs not_dp partition all trades', () => {});
it('trades without identity are not_mouth and not_dp', () => {});
it('empty input gives the six groups with zero totals and null ratios', () => {});
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** — `feat(dashboard): mouth and DP comparison table`.

---

### Task 4: Data source — live snapshot or stored run

**Files:**
- Create: `dashboard/dataSource.ts`
- Modify: `dashboard/FlagProDashboardApp.tsx` (state at 80-102, load at 109-146, derived data at 149-215, header)
- Test: `__tests__/dashboardSource.test.ts`

**Interfaces:**
- Consumes: `backtestApi.listRuns`, `getRun`, `StoredRun`, `StoredRunSummary` (Plan 2).
- Produces:

```ts
export type DashboardSource = { kind: 'live' } | { kind: 'run'; runId: string };
export function runToSnapshot(run: StoredRun): FlagProComputedSnapshot;
export function isBacktestSnapshot(s: FlagProComputedSnapshot | null): boolean; // s?.chartTf === 'backtest'
export function describeRun(r: StoredRunSummary): string; // e.g. 'XAUUSD · 2026-08-01 → 2026-11-01 · 1m · 1,234 معامله'
```

`runToSnapshot`: `symbol`, `chartTf: 'backtest'`, `digits` / `pointSize` / `pipSize` from `run.meta` (fall back to 2 / 0.01 / 0.1), `minTimeMs = fromMs`, `maxTimeMs = toMs`, `allEvaluatedTrades = run.trades`, `trades = run.trades.filter(t => !t.rejectedByChartFilter)`, `activeSettings = run.meta.settings ?? DEFAULT_FLAGPRO_SETTINGS`, `boxes` / `visibleBoxes` / `independentPivots` / `rsLines` / `chartZigZag` empty, `stats` computed from `trades` (closed only for wins/losses/winRate). Missing fields on old trade records are defaulted, never thrown on: `slModes` missing → the trade is kept for the type tables and skipped by `buildFourSlModeBattle` (guard there), `isOpen` missing → `!isClosed`.

UI in `FlagProDashboardApp.tsx`:
- A source `<select>` at the top: «چارت زنده» and one option per stored run (`describeRun`), newest first. The choice is kept in `localStorage` (`flagpro_dashboard_source_v1`, wrapped in try/catch).
- With a run selected the dashboard loads it with `getRun`, shows it through `runToSnapshot`, ignores `snapshot_updated` broadcasts, and forces `scopeMode = 'raw_unfiltered'`.
- With «چارت زنده» selected a fixed banner is shown: «اسم گره‌ها در این منبع با نگاه به آینده ساخته می‌شوند؛ برای تصمیم‌گیری از یک اجرای بک‌تست استفاده کنید.»
- The «سلاطین» tab renders `NodeTypeTableView` (new file, Task 2 data) with a «حداقل نمونه» number input (default 30). On a run source it shows: key, total, open, win rate, PF, net money, avg R, and the two split columns (`splitAtMs = splitTimeMs(fromMs, toMs)`); low-sample rows are dimmed and tagged «نمونه کم»; no verdict column, no «اعمال سلاطین روی چارت» button. On the live source the existing leaderboard is rendered as today.
- A second table on the same tab: `MouthDpTableView` (Task 3), run source only.

- [ ] **Step 1: Failing tests**

```ts
it('runToSnapshot exposes all trades and filters rejected ones out of trades', () => {});
it('stats count closed trades only', () => { /* 2 wins, 1 loss, 1 open -> winRate 66.7, openTrades 1 */ });
it('an old run without meta.settings, slModes or isOpen still converts', () => { /* no throw; activeSettings defaults; isOpen derived */ });
it('every existing analytics function accepts the converted snapshot', () => {
  // computePortfolioSimulation, buildPatternKingsLeaderboard, buildFourSlModeBattle, buildScaleOutComparison,
  // buildAntiSlFilterAudit, buildPeriodBreakdowns, buildChainAnalytics — none throws on a run with and without slModes / passport
});
it('isBacktestSnapshot distinguishes the two sources', () => {});
it('describeRun formats dates in UTC and the trade count', () => {});
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement `dataSource.ts` and the guards, then the UI. **Step 4:** PASS; `npx tsc --noEmit` passes.
- [ ] **Step 5: Commit** — `feat(dashboard): read a stored backtest run as the data source`.

---

### Task 5: "Deep backtest" tab

**Files:**
- Create: `dashboard/BacktestPanel.tsx`, `dashboard/backtestPanelLogic.ts`
- Modify: `dashboard/FlagProDashboardApp.tsx` (tab type at 55-65, `navItems` at 344-354), `store/useFlagProStore.ts` (export `loadStoredSettings`)
- Test: `__tests__/dashboardBacktestPanel.test.ts`

**Interfaces:**
- Consumes: `backtestApi`, `findDataGaps`, `DataGap`, `CoverageInfo` (Plan 2 Task 12); `buildBacktestSettings`, `BacktestRunSpec`, `DEFAULT_WARMUP_MS`, `DEFAULT_RUNOFF_MS` (Plan 2 Task 6); `requiredDataRange`, `runBacktestInWorkers` (Plan 2 Task 11).
- Produces:

```ts
// store/useFlagProStore.ts
export function loadStoredSettings(): FlagProSettings; // the settings the chart tab last saved (same localStorage key and merge as loadInitialSettings, without running migrations)

// backtestPanelLogic.ts
export function defaultRunRange(cov: CoverageInfo, nowMs: number): { fromMs: number; toMs: number } | null;
  // latest 3 calendar months that leave DEFAULT_WARMUP_MS of data before and DEFAULT_RUNOFF_MS after; null when coverage is too short
export type RunBlocker = { kind: 'no_data' } | { kind: 'import_running' } | { kind: 'range_outside_data'; neededFromMs: number; neededToMs: number } | { kind: 'gaps'; gaps: DataGap[] };
export function checkRunnable(p: { cov: CoverageInfo; importRunning: boolean; spec: BacktestRunSpec; gapsAccepted: boolean }): RunBlocker | null;
export function buildRunSpec(p: { symbol: string; fromMs: number; toMs: number; stepSec: 60 | 300; spreadPips: number; htfAlignment: HtfAlignment; pointSize: number; digits: number; base: FlagProSettings }): BacktestRunSpec; // id = `run_${symbol}_${fromMs}_${Date.now()}`
```

Panel (new tab id `backtest`, label «بک‌تست عمیق», placed first in `navItems`), three blocks:
1. **واردکردن تاریخچه:** symbol, from/to date, source («Dukascopy» / «فایل‌های MT5»), proxy (prefilled from `importStatus` if the backend returns one), start / cancel, progress bar polling `importStatus` every 2 s while running.
2. **پوشش داده:** first day, last day, bar count, and the list of gap days from `findDataGaps` over the chosen run range.
3. **اجرا:** symbol, from / to (prefilled by `defaultRunRange`), step («۱ دقیقه» / «۵ دقیقه (سریع)»), spread in pips (prefilled from `loadStoredSettings().estimatedSpreadPips`, with the note «با اسپرد واقعی بروکر تنظیم شود»), alignment («بسته‌شدن نیویورک» / «epoch»), start / cancel, progress (`doneSteps / totalSteps`, elapsed, estimated remaining). Blockers from `checkRunnable` are shown in Persian; for `gaps` a checkbox «با همین داده اجرا شود» sets `gapsAccepted` and the accepted gaps are stored in the run's `meta`. On start: `loadM1` for `requiredDataRange(spec)` → `runBacktestInWorkers` → `saveRun` → the dashboard source switches to the new run. `pointSize` / `digits` come from the symbol summary the dashboard already has (`storedSymbols` / snapshot); when unknown use the instrument table values for the symbol (XAUUSD: 0.01 / 2; five-digit FX: 0.00001 / 5) and show them in the form so the user can correct them.

- [ ] **Step 1: Failing tests** (logic file only; no React rendering tests)

```ts
it('defaultRunRange leaves warm-up before and run-off after', () => {});
it('defaultRunRange is null when coverage is shorter than warm-up + 1 week + run-off', () => {});
it('checkRunnable: no data', () => {});
it('checkRunnable: import running', () => {});
it('checkRunnable: range needs data outside coverage', () => { /* names the needed range */ });
it('checkRunnable: gaps block until accepted', () => { /* gapsAccepted false -> {kind:'gaps'}; true -> null */ });
it('buildRunSpec passes settings through buildBacktestSettings and sets defaults', () => { /* spec.settings.timeframes['1m'].showBoxes === true; warmupMs, runoffMs defaults */ });
it('loadStoredSettings returns defaults when nothing is stored and merges new keys', () => { /* stub localStorage */ });
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement logic, then the panel. **Step 4:** PASS; `npx tsc --noEmit`, `npm run build` pass.
- [ ] **Step 5: Commit** — `feat(dashboard): deep-backtest tab for import, coverage and runs`.

---

### Task 6: Backend — copy a trade's window into the chart cache

**Files:**
- Modify: `backend/backtest_api.py`, `backend/cache_service.py`
- Test: `backend/tests/test_backtest_inspect.py`

**Interfaces:**
- Consumes: `BacktestStore.get_m1` (Plan 2 Task 1), `cache_service.upsert_candles` (`backend/cache_service.py:540`).
- Produces:

```python
# cache_service.py
def rebuild_window_from_1m(self, symbol: str, from_ms: int, to_ms: int, target_tfs: List[str]) -> Dict[str, int]
    # for each tf: delete rows of (symbol, tf) with from_aligned <= timestamp < to_aligned, then insert bars aggregated from the 1m rows of that span
    # (epoch buckets, same aggregation as resample_between_tfs); returns {tf: rows_written}

# POST /api/backtest/inspect-window   body {symbol, from_ms, to_ms}
# -> {"copied_m1": int, "rebuilt": {"5m": int, "15m": int, "30m": int, "1h": int}}
```

Endpoint steps: round `from_ms` down and `to_ms` up to whole hours; refuse a span over 14 days (400); delete the chart cache's `1m` rows of that symbol inside the span, upsert the store's 1m bars for the span, then `rebuild_window_from_1m(symbol, from, to, ["5m", "15m", "30m", "1h"])`. Timeframes `4h`, `1D`, `1W` are not touched. Returns 404 when the store has no bars in the span.

- [ ] **Step 1: Failing tests**

```python
def test_copies_store_bars_and_replaces_existing_1m(): ...   # cache has a synthetic 1m bar inside the span with other prices -> after the call the cache's 1m rows in the span equal the store's
def test_rebuilds_intraday_timeframes_only(): ...            # 5m/15m/30m/1h rows inside the span are rebuilt from the copied 1m; a marker 4h row and a marker 1D row are unchanged
def test_rows_outside_span_untouched(): ...                  # 1m and 1h marker rows before and after the span are unchanged
def test_span_limit(): ...                                   # 15 days -> 400
def test_empty_store_window_is_404(): ...
def test_feed_mode_unchanged(): ...
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** new file + whole backend suite PASS.
- [ ] **Step 5: Commit** — `feat(backtest): copy one trade's 1m window into the chart cache for inspection`.

---

### Task 7: Show a backtest trade on the chart

**Files:**
- Modify: `sync/flagProSyncBus.ts`, `store/useFlagProStore.ts`, `overlay/useFlagProChartMount.tsx` (command handler near line 552), `overlay/flagProCanvasLayer.ts`, `dashboard/FlagProDashboardApp.tsx` (journal row actions near 1730-1750), `backtest/backtestApi.ts`
- Create: `overlay/inspectTrade.ts`
- Test: `__tests__/inspectTrade.test.ts`

**Interfaces:**
- Consumes: `BacktestTrade` (Plan 2), the endpoint of Task 6, `useChartStore` actions `setSymbol` (`store/useChartStore.ts:335`), `setTimeframe` (`:338`), `startReplayFromDate` (`:428`), `exitReplayMode` (`:437`).
- Produces:

```ts
// flagProSyncBus.ts — two new members of FlagProBroadcastMessage and of sendDashboardCommandToChart's argument
| { type: 'inspect_backtest_trade'; symbol: string; trade: BacktestTrade; sentAtMs: number }
| { type: 'chart_ping'; sentAtMs: number } | { type: 'chart_pong'; symbol: string; sentAtMs: number }
export function isChartTabOpen(timeoutMs?: number): Promise<boolean>; // posts chart_ping, resolves true on the first chart_pong within timeoutMs (default 600)

// backtestApi.ts
inspectWindow(symbol: string, fromMs: number, toMs: number): Promise<{ copiedM1: number; rebuilt: Record<string, number> }>;

// store/useFlagProStore.ts
inspectedTrade: BacktestTrade | null; setInspectedTrade(t: BacktestTrade | null): void;

// overlay/inspectTrade.ts
export function inspectWindowFor(trade: BacktestTrade): { fromMs: number; toMs: number };
  // from = min(boxGeometry.t1Ms, entryTimeMs) - 12h ; to = max(exitTimeMs || entryTimeMs, entryTimeMs) + 12h, capped to a 14-day span keeping the entry inside
export function replayStartMs(trade: BacktestTrade): number; // entryTimeMs - 60_000 : the replay clock must not be past the entry
export interface InspectOverlayShape { box: { t1Ms: number; t2Ms: number; top: number; bottom: number; label: string; isBuy: boolean };
  lines: Array<{ kind: 'entry' | 'sl' | 'tp1' | 'tp2' | 'tp3' | 'tp4'; price: number }>;
  entry: { timeMs: number; price: number }; exit: { timeMs: number; price: number } | null; }
export function buildInspectOverlay(trade: BacktestTrade): InspectOverlayShape;
```

Flow on the dashboard: the journal gets a second row button «نمایش روی چارت», shown only on a run source. On click: `await isChartTabOpen()`; if false show the toast «تب چارت باز نیست»; otherwise `sendDashboardCommandToChart({ type: 'inspect_backtest_trade', symbol, trade })`. The chart tab answers `chart_ping` with `chart_pong` from `pane-1`.

Flow on the chart tab (`pane-1` only), in this order: `await backtestApi.inspectWindow(symbol, ...inspectWindowFor(trade))` (on failure show the error and stop) → if the chart symbol differs, `setSymbol(symbol)` → `setTimeframe('1m')` → `await startReplayFromDate(replayStartMs(trade))` → `setTimeframe(trade.tf)` (a timeframe switch during replay keeps the replay clock, `store/useChartStore.ts:779-800`) → `setInspectedTrade(trade)`. The canvas layer draws `buildInspectOverlay(inspectedTrade)` as its own layer, independent of the pipeline's boxes: the node rectangle with `nodeName` as label, the entry / SL / TP1–TP4 lines, and the exit marker (only when the replay clock has reached it — before that the future is not drawn). `setInspectedTrade(null)` on replay exit and on `Esc`.

- [ ] **Step 1: Failing tests**

```ts
it('inspectWindowFor surrounds box start and exit by 12 hours', () => {});
it('inspectWindowFor caps the span at 14 days and keeps the entry inside', () => {});
it('inspectWindowFor handles an open trade (exitTimeMs 0)', () => {});
it('replayStartMs is one minute before the entry', () => {});
it('buildInspectOverlay maps box geometry, name, entry, SL and four TPs', () => { /* label === trade.nodeName; 6 lines; isBuy */ });
it('buildInspectOverlay has no exit for an open trade', () => {});
it('isChartTabOpen resolves false when nobody answers', async () => { /* stub BroadcastChannel */ });
it('isChartTabOpen resolves true on chart_pong', async () => {});
it('the new message types pass through subscribeFlagProSync', () => {});
```

- [ ] **Step 2:** FAIL. **Step 3:** Implement the pure file and the bus first, then the handler, the layer and the journal button. **Step 4:** PASS; `npx tsc --noEmit`, `npm run build` pass.
- [ ] **Step 5: Commit** — `feat(flagpro): open a backtest trade on the chart in replay`.

---

### Task 8: Whole-plan verification

- [ ] **Step 1:** Backend `python -m pytest -q`; frontend `npm test`, `npx tsc --noEmit`, `npm run build` — all pass. Paste the summary lines.
- [ ] **Step 2: Manual run-through (needs backend + frontend running and data imported in Plan 2).** Start both (`uvicorn main:app --port 8000` in `backend/`; `npm run dev` in `frontend/`). In the dashboard tab: import or confirm coverage → run 2 weeks → the run is selected → the node-type table shows rows with totals and win rates → change «حداقل نمونه» and see rows dim → open the mouth/DP table → in the journal click «نمایش روی چارت» on three trades of different timeframes and check on the chart that the rectangle, the entry line and the name match the journal row and that the replay clock is before the entry. Write down what was seen for each of the three trades.
- [ ] **Step 3:** If Step 2 cannot be done on this machine, say exactly what was not checked.
- [ ] **Step 4: Report** to the user in Persian: test counts, what was seen in Step 2, anything not verified, and the list of node types with their sample sizes from the 2-week run (numbers only, no recommendation — choosing "kings" is the user's decision).

---

## Model split

| Task | Model | Why |
|---|---|---|
| 1, 2, 3 | sonnet | pure functions, fully specified by tests |
| 4 | sonnet | conversion + wiring in one large component |
| 5 | sonnet | form and orchestration; logic is unit-tested |
| 6 | sonnet | one endpoint with clear tests |
| 7 | opus | cross-tab flow, replay timing and a new canvas layer — easiest place for a subtle mistake |
| 8 | sonnet | verification |

Order: 1, 2, 3 and 6 are independent of each other and can run in parallel. 4 needs 2 and 3. 5 needs 4. 7 needs 4 and 6. 8 last.

## Not in this plan (Phase 2, after the user has read the numbers)

- Choosing which node types are shown on the chart from the statistics ("kings" selection and the «اعمال سلاطین روی چارت» path, which today keys by the legacy role string).
- Making the live chart name nodes with the same all-timeframes-active set the backtest uses (spec decision 23).
- Replacing the legacy role strings in the passport's chain text (`engine/chainEngine.ts`, causal / fractal chain lines).
