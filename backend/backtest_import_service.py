import asyncio
import datetime as dt
import logging
import math
import threading
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

import httpx

from backtest_store import MINUTE_MS, BacktestStore
from dukascopy_service import (
    DUKASCOPY_INSTRUMENTS,
    YAHOO_HEADERS,
    DukascopyService,
    decode_mt5_hcc_files_for_symbol,
    detect_windows_proxy_hint,
    discover_local_mt5_hcc_sources,
    fetch_dukascopy_day,
    parse_yahoo_chart_json,
)

logger = logging.getLogger(__name__)

SOURCES = ("dukascopy", "local_hcc", "yahoo")
YAHOO_MAX_WINDOW_DAYS = 7
YAHOO_MAX_LOOKBACK_DAYS = 29  # Yahoo serves 1m bars for roughly the last 30 days only
DUKASCOPY_CHUNK_DAYS = 8
STORE_CHUNK_BARS = 50_000

DayFetcher = Callable[..., Awaitable[Tuple[dt.date, List[Dict[str, Any]], str]]]
YahooFetcher = Callable[..., Awaitable[Tuple[List[Dict[str, Any]], str]]]


async def fetch_yahoo_m1_window(
    client: Any, ticker: str, period1: int, period2: int, digits: int, spread: int
) -> Tuple[List[Dict[str, Any]], str]:
    """Download one window of real 1-minute Yahoo bars. Returns (bars, status)."""
    url = f"{DukascopyService.YAHOO_URL}/{ticker}?interval=1m&period1={period1}&period2={period2}"
    try:
        r = await client.get(url)
    except Exception as exc:
        logger.warning("Yahoo 1m window failed for %s: %s", ticker, exc)
        return [], "error"
    if r.status_code != 200:
        return [], f"http_{r.status_code}"
    try:
        return parse_yahoo_chart_json(r.json(), digits, spread), "ok"
    except Exception:
        return [], "bad_json"


def _finite(*values: Any) -> bool:
    return all(isinstance(v, (int, float)) and math.isfinite(v) for v in values)


