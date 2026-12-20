import datetime as dt
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query

import cache_service as _cache_module
import flagpro_service
from backtest_import_service import SOURCES, BacktestImportService
from backtest_store import MINUTE_MS, BacktestStore
from cache_service import CacheService
from dukascopy_service import DUKASCOPY_INSTRUMENTS

backtest_router = APIRouter(prefix="/api/backtest", tags=["backtest"])

DEFAULT_CANDLE_LIMIT = 50_000
MAX_CANDLE_LIMIT = 100_000
MAX_IMPORT_DAYS = 3 * 365 + 1  # online downloads (dukascopy) limited to 3 years per job
MAX_LOCAL_IMPORT_DAYS = 25 * 365 + 7  # local MT5 .hcc + terminal history supports multi-decade archives
HOUR_MS = 3_600_000
DAY_MS = 86_400_000
MAX_INSPECT_SPAN_MS = 14 * DAY_MS
INSPECT_REBUILD_TFS = ["5m", "15m", "30m", "1h"]
_FAR_FUTURE_MS = 4_102_444_800_000  # 2100-01-01

_RUN_FIELDS = ("id", "symbol", "from_ms", "to_ms", "step_sec", "spread_pips", "htf_alignment", "trades")
_START_RUN_FIELDS = ("id", "symbol", "from_ms", "to_ms", "step_sec", "spread_pips", "htf_alignment")

_store: Optional[BacktestStore] = None
_import_service: Optional[BacktestImportService] = None
_cache_service: Optional[CacheService] = None


def configure(
    store: BacktestStore,
    import_service: BacktestImportService,
    cache: Optional[CacheService] = None,
) -> None:
    global _store, _import_service, _cache_service
    _store = store
    _import_service = import_service
    if cache is not None:
        _cache_service = cache


def _get_cache() -> CacheService:
    return _cache_service if _cache_service is not None else _cache_module.cache_service


def _get_store() -> BacktestStore:
    if _store is None:
        raise HTTPException(status_code=503, detail="Backtest store is not configured")
    return _store


def _get_import_service() -> BacktestImportService:
    if _import_service is None:
        raise HTTPException(status_code=503, detail="Backtest import service is not configured")
    return _import_service


def _norm_symbol(symbol: str) -> str:
    return (symbol or "").strip().upper()


@backtest_router.post("/import/start")
def start_import(payload: Dict[str, Any]) -> Dict[str, Any]:
    symbol = _norm_symbol(str(payload.get("symbol") or ""))
    if symbol not in DUKASCOPY_INSTRUMENTS:
        raise HTTPException(status_code=400, detail=f"Unknown symbol: {payload.get('symbol')}")
    source = str(payload.get("source") or "dukascopy")
    if source not in SOURCES:
        raise HTTPException(status_code=400, detail=f"Unknown source: {source}. Use one of {', '.join(SOURCES)}.")
    start_date = str(payload.get("start_date") or "").strip()
    end_date = str(payload.get("end_date") or "").strip()
    try:
        start_d = dt.date.fromisoformat(start_date[:10])
        end_d = dt.date.fromisoformat(end_date[:10])
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date, expected YYYY-MM-DD.")
    if end_d < start_d:
        raise HTTPException(status_code=400, detail="end_date must not be before start_date.")
    max_days = MAX_LOCAL_IMPORT_DAYS if source == "local_hcc" else MAX_IMPORT_DAYS
    if (end_d - start_d).days > max_days:
        if source == "local_hcc":
            raise HTTPException(status_code=400, detail="Local MT5 import range is limited to 25 years.")
        raise HTTPException(status_code=400, detail="Import range is limited to 3 years; choose a shorter range.")
    return _get_import_service().start(
        symbol, start_date, end_date, source=source, proxy_url=str(payload.get("proxy_url") or "")
    )


@backtest_router.get("/import/status")
def import_status() -> Dict[str, Any]:
    return _get_import_service().get_status()


@backtest_router.post("/import/cancel")
def import_cancel() -> Dict[str, Any]:
    return {"cancelled": bool(_get_import_service().cancel()["cancelled"])}


@backtest_router.get("/symbols")
def list_symbols() -> Dict[str, Any]:
    return {"symbols": _get_store().inventory()}


