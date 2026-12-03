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
| `frontend/src/flagpro/backtest/backtestApi.ts` | define, carry | `StoredRunSummary`, `StoredRun`, `mapRunSummary`, `listRuns`, `getRun` | API client and types for stored backtest runs (`/api/backtest/runs`). |
| `frontend/src/flagpro/dashboard/BacktestPanel.tsx` | show, use | `storedRuns`, `StoredRunSummary` | Lists stored runs with select and delete buttons. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show, carry | `DashboardSource`, `storedRuns`, `describeRun`, `FlagProComputedSnapshot` | Source selector (live or a stored run) and header symbol/timeframe from the snapshot. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | define, compute | `DashboardSource`, `runToSnapshot`, `isBacktestSnapshot`, `describeRun` | Converts a `StoredRun` to a snapshot; stats there use `scaleOutAvgR` (win > 0, loss < 0, break-even separate). |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | use, carry | `snapshot`, `dataSource`, `storedRuns`, `loadInitialDashboardSource`, `persistDashboardSource` | Holds the current snapshot, loads it from DB or run, persists the chosen source. |
| `frontend/src/flagpro/engine/pipeline.ts` | compute | `runFlagProPipeline`, `emptyFlagProSnapshot`, `FlagProComputedSnapshot` | Creates the live snapshot; its stats count wins as `scaleOutAvgR > 0 or realizedR > 0` and `netR` as sum of `realizedR`. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | compute, carry | `applyTradeLedger`, `FlagProComputedSnapshot` | Rewrites the snapshot trades so entered trades survive recomputes. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | show | `FlagProComputedSnapshot`, `snapshot` | Draws boxes, zigzag and RS lines of the pane snapshot on the chart. |
| `frontend/src/flagpro/store/useFlagProStore.ts` | carry | `snapshotsByPane`, `setPaneSnapshot`, `FlagProComputedSnapshot` | In-memory store of the latest snapshot per chart pane. |
| `frontend/src/flagpro/sync/flagProSyncBus.ts` | carry | `publishFlagProSnapshot`, `fetchFlagProSnapshotFromDb`, `FlagProComputedSnapshot` | Sends the compact snapshot to the dashboard tab, localStorage and the backend. |
| `frontend/src/flagpro/types.ts` | define | `FlagProComputedSnapshot` | Shape of the snapshot (`trades`, `allEvaluatedTrades`, `stats`, `activeSettings`). |

## Inconsistencies

- `engine/pipeline.ts:runFlagProPipeline` counts `stats.wins` as `scaleOutAvgR > 0 || realizedR > 0`, `losses` as closed trades with both `<= 0` (break-even counts as a loss) and `netR` as the sum of `realizedR`; `dataSource.ts:runToSnapshot` counts wins by `scaleOutAvgR > 0`, break-even separately and `netR` as the sum of `scaleOutAvgR`, so the same trades give different `stats` in live and run mode (only `FlagProSidebarPanel` reads `stats`; the dashboard recomputes from trades).
