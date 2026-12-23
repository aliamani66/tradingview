from contextlib import closing, contextmanager
import gzip
import json
import math
import os
import sqlite3
import threading
import time
import uuid
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
os.makedirs(DATA_DIR, exist_ok=True)
SQLITE_PATH = os.getenv("FLAGPRO_SQLITE_PATH") or os.path.join(DATA_DIR, "flagpro_analytics.sqlite")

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
                    trade_keys_json TEXT,
                    PRIMARY KEY (run_id, chunk_idx)
                );

                CREATE TABLE IF NOT EXISTS flagpro_backtest_carry (
                    run_id TEXT PRIMARY KEY,
                    carry_gz BLOB NOT NULL
                );

                CREATE TABLE IF NOT EXISTS flagpro_backtest_pages (
                    run_id TEXT NOT NULL,
                    page_idx INTEGER NOT NULL,
                    trades_count INTEGER NOT NULL,
                    page_gz BLOB NOT NULL,
                    PRIMARY KEY (run_id, page_idx)
                );

                CREATE TABLE IF NOT EXISTS flagpro_backtest_presets (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    symbol TEXT NOT NULL DEFAULT '',
                    step_sec INTEGER NOT NULL DEFAULT 60,
                    spread_pips REAL NOT NULL DEFAULT 0.8,
                    htf_alignment TEXT NOT NULL DEFAULT 'ny_close',
                    config_json TEXT NOT NULL,
                    created_at_ms INTEGER NOT NULL,
                    updated_at_ms INTEGER NOT NULL
                );

                CREATE UNIQUE INDEX IF NOT EXISTS idx_flagpro_backtest_presets_name
                ON flagpro_backtest_presets (LOWER(TRIM(name)));

                CREATE TABLE IF NOT EXISTS flagpro_backtest_warmup_cache (
                    cache_key TEXT PRIMARY KEY,
                    timelines_gz BLOB NOT NULL,
                    node_count INTEGER NOT NULL,
                    created_at_ms INTEGER NOT NULL,
                    last_used_ms INTEGER NOT NULL
                );
                """
            )
            chunk_cols = conn.execute("PRAGMA table_info(flagpro_backtest_chunks)").fetchall()
            if not any(r["name"] == "trade_keys_json" for r in chunk_cols):
                conn.execute("ALTER TABLE flagpro_backtest_chunks ADD COLUMN trade_keys_json TEXT")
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
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS flagpro_pattern_lab_runs (
                    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, symbol TEXT NOT NULL,
                    profile_signature TEXT NOT NULL, status TEXT NOT NULL, preview_only INTEGER NOT NULL,
                    selected_count INTEGER NOT NULL, net_money REAL NOT NULL, max_dd_money REAL NOT NULL,
                    created_at_ms INTEGER NOT NULL, config_json TEXT NOT NULL, result_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS pl_runs_time ON flagpro_pattern_lab_runs(run_id, created_at_ms DESC);
                CREATE TABLE IF NOT EXISTS flagpro_pattern_lab_checkpoints (
                    pl_run_id TEXT NOT NULL, unit_key TEXT NOT NULL, payload_json TEXT NOT NULL,
                    completed_at_ms INTEGER NOT NULL, PRIMARY KEY(pl_run_id, unit_key)
                );
            """)
            columns = {r["name"] for r in conn.execute("PRAGMA table_info(flagpro_pattern_lab_runs)")}
            for name, spec in [("units_done", "INTEGER NOT NULL DEFAULT 0"),
                               ("units_total", "INTEGER NOT NULL DEFAULT 0"),
                               ("algorithm_version", "TEXT NOT NULL DEFAULT 'pl-v1'")]:
                if name not in columns:
                    conn.execute(f"ALTER TABLE flagpro_pattern_lab_runs ADD COLUMN {name} {spec}")
            migrated_bytes = _migrate_inline_carry(conn)
            conn.commit()
            if migrated_bytes > 10_000_000:
                conn.execute("VACUUM")
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            conn.close()


_CARRY_META_KEYS = ("htfCarry", "nodeCarry")


def _split_carry_meta(meta: Optional[Dict[str, Any]]) -> tuple[Dict[str, Any], Dict[str, Any]]:
    if not isinstance(meta, dict):
        return {}, {}
    slim: Dict[str, Any] = {}
    carry: Dict[str, Any] = {}
    for k, v in meta.items():
        if k in _CARRY_META_KEYS:
            carry[k] = v
        else:
            slim[k] = v
    return slim, carry


def _load_carry(conn: sqlite3.Connection, run_id: str) -> Dict[str, Any]:
    row = conn.execute(
        "SELECT carry_gz FROM flagpro_backtest_carry WHERE run_id = ?",
        (run_id,),
    ).fetchone()
    if row is None or not row["carry_gz"]:
        return {}
    loaded = json.loads(gzip.decompress(row["carry_gz"]).decode("utf-8"))
    return loaded if isinstance(loaded, dict) else {}


def _upsert_carry(conn: sqlite3.Connection, run_id: str, carry_patch: Dict[str, Any]) -> None:
    if not carry_patch:
        return
    merged = {} if all(k in carry_patch for k in _CARRY_META_KEYS) else _load_carry(conn, run_id)
    merged.update(carry_patch)
    blob = gzip.compress(json.dumps(merged, separators=(",", ":")).encode("utf-8"), compresslevel=1)
    conn.execute(
        """
        INSERT OR REPLACE INTO flagpro_backtest_carry (run_id, carry_gz)
        VALUES (?, ?)
        """,
        (run_id, blob),
    )


