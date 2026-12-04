# FlagPro Deep Backtest Engine Overhaul Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate deep-backtest browser hangs/OOM crashes, add a CPU-aware Engine Settings menu, move merge/trade simulation off the main UI thread, and implement chunked SQLite persistence with immediate Pause/Resume and partial inspection (`F-03`).

**Architecture:** Sequential time-chunked walk-forward runner (`chunkedRunner.ts`) splits `[fromMs, toMs)` into `chunkDays` chunks, preserves compact `<350 KB` `1h/4h/1D/1W` HTF history via pre-seeded `AsOfMtfSlicer` + `htfCarry`, runs walk segments in sliced Web Workers, runs `mergeSegmentTimelines` + indexed `simulateTimelineTrades` inside a finalize Web Worker, marks intermediate unclosed trades (`boundaryTruncated`), and immediately persists each chunk to `flagpro_analytics.sqlite` via `/api/backtest/runs/*` endpoints.

**Tech Stack:** TypeScript, React, Vite, Web Workers, Vitest, Python FastAPI, SQLite (`flagpro_analytics.sqlite`), pytest.

**Spec:** [2026-12-04-flagpro-deep-backtest-engine-design.md](../specs/2026-12-04-flagpro-deep-backtest-engine-design.md)

## Global Constraints

- Preserve 100% behavioral parity with `runBacktestSync` (`F-02`, `Real Boxes Only`, `buildBacktestSettings`).
- Do NOT auto-run `git commit` or `git push` unless explicitly instructed by the owner.
- All user-facing Persian labels and descriptions in `BacktestPanel.tsx` / `DashboardHeaderKpis.tsx` must be simple, trader-friendly, and RTL-clean.
- Keep `docs/data-map/dashboard-snapshot.md` synchronized so `node scripts/dataMapCheck.mjs` exits `0`.
- Keep legacy `POST /api/backtest/runs` and `GET /api/backtest/runs` contracts backwards-compatible.

## Review Focus

1. **Pre-seeded HTF bucket boundary overlap:** When `AsOfMtfSlicer` is seeded with HTF bars up to `seedCutoffMs` and then fed `1m` bars starting at `segFrom - 56d`, an HTF bar whose bucket straddles `seedCutoffMs` must merge cleanly or avoid duplicate timestamps in `bars[]`. (Pinned in **Task 3**)
2. **Stale `'running'` status left by browser crash/reload:** If Firefox crashes mid-run, SQLite still holds `status = 'running'`. Reloading the dashboard must treat any `'running'` run not actively executing in the current tab as resumable (`ادامه (Resume)`) without blocking new runs or misreporting it as active. (Pinned in **Task 8**)
3. **Deduplicating `nodeKey` across chunks when a node forms near a boundary:** If a box forms before `cTo` and its entry occurs after `cTo` (or in overlap), `/finalize` and partial `GET` must keep only the earliest chronological trade per `nodeKey` and strip every intermediate `boundaryTruncated === true` trade while preserving final-chunk open trades (`cTo === run.toMs`). (Pinned in **Task 1** and **Task 7**)
4. **Partial View / Early Finalize `70/30` IS/OOS window:** Viewing partial results (`آمار تا اینجا`) or finalizing early on an unfinished run must clamp `maxTimeMs` / `to_ms` to `completedUntilMs` so the Smart Optimizer does not split 30% OOS into empty future dates. (Pinned in **Task 1** and **Task 8**)
5. **Changing `workerCount` or `chunkDays` on Resume:** Resuming a paused run must reuse the saved `spec` (`settings`, `stepSec`, `spreadPips`, `htfAlignment`, `pointSize`, `digits`) and `meta.htfCarry` from SQLite while applying the user's *current* Engine Settings (`workerCount`, `chunkDays`, `interChunkCooldownMs`) for remaining `[completedUntilMs, toMs)`. (Pinned in **Task 7** and **Task 8**)

---

### Task 1: Backend SQLite Chunked Runs Schema, Stitching & Lifecycle Endpoints

**Files:**
- Modify: `Pro-Charts/backend/flagpro_service.py:51-153`
- Modify: `Pro-Charts/backend/backtest_api.py:126-162`
- Test: `Pro-Charts/backend/tests/test_backtest_api.py`

