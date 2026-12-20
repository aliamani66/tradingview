from fastapi.testclient import TestClient
import flagpro_service as db
from main import app

url = "/api/backtest/pattern-lab/runs"
data = dict(run_id="r", symbol="EURUSD", profile_signature="abc", config={}, units_total=3)


def client_for(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "SQLITE_PATH", str(tmp_path / "lab.sqlite"))
    db.init_flagpro_sqlite()
    return TestClient(app)


def test_runs(tmp_path, monkeypatch):
    c = client_for(tmp_path, monkeypatch)
    payload = dict(data, result={"today": None})
    ids = [c.post(url, json=dict(payload, run_id=r)).json()["id"] for r in ["r", "x", "r"]]
    rows = c.get(url + "?run_id=r").json()
    assert [r["id"] for r in rows] == ids[::2][::-1]
    assert "result" not in rows[0] and "result_json" not in rows[0]
    path = url + "/" + ids[0]
    assert c.get(path).json()["result"] == payload["result"]
    assert c.delete(path).json()["deleted"]
    assert c.get(path).status_code == 404
    assert c.post(url, json=dict(data, result={"nested": [{"vaultRows": []}]})).status_code == 400
