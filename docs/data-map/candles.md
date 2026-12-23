# candles — دادهٔ کندل‌ها (از کجا می‌آید و کجا ذخیره می‌شود)

- Meaning: A candle is `{timestamp (ms epoch), open, high, low, close, volume, spread?}`. Two independent stores hold them: the live chart cache (`ohlcv_candles`, per symbol and timeframe, filled from MT5/OANDA/Dukascopy) and the backtest M1 store (`bt_candles_m1`, 1-minute bars only, imported separately).
- Detect: `\bget_?(earliest_?)?candles|\bfetch_?candles|\bupsert_?(m1|candles)|\bget_m1\b|\bloadM1\b|/candles|backtest_?store|m1_?store|bulk_insert_numpy_candles`

## Flow

- Live chart: `mt5_service.fetch_candles_*` / import services -> `cache_service.upsert_candles` -> `market_cache.duckdb` (`ohlcv_candles`) -> `cache_service.get_candles` / `get_candles_window` / `get_earliest_candles` -> `main.py` `/api/mt5/candles*` -> `api.ts` `getCandles*` -> `useChartStore` / `ChartContainer` / `SecondaryChartPane`.
- FlagPro indicator: `mtfDataManager` calls the same `api.getCandles` / `getCandlesWindow` per timeframe and keeps in-memory caches (`mtfCache` 20 s, `histWindowCache` 5 min); nothing is persisted in the browser.
- Live ticks: websocket in `main.py` sends the forming candle and writes it to the cache via `upsert_candles` at most every 5 s.
- Backtest (independent): `backtest_import_service` (Dukascopy / local HCC / live MT5) -> `BacktestStore.upsert_m1` -> `backtest_m1.duckdb` (`bt_candles_m1`) -> `backtest_api` `/api/backtest/candles` -> `backtestApi.loadM1` -> `BacktestPanel` -> backtest runner.
- Bridge between the two: `backtest_api.inspect_window` copies up to 14 days of M1 from the store into the live cache and rebuilds higher timeframes.
- Candle history persists only in the two DuckDB files; stored backtest runs are a different store (see `dashboard-snapshot`).

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/ChartContainer.tsx` | use, carry | `getCandles`, `fetchMoreHistory` | Loads the visible chart series and older history pages (before_ts) through `api.getCandles` and puts them in the store. |
| `frontend/src/components/SecondaryChartPane.tsx` | use, carry | `getCandlesWindow`, `getCandles` | Loads candles for a secondary pane, windowed around replay time when replay is active. |
| `frontend/src/flagpro/dashboard/patternLab/SpreadPanel.tsx` | use | `SpreadPanel` | Fetches warm-up and discovery candles for an isolated spread check and displays matched net results. |
| `frontend/src/flagpro/backtest/backtestApi.ts` | carry | `loadM1` | Pages through backend `/candles` (backtest M1 store) using `next_from_ms` until the range is loaded. |
| `frontend/src/flagpro/backtest/chunkedRunner.ts` | use | `loadM1`, `loadThrough` | Reuses overlapping M1 bars across chunks and caches up to 30 days of exit data. Walks only steps inside the chunk plus initial warm-up. The HTF seed ends strictly before `windowFromMs` and can contain a forming bucket. Fresh runs use `DEFAULT_HTF_HISTORY_MS` of older M1 data for HTF seeding only. |
| `frontend/src/flagpro/backtest/headlessRunner.ts` | carry | `executeHeadlessBacktest`, `loadM1` | Accepts optional `loadM1` override for testing and delegates chunk loading to `runChunkedBacktest` (`backtestApi.loadM1`). |
| `frontend/src/flagpro/engine/mtfDataManager.ts` | carry | `fetchTfCandlesCached`, `fetchHistoricalWindowCached`, `getCandles`, `getCandlesWindow` | Fetches FlagPro multi-timeframe candles through the live API with in-memory caches (20 s TTL for live, 1 h TTL during replay, 5 min for live windows). |
| `frontend/src/services/api.ts` | carry, define | `getCandles`, `getCandlesWindow`, `getEarliestCandles`, `CandlesApiResponse` | HTTP client for `/mt5/candles`, `/mt5/candles/window` and `/mt5/candles/earliest`. |
| `frontend/src/store/useChartStore.ts` | use, carry | `startReplayFromDate`, `startReplayFromFirstAvailable`, `startReplayFromRandomBar`, `setReplayStepTimeframe`, `reloadReplayForTimeframe`, `stepReplayForward`, `exitReplayMode`, `getCandlesWindow` | Replay actions that fetch candle windows or pages and fill the `candles` and replay buffers. |
| `backend/backtest_api.py` | carry | `candles`, `inspect_window`, `get_m1`, `upsert_candles`, `BacktestStore` | Serves `/api/backtest/candles` from the M1 store and copies a window of M1 into the live cache on inspect. |
| `backend/backtest_import_service.py` | compute, carry | `_store_bars`, `upsert_m1`, `fetch_candles_range` | Imports real 1m bars (Dukascopy, local HCC, live MT5) into `BacktestStore` only, never into the live cache. |
| `backend/backtest_store.py` | define, carry | `BacktestStore`, `upsert_m1`, `get_m1` | DuckDB file `backtest_m1.duckdb`, table `bt_candles_m1` (symbol, timestamp, OHLC, volume; whole-minute timestamps). |
| `backend/cache_service.py` | define, carry, compute | `get_candles`, `get_candles_window`, `get_earliest_candles`, `upsert_candles`, `bulk_insert_numpy_candles` | Read-through cache in `market_cache.duckdb` table `ohlcv_candles` (also stores spread); fills gaps from MT5/OANDA then upserts. |
| `backend/dukascopy_service.py` | compute, carry | `bulk_insert_numpy_candles`, `upsert_candles`, `_import_symbol_from_local_hcc`, `_download_async` | Imports downloaded or local candles (1m, 5m, 1h, 1D) into the live cache `ohlcv_candles`. |
| `backend/main.py` | carry, define | `get_mt5_candles`, `get_mt5_candles_window`, `get_mt5_candles_earliest`, `backtest_store`, `upsert_candles` | Exposes the three `/api/mt5/candles*` endpoints, wires `BacktestStore` and flushes live websocket candles to the cache every 5 s. |
| `backend/mt5_service.py` | compute | `fetch_candles_before`, `fetch_candles_range` | Source of broker candles from MT5 (or mock) used when the cache lacks bars. |

## Inconsistencies

- `cache_service.upsert_candles` stores `spread` (default 0) but `BacktestStore.upsert_m1` / `get_m1` have no spread column, so bars copied by `backtest_api.inspect_window` into the live cache always get spread 0.
- Row limits differ per path: `main.py` `/api/mt5/candles` accepts 10..10000 (default 1500), `/candles/earliest` 50..5000 (default 3000), while `backtest_api.candles` allows up to 100000 (default 50000); the frontend asks for 5000 on history pages.
- Symbol naming differs: the live path resolves names with `mt5_service.resolve_broker_symbol`, the backtest path only does `strip().upper()` (`_norm_symbol`), so the same instrument can have different keys in the two stores.
| `frontend/src/flagpro/server/backtestExecutionServer.ts` | carry | `loadM1` | Paginates 1m candles from FastAPI `/api/backtest/candles` directly inside the Node sidecar. |