**Interfaces:**
- Produces (SQLite + Python helpers in `flagpro_service.py`):
  - `start_backtest_run(run: Dict[str, Any]) -> Dict[str, Any]`
  - `save_backtest_chunk(run_id: str, chunk: Dict[str, Any]) -> Dict[str, Any]`
  - `finalize_backtest_run(run_id: str, early_finalize: bool = False) -> Dict[str, Any]`
  - `update_backtest_run_status(run_id: str, status: str, meta_patch: Optional[Dict[str, Any]] = None) -> Dict[str, Any]`
  - `stitch_chunk_trades(chunks_trades: List[List[Dict[str, Any]]]) -> List[Dict[str, Any]]`
- Produces (HTTP endpoints in `backtest_api.py`):
  - `POST /api/backtest/runs/start`
  - `POST /api/backtest/runs/{run_id}/chunks`
  - `POST /api/backtest/runs/{run_id}/finalize`
  - `POST /api/backtest/runs/{run_id}/status`

- [ ] **Step 1: Write failing backend tests for chunk lifecycle, boundary truncation stripping, nodeKey dedup, partial GET, early finalize, and delete**

Add tests to `Pro-Charts/backend/tests/test_backtest_api.py`:
- `test_chunked_run_lifecycle_and_stitch_dedup`: start run (`from_ms=0, to_ms=3000, chunk_days=14, chunks_total=2`), save chunk 0 (`trades`: node `A` closed, node `B` `boundaryTruncated=True`), save chunk 1 (`trades`: duplicate node `A` later entry, node `C` valid open at end), verify `GET /api/backtest/runs/{id}` stitches partial chunks (`A` kept once, `B` stripped, `C` kept), call `/finalize` (`early_finalize=False`), verify `status == "completed"`, `completed_until_ms == 3000`, `trades_count == 2`, chunk rows cleared, `GET` returns `[A, C]`.
- `test_early_finalize_clamps_to_ms_and_pause_resume_status`: start run (`to_ms=3000, chunks_total=3`), save chunk 0 (`to_ms=1000`), set status `"paused"`, finalize with `{"early_finalize": true}`, verify `to_ms == 1000`, `chunks_total == 1`, `status == "completed"`.
- `test_delete_chunked_run_removes_chunks_too`: verify `DELETE` removes both run and chunk rows.

- [ ] **Step 2: Run pytest to verify the new tests fail**

Run: `d:\work\tradingview\Pro-Charts\backend\.venv\Scripts\python.exe -m pytest d:\work\tradingview\Pro-Charts\backend\tests\test_backtest_api.py -q`
Expected: FAIL (404 / missing helper functions).

- [ ] **Step 3: Implement SQLite schema migration, chunk storage, stitching, and endpoints**

In `Pro-Charts/backend/flagpro_service.py`:
1. In `init_flagpro_sqlite()`, inspect `PRAGMA table_info(flagpro_backtest_runs)` and `ALTER TABLE` any missing columns: `status TEXT NOT NULL DEFAULT 'completed'`, `completed_until_ms INTEGER NOT NULL DEFAULT 0`, `chunk_days INTEGER NOT NULL DEFAULT 0`, `chunks_done INTEGER NOT NULL DEFAULT 0`, `chunks_total INTEGER NOT NULL DEFAULT 0`, `updated_at_ms INTEGER NOT NULL DEFAULT 0`. Backfill legacy rows where `completed_until_ms = 0` to `to_ms`.
2. Create `flagpro_backtest_chunks (run_id TEXT NOT NULL, chunk_idx INTEGER NOT NULL, from_ms INTEGER NOT NULL, to_ms INTEGER NOT NULL, trades_count INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, trades_gz BLOB NOT NULL, PRIMARY KEY (run_id, chunk_idx))`.
3. Implement `stitch_chunk_trades`: iterate trades in `chunk_idx ASC` order, skip `t.get("boundaryTruncated") is True`, deduplicate by `t.get("nodeKey") or t.get("id")` keeping earliest `entryTimeMs`, then sort by `(int(t.get("entryTimeMs") or 0), str(t.get("nodeKey") or ""))`.
4. Implement `start_backtest_run`, `save_backtest_chunk` (transactional insert into `flagpro_backtest_chunks` + update `completed_until_ms`, `chunks_done`, stitched `trades_count`, `meta_json`, `updated_at_ms`), `update_backtest_run_status`, `finalize_backtest_run` (also deletes chunks after writing final `trades_gz`), update `list_backtest_runs` to include the new columns, `get_backtest_run` to stitch chunks when `flagpro_backtest_chunks` has rows, and `delete_backtest_run` to delete from both tables.
5. Add routes in `Pro-Charts/backend/backtest_api.py` (register `/runs/start` BEFORE `/runs/{run_id}` or exact paths so FastAPI resolves cleanly).

