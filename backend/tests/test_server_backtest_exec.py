import socket
import threading
import time
import httpx
import pytest
import uvicorn

import backtest_api
import flagpro_service
from backtest_store import BacktestStore
from main import app

MIN = 60_000
DAY = 86_400_000


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.fixture
def live_server(tmp_path, monkeypatch):
    sqlite_path = str(tmp_path / "exec_test.sqlite")
    monkeypatch.setattr(flagpro_service, "SQLITE_PATH", sqlite_path)
    flagpro_service.init_flagpro_sqlite()
    store = BacktestStore(str(tmp_path / "exec_bt.duckdb"))
    monkeypatch.setattr(backtest_api, "_store", store)

    port = _free_port()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    t = threading.Thread(target=server.run, daemon=True)
    t.start()

    base_url = f"http://127.0.0.1:{port}"
    for _ in range(50):
        try:
            if httpx.get(f"{base_url}/api/backtest/exec/status", timeout=0.5).status_code in (200, 404):
                break
        except Exception:
            time.sleep(0.1)

    yield base_url, store
    server.should_exit = True
    t.join(timeout=3.0)
    store.close()


def test_server_backtest_exec_start_poll_and_status(live_server):
    base_url, store = live_server
    start_ms = 1_704_067_200_000  # 2024-01-01T00:00:00Z
    # 4 hours of 1m bars is enough for smoke check (with short warmup via spec override)
    bars = [
        {
            "timestamp": start_ms + i * MIN,
            "open": 2000.0,
            "high": 2001.0,
            "low": 1999.0,
            "close": 2000.5,
            "volume": 10.0,
        }
        for i in range(600)
    ]
    store.upsert_m1("XAUUSD", bars)

    st = httpx.get(f"{base_url}/api/backtest/exec/status", timeout=5.0)
    assert st.status_code == 200, st.text
    assert st.json()["running"] is False

    # Start with minimal spec (stepSec=300, warmupMs=0, runoffMs=0)
    payload = {
        "apiBase": base_url,
        "spec": {
            "id": "r_srv_exec_1",
            "symbol": "XAUUSD",
            "fromMs": start_ms + 60 * MIN,
            "toMs": start_ms + 300 * MIN,
            "stepSec": 300,
            "spreadPips": 1.0,
            "htfAlignment": "ny_close",
            "pointSize": 0.01,
            "digits": 2,
            "warmupMs": 0,
            "runoffMs": 0,
            "settings": {
                "enabledTimeframes": ["5m"],
                "timeframes": {"5m": {"enabled": True, "showBoxes": True, "showTrade": True, "useAsIndepPivot": False, "showMouth": False}},
                "entryTimeframe": "5m",
            },
        },
        "engineSettings": {
            "workerMode": "manual",
            "manualWorkers": 1,
            "chunkDays": 14,
            "interChunkCooldownMs": 0,
            "warnBeforeUnload": True,
            "autoOpenOnComplete": False,
        },
        "gapsAccepted": [],
    }
    res = httpx.post(f"{base_url}/api/backtest/exec/start", json=payload, timeout=15.0)
    assert res.status_code == 200, res.text
    assert res.json()["started"] is True

    final = None
    for _ in range(120):
        poll = httpx.get(f"{base_url}/api/backtest/exec/status", timeout=5.0)
        assert poll.status_code == 200
        body = poll.json()
        if not body["running"]:
            final = body
            break
        time.sleep(0.15)
    assert final is not None, "Server backtest exec did not finish in time"
    assert final["status"] in ("completed", "paused", "cancelled", "error")
    assert final.get("error", "") == ""

    # Confirm pause/cancel endpoints respond cleanly even when idle
    assert httpx.post(f"{base_url}/api/backtest/exec/pause", json={}, timeout=5.0).status_code == 200
    assert httpx.post(f"{base_url}/api/backtest/exec/cancel", json={}, timeout=5.0).status_code == 200

    # Confirm N-51 calibration runs cleanly on the Node.js worker_threads sidecar
    cal = httpx.post(
        f"{base_url}/api/backtest/exec/calibrate",
        json={"stepSec": 300, "probeBars": 450},
        timeout=30.0,
    )
    assert cal.status_code == 200, cal.text
    cal_body = cal.json()
    assert cal_body["workerMode"] == "smart_auto"
    assert cal_body["runtime"] == "node"
    assert cal_body["recommendedWorkers"] >= 1
    assert len(cal_body["samples"]) >= 1


