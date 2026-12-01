import datetime as dt
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query

import flagpro_service
from backtest_import_service import SOURCES, BacktestImportService
from backtest_store import MINUTE_MS, BacktestStore
from dukascopy_service import DUKASCOPY_INSTRUMENTS

backtest_router = APIRouter(prefix="/api/backtest", tags=["backtest"])

DEFAULT_CANDLE_LIMIT = 50_000
MAX_CANDLE_LIMIT = 100_000
MAX_IMPORT_DAYS = 3 * 365 + 1  # largest allowed end - start, in days (about 3 years)
_FAR_FUTURE_MS = 4_102_444_800_000  # 2100-01-01

_RUN_FIELDS = ("id", "symbol", "from_ms", "to_ms", "step_sec", "spread_pips", "htf_alignment", "trades")

_store: Optional[BacktestStore] = None
_import_service: Optional[BacktestImportService] = None


def configure(store: BacktestStore, import_service: BacktestImportService) -> None:
    global _store, _import_service
    _store = store
    _import_service = import_service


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
    if (end_d - start_d).days > MAX_IMPORT_DAYS:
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
def get_run(run_id: str) -> Dict[str, Any]:
    run = flagpro_service.get_backtest_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return run


@backtest_router.delete("/runs/{run_id}")
def delete_run(run_id: str) -> Dict[str, bool]:
    return {"deleted": flagpro_service.delete_backtest_run(run_id)}
