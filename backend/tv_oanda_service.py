import asyncio
import json
import logging
import random
import re
import string
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import websockets

logger = logging.getLogger("tv_oanda_service")

TV_WS_URL = "wss://data.tradingview.com/socket.io/websocket"
TV_HEADERS = {
    "Origin": "https://www.tradingview.com",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
}

# Exact TradingView institutional feed mapping (OANDA for Forex/Metals/Indices, BINANCE for Crypto)
TV_SYMBOL_MAP: Dict[str, str] = {
    "XAUUSD": "OANDA:XAUUSD",
    "XAGUSD": "OANDA:XAGUSD",
    "EURUSD": "OANDA:EURUSD",
    "GBPUSD": "OANDA:GBPUSD",
    "USDJPY": "OANDA:USDJPY",
    "AUDUSD": "OANDA:AUDUSD",
    "USDCHF": "OANDA:USDCHF",
    "NZDUSD": "OANDA:NZDUSD",
    "USDCAD": "OANDA:USDCAD",
    "EURJPY": "OANDA:EURJPY",
    "GBPJPY": "OANDA:GBPJPY",
    "EURGBP": "OANDA:EURGBP",
    "EURCHF": "OANDA:EURCHF",
    "AUDJPY": "OANDA:AUDJPY",
    "GBPAUD": "OANDA:GBPAUD",
    "US30": "OANDA:US30USD",
    "NAS100": "OANDA:NAS100USD",
    "US100": "OANDA:NAS100USD",
    "SPX500": "OANDA:SPX500USD",
    "US500": "OANDA:SPX500USD",
    "BTCUSD": "BINANCE:BTCUSDT",
    "BTCUSDT": "BINANCE:BTCUSDT",
    "ETHUSD": "BINANCE:ETHUSDT",
    "ETHUSDT": "BINANCE:ETHUSDT",
    "SOLUSD": "BINANCE:SOLUSDT",
    "SOLUSDT": "BINANCE:SOLUSDT",
    "XRPUSD": "BINANCE:XRPUSDT",
    "BNBUSD": "BINANCE:BNBUSDT",
}

TV_TF_MAP: Dict[str, str] = {
    "1m": "1",
    "3m": "3",
    "5m": "5",
    "15m": "15",
    "30m": "30",
    "1h": "60",
    "2h": "120",
    "4h": "240",
    "1D": "1D",
    "1d": "1D",
    "1W": "1W",
    "1w": "1W",
    "1M": "1M",
}

SYMBOL_DIGITS: Dict[str, int] = {
    "XAUUSD": 2,
    "XAGUSD": 3,
    "USDJPY": 3,
    "EURJPY": 3,
    "GBPJPY": 3,
    "AUDJPY": 3,
    "BTCUSD": 2,
    "BTCUSDT": 2,
    "ETHUSD": 2,
    "ETHUSDT": 2,
    "US30": 1,
    "NAS100": 1,
    "SPX500": 1,
}


def resolve_tv_symbol(symbol: str) -> Optional[str]:
    clean = re.sub(r"[^A-Za-z0-9]", "", str(symbol or "").upper())
    if clean in TV_SYMBOL_MAP:
        return TV_SYMBOL_MAP[clean]
    # Strip common broker suffixes like XAUUSDm, XAUUSDc, XAUUSD.pro
    for base in TV_SYMBOL_MAP:
        if clean.startswith(base):
            return TV_SYMBOL_MAP[base]
    return None


def resolve_tv_tf(tf: str) -> Optional[str]:
    return TV_TF_MAP.get(tf) or TV_TF_MAP.get(tf.lower())


def _pack(method: str, params: List[Any]) -> str:
    payload = json.dumps({"m": method, "p": params}, separators=(",", ":"))
    return f"~m~{len(payload)}~m~{payload}"


def _extract_packets(raw: str) -> List[str]:
    packets: List[str] = []
    idx = 0
    n = len(raw)
    while idx < n:
        if not raw.startswith("~m~", idx):
            break
        second = raw.find("~m~", idx + 3)
        if second == -1:
            break
        try:
            length = int(raw[idx + 3 : second])
        except ValueError:
            break
        start = second + 3
        end = start + length
        packets.append(raw[start:end])
        idx = end
    return packets


