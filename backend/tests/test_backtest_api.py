import pytest
from fastapi.testclient import TestClient

import backtest_api
import flagpro_service
from backtest_store import BacktestStore
from main import app

MIN = 60_000


class StubImport:
    def __init__(self):
        self.calls = []

    def start(self, symbol, start_date, end_date, source="dukascopy", proxy_url=""):
        self.calls.append((symbol, start_date, end_date, source, proxy_url))
        return {"started": True, "message": "ok"}

    def get_status(self):
        return {"running": False}

    def cancel(self):
        return {"cancelled": False, "message": "none"}


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(flagpro_service, "SQLITE_PATH", str(tmp_path / "t.sqlite"))
    flagpro_service.init_flagpro_sqlite()
    store = BacktestStore(str(tmp_path / "bt.duckdb"))
    stub = StubImport()
    monkeypatch.setattr(backtest_api, "_store", store)
    monkeypatch.setattr(backtest_api, "_import_service", stub)
    yield TestClient(app), store, stub
    store.close()


def _bars(n, start=0):
    return [
        {"timestamp": start + i * MIN, "open": 1.0, "high": 1.1, "low": 0.9, "close": 1.0, "volume": 1.0}
        for i in range(n)
    ]


def test_coverage_endpoint_empty_symbol(env):
    client, _, _ = env
    r = client.get("/api/backtest/coverage", params={"symbol": "EURUSD"})
    assert r.status_code == 200
    body = r.json()
    assert body["bars"] == 0 and body["days"] == []
    assert body["symbol"] == "EURUSD"


def test_coverage_endpoint_with_data(env):
    client, store, _ = env
    store.upsert_m1("EURUSD", _bars(3, 86_400_000))
    body = client.get("/api/backtest/coverage", params={"symbol": "eurusd"}).json()
    assert body["bars"] == 3
    assert body["first_ms"] == 86_400_000
    assert body["last_ms"] == 86_400_000 + 2 * MIN
    assert body["days"] == [{"day": "1970-01-02", "bars": 3}]


def test_symbols_inventory_endpoint(env):
    client, store, _ = env
    assert client.get("/api/backtest/symbols").json() == {"symbols": []}
    store.upsert_m1("XAUUSD", _bars(2, 120_000))
    store.upsert_m1("EURUSD", _bars(4, 60_000))
    body = client.get("/api/backtest/symbols").json()
    assert body["symbols"] == [
        {"symbol": "EURUSD", "first_ms": 60_000, "last_ms": 240_000, "bars": 4},
        {"symbol": "XAUUSD", "first_ms": 120_000, "last_ms": 180_000, "bars": 2},
    ]


def test_candles_pagination(env):
    client, store, _ = env
    store.upsert_m1("EURUSD", _bars(5))
    got = []
    from_ms = 0
    pages = 0
    while from_ms is not None:
        r = client.get(
            "/api/backtest/candles",
            params={"symbol": "EURUSD", "from_ms": from_ms, "to_ms": 10 * MIN, "limit": 2},
        )
        body = r.json()
        got.extend(c["timestamp"] for c in body["candles"])
        pages += 1
        if pages == 1:
            assert len(body["candles"]) == 2
            assert body["next_from_ms"] == 2 * MIN
        from_ms = body["next_from_ms"]
    assert got == [i * MIN for i in range(5)]
    assert pages == 3


def test_candles_limit_is_capped(env, monkeypatch):
    client, store, _ = env
    seen = []
    real = store.get_m1

    def spy(symbol, from_ms, to_ms, limit=50000):
        seen.append(limit)
        return real(symbol, from_ms, to_ms, limit)

    monkeypatch.setattr(store, "get_m1", spy)
    r = client.get("/api/backtest/candles", params={"symbol": "EURUSD", "limit": 10**9})
    assert r.status_code == 200
    assert seen == [100000]


def _run(run_id="r1", trades=None):
    return {
        "id": run_id, "symbol": "EURUSD", "from_ms": 0, "to_ms": 1000, "step_sec": 60,
        "spread_pips": 0.8, "htf_alignment": "ny_close", "meta": {"note": "x"},
        "trades": trades if trades is not None else [{"n": 1}, {"n": 2}, {"n": 3}],
    }


def test_run_roundtrip(env):
    client, _, _ = env
    assert client.post("/api/backtest/runs", json=_run()).json() == {"saved": True, "id": "r1"}
    listing = client.get("/api/backtest/runs", params={"symbol": "EURUSD"}).json()
    assert len(listing) == 1
    assert listing[0]["trades_count"] == 3
    assert "trades" not in listing[0]
    assert listing[0]["meta"] == {"note": "x"}
    assert listing[0]["created_at_ms"] > 0
    full = client.get("/api/backtest/runs/r1").json()
    assert full["trades"] == [{"n": 1}, {"n": 2}, {"n": 3}]
    assert full["spread_pips"] == 0.8 and full["htf_alignment"] == "ny_close"


