# Design Spec: FlagPro Deep Backtest Engine Overhaul — Engine Settings, CPU-Aware Workers, Chunked SQLite Checkpointing, Pause/Resume & Browser Anti-Freeze

Date: 2026-12-04
Status: Approved by Owner (Builder-Reviewed)
Roadmap Alignment: Implements `F-03` (Chunked Deep Backtest & Stitching) and resolves deep-backtest UI freezes/OOM crashes in Firefox

---

## 1. Problem Statement & Goals

Running a deep walk-forward backtest on multi-month or multi-year ranges (e.g., `EURUSD` with ~4.2M 1m bars in `backtest_m1.duckdb`) currently causes browser tab hangs/crashes (notably in Firefox) and total loss of progress on reload:

1. **Full-range in-memory multiplication:** `backtestApi.loadM1` loads the entire `[fromMs - 8w, toMs + 5d]` dataset into browser RAM at once, `runner.ts` packs it into `Float64Array`, copies the **entire array** to every Web Worker (`Math.min(8, hw - 1)` copies simultaneously), and each worker unpacks the full array into JS `Candle` objects.
2. **Main UI thread freeze & O(T × N) bottlenecks:**
   - `mergeSegmentTimelines` and `simulateTimelineTrades` execute **synchronously on the browser's main UI thread** after workers finish (`runner.ts`), blocking all rendering and input.
   - `buildCausalPassportForTrade` (`tradePass.ts`) linearly scans all timelines and calls `structuredClone(identity)` per active box for every single trade.
   - `TimelineRecorder.observe` (`nodeTimeline.ts`) executes `structuredClone(box.identity)` and `formatNodeName` on every active box on every 1m step *before* checking whether `curOpen.signature === sig` already matches.
   - `backtest.worker.ts` walks the `m1` array three extra redundant times just to count `stepsRun` before calling `walkSegment`, even though `walkSegmentInternal` already tracks `stepsRun`.
3. **All-or-nothing persistence:** `BacktestPanel.tsx` holds everything in RAM and only calls `POST /api/backtest/runs` after 100% completion. Any hang, crash, reload, or manual cancel destroys hours of progress.
4. **No engine control / observability:** Users cannot see device CPU count or pick worker concurrency, cannot configure how often chunks save to disk, cannot pause/resume runs, and cannot inspect partial results of interrupted runs.

### Goals
- Eliminate browser UI freezes and multi-GB memory spikes during long backtests.
- Add a **Backtest Engine Settings Menu** inside the Deep Backtest panel (`BacktestPanel.tsx`) with CPU auto-detection & smart worker recommendation, configurable chunk/save interval, memory cooldown, and browser reload guard.
- Persist each completed chunk immediately to SQLite (`flagpro_analytics.sqlite`) so runs survive browser reloads, crashes, or explicit **Pause**, with one-click **Resume** and **Inspect Partial Results**.
- Preserve `1W / 1D / 4h / 1h` HTF lookback consistency across `workerCount` and `chunkDays`, and cleanly isolate chunk boundaries per owner decision.

### Non-Goals
- Porting the FlagPro indicator/pipeline from TypeScript to Python (would duplicate ~15k lines of logic and risk live-chart parity drift).
- Altering strategy rules, `nodeTypeKey` naming, `EXIT_STRATEGY_MODELS`, or `buildBacktestSettings` (`F-01` zigzag changes remain separate).

---

## 2. Validated Decisions (Owner-Approved & Builder-Reviewed)

1. **Chunk-Boundary Handling (Owner Choice: Option A — Simple Independent Chunks + Strip Incomplete Boundary Trades):**
   - Each contiguous chunk `[cFrom, cTo)` runs independently with `warmupMs` (`56 days`) of `1m` data before `cFrom` and `runoffMs` (`5 days`) after `cTo`.
   - When a chunk is NOT the final chunk (`cTo < runToMs`), any trade that remains `!isClosed` (`isOpen === true`) at the end of that chunk's `runoffMs` is marked `boundaryTruncated: true` on `BacktestTrade`.
   - During stitching (`/finalize` and partial run assembly), trades are deduplicated by `nodeKey` (keeping the earliest chronological entry) and **any trade with `boundaryTruncated === true` is stripped out** so half-finished boundary trades do not pollute dashboard stats. (Trades that remain `isOpen: true` at the true end `runToMs` of the final chunk are NOT marked `boundaryTruncated` and are kept normally.)
