import gzip
import json
import sqlite3
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import backtest_api
import flagpro_service
from backtest_store import BacktestStore
from main import app

DAY = 86_400_000
BASE_TS = 1_735_689_600_000  # 2025-01-01T00:00:00Z


@pytest.fixture
def env(tmp_path, monkeypatch):
    sqlite_path = str(tmp_path / "analytics_test.sqlite")
    monkeypatch.setattr(flagpro_service, "SQLITE_PATH", sqlite_path)
    flagpro_service.init_flagpro_sqlite()
    store = BacktestStore(str(tmp_path / "bt.duckdb"))
    monkeypatch.setattr(backtest_api, "_store", store)
    yield TestClient(app), sqlite_path
    store.close()


def test_large_completed_save_and_reload(env):
    client, path = env
    trades = [{"id": f"t_{i}", "entryTimeMs": BASE_TS + i, "text": "آزمون"} for i in range(flagpro_service.TRADES_PAGE_SIZE + 3)]
    run = dict(id="paged", symbol="SYNTH", from_ms=BASE_TS, to_ms=BASE_TS + DAY,
               step_sec=60, spread_pips=1.0, htf_alignment="ny_close", trades=trades)
    flagpro_service.save_backtest_run(run)
    with sqlite3.connect(path) as db:
        pages = db.execute("SELECT page_gz FROM flagpro_backtest_pages WHERE run_id='paged' ORDER BY page_idx").fetchall()
        blob, = db.execute("SELECT trades_gz FROM flagpro_backtest_runs WHERE id='paged'").fetchone()
    assert len(pages) == 2
    assert json.loads(gzip.decompress(blob)) == []
    assert [t for page, in pages for t in json.loads(gzip.decompress(page))] == trades
    assert client.get("/api/backtest/runs/paged").json()["trades"] == trades


def test_streaming_json_chunks_and_invalid_input(tmp_path):
    source = [{"text": 'ک' * i + 'نرخ "تست" \\ } , { [ ]', "list": [{"ن": i}]} for i in range(70)]
    raw = json.dumps(source, ensure_ascii=False).encode()
    file = tmp_path / "rows.gz"
    file.write_bytes(gzip.compress(raw))
    result = subprocess.run(
        ["node", "--input-type=module", "-e", """
        import {parseGzipJsonArray} from './scripts/runAnalyticsSidecar.mjs';
        import {readFileSync} from 'node:fs';
        import {gzipSync} from 'node:zlib';
        import assert from 'node:assert/strict';
        const bytes=readFileSync(process.argv[1]);
        const out=await parseGzipJsonArray(bytes, 32);
        assert.deepEqual(await parseGzipJsonArray(bytes, 1), out);
        assert.deepEqual(await parseGzipJsonArray(gzipSync(' [] ')), []);
        for (const bad of ['[{}', '[{},]', '[{}{}]', '[{"a":"', '[] []']) {
          await assert.rejects(parseGzipJsonArray(gzipSync(bad), 1));
        }
        await assert.rejects(parseGzipJsonArray(bytes.subarray(0, -4)));
        console.log(JSON.stringify(out));
        """, str(file)], cwd=Path(__file__).resolve().parents[2] / "frontend",
        capture_output=True, timeout=30)
    assert result.returncode == 0, result.stderr.decode()
    assert json.loads(result.stdout) == json.loads(raw)


