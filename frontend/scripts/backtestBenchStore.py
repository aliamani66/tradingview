"""Exercise the actual Python chunk store without opening the user's database."""
import gzip
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time


def serve(store):
    # Force multi-page reads even for the short fixture.
    store.TRADES_PAGE_SIZE = 8
    for line in sys.stdin:
        request = json.loads(line)
        action = request["action"]
        payload = request["payload"]
        start = time.perf_counter()
        if action == "start":
            store.start_backtest_run(payload)
            result = {}
        elif action == "save":
            result = store.save_backtest_chunk("probe", payload)
        elif action == "status":
            result = store.update_backtest_run_status("probe", payload["status"], payload["meta"])
        elif action == "resume":
            result = store.get_backtest_run_raw("probe", include_carry=True, include_trades=False)["summary"]
        elif action == "finish":
            result = store.finalize_backtest_run("probe", meta_patch=payload)
            pages = store.ensure_backtest_run_pages("probe")
            result["pages"] = pages["total_pages"]
        elif action == "page":
            result = json.loads(gzip.decompress(store.get_backtest_run_page_gz("probe", payload)))
        else:
            raise ValueError(action)
        ms = (time.perf_counter() - start) * 1000
        print(json.dumps({"result": result, "ms": ms}, allow_nan=False), flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="flagpro-parity-") as directory:
        os.environ["FLAGPRO_SQLITE_PATH"] = str(Path(directory) / "probe.sqlite")
        spec = importlib.util.spec_from_file_location("store", sys.argv[1])
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        serve(module)