def test_run_list_filters_by_symbol(env):
    client, _, _ = env
    client.post("/api/backtest/runs", json=_run("a"))
    other = _run("b")
    other["symbol"] = "GBPUSD"
    client.post("/api/backtest/runs", json=other)
    assert [r["id"] for r in client.get("/api/backtest/runs", params={"symbol": "GBPUSD"}).json()] == ["b"]
    assert len(client.get("/api/backtest/runs").json()) == 2


def test_run_missing_field_is_400(env):
    client, _, _ = env
    bad = _run()
    del bad["trades"]
    assert client.post("/api/backtest/runs", json=bad).status_code == 400


def test_run_delete(env):
    client, _, _ = env
    client.post("/api/backtest/runs", json=_run())
    assert client.delete("/api/backtest/runs/r1").json() == {"deleted": True}
    assert client.delete("/api/backtest/runs/r1").json() == {"deleted": False}
    assert client.get("/api/backtest/runs/r1").status_code == 404


def test_get_missing_run_is_404(env):
    client, _, _ = env
    assert client.get("/api/backtest/runs/nope").status_code == 404


def test_chunked_run_lifecycle_and_stitch_dedup(env):
    client, _, _ = env
    start_payload = {
        "id": "chunk_r1",
        "symbol": "EURUSD",
        "from_ms": 0,
        "to_ms": 3000,
        "step_sec": 60,
        "spread_pips": 0.8,
        "htf_alignment": "ny_close",
        "chunk_days": 14,
        "chunks_total": 2,
        "meta": {"settings": {"enabled": True}, "pointSize": 0.0001, "digits": 5},
    }
    r_start = client.post("/api/backtest/runs/start", json=start_payload)
    assert r_start.status_code == 200
    started = r_start.json()
    assert started["id"] == "chunk_r1"
    assert started["status"] == "running"
    assert started["completed_until_ms"] == 0
    assert started["chunks_done"] == 0
    assert started["chunks_total"] == 2
    assert started["chunk_days"] == 14

    c0 = client.post(
        "/api/backtest/runs/chunk_r1/chunks",
        json={
            "chunk_idx": 0,
            "from_ms": 0,
            "to_ms": 1500,
            "trades": [
                {"nodeKey": "A", "entryTimeMs": 100, "isOpen": False},
                {"nodeKey": "B", "entryTimeMs": 200, "isOpen": True, "boundaryTruncated": True},
            ],
            "meta_patch": {"htfCarry": {"1h": [{"timestamp": 0}]}},
        },
    )
    assert c0.status_code == 200
    assert c0.json()["chunks_done"] == 1
    assert c0.json()["completed_until_ms"] == 1500

    c1 = client.post(
        "/api/backtest/runs/chunk_r1/chunks",
        json={
            "chunk_idx": 1,
            "from_ms": 1500,
            "to_ms": 3000,
            "trades": [
                {"nodeKey": "A", "entryTimeMs": 999, "isOpen": False},
                {"nodeKey": "C", "entryTimeMs": 2500, "isOpen": True},
            ],
        },
    )
    assert c1.status_code == 200
    assert c1.json()["chunks_done"] == 2
    assert c1.json()["completed_until_ms"] == 3000

    # Partial GET before finalize stitches chunks, drops boundaryTruncated, and dedups nodeKey keeping earliest
    partial = client.get("/api/backtest/runs/chunk_r1").json()
    assert [t["nodeKey"] for t in partial["trades"]] == ["A", "C"]
    assert partial["trades"][0]["entryTimeMs"] == 100
    assert partial["meta"]["htfCarry"] == {"1h": [{"timestamp": 0}]}

    fin = client.post("/api/backtest/runs/chunk_r1/finalize", json={"early_finalize": False})
    assert fin.status_code == 200
    fin_body = fin.json()
    assert fin_body["finalized"] is True
    assert fin_body["trades_count"] == 2
    assert fin_body["to_ms"] == 3000

    listing = client.get("/api/backtest/runs", params={"symbol": "EURUSD"}).json()
    assert len(listing) == 1
    assert listing[0]["status"] == "completed"
    assert listing[0]["completed_until_ms"] == 3000
    assert listing[0]["trades_count"] == 2

    full = client.get("/api/backtest/runs/chunk_r1").json()
    assert [t["nodeKey"] for t in full["trades"]] == ["A", "C"]
    assert full["trades"][0]["entryTimeMs"] == 100