def _bar_to_candle(v: List[Any], digits: int) -> Optional[Dict[str, Any]]:
    if not isinstance(v, list) or len(v) < 5:
        return None
    ts_sec = float(v[0])
    if ts_sec <= 0:
        return None
    o = round(float(v[1]), digits)
    h = round(float(v[2]), digits)
    l = round(float(v[3]), digits)
    c = round(float(v[4]), digits)
    vol = round(float(v[5]), 2) if len(v) > 5 and v[5] is not None else 0.0
    return {
        "timestamp": int(ts_sec * 1000),
        "open": o,
        "high": max(o, h, l, c),
        "low": min(o, h, l, c),
        "close": c,
        "volume": vol,
        "spread": 0,
    }


async def _fetch_tv_candles_async(
    tv_symbol: str,
    tv_tf: str,
    n_bars: int = 5000,
    digits: int = 5,
    timeout: float = 12.0,
) -> List[Dict[str, Any]]:
    cs = "cs_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=12))
    candles_by_ts: Dict[int, Dict[str, Any]] = {}
    async with websockets.connect(
        TV_WS_URL,
        additional_headers=TV_HEADERS,
        open_timeout=8,
        max_size=None,
    ) as ws:
        await ws.send(_pack("set_auth_token", ["unauthorized_user_token"]))
        await ws.send(_pack("chart_create_session", [cs, ""]))
        await ws.send(
            _pack(
                "resolve_symbol",
                [
                    cs,
                    "sds_sym_1",
                    f'={{"symbol":"{tv_symbol}","adjustment":"splits","session":"regular"}}',
                ],
            )
        )
        await ws.send(_pack("create_series", [cs, "sds_1", "s1", "sds_sym_1", tv_tf, int(n_bars), ""]))

        deadline = time.monotonic() + timeout
        got_series = False
        while time.monotonic() < deadline:
            remaining = max(0.5, deadline - time.monotonic())
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
            except asyncio.TimeoutError:
                break
            for pkt in _extract_packets(raw):
                if pkt.startswith("~h~"):
                    await ws.send(f"~m~{len(pkt)}~m~{pkt}")
                    continue
                if not pkt.startswith("{"):
                    continue
                try:
                    obj = json.loads(pkt)
                except Exception:
                    continue
                m = obj.get("m")
                p = obj.get("p") or []
                if m in ("timescale_update", "du") and len(p) >= 2 and isinstance(p[1], dict):
                    s_list = p[1].get("sds_1", {}).get("s", [])
                    for item in s_list:
                        c = _bar_to_candle(item.get("v"), digits)
                        if c is not None:
                            candles_by_ts[c["timestamp"]] = c
                    if candles_by_ts:
                        got_series = True
                elif m == "series_completed":
                    got_series = True
                    break
                elif m == "symbol_error":
                    logger.warning("[TV/OANDA] symbol_error for %s: %s", tv_symbol, p)
                    return []
            if got_series and candles_by_ts:
                break

    return [candles_by_ts[k] for k in sorted(candles_by_ts.keys())]


def fetch_tv_candles_sync(
    symbol: str,
    tf: str,
    n_bars: int = 5000,
    timeout: float = 12.0,
) -> List[Dict[str, Any]]:
    tv_sym = resolve_tv_symbol(symbol)
    tv_tf = resolve_tv_tf(tf)
    if not tv_sym or not tv_tf:
        return []
    digits = SYMBOL_DIGITS.get(symbol.upper(), 5)
    try:
        return asyncio.run(_fetch_tv_candles_async(tv_sym, tv_tf, n_bars=n_bars, digits=digits, timeout=timeout))
    except Exception as exc:
        logger.warning("[TV/OANDA] fetch failed for %s (%s): %s", symbol, tf, exc)
        return []