@backtest_router.get("/coverage")
def coverage(symbol: str = Query(...)) -> Dict[str, Any]:
    sym = _norm_symbol(symbol)
    store = _get_store()
    return {"symbol": sym, **store.data_range(sym), "days": store.coverage(sym)}


@backtest_router.get("/candles")
def candles(
    symbol: str = Query(...),
    from_ms: int = Query(0),
    to_ms: int = Query(_FAR_FUTURE_MS),
    limit: int = Query(DEFAULT_CANDLE_LIMIT),
) -> Dict[str, Any]:
    limit = max(1, min(limit, MAX_CANDLE_LIMIT))
    rows = _get_store().get_m1(_norm_symbol(symbol), from_ms, to_ms, limit)
    next_from = rows[-1]["timestamp"] + MINUTE_MS if len(rows) >= limit else None
    return {"candles": rows, "next_from_ms": next_from}


@backtest_router.post("/runs/start")
def start_run(payload: Dict[str, Any]) -> Dict[str, Any]:
    missing = [f for f in _START_RUN_FIELDS if f not in payload]
    if missing:
        raise HTTPException(status_code=400, detail=f"Missing fields: {', '.join(missing)}")
    run_id = str(payload["id"]).strip()
    if not run_id:
        raise HTTPException(status_code=400, detail="id must not be empty")
    try:
        return flagpro_service.start_backtest_run(
            {**payload, "id": run_id, "symbol": _norm_symbol(str(payload["symbol"]))}
        )
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid run: {exc}")


