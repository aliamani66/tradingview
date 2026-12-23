# dashboard-snapshot — منبع دادهٔ داشبورد (چارت زنده یا اجرای ذخیره‌شده)

- Meaning: `FlagProComputedSnapshot` is the bundle of boxes, trades (`trades`, `allEvaluatedTrades`), settings and stats the dashboard reads. The dashboard source `DashboardSource` is either `{ kind: 'live' }` (last snapshot published by the chart) or `{ kind: 'run', runId }` (a stored backtest run turned into a snapshot with `chartTf: 'backtest'`).
- Detect: `computed_?snapshot|stored_?run|dashboard_?source`

## Flow

- Live: `runFlagProPipeline` builds the snapshot -> `applyTradeLedger` keeps entered trades -> `useFlagProStore.setPaneSnapshot` (per pane, for the chart overlay) -> only pane-1 calls `publishFlagProSnapshot`.
- `publishFlagProSnapshot` strips heavy arrays (zigzag, boxes, pivots), sends it over BroadcastChannel after 350 ms, and after 900 ms saves it to localStorage `flagpro_latest_snapshot_cache_v1` and POSTs `/api/flagpro/snapshot` (SQLite table `flagpro_snapshots` in `backend/flagpro_service.py`).
- Dashboard live: `FlagProDashboardApp` loads `fetchFlagProSnapshotFromDb` on start and listens to `subscribeFlagProSync` for `snapshot_updated`; the snapshot's trades feed `computePortfolioSimulation` and the tables.
- Stored run (independent of the chart): `BacktestPanel` runs the backtest and `backtestApi.saveRun` POSTs `/api/backtest/runs` (SQLite `flagpro_backtest_runs`); picking a run calls `backtestApi.getRun` and `runToSnapshot` (trades only, empty boxes, `chartTf: 'backtest'`).
- The chosen source is persisted in localStorage `flagpro_dashboard_source_v1` and picked in `DashboardHeaderKpis`; while source is `run`, live sync messages are ignored and scope is forced to `raw_unfiltered`.
- Only live snapshots reach the chart overlay (`flagProCanvasLayer`); stored runs are dashboard-only.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/backtest/backtestApi.ts` | define, carry | `StoredRunSummary`, `StoredRunStatus`, `StoredRun`, `mapRunSummary`, `listRuns`, `getRun`, `startRun`, `saveRunChunk`, `finalizeRun`, `setRunStatus` | API client and types for stored and chunked backtest runs (`/api/backtest/runs*`). |
| `frontend/src/flagpro/backtest/chunkedRunner.ts` | carry, use | `StoredRunSummary`, `StoredRunStatus`, `runChunkedBacktest` | Runs date chunks, saves per-chunk progress via `saveRunChunk`, handles Pause/Resume status updates and finalization. A trade still open where a chunk's data ends is followed with later candles until it closes (at most `OPEN_TRADE_EXTENSION_MAX_MS` past the border, then it stays open); the counts `boundaryOpenTrades` and `boundaryStillOpenTrades` are kept in the run's `meta.stats`. |
| `frontend/src/flagpro/backtest/headlessRunner.ts` | use, carry | `executeHeadlessBacktest`, `StoredRun`, `StoredRunSummary` | Runs `runChunkedBacktest` headlessly, loads the saved `StoredRun`, and converts it via `runToSnapshot` for summary KPI reporting. |
| `frontend/src/flagpro/dashboard/backtestPanelLogic.ts` | compute | `StoredRunSummary`, `isRunResumable`, `formatRunProgressBadge` | Determines resumable run status and formats incomplete progress badges. |
| `frontend/src/flagpro/dashboard/BacktestPanel.tsx` | show, use | `storedRuns`, `StoredRunSummary` | Lists stored/resumable runs with Resume, View Partial, Early Finalize, and Delete actions. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show, carry | `DashboardSource`, `storedRuns`, `describeRun`, `FlagProComputedSnapshot` | Source selector (live or a stored run) and header symbol/timeframe from the snapshot. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | define, compute | `DashboardSource`, `runToSnapshot`, `isBacktestSnapshot`, `describeRun` | Converts a `StoredRun` to a snapshot; its stats come from `summarizeTradeStats` (same rule as the live chart). |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | use, carry | `snapshot`, `dataSource`, `storedRuns`, `loadInitialDashboardSource`, `persistDashboardSource` | Holds the current snapshot, loads it from DB or run, persists the chosen source. |
| `frontend/src/flagpro/engine/nodeExplanation.ts` | compute, use | `explanationBoxesForSnapshot`, `resolveExplanationNodes` | Reads the current pane snapshot and its optional explanationBoxes for HUD navigation and temporary canvas highlights. |
| `frontend/src/flagpro/engine/pipeline.ts` | compute | `runFlagProPipeline`, `emptyFlagProSnapshot`, `FlagProComputedSnapshot` | Creates the live snapshot; its stats come from `summarizeTradeStats`. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | compute, carry | `applyTradeLedger`, `FlagProComputedSnapshot` | Rewrites the snapshot trades so entered trades survive recomputes and recomputes the stats with `summarizeTradeStats`. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | show | `FlagProComputedSnapshot`, `snapshot` | Draws boxes, zigzag and RS lines of the pane snapshot on the chart. |
| `frontend/src/flagpro/store/useFlagProStore.ts` | carry | `snapshotsByPane`, `setPaneSnapshot`, `FlagProComputedSnapshot` | In-memory store of the latest snapshot per chart pane. |
| `frontend/src/flagpro/sync/flagProSyncBus.ts` | carry | `publishFlagProSnapshot`, `fetchFlagProSnapshotFromDb`, `FlagProComputedSnapshot` | Sends the compact snapshot to the dashboard tab, localStorage and the backend. |
| `frontend/src/flagpro/types.ts` | define | `FlagProComputedSnapshot` | Shape of the snapshot (`trades`, `allEvaluatedTrades`, `stats`, `activeSettings`). |
| `frontend/src/flagpro/dashboard/DashboardPatternLabTab.tsx` | show | `StoredRunSummary` | Lists saved backtests and shows which runs have sufficient research history. |
| `frontend/src/flagpro/dashboard/patternLab/source.ts` | use | `buildLabSource`, `StoredRun`, `FlagProComputedSnapshot` | Validates completed `StoredRun` paired with its `FlagProComputedSnapshot` and computes allowed-span quality counts. |
| `frontend/src/flagpro/dashboard/patternLab/runIssue.ts` | use | `runIssue` | Check backtest completion and research span. |
| `frontend/src/flagpro/dashboard/setupPoolUtils.ts` | use | `resolveActiveSetupPool`, `FlagProComputedSnapshot` | Pure setup-pool helper extracted from `FlagProDashboardApp` for browser and sidecar sharing. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | define, compute, carry | `RunSnapshotCache`, `prepareRunContext`, `computeRunOverview`, `StoredRun`, `FlagProComputedSnapshot` | Node sidecar LRU cache of `StoredRun` snapshots and server-side overview computation. |
| `frontend/src/flagpro/server/runResearchJobsServer.ts` | use | `ResearchJobManager`, `FlagProComputedSnapshot` | Runs validation, truth-scan, and monthly-screener worker jobs against cached run snapshots. |
| `frontend/src/flagpro/server/backtestExecutionServer.ts` | carry | `createApiClient`, `StoredRunSummary` | Persists and resumes `StoredRunSummary` chunks via the existing `runChunkedBacktest` engine in the sidecar. |