def _migrate_inline_carry(conn: sqlite3.Connection) -> int:
    rows = conn.execute(
        """
        SELECT id, status, meta_json
        FROM flagpro_backtest_runs
        WHERE meta_json LIKE '%"htfCarry"%' OR meta_json LIKE '%"nodeCarry"%'
        """
    ).fetchall()
    freed_bytes = 0
    for r in rows:
        raw = r["meta_json"] or "{}"
        meta = json.loads(raw)
        slim, carry = _split_carry_meta(meta)
        if not carry:
            continue
        if r["status"] != "completed":
            _upsert_carry(conn, r["id"], carry)
        slim_json = json.dumps(slim)
        freed_bytes += max(0, len(raw) - len(slim_json))
        conn.execute(
            "UPDATE flagpro_backtest_runs SET meta_json = ? WHERE id = ?",
            (slim_json, r["id"]),
        )
    return freed_bytes


init_flagpro_sqlite()


# ---- backtest run storage (used by backtest_api) ----

_RUN_LIST_COLUMNS = (
    "id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment, "
    "trades_count, created_at_ms, meta_json, "
    "status, completed_until_ms, chunk_days, chunks_done, chunks_total, updated_at_ms"
)
_VALID_RUN_STATUSES = {"running", "paused", "completed", "error"}
TRADES_PAGE_SIZE = 5000
_EMPTY_ARRAY_GZ = gzip.compress(b"[]")
_page_build_lock = threading.Lock()


def _encode_json_bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _compress_json_bytes(value: Any, compresslevel: int = 1) -> bytes:
    return gzip.compress(_encode_json_bytes(value), compresslevel=compresslevel)


def _write_run_pages(
    conn: sqlite3.Connection,
    run_id: str,
    trades: List[Dict[str, Any]],
    compresslevel: int = 1,
    page_size: Optional[int] = None,
) -> int:
    conn.execute("DELETE FROM flagpro_backtest_pages WHERE run_id = ?", (run_id,))
    if not trades:
        return 0
    step = max(1, int(page_size if page_size is not None else TRADES_PAGE_SIZE))
    page_idx = 0
    for offset in range(0, len(trades), step):
        chunk = trades[offset : offset + step]
        conn.execute(
            """INSERT INTO flagpro_backtest_pages (run_id, page_idx, trades_count, page_gz)
               VALUES (?, ?, ?, ?)""",
            (run_id, page_idx, len(chunk), _compress_json_bytes(chunk, compresslevel=compresslevel)),
        )
        page_idx += 1
    return page_idx


