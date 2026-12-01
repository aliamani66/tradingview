# FlagPro Phase 1 — Plan 2 of 3: Backtest Data and Walk-Forward Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce a trustworthy list of trades per node type over months of real 1-minute data, where every trade is labelled with the name the node had at the moment of entry (no look-ahead).

**Architecture:** The backend gets a separate 1m store (its own DuckDB file) with its own import job; nothing in it is ever synthesized and it never touches the chart's candle cache. The frontend gets a walk-forward engine: a clock steps through time, at each step the existing FlagPro pipeline runs on data up to that moment only, and a recorder keeps, per node, the intervals during which it carried each name. Trades are then simulated once, per node, with the same single-node trade logic the live chart uses (extracted into a shared function). Because the pipeline is stateless, splitting the range into segments gives identical results.

**Tech Stack:** Python 3 / FastAPI / DuckDB / SQLite / pytest (backend); TypeScript / Vitest / native Vite Web Worker (frontend).

**Spec:** `docs/superpowers/specs/2026-12-01-flagpro-phase1-mouth-walkforward-design.md` — section 6.5 and decisions 19–24 of section 7. Plan 1 (`2026-12-01-flagpro-phase1-plan1-chart-engine.md`) is already implemented on branch `feat/flagpro-phase1-engine`; this plan builds on it. Plan 3 (dashboard) consumes the interfaces listed under "Produces" here.

## Global Constraints

- Work on branch `feat/flagpro-phase1-backtest`, created from `feat/flagpro-phase1-engine`.
- No new runtime dependency, frontend or backend.
- UI text Persian; code, comments, identifiers English. Commit messages English with the WHY in the body. Commit per task; never push unless the user asks.
- The backtest import path must never write to `ohlcv_candles`, never call `clear_cached_candles`, never call `set_feed_mode`. It may read `cache.get_setting("dukascopy_proxy")`.
- Only real 1m candles enter the backtest store. No resampled, synthesized or gap-filled bars.
- `simulateFlagProTrades` output on the live chart must not change (golden test in Task 8).
- `runFlagProPipeline` default behaviour must not change; new behaviour is behind an optional parameter.
- At step time `T` the engine may read only 1m candles with `timestamp + 60_000 <= T`.
- Backtest spread is one explicit number for the whole run (`spreadPips`); the `spread` field of stored candles is ignored.
- The frontend calls the backend with absolute URLs (existing convention): `http://localhost:8000/api/...`.
- Frontend paths are relative to `frontend/src/flagpro/` unless they start with `frontend/`, `backend/` or `docs/`.

## Review Focus

1. A day with no bars or far fewer bars than its neighbours inside the run range (holiday, failed download): coverage reports it and the run does not silently proceed as if data were complete. (Tasks 1, 12)
2. Weekend gap: no HTF bar is built for a bucket that has no 1m candle; the slicer does not produce an empty forming bar. (Tasks 4, 5)
3. A node whose name changes while its limit order is waiting: the waiting restarts under the new name and direction; the old interval yields no trade. (Task 10)
4. A node that disappears after entry: its trade stays, with the type it had at entry. (Task 10)
5. The run range ends while a trade is open: the trade is stored with `isOpen: true` and is not counted as a loss. (Task 10)

## Design decisions fixed by this plan

- **Step clock.** Steps are at whole minutes. The 1m series seen at `T` ends with a closed bar; higher timeframes end with a forming bar built from the 1m bars of the current bucket (nothing if the bucket has no 1m bar yet). The pipeline is called with its default `lastBarClosed: false`, so a 1m pivot is registered one bar later than strictly possible. Names can therefore be seen later than live by at most one step, never earlier.
- **HTF alignment.** `5m`, `15m`, `1h`: epoch buckets. `4h`, `1D`, `1W`: New-York-close buckets (day opens at 17:00 America/New_York; `4h` bars count from that open; week opens Sunday 17:00 New York). Alignment is a run parameter (`'ny_close' | 'epoch'`) stored with the run.
- **Segments.** Every segment feeds its slicer from the same global data start and fast-forwards (no pipeline calls) to its own start. This makes segment results identical to a single-segment run by construction.
- **Trades are simulated after the walk**, once per node, from the recorded intervals. The walk records labels only.
- **Node key.** `` `${tf}|${Math.min(topPivotTimeMs, bottomPivotTimeMs)}|${Math.max(topPivotTimeMs, bottomPivotTimeMs)}` ``.
- **Signature.** `` `${nodeTypeKey}|${isBuy ? 'B' : 'S'}` ``.

---

## File Structure

| File | Responsibility |
|---|---|
| `backend/backtest_store.py` (create) | separate DuckDB file with real 1m candles: upsert, coverage, range read |
| `backend/backtest_import_service.py` (create) | background import job into the store (Dukascopy, local `.hcc`) |
| `backend/backtest_api.py` (create) | `/api/backtest/*` router: import, coverage, candles, runs |
| `backend/dukascopy_service.py` (modify) | lift the per-day fetch closure into a module-level function |
| `backend/flagpro_service.py` (modify) | `flagpro_backtest_runs` table + run storage functions |
| `backend/tests/test_backtest_*.py` (create) | backend tests |
| `backtest/htfBuilder.ts` (create) | bucket starts and HTF bars from 1m, with alignment |
| `backtest/asOfSlicer.ts` (create) | incremental "as of T" view of all timeframes |
| `backtest/runSettings.ts` (create) | run spec type and settings overrides |
| `backtest/nodeTimeline.ts` (create) | node key, signature, interval recorder, segment merge |
| `backtest/tradePass.ts` (create) | one trade per node from its intervals |
| `backtest/runner.ts` (create) | walk loop, segments, progress, cancel |
| `backtest/backtest.worker.ts` (create) | Web Worker wrapper around the runner |
| `backtest/backtestApi.ts` (create) | fetch helpers for `/api/backtest/*` |
| `engine/singleNodeSim.ts` (create) | single-node trade logic shared by live chart and backtest |
| `engine/tradeSimulator.ts`, `engine/pipeline.ts`, `types.ts` (modify) | call the shared function; `labels_only` mode |
| `__tests__/backtest*.test.ts` (create) | frontend tests |

