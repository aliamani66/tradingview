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
    listing_after = client.get("/api/backtest/runs", params={"symbol": "XAUUSD"}).json()
    assert listing_after[0]["status"] == "completed"
    assert listing_after[0]["to_ms"] == 1000
    assert listing_after[0]["chunks_total"] == 1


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


@pytest.mark.parametrize("source", ["dukascopy", "local_hcc", "yahoo"])
def test_import_start_passes_source_through(env, source):
    client, _, stub = env
    r = client.post(
        "/api/backtest/import/start",
        json={"symbol": "EURUSD", "start_date": "2024-01-01", "end_date": "2024-01-05",
              "source": source, "proxy_url": "http://p:1"},
    )
    assert r.json() == {"started": True, "message": "ok"}
    assert stub.calls[-1] == ("EURUSD", "2024-01-01", "2024-01-05", source, "http://p:1")


def test_import_start_defaults_to_dukascopy_and_rejects_unknown_source(env):
    client, _, stub = env
    client.post("/api/backtest/import/start",
                json={"symbol": "EURUSD", "start_date": "2024-01-01", "end_date": "2024-01-02"})
    assert stub.calls[-1][3] == "dukascopy"
    r = client.post("/api/backtest/import/start",
                    json={"symbol": "EURUSD", "start_date": "2024-01-01", "end_date": "2024-01-02",
                          "source": "bogus"})
    assert r.status_code == 400


def test_import_status_and_cancel(env):
    client, _, _ = env
    assert client.get("/api/backtest/import/status").json() == {"running": False}
    assert client.post("/api/backtest/import/cancel").json() == {"cancelled": False}
