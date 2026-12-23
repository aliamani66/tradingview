import time
import pytest
from fastapi.testclient import TestClient

import backtest_api
import flagpro_service
from backtest_store import BacktestStore
from main import app

DAY = 86_400_000
BASE_TS = 1_704_067_200_000  # 2024-01-01T00:00:00Z


@pytest.fixture
def env(tmp_path, monkeypatch):
    sqlite_path = str(tmp_path / "jobs_test.sqlite")
    monkeypatch.setattr(flagpro_service, "SQLITE_PATH", sqlite_path)
    flagpro_service.init_flagpro_sqlite()
    store = BacktestStore(str(tmp_path / "bt.duckdb"))
    monkeypatch.setattr(backtest_api, "_store", store)
    yield TestClient(app)
    store.close()


def _make_trade(idx: int, day_offset: int, win: bool):
    entry = BASE_TS + day_offset * DAY + 3_600_000
    exit_ts = entry + 7_200_000
    r_val = 2 if win else -1
    sl_modes = {}
    for mode in ("fixed_pips", "atr_buffer", "pure_atr", "box_percent"):
        sl_modes[mode] = {
            "mode": mode,
            "slPrice": 1998.0,
            "riskPrice": 2.0,
            "riskPips": 20.0,
            "hitTP": 2 if win else 0,
            "isClosed": True,
            "exitTimeMs": exit_ts,
            "exitPrice": 2004.0 if win else 1998.0,
            "standardR": r_val,
            "scaleOutHitTP": 2 if win else 0,
            "scaleOutAvgR": r_val,
            "outcomeLabel": "Win_1:2" if win else "Loss_SL",
            "maeR": 0.3 if win else 1.0,
            "mfeR": 2.2 if win else 0.4,
            "stoppedOut": not win,
        }
    return {
        "id": f"jt_{idx}",
        "boxId": f"jb_{idx}",
        "nodeKey": f"jnk_{idx}",
        "nodeName": "M5 ▲ Origin(H1)",
        "nodeTypeKey": "M5 ▲ Origin(H1)",
        "boxName": "M5 ▲ Origin(H1)",
        "roleTag": "Origin-BU",
        "conciseRole": "Origin-BU",
        "tf": "5m",
        "tfTag": "M5",
        "isBuy": True,
        "entryTimeMs": entry,
        "exitTimeMs": exit_ts,
        "entryPrice": 2000.0,
        "slPrice": 1998.0,
        "risk": 2.0,
        "riskPips": 20.0,
        "spreadPips": 1.0,
        "hitTP": 2 if win else 0,
        "isClosed": True,
        "isOpen": False,
        "realizedR": r_val,
        "scaleOutAvgR": r_val,
        "slModes": sl_modes,
    }


def _seed_run(client, run_id="r_jobs_1", count=60):
    trades = [_make_trade(i, i * 2, i % 3 != 0) for i in range(count)]
    r = client.post(
        "/api/backtest/runs",
        json={
            "id": run_id,
            "symbol": "XAUUSD",
            "from_ms": BASE_TS,
            "to_ms": BASE_TS + count * 2 * DAY,
            "step_sec": 60,
            "spread_pips": 1.0,
            "htf_alignment": "ny_close",
            "meta": {"digits": 2, "pointSize": 0.01, "pipSize": 0.1},
            "trades": trades,
        },
    )
    assert r.status_code == 200


def _money_cfg():
    return {
        "startingBalance": 1000,
        "lotSize": 0.06,
        "sizingMode": "fixed_lot",
        "riskPerTradeUsd": 50,
        "pipValuePerStdLot": 10,
        "commissionPerLot": 0,
        "swapBuyPerLotPerNight": 0,
        "swapSellPerLotPerNight": 0,
        "exitModel": "scale_out_be",
        "slModeOverride": "atr_buffer",
        "minStopPips": 0,
    }


def test_monthly_screener_reuses_only_current_development_window(env):
    client = env
    _seed_run(client, count=120)

    def scan(months, min_wr=10, commission=0):
        money = dict(_money_cfg(), commissionPerLot=commission)
        response = client.post("/api/backtest/runs/r_jobs_1/jobs/start", json={
            "kind": "monthly_screener",
            "commonParams": dict(lockboxEnabled=False, excludeSimpleFlags=False, excludeH4Plus=True,
                                 scopeMode="raw_unfiltered", moneyCfg=money, basketOverrideMode="per_rule"),
            "monthlyScreener": {"vaultMonths": months, "config": dict(
                grouping="exact", includeChains=True, exitSearchScope="pure_rr",
                minHighWrPct=min_wr, minProfitableMonthsPct=20, minActiveMonths=1,
                minTrainTrades=5, allowedTfs=["M5"], side="ALL")},
        })
        assert response.status_code == 200, response.text
        for _ in range(120):
            job = client.get("/api/backtest/jobs/" + response.json()["jobId"]).json()
            if job["status"] != "running":
                assert job["status"] == "completed", job
                return job["result"]["result"]
            time.sleep(0.1)
        pytest.fail("monthly worker timed out")

    original = scan(2)
    assert len(original["tracks"]) == 5
    assert original["rangeToMs"] == BASE_TS + 180 * DAY - 1
    assert original["highWrRows"]
    assert not scan(2, min_wr=99)["highWrRows"]
    assert scan(2) == original
    assert scan(2, commission=1000)["highWrRows"] == []
    whole = scan(0)
    assert whole["rangeToMs"] == BASE_TS + 240 * DAY
    assert whole["highWrRows"][0]["trades"] > original["highWrRows"][0]["trades"]
    assert scan(2) == original


def test_truth_audit_and_monthly_screener_jobs_and_cancel(env):
    client = env
    _seed_run(client)

    start_res = client.post(
        "/api/backtest/runs/r_jobs_1/jobs/start",
        json={
            "kind": "truth_audit",
            "commonParams": {
                "lockboxEnabled": False,
                "excludeSimpleFlags": False,
                "excludeH4Plus": True,
                "scopeMode": "raw_unfiltered",
                "moneyCfg": _money_cfg(),
                "analyzerFilter": None,
                "basketOverrideMode": "per_rule",
            },
        },
    )
    assert start_res.status_code == 200, start_res.text
    job_id = start_res.json()["jobId"]

    final = None
    for _ in range(80):
        poll = client.get(f"/api/backtest/jobs/{job_id}")
        assert poll.status_code == 200
        body = poll.json()
        if body["status"] in ("completed", "failed", "cancelled"):
            final = body
            break
        time.sleep(0.1)
    assert final is not None and final["status"] == "completed", final
    assert final["result"]["kind"] == "truth_audit"

    # Node inspect lightweight endpoint
    ni = client.post(
        "/api/backtest/runs/r_jobs_1/analytics/node-inspect",
        json={
            "zoneKey": "M5 ▲ Origin(H1)",
            "grouping": "exact",
            "slMode": "atr_buffer",
            "exitModel": "scale_out_be",
            "commonParams": {
                "lockboxEnabled": False,
                "excludeSimpleFlags": False,
                "excludeH4Plus": True,
                "scopeMode": "raw_unfiltered",
                "moneyCfg": _money_cfg(),
                "analyzerFilter": None,
                "basketOverrideMode": "per_rule",
            },
        },
    )
    assert ni.status_code == 200, ni.text
    assert ni.json()["overall"]["trades"] == 60

    # Cancel call succeeds cleanly even on unknown or completed job
    cancel_res = client.post(f"/api/backtest/jobs/{job_id}/cancel", json={})
    assert cancel_res.status_code == 200
