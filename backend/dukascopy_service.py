import asyncio
import datetime as dt
import glob
import logging
import lzma
import os
import re
import struct
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

import httpx
import numpy as np

logger = logging.getLogger("dukascopy_service")

# Official Dukascopy + Local MT5 .hcc + Direct Global (Yahoo No-VPN) instrument mapping
DUKASCOPY_INSTRUMENTS: Dict[str, Dict[str, Any]] = {
    "XAUUSD": {
        "duka_code": "XAUUSD",
        "yahoo_ticker": "GC=F",
        "description": "Gold vs US Dollar",
        "category": "Metals",
        "digits": 2,
        "point": 0.01,
        "divisor": 1000.0,
        "spread": 20,
    },
    "EURUSD": {
        "duka_code": "EURUSD",
        "yahoo_ticker": "EURUSD=X",
        "description": "Euro vs US Dollar",
        "category": "Forex",
        "digits": 5,
        "point": 0.00001,
        "divisor": 100000.0,
        "spread": 8,
    },
    "GBPUSD": {
        "duka_code": "GBPUSD",
        "yahoo_ticker": "GBPUSD=X",
        "description": "Great Britain Pound vs US Dollar",
        "category": "Forex",
        "digits": 5,
        "point": 0.00001,
        "divisor": 100000.0,
        "spread": 10,
    },
    "USDJPY": {
        "duka_code": "USDJPY",
        "yahoo_ticker": "JPY=X",
        "description": "US Dollar vs Japanese Yen",
        "category": "Forex",
        "digits": 3,
        "point": 0.001,
        "divisor": 1000.0,
        "spread": 9,
    },
    "AUDUSD": {
        "duka_code": "AUDUSD",
        "yahoo_ticker": "AUDUSD=X",
        "description": "Australian Dollar vs US Dollar",
        "category": "Forex",
        "digits": 5,
        "point": 0.00001,
        "divisor": 100000.0,
        "spread": 10,
    },
    "USDCAD": {
        "duka_code": "USDCAD",
        "yahoo_ticker": "CAD=X",
        "description": "US Dollar vs Canadian Dollar",
        "category": "Forex",
        "digits": 5,
        "point": 0.00001,
        "divisor": 100000.0,
        "spread": 12,
    },
    "USDCHF": {
        "duka_code": "USDCHF",
        "yahoo_ticker": "CHF=X",
        "description": "US Dollar vs Swiss Franc",
        "category": "Forex",
        "digits": 5,
        "point": 0.00001,
        "divisor": 100000.0,
        "spread": 11,
    },
    "NZDUSD": {
        "duka_code": "NZDUSD",
        "yahoo_ticker": "NZDUSD=X",
        "description": "New Zealand Dollar vs US Dollar",
        "category": "Forex",
        "digits": 5,
        "point": 0.00001,
        "divisor": 100000.0,
        "spread": 12,
    },
    "GBPJPY": {
        "duka_code": "GBPJPY",
        "yahoo_ticker": "GBPJPY=X",
        "description": "Great Britain Pound vs Japanese Yen",
        "category": "Forex",
        "digits": 3,
        "point": 0.001,
        "divisor": 1000.0,
        "spread": 18,
    },
    "EURJPY": {
        "duka_code": "EURJPY",
        "yahoo_ticker": "EURJPY=X",
        "description": "Euro vs Japanese Yen",
        "category": "Forex",
        "digits": 3,
        "point": 0.001,
        "divisor": 1000.0,
        "spread": 14,
    },
    "XAGUSD": {
        "duka_code": "XAGUSD",
        "yahoo_ticker": "SI=F",
        "description": "Silver vs US Dollar",
        "category": "Metals",
        "digits": 3,
        "point": 0.001,
        "divisor": 1000.0,
        "spread": 25,
    },
    "US30": {
        "duka_code": "USA30IDXUSD",
        "yahoo_ticker": "^DJI",
        "description": "Dow Jones Industrial Average",
        "category": "Indices",
        "digits": 1,
        "point": 0.1,
        "divisor": 1000.0,
        "spread": 20,
    },
    "NAS100": {
        "duka_code": "USATECHIDXUSD",
        "yahoo_ticker": "^NDX",
        "description": "Nasdaq 100 Index",
        "category": "Indices",
        "digits": 1,
        "point": 0.1,
        "divisor": 1000.0,
        "spread": 15,
    },
    "BTCUSD": {
        "duka_code": "BTCUSD",
        "yahoo_ticker": "BTC-USD",
        "description": "Bitcoin vs US Dollar",
        "category": "Crypto",
        "digits": 1,
        "point": 0.1,
        "divisor": 10.0,
        "spread": 50,
    },
}

