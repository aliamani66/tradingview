"""Exercise the actual Node worker shim through an isolated loopback API."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import threading
import time

from fastapi import FastAPI
import pytest
import uvicorn

import backtest_api
import flagpro_service


@pytest.mark.skipif(not shutil.which("node"), reason="Node unavailable")
def test_pattern_lab_cli(tmp_path, monkeypatch):
    frontend = Path(__file__).resolve().parents[2] / "frontend"
    if not (frontend / "node_modules/esbuild").exists():
        pytest.skip("install the frontend dependencies first")
    monkeypatch.setattr(flagpro_service, "SQLITE_PATH", str(tmp_path / "lab.sqlite"))
    flagpro_service.init_flagpro_sqlite()
    app = FastAPI()
    bundle = tmp_path / "fixture.cjs"
    subprocess.run(["node", "-e", """
      require('esbuild').buildSync({entryPoints:['src/flagpro/__tests__/fixtures/patternLab.ts'],
        platform:'node',bundle:true,outfile:process.argv[1]})
    """, str(bundle)], cwd=frontend, check=True)
    fixture = json.loads(subprocess.check_output(["node", "-e",
        "console.log(JSON.stringify(require(process.argv[1]).buildFullSpanPatternLabFixture()))",
        str(bundle)], cwd=frontend))

    @app.get("/api/backtest/runs/sample")
    def sample():
        start = fixture["originMs"]
        trades = fixture["setups"]
        return dict(id="sample", symbol="EURUSD", from_ms=start, spread_pips=1,
                    to_ms=start + round((fixture["researchEndMs"] - start) / .8),
                    trades=trades, trades_count=len(trades), status="completed")

    app.include_router(backtest_api.backtest_router)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()

        def cli(*args):
            return json.loads(subprocess.check_output(
                ["node", "scripts/runPatternLabHeadless.mjs", *args, "--json"],
                env=dict(os.environ, PROCHARTS_API_BASE=url), cwd=frontend, timeout=90))

        try:
            for _ in range(100):
                if server.started:
                    break
                time.sleep(.02)
            assert cli("list") == []
            result = cli("run", "--run-id", "sample", "--concurrency", "2")
            assert result["previewOnly"] and result["selectedCount"] > 0
            saved = cli("show", "--id", result["plRunId"])
            assert saved["result"]["selectedKeys"] == [r["executionKey"] for r in result["rules"]]
            assert saved["units_done"] == saved["units_total"] > 1
        finally:
            server.should_exit = True
            thread.join(5)