- [ ] **Step 4: Run pytest to verify all backend tests pass**

Run: `d:\work\tradingview\Pro-Charts\backend\.venv\Scripts\python.exe -m pytest d:\work\tradingview\Pro-Charts\backend\tests -q`
Expected: PASS.

---

### Task 2: Engine Settings Module, CPU Auto-Advisor & Load Estimator

**Files:**
- Create: `Pro-Charts/frontend/src/flagpro/backtest/engineSettings.ts`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/backtestEngineSettings.test.ts`

**Interfaces:**
- Produces:
  - `BacktestEngineSettings` interface & `DEFAULT_ENGINE_SETTINGS`
  - `detectCpuAdvisor(coresOverride?: number): { detectedCores: number; recommendedWorkers: number; maxAllowedWorkers: number; reasonFa: string }`
  - `resolveEffectiveWorkers(settings: BacktestEngineSettings, coresOverride?: number): number`
  - `estimateChunkLoad(p: { workers: number; chunkDays: number; stepSec: 60 | 300; totalSpanDays: number }): { chunksTotal: number; approxBarsPerChunk: number; riskLevel: 'light' | 'balanced' | 'heavy'; labelFa: string }`
  - `loadEngineSettings(): BacktestEngineSettings` and `saveEngineSettings(s: BacktestEngineSettings): void`

- [ ] **Step 1: Write failing unit tests in `Pro-Charts/frontend/src/flagpro/__tests__/backtestEngineSettings.test.ts`**

Test assertions:
- `detectCpuAdvisor(2).recommendedWorkers === 1`
- `detectCpuAdvisor(4).recommendedWorkers === 3`
- `detectCpuAdvisor(8).recommendedWorkers === 6`
- `detectCpuAdvisor(20).recommendedWorkers === 8` (`detectedCores === 20`, `maxAllowedWorkers === 20`)
- `detectCpuAdvisor(undefined)` falls back cleanly (`>= 1`)
- `resolveEffectiveWorkers({ ...DEFAULT_ENGINE_SETTINGS, workerMode: 'manual', manualWorkers: 99 }, 12) === 12` (clamped)
- `estimateChunkLoad({ workers: 8, chunkDays: 14, stepSec: 60, totalSpanDays: 60 }).riskLevel === 'light'` or `'balanced'`
- `estimateChunkLoad({ workers: 16, chunkDays: 90, stepSec: 60, totalSpanDays: 365 }).riskLevel === 'heavy'`
- `loadEngineSettings` / `saveEngineSettings` round-trip safely even when `localStorage` is missing or malformed.

- [ ] **Step 2: Run vitest to verify it fails**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestEngineSettings.test.ts`
Expected: FAIL (`Cannot find module '../backtest/engineSettings'`).

- [ ] **Step 3: Implement `engineSettings.ts`**

Implement `detectCpuAdvisor`, `resolveEffectiveWorkers`, `estimateChunkLoad`, `loadEngineSettings`, `saveEngineSettings` cleanly using key `'flagpro_backtest_engine_settings_v1'` and safe numeric clamping (`chunkDays: 1..180`, `interChunkCooldownMs: 0..2000`, `manualWorkers: 1..maxCores`).