2. **HTF Lookback Parity Across Workers & Chunks (Engineering Call):**
   - `AsOfMtfSlicer` accepts an optional `seedHtf?: Partial<Record<'1h' | '4h' | '1D' | '1W', Candle[]>>` so higher timeframes retain full `DEFAULT_BAR_CAPS` (`1W: 500`, `1D: 1500`, `4h: 2000`, `1h: 3000`, `< 350 KB` total) even when heavy `1m` data is sliced to `[segFrom - 56d, segTo]`.
   - Within `runBacktestInWorkers`, pre-chunk/pre-segment HTF bars (`1h`, `4h`, `1D`, `1W`) from earlier in `m1` (or carried from the prior chunk) are computed once and passed into `seedHtf` so `workerCount = 1` vs `8` and `chunkDays = 7` vs `30` see identical HTF structures (`segment independence` stays exact).
   - `chunkedRunner.ts` saves the compact `htfCarry` bars (`1h`, `4h`, `1D`, `1W` up to `DEFAULT_BAR_CAPS`, capped at `cTo`) inside `run.meta.htfCarry` in SQLite at each chunk checkpoint so **Resume** restores the exact HTF state seamlessly.
3. **Pause & Cancel Semantics (Owner Choice):**
   - **Pause (`توقف موقت`):** Stops **immediately** (`AbortController` aborts the active in-flight chunk workers), discards only that unfinished chunk's in-memory state, keeps all previously saved chunks safely in SQLite, sets `status = 'paused'` via `/status`, and makes the run immediately resumable from `completed_until_ms`.
   - **Cancel (`لغو اجرا`):** If `chunksDone === 0`, aborts and deletes immediately. If `chunksDone > 0`, prompts explicit confirmation (`این اجرا تکه ذخیره شده دارد؛ برای توقف و ادامهٔ بعدی از Pause استفاده کنید. آیا کل اجرا و تکه‌هایش پاک شوند؟`) and deletes the run + its chunks (`DELETE /api/backtest/runs/{id}`).
4. **Effective End Date on Partial View & Early Finalize (Engineering Call):**
   - When viewing an unfinished run (`آمار تا اینجا`), `runToSnapshot` clamps `maxTimeMs` to `completedUntilMs` (when `status !== 'completed'` and `completedUntilMs > fromMs`) so `describeRun`, equity date axis, and the optimizer's `70% / 30%` IS/OOS split cover only the tested range rather than empty future months.
   - When finalizing early (`تکمیل با همین مقدار`), `/finalize` with `early_finalize: true` updates `to_ms = completed_until_ms` and `chunks_total = chunks_done` alongside `status = 'completed'`.

---

## 3. Architecture Overview

```
BacktestPanel (Engine Settings Drawer + Pre-flight Estimator + Pause/Resume + Partial View)
        │
        ▼
chunkedRunner.ts (Splits [fromMs, toMs) into chunkDays slices; manages Abort/Pause/Cooldown)
   │
   ├──► POST /api/backtest/runs/start  (SQLite: creates job row status='running')
   │
   └──► For each chunk [cFrom, cTo):
           1. GET /api/backtest/candles?from=cFrom-56d&to=cTo+5d
           2. runner.ts (Worker Pool of effectiveWorkers):
                 • Slice 1m per segment + compact HTF seedHtf -> zero-copy Float64 transfer
                 • Walk workers run walkSegmentWithStats (fast TimelineRecorder, no redundant scans)
                 • Single Finalize worker runs mergeSegmentTimelines + simulateTimelineTrades
                   (indexed buildCausalPassportForTrade) off the main UI thread
                 • Tag any unclosed trade when cTo < finalToMs with boundaryTruncated=true
           3. POST /api/backtest/runs/{id}/chunks (saves chunk trades_gz + updates meta.htfCarry)
           4. Release chunk arrays + await interChunkCooldownMs (browser GC breathing room)
           │
           └──► On last chunk (or Early Finalize):
                 POST /api/backtest/runs/{id}/finalize
                 (stitches chunks, strips boundaryTruncated trades, dedups by nodeKey, compacts trades_gz)
```

---

## 4. Detailed Component Design

### 4.1 Engine Settings & CPU Auto-Advisor (`frontend/src/flagpro/backtest/engineSettings.ts`)

Persisted in `localStorage` under `flagpro_backtest_engine_settings_v1`:

```ts
export interface BacktestEngineSettings {
  workerMode: 'auto' | 'manual';
  manualWorkers: number;          // clamped to [1, maxCores]
  chunkDays: number;              // 1..180; default 14 (for 1m step) or 30 (for 5m step)
  interChunkCooldownMs: number;   // 0..2000; default 150ms
  warnBeforeUnload: boolean;      // default true
  autoOpenOnComplete: boolean;    // default false
}
```