def test_early_finalize_clamps_to_ms_and_pause_resume_status(env):
    client, _, _ = env
    client.post(
        "/api/backtest/runs/start",
        json={
            "id": "chunk_r2",
            "symbol": "XAUUSD",
            "from_ms": 0,
            "to_ms": 3000,
            "step_sec": 60,
            "spread_pips": 0.5,
            "htf_alignment": "epoch",
            "chunk_days": 7,
            "chunks_total": 3,
            "meta": {"settings": {"enabled": True}},
        },
    )
    client.post(
        "/api/backtest/runs/chunk_r2/chunks",
        json={
            "chunk_idx": 0,
            "from_ms": 0,
            "to_ms": 1000,
            "trades": [{"nodeKey": "X1", "entryTimeMs": 500, "isOpen": False}],
        },
    )
    st = client.post(
        "/api/backtest/runs/chunk_r2/status",
        json={"status": "paused", "meta_patch": {"pausedAt": 1234}},
    )
    assert st.status_code == 200
    listing = client.get("/api/backtest/runs", params={"symbol": "XAUUSD"}).json()
    assert listing[0]["status"] == "paused"
    assert listing[0]["completed_until_ms"] == 1000
    assert listing[0]["meta"]["pausedAt"] == 1234

    fin = client.post("/api/backtest/runs/chunk_r2/finalize", json={"early_finalize": True})
    assert fin.status_code == 200
    assert fin.json()["to_ms"] == 1000
    assert fin.json()["partial"] is True
    listing_after = client.get("/api/backtest/runs", params={"symbol": "XAUUSD"}).json()
    assert listing_after[0]["status"] == "completed"
    assert listing_after[0]["to_ms"] == 1000
    assert listing_after[0]["chunks_total"] == 1
    assert listing_after[0]["meta"]["partial"] is True
    assert listing_after[0]["meta"]["originalChunksTotal"] == 3
    assert listing_after[0]["meta"]["finalizedChunksDone"] == 1

    # A stale worker chunk or second finalize after completion must NOT overwrite the finalized trades
    stale_chunk = client.post(
        "/api/backtest/runs/chunk_r2/chunks",
        json={
            "chunk_idx": 1,
            "from_ms": 1000,
            "to_ms": 2000,
            "trades": [{"nodeKey": "STALE", "entryTimeMs": 1500}],
        },
    )
    assert stale_chunk.status_code in (400, 409)
    fin2 = client.post("/api/backtest/runs/chunk_r2/finalize", json={"early_finalize": False})
    assert fin2.status_code == 200
    assert fin2.json().get("already_finalized") is True
    full_after = client.get("/api/backtest/runs/chunk_r2").json()
    assert [t["nodeKey"] for t in full_after["trades"]] == ["X1"]


def test_chunk_counts_on_retry_without_reinflating_history(env, monkeypatch):
    client, _, _ = env
    run = dict(id="retry", symbol="EURUSD", from_ms=0, to_ms=3000, step_sec=60,
               spread_pips=0.8, htf_alignment="epoch", chunk_days=1, chunks_total=3)
    flagpro_service.start_backtest_run(run)

    def save(idx, trades):
        return flagpro_service.save_backtest_chunk("retry", {
            "chunk_idx": idx, "from_ms": idx * 1000, "to_ms": (idx + 1) * 1000,
            "trades": trades, "meta_patch": {"htfCarry": {}, "nodeCarry": {}},
        })["trades_count"]

    def unexpected_read(*args):
        pytest.fail("saving a full checkpoint must not decode prior chunks or carry")

    with monkeypatch.context() as m:
        m.setattr(flagpro_service.gzip, "decompress", unexpected_read)
        assert save(0, [{"nodeKey": " A "}, {"id": "B"}, {}, {"boundaryTruncated": True}]) == 3
        assert save(1, [{"nodeKey": "A"}, {"id": "C"}, {}]) == 5
        assert save(1, [{"nodeKey": "A"}, {"id": "B"}]) == 3
        assert save(2, [{"id": "D"}]) == 4
    full = client.get("/api/backtest/runs/retry").json()
    assert len(full["trades"]) == full["trades_count"] == 4

    # A pre-index checkpoint gets a NULL key column during the schema upgrade.
    conn = flagpro_service._get_conn()
    try:
        conn.execute("UPDATE flagpro_backtest_chunks SET trade_keys_json=NULL WHERE chunk_idx=0")
        conn.commit()
    finally:
        conn.close()
    assert save(2, [{"id": "A"}]) == 3
    with monkeypatch.context() as m:
        m.setattr(flagpro_service.gzip, "decompress", unexpected_read)
        assert save(2, [{"id": "D"}]) == 4


