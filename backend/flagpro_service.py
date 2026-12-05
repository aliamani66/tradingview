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
                    trades_gz BLOB NOT NULL,
                    status TEXT NOT NULL DEFAULT 'completed',
                    completed_until_ms INTEGER NOT NULL DEFAULT 0,
                    chunk_days INTEGER NOT NULL DEFAULT 0,
                    chunks_done INTEGER NOT NULL DEFAULT 0,
                    chunks_total INTEGER NOT NULL DEFAULT 0,
                    updated_at_ms INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS flagpro_backtest_chunks (
                    run_id TEXT NOT NULL,
                    chunk_idx INTEGER NOT NULL,
                    from_ms INTEGER NOT NULL,
                    to_ms INTEGER NOT NULL,
                    trades_count INTEGER NOT NULL,
                    created_at_ms INTEGER NOT NULL,
                    trades_gz BLOB NOT NULL,
                    PRIMARY KEY (run_id, chunk_idx)
                );
                """
            )
            existing_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(flagpro_backtest_runs)").fetchall()
            }
            migrations = [
                ("status", "TEXT NOT NULL DEFAULT 'completed'"),
                ("completed_until_ms", "INTEGER NOT NULL DEFAULT 0"),
                ("chunk_days", "INTEGER NOT NULL DEFAULT 0"),
                ("chunks_done", "INTEGER NOT NULL DEFAULT 0"),
                ("chunks_total", "INTEGER NOT NULL DEFAULT 0"),
                ("updated_at_ms", "INTEGER NOT NULL DEFAULT 0"),
            ]
            for col_name, col_def in migrations:
                if col_name not in existing_cols:
                    conn.execute(
                        f"ALTER TABLE flagpro_backtest_runs ADD COLUMN {col_name} {col_def}"
                    )
            conn.execute(
                """
                UPDATE flagpro_backtest_runs
                SET completed_until_ms = to_ms
                WHERE status = 'completed' AND completed_until_ms = 0 AND to_ms > 0
                """
            )
            conn.commit()
        finally:
            conn.close()


init_flagpro_sqlite()


# ---- backtest run storage (used by backtest_api) ----

_RUN_LIST_COLUMNS = (
    "id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment, "
    "trades_count, created_at_ms, meta_json, "
    "status, completed_until_ms, chunk_days, chunks_done, chunks_total, updated_at_ms"
)
_VALID_RUN_STATUSES = {"running", "paused", "completed", "error"}


def _run_summary(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    d["meta"] = json.loads(d.pop("meta_json"))
    return d


def stitch_chunk_trades(chunks_trades: List[List[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    by_key: Dict[str, Dict[str, Any]] = {}
    unkeyed: List[Dict[str, Any]] = []
    for chunk_list in chunks_trades:
        if not isinstance(chunk_list, list):
            continue
        for t in chunk_list:
            if not isinstance(t, dict):
                continue
            if t.get("boundaryTruncated") is True:
                continue
            key = str(t.get("nodeKey") or t.get("id") or "").strip()
            if not key:
                unkeyed.append(t)
                continue
            prev = by_key.get(key)
            if prev is None:
                by_key[key] = t
            else:
                cur_entry = int(t.get("entryTimeMs") or 0)
                prev_entry = int(prev.get("entryTimeMs") or 0)
                if cur_entry < prev_entry:
                    by_key[key] = t
    merged = list(by_key.values()) + unkeyed
    merged.sort(
        key=lambda t: (
            int(t.get("entryTimeMs") or 0),
            str(t.get("nodeKey") or t.get("id") or ""),
        )
    )
    return merged


def save_backtest_run(run: Dict[str, Any]) -> None:
    trades = run["trades"]
    blob = gzip.compress(json.dumps(trades).encode("utf-8"))
    now_ms = int(time.time() * 1000)
    to_ms = int(run["to_ms"])
    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute("DELETE FROM flagpro_backtest_chunks WHERE run_id = ?", (run["id"],))
            conn.execute(
                """
                INSERT OR REPLACE INTO flagpro_backtest_runs
                (id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment,
                 trades_count, created_at_ms, meta_json, trades_gz,
                 status, completed_until_ms, chunk_days, chunks_done, chunks_total, updated_at_ms)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, 0, 1, 1, ?)
                """,
                (
                    run["id"], run["symbol"], int(run["from_ms"]), to_ms,
                    int(run["step_sec"]), float(run["spread_pips"]), run["htf_alignment"],
                    len(trades), now_ms, json.dumps(run.get("meta") or {}), blob,
                    to_ms, now_ms,
                ),
            )
            conn.commit()
        finally:
            conn.close()


def start_backtest_run(run: Dict[str, Any]) -> Dict[str, Any]:
    now_ms = int(time.time() * 1000)
    run_id = str(run["id"]).strip()
    from_ms = int(run["from_ms"])
    to_ms = int(run["to_ms"])
    chunk_days = max(0, int(run.get("chunk_days") or 0))
    chunks_total = max(0, int(run.get("chunks_total") or 0))
    meta_json = json.dumps(run.get("meta") or {})
    empty_blob = gzip.compress(b"[]")

    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute("DELETE FROM flagpro_backtest_chunks WHERE run_id = ?", (run_id,))
            conn.execute(
                """
                INSERT OR REPLACE INTO flagpro_backtest_runs
                (id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment,
                 trades_count, created_at_ms, meta_json, trades_gz,
                 status, completed_until_ms, chunk_days, chunks_done, chunks_total, updated_at_ms)
                VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'running', ?, ?, 0, ?, ?)
                """,
                (
                    run_id,
                    run["symbol"],
                    from_ms,
                    to_ms,
                    int(run["step_sec"]),
                    float(run["spread_pips"]),
                    run["htf_alignment"],
                    now_ms,
                    meta_json,
                    empty_blob,
                    from_ms,
                    chunk_days,
                    chunks_total,
                    now_ms,
                ),
            )
            conn.commit()
            row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS} FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            assert row is not None
            return _run_summary(row)
        finally:
            conn.close()


def save_backtest_chunk(run_id: str, chunk: Dict[str, Any]) -> Dict[str, Any]:
    trades = chunk.get("trades")
    if not isinstance(trades, list):
        raise ValueError("trades must be a list")
    chunk_idx = int(chunk["chunk_idx"])
    c_from = int(chunk["from_ms"])
    c_to = int(chunk["to_ms"])
    now_ms = int(time.time() * 1000)
    blob = gzip.compress(json.dumps(trades).encode("utf-8"))
    meta_patch = chunk.get("meta_patch")

    with _db_lock:
        conn = _get_conn()
        try:
            run_row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS} FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            if run_row is None:
                raise KeyError(run_id)

            conn.execute(
                """
                INSERT OR REPLACE INTO flagpro_backtest_chunks
                (run_id, chunk_idx, from_ms, to_ms, trades_count, created_at_ms, trades_gz)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (run_id, chunk_idx, c_from, c_to, len(trades), now_ms, blob),
            )

            chunk_rows = conn.execute(
                """
                SELECT to_ms, trades_gz
                FROM flagpro_backtest_chunks
                WHERE run_id = ?
                ORDER BY chunk_idx ASC
                """,
                (run_id,),
            ).fetchall()

            chunks_done = len(chunk_rows)
            completed_until_ms = max(
                int(run_row["completed_until_ms"] or 0),
                max((int(r["to_ms"]) for r in chunk_rows), default=c_to),
            )
            stitched = stitch_chunk_trades(
                [json.loads(gzip.decompress(r["trades_gz"]).decode("utf-8")) for r in chunk_rows]
            )
            stitched_count = len(stitched)

            meta = json.loads(run_row["meta_json"])
            if isinstance(meta_patch, dict):
                meta.update(meta_patch)

            conn.execute(
                """
                UPDATE flagpro_backtest_runs
                SET completed_until_ms = ?,
                    chunks_done = ?,
                    trades_count = ?,
                    meta_json = ?,
                    updated_at_ms = ?
                WHERE id = ?
                """,
                (
                    completed_until_ms,
                    chunks_done,
                    stitched_count,
                    json.dumps(meta),
                    now_ms,
                    run_id,
                ),
            )
            conn.commit()
            return {
                "saved": True,
                "chunks_done": chunks_done,
                "completed_until_ms": completed_until_ms,
                "trades_count": stitched_count,
            }
        finally:
            conn.close()