- **`detectCpuAdvisor(coresOverride?: number)`:**
  - Reads `navigator.hardwareConcurrency` (fallback `4`).
  - Computes `recommendedWorkers`:
    - `cores <= 2` → `1`
    - `cores <= 4` → `cores - 1`
    - `cores <= 8` → `Math.max(2, cores - 2)`
    - `cores <= 16` → `Math.min(8, Math.floor(cores * 0.6))`
    - `cores > 16` → `8` (prevents Firefox heap explosion on high-core CPUs such as 20-thread machines while leaving manual override up to `cores`).
- **`estimateChunkLoad({ workers, chunkDays, stepSec })`:**
  - Returns `{ approxBarsPerChunk, riskLevel: 'light' | 'balanced' | 'heavy', labelFa }` (e.g., warns when `chunkDays > 45 && workers > 8` or `chunkDays > 90`).

### 4.2 Engine Optimizations & Off-Main-Thread Finalize

1. **Pre-Seeded `AsOfMtfSlicer` (`asOfSlicer.ts`):**
   - Optional `seedHtf?: Partial<Record<'1h' | '4h' | '1D' | '1W', Candle[]>>` pre-populates those HTF series up to each TF's `DEFAULT_BAR_CAPS`. When `advanceTo(tMs)` ingests `1m` bars, any `1m` bar whose bucket timestamp `<= lastSeededBucketTs` is skipped for that seeded HTF series (avoiding overwriting or duplicating seeded HTF bars), and newer buckets append normally.
2. **Per-Segment M1 Slicing & Worker Finalize (`runner.ts` + `backtest.worker.ts`):**
   - `runner.ts` extracts compact `seedHtf` for each segment from any bars earlier than `seg.fromMs - spec.warmupMs` (plus any chunk-level `htfCarry` passed in), and slices `m1` strictly to `[seg.fromMs - spec.warmupMs, seg.toMs]` before packing `Float64Array`.
   - Remove the 3 redundant pre-walk M1 loops in `backtest.worker.ts`; return `{ timelines, stepsRun }` directly from `walkSegmentWithStats`.
   - Add `{ type: 'finalize'; spec; m1; segTimelines; segStartsMs }` handler in `backtest.worker.ts` running `mergeSegmentTimelines` + `simulateTimelineTrades` inside a Web Worker after walk workers terminate.
3. **Fast Signature Check in `TimelineRecorder.observe` (`nodeTimeline.ts`):**
   - Compute `sig` from `box.nodeTypeKey` (fallback `formatNodeName` only if missing) + `resolveTradeDirection(box, settings)` **before** cloning `box.identity` or `box`.
   - If `curOpen && curOpen.signature === sig`, `continue` immediately without calling `structuredClone`.
   - Replace `structuredClone(identity)` with shallow helper `cloneIdentity(id)` (`{ ...id, roles: [...id.roles] }`).
4. **Indexed `buildCausalPassportForTrade` (`tradePass.ts`):**
   - Pre-index `timelines` once per `simulateTimelineTrades` call: sort index entries `{ tl, firstFromMs, lastEndMs, tfSec }` by `firstFromMs` ascending.
   - Break early once `firstFromMs > entryTimeMs`; skip `isHtf && lastEndMs !== null && lastEndMs <= entryTimeMs`; use binary search on `tl.intervals` when `tl.intervals.length > 8`; copy identity via `cloneIdentity`.

### 4.3 Backend Schema & Chunked API (`flagpro_service.py` & `backtest_api.py`)

1. **SQLite Migration in `init_flagpro_sqlite()` (`flagpro_service.py`):**
   - Safely `ALTER TABLE flagpro_backtest_runs` (via `PRAGMA table_info`) to add:
     - `status TEXT NOT NULL DEFAULT 'completed'`
     - `completed_until_ms INTEGER NOT NULL DEFAULT 0`
     - `chunk_days INTEGER NOT NULL DEFAULT 0`
     - `chunks_done INTEGER NOT NULL DEFAULT 0`
     - `chunks_total INTEGER NOT NULL DEFAULT 0`
     - `updated_at_ms INTEGER NOT NULL DEFAULT 0`
   - Create `flagpro_backtest_chunks (run_id, chunk_idx, from_ms, to_ms, trades_count, created_at_ms, trades_gz, PRIMARY KEY (run_id, chunk_idx))`.