- [ ] **Step 4: Run vitest to verify it passes**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestEngineSettings.test.ts`
Expected: PASS.

---

### Task 3: Pre-Seeded HTF Support in `AsOfMtfSlicer` (`asOfSlicer.ts`)

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/backtest/asOfSlicer.ts:1-112`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/backtestSlicer.test.ts`

**Interfaces:**
- Produces:
  - `HtfSeedMap = Partial<Record<'1h' | '4h' | '1D' | '1W', Candle[]>>`
  - `AsOfMtfSlicer` constructor `(m1: Candle[], alignment: HtfAlignment, barCaps?: Partial<Record<FlagProTimeframe, number>>, seedHtf?: HtfSeedMap)`
  - `exportHtfCarry(view: AsOfView, maxBarsByTf?: ...): HtfSeedMap` (returns shallow-cloned `1h/4h/1D/1W` bar arrays closed before or up to cutoff for chunk carry-over)

- [ ] **Step 1: Write failing parity test in `backtestSlicer.test.ts`**

Write test `pre-seeded slicer matches full-history slicer at any split point`:
- Build 90 days of synthetic 1m candles (`m1Full`).
- Run slicer A over all `m1Full` up to `T = day 75`.
- Split at `splitTs = day 40` (`< T - 14d`): extract `seedHtf` (`1h`, `4h`, `1D`, `1W` strictly closed before `splitTs`, i.e., `bucketStartMs < splitBucket`) and pass `m1Full` starting from `splitTs` (alongside `seedHtf`) into slicer B, advance slicer B to `T = day 75`.
- Assert `slicerB`'s `1h`, `4h`, `1D`, `1W` arrays at `T` equal `slicerA`'s arrays **bar for bar**.

- [ ] **Step 2: Run vitest to verify it fails**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestSlicer.test.ts`
Expected: FAIL (unexpected constructor arg / mismatch).

- [ ] **Step 3: Implement `seedHtf` seeding & `extractSeedHtf` in `asOfSlicer.ts`**

- In `AsOfMtfSlicer` constructor, if `seedHtf?.[tf]` is provided, copy bars trimmed to `cap`, set `s.last = bars[bars.length - 1] ?? null`, and track `seedFloorBucketMs` (`s.last?.timestamp ?? -Infinity`).
- In `ingest(s, c)`: if `s.tf !== '1m'` and `seedFloorBucketMs !== -Infinity`: if `bucket < seedFloorBucketMs` return; if `bucket === seedFloorBucketMs` skip (when seeded strictly with complete prior buckets, `splitTs` sits on bucket boundary, or if `c.timestamp` extends the seeded bucket bar, only update if `m1` starts inside that bucket — keep rule clean: seed strictly closed buckets `< firstM1BucketTs`, and `extractSeedHtfBefore(m1Prefix, cutoffMs, alignment)` slices buckets whose `bucketStartMs < bucketStartMs(firstSlicedM1Ts, tf, alignment)`!).
- Add helper `buildSeedHtfFromM1(m1: Candle[], beforeM1Ts: number, alignment: HtfAlignment)` using `buildHtfFromM1` + trimming to `DEFAULT_BAR_CAPS`.

- [ ] **Step 4: Run vitest to verify it passes**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestSlicer.test.ts`
Expected: PASS.

---

### Task 4: Fast `TimelineRecorder` (`nodeTimeline.ts`) & Indexed `buildCausalPassportForTrade` (`tradePass.ts`)

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/backtest/nodeTimeline.ts:100-154`
- Modify: `Pro-Charts/frontend/src/flagpro/backtest/tradePass.ts:17-31,83-252`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/backtestTimeline.test.ts`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/backtestTrades.test.ts`

**Interfaces:**
- Produces:
  - `BacktestTrade.boundaryTruncated?: boolean`
  - `cloneIdentityFast(id: NodeIdentity): NodeIdentity`
  - Optimized `TimelineRecorder.observe` (early signature check before `structuredClone`)
  - Indexed `buildCausalPassportForTrade` inside `simulateTimelineTrades`

- [ ] **Step 1: Write failing tests verifying optimization equivalence & `boundaryTruncated` field**

In `backtestTimeline.test.ts` and `backtestTrades.test.ts`:
- Assert `TimelineRecorder.observe` does not mutate previously recorded intervals when boxes stay unchanged across steps and matches `signatureOf(box, settings)`.
- Assert `simulateTimelineTrades` on multi-TF timelines (`1W`, `1D`, `4h`, `1h`, `15m`, `5m`) with 20+ timelines and trades produces exact `passport` (`shortChartTitle`, `descriptionFa`, parent chains) identically regardless of interval count (testing both `<= 8` linear and `> 8` binary search branches in `latestIv` lookup).