STANDARD_RESAMPLE_TFS = ["5m", "15m", "30m", "1h", "4h", "1D", "1W"]

HCC_RATE_DTYPE = np.dtype(
    [
        ("time", "<i8"),
        ("open", "<f8"),
        ("high", "<f8"),
        ("low", "<f8"),
        ("close", "<f8"),
        ("tick_volume", "<i8"),
        ("spread", "<i4"),
        ("real_volume", "<i8"),
    ]
)

SERVER_PRIORITY = {
    "opogroup-server1": 500,
    "sarmayegozarebartar-real": 90,
    "propridgecapitalmarkets-server": 85,
    "otetgroup-mt5": 80,
    "unfxb-real": 75,
    "metaquotes-demo": 70,
    "default": 50,
}


def _clean_base_symbol(raw_name: str) -> str:
    s = (raw_name or "").strip().upper()
    s = re.sub(r"(\.ECN|\.RAW|\.PRO|\.STD|[!#\+]|_[A-Z0-9]+)$", "", s, flags=re.IGNORECASE)
    if len(s) == 7 and s[6] in ("M", "C"):
        s = s[:6]
    return s


def discover_local_mt5_hcc_sources() -> Dict[str, List[Dict[str, Any]]]:
    """
    Scan all local MetaTrader 5 installations (%APPDATA%\\MetaQuotes\\Terminal\\*\\bases\\*\\history\\*)
    for native .hcc 1-minute history caches on disk.
    Returns { canonical_symbol: [ { 'server', 'raw_symbol', 'dir', 'files', 'years', 'size_mb', 'score' }, ... ] }
    """
    out: Dict[str, List[Dict[str, Any]]] = {}
    pattern = os.path.expandvars(r"%APPDATA%\MetaQuotes\Terminal\*\bases\*\history\*")
    for sym_dir in glob.glob(pattern):
        if not os.path.isdir(sym_dir):
            continue
        hcc_files = sorted(glob.glob(os.path.join(sym_dir, "*.hcc")))
        if not hcc_files:
            continue
        total_bytes = sum(os.path.getsize(f) for f in hcc_files if os.path.exists(f))
        if total_bytes < 50_000:
            continue
        raw_sym = os.path.basename(sym_dir)
        base_sym = _clean_base_symbol(raw_sym)
        server_name = os.path.basename(os.path.dirname(os.path.dirname(sym_dir)))
        years = []
        for f in hcc_files:
            bn = os.path.splitext(os.path.basename(f))[0]
            if bn.isdigit():
                years.append(int(bn))
        max_year = max(years) if years else 0
        srv_prio = SERVER_PRIORITY.get(server_name.lower(), 60)
        # Prefer folders that have 2025/2026 data and large total size
        score = (max_year * 1000) + srv_prio + min(500, int(total_bytes / (1024 * 1024)))
        entry = {
            "server": server_name,
            "raw_symbol": raw_sym,
            "dir": sym_dir,
            "files": hcc_files,
            "years": sorted(years),
            "max_year": max_year,
            "size_mb": round(total_bytes / (1024 * 1024), 2),
            "score": score,
        }
        out.setdefault(base_sym, []).append(entry)

    for k in out:
        out[k].sort(key=lambda x: x["score"], reverse=True)
    return out