class OandaLiveStreamService:
    """
    Persistent background WebSocket client to TradingView (OANDA / BINANCE feeds)
    that maintains real-time live ticks and live forming candles for active chart
    subscriptions without requiring VPN, login, or MetaQuotes-Demo.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._desired: Tuple[str, str] = ("XAUUSD", "15m")
        self._latest_candles: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self._latest_ticks: Dict[str, Dict[str, Any]] = {}
        self._started = False
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._resub_flag = False

    def ensure_started(self) -> None:
        with self._lock:
            if self._started:
                return
            self._started = True
            self._thread = threading.Thread(
                target=self._run_thread,
                name="oanda-tv-live-stream",
                daemon=True,
            )
            self._thread.start()

    def set_active_subscription(self, symbol: str, tf: str) -> None:
        self.ensure_started()
        if not resolve_tv_symbol(symbol) or not resolve_tv_tf(tf):
            return
        with self._lock:
            new_pair = (symbol, tf)
            if self._desired != new_pair:
                self._desired = new_pair
                self._resub_flag = True

    def get_live_payload(self, symbol: str, tf: str) -> Optional[Dict[str, Any]]:
        self.set_active_subscription(symbol, tf)
        with self._lock:
            candle = self._latest_candles.get((symbol, tf))
            tick = self._latest_ticks.get(symbol)
        if not candle or not tick:
            return None
        return {
            "type": "realtime_update",
            "symbol": symbol,
            "tf": tf,
            "bid": tick["bid"],
            "ask": tick["ask"],
            "spread_points": tick["spread"],
            "server_time_ms": tick["time_msc"],
            "candle": dict(candle),
            "source": "OANDA",
        }

    def get_tick_snapshot(self, symbol: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            tick = self._latest_ticks.get(symbol)
        if not tick:
            return None
        digits = SYMBOL_DIGITS.get(symbol.upper(), 5)
        point = 10 ** (-digits)
        return {
            "symbol": symbol,
            "bid": tick["bid"],
            "ask": tick["ask"],
            "spread_points": tick["spread"],
            "digits": digits,
            "point": point,
            "change_pct": tick.get("change_pct", 0.0),
            "server_time_ms": tick["time_msc"],
        }

    def _run_thread(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        while not self._stop_event.is_set():
            try:
                loop.run_until_complete(self._stream_loop())
            except Exception as exc:
                logger.debug("[TV/OANDA Live] reconnecting after error: %s", exc)
                time.sleep(2.0)

    async def _stream_loop(self) -> None:
        with self._lock:
            sym, tf = self._desired
            self._resub_flag = False

        tv_sym = resolve_tv_symbol(sym)
        tv_tf = resolve_tv_tf(tf)
        if not tv_sym or not tv_tf:
            await asyncio.sleep(1.0)
            return

        digits = SYMBOL_DIGITS.get(sym.upper(), 5)
        point = 10 ** (-digits)
        cs = "cs_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=12))

        async with websockets.connect(
            TV_WS_URL,
            additional_headers=TV_HEADERS,
            open_timeout=8,
            ping_interval=20,
            max_size=None,
        ) as ws:
            await ws.send(_pack("set_auth_token", ["unauthorized_user_token"]))
            await ws.send(_pack("chart_create_session", [cs, ""]))
            await ws.send(
                _pack(
                    "resolve_symbol",
                    [
                        cs,
                        "sds_sym_1",
                        f'={{"symbol":"{tv_sym}","adjustment":"splits","session":"regular"}}',
                    ],
                )
            )
            await ws.send(_pack("create_series", [cs, "sds_1", "s1", "sds_sym_1", tv_tf, 5, ""]))
            logger.info("[TV/OANDA Live] Subscribed to %s (%s)", tv_sym, tv_tf)

            prev_close: Optional[float] = None
            while not self._stop_event.is_set():
                with self._lock:
                    if self._resub_flag:
                        return
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=1.5)
                except asyncio.TimeoutError:
                    continue

                for pkt in _extract_packets(raw):
                    if pkt.startswith("~h~"):
                        await ws.send(f"~m~{len(pkt)}~m~{pkt}")
                        continue
                    if not pkt.startswith("{"):
                        continue
                    try:
                        obj = json.loads(pkt)
                    except Exception:
                        continue
                    m = obj.get("m")
                    p = obj.get("p") or []
                    if m in ("timescale_update", "du") and len(p) >= 2 and isinstance(p[1], dict):
                        s_list = p[1].get("sds_1", {}).get("s", [])
                        if not s_list:
                            continue
                        if len(s_list) >= 2:
                            pc = _bar_to_candle(s_list[-2].get("v"), digits)
                            if pc:
                                prev_close = pc["close"]
                        latest = _bar_to_candle(s_list[-1].get("v"), digits)
                        if latest:
                            bid = latest["close"]
                            spread_pts = 15 if sym.upper() == "XAUUSD" else 8
                            ask = round(bid + spread_pts * point, digits)
                            chg = 0.0
                            if prev_close and prev_close > 0:
                                chg = round(((bid - prev_close) / prev_close) * 100.0, 2)
                            with self._lock:
                                self._latest_candles[(sym, tf)] = latest
                                self._latest_ticks[sym] = {
                                    "bid": bid,
                                    "ask": ask,
                                    "spread": spread_pts,
                                    "time_msc": int(time.time() * 1000),
                                    "change_pct": chg,
                                }


oanda_live_service = OandaLiveStreamService()