def test_stitch_tie_order_is_codepoint_by_node_key(env):
    # K-04: equal entryTimeMs -> plain string < order ("B" < "a"), matching the TS fix
    client, _, _ = env
    client.post(
        "/api/backtest/runs/start",
        json={
            "id": "tie_r1",
            "symbol": "EURUSD",
            "from_ms": 0,
            "to_ms": 1000,
            "step_sec": 60,
            "spread_pips": 0.8,
            "htf_alignment": "ny_close",
            "chunk_days": 14,
            "chunks_total": 1,
            "meta": {"settings": {"enabled": True}, "pointSize": 0.0001, "digits": 5},
        },
    )
    client.post(
        "/api/backtest/runs/tie_r1/chunks",
        json={
            "chunk_idx": 0,
            "from_ms": 0,
            "to_ms": 1000,
            "trades": [
                {"nodeKey": "node_a", "entryTimeMs": 500, "isOpen": True},
                {"nodeKey": "node_B", "entryTimeMs": 500, "isOpen": True},
            ],
        },
    )
    partial = client.get("/api/backtest/runs/tie_r1").json()
    assert [t["nodeKey"] for t in partial["trades"]] == ["node_B", "node_a"]


def test_delete_chunked_run_removes_chunks_too(env):
    client, _, _ = env
    client.post(
        "/api/backtest/runs/start",
        json={
            "id": "chunk_del",
            "symbol": "EURUSD",
            "from_ms": 0,
            "to_ms": 2000,
            "step_sec": 60,
            "spread_pips": 0.8,
            "htf_alignment": "ny_close",
            "chunk_days": 14,
            "chunks_total": 2,
            "meta": {},
        },
    )
    client.post(
        "/api/backtest/runs/chunk_del/chunks",
        json={
            "chunk_idx": 0,
            "from_ms": 0,
            "to_ms": 1000,
            "trades": [{"nodeKey": "D1", "entryTimeMs": 100, "isOpen": False}],
        },
    )
    assert client.delete("/api/backtest/runs/chunk_del").json() == {"deleted": True}
    assert client.get("/api/backtest/runs/chunk_del").status_code == 404
    # Re-starting same id starts clean with 0 chunks
    r2 = client.post(
        "/api/backtest/runs/start",
        json={
            "id": "chunk_del",
            "symbol": "EURUSD",
            "from_ms": 0,
            "to_ms": 2000,
            "step_sec": 60,
            "spread_pips": 0.8,
            "htf_alignment": "ny_close",
            "chunk_days": 14,
            "chunks_total": 2,
            "meta": {},
        },
    )
    assert r2.status_code == 200
    assert client.get("/api/backtest/runs/chunk_del").json()["trades"] == []


def test_import_start_validates_dates(env):
    client, _, stub = env
    base = {"symbol": "EURUSD"}
    r = client.post("/api/backtest/import/start", json={**base, "start_date": "2024-02-01", "end_date": "2024-01-01"})
    assert r.status_code == 400
    r = client.post("/api/backtest/import/start", json={**base, "start_date": "garbage", "end_date": "2024-01-01"})
    assert r.status_code == 400
    assert stub.calls == []


def test_import_start_rejects_range_over_three_years(env):
    client, _, stub = env
    r = client.post(
        "/api/backtest/import/start",
        json={"symbol": "EURUSD", "start_date": "2020-01-01", "end_date": "2023-06-01"},
    )
    assert r.status_code == 400
    assert "3 years" in r.json()["detail"]
    ok = client.post(
        "/api/backtest/import/start",
        json={"symbol": "EURUSD", "start_date": "2020-01-01", "end_date": "2022-12-31"},
    )
    assert ok.status_code == 200
    assert len(stub.calls) == 1


def test_import_start_allows_multi_decade_range_for_local_hcc(env):
    client, _, stub = env
    ok = client.post(
        "/api/backtest/import/start",
        json={
            "symbol": "XAUUSD",
            "start_date": "2014-01-01",
            "end_date": "2026-12-01",
            "source": "local_hcc",
        },
    )
    assert ok.status_code == 200
    assert len(stub.calls) == 1
    assert stub.calls[0][3] == "local_hcc"

    too_long = client.post(
        "/api/backtest/import/start",
        json={
            "symbol": "XAUUSD",
            "start_date": "1995-01-01",
            "end_date": "2026-12-01",
            "source": "local_hcc",
        },
    )
    assert too_long.status_code == 400
    assert "25 years" in too_long.json()["detail"]


@pytest.mark.parametrize("source", ["dukascopy", "local_hcc"])
def test_import_start_passes_source_through(env, source):
    client, _, stub = env
    r = client.post(
        "/api/backtest/import/start",
        json={"symbol": "EURUSD", "start_date": "2024-01-01", "end_date": "2024-01-05",
              "source": source, "proxy_url": "http://p:1"},
    )
    assert r.json() == {"started": True, "message": "ok"}
    assert stub.calls[-1] == ("EURUSD", "2024-01-01", "2024-01-05", source, "http://p:1")


@pytest.mark.parametrize("bad_source", ["bogus", "yahoo"])
def test_import_start_defaults_to_dukascopy_and_rejects_unknown_or_yahoo_source(env, bad_source):
    client, _, stub = env
    client.post("/api/backtest/import/start",
                json={"symbol": "EURUSD", "start_date": "2024-01-01", "end_date": "2024-01-02"})
    assert stub.calls[-1][3] == "dukascopy"
    r = client.post("/api/backtest/import/start",
                    json={"symbol": "EURUSD", "start_date": "2024-01-01", "end_date": "2024-01-02",
                          "source": bad_source})
    assert r.status_code == 400


