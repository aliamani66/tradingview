import os
import threading
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import duckdb

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
BACKTEST_DB_PATH = os.path.join(DATA_DIR, "backtest_m1.duckdb")

MINUTE_MS = 60_000
_COLUMNS = ("timestamp", "open", "high", "low", "close", "volume")


class BacktestStore:
    """Separate store for real 1-minute candles used by the backtest.

    Kept apart from the live chart cache so imports can never touch it.
    """

    def __init__(self, db_path: Optional[str] = None) -> None:
        db_path = db_path or BACKTEST_DB_PATH
        os.makedirs(os.path.dirname(db_path), exist_ok=True)
        self._lock = threading.Lock()
        self.db_path = db_path
        self.conn = duckdb.connect(self.db_path)
        with self._lock:
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS bt_candles_m1 (
                    symbol VARCHAR NOT NULL,
                    timestamp BIGINT NOT NULL,
                    open DOUBLE NOT NULL,
                    high DOUBLE NOT NULL,
                    low DOUBLE NOT NULL,
                    close DOUBLE NOT NULL,
                    volume DOUBLE NOT NULL,
                    PRIMARY KEY (symbol, timestamp)
                )
                """
            )

    def upsert_m1(self, symbol: str, candles: List[Dict[str, Any]]) -> int:
        if not candles:
            return 0
        ts_list: List[int] = []
        o_list: List[float] = []
        h_list: List[float] = []
        l_list: List[float] = []
        c_list: List[float] = []
        v_list: List[float] = []
        for c in candles:
            ts = int(c["timestamp"])
            if ts % MINUTE_MS != 0:
                raise ValueError(f"timestamp {ts} is not a whole minute")
            ts_list.append(ts)
            o_list.append(float(c["open"]))
            h_list.append(float(c["high"]))
            l_list.append(float(c["low"]))
            c_list.append(float(c["close"]))
            v_list.append(float(c.get("volume", 0.0)))
        with self._lock:
            self.conn.execute(
                """
                INSERT OR REPLACE INTO bt_candles_m1
                    (symbol, timestamp, open, high, low, close, volume)
                SELECT ?,
                    unnest(?::BIGINT[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::DOUBLE[]),
                    unnest(?::DOUBLE[])
                """,
                (symbol, ts_list, o_list, h_list, l_list, c_list, v_list),
            )
        return len(ts_list)

    def get_m1(self, symbol: str, from_ms: int, to_ms: int, limit: int = 50000) -> List[Dict[str, Any]]:
        with self._lock:
            result = self.conn.execute(
                """
                SELECT timestamp, open, high, low, close, volume FROM bt_candles_m1
                WHERE symbol = ? AND timestamp >= ? AND timestamp < ?
                ORDER BY timestamp ASC LIMIT ?
                """,
                [symbol, from_ms, to_ms, limit],
            ).fetchall()
        return [dict(zip(_COLUMNS, r)) for r in result]

    def coverage(self, symbol: str) -> List[Dict[str, Any]]:
        with self._lock:
            result = self.conn.execute(
                """
                SELECT timestamp // 86400000 AS d, COUNT(*) FROM bt_candles_m1
                WHERE symbol = ? GROUP BY d ORDER BY d ASC
                """,
                [symbol],
            ).fetchall()
        return [
            {"day": datetime.fromtimestamp(int(d) * 86400, tz=timezone.utc).strftime("%Y-%m-%d"),
             "bars": int(n)}
            for d, n in result
        ]

    def data_range(self, symbol: str) -> Dict[str, int]:
        with self._lock:
            first, last, bars = self.conn.execute(
                "SELECT MIN(timestamp), MAX(timestamp), COUNT(*) FROM bt_candles_m1 WHERE symbol = ?",
                [symbol],
            ).fetchone()
        if not bars:
            return {"first_ms": 0, "last_ms": 0, "bars": 0}
        return {"first_ms": int(first), "last_ms": int(last), "bars": int(bars)}

    def symbols(self) -> List[str]:
        with self._lock:
            result = self.conn.execute(
                "SELECT DISTINCT symbol FROM bt_candles_m1 ORDER BY symbol"
            ).fetchall()
        return [r[0] for r in result]

    def inventory(self) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT symbol, MIN(timestamp), MAX(timestamp), COUNT(*)
                FROM bt_candles_m1
                GROUP BY symbol
                ORDER BY symbol ASC
                """
            ).fetchall()
        return [
            {
                "symbol": str(sym),
                "first_ms": int(first),
                "last_ms": int(last),
                "bars": int(bars),
            }
            for sym, first, last, bars in rows
            if bars and int(bars) > 0
        ]

    def delete_symbol(self, symbol: str) -> int:
        with self._lock:
            n = self.conn.execute(
                "SELECT COUNT(*) FROM bt_candles_m1 WHERE symbol = ?", [symbol]
            ).fetchone()[0]
            self.conn.execute("DELETE FROM bt_candles_m1 WHERE symbol = ?", [symbol])
        return int(n)

    def close(self) -> None:
        with self._lock:
            self.conn.close()