def clean_m1_bars(bars: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Keep only whole-minute bars with finite prices; drop the spread key. Never rounds or fills."""
    out: List[Dict[str, Any]] = []
    for b in bars:
        try:
            ts = int(b["timestamp"])
            o, h, lo, c, v = b["open"], b["high"], b["low"], b["close"], b.get("volume", 0.0)
        except (KeyError, TypeError, ValueError):
            continue
        if ts % MINUTE_MS != 0 or not _finite(o, h, lo, c, v):
            continue
        out.append(
            {"timestamp": ts, "open": float(o), "high": float(h), "low": float(lo),
             "close": float(c), "volume": float(v)}
        )
    return out


class BacktestImportService:
    """Background import of real 1-minute candles into the BacktestStore only.

    Never writes the chart cache's candles and never changes its feed mode; the cache is
    only read for the saved proxy setting.
    """

    def __init__(
        self,
        store: BacktestStore,
        cache_service: Any,
        day_fetcher: Optional[DayFetcher] = None,
        yahoo_fetcher: Optional[YahooFetcher] = None,
        mt5_service: Any = None,
    ) -> None:
        self.store = store
        self.cache = cache_service
        self.mt5 = mt5_service
        self._day_fetcher: DayFetcher = day_fetcher or (
            lambda client, sem, base_url, instrument, day: fetch_dukascopy_day(
                client, sem, base_url, instrument, day,
                is_cancelled=lambda: self._cancel_requested,
            )
        )
        self._yahoo_fetcher: YahooFetcher = yahoo_fetcher or fetch_yahoo_m1_window
        self._lock = threading.Lock()
        self._cancel_requested = False
        self._running = False
        self._state: Dict[str, Any] = self._idle_state()

    @staticmethod
    def _idle_state() -> Dict[str, Any]:
        return {
            "running": False,
            "progress_pct": 0.0,
            "symbol": "",
            "completed_days": 0,
            "total_days": 0,
            "bars_imported": 0,
            "message": "Ready to import backtest data.",
            "error": "",
            "started_at_ms": 0,
            "finished_at_ms": 0,
        }

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def cancel(self) -> Dict[str, Any]:
        with self._lock:
            if self._running:
                self._cancel_requested = True
                self._state["message"] = "Cancelling import..."
                return {"cancelled": True, "message": "Cancellation requested."}
        return {"cancelled": False, "message": "No active import job."}

    def start(
        self,
        symbol: str,
        start_date: str,
        end_date: str,
        source: str = "dukascopy",
        proxy_url: str = "",
    ) -> Dict[str, Any]:
        sym = (symbol or "").strip().upper()
        if sym not in DUKASCOPY_INSTRUMENTS:
            return {"started": False, "message": f"Unknown symbol: {symbol}"}
        if source not in SOURCES:
            return {"started": False, "message": f"Unknown source: {source}"}
        try:
            start_dt = dt.date.fromisoformat((start_date or "").strip()[:10])
            end_dt = dt.date.fromisoformat((end_date or "").strip()[:10])
        except ValueError:
            return {"started": False, "message": "Invalid date, expected YYYY-MM-DD."}
        if end_dt < start_dt:
            start_dt, end_dt = end_dt, start_dt

        days: List[dt.date] = []
        cur = start_dt
        while cur <= end_dt:
            days.append(cur)
            cur += dt.timedelta(days=1)

        proxy = (proxy_url or "").strip()

        with self._lock:
            if self._running:
                return {"started": False, "message": "An import job is already running."}
            self._running = True
            self._cancel_requested = False
            self._state = self._idle_state()
            self._state.update(
                running=True,
                symbol=sym,
                total_days=len(days),
                message=f"Starting {source} import for {sym}...",
                started_at_ms=int(time.time() * 1000),
            )

        t = threading.Thread(
            target=self._run_worker, args=(sym, days, source, proxy), daemon=True
        )
        t.start()
        return {"started": True, "message": f"Importing {sym} from {source}..."}

    # ---- worker ----

    def _run_worker(self, sym: str, days: List[dt.date], source: str, proxy: str) -> None:
        try:
            asyncio.run(self._run(sym, days, source, proxy))
        except Exception as exc:
            logger.exception("Backtest import failed: %s", exc)
            self._finish(error=f"Import failed: {exc}")

    def _finish(self, error: str = "", message: Optional[str] = None) -> None:
        with self._lock:
            self._running = False
            self._state["running"] = False
            self._state["finished_at_ms"] = int(time.time() * 1000)
            if error:
                self._state["error"] = error
                self._state["message"] = error
            else:
                self._state["error"] = ""
                if message is not None:
                    self._state["message"] = message
                if not self._cancel_requested:
                    self._state["progress_pct"] = 100.0

    def _update(self, **fields: Any) -> None:
        with self._lock:
            self._state.update(fields)

    def _effective_proxy(self, proxy: str) -> Optional[str]:
        if proxy:
            return proxy
        saved = (self.cache.get_setting("dukascopy_proxy", "") or "").strip()
        if saved:
            return saved
        hint = detect_windows_proxy_hint()
        if hint["enabled"] and hint["proxy_server"]:
            return hint["proxy_server"]
        return None

    async def _store_bars(self, sym: str, bars: List[Dict[str, Any]]) -> int:
        """Filter bad bars, write to the store in chunks, return bars written."""
        clean = clean_m1_bars(bars)
        clean.sort(key=lambda b: b["timestamp"])
        written = 0
        for i in range(0, len(clean), STORE_CHUNK_BARS):
            written += await asyncio.to_thread(
                self.store.upsert_m1, sym, clean[i : i + STORE_CHUNK_BARS]
            )
        return written

    def _summary(self, total: int, bars: int, failed: int, unit: str, extra: str = "") -> str:
        text = f"Imported {bars:,} 1m bars ({total} {unit}s processed)."
        if failed:
            text += f" {failed} {unit}(s) failed or had no data."
        return text + extra

    async def _run(self, sym: str, days: List[dt.date], source: str, proxy: str) -> None:
        if source == "local_hcc":
            await self._run_local_hcc(sym, days)
        elif source == "yahoo":
            await self._run_yahoo(sym, days, proxy)
        else:
            await self._run_dukascopy(sym, days, proxy)

    async def _run_dukascopy(self, sym: str, days: List[dt.date], proxy: str) -> None:
        meta = DUKASCOPY_INSTRUMENTS[sym]
        headers = {
            "User-Agent": YAHOO_HEADERS["User-Agent"],
            "Accept": "*/*",
            "Referer": "https://freeserv.dukascopy.com/",
        }
        kwargs: Dict[str, Any] = {
            "headers": headers,
            "timeout": httpx.Timeout(12.0, connect=8.0),
            "follow_redirects": True,
            "limits": httpx.Limits(max_connections=12, max_keepalive_connections=8),
        }
        eff = self._effective_proxy(proxy)
        if eff:
            kwargs["proxy"] = eff

        sem = asyncio.Semaphore(8)
        total = len(days)
        done = failed = bars_total = 0
        async with httpx.AsyncClient(**kwargs) as client:
            for i in range(0, total, DUKASCOPY_CHUNK_DAYS):
                if self._cancel_requested:
                    break
                chunk = days[i : i + DUKASCOPY_CHUNK_DAYS]
                results = await asyncio.gather(
                    *(self._day_fetcher(client, sem, DukascopyService.BASE_URL, meta, d) for d in chunk)
                )
                batch: List[Dict[str, Any]] = []
                for _d, bars, status in results:
                    if status == "cancelled":
                        continue
                    done += 1
                    if status != "ok":
                        failed += 1
                    batch.extend(bars)
                bars_total += await self._store_bars(sym, batch)
                self._update(
                    completed_days=done,
                    bars_imported=bars_total,
                    progress_pct=round(done / max(1, total) * 99.0, 1),
                    message=f"[{sym}] {done}/{total} days, {failed} failed.",
                )
        if self._cancel_requested:
            self._finish(message=f"Cancelled after {done} of {total} days; {bars_total:,} bars kept.")
        else:
            self._finish(message=self._summary(total, bars_total, failed, "day"))

    def _pick_best_hcc_entry(
        self,
        entries: List[Dict[str, Any]],
        start_year: int,
        end_year: int,
        mt5_live_ok: bool,
    ) -> Dict[str, Any]:
        conn_server = ""
        if mt5_live_ok and hasattr(self.mt5, "get_connection_status"):
            try:
                conn_server = str((self.mt5.get_connection_status() or {}).get("server") or "").lower()
            except Exception:
                conn_server = ""
        target_years = set(range(start_year, end_year + 1))

        def rank(e: Dict[str, Any]) -> Tuple[int, int, float, int]:
            years = e.get("years")
            covered = len(target_years.intersection(years)) if isinstance(years, (list, tuple, set)) else 1
            srv_match = 1 if conn_server and str(e.get("server") or "").lower() == conn_server else 0
            return (covered, srv_match, float(e.get("size_mb") or 0.0), int(e.get("score") or 0))

        return max(entries, key=rank)

    async def _run_local_hcc(self, sym: str, days: List[dt.date]) -> None:
        entries = discover_local_mt5_hcc_sources().get(sym) or []
        mt5_live_ok = bool(self.mt5 is not None and getattr(self.mt5, "connected", False))
        if not entries and not mt5_live_ok:
            self._finish(error=f"No local MT5 .hcc history found on disk for {sym}.")
            return
        meta = DUKASCOPY_INSTRUMENTS[sym]
        lo_ms = int(
            dt.datetime.combine(days[0], dt.time.min, tzinfo=dt.timezone.utc).timestamp() * 1000
        )
        hi_ms = int(
            dt.datetime.combine(
                days[-1] + dt.timedelta(days=1), dt.time.min, tzinfo=dt.timezone.utc
            ).timestamp() * 1000
        )

        bars_hcc = 0
        bars_live = 0
        hcc_max_ts = 0

        if entries:
            best_entry = self._pick_best_hcc_entry(entries, days[0].year, days[-1].year, mt5_live_ok)
            srv_label = best_entry.get("server") or "local"
            self._update(message=f"[{sym}] Reading local MT5 .hcc cache ({srv_label})...")
            decoded = await asyncio.to_thread(
                decode_mt5_hcc_files_for_symbol,
                best_entry["files"],
                days[0].year,
                days[-1].year,
                int(meta["digits"]),
                int(meta["spread"]),
            )
            if decoded:
                ts_ms, opens, highs, lows, closes, vols, _spreads = decoded
                total = len(ts_ms)
                for i in range(0, total, STORE_CHUNK_BARS):
                    if self._cancel_requested:
                        break
                    chunk = [
                        {"timestamp": ts_ms[j], "open": opens[j], "high": highs[j], "low": lows[j],
                         "close": closes[j], "volume": vols[j]}
                        for j in range(i, min(i + STORE_CHUNK_BARS, total))
                        if lo_ms <= ts_ms[j] < hi_ms
                    ]
                    if chunk:
                        hcc_max_ts = max(hcc_max_ts, max(b["timestamp"] for b in chunk))
                    bars_hcc += await self._store_bars(sym, chunk)
                    self._update(
                        bars_imported=bars_hcc,
                        completed_days=min(len(days), len(days) * (i + STORE_CHUNK_BARS) // max(1, total)),
                        progress_pct=round(min(i + STORE_CHUNK_BARS, total) / max(1, total) * (70.0 if mt5_live_ok else 99.0), 1),
                    )
                del decoded, ts_ms, opens, highs, lows, closes, vols, _spreads
            elif not mt5_live_ok:
                self._finish(error=f"No usable 1m bars decoded from local .hcc files for {sym}.")
                return

        if mt5_live_ok and not self._cancel_requested:
            live_from_ms = max(lo_ms, hcc_max_ts + MINUTE_MS) if hcc_max_ts > 0 else lo_ms
            if live_from_ms < hi_ms:
                self._update(message=f"[{sym}] Syncing recent 1m bars from live MT5 terminal...")
                chunk_span_ms = 14 * 86_400_000
                pad_ms = 8 * 3_600_000
                cur = live_from_ms
                total_span = max(1, hi_ms - live_from_ms)
                while cur < hi_ms and not self._cancel_requested:
                    if not getattr(self.mt5, "connected", False):
                        break
                    chunk_end = min(hi_ms, cur + chunk_span_ms)
                    raw = await asyncio.to_thread(
                        self.mt5.fetch_candles_range,
                        sym,
                        "1m",
                        max(0, cur - pad_ms),
                        chunk_end + pad_ms,
                    )
                    filtered = [b for b in (raw or []) if cur <= int(b.get("timestamp", 0)) < chunk_end]
                    if filtered:
                        bars_live += await self._store_bars(sym, filtered)
                    done_ratio = (chunk_end - live_from_ms) / total_span
                    base_pct = 70.0 if entries else 0.0
                    self._update(
                        bars_imported=bars_hcc + bars_live,
                        completed_days=min(len(days), max(1, int(len(days) * (base_pct + done_ratio * (99.0 - base_pct)) / 99.0))),
                        progress_pct=round(base_pct + done_ratio * (99.0 - base_pct), 1),
                    )
                    cur = chunk_end

        bars_total = bars_hcc + bars_live
        if self._cancel_requested:
            self._finish(message=f"Cancelled; {bars_total:,} bars kept.")
            return
        if bars_total == 0 and not entries and mt5_live_ok:
            self._finish(error=f"No 1m bars returned by local .hcc or live MT5 for {sym} in range.")
            return
        self._update(completed_days=len(days))
        if bars_live > 0 and bars_hcc > 0:
            msg = f"Imported {bars_total:,} 1m bars ({bars_hcc:,} local .hcc + {bars_live:,} live MT5)."
        elif bars_live > 0:
            msg = f"Imported {bars_total:,} 1m bars from live MT5 terminal."
        else:
            msg = f"Imported {bars_total:,} 1m bars from local MT5 .hcc history."
        self._finish(message=msg)

    async def _run_yahoo(self, sym: str, days: List[dt.date], proxy: str) -> None:
        meta = DUKASCOPY_INSTRUMENTS[sym]
        now = int(time.time())
        earliest = now - YAHOO_MAX_LOOKBACK_DAYS * 86400
        req_start = int(
            dt.datetime.combine(days[0], dt.time.min, tzinfo=dt.timezone.utc).timestamp()
        )
        req_end = int(
            dt.datetime.combine(
                days[-1] + dt.timedelta(days=1), dt.time.min, tzinfo=dt.timezone.utc
            ).timestamp()
        )
        win_start = max(req_start, earliest)
        win_end = min(req_end, now)
        if win_start >= win_end:
            self._finish(
                error=(
                    f"Yahoo serves 1m bars only for the last {YAHOO_MAX_LOOKBACK_DAYS} days; "
                    "the requested range is outside it."
                )
            )
            return

        step = YAHOO_MAX_WINDOW_DAYS * 86400
        windows: List[Tuple[int, int]] = []
        cur = win_start
        while cur < win_end:
            windows.append((cur, min(cur + step, win_end)))
            cur += step

        total = len(windows)
        self._update(
            total_days=total,
            message=f"[{sym}] Yahoo import: progress counts {total} request window(s), not days.",
        )
        kwargs: Dict[str, Any] = {
            "headers": dict(YAHOO_HEADERS),
            "timeout": httpx.Timeout(18.0, connect=10.0),
            "follow_redirects": True,
        }
        eff = self._effective_proxy(proxy)
        if eff:
            kwargs["proxy"] = eff

        done = failed = bars_total = 0
        async with httpx.AsyncClient(**kwargs) as client:
            for p1, p2 in windows:
                if self._cancel_requested:
                    break
                bars, status = await self._yahoo_fetcher(
                    client, meta["yahoo_ticker"], p1, p2, int(meta["digits"]), int(meta["spread"])
                )
                done += 1
                if status != "ok":
                    failed += 1
                bars_total += await self._store_bars(sym, bars)
                self._update(
                    completed_days=done,
                    bars_imported=bars_total,
                    progress_pct=round(done / max(1, total) * 99.0, 1),
                    message=f"[{sym}] Yahoo window {done}/{total}, {failed} failed.",
                )
        if self._cancel_requested:
            self._finish(message=f"Cancelled after {done} of {total} windows; {bars_total:,} bars kept.")
        else:
            self._finish(
                message=self._summary(total, bars_total, failed, "window", " Progress counts windows, not days.")
            )