def test_import_status_and_cancel(env):
    client, _, _ = env
    assert client.get("/api/backtest/import/status").json() == {"running": False}
    assert client.post("/api/backtest/import/cancel").json() == {"cancelled": False}


def test_list_runs_excludes_heavy_carry_while_preserving_resume_get_and_cleanup(env):
    client, _, _ = env
    client.post(
        "/api/backtest/runs/start",
        json={
            "id": "carry_r1",
            "symbol": "EURUSD",
            "from_ms": 0,
            "to_ms": 2000,
            "step_sec": 60,
            "spread_pips": 0.8,
            "htf_alignment": "ny_close",
            "chunk_days": 14,
            "chunks_total": 2,
            "meta": {"settings": {"enabled": True}},
        },
    )
    client.post(
        "/api/backtest/runs/carry_r1/chunks",
        json={
            "chunk_idx": 0,
            "from_ms": 0,
            "to_ms": 1000,
            "trades": [{"nodeKey": "K1", "entryTimeMs": 100, "isOpen": False}],
            "meta_patch": {
                "htfCarry": {"1h": [{"timestamp": 0}]},
                "nodeCarry": {"timelines": [{"key": "K1"}], "spentNodeKeys": ["K1"]},
                "stats": {"steps": 42},
            },
        },
    )

    # list_runs stays lightweight and never transfers giant htfCarry/nodeCarry blobs
    listing = client.get("/api/backtest/runs", params={"symbol": "EURUSD"}).json()
    assert len(listing) == 1
    assert "htfCarry" not in listing[0]["meta"]
    assert "nodeCarry" not in listing[0]["meta"]
    assert listing[0]["meta"]["stats"] == {"steps": 42}

    # Dashboard viewing a run (`include_carry=false`) skips carry too
    slim_run = client.get("/api/backtest/runs/carry_r1", params={"include_carry": False}).json()
    assert "htfCarry" not in slim_run["meta"]
    assert "nodeCarry" not in slim_run["meta"]
    assert len(slim_run["trades"]) == 1

    # Resume fetch (default `include_carry=true`) still receives full carry
    full_run = client.get("/api/backtest/runs/carry_r1").json()
    assert full_run["meta"]["htfCarry"] == {"1h": [{"timestamp": 0}]}
    assert full_run["meta"]["nodeCarry"] == {"timelines": [{"key": "K1"}], "spentNodeKeys": ["K1"]}

    # Finalizing clears stored carry since completed runs never resume
    fin = client.post("/api/backtest/runs/carry_r1/finalize", json={"early_finalize": False})
    assert fin.status_code == 200
    after_fin = client.get("/api/backtest/runs/carry_r1").json()
    assert "htfCarry" not in after_fin["meta"]
    assert "nodeCarry" not in after_fin["meta"]


def test_init_migrates_legacy_inline_carry_out_of_meta_json(tmp_path, monkeypatch):
    import sqlite3, json, gzip
    db_path = str(tmp_path / "legacy.sqlite")
    monkeypatch.setattr(flagpro_service, "SQLITE_PATH", db_path)
    flagpro_service.init_flagpro_sqlite()

    conn = sqlite3.connect(db_path)
    empty_blob = gzip.compress(b"[]")
    conn.execute(
        """
        INSERT INTO flagpro_backtest_runs
        (id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment,
         trades_count, created_at_ms, meta_json, trades_gz, status)
        VALUES (?, ?, 0, 1000, 60, 0.8, 'ny_close', 0, 1, ?, ?, ?)
        """,
        (
            "legacy_paused",
            "EURUSD",
            json.dumps({"htfCarry": {"1h": [1]}, "nodeCarry": {"timelines": [2]}, "stats": {"n": 1}}),
            empty_blob,
            "paused",
        ),
    )
    conn.execute(
        """
        INSERT INTO flagpro_backtest_runs
        (id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment,
         trades_count, created_at_ms, meta_json, trades_gz, status)
        VALUES (?, ?, 0, 1000, 60, 0.8, 'ny_close', 0, 2, ?, ?, ?)
        """,
        (
            "legacy_done",
            "XAUUSD",
            json.dumps({"htfCarry": {"1h": [9]}, "stats": {"n": 2}}),
            empty_blob,
            "completed",
        ),
    )
    conn.commit()
    conn.close()

    flagpro_service.init_flagpro_sqlite()

    runs = flagpro_service.list_backtest_runs()
    by_id = {r["id"]: r for r in runs}
    assert "htfCarry" not in by_id["legacy_paused"]["meta"]
    assert "nodeCarry" not in by_id["legacy_paused"]["meta"]
    assert by_id["legacy_paused"]["meta"]["stats"] == {"n": 1}
    assert "htfCarry" not in by_id["legacy_done"]["meta"]

    paused_full = flagpro_service.get_backtest_run("legacy_paused")
    assert paused_full["meta"]["htfCarry"] == {"1h": [1]}
    assert paused_full["meta"]["nodeCarry"] == {"timelines": [2]}

    done_full = flagpro_service.get_backtest_run("legacy_done")
    assert "htfCarry" not in done_full["meta"]