def decode_mt5_hcc_files_for_symbol(
    hcc_files: List[str],
    min_year: int,
    max_year: int,
    digits: int,
    default_spread: int,
) -> Optional[Tuple[List[int], List[float], List[float], List[float], List[float], List[float], List[int]]]:
    """
    High-speed C-struct / NumPy decoder for MetaTrader 5 .hcc (v502) binary files.
    Each daily block starts at 0x3b28 with magic 0x0081, m1_count at +84,
    1 D1 summary record at +129, and m1_count 60-byte MqlRates records at +189.
    """
    chunks: List[np.ndarray] = []
    for fpath in sorted(hcc_files):
        bn = os.path.splitext(os.path.basename(fpath))[0]
        if bn.isdigit():
            yr = int(bn)
            if yr < min_year or yr > max_year:
                continue
        try:
            data = open(fpath, "rb").read()
        except Exception:
            continue
        if len(data) < 0x3B28 + 129:
            continue
        pos = 0x3B28
        dlen = len(data)
        while pos + 129 <= dlen:
            magic, = struct.unpack_from("<H", data, pos)
            if magic != 0x0081:
                break
            m1_cnt, = struct.unpack_from("<I", data, pos + 84)
            end_pos = pos + 129 + (m1_cnt + 1) * 60
            if end_pos > dlen:
                break
            if m1_cnt > 0:
                arr = np.frombuffer(
                    data, dtype=HCC_RATE_DTYPE, count=m1_cnt, offset=pos + 129 + 60
                )
                chunks.append(arr)
            pos = end_pos

    if not chunks:
        return None

    all_bars = np.concatenate(chunks)
    # Filter valid positive prices and timestamps
    valid_mask = (
        (all_bars["time"] > 946684800)
        & (all_bars["open"] > 0)
        & (all_bars["high"] > 0)
        & (all_bars["low"] > 0)
        & (all_bars["close"] > 0)
    )
    all_bars = all_bars[valid_mask]
    if len(all_bars) == 0:
        return None

    # Sort chronologically and deduplicate timestamps
    order = np.argsort(all_bars["time"], kind="mergesort")
    all_bars = all_bars[order]
    _, unique_idx = np.unique(all_bars["time"], return_index=True)
    all_bars = all_bars[unique_idx]

    ts_ms = (all_bars["time"].astype(np.int64) * 1000).tolist()
    opens = np.round(all_bars["open"], digits).tolist()
    highs = np.round(
        np.maximum.reduce([all_bars["open"], all_bars["high"], all_bars["low"], all_bars["close"]]),
        digits,
    ).tolist()
    lows = np.round(
        np.minimum.reduce([all_bars["open"], all_bars["high"], all_bars["low"], all_bars["close"]]),
        digits,
    ).tolist()
    closes = np.round(all_bars["close"], digits).tolist()
    vols = np.maximum(0.0, all_bars["tick_volume"].astype(np.float64)).tolist()
    spr_arr = np.where(all_bars["spread"] > 0, all_bars["spread"], default_spread)
    spreads = spr_arr.astype(np.int32).tolist()
    return ts_ms, opens, highs, lows, closes, vols, spreads


def detect_windows_proxy_hint() -> Dict[str, Any]:
    if os.name != "nt":
        return {"enabled": False, "proxy_server": ""}
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ) as key:
            enabled_val, _ = winreg.QueryValueEx(key, "ProxyEnable")
            server_val = ""
            try:
                raw_srv, _ = winreg.QueryValueEx(key, "ProxyServer")
                server_val = str(raw_srv or "").strip()
            except FileNotFoundError:
                pass
            if server_val and "://" not in server_val:
                if "=" in server_val:
                    for part in server_val.split(";"):
                        if part.startswith("http=") or part.startswith("https="):
                            server_val = "http://" + part.split("=", 1)[1]
                            break
                else:
                    server_val = f"http://{server_val}"
            return {"enabled": bool(enabled_val), "proxy_server": server_val}
    except Exception:
        return {"enabled": False, "proxy_server": ""}


def decode_bi5_m1_candles(
    compressed_bytes: bytes,
    day_epoch_sec: int,
    divisor: float,
    digits: int,
    spread: int,
) -> List[Dict[str, Any]]:
    if not compressed_bytes:
        return []
    try:
        raw = lzma.decompress(compressed_bytes)
    except Exception:
        return []

    n = len(raw) // 24
    if n <= 0:
        return []

    candles: List[Dict[str, Any]] = []
    unpack_rec = struct.Struct(">5If").unpack_from
    for i in range(n):
        t_off, o_i, c_i, l_i, h_i, vol_f = unpack_rec(raw, i * 24)
        if o_i <= 0 or c_i <= 0:
            continue
        o = round(o_i / divisor, digits)
        c = round(c_i / divisor, digits)
        lo_raw = round(l_i / divisor, digits)
        hi_raw = round(h_i / divisor, digits)
        hi = max(o, c, lo_raw, hi_raw)
        lo = min(o, c, lo_raw, hi_raw)
        ts_ms = (day_epoch_sec + int(t_off)) * 1000
        candles.append(
            {
                "timestamp": ts_ms,
                "open": o,
                "high": hi,
                "low": lo,
                "close": c,
                "volume": round(max(0.0, float(vol_f)), 2),
                "spread": spread,
            }
        )
    return candles