2. **Endpoints (`backtest_api.py`):**
   - `POST /api/backtest/runs/start`: creates initial row (`status='running'`, `completed_until_ms=from_ms`, `trades_gz=gzip(b'[]')`).
   - `POST /api/backtest/runs/{run_id}/chunks`: inserts/replaces chunk in `flagpro_backtest_chunks` and updates `completed_until_ms`, `chunks_done`, `trades_count`, `meta_json`, `updated_at_ms`.
   - `POST /api/backtest/runs/{run_id}/finalize`: reads chunks ordered by `chunk_idx ASC`, drops `boundaryTruncated === True` trades, deduplicates by `nodeKey` (earliest `entryTimeMs` wins), sorts `(entryTimeMs, nodeKey)`, writes `trades_gz` to `flagpro_backtest_runs`, sets `status='completed'`, clamps `to_ms = completed_until_ms` and `chunks_total = chunks_done` if `early_finalize=True`, and deletes chunks from `flagpro_backtest_chunks`.
   - `POST /api/backtest/runs/{run_id}/status`: sets `status` (`'paused'` | `'running'` | `'error'`) and updates `meta_json`.
   - `GET /api/backtest/runs`: exposes `status`, `completed_until_ms`, `chunk_days`, `chunks_done`, `chunks_total`, `updated_at_ms` (keeping existing fields intact).
   - `GET /api/backtest/runs/{run_id}`: if rows exist in `flagpro_backtest_chunks`, stitches them using the same dedup + `boundaryTruncated` filter on the fly so **View Partial Results** works seamlessly; otherwise reads `trades_gz`.
   - `DELETE /api/backtest/runs/{run_id}`: deletes from both `flagpro_backtest_chunks` and `flagpro_backtest_runs`.

### 4.4 Frontend UI (`BacktestPanel.tsx`, `DashboardHeaderKpis.tsx`, `FlagProDashboardApp.tsx`, `dataSource.ts`)

- **Engine Settings Drawer:** Toggle button in Block 3 header showing active summary (`مثلاً: ۸ کارگر · ذخیره هر ۱۴ روز`) opening controls for Worker Mode/Count (with detected CPU count & smart recommendation), Chunk Days (`7 / 14 / 30 / 60` + custom), Memory Risk badge, Cooldown (`ms`), `warnBeforeUnload`, and `autoOpenOnComplete`.
- **Pre-flight Preview:** Displays total chunks (`N تکهٔ M روزه`), active workers, and memory safety badge before Start.
- **Live Controls & Progress:**
  - Two distinct controls while running (both in `BacktestPanel.tsx` and `DashboardHeaderKpis.tsx`): **`توقف موقت (Pause)`** (immediate abort preserving saved chunks) and **`لغو (Cancel)`** (confirmation if `chunksDone > 0`, then deletes run).
  - Progress panel displays both current chunk progress and saved checkpoint (`ذخیره‌شده تا YYYY-MM-DD · N معامله`).
  - `beforeunload` confirmation listener active while `runningBacktest && engineSettings.warnBeforeUnload`.
- **Resumable / Incomplete Runs UI:**
  - Any stored run with `status !== 'completed'` (or `'running'` left by a crashed/reloaded tab) shows a progress badge (`ناتمام · X%`) and actions: **`ادامه (Resume)`**, **`آمار تا اینجا`**, **`تکمیل با همین مقدار`**, and **`حذف`**.

---

## 5. Verification Plan

1. **Backend (`pytest`):** Chunk start/save/partial-get/pause/resume/finalize/early-finalize/delete + `boundaryTruncated` stripping + `nodeKey` deduplication + backwards compatibility of legacy `POST /api/backtest/runs`.
2. **Frontend (`vitest`):**
   - `backtestRunner.test.ts`: Parity tests confirming worker `finalize`, pre-seeded `AsOfMtfSlicer`, optimized `TimelineRecorder`, and indexed `buildCausalPassportForTrade` produce deep-equal output to `runBacktestSync` across `segments = 1, 4`.
   - `backtestChunked.test.ts`: Tests for `detectCpuAdvisor`, `estimateChunkLoad`, `splitDateChunks`, `htfCarry` preservation across chunks, `boundaryTruncated` tagging on intermediate chunks vs keeping final open trades, Pause/Resume stitching, and `runToSnapshot` `completedUntilMs` clamping.
   - `dashboardBacktestPanel.test.ts`: Tests for engine settings persistence and resumable run actions.
3. **Full Repo Checks:** `node scripts/dataMapCheck.mjs`, `npx tsc --noEmit`, `npx vitest run`, `npm run build`, and `pytest backend\tests`.