def test_presets_crud_and_name_lookup(env):
    client, _, _ = env

    assert client.get("/api/backtest/presets").json() == []
    assert client.get("/api/backtest/presets/missing").status_code == 404

    r = client.post(
        "/api/backtest/presets",
        json={
            "name": "  طلا ۵ دقیقه  ",
            "description": "بدون ۱ دقیقه",
            "symbol": "xauusd",
            "step_sec": 300,
            "spread_pips": 0.9,
            "htf_alignment": "ny_close",
            "config": {"settings": {"entryTimeframe": "5m"}, "btTfConfig": {"stepSec": 300}},
        },
    )
    assert r.status_code == 200
    saved = r.json()
    assert saved["id"].startswith("preset_")
    assert saved["name"] == "طلا ۵ دقیقه"
    assert saved["symbol"] == "XAUUSD"
    assert saved["step_sec"] == 300
    assert saved["spread_pips"] == pytest.approx(0.9)
    assert saved["htf_alignment"] == "ny_close"
    assert saved["config"]["settings"]["entryTimeframe"] == "5m"

    # Lookup by id and by name
    assert client.get(f"/api/backtest/presets/{saved['id']}").json()["name"] == "طلا ۵ دقیقه"
    assert client.get("/api/backtest/presets/طلا ۵ دقیقه").json()["id"] == saved["id"]

    # Re-saving without id under the same name updates instead of duplicating
    r2 = client.post(
        "/api/backtest/presets",
        json={
            "name": "طلا ۵ دقیقه",
            "symbol": "EURUSD",
            "step_sec": 60,
            "spread_pips": 0.5,
            "htf_alignment": "epoch",
            "config": {"settings": {"entryTimeframe": "1m"}},
        },
    )
    assert r2.status_code == 200
    updated = r2.json()
    assert updated["id"] == saved["id"]
    assert updated["symbol"] == "EURUSD"
    assert updated["step_sec"] == 60
    assert len(client.get("/api/backtest/presets").json()) == 1

    # Duplicate name on a distinct id fails cleanly
    r3 = client.post(
        "/api/backtest/presets",
        json={
            "id": "preset_other",
            "name": "طلا ۵ دقیقه",
            "step_sec": 60,
            "spread_pips": 0.8,
            "htf_alignment": "ny_close",
            "config": {},
        },
    )
    assert r3.status_code == 400

    # Delete by name
    d = client.delete("/api/backtest/presets/طلا ۵ دقیقه")
    assert d.status_code == 200 and d.json() == {"deleted": True}
    assert client.get("/api/backtest/presets").json() == []
    assert client.delete("/api/backtest/presets/طلا ۵ دقیقه").json() == {"deleted": False}


def test_presets_validation(env):
    client, _, _ = env
    assert client.post("/api/backtest/presets", json={"name": "   "}).status_code == 400
    assert (
        client.post("/api/backtest/presets", json={"name": "x", "step_sec": 120}).status_code == 400
    )
    assert (
        client.post("/api/backtest/presets", json={"name": "x", "spread_pips": -1}).status_code == 400
    )
    assert (
        client.post("/api/backtest/presets", json={"name": "x", "htf_alignment": "bad"}).status_code
        == 400
    )


