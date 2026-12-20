from datetime import datetime, timezone
import json
import logging
import os
import threading
import time
from typing import Any, Dict, List, Optional, Set, Tuple

import duckdb

from models import DrawingModel, PriceAlertModel
from mt5_service import mt5_service, normalize_tf_code, parse_tf_seconds
from htf_boundary import ny_bucket_start_ms
from tv_oanda_service import fetch_tv_candles_sync, resolve_tv_symbol

logger = logging.getLogger("cache_service")

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
DB_PATH = os.path.join(DATA_DIR, "market_cache.duckdb")


class CacheService:
    def __init__(self, db_path: str = DB_PATH) -> None:
        os.makedirs(os.path.dirname(db_path), exist_ok=True)
        self._lock = threading.Lock()
        self.db_path = db_path
        self._healed_gaps: Set[Tuple[str, str, int, int]] = set()
        self.conn = duckdb.connect(self.db_path)
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS ohlcv_candles (
                    symbol VARCHAR NOT NULL,
                    timeframe VARCHAR NOT NULL,
                    timestamp BIGINT NOT NULL,
                    open DOUBLE NOT NULL,
                    high DOUBLE NOT NULL,
                    low DOUBLE NOT NULL,
                    close DOUBLE NOT NULL,
                    volume DOUBLE NOT NULL,
                    spread INTEGER DEFAULT 0,
                    PRIMARY KEY (symbol, timeframe, timestamp)
                );
                """
            )
            self.conn.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_ohlcv_lookup
                ON ohlcv_candles (symbol, timeframe, timestamp);
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS symbol_metadata (
                    symbol VARCHAR PRIMARY KEY,
                    description VARCHAR,
                    category VARCHAR,
                    digits INTEGER NOT NULL,
                    point DOUBLE NOT NULL,
                    updated_at BIGINT NOT NULL
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS chart_drawings (
                    id VARCHAR PRIMARY KEY,
                    symbol VARCHAR NOT NULL,
                    timeframe VARCHAR NOT NULL,
                    name VARCHAR NOT NULL,
                    points_json VARCHAR NOT NULL,
                    styles_json VARCHAR NOT NULL,
                    extend_data_json VARCHAR DEFAULT '{}',
                    locked BOOLEAN DEFAULT FALSE,
                    visible BOOLEAN DEFAULT TRUE,
                    sort_order INTEGER DEFAULT 0,
                    created_at BIGINT DEFAULT 0,
                    updated_at BIGINT NOT NULL
                );
                """
            )
            # Idempotent schema migrations for existing DuckDB files (preserve Z-order across edits/hides)
            self.conn.execute(
                "ALTER TABLE chart_drawings ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0;"
            )
            self.conn.execute(
                "ALTER TABLE chart_drawings ADD COLUMN IF NOT EXISTS created_at BIGINT DEFAULT 0;"
            )
            self.conn.execute(
                """
                WITH ranked AS (
                    SELECT id,
                           ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY updated_at ASC, id ASC) AS rn,
                           updated_at
                    FROM chart_drawings
                    WHERE sort_order IS NULL OR sort_order = 0
                )
                UPDATE chart_drawings
                SET sort_order = ranked.rn,
                    created_at = CASE
                        WHEN chart_drawings.created_at IS NULL OR chart_drawings.created_at = 0
                        THEN ranked.updated_at
                        ELSE chart_drawings.created_at
                    END
                FROM ranked
                WHERE chart_drawings.id = ranked.id;
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS price_alerts (
                    id VARCHAR PRIMARY KEY,
                    symbol VARCHAR NOT NULL,
                    price DOUBLE NOT NULL,
                    condition VARCHAR NOT NULL DEFAULT 'CROSSING',
                    note VARCHAR DEFAULT '',
                    active BOOLEAN DEFAULT TRUE,
                    triggered BOOLEAN DEFAULT FALSE,
                    created_at BIGINT NOT NULL
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS economic_events (
                    id VARCHAR PRIMARY KEY,
                    title VARCHAR NOT NULL,
                    country VARCHAR NOT NULL,
                    impact VARCHAR NOT NULL,
                    category VARCHAR DEFAULT 'calendar',
                    event_time_ms BIGINT NOT NULL,
                    actual VARCHAR DEFAULT '',
                    forecast VARCHAR DEFAULT '',
                    previous VARCHAR DEFAULT '',
                    source VARCHAR DEFAULT '',
                    url VARCHAR DEFAULT '',
                    fetched_at BIGINT NOT NULL
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS saved_mt5_accounts (
                    login BIGINT PRIMARY KEY,
                    password VARCHAR NOT NULL,
                    server VARCHAR NOT NULL,
                    account_name VARCHAR DEFAULT '',
                    company VARCHAR DEFAULT '',
                    currency VARCHAR DEFAULT 'USD',
                    is_last_active BOOLEAN DEFAULT FALSE,
                    updated_at BIGINT NOT NULL
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS custom_broker_servers (
                    server_name VARCHAR PRIMARY KEY,
                    broker_name VARCHAR NOT NULL,
                    created_at BIGINT NOT NULL
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS backtest_sessions (
                    session_id VARCHAR PRIMARY KEY,
                    name VARCHAR NOT NULL,
                    symbol VARCHAR NOT NULL,
                    timeframe VARCHAR NOT NULL,
                    starting_balance DOUBLE NOT NULL,
                    final_balance DOUBLE NOT NULL,
                    notes VARCHAR DEFAULT '',
                    metrics_json VARCHAR DEFAULT '{}',
                    updated_at BIGINT NOT NULL
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS backtest_trades (
                    id VARCHAR PRIMARY KEY,
                    session_id VARCHAR NOT NULL,
                    symbol VARCHAR NOT NULL,
                    timeframe VARCHAR NOT NULL,
                    side VARCHAR NOT NULL,
                    order_type VARCHAR NOT NULL,
                    volume DOUBLE NOT NULL,
                    risk_pct DOUBLE DEFAULT 1.0,
                    risk_amount DOUBLE DEFAULT 100.0,
                    planned_rr DOUBLE DEFAULT 0.0,
                    entry_price DOUBLE NOT NULL,
                    sl DOUBLE DEFAULT 0.0,
                    tp DOUBLE DEFAULT 0.0,
                    exit_price DOUBLE,
                    status VARCHAR NOT NULL,
                    setup_time_ms BIGINT NOT NULL,
                    open_time_ms BIGINT,
                    close_time_ms BIGINT,
                    trading_session VARCHAR DEFAULT 'LONDON',
                    pnl_money DOUBLE DEFAULT 0.0,
                    pnl_pips DOUBLE DEFAULT 0.0,
                    realized_r DOUBLE DEFAULT 0.0,
                    mfe_pips DOUBLE DEFAULT 0.0,
                    mae_pips DOUBLE DEFAULT 0.0,
                    bars_held INTEGER DEFAULT 0,
                    strategy_tag VARCHAR DEFAULT '',
                    confluences_json VARCHAR DEFAULT '[]',
                    notes VARCHAR DEFAULT ''
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS trade_journal_meta (
                    trade_key VARCHAR PRIMARY KEY,
                    account_login BIGINT NOT NULL,
                    position_id BIGINT NOT NULL,
                    symbol VARCHAR NOT NULL,
                    setup_tag VARCHAR DEFAULT '',
                    mistake_tag VARCHAR DEFAULT '',
                    emotion VARCHAR DEFAULT 'Calm',
                    rating INTEGER DEFAULT 0,
                    notes VARCHAR DEFAULT '',
                    updated_at BIGINT NOT NULL
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS daily_journal_notes (
                    day_key VARCHAR PRIMARY KEY,
                    account_login BIGINT NOT NULL,
                    date_str VARCHAR NOT NULL,
                    mood VARCHAR DEFAULT 'Neutral',
                    summary_note VARCHAR DEFAULT '',
                    updated_at BIGINT NOT NULL
                );
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS app_settings (
                    key VARCHAR PRIMARY KEY,
                    value VARCHAR NOT NULL
                );
                """
            )

        # Clean any polluted future mock candles if MT5 is connected
        self._cleanup_future_mock_candles()

    def get_setting(self, key: str, default: str = "") -> str:
        with self._lock:
            row = self.conn.execute(
                "SELECT value FROM app_settings WHERE key = ?", (key,)
            ).fetchone()
            return str(row[0]) if row and row[0] is not None else default

    def set_setting(self, key: str, value: str) -> None:
        with self._lock:
            self.conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)",
                (key, str(value)),
            )

    def get_feed_mode(self) -> str:
        mode = self.get_setting("feed_mode", "oanda")
        return mode if mode in ("oanda", "auto", "dukascopy", "mock") else "oanda"

    def set_feed_mode(self, mode: str) -> str:
        clean = mode if mode in ("oanda", "auto", "dukascopy", "mock") else "oanda"
        self.set_setting("feed_mode", clean)
        return clean

    def has_cached_symbol_data(self, symbol: str) -> bool:
        with self._lock:
            row = self.conn.execute(
                "SELECT 1 FROM ohlcv_candles WHERE symbol = ? LIMIT 1", (symbol,)
            ).fetchone()
            return row is not None

    @staticmethod
    def _aggregate_ny_close_rows(
        rows: List[Any], t_tf: str, t_sec: int
    ) -> List[Dict[str, Any]]:
        """Aggregate (timestamp, o, h, l, c, v, s) rows into NY-close target buckets (>= 4h)."""
        buckets: Dict[int, List[Any]] = {}
        for r in rows:
            bts = ny_bucket_start_ms(int(r[0]), int(t_sec))
            b = buckets.get(bts)
            if b is None:
                buckets[bts] = [int(r[0]), float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5]), int(r[6])]
            else:
                if float(r[2]) > b[2]:
                    b[2] = float(r[2])
                if float(r[3]) < b[3]:
                    b[3] = float(r[3])
                b[4] = float(r[4])
                b[5] = float(b[5]) + float(r[5])
                b[6] = int(r[6])
        return [
            {
                "timestamp": k,
                "open": v[1],
                "high": v[2],
                "low": v[3],
                "close": v[4],
                "volume": round(v[5], 2),
                "spread": int(v[6]),
            }
            for k, v in sorted(buckets.items())
        ]

    def _insert_bucket_rows(self, symbol: str, t_tf: str, rows: List[Dict[str, Any]]) -> None:
        # callers must already hold self._lock
        self.conn.executemany(
                """
                INSERT OR REPLACE INTO ohlcv_candles
                    (symbol, timeframe, timestamp, open, high, low, close, volume, spread)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        symbol,
                        t_tf,
                        int(r["timestamp"]),
                        float(r["open"]),
                        float(r["high"]),
                        float(r["low"]),
                        float(r["close"]),
                        float(r["volume"]),
                        int(r["spread"]),
                    )
                    for r in rows
                ],
            )

    def resample_between_tfs(self, symbol: str, src_tf: str, target_tf: str) -> int:
        s_tf = normalize_tf_code(src_tf) or src_tf
        t_tf = normalize_tf_code(target_tf) or target_tf
        s_sec = parse_tf_seconds(s_tf)
        t_sec = parse_tf_seconds(t_tf)
        if not s_sec or not t_sec or t_sec <= s_sec:
            return 0
        if t_sec >= 14400:
            # H4/D1/W1 follow the NY-close session rule (17:00 New York, US DST aware)
            with self._lock:
                rows = self.conn.execute(
                    """
                    SELECT timestamp, open, high, low, close, volume, spread
                    FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ?
                    ORDER BY timestamp
                    """,
                    (symbol, s_tf),
                ).fetchall()
                aggregated = self._aggregate_ny_close_rows(rows, t_tf, t_sec)
                self.conn.execute(
                    "DELETE FROM ohlcv_candles WHERE symbol = ? AND timeframe = ?",
                    (symbol, t_tf),
                )
                self._insert_bucket_rows(symbol, t_tf, aggregated)
                cnt_row = self.conn.execute(
                    "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = ? AND timeframe = ?",
                    (symbol, t_tf),
                ).fetchone()
                return int(cnt_row[0]) if cnt_row else 0
        bucket_ms = int(t_sec) * 1000
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO ohlcv_candles
                    (symbol, timeframe, timestamp, open, high, low, close, volume, spread)
                SELECT
                    symbol,
                    ? AS timeframe,
                    (timestamp // ?) * ? AS bucket_ts,
                    arg_min(open, timestamp) AS open,
                    MAX(high) AS high,
                    MIN(low) AS low,
                    arg_max(close, timestamp) AS close,
                    ROUND(SUM(volume), 2) AS volume,
                    CAST(ROUND(AVG(spread)) AS INTEGER) AS spread
                FROM ohlcv_candles
                WHERE symbol = ? AND timeframe = ?
                GROUP BY symbol, bucket_ts
                """,
                (t_tf, bucket_ms, bucket_ms, symbol, s_tf),
            )
            cnt_row = self.conn.execute(
                "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = ? AND timeframe = ?",
                (symbol, t_tf),
            ).fetchone()
            return int(cnt_row[0]) if cnt_row else 0

    def resample_from_1m(self, symbol: str, target_tf: str) -> int:
        return self.resample_between_tfs(symbol, "1m", target_tf)

    def delete_candles_in_window(
        self, symbol: str, tf: str, from_ms: int, to_ms: int
    ) -> None:
        norm_tf = normalize_tf_code(tf) or tf
        with self._lock:
            self.conn.execute(
                """
                DELETE FROM ohlcv_candles
                WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp < ?
                """,
                (symbol, norm_tf, int(from_ms), int(to_ms)),
            )

    def rebuild_window_from_1m(
        self, symbol: str, from_ms: int, to_ms: int, target_tfs: List[str]
    ) -> Dict[str, int]:
        out: Dict[str, int] = {}
        start_ms = int(from_ms)
        end_ms = int(to_ms)
        for tf in target_tfs:
            t_tf = normalize_tf_code(tf) or tf
            t_sec = parse_tf_seconds(t_tf)
            if not t_sec or t_sec <= 60 or end_ms <= start_ms:
                out[tf] = 0
                continue
            tf_ms = int(t_sec) * 1000
            from_aligned = (start_ms // tf_ms) * tf_ms
            to_aligned = ((end_ms + tf_ms - 1) // tf_ms) * tf_ms
            with self._lock:
                self.conn.execute(
                    """
                    DELETE FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp < ?
                    """,
                    (symbol, t_tf, from_aligned, to_aligned),
                )
                self.conn.execute(
                    """
                    INSERT OR REPLACE INTO ohlcv_candles
                        (symbol, timeframe, timestamp, open, high, low, close, volume, spread)
                    SELECT
                        symbol,
                        ? AS timeframe,
                        (timestamp // ?) * ? AS bucket_ts,
                        arg_min(open, timestamp) AS open,
                        MAX(high) AS high,
                        MIN(low) AS low,
                        arg_max(close, timestamp) AS close,
                        ROUND(SUM(volume), 2) AS volume,
                        CAST(ROUND(AVG(spread)) AS INTEGER) AS spread
                    FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = '1m' AND timestamp >= ? AND timestamp < ?
                    GROUP BY symbol, bucket_ts
                    """,
                    (t_tf, tf_ms, tf_ms, symbol, from_aligned, to_aligned),
                )
                cnt_row = self.conn.execute(
                    """
                    SELECT COUNT(*) FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp < ?
                    """,
                    (symbol, t_tf, from_aligned, to_aligned),
                ).fetchone()
                out[tf] = int(cnt_row[0]) if cnt_row else 0
        return out

    def get_dukascopy_inventory(self) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT
                    symbol,
                    SUM(CASE WHEN timeframe = '1m' THEN 1 ELSE 0 END) AS m1_bars,
                    COUNT(*) AS total_bars,
                    MIN(timestamp) AS min_ts,
                    MAX(timestamp) AS max_ts
                FROM ohlcv_candles
                GROUP BY symbol
                ORDER BY total_bars DESC, symbol ASC
                """
            ).fetchall()
        out: List[Dict[str, Any]] = []
        for r in rows:
            out.append(
                {
                    "symbol": str(r[0]),
                    "m1_bars": int(r[1] or 0),
                    "total_bars": int(r[2] or 0),
                    "min_ts": int(r[3]) if r[3] is not None else None,
                    "max_ts": int(r[4]) if r[4] is not None else None,
                }
            )
        return out

    def clear_cached_candles(self, symbol: Optional[str] = None) -> int:
        with self._lock:
            if symbol:
                cnt_row = self.conn.execute(
                    "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = ?", (symbol,)
                ).fetchone()
                self.conn.execute("DELETE FROM ohlcv_candles WHERE symbol = ?", (symbol,))
            else:
                cnt_row = self.conn.execute("SELECT COUNT(*) FROM ohlcv_candles").fetchone()
                self.conn.execute("DELETE FROM ohlcv_candles")
            return int(cnt_row[0]) if cnt_row else 0

    def bulk_insert_numpy_candles(
        self,
        symbol: str,
        tf: str,
        ts_ms_list: List[int],
        o_list: List[float],
        h_list: List[float],
        l_list: List[float],
        c_list: List[float],
        v_list: List[float],
        s_list: List[int],
    ) -> None:
        if not ts_ms_list:
            return
        chunk = 120000
        n = len(ts_ms_list)
        with self._lock:
            for i in range(0, n, chunk):
                j = min(n, i + chunk)
                self.conn.execute(
                    """
                    INSERT OR REPLACE INTO ohlcv_candles
                        (symbol, timeframe, timestamp, open, high, low, close, volume, spread)
                    SELECT ?, ?,
                        unnest(?::BIGINT[]),
                        unnest(?::DOUBLE[]),
                        unnest(?::DOUBLE[]),
                        unnest(?::DOUBLE[]),
                        unnest(?::DOUBLE[]),
                        unnest(?::DOUBLE[]),
                        unnest(?::INTEGER[])
                    """,
                    (
                        symbol,
                        tf,
                        ts_ms_list[i:j],
                        o_list[i:j],
                        h_list[i:j],
                        l_list[i:j],
                        c_list[i:j],
                        v_list[i:j],
                        s_list[i:j],
                    ),
                )

    def get_cached_tick_snapshot(self, symbol: str) -> Optional[Dict[str, Any]]:
        spec = mt5_service.get_symbol_spec(symbol)
        digits = int(spec.get("digits", 5))
        point = float(spec.get("point", 0.00001))
        with self._lock:
            last_row = self.conn.execute(
                """
                SELECT timestamp, close, spread
                FROM ohlcv_candles
                WHERE symbol = ? AND timeframe = '1m'
                ORDER BY timestamp DESC
                LIMIT 1
                """,
                (symbol,),
            ).fetchone()
            if not last_row:
                last_row = self.conn.execute(
                    """
                    SELECT timestamp, close, spread
                    FROM ohlcv_candles
                    WHERE symbol = ?
                    ORDER BY timestamp DESC
                    LIMIT 1
                    """,
                    (symbol,),
                ).fetchone()
            if not last_row:
                return None
            d1_rows = self.conn.execute(
                """
                SELECT close FROM ohlcv_candles
                WHERE symbol = ? AND timeframe = '1D'
                ORDER BY timestamp DESC
                LIMIT 2
                """,
                (symbol,),
            ).fetchall()

        ts_ms = int(last_row[0])
        bid = round(float(last_row[1]), digits)
        spread_pts = int(last_row[2] or 10)
        ask = round(bid + spread_pts * point, digits)
        prev_close = float(d1_rows[1][0]) if len(d1_rows) >= 2 else (float(d1_rows[0][0]) if d1_rows else bid)
        chg_pct = round(((bid - prev_close) / prev_close) * 100.0, 2) if prev_close > 0 else 0.0
        return {
            "symbol": symbol,
            "bid": bid,
            "ask": ask,
            "spread_points": spread_pts,
            "digits": digits,
            "point": point,
            "change_pct": chg_pct,
            "server_time_ms": ts_ms,
        }

    def get_cached_live_payload(self, symbol: str, tf: str) -> Optional[Dict[str, Any]]:
        norm_tf = normalize_tf_code(tf) or tf
        spec = mt5_service.get_symbol_spec(symbol)
        digits = int(spec.get("digits", 5))
        point = float(spec.get("point", 0.00001))
        with self._lock:
            row = self.conn.execute(
                """
                SELECT timestamp, open, high, low, close, volume, spread
                FROM ohlcv_candles
                WHERE symbol = ? AND timeframe = ?
                ORDER BY timestamp DESC
                LIMIT 1
                """,
                (symbol, norm_tf),
            ).fetchone()
        if not row:
            return None
        bid = round(float(row[4]), digits)
        spread_pts = int(row[6] or 10)
        ask = round(bid + spread_pts * point, digits)
        return {
            "type": "tick",
            "symbol": symbol,
            "tf": norm_tf,
            "bid": bid,
            "ask": ask,
            "spread": spread_pts,
            "timestamp": int(row[0]),
            "candle": {
                "timestamp": int(row[0]),
                "open": float(row[1]),
                "high": float(row[2]),
                "low": float(row[3]),
                "close": float(row[4]),
                "volume": float(row[5]),
                "spread": spread_pts,
            },
        }

    def _cleanup_future_mock_candles(self) -> None:
        if not mt5_service.connected:
            return
        latest_broker_ts = mt5_service.get_latest_broker_timestamp_ms()
        if latest_broker_ts is None:
            return
        cutoff = latest_broker_ts + 86400_000
        with self._lock:
            row = self.conn.execute(
                "SELECT COUNT(*) FROM ohlcv_candles WHERE timestamp > ?", (cutoff,)
            ).fetchone()
            polluted = int(row[0]) if row else 0
            if polluted > 0:
                self.conn.execute("DELETE FROM ohlcv_candles WHERE timestamp > ?", (cutoff,))
                logger.info(
                    "Cleaned %d future/mock candles (> %d) from DuckDB cache.",
                    polluted,
                    cutoff,
                )

    def close(self) -> None:
        with self._lock:
            try:
                self.conn.close()
            except Exception:
                pass

    def get_total_cached_candles(self) -> int:
        with self._lock:
            row = self.conn.execute("SELECT COUNT(*) FROM ohlcv_candles").fetchone()
            return int(row[0]) if row else 0

    def get_cached_counts_by_symbol(self) -> Dict[str, int]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT symbol, COUNT(*) FROM ohlcv_candles GROUP BY symbol"
            ).fetchall()
            return {r[0]: int(r[1]) for r in rows}

    def upsert_candles(self, symbol: str, tf: str, candles: List[Dict[str, Any]]) -> None:
        if not candles:
            return
        ts_list = [int(c["timestamp"]) for c in candles]
        o_list = [float(c["open"]) for c in candles]
        h_list = [float(c["high"]) for c in candles]
        l_list = [float(c["low"]) for c in candles]
        c_list = [float(c["close"]) for c in candles]
        v_list = [float(c.get("volume", 0.0)) for c in candles]
        s_list = [int(c.get("spread", 0)) for c in candles]
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO ohlcv_candles
                    (symbol, timeframe, timestamp, open, high, low, close, volume, spread)
                SELECT ?, ?,
                    unnest(?::BIGINT[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::INTEGER[])
                """,
                (symbol, tf, ts_list, o_list, h_list, l_list, c_list, v_list, s_list),
            )

    def upsert_symbol_metadata(self, spec: Dict[str, Any]) -> None:
        now_ms = int(time.time() * 1000)
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO symbol_metadata
                    (symbol, description, category, digits, point, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    spec["symbol"],
                    spec.get("description", spec["symbol"]),
                    spec.get("category", "Other"),
                    int(spec.get("digits", 5)),
                    float(spec.get("point", 0.00001)),
                    now_ms,
                ),
            )

    def get_candles(
        self,
        symbol: str,
        tf: str,
        limit: int = 1500,
        before_ts: Optional[int] = None,
    ) -> Tuple[List[Dict[str, Any]], bool]:
        """
        Smart Read-Through & Delta Sync Engine.
        Returns (candles_asc, has_more).
        """
        norm_tf = normalize_tf_code(tf) or tf
        tf_seconds = parse_tf_seconds(norm_tf) or 900
        tf = norm_tf
        now_ms = int(time.time() * 1000)

        # Direct OANDA / Binance Institutional Mode (1-to-1 match with TradingView OANDA charts)
        if self.get_feed_mode() == "oanda" and resolve_tv_symbol(symbol):
            if before_ts is None:
                with self._lock:
                    row = self.conn.execute(
                        "SELECT MAX(timestamp), COUNT(*) FROM ohlcv_candles WHERE symbol = ? AND timeframe = ?",
                        (symbol, tf),
                    ).fetchone()
                max_ts = int(row[0]) if row and row[0] is not None else None
                cnt = int(row[1]) if row else 0
                if cnt < 200 or max_ts is None:
                    fetched = fetch_tv_candles_sync(symbol, tf, n_bars=max(limit, 5000))
                    if fetched:
                        self.upsert_candles(symbol, tf, fetched)
                elif (now_ms - max_ts) > max(tf_seconds * 1000, 30_000):
                    bars_needed = min(5000, max(50, int((now_ms - max_ts) / (tf_seconds * 1000)) + 20))
                    fetched = fetch_tv_candles_sync(symbol, tf, n_bars=bars_needed)
                    if fetched:
                        self.upsert_candles(symbol, tf, fetched)
            else:
                self._ensure_window_subcandles(
                    symbol,
                    tf,
                    max(0, int(before_ts) - int(limit) * tf_seconds * 1000),
                    int(before_ts),
                )

            with self._lock:
                if before_ts is None:
                    rows = self.conn.execute(
                        """
                        SELECT timestamp, open, high, low, close, volume, spread
                        FROM (
                            SELECT * FROM ohlcv_candles
                            WHERE symbol = ? AND timeframe = ?
                            ORDER BY timestamp DESC
                            LIMIT ?
                        ) sub
                        ORDER BY timestamp ASC
                        """,
                        (symbol, tf, limit),
                    ).fetchall()
                else:
                    rows = self.conn.execute(
                        """
                        SELECT timestamp, open, high, low, close, volume, spread
                        FROM (
                            SELECT * FROM ohlcv_candles
                            WHERE symbol = ? AND timeframe = ? AND timestamp < ?
                            ORDER BY timestamp DESC
                            LIMIT ?
                        ) sub
                        ORDER BY timestamp ASC
                        """,
                        (symbol, tf, int(before_ts), limit),
                    ).fetchall()

            candles = [
                {
                    "timestamp": int(r[0]),
                    "open": float(r[1]),
                    "high": float(r[2]),
                    "low": float(r[3]),
                    "close": float(r[4]),
                    "volume": float(r[5]),
                    "spread": int(r[6]),
                }
                for r in rows
            ]
            return candles, len(candles) >= min(limit, 50)

        if not mt5_service.connected:
            # Serve from DuckDB whenever Dukascopy mode is active OR real cached candles exist for this symbol!
            if self.get_feed_mode() == "dukascopy" or self.has_cached_symbol_data(symbol):
                with self._lock:
                    tf_cnt_row = self.conn.execute(
                        "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = ? AND timeframe = ?",
                        (symbol, tf),
                    ).fetchone()
                if (int(tf_cnt_row[0]) if tf_cnt_row else 0) == 0 and tf != "1m":
                    self.resample_from_1m(symbol, tf)
                if before_ts is not None:
                    self._ensure_window_subcandles(
                        symbol,
                        tf,
                        max(0, int(before_ts) - int(limit) * tf_seconds * 1000),
                        int(before_ts),
                    )

                with self._lock:
                    if before_ts is None:
                        rows = self.conn.execute(
                            """
                            SELECT timestamp, open, high, low, close, volume, spread
                            FROM (
                                SELECT * FROM ohlcv_candles
                                WHERE symbol = ? AND timeframe = ?
                                ORDER BY timestamp DESC
                                LIMIT ?
                            ) sub
                            ORDER BY timestamp ASC
                            """,
                            (symbol, tf, limit),
                        ).fetchall()
                    else:
                        rows = self.conn.execute(
                            """
                            SELECT timestamp, open, high, low, close, volume, spread
                            FROM (
                                SELECT * FROM ohlcv_candles
                                WHERE symbol = ? AND timeframe = ? AND timestamp < ?
                                ORDER BY timestamp DESC
                                LIMIT ?
                            ) sub
                            ORDER BY timestamp ASC
                            """,
                            (symbol, tf, int(before_ts), limit),
                        ).fetchall()

                if rows or self.has_cached_symbol_data(symbol):
                    candles = self._rows_to_candles(rows)
                    if self._heal_interior_gaps(symbol, tf, tf_seconds, candles):
                        candles = self._query_candles_desc_asc(symbol, tf, limit, before_ts)
                    return candles, len(candles) >= min(limit, 50)

            if before_ts is None:
                fetched = mt5_service.fetch_latest_candles(symbol, tf, count=limit)
                return fetched[-limit:], len(fetched) >= min(limit, 50)
            fetched = mt5_service.fetch_candles_before(symbol, tf, int(before_ts), count=limit, offset_pos=limit)
            return fetched[-limit:], len(fetched) >= min(limit, 50)

        if before_ts is None:
            # Case A: Initial Load / Latest
            with self._lock:
                row = self.conn.execute(
                    """
                    SELECT MAX(timestamp) AS max_ts, COUNT(*) AS cnt
                    FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ?
                    """,
                    (symbol, tf),
                ).fetchone()
            max_ts = row[0] if row else None
            cnt = int(row[1]) if row else 0

            if cnt == 0 or max_ts is None:
                # Cache Miss: Deep initial batch (10,000 bars)
                fetched = mt5_service.fetch_latest_candles(symbol, tf, count=max(limit, 10000))
                self.upsert_candles(symbol, tf, fetched)
            else:
                # Cache Hit -> Delta Sync (anchor to broker time when connected; allow deep gap-fill up to 150k bars)
                ref_now_ms = mt5_service.get_latest_broker_timestamp_ms() or now_ms
                bars_to_fetch = min(
                    150000, max(10, int(abs(ref_now_ms - int(max_ts)) / (tf_seconds * 1000)) + 10)
                )
                fetched = mt5_service.fetch_latest_candles(symbol, tf, count=bars_to_fetch)
                self.upsert_candles(symbol, tf, fetched)

            candles = self._query_candles_desc_asc(symbol, tf, limit, None)
            if self._heal_interior_gaps(symbol, tf, tf_seconds, candles):
                candles = self._query_candles_desc_asc(symbol, tf, limit, None)
            has_more = len(candles) >= min(limit, 50)
            return candles, has_more

        else:
            # Case B: Lazy Scroll to Past (before_ts in ms)
            with self._lock:
                row = self.conn.execute(
                    """
                    SELECT COUNT(*) FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp < ?
                    """,
                    (symbol, tf, int(before_ts)),
                ).fetchone()
                total_row = self.conn.execute(
                    "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = ? AND timeframe = ?",
                    (symbol, tf),
                ).fetchone()
            existing_before = int(row[0]) if row else 0
            total_cached_for_pair = int(total_row[0]) if total_row else 0

            if existing_before < limit:
                fetched = mt5_service.fetch_candles_before(
                    symbol,
                    tf,
                    int(before_ts),
                    count=max(limit, 5000),
                    offset_pos=total_cached_for_pair,
                )
                self.upsert_candles(symbol, tf, fetched)

            candles = self._query_candles_desc_asc(symbol, tf, limit, int(before_ts))
            if self._heal_interior_gaps(symbol, tf, tf_seconds, candles):
                candles = self._query_candles_desc_asc(symbol, tf, limit, int(before_ts))
            has_more = len(candles) > 0
            return candles, has_more

    @staticmethod
    def _rows_to_candles(rows: List[Tuple[Any, ...]]) -> List[Dict[str, Any]]:
        return [
            {
                "timestamp": int(r[0]),
                "open": float(r[1]),
                "high": float(r[2]),
                "low": float(r[3]),
                "close": float(r[4]),
                "volume": float(r[5]),
                "spread": int(r[6]),
            }
            for r in rows
        ]

    def _query_candles_desc_asc(
        self, symbol: str, tf: str, limit: int, before_ts: Optional[int]
    ) -> List[Dict[str, Any]]:
        with self._lock:
            if before_ts is None:
                rows = self.conn.execute(
                    """
                    SELECT timestamp, open, high, low, close, volume, spread
                    FROM (
                        SELECT * FROM ohlcv_candles
                        WHERE symbol = ? AND timeframe = ?
                        ORDER BY timestamp DESC
                        LIMIT ?
                    ) sub
                    ORDER BY timestamp ASC
                    """,
                    (symbol, tf, limit),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    """
                    SELECT timestamp, open, high, low, close, volume, spread
                    FROM (
                        SELECT * FROM ohlcv_candles
                        WHERE symbol = ? AND timeframe = ? AND timestamp < ?
                        ORDER BY timestamp DESC
                        LIMIT ?
                    ) sub
                    ORDER BY timestamp ASC
                    """,
                    (symbol, tf, int(before_ts), limit),
                ).fetchall()
        return self._rows_to_candles(rows)

    @staticmethod
    def _is_expected_weekend_gap(prev_ms: int, next_ms: int) -> bool:
        gap_ms = next_ms - prev_ms
        if gap_ms > 58 * 3600 * 1000:
            return False
        prev_dt = datetime.fromtimestamp(prev_ms / 1000.0, tz=timezone.utc)
        next_dt = datetime.fromtimestamp(next_ms / 1000.0, tz=timezone.utc)
        prev_is_weekend_close = (prev_dt.weekday() == 4 and prev_dt.hour >= 18) or prev_dt.weekday() == 5
        next_is_reopen = next_dt.weekday() == 6 or (next_dt.weekday() == 0 and next_dt.hour <= 3)
        return prev_is_weekend_close and next_is_reopen

    def _resample_window_from_finer(
        self, symbol: str, target_tf: str, target_sec: int, start_ms: int, end_ms: int
    ) -> int:
        if target_sec <= 60 or end_ms < start_ms:
            return 0
        bucket_ms = int(target_sec) * 1000
        if target_sec >= 14400:
            # H4/D1/W1 follow the NY-close session rule (17:00 New York, US DST aware)
            ladder = [("1m", 60), ("5m", 300), ("15m", 900), ("30m", 1800), ("1h", 3600), ("4h", 14400)]
            inserted = 0
            for f_tf, f_sec in ladder:
                if f_sec >= target_sec:
                    break
                with self._lock:
                    rows = self.conn.execute(
                        """
                        SELECT timestamp, open, high, low, close, volume, spread
                        FROM ohlcv_candles
                        WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                        ORDER BY timestamp
                        """,
                        (symbol, f_tf, start_ms, end_ms + bucket_ms - 1),
                    ).fetchall()
                aggregated = [
                    r
                    for r in self._aggregate_ny_close_rows(rows, target_tf, target_sec)
                    if start_ms <= r["timestamp"] <= end_ms
                ]
                if aggregated:
                    self._insert_bucket_rows(symbol, target_tf, aggregated)
                    inserted += len(aggregated)
            return inserted
        ladder = [("1m", 60), ("5m", 300), ("15m", 900), ("30m", 1800), ("1h", 3600), ("4h", 14400)]
        for f_tf, f_sec in ladder:
            if f_sec >= target_sec:
                break
            with self._lock:
                f_cnt = self.conn.execute(
                    """
                    SELECT COUNT(*) FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                    """,
                    (symbol, f_tf, start_ms, end_ms + bucket_ms - 1),
                ).fetchone()
                if int(f_cnt[0] or 0) == 0:
                    continue
                self.conn.execute(
                    """
                    INSERT OR IGNORE INTO ohlcv_candles
                        (symbol, timeframe, timestamp, open, high, low, close, volume, spread)
                    SELECT
                        symbol,
                        ? AS timeframe,
                        (timestamp // ?) * ? AS bucket_ts,
                        arg_min(open, timestamp) AS open,
                        MAX(high) AS high,
                        MIN(low) AS low,
                        arg_max(close, timestamp) AS close,
                        ROUND(SUM(volume), 2) AS volume,
                        CAST(ROUND(AVG(spread)) AS INTEGER) AS spread
                    FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                    GROUP BY symbol, bucket_ts
                    HAVING bucket_ts >= ? AND bucket_ts <= ?
                    """,
                    (
                        target_tf,
                        bucket_ms,
                        bucket_ms,
                        symbol,
                        f_tf,
                        start_ms,
                        end_ms + bucket_ms - 1,
                        start_ms,
                        end_ms,
                    ),
                )
                filled = self.conn.execute(
                    """
                    SELECT COUNT(*) FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                    """,
                    (symbol, target_tf, start_ms, end_ms),
                ).fetchone()
            cnt_filled = int(filled[0] or 0)
            if cnt_filled > 0:
                return cnt_filled
        return 0

    def _heal_interior_gaps(
        self, symbol: str, tf: str, tf_seconds: int, candles: List[Dict[str, Any]]
    ) -> bool:
        """
        Detect anomalous weekday holes inside already-cached ranges (e.g. a gap between
        historical Dukascopy and newer MT5 chunks) and fill them via MT5 range fetch
        or finer-timeframe upward resampling.
        """
        if len(candles) < 2:
            return False
        tf_ms = int(tf_seconds) * 1000
        gap_threshold_ms = max(3 * 3600 * 1000, tf_ms * 12)
        local_threshold_ms = tf_ms * 2 if tf_seconds > 60 else gap_threshold_ms
        healed = False

        for i in range(len(candles) - 1):
            prev_ts = candles[i]["timestamp"]
            next_ts = candles[i + 1]["timestamp"]
            span_ms = next_ts - prev_ts
            if span_ms <= local_threshold_ms:
                continue
            if self._is_expected_weekend_gap(prev_ts, next_ts):
                continue

            gap_key = (symbol, tf, prev_ts, next_ts)
            if gap_key in self._healed_gaps:
                continue
            if len(self._healed_gaps) >= 2000:
                self._healed_gaps.clear()
            self._healed_gaps.add(gap_key)

            gap_start = prev_ts + tf_ms
            gap_end = next_ts - tf_ms
            if gap_end < gap_start:
                continue

            if span_ms > gap_threshold_ms and mt5_service.connected:
                fetched = mt5_service.fetch_candles_range(symbol, tf, prev_ts, next_ts)
                if fetched:
                    inserted = [c for c in fetched if gap_start <= c["timestamp"] <= gap_end]
                    if inserted:
                        self.upsert_candles(symbol, tf, inserted)
                        healed = True

            if tf_seconds > 60:
                with self._lock:
                    cnt_row = self.conn.execute(
                        """
                        SELECT COUNT(*) FROM ohlcv_candles
                        WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                        """,
                        (symbol, tf, gap_start, gap_end),
                    ).fetchone()
                if int(cnt_row[0] or 0) == 0:
                    if self._resample_window_from_finer(symbol, tf, tf_seconds, gap_start, gap_end) > 0:
                        healed = True

        return healed

    def _ensure_window_subcandles(
        self, symbol: str, norm_tf: str, start_ms: int, end_ms: int
    ) -> None:
        """
        Ensure ohlcv_candles has bars for (symbol, norm_tf) in [start_ms, end_ms]
        STRICTLY from real finer-timeframe candles (upward resampling only).
        Never fabricates synthetic sub-candles from coarser parent bars.
        """
        target_sec = parse_tf_seconds(norm_tf) or 900

        with self._lock:
            existing_row = self.conn.execute(
                """
                SELECT COUNT(*) FROM ohlcv_candles
                WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                """,
                (symbol, norm_tf, start_ms, end_ms),
            ).fetchone()
        if int(existing_row[0] or 0) >= 15:
            return

        # Try resampling upward ONLY from real finer timeframes that have data in [start_ms, end_ms]
        ladder = [("1m", 60), ("5m", 300), ("15m", 900), ("30m", 1800), ("1h", 3600), ("4h", 14400), ("1D", 86400)]
        for f_tf, f_sec in ladder:
            if f_sec >= target_sec:
                break
            with self._lock:
                f_cnt = self.conn.execute(
                    """
                    SELECT COUNT(*) FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                    """,
                    (symbol, f_tf, start_ms, end_ms),
                ).fetchone()
            if int(f_cnt[0] or 0) >= 15:
                self.resample_between_tfs(symbol, f_tf, norm_tf)
                return

    def get_candles_window(
        self,
        symbol: str,
        tf: str,
        center_ts: int,
        before_bars: int = 400,
        after_bars: int = 1500,
    ) -> Tuple[List[Dict[str, Any]], bool]:
        norm_tf = normalize_tf_code(tf) or tf
        tf_seconds = parse_tf_seconds(norm_tf) or 900
        tf_ms = tf_seconds * 1000
        now_ms = mt5_service.get_latest_broker_timestamp_ms() or int(time.time() * 1000)

        start_ms = max(0, int(center_ts) - int(before_bars) * tf_ms)
        end_ms = min(now_ms, int(center_ts) + int(after_bars) * tf_ms)

        if not mt5_service.connected:
            if self.get_feed_mode() == "dukascopy" or self.has_cached_symbol_data(symbol):
                self._ensure_window_subcandles(symbol, norm_tf, start_ms, end_ms)
            else:
                fetched = mt5_service.fetch_candles_range(symbol, norm_tf, start_ms, end_ms)
                has_more_after = len(fetched) > 0 and (fetched[-1]["timestamp"] + tf_ms < now_ms)
                return fetched, has_more_after
        else:
            with self._lock:
                row = self.conn.execute(
                    """
                    SELECT
                        SUM(CASE WHEN timestamp < ? THEN 1 ELSE 0 END) AS before_cnt,
                        MAX(timestamp) AS max_ts,
                        COUNT(*) AS total_cnt
                    FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                    """,
                    (center_ts, symbol, norm_tf, start_ms, end_ms),
                ).fetchone()

            before_cnt = int(row[0] or 0) if row else 0
            cached_max_ts = int(row[1] or 0) if row and row[1] is not None else 0
            total_cnt = int(row[2] or 0) if row else 0

            need_fetch = (
                total_cnt == 0
                or before_cnt < min(100, max(10, before_bars // 2))
                or (end_ms - cached_max_ts) > tf_ms * 20
            )
            if need_fetch:
                fetched = mt5_service.fetch_candles_range(symbol, norm_tf, start_ms, end_ms)
                if fetched:
                    self.upsert_candles(symbol, norm_tf, fetched)

        def _load_window_rows() -> List[Dict[str, Any]]:
            with self._lock:
                rows = self.conn.execute(
                    """
                    SELECT timestamp, open, high, low, close, volume, spread
                    FROM ohlcv_candles
                    WHERE symbol = ? AND timeframe = ? AND timestamp >= ? AND timestamp <= ?
                    ORDER BY timestamp ASC
                    LIMIT 5000
                    """,
                    (symbol, norm_tf, start_ms, end_ms),
                ).fetchall()
            return self._rows_to_candles(rows)

        candles = _load_window_rows()
        if self._heal_interior_gaps(symbol, norm_tf, tf_seconds, candles):
            candles = _load_window_rows()
        has_more_after = len(candles) > 0 and (candles[-1]["timestamp"] + tf_ms < now_ms)
        return candles, has_more_after

    def get_earliest_candles(
        self, symbol: str, tf: str, limit: int = 3000
    ) -> Tuple[List[Dict[str, Any]], bool]:
        norm_tf = normalize_tf_code(tf) or tf
        tf_seconds = parse_tf_seconds(norm_tf) or 900
        tf_ms = tf_seconds * 1000
        now_ms = mt5_service.get_latest_broker_timestamp_ms() or int(time.time() * 1000)

        if not mt5_service.connected:
            if self.get_feed_mode() == "dukascopy" or self.has_cached_symbol_data(symbol):
                with self._lock:
                    tf_cnt_row = self.conn.execute(
                        "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = ? AND timeframe = ?",
                        (symbol, norm_tf),
                    ).fetchone()
                if (int(tf_cnt_row[0]) if tf_cnt_row else 0) == 0 and norm_tf != "1m":
                    self.resample_from_1m(symbol, norm_tf)
            else:
                fetched = mt5_service.fetch_earliest_candles(symbol, norm_tf, limit=limit)
                has_more_after = len(fetched) > 0 and (fetched[-1]["timestamp"] + tf_ms < now_ms)
                return fetched[:limit], has_more_after
        else:
            fetched = mt5_service.fetch_earliest_candles(symbol, norm_tf, limit=limit)
            if fetched:
                self.upsert_candles(symbol, norm_tf, fetched)

        with self._lock:
            rows = self.conn.execute(
                """
                SELECT timestamp, open, high, low, close, volume, spread
                FROM ohlcv_candles
                WHERE symbol = ? AND timeframe = ?
                ORDER BY timestamp ASC
                LIMIT ?
                """,
                (symbol, norm_tf, limit),
            ).fetchall()

        candles = [
            {
                "timestamp": int(r[0]),
                "open": float(r[1]),
                "high": float(r[2]),
                "low": float(r[3]),
                "close": float(r[4]),
                "volume": float(r[5]),
                "spread": int(r[6]),
            }
            for r in rows
        ]
        has_more_after = len(candles) > 0 and (candles[-1]["timestamp"] + tf_ms < now_ms)
        return candles, has_more_after

    # --- Drawings CRUD ---

    def get_drawings(self, symbol: str) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT id, symbol, timeframe, name, points_json, styles_json,
                       extend_data_json, locked, visible, updated_at, sort_order, created_at
                FROM chart_drawings
                WHERE symbol = ?
                ORDER BY sort_order ASC, created_at ASC, id ASC
                """,
                (symbol,),
            ).fetchall()

        results: List[Dict[str, Any]] = []
        for r in rows:
            results.append(
                {
                    "id": r[0],
                    "symbol": r[1],
                    "timeframe": r[2],
                    "name": r[3],
                    "points": json.loads(r[4]) if r[4] else [],
                    "styles": json.loads(r[5]) if r[5] else {},
                    "extendData": json.loads(r[6]) if r[6] else {},
                    "locked": bool(r[7]),
                    "visible": bool(r[8]),
                    "updated_at": int(r[9]),
                    "sort_order": int(r[10] or 0),
                    "created_at": int(r[11] or r[9]),
                }
            )
        return results

    def upsert_drawing(self, drawing: DrawingModel) -> Dict[str, Any]:
        now_ms = int(time.time() * 1000)
        with self._lock:
            existing = self.conn.execute(
                "SELECT sort_order, created_at FROM chart_drawings WHERE id = ?",
                (drawing.id,),
            ).fetchone()
            if existing:
                prev_sort = int(existing[0] or 0)
                prev_created = int(existing[1] or now_ms)
                sort_order = (
                    int(drawing.sort_order)
                    if (drawing.sort_order is not None and drawing.sort_order > 0)
                    else prev_sort
                )
                created_at = prev_created if prev_created > 0 else (drawing.created_at or now_ms)
            else:
                if drawing.sort_order is not None and drawing.sort_order > 0:
                    sort_order = int(drawing.sort_order)
                else:
                    max_row = self.conn.execute(
                        "SELECT COALESCE(MAX(sort_order), 0) FROM chart_drawings WHERE symbol = ?",
                        (drawing.symbol,),
                    ).fetchone()
                    sort_order = int(max_row[0] or 0) + 1
                created_at = int(drawing.created_at) if drawing.created_at else now_ms

            self.conn.execute(
                """
                INSERT OR REPLACE INTO chart_drawings
                    (id, symbol, timeframe, name, points_json, styles_json,
                     extend_data_json, locked, visible, sort_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    drawing.id,
                    drawing.symbol,
                    drawing.timeframe,
                    drawing.name,
                    json.dumps(drawing.points),
                    json.dumps(drawing.styles),
                    json.dumps(drawing.extendData if drawing.extendData is not None else {}),
                    bool(drawing.locked),
                    bool(drawing.visible),
                    sort_order,
                    created_at,
                    now_ms,
                ),
            )
        data = drawing.model_dump()
        data["sort_order"] = sort_order
        data["created_at"] = created_at
        data["updated_at"] = now_ms
        return data

    def delete_drawing(self, drawing_id: str) -> bool:
        with self._lock:
            self.conn.execute("DELETE FROM chart_drawings WHERE id = ?", (drawing_id,))
        return True

    def delete_drawings_by_symbol(self, symbol: str) -> bool:
        with self._lock:
            self.conn.execute("DELETE FROM chart_drawings WHERE symbol = ?", (symbol,))
        return True

    # --- Economic Calendar & News Cache (Issue #17) ---

    def upsert_economic_events(self, events: List[Dict[str, Any]]) -> int:
        if not events:
            return 0
        now_ms = int(time.time() * 1000)
        rows = [
            (
                str(ev["id"]),
                str(ev.get("title") or ""),
                str(ev.get("country") or "USD").upper(),
                str(ev.get("impact") or "low").lower(),
                str(ev.get("category") or "calendar").lower(),
                int(ev["event_time_ms"]),
                str(ev.get("actual") or ""),
                str(ev.get("forecast") or ""),
                str(ev.get("previous") or ""),
                str(ev.get("source") or ""),
                str(ev.get("url") or ""),
                int(ev.get("fetched_at") or now_ms),
            )
            for ev in events
            if ev.get("id") and ev.get("event_time_ms")
        ]
        if not rows:
            return 0
        with self._lock:
            self.conn.executemany(
                """
                INSERT OR REPLACE INTO economic_events
                    (id, title, country, impact, category, event_time_ms,
                     actual, forecast, previous, source, url, fetched_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
        return len(rows)

    def get_economic_events(
        self,
        countries: Optional[List[str]] = None,
        impacts: Optional[List[str]] = None,
        categories: Optional[List[str]] = None,
        from_ts: Optional[int] = None,
        to_ts: Optional[int] = None,
        limit: int = 400,
    ) -> List[Dict[str, Any]]:
        clauses: List[str] = []
        params: List[Any] = []
        if countries:
            upper_c = [c.upper() for c in countries if c]
            if upper_c:
                placeholders = ", ".join(["?"] * len(upper_c))
                clauses.append(f"country IN ({placeholders})")
                params.extend(upper_c)
        if impacts:
            low_i = [i.lower() for i in impacts if i]
            if low_i:
                placeholders = ", ".join(["?"] * len(low_i))
                clauses.append(f"impact IN ({placeholders})")
                params.extend(low_i)
        if categories:
            low_cat = [c.lower() for c in categories if c]
            if low_cat:
                placeholders = ", ".join(["?"] * len(low_cat))
                clauses.append(f"category IN ({placeholders})")
                params.extend(low_cat)
        if from_ts is not None:
            clauses.append("event_time_ms >= ?")
            params.append(int(from_ts))
        if to_ts is not None:
            clauses.append("event_time_ms <= ?")
            params.append(int(to_ts))

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"""
            SELECT id, title, country, impact, category, event_time_ms,
                   actual, forecast, previous, source, url, fetched_at
            FROM economic_events
            {where_sql}
            ORDER BY event_time_ms ASC
            LIMIT ?
        """
        params.append(int(limit))
        with self._lock:
            rows = self.conn.execute(sql, params).fetchall()
        return [
            {
                "id": r[0],
                "title": r[1],
                "country": r[2],
                "impact": r[3],
                "category": r[4],
                "event_time_ms": int(r[5]),
                "actual": r[6] or "",
                "forecast": r[7] or "",
                "previous": r[8] or "",
                "source": r[9] or "",
                "url": r[10] or "",
                "fetched_at": int(r[11]),
            }
            for r in rows
        ]

    # --- Price Alerts CRUD ---

    def get_alerts(self, symbol: Optional[str] = None) -> List[Dict[str, Any]]:
        with self._lock:
            if symbol:
                rows = self.conn.execute(
                    """
                    SELECT id, symbol, price, condition, note, active, triggered, created_at
                    FROM price_alerts
                    WHERE symbol = ?
                    ORDER BY created_at DESC
                    """,
                    (symbol,),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    """
                    SELECT id, symbol, price, condition, note, active, triggered, created_at
                    FROM price_alerts
                    ORDER BY created_at DESC
                    """
                ).fetchall()

        return [
            {
                "id": r[0],
                "symbol": r[1],
                "price": float(r[2]),
                "condition": r[3],
                "note": r[4] or "",
                "active": bool(r[5]),
                "triggered": bool(r[6]),
                "created_at": int(r[7]),
            }
            for r in rows
        ]

    def upsert_alert(self, alert: PriceAlertModel) -> Dict[str, Any]:
        created_ms = alert.created_at or int(time.time() * 1000)
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO price_alerts
                    (id, symbol, price, condition, note, active, triggered, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    alert.id,
                    alert.symbol,
                    float(alert.price),
                    alert.condition,
                    alert.note or "",
                    bool(alert.active),
                    bool(alert.triggered),
                    int(created_ms),
                ),
            )
        data = alert.model_dump()
        data["created_at"] = int(created_ms)
        return data

    def delete_alert(self, alert_id: str) -> bool:
        with self._lock:
            self.conn.execute("DELETE FROM price_alerts WHERE id = ?", (alert_id,))
        return True

    # --- Saved MT5 Accounts CRUD ---

    def get_saved_accounts(self) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT login, server, account_name, company, currency,
                       is_last_active, updated_at
                FROM saved_mt5_accounts
                ORDER BY is_last_active DESC, updated_at DESC
                """
            ).fetchall()
        return [
            {
                "login": int(r[0]),
                "server": r[1],
                "account_name": r[2] or "",
                "company": r[3] or "",
                "currency": r[4] or "USD",
                "has_saved_password": True,
                "is_last_active": bool(r[5]),
                "updated_at": int(r[6]),
            }
            for r in rows
        ]

    def get_saved_account_password(self, login: int) -> Optional[Tuple[str, str]]:
        with self._lock:
            row = self.conn.execute(
                "SELECT password, server FROM saved_mt5_accounts WHERE login = ?",
                (int(login),),
            ).fetchone()
        if not row:
            return None
        return (str(row[0]), str(row[1]))

    def upsert_saved_account(
        self,
        login: int,
        password: str,
        server: str,
        account_name: str = "",
        company: str = "",
        currency: str = "USD",
    ) -> None:
        now_ms = int(time.time() * 1000)
        with self._lock:
            self.conn.execute("UPDATE saved_mt5_accounts SET is_last_active = FALSE")
            self.conn.execute(
                """
                INSERT OR REPLACE INTO saved_mt5_accounts
                    (login, password, server, account_name, company, currency, is_last_active, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, TRUE, ?)
                """,
                (int(login), password, server, account_name, company, currency, now_ms),
            )

    def delete_saved_account(self, login: int) -> bool:
        with self._lock:
            self.conn.execute("DELETE FROM saved_mt5_accounts WHERE login = ?", (int(login),))
        return True

    # --- Custom Broker Servers CRUD ---

    def get_custom_broker_servers(self) -> List[Dict[str, str]]:
        with self._lock:
            rows = self.conn.execute(
                "SELECT broker_name, server_name FROM custom_broker_servers ORDER BY created_at DESC"
            ).fetchall()
        return [{"broker_name": r[0], "server_name": r[1]} for r in rows]

    def upsert_custom_broker_server(self, broker_name: str, server_name: str) -> Dict[str, str]:
        now_ms = int(time.time() * 1000)
        sn = server_name.strip()
        bn = (broker_name or "Custom Broker").strip()
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO custom_broker_servers (server_name, broker_name, created_at)
                VALUES (?, ?, ?)
                """,
                (sn, bn, now_ms),
            )
        return {"broker_name": bn, "server_name": sn}

    # --- Backtest Sessions & Trades CRUD ---

    def save_backtest_session(
        self,
        session_id: str,
        name: str,
        symbol: str,
        timeframe: str,
        starting_balance: float,
        final_balance: float,
        notes: str,
        metrics: Dict[str, Any],
        trades: List[Dict[str, Any]],
    ) -> None:
        now_ms = int(time.time() * 1000)
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO backtest_sessions
                    (session_id, name, symbol, timeframe, starting_balance, final_balance, notes, metrics_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    session_id,
                    name,
                    symbol,
                    timeframe,
                    float(starting_balance),
                    float(final_balance),
                    notes or "",
                    json.dumps(metrics),
                    now_ms,
                ),
            )
            self.conn.execute("DELETE FROM backtest_trades WHERE session_id = ?", (session_id,))
            if trades:
                params = [
                    (
                        t["id"],
                        session_id,
                        t["symbol"],
                        t["timeframe"],
                        t["side"],
                        t.get("order_type", "MARKET"),
                        float(t.get("volume", 0.01)),
                        float(t.get("risk_pct", 1.0)),
                        float(t.get("risk_amount", 100.0)),
                        float(t.get("planned_rr", 0.0)),
                        float(t["entry_price"]),
                        float(t.get("sl", 0.0)),
                        float(t.get("tp", 0.0)),
                        float(t["exit_price"]) if t.get("exit_price") is not None else None,
                        t["status"],
                        int(t["setup_time_ms"]),
                        int(t["open_time_ms"]) if t.get("open_time_ms") is not None else None,
                        int(t["close_time_ms"]) if t.get("close_time_ms") is not None else None,
                        t.get("trading_session", "LONDON"),
                        float(t.get("pnl_money", 0.0)),
                        float(t.get("pnl_pips", 0.0)),
                        float(t.get("realized_r", 0.0)),
                        float(t.get("mfe_pips", 0.0)),
                        float(t.get("mae_pips", 0.0)),
                        int(t.get("bars_held", 0)),
                        t.get("strategy_tag", ""),
                        json.dumps(t.get("confluences", [])),
                        t.get("notes", ""),
                    )
                    for t in trades
                ]
                self.conn.executemany(
                    """
                    INSERT OR REPLACE INTO backtest_trades
                        (id, session_id, symbol, timeframe, side, order_type, volume,
                         risk_pct, risk_amount, planned_rr, entry_price, sl, tp, exit_price,
                         status, setup_time_ms, open_time_ms, close_time_ms, trading_session,
                         pnl_money, pnl_pips, realized_r, mfe_pips, mae_pips, bars_held,
                         strategy_tag, confluences_json, notes)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    params,
                )

    def list_backtest_sessions(self) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT session_id, name, symbol, timeframe, starting_balance,
                       final_balance, notes, metrics_json, updated_at
                FROM backtest_sessions
                ORDER BY updated_at DESC
                LIMIT 30
                """
            ).fetchall()
        return [
            {
                "session_id": r[0],
                "name": r[1],
                "symbol": r[2],
                "timeframe": r[3],
                "starting_balance": float(r[4]),
                "final_balance": float(r[5]),
                "notes": r[6] or "",
                "metrics": json.loads(r[7]) if r[7] else {},
                "updated_at": int(r[8]),
            }
            for r in rows
        ]

    def get_backtest_report(self, session_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        with self._lock:
            if session_id:
                row = self.conn.execute(
                    """
                    SELECT session_id, name, symbol, timeframe, starting_balance,
                           final_balance, notes, metrics_json, updated_at
                    FROM backtest_sessions WHERE session_id = ?
                    """,
                    (session_id,),
                ).fetchone()
            else:
                row = self.conn.execute(
                    """
                    SELECT session_id, name, symbol, timeframe, starting_balance,
                           final_balance, notes, metrics_json, updated_at
                    FROM backtest_sessions ORDER BY updated_at DESC LIMIT 1
                    """
                ).fetchone()
        if not row:
            return None
        return {
            "session_id": row[0],
            "name": row[1],
            "symbol": row[2],
            "timeframe": row[3],
            "starting_balance": float(row[4]),
            "final_balance": float(row[5]),
            "notes": row[6] or "",
            "analytics": json.loads(row[7]) if row[7] else {},
            "updated_at": int(row[8]),
        }

    def get_all_paper_closed_trades(self) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT id, session_id, symbol, timeframe, side, volume,
                       entry_price, exit_price, open_time_ms, close_time_ms,
                       trading_session, pnl_money, pnl_pips, strategy_tag, notes
                FROM backtest_trades
                WHERE status IN ('CLOSED_TP', 'CLOSED_SL', 'CLOSED_MANUAL')
                ORDER BY close_time_ms DESC
                """
            ).fetchall()
        out = []
        for idx, r in enumerate(rows, start=1):
            out.append(
                {
                    "id": r[0],
                    "position_id": abs(hash(r[0])) % 10**9 or idx,
                    "symbol": r[2],
                    "side": r[4],
                    "volume": float(r[5]),
                    "entry_price": float(r[6]),
                    "exit_price": float(r[7] if r[7] is not None else r[6]),
                    "open_time_ms": int(r[8] or 0),
                    "close_time_ms": int(r[9] or r[8] or 0),
                    "session": r[10] or "LONDON",
                    "net_pnl": round(float(r[11]), 2),
                    "pips": round(float(r[12]), 1),
                    "setup_tag": r[13] or "",
                    "notes": r[14] or "",
                }
            )
        return out

    # --- Trade Journal Metadata & Daily Notes CRUD ---

    def get_journal_meta_map(self, account_login: int) -> Dict[str, Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT trade_key, setup_tag, mistake_tag, emotion, rating, notes
                FROM trade_journal_meta
                WHERE account_login = ?
                """,
                (int(account_login),),
            ).fetchall()
        return {
            r[0]: {
                "setup_tag": r[1] or "",
                "mistake_tag": r[2] or "",
                "emotion": r[3] or "Calm",
                "rating": int(r[4] or 0),
                "notes": r[5] or "",
            }
            for r in rows
        }

    def upsert_journal_meta(
        self,
        account_login: int,
        position_id: int,
        symbol: str,
        setup_tag: str,
        mistake_tag: str,
        emotion: str,
        rating: int,
        notes: str,
    ) -> Dict[str, Any]:
        trade_key = f"{int(account_login)}_{int(position_id)}"
        now_ms = int(time.time() * 1000)
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO trade_journal_meta
                    (trade_key, account_login, position_id, symbol, setup_tag,
                     mistake_tag, emotion, rating, notes, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    trade_key,
                    int(account_login),
                    int(position_id),
                    symbol,
                    setup_tag,
                    mistake_tag,
                    emotion,
                    max(0, min(5, int(rating))),
                    notes,
                    now_ms,
                ),
            )
        return {
            "trade_key": trade_key,
            "account_login": int(account_login),
            "position_id": int(position_id),
            "setup_tag": setup_tag,
            "mistake_tag": mistake_tag,
            "emotion": emotion,
            "rating": max(0, min(5, int(rating))),
            "notes": notes,
        }

    def get_daily_notes_map(self, account_login: int) -> Dict[str, Dict[str, str]]:
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT date_str, mood, summary_note
                FROM daily_journal_notes
                WHERE account_login = ?
                """,
                (int(account_login),),
            ).fetchall()
        return {
            r[0]: {"mood": r[1] or "Neutral", "summary_note": r[2] or ""}
            for r in rows
        }

    def upsert_daily_note(
        self,
        account_login: int,
        date_str: str,
        mood: str,
        summary_note: str,
    ) -> Dict[str, Any]:
        day_key = f"{int(account_login)}_{date_str}"
        now_ms = int(time.time() * 1000)
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO daily_journal_notes
                    (day_key, account_login, date_str, mood, summary_note, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (day_key, int(account_login), date_str, mood, summary_note, now_ms),
            )
        return {
            "day_key": day_key,
            "date_str": date_str,
            "mood": mood,
            "summary_note": summary_note,
        }


cache_service = CacheService()
