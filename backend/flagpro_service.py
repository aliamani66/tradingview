import gzip
import json
import os
import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
os.makedirs(DATA_DIR, exist_ok=True)
SQLITE_PATH = os.path.join(DATA_DIR, "flagpro_analytics.sqlite")

_db_lock = threading.Lock()


def _get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(SQLITE_PATH, timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


def init_flagpro_sqlite() -> None:
    with _db_lock:
        conn = _get_conn()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS flagpro_snapshots (
                    symbol TEXT PRIMARY KEY,
                    chart_tf TEXT NOT NULL,
                    total_trades INTEGER NOT NULL DEFAULT 0,
                    raw_trades INTEGER NOT NULL DEFAULT 0,
                    win_rate REAL NOT NULL DEFAULT 0.0,
                    updated_at_ms INTEGER NOT NULL,
                    payload_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS flagpro_scenarios (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    settings_json TEXT NOT NULL,
                    metrics_json TEXT NOT NULL,
                    created_at_ms INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS flagpro_sync_commands (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    command_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at_ms INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS flagpro_backtest_runs (
                    id TEXT PRIMARY KEY,
                    symbol TEXT NOT NULL,
                    from_ms INTEGER NOT NULL,
                    to_ms INTEGER NOT NULL,
                    step_sec INTEGER NOT NULL,
                    spread_pips REAL NOT NULL,
                    htf_alignment TEXT NOT NULL,
                    trades_count INTEGER NOT NULL,
                    created_at_ms INTEGER NOT NULL,
                    meta_json TEXT NOT NULL,
                    trades_gz BLOB NOT NULL
                );
                """
            )
            conn.commit()
        finally:
            conn.close()


init_flagpro_sqlite()


# ---- backtest run storage (used by backtest_api) ----

_RUN_LIST_COLUMNS = (
    "id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment, "
    "trades_count, created_at_ms, meta_json"
)


def _run_summary(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    d["meta"] = json.loads(d.pop("meta_json"))
    return d


def save_backtest_run(run: Dict[str, Any]) -> None:
    trades = run["trades"]
    blob = gzip.compress(json.dumps(trades).encode("utf-8"))
    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute(
                """
                INSERT OR REPLACE INTO flagpro_backtest_runs
                (id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment,
                 trades_count, created_at_ms, meta_json, trades_gz)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    run["id"], run["symbol"], int(run["from_ms"]), int(run["to_ms"]),
                    int(run["step_sec"]), float(run["spread_pips"]), run["htf_alignment"],
                    len(trades), int(time.time() * 1000), json.dumps(run.get("meta") or {}), blob,
                ),
            )
            conn.commit()
        finally:
            conn.close()


def list_backtest_runs(symbol: Optional[str] = None) -> List[Dict[str, Any]]:
    sql = f"SELECT {_RUN_LIST_COLUMNS} FROM flagpro_backtest_runs"
    params: tuple = ()
    if symbol:
        sql += " WHERE symbol = ?"
        params = (symbol,)
    sql += " ORDER BY created_at_ms DESC"
    with _db_lock:
        conn = _get_conn()
        try:
            return [_run_summary(r) for r in conn.execute(sql, params).fetchall()]
        finally:
            conn.close()


def get_backtest_run(run_id: str) -> Optional[Dict[str, Any]]:
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS}, trades_gz FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
        finally:
            conn.close()
    if row is None:
        return None
    d = _run_summary(row)
    d["trades"] = json.loads(gzip.decompress(d.pop("trades_gz")).decode("utf-8"))
    return d


def delete_backtest_run(run_id: str) -> bool:
    with _db_lock:
        conn = _get_conn()
        try:
            cur = conn.execute("DELETE FROM flagpro_backtest_runs WHERE id = ?", (run_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

flagpro_router = APIRouter(prefix="/api/flagpro", tags=["flagpro"])


@flagpro_router.get("/symbols")
async def list_flagpro_symbols() -> List[Dict[str, Any]]:
    with _db_lock:
        conn = _get_conn()
        try:
            rows = conn.execute(
                """
                SELECT symbol, chart_tf, total_trades, raw_trades, win_rate, updated_at_ms
                FROM flagpro_snapshots
                ORDER BY updated_at_ms DESC
                """
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


@flagpro_router.post("/snapshot")
async def save_flagpro_snapshot(payload: Dict[str, Any]) -> Dict[str, Any]:
    symbol = str(payload.get("symbol") or "").strip().upper()
    if not symbol:
        raise HTTPException(status_code=400, detail="Missing symbol")

    chart_tf = str(payload.get("chartTf") or "15m")
    stats = payload.get("stats") or {}
    total_trades = int(stats.get("totalTrades") or 0)
    win_rate = float(stats.get("winRate") or 0.0)
    raw_trades = len(payload.get("allEvaluatedTrades") or [])
    now_ms = int(time.time() * 1000)

    # Strip heavy raw ZigZag/Box polygons if needed while preserving full trade & box summary
    compact_payload = {
        "symbol": symbol,
        "chartTf": chart_tf,
        "digits": payload.get("digits", 2),
        "pointSize": payload.get("pointSize", 0.01),
        "pipSize": payload.get("pipSize", 0.1),
        "computedAtMs": payload.get("computedAtMs", now_ms),
        "minTimeMs": payload.get("minTimeMs", 0),
        "maxTimeMs": payload.get("maxTimeMs", 0),
        "stats": stats,
        "trades": payload.get("trades", []),
        "allEvaluatedTrades": payload.get("allEvaluatedTrades", []),
        "activeSettings": payload.get("activeSettings", {}),
        "updatedAtMs": now_ms,
    }
    raw_json = json.dumps(compact_payload, ensure_ascii=False)

    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute(
                """
                INSERT INTO flagpro_snapshots
                    (symbol, chart_tf, total_trades, raw_trades, win_rate, updated_at_ms, payload_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol) DO UPDATE SET
                    chart_tf = excluded.chart_tf,
                    total_trades = excluded.total_trades,
                    raw_trades = excluded.raw_trades,
                    win_rate = excluded.win_rate,
                    updated_at_ms = excluded.updated_at_ms,
                    payload_json = excluded.payload_json
                """,
                (symbol, chart_tf, total_trades, raw_trades, win_rate, now_ms, raw_json),
            )
            conn.commit()
        finally:
            conn.close()

    return {"saved": True, "symbol": symbol, "updatedAtMs": now_ms}


@flagpro_router.get("/snapshot")
async def get_flagpro_snapshot(
    symbol: Optional[str] = Query(default=None),
) -> Dict[str, Any]:
    with _db_lock:
        conn = _get_conn()
        try:
            if symbol and symbol.strip():
                row = conn.execute(
                    "SELECT payload_json, updated_at_ms FROM flagpro_snapshots WHERE symbol = ?",
                    (symbol.strip().upper(),),
                ).fetchone()
            else:
                row = conn.execute(
                    "SELECT payload_json, updated_at_ms FROM flagpro_snapshots ORDER BY updated_at_ms DESC LIMIT 1"
                ).fetchone()

            if not row:
                return {"found": False, "snapshot": None}

            data = json.loads(row["payload_json"])
            return {
                "found": True,
                "updatedAtMs": row["updated_at_ms"],
                "snapshot": data,
            }
        finally:
            conn.close()


@flagpro_router.get("/scenarios")
async def list_flagpro_scenarios() -> List[Dict[str, Any]]:
    with _db_lock:
        conn = _get_conn()
        try:
            rows = conn.execute(
                """
                SELECT id, name, description, settings_json, metrics_json, created_at_ms
                FROM flagpro_scenarios
                ORDER BY created_at_ms DESC
                """
            ).fetchall()
            out: List[Dict[str, Any]] = []
            for r in rows:
                out.append(
                    {
                        "id": r["id"],
                        "name": r["name"],
                        "description": r["description"],
                        "settingsPatch": json.loads(r["settings_json"]),
                        "metricsSummary": json.loads(r["metrics_json"]),
                        "createdAtMs": r["created_at_ms"],
                    }
                )
            return out
        finally:
            conn.close()


@flagpro_router.post("/scenarios")
async def save_flagpro_scenario(payload: Dict[str, Any]) -> Dict[str, Any]:
    sc_id = str(payload.get("id") or f"sc_{int(time.time() * 1000)}")
    name = str(payload.get("name") or "سناریوی سفارشی").strip()
    desc = str(payload.get("description") or "").strip()
    settings_json = json.dumps(payload.get("settingsPatch") or {}, ensure_ascii=False)
    metrics_json = json.dumps(payload.get("metricsSummary") or {}, ensure_ascii=False)
    created_ms = int(payload.get("createdAtMs") or int(time.time() * 1000))

    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute(
                """
                INSERT INTO flagpro_scenarios (id, name, description, settings_json, metrics_json, created_at_ms)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    description = excluded.description,
                    settings_json = excluded.settings_json,
                    metrics_json = excluded.metrics_json
                """,
                (sc_id, name, desc, settings_json, metrics_json, created_ms),
            )
            conn.commit()
        finally:
            conn.close()

    return {"saved": True, "id": sc_id}


@flagpro_router.delete("/scenarios/{scenario_id}")
async def delete_flagpro_scenario(scenario_id: str) -> Dict[str, Any]:
    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute("DELETE FROM flagpro_scenarios WHERE id = ?", (scenario_id,))
            conn.commit()
        finally:
            conn.close()
    return {"deleted": True, "id": scenario_id}


@flagpro_router.post("/command")
async def post_flagpro_sync_command(payload: Dict[str, Any]) -> Dict[str, Any]:
    cmd_type = str(payload.get("type") or "").strip()
    if not cmd_type:
        raise HTTPException(status_code=400, detail="Missing command type")
    now_ms = int(time.time() * 1000)
    data_json = json.dumps(payload.get("data") or {}, ensure_ascii=False)

    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute(
                "INSERT INTO flagpro_sync_commands (command_type, payload_json, created_at_ms) VALUES (?, ?, ?)",
                (cmd_type, data_json, now_ms),
            )
            # Keep table bounded to last 50 commands
            conn.execute(
                "DELETE FROM flagpro_sync_commands WHERE id NOT IN (SELECT id FROM flagpro_sync_commands ORDER BY id DESC LIMIT 50)"
            )
            conn.commit()
        finally:
            conn.close()

    return {"queued": True, "createdAtMs": now_ms}


@flagpro_router.get("/command")
async def poll_flagpro_sync_commands(
    after_ms: int = Query(default=0),
) -> List[Dict[str, Any]]:
    with _db_lock:
        conn = _get_conn()
        try:
            rows = conn.execute(
                "SELECT id, command_type, payload_json, created_at_ms FROM flagpro_sync_commands WHERE created_at_ms > ? ORDER BY id ASC",
                (after_ms,),
            ).fetchall()
            return [
                {
                    "id": r["id"],
                    "type": r["command_type"],
                    "data": json.loads(r["payload_json"]),
                    "createdAtMs": r["created_at_ms"],
                }
                for r in rows
            ]
        finally:
            conn.close()
