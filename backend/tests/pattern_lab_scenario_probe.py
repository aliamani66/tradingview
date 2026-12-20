"""Round-trip a test scenario through the real routes, with an isolated SQLite store."""
import json
from pathlib import Path
import shutil
import sys
import tempfile

from fastapi import FastAPI
from fastapi.testclient import TestClient


def main():
    with tempfile.TemporaryDirectory() as root:
        # The service initializes SQLite at import, relative to its own file.
        shutil.copyfile(Path(__file__).resolve().parents[1] / "flagpro_service.py",
                        Path(root) / "flagpro_service.py")
        sys.path.insert(0, root)
        import flagpro_service as service
        assert Path(service.SQLITE_PATH).resolve().is_relative_to(Path(root).resolve())
        app = FastAPI()
        app.include_router(service.flagpro_router)
        path = "/api/flagpro/scenarios"
        with TestClient(app) as client:
            client.post(path, json=json.load(sys.stdin)).raise_for_status()
        with TestClient(app) as client:
            data = client.get(path).raise_for_status().json()
        assert len(data) == 1
        print(json.dumps(data[0]))


if __name__ == "__main__":
    main()
