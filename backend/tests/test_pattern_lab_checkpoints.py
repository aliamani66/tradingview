from test_pattern_lab_store import client_for, url, data


def test_resume(tmp_path, monkeypatch):
    c = client_for(tmp_path, monkeypatch)
    rid = c.post(url + "/start", json=data).json()["id"]
    path = url + "/" + rid
    for key in ["today", "history:0", "today"]:
        assert c.post(path + "/unit", json=dict(unit_key=key, payload={})).is_success
    assert c.patch(path + "/status", json={"status": "paused"}).is_success
    resume = dict(data, resume_pl_run_id=rid)
    for field in ("run_id", "profile_signature", "algorithm_version"):
        assert c.post(url + "/start", json=dict(resume, **{field: "other"})).status_code == 409
    row = c.post(url + "/start", json=resume).json()
    assert row["units_done"] == len(row["checkpoints"]) == 2
    assert c.post(path + "/unit", json=dict(unit_key="history:1", payload={})).is_success
    assert c.post(path + "/finalize", json={"result": {}}).is_success
    assert c.get(path).json()["status"] == "completed"
    assert c.post(url + "/start", json=resume).status_code == 409