def test_heap_flag(monkeypatch):
    from analytics_sidecar_service import AnalyticsSidecarManager
    manager = AnalyticsSidecarManager()
    monkeypatch.setenv("FLAGPRO_ANALYTICS_MAX_OLD_SPACE_MB", "8192")
    assert manager._node_command() == ["node", "--max-old-space-size=8192", manager.script_path]
    for invalid in ("", "0", "nan", "-34"):
        monkeypatch.setenv("FLAGPRO_ANALYTICS_MAX_OLD_SPACE_MB", invalid)
        assert manager._node_command() == ["node", manager.script_path]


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
            "mfeR": 2.1 if win else 0.4,
            "stoppedOut": not win,
        }
    return {
        "id": f"t_{idx}",
        "boxId": f"b_{idx}",
        "nodeKey": f"nk_{idx}",
        "nodeName": "M5 ▲ Flag",
        "nodeTypeKey": "M5 ▲ Flag",
        "boxName": "M5 ▲ Flag",
        "roleTag": "Flag-BU",
        "conciseRole": "Flag-BU",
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


def _default_params(**overrides):
    base = {
        "lockboxEnabled": False,
        "excludeSimpleFlags": False,
        "excludeH4Plus": False,
        "scopeMode": "raw_unfiltered",
        "moneyCfg": {
            "startingBalance": 10000,
            "lotSize": 0.1,
            "sizingMode": "fixed_risk_usd",
            "riskPerTradeUsd": 100,
            "pipValuePerStdLot": 10,
            "commissionPerLot": 6,
            "swapBuyPerLotPerNight": 0,
            "swapSellPerLotPerNight": 0,
            "exitModel": "scale_out_be",
            "slModeOverride": "atr_buffer",
            "minStopPips": 0,
        },
        "analyzerFilter": None,
        "basketOverrideMode": "per_rule",
        "revealLockbox": False,
    }
    base.update(overrides)
    return base


def test_overview_endpoint_returns_kpis_without_raw_trades_and_invalidates_on_delete(env):
    client, _ = env
    trades = [_make_trade(i, i * 2, i % 2 == 0) for i in range(10)]
    save_res = client.post(
        "/api/backtest/runs",
        json={
            "id": "r_sidecar_1",
            "symbol": "XAUUSD",
            "from_ms": BASE_TS,
            "to_ms": BASE_TS + 20 * DAY,
            "step_sec": 60,
            "spread_pips": 1.0,
            "htf_alignment": "ny_close",
            "meta": {"digits": 2, "pointSize": 0.01, "pipSize": 0.1},
            "trades": trades,
        },
    )
    assert save_res.status_code == 200

    res = client.post(
        "/api/backtest/runs/r_sidecar_1/analytics/overview",
        json=_default_params(),
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["symbol"] == "XAUUSD"
    assert body["kpis"]["totalTrades"] == 10
    assert "trades" not in body
    assert all(p.get("trade") is None for p in body["curve"])

    # Delete run -> cache invalidated and endpoint returns 404
    del_res = client.delete("/api/backtest/runs/r_sidecar_1")
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] is True

    res_after = client.post(
        "/api/backtest/runs/r_sidecar_1/analytics/overview",
        json=_default_params(),
    )
    assert res_after.status_code == 404


def test_tab_journal_csv_and_inspect_endpoints(env):
    client, _ = env
    trades = [_make_trade(i, i // 3, i % 2 == 0) for i in range(250)]
    save_res = client.post(
        "/api/backtest/runs",
        json={
            "id": "r_n43_api",
            "symbol": "XAUUSD",
            "from_ms": BASE_TS,
            "to_ms": BASE_TS + 85 * DAY,
            "step_sec": 60,
            "spread_pips": 1.0,
            "htf_alignment": "ny_close",
            "meta": {"digits": 2, "pointSize": 0.01, "pipSize": 0.1},
            "trades": trades,
        },
    )
    assert save_res.status_code == 200
    params = _default_params()

    tab_res = client.post(
        "/api/backtest/runs/r_n43_api/analytics/tab",
        json={"tab": "kings", "commonParams": params, "kingsOpts": {"grouping": "exact", "minSample": 1}},
    )
    assert tab_res.status_code == 200, tab_res.text
    assert tab_res.json()["tab"] == "kings"
    assert tab_res.json()["activeCount"] == 250

    j_res = client.post(
        "/api/backtest/runs/r_n43_api/analytics/journal",
        json={"commonParams": params, "page": 2, "pageSize": 100},
    )
    assert j_res.status_code == 200, j_res.text
    jb = j_res.json()
    assert len(jb["rows"]) == 50
    assert jb["totalPages"] == 3
    assert jb["totals"]["count"] == 250

    csv_res = client.post(
        "/api/backtest/runs/r_n43_api/analytics/csv",
        json={"commonParams": params},
    )
    assert csv_res.status_code == 200
    assert "text/csv" in csv_res.headers.get("content-type", "")
    assert len(csv_res.text.splitlines()) == 251

    insp_res = client.post(
        "/api/backtest/runs/r_n43_api/analytics/inspect-trades",
        json={"commonParams": params, "mode": "by_ids", "tradeIds": ["t_0", "t_249"]},
    )
    assert insp_res.status_code == 200
    assert sorted(t["id"] for t in insp_res.json()["trades"]) == ["t_0", "t_249"]

    locked_insp = client.post(
        "/api/backtest/runs/r_n43_api/analytics/inspect-trades",
        json={
            "commonParams": _default_params(lockboxEnabled=True),
            "mode": "by_ids",
            "tradeIds": ["t_0", "t_249"],
            "includeRevealedVault": False,
        },
    )
    assert locked_insp.status_code == 200
    assert [t["id"] for t in locked_insp.json()["trades"]] == ["t_0"]


def test_analyzer_endpoints(env):
    client, _ = env
    trades = [_make_trade(i, i * 2, i % 2 == 0) for i in range(20)]
    save_res = client.post(
        "/api/backtest/runs",
        json={
            "id": "r_n45_api",
            "symbol": "XAUUSD",
            "from_ms": BASE_TS,
            "to_ms": BASE_TS + 40 * DAY,
            "step_sec": 60,
            "spread_pips": 1.0,
            "htf_alignment": "ny_close",
            "meta": {"digits": 2, "pointSize": 0.01, "pipSize": 0.1},
            "trades": trades,
        },
    )
    assert save_res.status_code == 200
    params = _default_params()

    r = client.post(
        "/api/backtest/runs/r_n45_api/analytics/analyzer",
        json={"commonParams": params, "grouping": "exact", "minSample": 2, "activePreviewFilter": None},
    )
    assert r.status_code == 200, r.text
    assert r.json()["baseKpis"]["totalTrades"] == 20
    assert all(p.get("trade") is None for p in r.json()["baseCurve"])

    opt = client.post(
        "/api/backtest/runs/r_n45_api/analytics/analyzer/optimize",
        json={
            "commonParams": params,
            "minSample": 2,
            "riskThresholds": {
                "lowMaxEquityDdPct": 5, "lowMaxEquityDdMoney": 50, "lowDdUnit": "pct",
                "medMaxEquityDdPct": 12, "medMaxEquityDdMoney": 120, "medDdUnit": "pct",
                "highMaxEquityDdPct": 100, "highMaxEquityDdMoney": 1000, "highDdUnit": "pct",
            },
        },
    )
    assert opt.status_code == 200, opt.text
    assert "topProfit" in opt.json()

    uni = client.post(
        "/api/backtest/runs/r_n45_api/analytics/analyzer/unify",
        json={
            "commonParams": params,
            "basketRules": [
                {"id": "r1", "label": "M5", "allowedTfs": ["M5"], "allowedHours": list(range(24)), "side": "ALL", "selectedZoneKeys": [], "grouping": "exact"},
            ],
        },
    )
    assert uni.status_code == 200, uni.text