- [ ] **Step 2: Run vitest to verify baseline passes / new assertions fail or run**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestTimeline.test.ts src/flagpro/__tests__/backtestTrades.test.ts`

- [ ] **Step 3: Implement fast signature check in `nodeTimeline.ts` & indexed lookup in `tradePass.ts`**

1. In `nodeTimeline.ts`:
   - Add `cloneIdentityFast(id: NodeIdentity): NodeIdentity` returning `{ ...id, roles: [...id.roles] }`.
   - In `observe`: check `const curOpen = this.openByKey.get(key);` and compute `fastSig` from `(box.nodeTypeKey ?? formatNodeName(box.identity ?? buildNodeIdentity(box, this.settings), { showRefTf: true })) + '|' + (resolveTradeDirection(box, this.settings) ? 'B' : 'S')` **first**. If `curOpen && curOpen.signature === fastSig`, `continue` immediately without cloning `identity` or `box`!
   - Only when creating a new interval, clone `identity` via `cloneIdentityFast` and call `cloneBoxWithoutPassport(box)`.
2. In `tradePass.ts`:
   - Add optional `boundaryTruncated?: boolean;` on `BacktestTrade`.
   - Build a pre-sorted `timelineIndex` once at the top of `simulateTimelineTrades`: `{ tl, firstFromMs, lastEndMs, tfSec }` sorted ascending by `firstFromMs`.
   - In `buildCausalPassportForTrade`: iterate `timelineIndex`, `break` as soon as `entry.firstFromMs > entryTimeMs`, skip `isHtf && entry.lastEndMs !== null && entry.lastEndMs <= entryTimeMs`, binary-search `tl.intervals` when `tl.intervals.length > 8`, and use `cloneIdentityFast` instead of `structuredClone(latestIv.identity)`.

- [ ] **Step 4: Run `backtestTimeline.test.ts`, `backtestTrades.test.ts`, and `backtestRunner.test.ts` to verify 100% parity**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestTimeline.test.ts src/flagpro/__tests__/backtestTrades.test.ts src/flagpro/__tests__/backtestRunner.test.ts`
Expected: PASS.

---

### Task 5: Per-Segment M1 Slicing, `walkSegmentWithStats` & Off-Main-Thread `finalize` Worker (`runner.ts` + `backtest.worker.ts`)

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/backtest/runner.ts:31-407`
- Modify: `Pro-Charts/frontend/src/flagpro/backtest/backtest.worker.ts:1-95`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/backtestRunner.test.ts`

**Interfaces:**
- Produces:
  - `walkSegmentWithStats(params): { timelines: NodeTimeline[]; stepsRun: number }`
  - `sliceCandlesForSegment(m1: Candle[], fromMs: number, toMs: number): Candle[]`
  - Extended `WorkerRequest` (`walk` accepts optional `seedHtf?: HtfSeedMap`; new `{ type: 'finalize'; spec: BacktestRunSpec; m1: Float64Array; segTimelines: NodeTimeline[][]; segStartsMs: number[] }`)
  - Extended `WorkerResponse` (`finalized: { trades: BacktestTrade[]; nodeCount: number }`)
  - `runBacktestInWorkers` accepts optional `seedHtf?: HtfSeedMap` and `onStage?: (stage: 'walking' | 'finalizing') => void`

- [ ] **Step 1: Write failing tests in `backtestRunner.test.ts`**

- `sliceCandlesForSegment` slices strictly to `[segFrom - warmup, segTo)` via binary search.
- `runBacktestSync` with `segments: 4` and per-segment slicing + `seedHtf` produces deep-equal trades & stats to `segments: 1` even on a >60-day multi-TF dataset (proving HTF parity across worker counts!).
- `walkSegmentWithStats` returns the exact `stepsRun` count matching `runBacktestSync`.

- [ ] **Step 2: Run vitest to verify failing assertions**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestRunner.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement segment slicing, `walkSegmentWithStats`, and worker `finalize`**

1. In `runner.ts`:
   - Export `walkSegmentWithStats` calling `walkSegmentInternal`.
   - In `runBacktestInWorkers`: for each segment `seg`, compute `segSliceStart = seg.fromMs - spec.warmupMs`; compute `segSeedHtf = buildSegSeedHtf(m1, segSliceStart, spec.htfAlignment, seedHtf)`; slice `segM1 = sliceCandlesForSegment(m1, segSliceStart, seg.toMs)` and pack **only `segM1`** into `Float64Array` for that worker (`transferable` buffer).
   - Once all walk workers resolve and terminate, spawn **one** `finalize` worker (unless aborted), pack `[spec.fromMs - spec.warmupMs, spec.toMs + spec.runoffMs]` M1 slice, post `{ type: 'finalize', spec, m1: simBuf, segTimelines, segStartsMs }`, await `{ type: 'finalized', trades, nodeCount }`, terminate worker, and return `BacktestRunResult`. (Keep synchronous fallback when `typeof Worker === 'undefined'`.)