def parse_yahoo_chart_json(
    data: Dict[str, Any], digits: int, spread: int
) -> List[Dict[str, Any]]:
    results = (data or {}).get("chart", {}).get("result")
    if not results or not isinstance(results, list):
        return []
    res0 = results[0] or {}
    timestamps = res0.get("timestamp") or []
    quotes = (res0.get("indicators") or {}).get("quote") or []
    if not timestamps or not quotes:
        return []
    q = quotes[0] or {}
    opens = q.get("open") or []
    highs = q.get("high") or []
    lows = q.get("low") or []
    closes = q.get("close") or []
    vols = q.get("volume") or []

    by_ts: Dict[int, Dict[str, Any]] = {}
    n = len(timestamps)
    for i in range(n):
        ts = timestamps[i]
        o = opens[i] if i < len(opens) else None
        h = highs[i] if i < len(highs) else None
        l = lows[i] if i < len(lows) else None
        c = closes[i] if i < len(closes) else None
        v = vols[i] if i < len(vols) else 0.0
        if ts is None or o is None or h is None or l is None or c is None:
            continue
        if o <= 0 or c <= 0 or h <= 0 or l <= 0:
            continue
        o_r = round(float(o), digits)
        c_r = round(float(c), digits)
        h_r = max(o_r, c_r, round(float(h), digits), round(float(l), digits))
        l_r = min(o_r, c_r, round(float(h), digits), round(float(l), digits))
        ts_ms = int(ts) * 1000
        by_ts[ts_ms] = {
            "timestamp": ts_ms,
            "open": o_r,
            "high": h_r,
            "low": l_r,
            "close": c_r,
            "volume": round(max(0.0, float(v or 0.0)), 2),
            "spread": spread,
        }
    return [by_ts[k] for k in sorted(by_ts.keys())]