def _run_summary(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    d["meta"] = json.loads(d.pop("meta_json"))
    return d


def _trade_key(trade: Dict[str, Any]) -> str:
    return str(trade.get("nodeKey") or trade.get("id") or "").strip()


def _chunk_keys(trades: List[Dict[str, Any]]) -> List[str]:
    # Keep one empty string per anonymous trade. Only named trades deduplicate.
    return [_trade_key(t) for t in trades if isinstance(t, dict) and t.get("boundaryTruncated") is not True]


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
            key = _trade_key(t)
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


_chunk_key_acc: Dict[str, tuple[int, set[str], int]] = {}


def save_backtest_run(run: Dict[str, Any]) -> None:
    trades = run["trades"]
    now_ms = int(time.time() * 1000)
    to_ms = int(run["to_ms"])
    slim_meta, _ = _split_carry_meta(run.get("meta"))
    with _db_lock:
        _chunk_key_acc.pop(run["id"], None)
        conn = _get_conn()
        try:
            conn.execute("DELETE FROM flagpro_backtest_chunks WHERE run_id = ?", (run["id"],))
            conn.execute("DELETE FROM flagpro_backtest_carry WHERE run_id = ?", (run["id"],))
            _write_run_pages(conn, run["id"], trades, compresslevel=3 if len(trades) > TRADES_PAGE_SIZE else 1)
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
                    len(trades), now_ms, json.dumps(slim_meta), _EMPTY_ARRAY_GZ,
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
    slim_meta, carry_meta = _split_carry_meta(run.get("meta"))
    meta_json = json.dumps(slim_meta)
    empty_blob = gzip.compress(b"[]")

    with _db_lock:
        _chunk_key_acc.pop(run_id, None)
        conn = _get_conn()
        try:
            conn.execute("DELETE FROM flagpro_backtest_chunks WHERE run_id = ?", (run_id,))
            conn.execute("DELETE FROM flagpro_backtest_carry WHERE run_id = ?", (run_id,))
            conn.execute("DELETE FROM flagpro_backtest_pages WHERE run_id = ?", (run_id,))
            if carry_meta:
                _upsert_carry(conn, run_id, carry_meta)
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
    blob = _compress_json_bytes(trades, compresslevel=1)
    chunk_keys = _chunk_keys(trades)
    keys_json = json.dumps(chunk_keys)
    meta_patch = chunk.get("meta_patch")
    slim_patch, carry_patch = _split_carry_meta(meta_patch)

    with _db_lock:
        conn = _get_conn()
        try:
            run_row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS} FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            if run_row is None:
                raise KeyError(run_id)
            if str(run_row["status"] or "") == "completed":
                raise ValueError("run already finalized")

            existing_chunk = conn.execute(
                "SELECT 1 FROM flagpro_backtest_chunks WHERE run_id = ? AND chunk_idx = ?",
                (run_id, chunk_idx),
            ).fetchone()

            conn.execute(
                """
                INSERT OR REPLACE INTO flagpro_backtest_chunks
                (run_id, chunk_idx, from_ms, to_ms, trades_count, created_at_ms, trades_gz, trade_keys_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (run_id, chunk_idx, c_from, c_to, len(trades), now_ms, blob, keys_json),
            )

            cached = _chunk_key_acc.get(run_id)
            if (
                existing_chunk is None
                and cached is not None
                and cached[0] == chunk_idx
                and int(run_row["chunks_done"] or 0) == chunk_idx
            ):
                chunks_done = chunk_idx + 1
                completed_until_ms = max(int(run_row["completed_until_ms"] or 0), c_to)
                seen, anonymous = cached[1], cached[2]
                anonymous += chunk_keys.count("")
                seen.update(chunk_keys)
                seen.discard("")
                _chunk_key_acc[run_id] = (chunks_done, seen, anonymous)
                stitched_count = len(seen) + anonymous
            else:
                chunk_rows = conn.execute(
                    """
                    SELECT chunk_idx, to_ms, trade_keys_json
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
                # Only finalization/partial viewing needs full passports and exit tracks.
                # Index old chunks once, inside the same transaction as the new checkpoint.
                seen = set()
                anonymous = 0
                contiguous = True
                for pos, row in enumerate(chunk_rows):
                    if int(row["chunk_idx"]) != pos:
                        contiguous = False
                    if row["trade_keys_json"] is None:
                        ref = (run_id, row["chunk_idx"])
                        old = conn.execute(
                            "SELECT trades_gz FROM flagpro_backtest_chunks WHERE run_id=? AND chunk_idx=?", ref
                        ).fetchone()
                        keys = _chunk_keys(json.loads(gzip.decompress(old["trades_gz"])))
                        conn.execute(
                            "UPDATE flagpro_backtest_chunks SET trade_keys_json=? WHERE run_id=? AND chunk_idx=?",
                            (json.dumps(keys), *ref),
                        )
                    else:
                        keys = json.loads(row["trade_keys_json"])
                    anonymous += keys.count("")
                    seen.update(keys)
                seen.discard("")
                stitched_count = len(seen) + anonymous
                if contiguous:
                    _chunk_key_acc[run_id] = (chunks_done, seen, anonymous)
                else:
                    _chunk_key_acc.pop(run_id, None)

            meta, old_carry = _split_carry_meta(json.loads(run_row["meta_json"]))
            if slim_patch:
                meta.update(slim_patch)
            merged_carry = {**old_carry, **carry_patch}
            if merged_carry:
                _upsert_carry(conn, run_id, merged_carry)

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
    slim_patch, carry_patch = _split_carry_meta(meta_patch)
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS} FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            if row is None:
                return None
            meta, old_carry = _split_carry_meta(json.loads(row["meta_json"]))
            if slim_patch:
                meta.update(slim_patch)
            merged_carry = {**old_carry, **carry_patch}
            if merged_carry:
                _upsert_carry(conn, run_id, merged_carry)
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
    slim_patch, _ = _split_carry_meta(meta_patch)
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS}, trades_gz FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            if row is None:
                return None

            existing_meta, _ = _split_carry_meta(json.loads(row["meta_json"]))
            if str(row["status"] or "") == "completed":
                conn.execute("DELETE FROM flagpro_backtest_chunks WHERE run_id = ?", (run_id,))
                conn.execute("DELETE FROM flagpro_backtest_carry WHERE run_id = ?", (run_id,))
                conn.commit()
                return {
                    "finalized": True,
                    "already_finalized": True,
                    "id": run_id,
                    "trades_count": int(row["trades_count"]),
                    "to_ms": int(row["to_ms"]),
                    "chunks_done": int(row["chunks_done"]),
                    "chunks_total": int(row["chunks_total"]),
                    "partial": bool(existing_meta.get("partial")),
                }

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
                _write_run_pages(conn, run_id, stitched, compresslevel=3)
                final_blob = _EMPTY_ARRAY_GZ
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
            original_to_ms = int(row["to_ms"])
            original_chunks_total = int(row["chunks_total"] or 0)
            final_to_ms = original_to_ms
            final_chunks_total = original_chunks_total
            is_partial = bool(early_finalize) or (
                original_chunks_total > 0 and chunks_done < original_chunks_total
            )
            if early_finalize:
                if completed_until_ms > from_ms:
                    final_to_ms = completed_until_ms
                final_chunks_total = chunks_done
            else:
                completed_until_ms = final_to_ms

            meta = dict(existing_meta)
            if slim_patch:
                meta.update(slim_patch)
            if is_partial:
                meta["partial"] = True
                meta["originalToMs"] = original_to_ms
                meta["originalChunksTotal"] = original_chunks_total
                meta["finalizedChunksDone"] = chunks_done
            else:
                meta.pop("partial", None)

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
            conn.execute("DELETE FROM flagpro_backtest_carry WHERE run_id = ?", (run_id,))
            _chunk_key_acc.pop(run_id, None)
            conn.commit()
            return {
                "finalized": True,
                "id": run_id,
                "trades_count": trades_count,
                "to_ms": final_to_ms,
                "chunks_done": chunks_done,
                "chunks_total": final_chunks_total,
                "partial": is_partial,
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


_DAY_MS = 86_400_000


def _closed_carry_grace_ms(tf: str) -> Optional[int]:
    if tf in ("1D", "1W"):
        return None
    if tf == "4h":
        return 14 * _DAY_MS
    if tf == "1h":
        return 3 * _DAY_MS
    return _DAY_MS


def _compact_intervals_for_carry(intervals: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    n = len(intervals)
    if n <= 2:
        return intervals
    last_idx = n - 1
    last_iv = intervals[last_idx]
    last_buy = last_iv.get("isBuy")
    chain_start_idx = last_idx
    for i in range(last_idx - 1, -1, -1):
        prev_iv = intervals[i]
        next_iv = intervals[i + 1]
        if prev_iv.get("isBuy") == last_buy and prev_iv.get("toMs") == next_iv.get("fromMs"):
            chain_start_idx = i
        else:
            break
    head = intervals[0]
    if chain_start_idx == 0:
        return [{**head, "toMs": last_iv.get("fromMs"), "isBuy": last_buy}, last_iv]
    if chain_start_idx == last_idx:
        return [head, last_iv]
    chain_iv = intervals[chain_start_idx]
    return [head, {**chain_iv, "toMs": last_iv.get("fromMs"), "isBuy": last_buy}, last_iv]


def _prune_node_carry_if_bloated(carry: Dict[str, Any], as_of_ms: int) -> tuple[Dict[str, Any], bool]:
    node_carry = carry.get("nodeCarry")
    if not isinstance(node_carry, dict):
        return carry, False
    timelines = node_carry.get("timelines")
    if not isinstance(timelines, list) or len(timelines) <= 5000:
        return carry, False
    if not all(isinstance(t, dict) and isinstance(t.get("intervals"), list) and t["intervals"] for t in timelines):
        return carry, False

    by_box_id: Dict[str, Dict[str, Any]] = {}
    open_seeds: List[str] = []
    for tl in timelines:
        last_iv = tl["intervals"][-1]
        box = last_iv.get("box") if isinstance(last_iv.get("box"), dict) else {}
        box_id = box.get("id")
        if box_id:
            by_box_id[box_id] = tl
        if last_iv.get("toMs") is None:
            sp_id = box.get("swapParentBoxId")
            rs_id = box.get("rsParentBoxId")
            if sp_id:
                open_seeds.append(sp_id)
            if rs_id:
                open_seeds.append(rs_id)

    ancestor_ids: set[str] = set()
    frontier = open_seeds
    for _ in range(8):
        if not frontier:
            break
        next_frontier: List[str] = []
        for bid in frontier:
            if not bid or bid in ancestor_ids:
                continue
            ancestor_ids.add(bid)
            anc_tl = by_box_id.get(bid)
            if not anc_tl:
                continue
            anc_box = anc_tl["intervals"][-1].get("box") or {}
            if anc_box.get("swapParentBoxId"):
                next_frontier.append(anc_box["swapParentBoxId"])
            if anc_box.get("rsParentBoxId"):
                next_frontier.append(anc_box["rsParentBoxId"])
        frontier = next_frontier

    pruned: List[Dict[str, Any]] = []
    for tl in timelines:
        ivs = tl["intervals"]
        last_iv = ivs[-1]
        to_ms = last_iv.get("toMs")
        box = last_iv.get("box") if isinstance(last_iv.get("box"), dict) else {}
        is_open = to_ms is None
        is_anc = bool(box.get("id") and box["id"] in ancestor_ids)
        grace = _closed_carry_grace_ms(str(tl.get("tf") or ""))
        is_recent_closed = to_ms is not None and (grace is None or int(to_ms) >= as_of_ms - grace)
        if not is_open and not is_anc and not is_recent_closed:
            continue
        compacted = _compact_intervals_for_carry(ivs)
        pruned.append(tl if compacted is ivs else {**tl, "intervals": compacted})

    updated_nc = {**node_carry, "timelines": pruned}
    return {**carry, "nodeCarry": updated_nc}, True


def ensure_backtest_run_pages(run_id: str) -> Optional[Dict[str, Any]]:
    page_size = max(1, int(TRADES_PAGE_SIZE))
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                "SELECT status, trades_count, trades_gz FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            if row is None:
                return None
            status = str(row["status"] or "completed")
            if status != "completed":
                return {
                    "run_id": run_id,
                    "total_trades": int(row["trades_count"] or 0),
                    "total_pages": 0,
                    "page_size": page_size,
                    "cached": False,
                    "use_full_run": True,
                }
            agg = conn.execute(
                "SELECT COUNT(*) AS cnt, COALESCE(SUM(trades_count), 0) AS total FROM flagpro_backtest_pages WHERE run_id = ?",
                (run_id,),
            ).fetchone()
            page_count = int(agg["cnt"] or 0)
            if page_count > 0:
                return {
                    "run_id": run_id,
                    "total_trades": int(agg["total"] or 0),
                    "total_pages": page_count,
                    "page_size": page_size,
                    "cached": True,
                    "use_full_run": False,
                }
            raw_blob = row["trades_gz"]
            trades_count = int(row["trades_count"] or 0)
            if trades_count == 0 or not raw_blob:
                return {
                    "run_id": run_id,
                    "total_trades": 0,
                    "total_pages": 0,
                    "page_size": page_size,
                    "cached": True,
                    "use_full_run": False,
                }
        finally:
            conn.close()

    # Lazily index legacy single-blob completed runs outside `_db_lock` so other API calls stay responsive.
    with _page_build_lock:
        with _db_lock:
            conn = _get_conn()
            try:
                agg = conn.execute(
                    "SELECT COUNT(*) AS cnt, COALESCE(SUM(trades_count), 0) AS total FROM flagpro_backtest_pages WHERE run_id = ?",
                    (run_id,),
                ).fetchone()
                if int(agg["cnt"] or 0) > 0:
                    return {
                        "run_id": run_id,
                        "total_trades": int(agg["total"] or 0),
                        "total_pages": int(agg["cnt"] or 0),
                        "page_size": page_size,
                        "cached": True,
                        "use_full_run": False,
                    }
            finally:
                conn.close()

        trades = json.loads(gzip.decompress(raw_blob).decode("utf-8"))
        if not isinstance(trades, list) or not trades:
            return {
                "run_id": run_id,
                "total_trades": 0,
                "total_pages": 0,
                "page_size": page_size,
                "cached": True,
                "use_full_run": False,
            }
        rows_to_insert = []
        page_idx = 0
        for offset in range(0, len(trades), page_size):
            chunk = trades[offset : offset + page_size]
            rows_to_insert.append(
                (run_id, page_idx, len(chunk), _compress_json_bytes(chunk, compresslevel=1))
            )
            page_idx += 1

        with _db_lock:
            conn = _get_conn()
            try:
                exists = conn.execute(
                    "SELECT status FROM flagpro_backtest_runs WHERE id = ?",
                    (run_id,),
                ).fetchone()
                if exists is None:
                    return None
                conn.execute("DELETE FROM flagpro_backtest_pages WHERE run_id = ?", (run_id,))
                conn.executemany(
                    """
                    INSERT INTO flagpro_backtest_pages (run_id, page_idx, trades_count, page_gz)
                    VALUES (?, ?, ?, ?)
                    """,
                    rows_to_insert,
                )
                conn.commit()
            finally:
                conn.close()

        return {
            "run_id": run_id,
            "total_trades": len(trades),
            "total_pages": page_idx,
            "page_size": page_size,
            "cached": False,
            "use_full_run": False,
        }


def get_backtest_run_page_gz(run_id: str, page_idx: int) -> Optional[bytes]:
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                "SELECT page_gz FROM flagpro_backtest_pages WHERE run_id = ? AND page_idx = ?",
                (run_id, int(page_idx)),
            ).fetchone()
            return bytes(row["page_gz"]) if row is not None and row["page_gz"] is not None else None
        finally:
            conn.close()


def get_backtest_run_raw(
    run_id: str,
    include_carry: bool = True,
    include_trades: bool = True,
) -> Optional[Dict[str, Any]]:
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                f"SELECT {_RUN_LIST_COLUMNS}, trades_gz FROM flagpro_backtest_runs WHERE id = ?",
                (run_id,),
            ).fetchone()
            if row is None:
                return None
            page_rows = (
                conn.execute(
                    """
                    SELECT page_gz
                    FROM flagpro_backtest_pages
                    WHERE run_id = ?
                    ORDER BY page_idx ASC
                    """,
                    (run_id,),
                ).fetchall()
                if include_trades
                else []
            )
            chunk_rows = (
                conn.execute(
                    """
                    SELECT trades_gz
                    FROM flagpro_backtest_chunks
                    WHERE run_id = ?
                    ORDER BY chunk_idx ASC
                    """,
                    (run_id,),
                ).fetchall()
                if include_trades and not page_rows
                else []
            )
            carry = _load_carry(conn, run_id) if include_carry else {}
            if carry:
                as_of_ms = int(row["completed_until_ms"] or row["to_ms"] or 0)
                carry, pruned_changed = _prune_node_carry_if_bloated(carry, as_of_ms)
                if pruned_changed:
                    blob = _compress_json_bytes(carry, compresslevel=1)
                    conn.execute(
                        "INSERT OR REPLACE INTO flagpro_backtest_carry (run_id, carry_gz) VALUES (?, ?)",
                        (run_id, blob),
                    )
                    conn.commit()
        finally:
            conn.close()
    d = _run_summary(row)
    if carry:
        d["meta"] = {**d["meta"], **carry}
    raw_blob = d.pop("trades_gz")
    if not include_trades:
        return {"summary": d, "trades_json": b"[]"}
    if page_rows:
        return {"summary": d, "page_gz_list": [bytes(r["page_gz"]) for r in page_rows]}
    if chunk_rows:
        stitched = stitch_chunk_trades(
            [json.loads(gzip.decompress(r["trades_gz"]).decode("utf-8")) for r in chunk_rows]
        )
        return {"summary": d, "trades_json": _encode_json_bytes(stitched)}
    if raw_blob:
        return {"summary": d, "trades_gz": bytes(raw_blob)}
    return {"summary": d, "trades_json": b"[]"}