def update_backtest_run_status(
    run_id: str,
    status: str,
    meta_patch: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    if status not in _VALID_RUN_STATUSES:
        raise ValueError(f"Invalid status: {status}")
    now_ms = int(time.time() * 1000)
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS} FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            if row is None:
                return None
            meta = json.loads(row["meta_json"])
            if isinstance(meta_patch, dict):
                meta.update(meta_patch)
            conn.execute(
                """
                UPDATE flagpro_backtest_runs
                SET status = ?, meta_json = ?, updated_at_ms = ?
                WHERE id = ?
                """,
                (status, json.dumps(meta), now_ms, run_id),
            )
            conn.commit()
            updated = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS} FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            assert updated is not None
            return _run_summary(updated)
        finally:
            conn.close()


def finalize_backtest_run(
    run_id: str,
    early_finalize: bool = False,
    meta_patch: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    now_ms = int(time.time() * 1000)
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS}, trades_gz FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            if row is None:
                return None

            chunk_rows = conn.execute(
                """
                SELECT to_ms, trades_gz
                FROM flagpro_backtest_chunks
                WHERE run_id = ?
                ORDER BY chunk_idx ASC
                """,
                (run_id,),
            ).fetchall()

            if chunk_rows:
                stitched = stitch_chunk_trades(
                    [json.loads(gzip.decompress(r["trades_gz"]).decode("utf-8")) for r in chunk_rows]
                )
                final_blob = gzip.compress(json.dumps(stitched).encode("utf-8"))
                trades_count = len(stitched)
                chunks_done = len(chunk_rows)
                max_chunk_to = max(int(r["to_ms"]) for r in chunk_rows)
                completed_until_ms = max(int(row["completed_until_ms"] or 0), max_chunk_to)
            else:
                final_blob = row["trades_gz"]
                trades_count = int(row["trades_count"])
                chunks_done = int(row["chunks_done"])
                completed_until_ms = int(row["completed_until_ms"] or row["to_ms"])

            from_ms = int(row["from_ms"])
            final_to_ms = int(row["to_ms"])
            final_chunks_total = int(row["chunks_total"])
            if early_finalize:
                if completed_until_ms > from_ms:
                    final_to_ms = completed_until_ms
                final_chunks_total = chunks_done
            else:
                completed_until_ms = final_to_ms

            meta = json.loads(row["meta_json"])
            if isinstance(meta_patch, dict):
                meta.update(meta_patch)

            conn.execute(
                """
                UPDATE flagpro_backtest_runs
                SET to_ms = ?,
                    trades_count = ?,
                    trades_gz = ?,
                    status = 'completed',
                    completed_until_ms = ?,
                    chunks_done = ?,
                    chunks_total = ?,
                    meta_json = ?,
                    updated_at_ms = ?
                WHERE id = ?
                """,
                (
                    final_to_ms,
                    trades_count,
                    final_blob,
                    completed_until_ms,
                    chunks_done,
                    final_chunks_total,
                    json.dumps(meta),
                    now_ms,
                    run_id,
                ),
            )
            conn.execute("DELETE FROM flagpro_backtest_chunks WHERE run_id = ?", (run_id,))
            conn.commit()
            return {
                "finalized": True,
                "id": run_id,
                "trades_count": trades_count,
                "to_ms": final_to_ms,
                "chunks_done": chunks_done,
                "chunks_total": final_chunks_total,
            }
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
            if row is None:
                return None
            chunk_rows = conn.execute(
                """
                SELECT trades_gz
                FROM flagpro_backtest_chunks
                WHERE run_id = ?
                ORDER BY chunk_idx ASC
                """,
                (run_id,),
            ).fetchall()
        finally:
            conn.close()
    d = _run_summary(row)
    raw_blob = d.pop("trades_gz")
    if chunk_rows:
        d["trades"] = stitch_chunk_trades(
            [json.loads(gzip.decompress(r["trades_gz"]).decode("utf-8")) for r in chunk_rows]
        )
    else:
        d["trades"] = json.loads(gzip.decompress(raw_blob).decode("utf-8"))
    return d


def delete_backtest_run(run_id: str) -> bool:
    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute("DELETE FROM flagpro_backtest_chunks WHERE run_id = ?", (run_id,))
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

