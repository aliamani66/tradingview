import json
import logging
import os
import subprocess
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Dict, Optional, Tuple

logger = logging.getLogger("analytics_sidecar")

_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_DEFAULT_SCRIPT = os.path.join(_REPO_ROOT, "frontend", "scripts", "runAnalyticsSidecar.mjs")


class AnalyticsSidecarManager:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: Optional[int] = None,
        script_path: str = _DEFAULT_SCRIPT,
    ) -> None:
        self.host = host
        self.port = int(port or os.getenv("FLAGPRO_ANALYTICS_PORT") or "8011")
        self.script_path = script_path
        self.base_url = f"http://{self.host}:{self.port}"
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen] = None

    def _node_command(self) -> list[str]:
        cmd = ["node"]
        try:
            mb = int(os.getenv("FLAGPRO_ANALYTICS_MAX_OLD_SPACE_MB", "0"))
        except ValueError:
            mb = 0
        if mb > 0:
            cmd.append(f"--max-old-space-size={mb}")
        return [*cmd, self.script_path]

    def _is_healthy(self, timeout: float = 0.5) -> bool:
        try:
            with urllib.request.urlopen(f"{self.base_url}/health", timeout=timeout) as resp:
                return resp.status == 200
        except Exception:
            return False

    def ensure_started(self, sqlite_path: str = "", wait_timeout: float = 25.0) -> None:
        if self._is_healthy():
            return
        with self._lock:
            if self._is_healthy():
                return
            if self._proc is None or self._proc.poll() is not None:
                if not os.path.exists(self.script_path):
                    raise RuntimeError(f"Analytics sidecar script missing: {self.script_path}")
                env = os.environ.copy()
                env["FLAGPRO_ANALYTICS_PORT"] = str(self.port)
                if sqlite_path:
                    env["FLAGPRO_SQLITE_PATH"] = sqlite_path
                logger.info("Starting Node.js analytics sidecar on %s", self.base_url)
                self._proc = subprocess.Popen(
                    self._node_command(),
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    cwd=os.path.dirname(os.path.dirname(self.script_path)),
                )
            deadline = time.monotonic() + wait_timeout
            while time.monotonic() < deadline:
                if self._proc is not None and self._proc.poll() is not None:
                    err_text = ""
                    if self._proc.stderr is not None:
                        try:
                            err_text = self._proc.stderr.read().decode("utf-8", errors="replace").strip()
                        except Exception:
                            pass
                    code = self._proc.returncode
                    self._proc = None
                    raise RuntimeError(f"Analytics sidecar exited early (code={code}): {err_text}")
                if self._is_healthy(timeout=0.5):
                    return
                time.sleep(0.15)
            raise RuntimeError(f"Analytics sidecar failed to become healthy within {wait_timeout}s")

    def shutdown(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
        if proc is not None and proc.poll() is None:
            logger.info("Stopping Node.js analytics sidecar...")
            proc.terminate()
            try:
                proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                proc.kill()

    def get_json(
        self,
        path: str,
        sqlite_path: str = "",
        timeout: float = 30.0,
    ) -> Tuple[int, Dict[str, Any]]:
        self.ensure_started(sqlite_path=sqlite_path)
        headers: Dict[str, str] = {}
        if sqlite_path:
            headers["X-Sqlite-Path"] = sqlite_path
        req = urllib.request.Request(f"{self.base_url}{path}", headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            body_bytes = exc.read()
            try:
                parsed = json.loads(body_bytes.decode("utf-8"))
            except Exception:
                parsed = {"detail": body_bytes.decode("utf-8", errors="replace") or str(exc)}
            return exc.code, parsed

    def post_json(
        self,
        path: str,
        payload: Dict[str, Any],
        sqlite_path: str = "",
        timeout: float = 60.0,
    ) -> Tuple[int, Dict[str, Any]]:
        status, raw_body, _ = self.post_raw(path, payload, sqlite_path=sqlite_path, timeout=timeout)
        try:
            parsed = json.loads(raw_body.decode("utf-8"))
        except Exception:
            parsed = {"detail": raw_body.decode("utf-8", errors="replace")}
        return status, parsed

    def post_raw(
        self,
        path: str,
        payload: Dict[str, Any],
        sqlite_path: str = "",
        timeout: float = 60.0,
    ) -> Tuple[int, bytes, str]:
        self.ensure_started(sqlite_path=sqlite_path)
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if sqlite_path:
            headers["X-Sqlite-Path"] = sqlite_path
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=raw,
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, resp.read(), str(resp.headers.get("Content-Type") or "application/json")
        except urllib.error.HTTPError as exc:
            body_bytes = exc.read()
            return exc.code, body_bytes, str(exc.headers.get("Content-Type") or "application/json")

    def invalidate_run(self, run_id: Optional[str] = None, sqlite_path: str = "") -> None:
        if not self._is_healthy(timeout=0.25):
            return
        try:
            raw = json.dumps(
                {"runId": run_id, "sqlitePath": sqlite_path or None},
                ensure_ascii=False,
            ).encode("utf-8")
            headers = {"Content-Type": "application/json"}
            if sqlite_path:
                headers["X-Sqlite-Path"] = sqlite_path
            req = urllib.request.Request(
                f"{self.base_url}/cache/invalidate",
                data=raw,
                headers=headers,
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=2.0):
                pass
        except Exception as exc:
            logger.debug("Sidecar cache invalidation skipped: %s", exc)


sidecar_manager = AnalyticsSidecarManager()