@backtest_router.post("/runs/{run_id}/chunks")
def save_run_chunk(run_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    for req_field in ("chunk_idx", "from_ms", "to_ms", "trades"):
        if req_field not in payload:
            raise HTTPException(status_code=400, detail=f"Missing field: {req_field}")
    try:
        return flagpro_service.save_backtest_chunk(run_id, payload)
    except KeyError:
        raise HTTPException(status_code=404, detail="Run not found")
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid chunk: {exc}")


@backtest_router.post("/runs/{run_id}/finalize")
def finalize_run(run_id: str, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    body = payload or {}
    meta_patch = body.get("meta_patch") if isinstance(body.get("meta_patch"), dict) else None
    res = flagpro_service.finalize_backtest_run(
        run_id,
        early_finalize=bool(body.get("early_finalize", False)),
        meta_patch=meta_patch,
    )
    if res is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return res


@backtest_router.post("/runs/{run_id}/status")
def update_run_status(run_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    status = str(payload.get("status") or "").strip()
    meta_patch = payload.get("meta_patch") if isinstance(payload.get("meta_patch"), dict) else None
    try:
        res = flagpro_service.update_backtest_run_status(run_id, status, meta_patch=meta_patch)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if res is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return res


@backtest_router.post("/runs")
def save_run(payload: Dict[str, Any]) -> Dict[str, Any]:
    missing = [f for f in _RUN_FIELDS if f not in payload]
    if missing:
        raise HTTPException(status_code=400, detail=f"Missing fields: {', '.join(missing)}")
    if not isinstance(payload["trades"], list):
        raise HTTPException(status_code=400, detail="trades must be a list")
    run_id = str(payload["id"]).strip()
    if not run_id:
        raise HTTPException(status_code=400, detail="id must not be empty")
    try:
        flagpro_service.save_backtest_run(
            {**payload, "id": run_id, "symbol": _norm_symbol(str(payload["symbol"]))}
        )
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid run: {exc}")
    return {"saved": True, "id": run_id}


@backtest_router.get("/runs")
def list_runs(symbol: Optional[str] = Query(None)) -> List[Dict[str, Any]]:
    return flagpro_service.list_backtest_runs(_norm_symbol(symbol) if symbol else None)


@backtest_router.get("/runs/{run_id}")
def get_run(
    run_id: str,
    include_carry: bool = Query(True),
    include_trades: bool = Query(True),
) -> Dict[str, Any]:
    run = flagpro_service.get_backtest_run(
        run_id,
        include_carry=include_carry,
        include_trades=include_trades,
    )
    if run is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return run


@backtest_router.delete("/runs/{run_id}")
def delete_run(run_id: str) -> Dict[str, bool]:
    return {"deleted": flagpro_service.delete_backtest_run(run_id)}


@backtest_router.get("/presets")
def list_presets() -> List[Dict[str, Any]]:
    return flagpro_service.list_backtest_presets()


@backtest_router.get("/presets/{preset_ref}")
def get_preset(preset_ref: str) -> Dict[str, Any]:
    preset = flagpro_service.get_backtest_preset(preset_ref)
    if preset is None:
        raise HTTPException(status_code=404, detail="Preset not found")
    return preset


@backtest_router.post("/presets")
def save_preset(payload: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return flagpro_service.save_backtest_preset(payload)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid preset: {exc}")


@backtest_router.delete("/presets/{preset_ref}")
def delete_preset(preset_ref: str) -> Dict[str, bool]:
    return {"deleted": flagpro_service.delete_backtest_preset(preset_ref)}


@backtest_router.post("/inspect-window")
def inspect_window(payload: Dict[str, Any]) -> Dict[str, Any]:
    symbol = _norm_symbol(str(payload.get("symbol") or ""))
    if not symbol:
        raise HTTPException(status_code=400, detail="symbol is required")
    raw_from = payload.get("from_ms")
    raw_to = payload.get("to_ms")
    if raw_from is None or raw_to is None or isinstance(raw_from, bool) or isinstance(raw_to, bool):
        raise HTTPException(status_code=400, detail="from_ms and to_ms are required")
    try:
        from_ms = int(raw_from)
        to_ms = int(raw_to)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="from_ms and to_ms must be integers")
    if to_ms <= from_ms:
        raise HTTPException(status_code=400, detail="to_ms must be greater than from_ms")

    from_rounded = (from_ms // HOUR_MS) * HOUR_MS
    to_rounded = ((to_ms + HOUR_MS - 1) // HOUR_MS) * HOUR_MS
    if to_rounded - from_rounded > MAX_INSPECT_SPAN_MS:
        raise HTTPException(status_code=400, detail="Inspect window span is limited to 14 days")

    bars = _get_store().get_m1(symbol, from_rounded, to_rounded, limit=DEFAULT_CANDLE_LIMIT)
    if not bars:
        raise HTTPException(status_code=404, detail="No backtest bars found in window")

    cache = _get_cache()
    cache.delete_candles_in_window(symbol, "1m", from_rounded, to_rounded)
    cache.upsert_candles(symbol, "1m", bars)
    rebuilt = cache.rebuild_window_from_1m(symbol, from_rounded, to_rounded, INSPECT_REBUILD_TFS)
    return {"copied_m1": len(bars), "rebuilt": rebuilt}


_LAB = "/pattern-lab/runs"
backtest_router.get(_LAB)(flagpro_service.list_pattern_lab_runs)
backtest_router.get(_LAB + "/{pl_run_id}")(flagpro_service.get_pattern_lab_run)


@backtest_router.post(_LAB)
def save_lab(payload: Dict[str, Any]):
    return flagpro_service.save_pattern_lab_run(payload)


@backtest_router.delete(_LAB + "/{pl_run_id}")
def delete_lab(pl_run_id: str):
    return {"deleted": flagpro_service.delete_pattern_lab_run(pl_run_id)}


@backtest_router.post(_LAB + "/start")
def start_lab(payload: Dict[str, Any]):
    return flagpro_service.start_pattern_lab_run(payload)


@backtest_router.post(_LAB + "/{pl_run_id}/unit")
def lab_unit(pl_run_id: str, payload: Dict[str, Any]):
    return flagpro_service.change_pattern_lab_run(pl_run_id, "unit", payload)


@backtest_router.post(_LAB + "/{pl_run_id}/finalize")
def lab_finalize(pl_run_id: str, payload: Dict[str, Any]):
    return flagpro_service.change_pattern_lab_run(pl_run_id, "finalize", payload)


@backtest_router.patch(_LAB + "/{pl_run_id}/status")
def lab_status(pl_run_id: str, payload: Dict[str, Any]):
    return flagpro_service.change_pattern_lab_run(pl_run_id, "status", payload)