def test_n82_save_backtest_chunk_key_acc_sequential_overwrite_and_restart(tmp_path, monkeypatch):
    sqlite_path = str(tmp_path / "chunk_acc.sqlite")
    monkeypatch.setattr(flagpro_service, "SQLITE_PATH", sqlite_path)
    flagpro_service.init_flagpro_sqlite()
    flagpro_service._chunk_key_acc.clear()

    run_id = "r_n82_acc"
    start_ms = 1_704_067_200_000
    flagpro_service.start_backtest_run(
        {
            "id": run_id,
            "symbol": "XAUUSD",
            "from_ms": start_ms,
            "to_ms": start_ms + 10 * DAY,
            "step_sec": 60,
            "spread_pips": 0.8,
            "htf_alignment": "ny_close",
            "chunk_days": 1,
            "chunks_total": 10,
            "meta": {},
        }
    )

    # Save chunks 0..4 sequentially (including duplicate key across chunk 1 and 2 + anonymous trade)
    for idx in range(5):
        trades = [
            {"nodeKey": f"5m|{idx}|1", "entryTimeMs": start_ms + idx * DAY + 1},
            {"nodeKey": "shared_key" if idx in (1, 2) else f"1m|{idx}|2", "entryTimeMs": start_ms + idx * DAY + 2},
        ]
        if idx == 3:
            trades.append({"entryTimeMs": start_ms + idx * DAY + 3})  # anonymous
        res = flagpro_service.save_backtest_chunk(
            run_id,
            {"chunk_idx": idx, "from_ms": start_ms + idx * DAY, "to_ms": start_ms + (idx + 1) * DAY, "trades": trades},
        )
        assert res["chunks_done"] == idx + 1

    # Expected unique keys so far: 5x "5m|i|1" + 3x "1m|i|2" (idx 0,3,4) + 1x "shared_key" + 1 anonymous = 10
    assert res["trades_count"] == 10
    assert run_id in flagpro_service._chunk_key_acc

    # Simulate backend restart (in-memory cache cleared) before chunk 5
    flagpro_service._chunk_key_acc.clear()
    res5 = flagpro_service.save_backtest_chunk(
        run_id,
        {
            "chunk_idx": 5,
            "from_ms": start_ms + 5 * DAY,
            "to_ms": start_ms + 6 * DAY,
            "trades": [{"nodeKey": "5m|5|1", "entryTimeMs": start_ms + 5 * DAY + 1}],
        },
    )
    assert res5["trades_count"] == 11

    # Overwrite chunk 2 (removing its unique contribution? chunk 2 had "5m|2|1" and "shared_key"; replace with 2 new unique keys)
    res_ov = flagpro_service.save_backtest_chunk(
        run_id,
        {
            "chunk_idx": 2,
            "from_ms": start_ms + 2 * DAY,
            "to_ms": start_ms + 3 * DAY,
            "trades": [
                {"nodeKey": "5m|2|replaced_a", "entryTimeMs": start_ms + 2 * DAY + 1},
                {"nodeKey": "5m|2|replaced_b", "entryTimeMs": start_ms + 2 * DAY + 2},
            ],
        },
    )
    # Removed "5m|2|1" (-1), kept "shared_key" (still in chunk 1), added 2 new -> 11 - 1 + 2 = 12
    assert res_ov["trades_count"] == 12

    flagpro_service.finalize_backtest_run(run_id)
    assert run_id not in flagpro_service._chunk_key_acc