2. In `backtest.worker.ts`:
   - Remove the 3 redundant pre-walk loops (lines 31–68); call `walkSegmentWithStats`.
   - Add `msg.type === 'finalize'` branch running `mergeSegmentTimelines` + `simulateTimelineTrades` and posting `{ type: 'finalized', trades, nodeCount }`.

- [ ] **Step 4: Run `backtestRunner.test.ts` to verify all pass**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestRunner.test.ts`
Expected: PASS.

---

### Task 6: Frontend `backtestApi.ts` Extensions & `dataSource.ts` Clamping

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/backtest/backtestApi.ts:42-261`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/dataSource.ts:25-145`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/backtestApi.test.ts`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardSource.test.ts`

**Interfaces:**
- Produces:
  - Extended `StoredRunSummary`: `status: 'running' | 'paused' | 'completed' | 'error'`, `completedUntilMs: number`, `chunkDays: number`, `chunksDone: number`, `chunksTotal: number`, `updatedAtMs: number`
  - `backtestApi.startRun(p)` -> `StoredRunSummary`
  - `backtestApi.saveRunChunk(runId, p)` -> `{ saved: boolean; chunksDone: number; completedUntilMs: number; tradesCount: number }`
  - `backtestApi.finalizeRun(runId, opts?: { earlyFinalize?: boolean })` -> `{ finalized: boolean; tradesCount: number; toMs: number }`
  - `backtestApi.setRunStatus(runId, status, metaPatch?)` -> `void`
  - Updated `runToSnapshot` & `describeRun` handling incomplete runs cleanly.

- [ ] **Step 1: Write failing tests in `backtestApi.test.ts` and `dashboardSource.test.ts`**

- `mapRunSummary` maps `status`, `completed_until_ms`, `chunk_days`, `chunks_done`, `chunks_total`, `updated_at_ms` with safe legacy defaults (`status: 'completed'`, `completedUntilMs: toMs`).
- `startRun`, `saveRunChunk`, `finalizeRun`, `setRunStatus` hit expected `/api/backtest/runs/*` endpoints with snake_case bodies.
- `runToSnapshot` on a `status: 'paused'` run with `fromMs = Jan 1`, `toMs = Dec 31`, `completedUntilMs = Jul 1` sets `snapshot.maxTimeMs === Jul 1` (not `Dec 31`!), whereas `status: 'completed'` uses `run.toMs`.

- [ ] **Step 2: Run vitest to verify tests fail**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestApi.test.ts src/flagpro/__tests__/dashboardSource.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `backtestApi.ts` and `dataSource.ts` updates**

Update `StoredRunSummary`, `mapRunSummary`, add the 4 chunked API methods, update `runToSnapshot` (`maxTimeMs = run.status !== 'completed' && run.completedUntilMs > run.fromMs ? run.completedUntilMs : run.toMs`), and update `describeRun` to include partial completion indicator when `status !== 'completed'`.

- [ ] **Step 4: Run vitest to verify tests pass**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestApi.test.ts src/flagpro/__tests__/dashboardSource.test.ts`
Expected: PASS.

---

### Task 7: Chunked Orchestrator (`chunkedRunner.ts`) with Boundary Tagging, HTF Carry & Pause/Resume

**Files:**
- Create: `Pro-Charts/frontend/src/flagpro/backtest/chunkedRunner.ts`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/backtestChunked.test.ts`

**Interfaces:**
- Produces:
  - `splitDateChunks(fromMs: number, toMs: number, chunkDays: number, stepSec: 60 | 300): Array<{ chunkIdx: number; fromMs: number; toMs: number }>`
  - `markBoundaryTruncatedTrades(trades: BacktestTrade[], isLastChunk: boolean): BacktestTrade[]` (sets `boundaryTruncated: true` when `!isLastChunk && t.isOpen`)
  - `stitchClientTrades(chunks: BacktestTrade[][]): BacktestTrade[]` (for deterministic testing / client parity checks)
  - `runChunkedBacktest(params: { spec: BacktestRunSpec; engineSettings: BacktestEngineSettings; resumeFromRun?: StoredRunSummary; gapsAccepted?: DataGap[]; signal: AbortSignal; onProgress: (p: ChunkedRunProgress) => void; loadM1?: ...; executeChunk?: ...; api?: ... }): Promise<{ runId: string; status: 'completed' | 'paused'; tradesCount: number; completedUntilMs: number }>`

- [ ] **Step 1: Write failing tests in `backtestChunked.test.ts`**

Test assertions:
- `splitDateChunks` splits 35 days into `[14d, 14d, 7d]` contiguous, step-aligned ranges covering `[fromMs, toMs)`.
- `markBoundaryTruncatedTrades(trades, false)` sets `boundaryTruncated: true` ONLY on trades with `isOpen === true`, leaving closed trades untouched; `markBoundaryTruncatedTrades(trades, true)` leaves all trades untouched.
- Simulated run interrupted via `AbortSignal` (`pause`) during chunk 1 (`chunkIdx === 1`): chunk 0 is saved via `saveRunChunk`, `setRunStatus(runId, 'paused')` is called immediately, and `finalizeRun` is NOT called.
- Resuming from that `StoredRunSummary` (`completedUntilMs = chunk0.toMs, chunksDone = 1, meta.htfCarry` restored) runs ONLY remaining chunks starting at `completedUntilMs` (even if `chunkDays` or `workers` changed!) and calls `finalizeRun(runId)` upon finishing.

- [ ] **Step 2: Run vitest to verify tests fail**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestChunked.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `chunkedRunner.ts`**

- Implement `splitDateChunks`, `markBoundaryTruncatedTrades`, `stitchClientTrades`, and `runChunkedBacktest`.
- Between chunks, compute updated `htfCarry` (`buildSeedHtfFromM1` up to `cTo`, trimmed to `DEFAULT_BAR_CAPS`) and pass it inside `meta.htfCarry` on `saveRunChunk`, then `await sleep(engineSettings.interChunkCooldownMs)` (abort-aware) so browser GC runs cleanly.
- Distinguish `pause` vs `cancel` via `abortReason: 'pause' | 'cancel'` on caller's controller: `'pause'` calls `setRunStatus(runId, 'paused')` and preserves saved chunks; `'cancel'` lets caller delete the run.

- [ ] **Step 4: Run vitest to verify tests pass**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/backtestChunked.test.ts`
Expected: PASS.

---

### Task 8: Engine Settings Menu UI, Pause/Resume/Cancel UX, Header Pill & `beforeunload` Guard

**Files:**
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/BacktestPanel.tsx`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx:280-307`
- Modify: `Pro-Charts/frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx:1430-1446`
- Test: `Pro-Charts/frontend/src/flagpro/__tests__/dashboardBacktestPanel.test.ts`

**Interfaces:**
- Produces:
  - Extended `BacktestRunLiveStatus` in `BacktestPanel.tsx`: `{ running: boolean; symbol: string; pct: number; chunkText: string; stageText: string; savedCount: number; onPause: () => void; onCancel: () => void }`
  - UI components inside `BacktestPanel.tsx`: collapsible Engine Settings drawer, Pre-flight chunk/memory preview, Pause + Cancel controls, Resumable/Incomplete runs actions (`ادامه (Resume)`, `آمار تا اینجا`, `تکمیل با همین مقدار`, `حذف`).

- [ ] **Step 1: Write failing tests in `dashboardBacktestPanel.test.ts`**

Add tests for:
- Formatting helpers for chunk progress / CPU advisor summary text and determining resumable state (`isRunResumable(run, activeRunIdInTab)` returning `true` when `run.status !== 'completed'` and not actively running in the current session—catching crashed/reloaded `'running'` jobs!).
- Engine settings persistence and reset-to-recommended helper.

- [ ] **Step 2: Run vitest to verify new tests fail**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/dashboardBacktestPanel.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `BacktestPanel.tsx`, `DashboardHeaderKpis.tsx`, and `FlagProDashboardApp.tsx`**

1. Extract pure helper functions (`isRunResumable`, `formatRunProgressBadge`) in `backtestPanelLogic.ts` (for clean unit testing).
2. In `BacktestPanel.tsx`:
   - Add Engine Settings collapsible panel (`تنظیمات موتور بک‌تست`) with detected CPU badge, auto/manual worker slider/selector + reset-to-recommended button, save-chunk interval presets (`7 / 14 / 30 / 60` days + custom), memory risk badge, cooldown ms selector, `warnBeforeUnload` toggle, and `autoOpenOnComplete` toggle.
   - Add Pre-flight preview bar above the Start button (`این بازه در N تکهٔ M روزه با K کارگر اجرا و پایان هر تکه ذخیره می‌شود`).
   - Wire Start & Resume buttons to `runChunkedBacktest`.
   - Show **Pause (`توقف موقت`)** and **Cancel (`لغو اجرا`)** buttons while running (Cancel prompts `window.confirm` if `chunksDone > 0` before calling `backtestApi.deleteRun`).
   - Attach `window` `beforeunload` listener while `runningBacktest && engineSettings.warnBeforeUnload`.
   - In Stored Runs table, show status badge (`کامل` vs `ناتمام · X% · ذخیره تا YYYY-MM-DD`) and show `ادامه (Resume)` / `آمار تا اینجا` / `تکمیل با همین مقدار` / `حذف` appropriately.
3. In `DashboardHeaderKpis.tsx`: display `chunkText` alongside `%` and add compact `Pause` button next to `Cancel`.

- [ ] **Step 4: Run vitest to verify tests pass**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run src/flagpro/__tests__/dashboardBacktestPanel.test.ts`
Expected: PASS.

---

### Task 9: Data Map Sync, Docs Update & Full Verification Suite

**Files:**
- Modify: `Pro-Charts/docs/data-map/dashboard-snapshot.md`
- Modify: `Pro-Charts/docs/NEXT_TASKS.md`
- Modify: `Pro-Charts/docs/FLAGPRO_FEATURES_LOG.md`

- [ ] **Step 1: Update `docs/data-map/dashboard-snapshot.md` if new/changed symbols touch `dashboard_snapshot` / `stored_run`**

Verify exact `Where` identifiers match modified files (`backtestApi.ts`, `BacktestPanel.tsx`, `DashboardHeaderKpis.tsx`, `dataSource.ts`, `flagpro_service.py`).

- [ ] **Step 2: Run `dataMapCheck.mjs` and verify exit code `0`**

Run: `cd d:\work\tradingview\Pro-Charts\frontend && node scripts/dataMapCheck.mjs`
Expected: Exit `0` with zero missing or stale rows.

- [ ] **Step 3: Run full frontend & backend verification suite**

- `cd d:\work\tradingview\Pro-Charts\frontend && npx tsc --noEmit`
- `cd d:\work\tradingview\Pro-Charts\frontend && npx vitest run`
- `cd d:\work\tradingview\Pro-Charts\frontend && npm run build`
- `d:\work\tradingview\Pro-Charts\backend\.venv\Scripts\python.exe -m pytest d:\work\tradingview\Pro-Charts\backend\tests -q`

- [ ] **Step 4: Mark `F-03` complete in `docs/NEXT_TASKS.md` and log feature in `docs/FLAGPRO_FEATURES_LOG.md`**

---

## Self-Review Checklist

1. **Spec coverage:**
   - Engine Settings Menu + CPU Auto-Advisor + Risk Estimate → Task 2 & Task 8
   - Per-segment M1 slicing + pre-seeded HTF parity (`1h/4h/1D/1W`) → Task 3 & Task 5
   - Fast `TimelineRecorder` + indexed `buildCausalPassportForTrade` + remove redundant worker M1 scans → Task 4 & Task 5
   - Off-main-thread `finalize` worker → Task 5
   - Chunked SQLite persistence + `boundaryTruncated` tagging & stripping + dedup → Task 1 & Task 7
   - Immediate `Pause`, `Resume` (including crash recovery & changing workers/chunkDays), `Cancel` confirmation, `View Partial`, `Early Finalize` `to_ms` clamping, `beforeunload` guard → Task 1, Task 6, Task 7, Task 8
2. **Type consistency:** `BacktestEngineSettings`, `detectCpuAdvisor`, `estimateChunkLoad`, `StoredRunSummary.status/completedUntilMs/chunkDays/chunksDone/chunksTotal`, `BacktestTrade.boundaryTruncated`, `splitDateChunks`, `runChunkedBacktest`, `walkSegmentWithStats` share identical names and shapes across tasks.
3. **Proportion:** Concise signatures and assertions, zero pasted implementations.