---

### Task 1: Backend baseline and the separate 1m store

**Files:**
- Create: `backend/backtest_store.py`
- Test: `backend/tests/test_backtest_store.py`

**Interfaces:**
- Produces:

```python
class BacktestStore:
    def __init__(self, db_path: Optional[str] = None) -> None   # default: backend/data/backtest_m1.duckdb
    def upsert_m1(self, symbol: str, candles: List[Dict[str, Any]]) -> int      # keys: timestamp(ms), open, high, low, close, volume; returns rows written
    def get_m1(self, symbol: str, from_ms: int, to_ms: int, limit: int = 50000) -> List[Dict[str, Any]]  # from_ms <= timestamp < to_ms, ascending
    def coverage(self, symbol: str) -> List[Dict[str, Any]]     # [{"day": "YYYY-MM-DD" (UTC), "bars": int}], ascending
    def data_range(self, symbol: str) -> Dict[str, int]         # {"first_ms", "last_ms", "bars"}; zeros when empty
    def symbols(self) -> List[str]
    def delete_symbol(self, symbol: str) -> int
    def close(self) -> None
```

Table: `bt_candles_m1(symbol VARCHAR NOT NULL, timestamp BIGINT NOT NULL, open DOUBLE NOT NULL, high DOUBLE NOT NULL, low DOUBLE NOT NULL, close DOUBLE NOT NULL, volume DOUBLE NOT NULL, PRIMARY KEY(symbol, timestamp))`. One shared connection guarded by a `threading.Lock`, same pattern as `cache_service.py:21-25`. Timestamps that are not a multiple of 60 000 are rejected with `ValueError`.

- [ ] **Step 1: Environment.** In `backend/`: create `.venv` if missing (`python -m venv .venv`), `pip install -r requirements.txt`, run `python -m pytest -q`. Record pass count. Note: `tests/conftest.py` monkeypatches `duckdb.connect` to `:memory:`, so store tests get an in-memory database.
- [ ] **Step 2: Failing tests** in `test_backtest_store.py`:

```python
def test_upsert_and_range_read(): ...   # 3 candles at 0, 60_000, 120_000 -> get_m1(sym, 60_000, 180_000) returns 2, ascending
def test_upsert_is_idempotent(): ...    # same candle twice -> data_range()["bars"] == 1, second value wins
def test_coverage_counts_per_utc_day(): ...  # 2 bars on 2024-01-02, 1 on 2024-01-03 -> [{"day":"2024-01-02","bars":2},{"day":"2024-01-03","bars":1}]
def test_rejects_non_minute_timestamp(): ...  # timestamp 30_000 -> ValueError
def test_symbols_are_isolated(): ...    # XAUUSD and EURUSD do not see each other's rows
def test_empty_symbol(): ...            # data_range == {"first_ms":0,"last_ms":0,"bars":0}; coverage == []
```

- [ ] **Step 3:** Run `python -m pytest tests/test_backtest_store.py -q` — FAIL (module missing).
- [ ] **Step 4:** Implement `BacktestStore`.
- [ ] **Step 5:** Run — PASS; run the whole backend suite — PASS.
- [ ] **Step 6: Commit** — `feat(backtest): separate real-1m candle store`.

---

### Task 2: Import job into the store

**Files:**
- Modify: `backend/dukascopy_service.py` (the nested `fetch_day` closure inside `_download_async`, about lines 957-985)
- Create: `backend/backtest_import_service.py`
- Test: `backend/tests/test_backtest_import.py`

**Interfaces:**
- Consumes: `BacktestStore` (Task 1); `decode_bi5_m1_candles`, `DUKASCOPY_INSTRUMENTS`, `discover_local_mt5_hcc_sources`, `decode_mt5_hcc_files_for_symbol`, `detect_windows_proxy_hint` (existing).
- Produces:

```python
# dukascopy_service.py — module level, behaviour identical to the old closure
async def fetch_dukascopy_day(client, sem, base_url: str, instrument: Dict[str, Any], day: date) -> Tuple[date, List[Dict[str, Any]], str]

# backtest_import_service.py
class BacktestImportService:
    def __init__(self, store: BacktestStore, cache_service, day_fetcher=None) -> None  # day_fetcher: test seam, defaults to fetch_dukascopy_day
    def start(self, symbol: str, start_date: str, end_date: str, source: str = "dukascopy", proxy_url: str = "") -> Dict[str, Any]
        # source: "dukascopy" | "local_hcc"; returns {"started": bool, "message": str}; one job at a time
    def get_status(self) -> Dict[str, Any]
        # {"running","progress_pct","symbol","completed_days","total_days","bars_imported","message","error","started_at_ms","finished_at_ms"}
    def cancel(self) -> Dict[str, Any]
```

Job model: `threading.Thread(daemon=True)` running `asyncio.run(...)`, in-memory state copied under a lock — the same pattern as `DukascopyService.start_download`. Bars are written with `store.upsert_m1` in chunks; the `spread` key is dropped. Proxy: `proxy_url` argument, else `cache.get_setting("dukascopy_proxy")`, else `detect_windows_proxy_hint()`. An unknown symbol returns `{"started": False, ...}`.

- [ ] **Step 1: Failing tests**

```python
def test_import_writes_only_to_store(): ...
    # fake day_fetcher returns 3 bars/day for 2 days; after the job finishes (poll get_status until not running):
    # store.data_range("XAUUSD")["bars"] == 6
    # row count of ohlcv_candles for XAUUSD is unchanged (insert 1 marker row before, still exactly that row after)
    # cache_service.get_feed_mode() is unchanged
def test_status_reports_progress_and_finish(): ...  # completed_days == total_days == 2, running False, error == ""
def test_second_start_while_running_is_refused(): ...
def test_cancel_stops_job(): ...        # slow fake fetcher; cancel; running False; bars < total
def test_unknown_symbol_refused(): ...
def test_failed_day_is_reported_not_fatal(): ...  # fetcher returns ([], "http_404") for one day -> job finishes, message names the day count that failed
def test_refactored_fetch_keeps_existing_import_working(): ...  # existing dukascopy tests still pass; if none exist, call fetch_dukascopy_day with a fake client returning a known .bi5 payload and assert decoded bars
```

- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Lift the closure to `fetch_dukascopy_day` and make `_download_async` call it (no behaviour change). Then implement `BacktestImportService`.
- [ ] **Step 4:** Run the new file and the whole backend suite — PASS.
- [ ] **Step 5: Commit** — `feat(backtest): import job that fills the backtest store without touching the chart cache`.

---

### Task 3: Backtest API and run storage

**Files:**
- Create: `backend/backtest_api.py`
- Modify: `backend/flagpro_service.py` (`init_flagpro_sqlite`, new functions), `backend/main.py` (create store + service, `app.include_router(backtest_router)`, close the store in `lifespan`)
- Test: `backend/tests/test_backtest_api.py`

**Interfaces:**
- Produces (all under prefix `/api/backtest`, payloads are plain JSON dicts like the existing endpoints):

| Method & path | Request | Response |
|---|---|---|
| `POST /import/start` | `{symbol, start_date, end_date, source?, proxy_url?}` | `{started, message}` |
| `GET /import/status` | — | status dict of Task 2 |
| `POST /import/cancel` | — | `{cancelled: bool}` |
| `GET /coverage?symbol=` | — | `{symbol, first_ms, last_ms, bars, days: [{day, bars}]}` |
| `GET /candles?symbol=&from_ms=&to_ms=&limit=` | limit default 50000, max 100000 | `{candles: [...], next_from_ms: int \| null}` (`next_from_ms` = last timestamp + 60000 when the page is full) |
| `POST /runs` | `{id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment, meta: {...}, trades: [...]}` | `{saved: true, id}` |
| `GET /runs?symbol=` | — | `[{id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment, trades_count, created_at_ms, meta}]` (no trades) |
| `GET /runs/{id}` | — | the full run including `trades`; 404 when missing |
| `DELETE /runs/{id}` | — | `{deleted: bool}` |

Storage: SQLite table in the existing FlagPro database.

```sql
CREATE TABLE IF NOT EXISTS flagpro_backtest_runs (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    from_ms INTEGER NOT NULL,
    to_ms INTEGER NOT NULL,
    step_sec INTEGER NOT NULL,
    spread_pips REAL NOT NULL,
    htf_alignment TEXT NOT NULL,
    trades_count INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL,
    meta_json TEXT NOT NULL,
    trades_gz BLOB NOT NULL
);
```

`trades_gz` = `gzip.compress(json.dumps(trades).encode())`. Request bodies for `POST /runs` can be tens of MB; do not log them.

- [ ] **Step 1: Failing tests** (FastAPI `TestClient`, see `tests/conftest.py`; point the SQLite path at a temp file with `monkeypatch.setattr(flagpro_service, "SQLITE_PATH", tmp_path / "t.sqlite")` and call `init_flagpro_sqlite()`):

```python
def test_coverage_endpoint_empty_symbol(): ...     # bars 0, days []
def test_candles_pagination(): ...                 # 5 bars, limit=2 -> 2 bars + next_from_ms; following pages return the rest; last page next_from_ms is None
def test_run_roundtrip(): ...                      # POST 3 trades -> GET list has trades_count 3 and no "trades" key -> GET by id returns the same 3 trades
def test_run_delete(): ...
def test_get_missing_run_is_404(): ...
def test_import_start_validates_dates(): ...       # end before start -> 400
def test_candles_limit_is_capped(): ...            # limit=10**9 behaves as 100000
```

- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run new file + whole backend suite — PASS.
- [ ] **Step 5: Commit** — `feat(backtest): API for import, coverage, candles and stored runs`.

---

### Task 4: Higher-timeframe bars from 1m, with New-York-close alignment

**Files:**
- Create: `backtest/htfBuilder.ts`
- Test: `__tests__/backtestHtf.test.ts`

**Interfaces:**
- Produces:

```ts
export type HtfAlignment = 'ny_close' | 'epoch';
export function bucketStartMs(tsMs: number, tf: FlagProTimeframe, alignment: HtfAlignment): number;
export function buildHtfFromM1(m1: Candle[], tf: FlagProTimeframe, alignment: HtfAlignment): Candle[];
export interface AlignmentMismatch { timestampMs: number; field: 'missing' | 'open' | 'high' | 'low' | 'close'; built: number; reference: number; }
export function compareWithReference(built: Candle[], reference: Candle[], priceTol: number, maxSamples?: number): { compared: number; mismatches: number; samples: AlignmentMismatch[] };
```

Rules: `1m` returns the input; `5m`, `15m`, `1h` always use `Math.floor(ts / tfMs) * tfMs`. With `'ny_close'`: a `1D` bucket starts at 17:00 America/New_York of the trading day containing `ts`; `4h` buckets are 4-hour slices counted from that day open; a `1W` bucket starts at Sunday 17:00 New York. Use `Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ... })` to get the New York wall clock (handles daylight saving); cache the offset per UTC day. Bars: open = first, high = max, low = min, close = last, volume = sum; no `spread` field; a bucket with no 1m bar produces no bar.

- [ ] **Step 1: Failing tests**

```ts
it('ny_close day opens at 22:00 UTC in winter', () => expect(bucketStartMs(Date.UTC(2024, 0, 10, 12), '1D', 'ny_close')).toBe(Date.UTC(2024, 0, 9, 22)));
it('ny_close day opens at 21:00 UTC in summer', () => expect(bucketStartMs(Date.UTC(2024, 6, 10, 12), '1D', 'ny_close')).toBe(Date.UTC(2024, 6, 9, 21)));
it('4h buckets count from the day open', () => expect(bucketStartMs(Date.UTC(2024, 0, 10, 3, 30), '4h', 'ny_close')).toBe(Date.UTC(2024, 0, 10, 2)));
it('week opens Sunday 17:00 New York', () => expect(bucketStartMs(Date.UTC(2024, 0, 10, 12), '1W', 'ny_close')).toBe(Date.UTC(2024, 0, 7, 22)));
it('epoch alignment equals resampleCandles', () => { /* buildHtfFromM1(m1,'4h','epoch') deep-equals resampleCandles(m1,'4h') after removing spread */ });
it('5m/15m/1h ignore the alignment', () => { /* same output for both alignments */ });
it('builds no bar for a bucket without 1m candles (weekend gap)', () => { /* Fri 21:00Z..21:59Z and Sun 22:00Z..22:59Z -> 1h bars only for those two hours */ });
it('the daylight-saving switch day has no overlapping or missing bucket', () => { /* 2024-03-08..2024-03-12 continuous 1m: every 1m bar falls in exactly one 4h bucket, bucket starts strictly increase */ });
it('compareWithReference reports a shifted series', () => { /* reference built with 'epoch', built with 'ny_close' -> mismatches > 0, samples[0].field === 'missing' */ });
```

- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** — `feat(backtest): build higher-timeframe bars from 1m with New-York-close alignment`.

---

### Task 5: Incremental "as of T" slicer

**Files:**
- Create: `backtest/asOfSlicer.ts`
- Test: `__tests__/backtestSlicer.test.ts`

**Interfaces:**
- Consumes: `bucketStartMs`, `buildHtfFromM1` (Task 4); reference semantics `sliceCandlesAtReplayTime` (`frontend/src/services/replayEngine.ts:34`).
- Produces:

```ts
export const DEFAULT_BAR_CAPS: Record<FlagProTimeframe, number>; // '1m': 5000, '5m': 5000, '15m': 4000, '1h': 3000, '4h': 2000, '1D': 1500, '1W': 500
export interface AsOfView { tMs: number; mtfCandles: MtfCandleMap; } // every timeframe incl. '1m'; arrays are owned by the slicer — treat as read-only, valid until the next advanceTo
export class AsOfMtfSlicer {
  constructor(m1: Candle[], alignment: HtfAlignment, barCaps?: Partial<Record<FlagProTimeframe, number>>);
  advanceTo(tMs: number): AsOfView;   // tMs must be >= the previous call's tMs, else throws
}
```

Semantics at `T`: `1m` = bars with `timestamp + 60_000 <= T`. For each higher timeframe: all bars whose bucket is complete relative to `T` (bucket start + tf length <= `T`, by bucket arithmetic — not by the next bar's presence), plus one forming bar aggregated from the visible 1m bars of the bucket containing `T - 1` when that bucket is not complete and has at least one visible 1m bar. Each series is trimmed to its cap from the left. Cost per `advanceTo` must be proportional to the number of newly visible 1m bars, not to the series length (keep cursors; mutate the forming bar; reuse arrays).

- [ ] **Step 1: Failing tests**

```ts
it('matches a from-scratch reference at 200 random times', () => {
  // reference(T): m1Vis = m1.filter(c => c.timestamp + 60000 <= T); for each tf: buildHtfFromM1(m1Vis, tf, alignment), trimmed to cap
  // 3 weeks of synthetic 1m with a weekend gap; sorted random T at whole minutes; deep-equal for all 7 timeframes
});
it('never exposes a 1m bar that has not closed', () => { /* last 1m bar timestamp + 60000 <= T for every step */ });
it('forming bar grows minute by minute and becomes the closed bar', () => { /* at T inside a 5m bucket high/low/close track the visible 1m bars; at bucket end it equals the built 5m bar */ });
it('no forming bar across a weekend gap', () => { /* T = Saturday noon: last 1h bar is the Friday one, complete */ });
it('throws when time goes backwards', () => {});
it('respects caps', () => { /* cap '1m': 100 -> length <= 100 and it is the latest 100 */ });
it('advancing 100 000 steps takes under 3 seconds', () => { /* 100k minutes of 1m; loop advanceTo; expect(elapsedMs).toBeLessThan(3000) */ });
```

- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** — `feat(backtest): incremental as-of view of all timeframes`.

---

### Task 6: `labels_only` pipeline mode and run settings

**Files:**
- Modify: `engine/pipeline.ts`, `types.ts` (`FlagProComputedSnapshot`)
- Create: `backtest/runSettings.ts`
- Test: `__tests__/backtestSettings.test.ts`

**Interfaces:**
- Produces:

```ts
// pipeline.ts — new optional param
runFlagProPipeline({ ..., mode?: 'full' | 'labels_only' })   // default 'full'
// types.ts
FlagProComputedSnapshot.allIndepPivots?: IndependentPivotItem[];  // set only in labels_only: the unfiltered registry (ipRegistry.getAll())

// runSettings.ts
export interface BacktestRunSpec {
  id: string;
  symbol: string;
  fromMs: number; toMs: number;       // entries are taken in [fromMs, toMs)
  stepSec: 60 | 300;
  spreadPips: number;
  htfAlignment: HtfAlignment;
  warmupMs: number;                   // default 8 * 7 * 86_400_000
  runoffMs: number;                   // default 5 * 86_400_000 — data needed after toMs for exits
  pointSize: number; digits: number;
  settings: FlagProSettings;          // already passed through buildBacktestSettings
}
export const DEFAULT_WARMUP_MS: number; export const DEFAULT_RUNOFF_MS: number;
export function buildBacktestSettings(base: FlagProSettings): FlagProSettings;
```

`labels_only` skips: `simulateFlagProTrades`, `selectSmartVisibleBoxes`, `resolveIndepPivotSourceNodes`, `detectBoxStructuralReactions`, and the retention trim. It keeps everything that decides a name: detection, Origin/LS, edge-break events, DP, RS, swaps, finalize, mouth, passports. It returns `boxes` = every computed box whose timeframe has `showBoxes` plus mouth boxes; `visibleBoxes`, `trades`, `allEvaluatedTrades` empty; `allIndepPivots` set.

`buildBacktestSettings` returns a deep copy with: every timeframe `showBoxes = true` and `visibleRoles` all true (including `dp`); `tradeMacroTFs = true`; `historyDaysBack = 0`; `boxDisplayFilter = 'all'`; `smartDisplayMode = false`; `enableProximityRadar = false`; `enableReactionRadar = false`; `autoRevealM1Reactions = false`; `showIndepPivotSourceNodes = false`; `enableTradeSimulation = true`. Untouched: `zigzag`, each timeframe's `useAsIndepPivot` / `showMouth` / `originIpSource`, the `enable*` role toggles, `removeOverlapping`, `overlapThreshold`, `extensionMode`, `backwardExtension`, all `sl*` fields, `limitExpirationBars`, the filter toggles.

- [ ] **Step 1: Failing tests**

```ts
it('buildBacktestSettings turns every timeframe on and leaves structure alone', () => {
  const base = structuredClone(DEFAULT_FLAGPRO_SETTINGS); base.timeframes['1h'].useAsIndepPivot = true; base.zigzag.swingBars = 5; base.slMode = 'fixed_pips';
  const s = buildBacktestSettings(base);
  for (const tf of TF_TOP_DOWN_ORDER) { expect(s.timeframes[tf].showBoxes).toBe(true); expect(Object.values(s.timeframes[tf].visibleRoles).every(Boolean)).toBe(true); }
  expect(s.historyDaysBack).toBe(0); expect(s.smartDisplayMode).toBe(false); expect(s.showIndepPivotSourceNodes).toBe(false);
  expect(s.timeframes['1h'].useAsIndepPivot).toBe(true); expect(s.zigzag.swingBars).toBe(5); expect(s.slMode).toBe('fixed_pips');
  expect(base.timeframes['1m'].showBoxes).toBe(false); // input not mutated
});
it('labels_only gives the same names as full mode', () => {
  // origin scenario (fixtures/originScenario.ts, mouthAtBreak: true) with buildBacktestSettings; run both modes at tEnd on the same inputs;
  // map id -> nodeTypeKey of full.boxes is a subset-equal of labels.boxes for every id present in both, and every full.boxes id with showBoxes tf is present in labels.boxes
});
it('labels_only returns no trades and no visible selection', () => { /* trades, allEvaluatedTrades, visibleBoxes all empty; allIndepPivots non-empty */ });
it('default mode is unchanged', () => { /* a call without mode deep-equals a call with mode: 'full' except computedAtMs */ });
```

- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** new file + whole suite PASS.
- [ ] **Step 5: Commit** — `feat(backtest): labels-only pipeline mode and run settings`.

---

### Task 7: Measure the cost of one step (report before going on)

**Files:**
- Test: `__tests__/backtestCost.test.ts`

**Interfaces:**
- Consumes: `AsOfMtfSlicer`, `runFlagProPipeline({ mode: 'labels_only' })`, `buildBacktestSettings`.

- [ ] **Step 1:** Write a test that builds 8 weeks of synthetic 1m candles (random walk with a fixed seed, weekend gaps, about 80 000 bars), then for the last 2 000 minutes calls `slicer.advanceTo(T)` and `runFlagProPipeline({ chartTf: '1m', chartCandles: view.mtfCandles['1m'], mtfCandles: view.mtfCandles, settings, mode: 'labels_only', ... })`. Record the median and 95th-percentile step time and the box count, write them to `frontend/backtest-cost.txt` (git-ignored: add the file name to `.gitignore`), and assert only that the loop finishes.
- [ ] **Step 2:** Run it. Compute the projected time for a 3-month run at 1-minute steps: `median_ms * 90_000 / 1000 / 60` minutes, single thread.
- [ ] **Step 3: Report.** Put the numbers in the task report. Target from the spec: under about 15 minutes with workers (so roughly under 40 ms per step single-threaded on 4 workers). **If the projection is above 60 minutes single-threaded, stop and report to the user before any optimisation**; do not change the pipeline in this task.
- [ ] **Step 4: Commit** — `test(backtest): measure per-step cost of the walk-forward loop`.

---

### Task 8: Extract the single-node trade logic

**Files:**
- Create: `engine/singleNodeSim.ts`
- Modify: `engine/tradeSimulator.ts` (the per-box body of `simulateFlagProTrades`, lines 284-569)
- Test: `__tests__/singleNodeSim.test.ts`

**Interfaces:**
- Produces:

```ts
export interface SingleNodeSimParams {
  box: FlagBoxItem;
  isBuy: boolean;
  originAnchorPrice: number;        // 0 when none
  entrySeries: Candle[];            // candles used for the pattern high/low and the entry scan
  exitSeries: Candle[];             // candles used for exits (1m when available)
  atrSeries: Candle[];              // box timeframe candles for ATR-based stops
  settings: FlagProSettings;
  pointSize: number; pipSize: number; digits: number;
  searchStartTimeMs?: number;       // entry scan starts at max(confirmation time, this); all waiting limits count from there
  searchEndTimeMs?: number;         // an entry at or after this time is not taken
  spreadPriceOverride?: number;     // when set, used for every bar instead of candle spread / estimatedSpreadPips
}
export function simulateSingleNodeTrade(p: SingleNodeSimParams): SimulatedTradeSetup | null; // null when no entry
```

`simulateFlagProTrades` keeps: the per-box skips (`showBoxes`, `tradeMacroTFs`), choosing `refCandles` / `exitSeries` / `atrSeries`, the Origin anchor lookup, the `historyDaysBack` cut, pushing to the two result lists and setting `hasTradeEntered`. Everything between (pattern high/low, the 4 stop-loss modes, departure, limit touch, expiry, exits, filter rejection, building the record) moves into `simulateSingleNodeTrade` unchanged. With `searchStartTimeMs`, `searchEndTimeMs` and `spreadPriceOverride` all undefined the function must behave exactly as the old inline code.

- [ ] **Step 1: Golden baseline first.** Before touching `tradeSimulator.ts`, write a test that runs the three existing pipeline fixtures (`runVisibleRolesPipeline`, `runPassportPipeline` from `__tests__/fixtures/legacyPipelines.ts`, and the origin scenario at `tEnd` with `1m`/`5m`/`15m` `showBoxes` on) and writes `JSON.stringify(snap.allEvaluatedTrades)` (with `passport` removed) to `__tests__/fixtures/golden/trades-<name>.json`. Run it once, commit the three JSON files as fixtures, then change the test to compare against them.
- [ ] **Step 2: Failing tests**

```ts
it('golden: live simulator output is byte-identical after the extraction', () => { /* three fixtures, deep-equal to the committed JSON */ });
it('searchStartTimeMs delays the entry scan', () => {
  // take a box + series from the origin scenario whose trade enters at tE; with searchStartTimeMs = tE + 10 bars the entry time is > tE or the result is null
});
it('searchEndTimeMs blocks a later entry', () => { /* searchEndTimeMs = tE -> null; searchEndTimeMs = tE + 1 -> entry at tE */ });
it('spreadPriceOverride replaces candle spread and the setting', () => {
  // candles with spread 500 (huge) and estimatedSpreadPips 50: with spreadPriceOverride = 0 the buy limit is touched exactly when low <= entry
  // and trade.spreadPips === 0
});
it('waiting limits count from the search start', () => {
  // searchStartTimeMs far after confirmation, price departs and returns right after it -> entry is taken (the 40-bar departure limit is not already expired)
});
```

- [ ] **Step 3:** Run — the last four FAIL. **Step 4:** Implement the extraction. **Step 5:** new file + whole suite PASS (golden test included).
- [ ] **Step 6: Commit** — `refactor(flagpro): share single-node trade logic between live chart and backtest`.

---

### Task 9: Node timelines

**Files:**
- Create: `backtest/nodeTimeline.ts`
- Test: `__tests__/backtestTimeline.test.ts`

**Interfaces:**
- Consumes: `resolveTradeDirection` (`engine/nodeIdentity.ts`).
- Produces:

```ts
export function nodeKeyOf(box: FlagBoxItem): string;
export function signatureOf(box: FlagBoxItem, settings: FlagProSettings): string;
export interface NodeInterval {
  fromMs: number; toMs: number | null;       // toMs null = still current when recording stopped
  signature: string; nodeTypeKey: string; nodeName: string; isBuy: boolean;
  identity: NodeIdentity;
  originAnchorPrice: number;                  // 0 when none; rule below
  box: FlagBoxItem;                           // structuredClone taken at fromMs, passport removed
  dpBreakDir: 'up' | 'down' | null; mouthBreakDir: 'up' | 'down' | null; mouthParentTfTag: string;
}
export interface NodeTimeline { key: string; tf: FlagProTimeframe; intervals: NodeInterval[]; }
export class TimelineRecorder {
  constructor(settings: FlagProSettings);
  observe(tMs: number, boxes: FlagBoxItem[], indepPivots: IndependentPivotItem[]): void;
  finish(): NodeTimeline[];                   // sorted by key
}
export function mergeSegmentTimelines(segments: NodeTimeline[][]): NodeTimeline[]; // segments in time order
```

Rules: on each `observe`, a key seen with a new signature closes the current interval at `tMs` and opens a new one; a key absent from `boxes` closes its interval at `tMs`; a key that returns later opens a new interval. `originAnchorPrice`: when `box.isOInner && settings.enableOInner`, the price of the latest pivot in `indepPivots` with `hasIP`, `timestampMs <= box.t1Ms` and `isBuy ? !isHigh : isHigh` (same rule as `tradeSimulator.ts:288-302`); else 0. Merge: when the last interval of a key in segment `n` has `toMs === null` and the first interval of the same key in segment `n+1` has the same signature and `fromMs` equal to that segment's start, they are joined (the earlier `fromMs` and `box` are kept); otherwise the open interval is closed at the next segment's start.

- [ ] **Step 1: Failing tests**

```ts
it('key does not depend on array order or box.id', () => {});
it('opens one interval per signature and closes it on change', () => {
  // t=1: box A 'M5 BU'; t=2: same; t=3: A 'M5 Origin(H4) BU'; finish ->
  // intervals [{fromMs:1,toMs:3,nodeTypeKey:'M5 BU'},{fromMs:3,toMs:null,nodeTypeKey:'M5 Origin(H4) BU'}]
});
it('closes the interval when the node disappears and reopens if it returns', () => {});
it('a direction change alone is a new signature', () => {});
it('originAnchorPrice is taken as of the interval start', () => {});
it('merge joins an interval that spans a segment boundary', () => { /* two segments split at t=5, A unchanged across -> one interval fromMs:1,toMs:null */ });
it('merge keeps a change that happens exactly at the boundary', () => {});
it('stored box is a copy', () => { /* mutating the source box after observe does not change interval.box */ });
```

- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** — `feat(backtest): per-node label timelines`.

---

### Task 10: Trades from timelines

**Files:**
- Create: `backtest/tradePass.ts`
- Test: `__tests__/backtestTrades.test.ts`

**Interfaces:**
- Consumes: `simulateSingleNodeTrade` (Task 8), `NodeTimeline` (Task 9), `buildHtfFromM1` (Task 4), `BacktestRunSpec` (Task 6).
- Produces:

```ts
export interface BacktestTrade extends SimulatedTradeSetup {
  nodeKey: string;
  labelFirstSeenMs: number;           // fromMs of the interval the entry belongs to
  isOpen: boolean;                    // not closed when the data ended
  dpBreakDir: 'up' | 'down' | null;
  mouthBreakDir: 'up' | 'down' | null;
  mouthParentTfTag: string;
  boxGeometry: { t1Ms: number; t2Ms: number; top: number; bottom: number; confirmationTimeMs: number };
}
export function simulateTimelineTrades(params: { timelines: NodeTimeline[]; m1: Candle[]; spec: BacktestRunSpec }): BacktestTrade[]; // sorted by entryTimeMs, then nodeKey
```

Rules: for each node, walk its intervals in order and call `simulateSingleNodeTrade` with `box = interval.box`, `isBuy = interval.isBuy`, `originAnchorPrice`, `entrySeries = exitSeries = m1`, `atrSeries` = the node's timeframe built once from the full `m1` with `spec.htfAlignment`, `settings = spec.settings`, `searchStartTimeMs = interval.fromMs`, `searchEndTimeMs = min(interval.toMs ?? spec.toMs, spec.toMs)`, `spreadPriceOverride = spec.spreadPips * pipSize`. The first interval that yields an entry ends the node: one trade per node. A trade whose `entryTimeMs < spec.fromMs` is dropped and still ends the node. The record's `nodeName`, `nodeTypeKey`, `identity`, `isBuy` come from the interval; `id = \`bt_${nodeKey}_${entryTimeMs}\``; `passesRoleFilter = true`; `rejectedByChartFilter` is kept as the shared function computed it. `isOpen = !isClosed`.

Before relying on `atrSeries` built from the full range: check in `engine/tradeStopLoss.ts` that `calculateSetupStopLoss` reads no bar after `evalTimeMs`. Add a test that proves it (same result when all bars after `evalTimeMs` are removed). If it does read later bars, pass a series cut at the interval start instead and say so in the report.

- [ ] **Step 1: Failing tests** (origin scenario candles; timelines built by hand or with the recorder)

```ts
it('stop-loss does not look past evalTimeMs', () => {});
it('an entry before the Origin label appears is typed by the plain name', () => {
  // intervals for [1]: 'M5 BU' [t0, tReg) then 'M5 Origin(H4) BU' [tReg, null); price returns to the box before tReg
  // -> trade.nodeTypeKey === 'M5 BU', labelFirstSeenMs === t0
});
it('an entry after the label appears is typed Origin', () => { /* price returns only after tReg -> 'M5 Origin(H4) BU' */ });
it('a name change restarts the wait under the new name and direction', () => {
  // interval 1 buy, no entry before it ends; interval 2 sell -> trade.isBuy === false, entry >= interval2.fromMs
});
it('one trade per node', () => { /* price touches twice -> exactly one trade for the key */ });
it('a node removed before entry has no trade; removed after entry keeps it', () => {});
it('no entry at or after spec.toMs; exit may be later', () => {});
it('an entry before spec.fromMs is dropped and the node is spent', () => {});
it('a trade still open at the end of data has isOpen true', () => {});
it('spread is the run spread', () => { /* every trade.spreadPips === spec.spreadPips */ });
it('output is sorted and deterministic', () => { /* two calls deep-equal */ });
```

- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** — `feat(backtest): one trade per node, typed by the label at entry`.

---

### Task 11: Runner, segments and worker

**Files:**
- Create: `backtest/runner.ts`, `backtest/backtest.worker.ts`
- Test: `__tests__/backtestRunner.test.ts`

**Interfaces:**
- Consumes: Tasks 4–6, 9, 10.
- Produces:

```ts
export interface BacktestProgress { doneSteps: number; totalSteps: number; }
export interface BacktestRunResult {
  spec: BacktestRunSpec;
  trades: BacktestTrade[];
  stats: { steps: number; nodes: number; trades: number; openTrades: number; elapsedMs: number };
}
export function requiredDataRange(spec: BacktestRunSpec): { fromMs: number; toMs: number }; // [spec.fromMs - warmupMs, spec.toMs + runoffMs)
export function splitSegments(spec: BacktestRunSpec, count: number): Array<{ fromMs: number; toMs: number }>; // contiguous, whole steps, cover [fromMs, toMs)
export function walkSegment(params: { spec: BacktestRunSpec; m1: Candle[]; segFromMs: number; segToMs: number; onProgress?: (p: BacktestProgress) => void; shouldCancel?: () => boolean }): NodeTimeline[];
export function runBacktestSync(params: { spec: BacktestRunSpec; m1: Candle[]; segments?: number; onProgress?: (p: BacktestProgress) => void; shouldCancel?: () => boolean }): BacktestRunResult;
export async function runBacktestInWorkers(params: { spec: BacktestRunSpec; m1: Candle[]; workers?: number; onProgress?: (p: BacktestProgress) => void; signal?: AbortSignal }): Promise<BacktestRunResult>;
// worker protocol
export type WorkerRequest = { type: 'walk'; spec: BacktestRunSpec; m1: Float64Array; segFromMs: number; segToMs: number } | { type: 'cancel' };
export type WorkerResponse = { type: 'progress'; doneSteps: number; totalSteps: number } | { type: 'done'; timelines: NodeTimeline[] } | { type: 'error'; message: string } | { type: 'cancelled' };
```

`walkSegment`: build an `AsOfMtfSlicer` over all of `m1` (which starts at the global data start); call `advanceTo(segFromMs)` once without running the pipeline; then for `T = segFromMs; T < segToMs; T += stepSec*1000` call `advanceTo(T)`, run the pipeline in `labels_only` mode with `chartTf: '1m'`, and `recorder.observe(T, snap.boxes, snap.allIndepPivots)`. Skip a step when no new 1m bar became visible since the previous step (weekend). Report progress every 500 steps; check `shouldCancel` at the same cadence and throw `Error('cancelled')`.

`runBacktestSync` = `splitSegments` → `walkSegment` each → `mergeSegmentTimelines` → `simulateTimelineTrades`. `runBacktestInWorkers` does the same with one `new Worker(new URL('./backtest.worker.ts', import.meta.url), { type: 'module' })` per segment (default `workers = Math.max(1, Math.min(8, navigator.hardwareConcurrency - 1))`), sends `m1` packed as a `Float64Array` of 6 numbers per bar (timestamp, open, high, low, close, volume) as a transferable copy per worker, and runs the trade pass on the caller's thread after merging. Tests exercise `runBacktestSync` only (Vitest runs in node; no Worker there).

- [ ] **Step 1: Failing tests** (origin scenario 1m candles extended with warm-up bars before it; `spec.settings = buildBacktestSettings(defaults + 4h independent pivot)`)

```ts
it('no look-ahead: scenario of spec 6.1', () => {
  // variant A (price returns to [1] before B is registered): trade on [1] has nodeTypeKey 'M5 BU'
  // variant B (returns after registration, before (3)): 'M5 Origin(H4) BU'
  // [2] entered before (3): 'M5 BU'; entered after (3): 'M5 DP(H4) BU'
  // failBelowB variant with entry before the failure: trade keeps type Origin and its real outcome; with the failure before entry: no Origin trade
});
it('past stability: moving toMs later does not change trades closed before the earlier toMs', () => {});
it('segment independence: 1 segment and 4 segments give deep-equal trades', () => {});
it('reproducible: two runs deep-equal (ignoring stats.elapsedMs)', () => {});
it('splitSegments covers the range exactly, on whole steps', () => {});
it('weekend steps are skipped', () => { /* stats.steps < (toMs-fromMs)/stepMs when the range contains a weekend */ });
it('cancel stops the walk', () => { /* shouldCancel true after first check -> throws 'cancelled' */ });
it('stepSec 300 never sees a label earlier than stepSec 60', () => { /* for every trade key present in both, labelFirstSeenMs(300) >= labelFirstSeenMs(60) */ });
it('requiredDataRange includes warm-up and run-off', () => {});
```

Add the fixture options these tests need to `__tests__/fixtures/originScenario.ts` (default off, existing inputs unchanged): a way to prepend flat warm-up bars and to place the pullback into `[1]` before or after `tBRegistered`.

- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** new file + whole frontend suite PASS; `npx tsc --noEmit` and `npm run build` pass (the worker must bundle).
- [ ] **Step 5: Commit** — `feat(backtest): walk-forward runner with segments and worker`.

---

### Task 12: API client, data checks, end-to-end run

**Files:**
- Create: `backtest/backtestApi.ts`
- Test: `__tests__/backtestApi.test.ts`

**Interfaces:**
- Consumes: Task 3 endpoints, Task 11 runner.
- Produces:

```ts
export interface CoverageDay { day: string; bars: number; }
export interface CoverageInfo { symbol: string; firstMs: number; lastMs: number; bars: number; days: CoverageDay[]; }
export interface ImportStatus { running: boolean; progressPct: number; symbol: string; completedDays: number; totalDays: number; barsImported: number; message: string; error: string; }
export interface StoredRunSummary { id: string; symbol: string; fromMs: number; toMs: number; stepSec: number; spreadPips: number; htfAlignment: HtfAlignment; tradesCount: number; createdAtMs: number; meta: Record<string, unknown>; }
export interface StoredRun extends StoredRunSummary { trades: BacktestTrade[]; }
export const backtestApi: {
  startImport(p: { symbol: string; startDate: string; endDate: string; source?: 'dukascopy' | 'local_hcc'; proxyUrl?: string }): Promise<{ started: boolean; message: string }>;
  importStatus(): Promise<ImportStatus>;
  cancelImport(): Promise<void>;
  coverage(symbol: string): Promise<CoverageInfo>;
  loadM1(symbol: string, fromMs: number, toMs: number, onPage?: (loaded: number) => void): Promise<Candle[]>; // follows next_from_ms until done
  saveRun(result: BacktestRunResult): Promise<void>;
  listRuns(symbol?: string): Promise<StoredRunSummary[]>;
  getRun(id: string): Promise<StoredRun>;
  deleteRun(id: string): Promise<void>;
};
export interface DataGap { day: string; bars: number; expected: number; }
export function findDataGaps(cov: CoverageInfo, fromMs: number, toMs: number): DataGap[];
```

`findDataGaps`: for every weekday (Mon–Fri, UTC) in `[fromMs, toMs)`, a day with fewer than 60 % of the median bar count of the weekdays in the range is a gap (`expected` = that median); Saturdays are ignored; Sundays are not required. The stored run's `meta` holds `{ settings, stats, warmupMs, runoffMs, gapsAccepted: DataGap[] }`.

- [ ] **Step 1: Failing tests** (mock `globalThis.fetch`)

```ts
it('loadM1 follows pagination until next_from_ms is null', () => {});
it('findDataGaps flags an empty weekday and a thin weekday, not a Saturday', () => {});
it('findDataGaps returns [] for an even range', () => {});
it('saveRun posts spec fields, meta and trades', () => { /* body.id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment, trades.length */ });
it('maps snake_case responses to camelCase', () => {});
it('a non-2xx response rejects with the status in the message', () => {});
```

- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5: Real-data check (needs the backend running and internet or local `.hcc` files).** Start the backend (`uvicorn main:app --port 8000` in `backend/` with the venv). Import 6 months of XAUUSD 1m through `POST /api/backtest/import/start`; confirm with `GET /api/backtest/coverage`. Then, in a throwaway script or test that is not committed:
  1. `findDataGaps` on the imported range — report the gaps.
  2. HTF alignment: fetch the live feed's H4/D1/W1 candles for an overlapping week through the existing `/api/mt5/candles` endpoint (see `frontend/src/services/api.ts`), build the same from store 1m with `'ny_close'` and with `'epoch'`, run `compareWithReference` for each — report which alignment matches and the mismatch counts.
  3. `measureRegisteredPivotStability` (Plan 1) on one month of real 1m, 5m and H4 candles — report `registered / moved / removed`.
  4. A 2-week `runBacktestSync` — report steps, median step time, trades, and the projected time for 3 months.
  If any of these cannot be done on this machine (no network, no data), say exactly which and why; do not invent numbers.
- [ ] **Step 6: Commit** — `feat(backtest): API client and data-gap check`.
- [ ] **Step 7: Final verification.** Backend `python -m pytest -q`; frontend `npm test`, `npx tsc --noEmit`, `npm run build` — all pass. Report to the user in Persian: test counts, the numbers from Step 5 and Task 7, and anything that could not be verified.

---

## Model split

| Task | Model | Why |
|---|---|---|
| 1, 3, 12 | sonnet | plain CRUD / client code, fully specified |
| 2 | sonnet | refactor of an existing closure with a test seam |
| 4 | opus | time-zone arithmetic; a silent error here shifts every H4 node |
| 5 | opus | incremental algorithm that must equal a reference exactly |
| 6, 7, 9 | sonnet | contained, tests fully specify them |
| 8 | opus | refactor that must not change live output |
| 10, 11 | opus | the no-look-ahead guarantees live here |

Order: 1 → 2 → 3 (backend) can run in parallel with 4 → 5 → 6 → 7 (frontend). Then 8 → 9 → 10 → 11 → 12 strictly in order. Task 7 is a gate: report its numbers before starting Task 8.

## Not in this plan

- Any dashboard UI: the import/run panel, the node-type table, the mouth/DP table, opening a trade on the chart (Plan 3).
- Changing the chart's own candle cache, its synthesized sub-candles or the existing Dukascopy importer's behaviour.
- Fixing the zigzag paths that move a registered pivot (needs the user's decision after the numbers of Task 12 step 5.3).