def test_get_run_include_trades_false_and_bloated_carry_compaction(env):
    import sqlite3, gzip, json
    client, _, _ = env

    as_of_ms = 1_755_648_000_000
    day_ms = 86_400_000

    client.post(
        "/api/backtest/runs/start",
        json={
            "id": "carry_bloat",
            "symbol": "EURUSD",
            "from_ms": as_of_ms - 30 * day_ms,
            "to_ms": as_of_ms + 30 * day_ms,
            "step_sec": 60,
            "spread_pips": 0.8,
            "htf_alignment": "ny_close",
            "chunk_days": 14,
            "chunks_total": 4,
            "meta": {"settings": {"enabled": True}, "engineVersion": 2, "chunkDays": 14},
        },
    )
    client.post(
        "/api/backtest/runs/carry_bloat/chunks",
        json={
            "chunk_idx": 0,
            "from_ms": as_of_ms - 30 * day_ms,
            "to_ms": as_of_ms,
            "trades": [{"nodeKey": "K_trade", "entryTimeMs": as_of_ms - 1000, "isOpen": False}],
            "meta_patch": {"htfCarry": {"1h": [{"timestamp": 0}]}},
        },
    )

    # Inject a realistic bloated nodeCarry (>5000 timelines with stale closed 1m nodes + open node + swap ancestor)
    open_tl = {
        "key": "5m|open_1",
        "tf": "5m",
        "intervals": [
            {"fromMs": as_of_ms - 5 * day_ms, "toMs": as_of_ms - 4 * day_ms, "isBuy": True, "box": {"id": "b_open"}},
            {"fromMs": as_of_ms - 4 * day_ms, "toMs": as_of_ms - 3 * day_ms, "isBuy": True, "box": {"id": "b_open"}},
            {"fromMs": as_of_ms - 3 * day_ms, "toMs": None, "isBuy": True, "box": {"id": "b_open", "swapParentBoxId": "b_anc"}},
        ],
    }
    anc_tl = {
        "key": "5m|anc_1",
        "tf": "5m",
        "intervals": [
            {"fromMs": as_of_ms - 20 * day_ms, "toMs": as_of_ms - 10 * day_ms, "isBuy": False, "box": {"id": "b_anc"}},
        ],
    }
    stale_tls = [
        {
            "key": f"1m|stale_{i}",
            "tf": "1m",
            "intervals": [
                {"fromMs": as_of_ms - 15 * day_ms, "toMs": as_of_ms - 10 * day_ms, "isBuy": True, "box": {"id": f"bs_{i}"}}
            ],
        }
        for i in range(5100)
    ]
    bloated_carry = {
        "htfCarry": {"1h": [{"timestamp": 0}]},
        "nodeCarry": {"timelines": [open_tl, anc_tl, *stale_tls], "spentNodeKeys": ["K_trade"]},
    }
    conn = sqlite3.connect(flagpro_service.SQLITE_PATH)
    conn.execute(
        "INSERT OR REPLACE INTO flagpro_backtest_carry (run_id, carry_gz) VALUES (?, ?)",
        ("carry_bloat", gzip.compress(json.dumps(bloated_carry).encode("utf-8"))),
    )
    conn.commit()
    conn.close()

    res = client.get(
        "/api/backtest/runs/carry_bloat",
        params={"include_carry": True, "include_trades": False},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["trades"] == []
    assert body["meta"]["htfCarry"] == {"1h": [{"timestamp": 0}]}
    kept_tls = body["meta"]["nodeCarry"]["timelines"]
    kept_keys = {t["key"] for t in kept_tls}
    assert kept_keys == {"5m|open_1", "5m|anc_1"}
    compacted_open = next(t for t in kept_tls if t["key"] == "5m|open_1")
    assert len(compacted_open["intervals"]) == 2
    assert compacted_open["intervals"][0]["fromMs"] == as_of_ms - 5 * day_ms
    assert compacted_open["intervals"][-1]["toMs"] is None


def test_run_pages_roundtrip_and_raw_gzip_passthrough(env, monkeypatch):
    import sqlite3

    client, _, _ = env
    monkeypatch.setattr(flagpro_service, "TRADES_PAGE_SIZE", 2)
    trades = [{"id": f"t_{i}", "note": f"معامله {i}"} for i in range(5)]
    assert client.post("/api/backtest/runs", json=_run("paged_r1", trades=trades)).json() == {
        "saved": True,
        "id": "paged_r1",
    }

    meta_res = client.get("/api/backtest/runs/paged_r1/trades/pages")
    assert meta_res.status_code == 200
    assert meta_res.json() == {
        "run_id": "paged_r1",
        "total_trades": 5,
        "total_pages": 3,
        "page_size": 2,
        "cached": True,
        "use_full_run": False,
    }

    p0_gz = client.get("/api/backtest/runs/paged_r1/trades/page/0", headers={"Accept-Encoding": "gzip"})
    assert p0_gz.status_code == 200
    assert p0_gz.headers.get("content-encoding") == "gzip"
    assert p0_gz.json() == trades[0:2]

    p2_raw = client.get("/api/backtest/runs/paged_r1/trades/page/2", headers={"Accept-Encoding": "identity"})
    assert p2_raw.status_code == 200
    assert p2_raw.headers.get("content-encoding") is None
    assert p2_raw.json() == trades[4:5]

    assert client.get("/api/backtest/runs/paged_r1/trades/page/3").status_code == 404
    assert client.get("/api/backtest/runs/missing/trades/pages").status_code == 404

    full_gz = client.get("/api/backtest/runs/paged_r1", headers={"Accept-Encoding": "gzip"})
    assert full_gz.status_code == 200
    assert full_gz.headers.get("content-encoding") == "gzip"
    assert full_gz.json()["trades"] == trades

    full_raw = client.get("/api/backtest/runs/paged_r1", headers={"Accept-Encoding": "identity"})
    assert full_raw.status_code == 200
    assert full_raw.headers.get("content-encoding") is None
    assert full_raw.json()["trades"] == trades

    assert client.delete("/api/backtest/runs/paged_r1").json() == {"deleted": True}
    conn = sqlite3.connect(flagpro_service.SQLITE_PATH)
    cnt = conn.execute(
        "SELECT COUNT(*) FROM flagpro_backtest_pages WHERE run_id = 'paged_r1'"
    ).fetchone()[0]
    conn.close()
    assert cnt == 0


def test_legacy_completed_run_lazily_builds_pages_and_passthrough(env, monkeypatch):
    import gzip
    import json
    import sqlite3

    client, _, _ = env
    monkeypatch.setattr(flagpro_service, "TRADES_PAGE_SIZE", 2)
    trades = [{"id": f"leg_{i}", "label": "گره مبدا"} for i in range(5)]
    # ASCII-escaped legacy gzip blob (matches old save_backtest_run behavior)
    legacy_gz = gzip.compress(json.dumps(trades, ensure_ascii=True).encode("utf-8"))
    conn = sqlite3.connect(flagpro_service.SQLITE_PATH)
    conn.execute(
        """
        INSERT INTO flagpro_backtest_runs
        (id, symbol, from_ms, to_ms, step_sec, spread_pips, htf_alignment,
         trades_count, created_at_ms, meta_json, trades_gz, status, completed_until_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)
        """,
        ("legacy_p", "EURUSD", 0, 1000, 60, 0.8, "ny_close", 5, 100, json.dumps({"note": "old"}), legacy_gz, 1000),
    )
    conn.commit()
    conn.close()

    # Raw passthrough works before pages exist (both gzip and identity)
    r_gz = client.get("/api/backtest/runs/legacy_p", headers={"Accept-Encoding": "gzip"})
    assert r_gz.status_code == 200
    assert r_gz.headers.get("content-encoding") == "gzip"
    assert r_gz.json()["trades"] == trades
    assert r_gz.json()["meta"] == {"note": "old"}

    r_raw = client.get("/api/backtest/runs/legacy_p", headers={"Accept-Encoding": "identity"})
    assert r_raw.status_code == 200
    assert r_raw.headers.get("content-encoding") is None
    assert r_raw.json()["trades"] == trades

    # First call lazily indexes pages; second call serves cached pages
    m1 = client.get("/api/backtest/runs/legacy_p/trades/pages").json()
    assert m1["cached"] is False
    assert m1["total_pages"] == 3
    assert m1["total_trades"] == 5

    m2 = client.get("/api/backtest/runs/legacy_p/trades/pages").json()
    assert m2["cached"] is True

    rebuilt = []
    for idx in range(m2["total_pages"]):
        rebuilt.extend(client.get(f"/api/backtest/runs/legacy_p/trades/page/{idx}").json())
    assert rebuilt == trades


def test_incomplete_chunked_run_reports_use_full_run(env):
    client, _, _ = env
    client.post(
        "/api/backtest/runs/start",
        json={
            "id": "inc_r1",
            "symbol": "EURUSD",
            "from_ms": 0,
            "to_ms": 3000,
            "step_sec": 60,
            "spread_pips": 0.8,
            "htf_alignment": "ny_close",
            "chunk_days": 14,
            "chunks_total": 2,
            "meta": {"settings": {"enabled": True}},
        },
    )
    client.post(
        "/api/backtest/runs/inc_r1/chunks",
        json={
            "chunk_idx": 0,
            "from_ms": 0,
            "to_ms": 1500,
            "trades": [{"nodeKey": "A", "entryTimeMs": 100, "isOpen": False}],
        },
    )
    meta = client.get("/api/backtest/runs/inc_r1/trades/pages").json()
    assert meta["use_full_run"] is True
    assert meta["total_pages"] == 0
    full = client.get("/api/backtest/runs/inc_r1", headers={"Accept-Encoding": "gzip"}).json()
    assert len(full["trades"]) == 1
    assert full["trades"][0]["nodeKey"] == "A"


def test_warmup_cache_roundtrip_and_lru_cap(env):
    client, _, _ = env
    assert client.get("/api/backtest/warmup-cache/missing_key").status_code == 404

    for i in range(22):
        key = f"warmup_k_{i:02d}"
        res = client.post(
            "/api/backtest/warmup-cache",
            json={"cacheKey": key, "timelines": [{"key": f"N_{i}", "intervals": []}]},
        )
        assert res.status_code == 200
        assert res.json()["nodeCount"] == 1

    # Oldest 2 keys evicted (LRU cap = 20); newest keys remain readable
    assert client.get("/api/backtest/warmup-cache/warmup_k_00").status_code == 404
    assert client.get("/api/backtest/warmup-cache/warmup_k_01").status_code == 404
    hit = client.get("/api/backtest/warmup-cache/warmup_k_21")
    assert hit.status_code == 200
    assert hit.json()["timelines"] == [{"key": "N_21", "intervals": []}]