YAHOO_HEADERS: Dict[str, str] = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json,*/*",
}


async def fetch_dukascopy_day(
    client: Any,
    sem: asyncio.Semaphore,
    base_url: str,
    instrument: Dict[str, Any],
    day: dt.date,
    is_cancelled: Optional[Callable[[], bool]] = None,
) -> Tuple[dt.date, List[Dict[str, Any]], str]:
    """Download and decode one day of Dukascopy 1-minute bars.

    Returns (day, bars, status). status is "ok", "cancelled" or "http_<code>"
    ("http_503" after exhausted retries). Shared by the chart import and the
    backtest import.
    """

    def cancelled() -> bool:
        return bool(is_cancelled and is_cancelled())

    if cancelled():
        return day, [], "cancelled"
    if day.weekday() == 5 and instrument["category"] != "Crypto":
        return day, [], "ok"
    m_zero = day.month - 1
    url = (
        f"{base_url}/{instrument['duka_code']}/{day.year}/{m_zero:02d}/{day.day:02d}"
        "/BID_candles_min_1.bi5"
    )
    day_epoch = int(
        dt.datetime(day.year, day.month, day.day, 0, 0, 0, tzinfo=dt.timezone.utc).timestamp()
    )
    async with sem:
        for attempt in range(3):
            if cancelled():
                return day, [], "cancelled"
            try:
                r = await client.get(url)
                if r.status_code == 200:
                    if not r.content:
                        return day, [], "ok"
                    bars = decode_bi5_m1_candles(
                        r.content,
                        day_epoch,
                        float(instrument["divisor"]),
                        int(instrument["digits"]),
                        int(instrument["spread"]),
                    )
                    return day, bars, "ok"
                if r.status_code == 404:
                    return day, [], "http_404"
                if r.status_code in (429, 503, 502, 504):
                    await asyncio.sleep(0.6 * (attempt + 1))
                    continue
                return day, [], f"http_{r.status_code}"
            except Exception:
                await asyncio.sleep(0.5 * (attempt + 1))
        return day, [], "http_503"


class DukascopyService:
    BASE_URL = "https://datafeed.dukascopy.com/datafeed"
    YAHOO_URL = "https://query2.finance.yahoo.com/v8/finance/chart"

    def __init__(self, cache_service: Any) -> None:
        self.cache = cache_service
        self._lock = threading.Lock()
        self._cancel_requested = False
        self._running = False
        self._state: Dict[str, Any] = {
            "running": False,
            "progress_pct": 0.0,
            "current_symbol": "",
            "completed_days": 0,
            "total_days": 0,
            "bars_imported": 0,
            "message": "Ready to import market data.",
            "error": None,
            "started_at_ms": 0,
            "finished_at_ms": 0,
        }

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            st = dict(self._state)
        win_proxy = detect_windows_proxy_hint()
        saved_proxy = self.cache.get_setting("dukascopy_proxy", "")
        local_hcc_map = discover_local_mt5_hcc_sources()
        st["feed_mode"] = self.cache.get_feed_mode()
        st["saved_proxy"] = saved_proxy
        st["windows_proxy_hint"] = win_proxy["proxy_server"]
        st["windows_proxy_enabled"] = win_proxy["enabled"]
        st["inventory"] = self.cache.get_dukascopy_inventory()
        st["local_hcc_symbols"] = {
            sym: {
                "server": entries[0]["server"],
                "raw_symbol": entries[0]["raw_symbol"],
                "years": entries[0]["years"],
                "size_mb": entries[0]["size_mb"],
            }
            for sym, entries in local_hcc_map.items()
            if entries
        }
        st["supported_symbols"] = [
            {
                "symbol": sym,
                "description": meta["description"],
                "category": meta["category"],
                "digits": meta["digits"],
                "has_local_hcc": sym in local_hcc_map,
            }
            for sym, meta in DUKASCOPY_INSTRUMENTS.items()
        ]
        return st

    def cancel_download(self) -> Dict[str, Any]:
        with self._lock:
            if self._running:
                self._cancel_requested = True
                self._state["message"] = "Cancelling import..."
                return {"cancelled": True, "message": "Cancellation requested."}
        return {"cancelled": False, "message": "No active import job."}

    def start_download(
        self,
        symbols: List[str],
        start_date_str: str,
        end_date_str: str,
        proxy_url: Optional[str] = None,
        auto_activate: bool = True,
        provider: str = "auto",
    ) -> Dict[str, Any]:
        with self._lock:
            if self._running:
                return {
                    "started": False,
                    "message": "An import job is already running.",
                }

        valid_symbols = [
            s.strip().upper()
            for s in symbols
            if s and s.strip().upper() in DUKASCOPY_INSTRUMENTS
        ]
        if not valid_symbols:
            return {"started": False, "message": "Please select at least one valid symbol."}

        try:
            start_dt = dt.date.fromisoformat(start_date_str.strip()[:10])
            end_dt = dt.date.fromisoformat(end_date_str.strip()[:10])
        except Exception:
            start_dt = dt.date(2024, 1, 1)
            end_dt = dt.date(2026, 12, 31)

        if end_dt < start_dt:
            start_dt, end_dt = end_dt, start_dt

        clean_proxy = (proxy_url or "").strip()
        self.cache.set_setting("dukascopy_proxy", clean_proxy)

        days_list: List[dt.date] = []
        cur = start_dt
        while cur <= end_dt:
            days_list.append(cur)
            cur += dt.timedelta(days=1)

        total_days = max(1, len(days_list) * len(valid_symbols))

        with self._lock:
            self._running = True
            self._cancel_requested = False
            self._state = {
                "running": True,
                "progress_pct": 2.0,
                "current_symbol": valid_symbols[0],
                "completed_days": 0,
                "total_days": total_days,
                "bars_imported": 0,
                "message": f"Starting import for {', '.join(valid_symbols)}...",
                "error": None,
                "started_at_ms": int(time.time() * 1000),
                "finished_at_ms": 0,
            }

        t = threading.Thread(
            target=self._run_worker_thread,
            args=(valid_symbols, days_list, clean_proxy, auto_activate, provider),
            daemon=True,
        )
        t.start()
        return {
            "started": True,
            "message": f"Importing clean historical data for {len(valid_symbols)} symbol(s)...",
        }

    def _run_worker_thread(
        self,
        symbols: List[str],
        days_list: List[dt.date],
        proxy_url: str,
        auto_activate: bool,
        provider: str,
    ) -> None:
        try:
            asyncio.run(
                self._download_async(symbols, days_list, proxy_url, auto_activate, provider)
            )
        except Exception as exc:
            logger.exception("Import worker failed: %s", exc)
            with self._lock:
                self._running = False
                self._state["running"] = False
                self._state["error"] = str(exc)
                self._state["message"] = f"Import failed: {exc}"
                self._state["finished_at_ms"] = int(time.time() * 1000)

    async def _import_symbol_from_local_hcc(
        self,
        sym: str,
        hcc_entry: Dict[str, Any],
        min_year: int,
        max_year: int,
    ) -> int:
        meta = DUKASCOPY_INSTRUMENTS[sym]
        digits = int(meta["digits"])
        spread = int(meta["spread"])
        server_name = hcc_entry["server"]
        raw_sym = hcc_entry["raw_symbol"]

        with self._lock:
            self._state["current_symbol"] = sym
            self._state["message"] = (
                f"[{sym}] Reading local MT5 .hcc cache ({server_name} / {raw_sym})..."
            )

        decoded = await asyncio.to_thread(
            decode_mt5_hcc_files_for_symbol,
            hcc_entry["files"],
            min_year,
            max_year,
            digits,
            spread,
        )
        if not decoded:
            return 0

        ts_ms, opens, highs, lows, closes, vols, spreads = decoded
        if not ts_ms:
            return 0

        # Wipe any old mock/mixed bars for this symbol first so 0 gaps ever occur!
        await asyncio.to_thread(self.cache.clear_cached_candles, sym)
        self.cache.upsert_symbol_metadata(
            {
                "symbol": sym,
                "description": f"{meta['description']} ({server_name})",
                "category": meta["category"],
                "digits": digits,
                "point": float(meta["point"]),
            }
        )

        with self._lock:
            self._state["message"] = (
                f"[{sym}] Saving {len(ts_ms):,} pure 1-minute candles to DuckDB..."
            )

        await asyncio.to_thread(
            self.cache.bulk_insert_numpy_candles,
            sym,
            "1m",
            ts_ms,
            opens,
            highs,
            lows,
            closes,
            vols,
            spreads,
        )

        with self._lock:
            self._state["message"] = (
                f"[{sym}] Building M5, M15, M30, H1, H4, D1 & W1 from {len(ts_ms):,} M1 candles..."
            )

        for target_tf in STANDARD_RESAMPLE_TFS:
            if self._cancel_requested:
                break
            await asyncio.to_thread(self.cache.resample_from_1m, sym, target_tf)

        return len(ts_ms)

    async def _download_via_yahoo_direct(
        self, symbols: List[str], auto_activate: bool, initial_bars: int = 0
    ) -> int:
        headers = dict(YAHOO_HEADERS)
        total_steps = max(1, len(symbols) * 7)
        done_steps = 0
        total_bars_saved = initial_bars
        now_sec = int(time.time())

        async with httpx.AsyncClient(
            headers=headers, timeout=httpx.Timeout(18.0, connect=10.0), follow_redirects=True
        ) as client:
            for sym in symbols:
                if self._cancel_requested:
                    break
                meta = DUKASCOPY_INSTRUMENTS[sym]
                ticker = meta["yahoo_ticker"]
                digits = int(meta["digits"])
                spread = int(meta["spread"])

                # Wipe old mock/polluted bars for this symbol BEFORE inserting!
                await asyncio.to_thread(self.cache.clear_cached_candles, sym)

                self.cache.upsert_symbol_metadata(
                    {
                        "symbol": sym,
                        "description": meta["description"],
                        "category": meta["category"],
                        "digits": digits,
                        "point": float(meta["point"]),
                    }
                )

                def bump(step_msg: str) -> None:
                    nonlocal done_steps
                    done_steps += 1
                    pct = min(98.0, round((done_steps / max(1, total_steps)) * 96.0, 1))
                    with self._lock:
                        self._state["current_symbol"] = sym
                        self._state["completed_days"] = done_steps
                        self._state["total_days"] = total_steps
                        self._state["bars_imported"] = total_bars_saved
                        self._state["progress_pct"] = pct
                        self._state["message"] = step_msg

                try:
                    r_d1 = await client.get(f"{self.YAHOO_URL}/{ticker}?interval=1d&range=10y")
                    if r_d1.status_code == 200:
                        bars_d1 = parse_yahoo_chart_json(r_d1.json(), digits, spread)
                        if bars_d1:
                            await asyncio.to_thread(self.cache.upsert_candles, sym, "1D", bars_d1)
                            await asyncio.to_thread(self.cache.resample_between_tfs, sym, "1D", "1W")
                            total_bars_saved += len(bars_d1)
                except Exception as exc:
                    logger.warning("Yahoo 1D fetch warning for %s: %s", sym, exc)
                bump(f"[{sym}] Loaded 10-year Daily & Weekly history...")

                try:
                    r_h1 = await client.get(f"{self.YAHOO_URL}/{ticker}?interval=60m&range=730d")
                    if r_h1.status_code == 200:
                        bars_h1 = parse_yahoo_chart_json(r_h1.json(), digits, spread)
                        if bars_h1:
                            await asyncio.to_thread(self.cache.upsert_candles, sym, "1h", bars_h1)
                            await asyncio.to_thread(self.cache.resample_between_tfs, sym, "1h", "4h")
                            total_bars_saved += len(bars_h1)
                except Exception as exc:
                    logger.warning("Yahoo 1h fetch warning for %s: %s", sym, exc)
                bump(f"[{sym}] Loaded 2-year H1 & H4 history...")

                try:
                    r_m5 = await client.get(f"{self.YAHOO_URL}/{ticker}?interval=5m&range=60d")
                    if r_m5.status_code == 200:
                        bars_m5 = parse_yahoo_chart_json(r_m5.json(), digits, spread)
                        if bars_m5:
                            await asyncio.to_thread(self.cache.upsert_candles, sym, "5m", bars_m5)
                            await asyncio.to_thread(self.cache.resample_between_tfs, sym, "5m", "15m")
                            await asyncio.to_thread(self.cache.resample_between_tfs, sym, "5m", "30m")
                            total_bars_saved += len(bars_m5)
                except Exception as exc:
                    logger.warning("Yahoo 5m fetch warning for %s: %s", sym, exc)
                bump(f"[{sym}] Loaded 60-day M5, M15 & M30 history...")

                m1_collected: Dict[int, Dict[str, Any]] = {}
                for w_idx in range(4):
                    if self._cancel_requested:
                        break
                    p2 = now_sec - w_idx * 7 * 86400
                    p1 = p2 - 7 * 86400
                    try:
                        url_m1 = (
                            f"{self.YAHOO_URL}/{ticker}"
                            f"?interval=1m&period1={p1}&period2={p2}"
                        )
                        r_m1 = await client.get(url_m1)
                        if r_m1.status_code == 200:
                            chunk_bars = parse_yahoo_chart_json(r_m1.json(), digits, spread)
                            for b in chunk_bars:
                                m1_collected[b["timestamp"]] = b
                    except Exception as exc:
                        logger.warning("Yahoo 1m window %d warning for %s: %s", w_idx, sym, exc)
                    bump(
                        f"[{sym}] Downloading 1-minute candles (week {w_idx + 1}/4, {len(m1_collected):,} M1 bars)..."
                    )

                if m1_collected:
                    sorted_m1 = [m1_collected[k] for k in sorted(m1_collected.keys())]
                    await asyncio.to_thread(self.cache.upsert_candles, sym, "1m", sorted_m1)
                    total_bars_saved += len(sorted_m1)

        return total_bars_saved

    async def _download_async(
        self,
        symbols: List[str],
        days_list: List[dt.date],
        proxy_url: str,
        auto_activate: bool,
        provider: str = "auto",
    ) -> None:
        # 1) In 'auto' or 'local_hcc' mode, use the user's 100% pure local MT5 .hcc files on disk first!
        local_hcc_map = discover_local_mt5_hcc_sources()
        min_year = min(d.year for d in days_list) if days_list else 2023
        max_year = max(max(d.year for d in days_list), 2026) if days_list else 2026
        # Always include at least 2024..2026 when reading local .hcc so chart has continuous up-to-date M1 bars
        min_year = min(min_year, 2024)

        total_bars = 0
        remaining_symbols: List[str] = []

        if provider in ("auto", "local_hcc"):
            for idx, sym in enumerate(symbols):
                if self._cancel_requested:
                    break
                entries = local_hcc_map.get(sym)
                if entries:
                    bars_cnt = await self._import_symbol_from_local_hcc(
                        sym, entries[0], min_year, max_year
                    )
                    if bars_cnt > 0:
                        total_bars += bars_cnt
                        pct = round(((idx + 1) / max(1, len(symbols))) * 95.0, 1)
                        with self._lock:
                            self._state["bars_imported"] = total_bars
                            self._state["progress_pct"] = pct
                            self._state["completed_days"] = idx + 1
                            self._state["total_days"] = len(symbols)
                        continue
                remaining_symbols.append(sym)

            if not remaining_symbols or provider == "local_hcc":
                with self._lock:
                    self._running = False
                    self._state["running"] = False
                    self._state["finished_at_ms"] = int(time.time() * 1000)
                    if total_bars > 0:
                        if auto_activate:
                            self.cache.set_feed_mode("dukascopy")
                        self._state["progress_pct"] = 100.0
                        self._state["error"] = None
                        self._state["message"] = (
                            f"Imported {total_bars:,} pure M1 candles (+ M5..W1 timeframes) "
                            f"directly from your local MT5 .hcc history cache!"
                        )
                    else:
                        err = f"No local MT5 .hcc history found on disk for {', '.join(symbols)}."
                        self._state["error"] = err
                        self._state["message"] = err
                return
        else:
            remaining_symbols = list(symbols)

        if provider == "direct":
            total_bars = await self._download_via_yahoo_direct(
                remaining_symbols, auto_activate, initial_bars=total_bars
            )
            with self._lock:
                self._running = False
                self._state["running"] = False
                self._state["finished_at_ms"] = int(time.time() * 1000)
                if total_bars > 0:
                    if auto_activate:
                        self.cache.set_feed_mode("dukascopy")
                    self._state["progress_pct"] = 100.0
                    self._state["error"] = None
                    self._state["message"] = f"Completed! Imported {total_bars:,} real candles into DuckDB."
            return

        # Dukascopy CDN check for remaining symbols
        headers = {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            ),
            "Accept": "*/*",
            "Referer": "https://freeserv.dukascopy.com/",
        }
        effective_proxy: Optional[str] = proxy_url or None
        if not effective_proxy:
            win_hint = detect_windows_proxy_hint()
            if win_hint["enabled"] and win_hint["proxy_server"]:
                effective_proxy = win_hint["proxy_server"]

        client_kwargs: Dict[str, Any] = {
            "headers": headers,
            "timeout": httpx.Timeout(12.0, connect=8.0),
            "follow_redirects": True,
            "limits": httpx.Limits(max_connections=12, max_keepalive_connections=8),
        }
        if effective_proxy:
            client_kwargs["proxy"] = effective_proxy

        duka_reachable = False
        duka_fail_reason = ""
        try:
            async with httpx.AsyncClient(**client_kwargs) as test_client:
                probe_url = f"{self.BASE_URL}/EURUSD/2024/10/15/BID_candles_min_1.bi5"
                probe_resp = await test_client.get(probe_url)
                if probe_resp.status_code == 200 and len(probe_resp.content) > 0:
                    duka_reachable = True
                else:
                    duka_fail_reason = f"HTTP {probe_resp.status_code}"
        except Exception as exc:
            duka_fail_reason = str(exc)

        if not duka_reachable:
            if provider == "auto":
                total_bars = await self._download_via_yahoo_direct(
                    remaining_symbols, auto_activate, initial_bars=total_bars
                )
                with self._lock:
                    self._running = False
                    self._state["running"] = False
                    self._state["finished_at_ms"] = int(time.time() * 1000)
                    if total_bars > 0:
                        if auto_activate:
                            self.cache.set_feed_mode("dukascopy")
                        self._state["progress_pct"] = 100.0
                        self._state["error"] = None
                        self._state["message"] = (
                            f"Completed! Imported {total_bars:,} real candles (Local MT5 .hcc + Direct Global)."
                        )
                return
            else:
                err_msg = (
                    f"Dukascopy Swiss CDN unreachable ({duka_fail_reason}). "
                    "Use 'Auto (Local MT5 .hcc + Direct)' or turn on VPN."
                )
                with self._lock:
                    self._running = False
                    self._state["running"] = False
                    self._state["error"] = err_msg
                    self._state["message"] = err_msg
                    self._state["finished_at_ms"] = int(time.time() * 1000)
                return

        sem = asyncio.Semaphore(8)
        completed_days = 0
        total_days = len(days_list) * len(remaining_symbols)

        async with httpx.AsyncClient(**client_kwargs) as client:
            for sym in remaining_symbols:
                if self._cancel_requested:
                    break
                await asyncio.to_thread(self.cache.clear_cached_candles, sym)
                meta = DUKASCOPY_INSTRUMENTS[sym]
                duka_code = meta["duka_code"]
                divisor = float(meta["divisor"])
                digits = int(meta["digits"])
                spread = int(meta["spread"])

                self.cache.upsert_symbol_metadata(
                    {
                        "symbol": sym,
                        "description": meta["description"],
                        "category": meta["category"],
                        "digits": digits,
                        "point": float(meta["point"]),
                    }
                )

                async def fetch_day(d: dt.date) -> Tuple[dt.date, List[Dict[str, Any]], str]:
                    return await fetch_dukascopy_day(
                        client,
                        sem,
                        self.BASE_URL,
                        meta,
                        d,
                        is_cancelled=lambda: self._cancel_requested,
                    )

                chunk_size = 45
                sym_bars = 0
                for idx in range(0, len(days_list), chunk_size):
                    if self._cancel_requested:
                        break
                    chunk_days = days_list[idx : idx + chunk_size]
                    results = await asyncio.gather(*(fetch_day(d) for d in chunk_days))
                    batch_candles: List[Dict[str, Any]] = []
                    for _d, bars, _code in results:
                        completed_days += 1
                        if bars:
                            batch_candles.extend(bars)
                    if batch_candles:
                        batch_candles.sort(key=lambda x: x["timestamp"])
                        await asyncio.to_thread(self.cache.upsert_candles, sym, "1m", batch_candles)
                        sym_bars += len(batch_candles)
                        total_bars += len(batch_candles)
                    pct = round((completed_days / max(1, total_days)) * 92.0, 1)
                    with self._lock:
                        self._state["completed_days"] = completed_days
                        self._state["bars_imported"] = total_bars
                        self._state["progress_pct"] = pct

                if sym_bars > 0 and not self._cancel_requested:
                    for target_tf in STANDARD_RESAMPLE_TFS:
                        await asyncio.to_thread(self.cache.resample_from_1m, sym, target_tf)

        with self._lock:
            self._running = False
            self._state["running"] = False
            self._state["finished_at_ms"] = int(time.time() * 1000)
            if total_bars > 0:
                if auto_activate:
                    self.cache.set_feed_mode("dukascopy")
                self._state["progress_pct"] = 100.0
                self._state["error"] = None
                self._state["message"] = f"Completed! Imported {total_bars:,} real 1m candles into DuckDB."