def get_backtest_run(
    run_id: str,
    include_carry: bool = True,
    include_trades: bool = True,
) -> Optional[Dict[str, Any]]:
    payload = get_backtest_run_raw(run_id, include_carry=include_carry, include_trades=include_trades)
    if payload is None:
        return None
    d = payload["summary"]
    if not include_trades:
        d["trades"] = []
    elif "page_gz_list" in payload:
        merged: List[Dict[str, Any]] = []
        for p_gz in payload["page_gz_list"]:
            part = json.loads(gzip.decompress(p_gz).decode("utf-8"))
            if isinstance(part, list):
                merged.extend(part)
        d["trades"] = merged
    elif "trades_gz" in payload:
        d["trades"] = json.loads(gzip.decompress(payload["trades_gz"]).decode("utf-8"))
    else:
        d["trades"] = json.loads(payload["trades_json"].decode("utf-8"))
    return d


def delete_backtest_run(run_id: str) -> bool:
    with _db_lock:
        _chunk_key_acc.pop(run_id, None)
        conn = _get_conn()
        try:
            conn.execute("DELETE FROM flagpro_backtest_chunks WHERE run_id = ?", (run_id,))
            conn.execute("DELETE FROM flagpro_backtest_carry WHERE run_id = ?", (run_id,))
            conn.execute("DELETE FROM flagpro_backtest_pages WHERE run_id = ?", (run_id,))
            cur = conn.execute("DELETE FROM flagpro_backtest_runs WHERE id = ?", (run_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


# ---- backtest settings presets ----

_VALID_STEP_SECS = {60, 300}
_VALID_HTF_ALIGNMENTS = {"ny_close", "epoch"}


def _preset_from_row(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": str(row["id"]),
        "name": str(row["name"]),
        "description": str(row["description"]),
        "symbol": str(row["symbol"]),
        "step_sec": int(row["step_sec"]),
        "spread_pips": float(row["spread_pips"]),
        "htf_alignment": str(row["htf_alignment"]),
        "config": json.loads(row["config_json"]),
        "created_at_ms": int(row["created_at_ms"]),
        "updated_at_ms": int(row["updated_at_ms"]),
    }


def _find_preset_row(conn: sqlite3.Connection, preset_ref: str) -> Optional[sqlite3.Row]:
    clean = (preset_ref or "").strip()
    if not clean:
        return None
    row = conn.execute(
        "SELECT * FROM flagpro_backtest_presets WHERE id = ?",
        (clean,),
    ).fetchone()
    if row is not None:
        return row
    return conn.execute(
        "SELECT * FROM flagpro_backtest_presets WHERE LOWER(TRIM(name)) = LOWER(?)",
        (clean,),
    ).fetchone()


def list_backtest_presets() -> List[Dict[str, Any]]:
    with _db_lock:
        conn = _get_conn()
        try:
            rows = conn.execute(
                "SELECT * FROM flagpro_backtest_presets ORDER BY updated_at_ms DESC, created_at_ms DESC"
            ).fetchall()
            return [_preset_from_row(r) for r in rows]
        finally:
            conn.close()


def get_backtest_preset(preset_ref: str) -> Optional[Dict[str, Any]]:
    with _db_lock:
        conn = _get_conn()
        try:
            row = _find_preset_row(conn, preset_ref)
            return _preset_from_row(row) if row is not None else None
        finally:
            conn.close()


def save_backtest_preset(payload: Dict[str, Any]) -> Dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    if not name:
        raise ValueError("Preset name is required")

    raw_step = payload["step_sec"] if "step_sec" in payload else payload.get("stepSec", 60)
    if isinstance(raw_step, bool):
        raise ValueError("step_sec must be 60 or 300")
    step_sec = int(raw_step)
    if step_sec not in _VALID_STEP_SECS:
        raise ValueError("step_sec must be 60 or 300")

    raw_spread = payload["spread_pips"] if "spread_pips" in payload else payload.get("spreadPips", 0.8)
    if isinstance(raw_spread, bool):
        raise ValueError("spread_pips must be a non-negative number")
    spread_pips = float(raw_spread)
    if not math.isfinite(spread_pips) or spread_pips < 0:
        raise ValueError("spread_pips must be a non-negative number")

    raw_align = (
        payload["htf_alignment"]
        if "htf_alignment" in payload
        else payload.get("htfAlignment", "ny_close")
    )
    htf_alignment = str(raw_align or "ny_close").strip() or "ny_close"
    if htf_alignment not in _VALID_HTF_ALIGNMENTS:
        raise ValueError("htf_alignment must be 'ny_close' or 'epoch'")

    config = payload.get("config")
    if config is None:
        config = {}
    if not isinstance(config, dict):
        raise ValueError("config must be an object")

    symbol = str(payload.get("symbol") or "").strip().upper()
    description = str(payload.get("description") or "").strip()
    raw_id = str(payload.get("id") or "").strip()
    now_ms = int(time.time() * 1000)

    with _db_lock:
        conn = _get_conn()
        try:
            existing_by_name = conn.execute(
                "SELECT id, created_at_ms FROM flagpro_backtest_presets WHERE LOWER(TRIM(name)) = LOWER(?)",
                (name,),
            ).fetchone()

            if raw_id:
                if existing_by_name is not None and str(existing_by_name["id"]) != raw_id:
                    raise ValueError(f"Preset name already exists: {name}")
                preset_id = raw_id
                existing_by_id = conn.execute(
                    "SELECT created_at_ms FROM flagpro_backtest_presets WHERE id = ?",
                    (preset_id,),
                ).fetchone()
                created_at_ms = int(existing_by_id["created_at_ms"]) if existing_by_id else now_ms
            elif existing_by_name is not None:
                preset_id = str(existing_by_name["id"])
                created_at_ms = int(existing_by_name["created_at_ms"])
            else:
                preset_id = f"preset_{now_ms}_{uuid.uuid4().hex[:6]}"
                created_at_ms = now_ms

            conn.execute(
                """
                INSERT OR REPLACE INTO flagpro_backtest_presets
                (id, name, description, symbol, step_sec, spread_pips, htf_alignment,
                 config_json, created_at_ms, updated_at_ms)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    preset_id,
                    name,
                    description,
                    symbol,
                    step_sec,
                    spread_pips,
                    htf_alignment,
                    json.dumps(config, ensure_ascii=False),
                    created_at_ms,
                    now_ms,
                ),
            )
            conn.commit()
            saved = conn.execute(
                "SELECT * FROM flagpro_backtest_presets WHERE id = ?",
                (preset_id,),
            ).fetchone()
            assert saved is not None
            return _preset_from_row(saved)
        finally:
            conn.close()


def delete_backtest_preset(preset_ref: str) -> bool:
    with _db_lock:
        conn = _get_conn()
        try:
            row = _find_preset_row(conn, preset_ref)
            if row is None:
                return False
            cur = conn.execute("DELETE FROM flagpro_backtest_presets WHERE id = ?", (row["id"],))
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



_PL_COLUMNS = ("id,run_id,symbol,profile_signature,status,preview_only,selected_count,"
               "net_money,max_dd_money,created_at_ms,units_done,units_total,algorithm_version")


@contextmanager
def _lab_db():
    with _db_lock, closing(_get_conn()) as conn, conn:
        try:
            yield conn
        except (KeyError, ValueError, TypeError, AttributeError) as exc:
            raise HTTPException(400, "Invalid PatternLab payload") from exc


def _lab_json(value):
    def check(obj):
        if isinstance(obj, dict):
            for key, child in obj.items():
                if key.lower().replace("_", "").startswith(("vault", "finalresult", "exposure", "lockbox")):
                    raise ValueError(key)
                check(child)
        elif isinstance(obj, list):
            for child in obj:
                check(child)
    check(value)
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def list_pattern_lab_runs(run_id: Optional[str] = None):
    with _lab_db() as db:
        query = f"SELECT {_PL_COLUMNS} FROM flagpro_pattern_lab_runs"
        if run_id is not None:
            query += " WHERE run_id=?"
        return [dict(row) for row in db.execute(query + " ORDER BY created_at_ms DESC,rowid DESC",
                                               () if run_id is None else (run_id,))]


def get_pattern_lab_run(pl_run_id: str):
    with _lab_db() as db:
        row = db.execute("SELECT * FROM flagpro_pattern_lab_runs WHERE id=?", (pl_run_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "PatternLab run not found")
        item = dict(row)
        for key in ("config", "result"):
            item[key] = json.loads(item.pop(key + "_json"))
        return item


def delete_pattern_lab_run(pl_run_id: str):
    with _lab_db() as db:
        db.execute("DELETE FROM flagpro_pattern_lab_checkpoints WHERE pl_run_id=?", (pl_run_id,))
        return bool(db.execute("DELETE FROM flagpro_pattern_lab_runs WHERE id=?", (pl_run_id,)).rowcount)


def _lab_summary(result, signature):
    if result.get("signature", signature) != signature:
        raise ValueError("Mismatched research profile")
    today = result.get("today") or {}
    return (int(result.get("previewOnly", True)), len(result.get("selectedKeys", [])),
            today.get("netMoney", 0), today.get("maxDdMoney", 0), _lab_json(result))


def _lab_row(db, rid):
    row = db.execute(f"SELECT {_PL_COLUMNS} FROM flagpro_pattern_lab_runs WHERE id=?", (rid,)).fetchone()
    if not row:
        raise HTTPException(404, "PatternLab run not found")
    return dict(row)


def _create_lab(payload, running):
    with _lab_db() as db:
        rid = uuid.uuid4().hex
        total = int(payload.get("units_total", 0)) if running else 0
        if running and total < 1:
            raise ValueError()
        result = {} if running else payload["result"]
        db.execute("""INSERT INTO flagpro_pattern_lab_runs
            (id,run_id,symbol,profile_signature,status,config_json,created_at_ms,units_total,
             algorithm_version,preview_only,selected_count,net_money,max_dd_money,result_json)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (rid, payload["run_id"], payload["symbol"], payload["profile_signature"],
             "running" if running else "completed", _lab_json(payload["config"]), time.time_ns() // 1000000,
             total, payload.get("algorithm_version", "pl-v1"), *_lab_summary(result, payload["profile_signature"])))
        return _lab_row(db, rid)


def save_pattern_lab_run(payload):
    return _create_lab(payload, False)


def start_pattern_lab_run(payload):
    rid = payload.get("resume_pl_run_id")
    if not rid:
        return dict(_create_lab(payload, True), checkpoints={})
    with _lab_db() as db:
        row = _lab_row(db, rid)
        config = db.execute("SELECT config_json FROM flagpro_pattern_lab_runs WHERE id=?", (rid,)).fetchone()[0]
        if (row["status"] not in ("running", "paused", "error") or
                any(row[k] != payload[k] for k in ("run_id", "symbol", "profile_signature", "units_total")) or
                row["algorithm_version"] != payload.get("algorithm_version", "pl-v1") or
                json.loads(config) != payload["config"]):
            raise HTTPException(409, "تنظیمات، نسخه یا بک‌تست با اجرای ناتمام سازگار نیست.")
        db.execute("UPDATE flagpro_pattern_lab_runs SET status='running' WHERE id=?", (rid,))
        units = db.execute("SELECT unit_key,payload_json FROM flagpro_pattern_lab_checkpoints WHERE pl_run_id=?", (rid,))
        return dict(row, status="running", checkpoints={k: json.loads(v) for k, v in units})


def change_pattern_lab_run(rid, action, payload):
    with _lab_db() as db:
        row = _lab_row(db, rid)
        if row["status"] != "running":
            raise HTTPException(409, "Run is not active")
        if action == "unit":
            db.execute("INSERT OR REPLACE INTO flagpro_pattern_lab_checkpoints VALUES(?,?,?,?)",
                       (rid, payload["unit_key"], _lab_json(payload["payload"]), time.time_ns() // 1000000))
            count = db.execute("SELECT count(*) FROM flagpro_pattern_lab_checkpoints WHERE pl_run_id=?", (rid,)).fetchone()[0]
            if count > row["units_total"]:
                raise HTTPException(409, "Too many units")
            db.execute("UPDATE flagpro_pattern_lab_runs SET units_done=? WHERE id=?", (count, rid))
        elif action == "finalize":
            if row["units_done"] != row["units_total"]:
                raise HTTPException(409, "Incomplete run")
            db.execute("""UPDATE flagpro_pattern_lab_runs SET status='completed',preview_only=?,
                selected_count=?,net_money=?,max_dd_money=?,result_json=? WHERE id=?""",
                (*_lab_summary(payload["result"], row["profile_signature"]), rid))
            db.execute("DELETE FROM flagpro_pattern_lab_checkpoints WHERE pl_run_id=?", (rid,))
        else:
            if payload["status"] not in ("paused", "error", "cancelled"):
                raise ValueError()
            db.execute("UPDATE flagpro_pattern_lab_runs SET status=? WHERE id=?", (payload["status"], rid))
        return _lab_row(db, rid)


WARMUP_CACHE_MAX_ENTRIES = 20


def get_warmup_cache(cache_key: str) -> Optional[Dict[str, Any]]:
    key = str(cache_key or "").strip()
    if not key:
        return None
    init_flagpro_sqlite()
    now_ms = int(time.time() * 1000)
    with _db_lock:
        conn = _get_conn()
        try:
            row = conn.execute(
                "SELECT cache_key, timelines_gz, node_count, created_at_ms FROM flagpro_backtest_warmup_cache WHERE cache_key = ?",
                (key,),
            ).fetchone()
            if row is None:
                return None
            conn.execute(
                "UPDATE flagpro_backtest_warmup_cache SET last_used_ms = ? WHERE cache_key = ?",
                (now_ms, key),
            )
            conn.commit()
        finally:
            conn.close()
    timelines = json.loads(gzip.decompress(bytes(row["timelines_gz"])).decode("utf-8"))
    return {
        "cacheKey": str(row["cache_key"]),
        "timelines": timelines,
        "nodeCount": int(row["node_count"]),
        "createdAtMs": int(row["created_at_ms"]),
    }


def save_warmup_cache(cache_key: str, timelines: List[Any]) -> Dict[str, Any]:
    key = str(cache_key or "").strip()
    if not key:
        raise ValueError("cache_key is required")
    if not isinstance(timelines, list):
        raise ValueError("timelines must be a list")
    init_flagpro_sqlite()
    now_ms = int(time.time() * 1000)
    raw = json.dumps(timelines, separators=(",", ":")).encode("utf-8")
    compressed = gzip.compress(raw, compresslevel=6)
    node_count = len(timelines)
    with _db_lock:
        conn = _get_conn()
        try:
            conn.execute(
                """
                INSERT INTO flagpro_backtest_warmup_cache (cache_key, timelines_gz, node_count, created_at_ms, last_used_ms)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    timelines_gz = excluded.timelines_gz,
                    node_count = excluded.node_count,
                    last_used_ms = excluded.last_used_ms
                """,
                (key, compressed, node_count, now_ms, now_ms),
            )
            conn.execute(
                """
                DELETE FROM flagpro_backtest_warmup_cache
                WHERE cache_key NOT IN (
                    SELECT cache_key FROM flagpro_backtest_warmup_cache
                    ORDER BY last_used_ms DESC, created_at_ms DESC, rowid DESC
                    LIMIT ?
                )
                """,
                (WARMUP_CACHE_MAX_ENTRIES,),
            )
            conn.commit()
        finally:
            conn.close()
    return {"ok": True, "cacheKey": key, "nodeCount": node_count}
