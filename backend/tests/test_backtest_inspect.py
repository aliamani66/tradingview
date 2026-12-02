import pytest
from fastapi.testclient import TestClient

import backtest_api
import flagpro_service
from backtest_store import BacktestStore
from cache_service import CacheService
from main import app

MIN = 60_000
HOUR = 3_600_000
DAY = 86_400_000
BASE = 1_704_067_200_000  # 2024-01-01T00:00:00Z (aligned to day, 4h, 1h, 1m)


def _bar(ts: int, open_: float = 1.1, high: float = 1.2, low: float = 1.0, close: float = 1.15, volume: float = 10.0, spread: int = 2):
    return {
        "timestamp": ts,
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": volume,
        "spread": spread,
    }


def _read_cache_rows(cache: CacheService, symbol: str, tf: str):
    with cache._lock:
        rows = cache.conn.execute(
            """
            SELECT timestamp, open, high, low, close, volume, spread
            FROM ohlcv_candles
            WHERE symbol = ? AND timeframe = ?
            ORDER BY timestamp ASC
            """,
            (symbol, tf),
        ).fetchall()
    return [
        {
            "timestamp": int(r[0]),
            "open": float(r[1]),
            "high": float(r[2]),
            "low": float(r[3]),
            "close": float(r[4]),
            "volume": float(r[5]),
            "spread": int(r[6]),
        }
        for r in rows
    ]


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(flagpro_service, "SQLITE_PATH", str(tmp_path / "t.sqlite"))
    flagpro_service.init_flagpro_sqlite()
    store = BacktestStore(str(tmp_path / "bt.duckdb"))
    cache = CacheService(str(tmp_path / "cache.duckdb"))
    monkeypatch.setattr(backtest_api, "_store", store)
    monkeypatch.setattr(backtest_api, "_cache_service", cache)
    yield TestClient(app), store, cache
    store.close()
    cache.close()


def test_copies_store_bars_and_replaces_existing_1m(env):
    client, store, cache = env
    span_start = BASE + 10 * HOUR
    span_end = BASE + 12 * HOUR

    # Pre-existing synthetic 1m bars in cache inside [10:00, 12:00)
    cache.upsert_candles(
        "EURUSD",
        "1m",
        [
            _bar(span_start, open_=9.0, high=9.5, low=8.5, close=9.1, volume=999.0),
            _bar(span_start + 90 * MIN, open_=8.0, high=8.5, low=7.5, close=8.1, volume=888.0),
        ],
    )

    # Store 1m bars in the same window
    store_bars = [
        {"timestamp": span_start, "open": 1.100, "high": 1.105, "low": 1.095, "close": 1.102, "volume": 12.0},
        {"timestamp": span_start + MIN, "open": 1.102, "high": 1.108, "low": 1.101, "close": 1.106, "volume": 18.0},
        {"timestamp": span_start + 65 * MIN, "open": 1.106, "high": 1.110, "low": 1.104, "close": 1.109, "volume": 25.0},
    ]
    store.upsert_m1("EURUSD", store_bars)

    # Pass unaligned timestamps inside [10:00, 12:00) to exercise whole-hour rounding
    r = client.post(
        "/api/backtest/inspect-window",
        json={
            "symbol": "eurusd",
            "from_ms": span_start + 15 * MIN,
            "to_ms": span_start + 75 * MIN,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["copied_m1"] == 3

    cached_1m = _read_cache_rows(cache, "EURUSD", "1m")
    assert [
        {k: row[k] for k in ("timestamp", "open", "high", "low", "close", "volume")}
        for row in cached_1m
        if span_start <= row["timestamp"] < span_end
    ] == store_bars


def test_rebuilds_intraday_timeframes_only(env):
    client, store, cache = env
    span_start = BASE + 8 * HOUR
    span_end = BASE + 10 * HOUR

    # Stale intraday candles inside the span (should be wiped and rebuilt)
    for tf in ("5m", "15m", "30m", "1h"):
        cache.upsert_candles("EURUSD", tf, [_bar(span_start + 30 * MIN, close=9.99)])

    # Marker HTF candles (must remain untouched)
    marker_4h = _bar(span_start, open_=4.1, high=4.4, low=4.0, close=4.2, volume=400.0, spread=4)
    marker_1d = _bar(BASE, open_=7.1, high=7.4, low=7.0, close=7.2, volume=700.0, spread=7)
    marker_1w = _bar(BASE, open_=6.1, high=6.4, low=6.0, close=6.2, volume=600.0, spread=6)
    cache.upsert_candles("EURUSD", "4h", [marker_4h])
    cache.upsert_candles("EURUSD", "1D", [marker_1d])
    cache.upsert_candles("EURUSD", "1W", [marker_1w])

    store.upsert_m1(
        "EURUSD",
        [
            {"timestamp": span_start + 0 * MIN, "open": 1.100, "high": 1.105, "low": 1.099, "close": 1.102, "volume": 10.0},
            {"timestamp": span_start + 1 * MIN, "open": 1.102, "high": 1.108, "low": 1.101, "close": 1.104, "volume": 15.0},
            {"timestamp": span_start + 6 * MIN, "open": 1.104, "high": 1.106, "low": 1.098, "close": 1.101, "volume": 20.0},
            {"timestamp": span_start + 20 * MIN, "open": 1.101, "high": 1.109, "low": 1.100, "close": 1.107, "volume": 25.0},
            {"timestamp": span_start + 35 * MIN, "open": 1.107, "high": 1.110, "low": 1.105, "close": 1.109, "volume": 30.0},
            {"timestamp": span_start + 65 * MIN, "open": 1.109, "high": 1.112, "low": 1.106, "close": 1.111, "volume": 40.0},
        ],
    )

    r = client.post(
        "/api/backtest/inspect-window",
        json={"symbol": "EURUSD", "from_ms": span_start, "to_ms": span_end},
    )
    assert r.status_code == 200
    assert r.json() == {
        "copied_m1": 6,
        "rebuilt": {"5m": 5, "15m": 4, "30m": 3, "1h": 2},
    }

    rows_5m = _read_cache_rows(cache, "EURUSD", "5m")
    assert len(rows_5m) == 5
    assert rows_5m[0]["timestamp"] == span_start
    assert rows_5m[0]["open"] == pytest.approx(1.100)
    assert rows_5m[0]["high"] == pytest.approx(1.108)
    assert rows_5m[0]["low"] == pytest.approx(1.099)
    assert rows_5m[0]["close"] == pytest.approx(1.104)
    assert rows_5m[0]["volume"] == pytest.approx(25.0)

    rows_1h = _read_cache_rows(cache, "EURUSD", "1h")
    assert len(rows_1h) == 2
    assert rows_1h[0]["timestamp"] == span_start
    assert rows_1h[0]["open"] == pytest.approx(1.100)
    assert rows_1h[0]["high"] == pytest.approx(1.110)
    assert rows_1h[0]["low"] == pytest.approx(1.098)
    assert rows_1h[0]["close"] == pytest.approx(1.109)
    assert rows_1h[0]["volume"] == pytest.approx(100.0)
    assert rows_1h[1]["timestamp"] == span_start + HOUR
    assert rows_1h[1]["close"] == pytest.approx(1.111)

    assert _read_cache_rows(cache, "EURUSD", "4h") == [marker_4h]
    assert _read_cache_rows(cache, "EURUSD", "1D") == [marker_1d]
    assert _read_cache_rows(cache, "EURUSD", "1W") == [marker_1w]


def test_rows_outside_span_untouched(env):
    client, store, cache = env
    span_start = BASE + 10 * HOUR
    span_end = BASE + 12 * HOUR

    before_1m = _bar(span_start - MIN, close=2.22)
    after_1m = _bar(span_end, close=3.33)
    before_1h = _bar(span_start - HOUR, close=4.44)
    after_1h = _bar(span_end, close=5.55)
    before_5m = _bar(span_start - 5 * MIN, close=6.66)
    after_5m = _bar(span_end, close=7.77)

    cache.upsert_candles("EURUSD", "1m", [before_1m, after_1m])
    cache.upsert_candles("EURUSD", "1h", [before_1h, after_1h])
    cache.upsert_candles("EURUSD", "5m", [before_5m, after_5m])

    # Store has bars outside and inside the span; only inside [span_start, span_end) is copied
    store.upsert_m1(
        "EURUSD",
        [
            {"timestamp": span_start - MIN, "open": 1.0, "high": 1.1, "low": 0.9, "close": 1.05, "volume": 5.0},
            {"timestamp": span_start, "open": 1.2, "high": 1.3, "low": 1.1, "close": 1.25, "volume": 8.0},
            {"timestamp": span_end, "open": 1.4, "high": 1.5, "low": 1.3, "close": 1.45, "volume": 9.0},
        ],
    )

    r = client.post(
        "/api/backtest/inspect-window",
        json={"symbol": "EURUSD", "from_ms": span_start, "to_ms": span_end},
    )
    assert r.status_code == 200
    assert r.json()["copied_m1"] == 1

    rows_1m = {row["timestamp"]: row for row in _read_cache_rows(cache, "EURUSD", "1m")}
    assert rows_1m[span_start - MIN] == before_1m
    assert rows_1m[span_end] == after_1m
    assert rows_1m[span_start]["close"] == pytest.approx(1.25)

    rows_1h = {row["timestamp"]: row for row in _read_cache_rows(cache, "EURUSD", "1h")}
    assert rows_1h[span_start - HOUR] == before_1h
    assert rows_1h[span_end] == after_1h
    assert rows_1h[span_start]["close"] == pytest.approx(1.25)

    rows_5m = {row["timestamp"]: row for row in _read_cache_rows(cache, "EURUSD", "5m")}
    assert rows_5m[span_start - 5 * MIN] == before_5m
    assert rows_5m[span_end] == after_5m


def test_span_limit(env):
    client, store, _ = env
    store.upsert_m1(
        "EURUSD",
        [{"timestamp": BASE, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "volume": 10.0}],
    )

    # 15 days -> 400
    r_15d = client.post(
        "/api/backtest/inspect-window",
        json={"symbol": "EURUSD", "from_ms": BASE, "to_ms": BASE + 15 * DAY},
    )
    assert r_15d.status_code == 400

    # Rounding pushes > 14 days -> 400
    r_round_over = client.post(
        "/api/backtest/inspect-window",
        json={"symbol": "EURUSD", "from_ms": BASE + 30 * MIN, "to_ms": BASE + 14 * DAY + 10 * MIN},
    )
    assert r_round_over.status_code == 400

    # Invalid range to_ms <= from_ms -> 400
    r_bad_order = client.post(
        "/api/backtest/inspect-window",
        json={"symbol": "EURUSD", "from_ms": BASE + HOUR, "to_ms": BASE + HOUR},
    )
    assert r_bad_order.status_code == 400

    # Exactly 14 days -> 200
    r_14d = client.post(
        "/api/backtest/inspect-window",
        json={"symbol": "EURUSD", "from_ms": BASE, "to_ms": BASE + 14 * DAY},
    )
    assert r_14d.status_code == 200


def test_empty_store_window_is_404(env):
    client, store, cache = env
    span_start = BASE + 10 * HOUR
    span_end = BASE + 12 * HOUR

    existing = _bar(span_start, close=5.55)
    cache.upsert_candles("EURUSD", "1m", [existing])
    # Store only has data outside the window
    store.upsert_m1(
        "EURUSD",
        [{"timestamp": BASE, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "volume": 10.0}],
    )

    r = client.post(
        "/api/backtest/inspect-window",
        json={"symbol": "EURUSD", "from_ms": span_start, "to_ms": span_end},
    )
    assert r.status_code == 404
    assert _read_cache_rows(cache, "EURUSD", "1m") == [existing]


def test_feed_mode_unchanged(env):
    client, store, cache = env
    span_start = BASE + 10 * HOUR
    span_end = BASE + 11 * HOUR
    store.upsert_m1(
        "EURUSD",
        [{"timestamp": span_start, "open": 1.1, "high": 1.2, "low": 1.0, "close": 1.15, "volume": 10.0}],
    )

    for mode in ("oanda", "mock", "auto"):
        cache.set_feed_mode(mode)
        assert cache.get_feed_mode() == mode
        r = client.post(
            "/api/backtest/inspect-window",
            json={"symbol": "EURUSD", "from_ms": span_start, "to_ms": span_end},
        )
        assert r.status_code == 200
        assert cache.get_feed_mode() == mode


def test_rebuild_window_from_1m_aligns_partial_buckets(env):
    _, _, cache = env
    # Seed 1m bars at 10:01 (in 10:00..10:05) and 10:14 (in 10:10..10:15)
    # plus outside markers on 5m at 09:55 and 10:15
    t0 = BASE + 10 * HOUR
    before_5m = _bar(t0 - 5 * MIN, close=2.22)
    after_5m = _bar(t0 + 15 * MIN, close=3.33)
    stale_5m = _bar(t0 + 5 * MIN, close=9.99)
    cache.upsert_candles("EURUSD", "5m", [before_5m, stale_5m, after_5m])
    cache.upsert_candles(
        "EURUSD",
        "1m",
        [
            _bar(t0 + 1 * MIN, open_=1.10, high=1.15, low=1.08, close=1.12, volume=5.0),
            _bar(t0 + 3 * MIN, open_=1.12, high=1.18, low=1.11, close=1.16, volume=7.0),
            _bar(t0 + 14 * MIN, open_=1.20, high=1.25, low=1.19, close=1.22, volume=9.0),
        ],
    )

    # Pass unaligned [10:02, 10:12) -> aligns to [10:00, 10:15) for 5m
    rebuilt = cache.rebuild_window_from_1m("EURUSD", t0 + 2 * MIN, t0 + 12 * MIN, ["5m"])
    assert rebuilt == {"5m": 2}

    rows_5m = {row["timestamp"]: row for row in _read_cache_rows(cache, "EURUSD", "5m")}
    assert set(rows_5m.keys()) == {t0 - 5 * MIN, t0, t0 + 10 * MIN, t0 + 15 * MIN}
    assert rows_5m[t0 - 5 * MIN] == before_5m
    assert rows_5m[t0 + 15 * MIN] == after_5m
    assert rows_5m[t0]["open"] == pytest.approx(1.10)
    assert rows_5m[t0]["high"] == pytest.approx(1.18)
    assert rows_5m[t0]["low"] == pytest.approx(1.08)
    assert rows_5m[t0]["close"] == pytest.approx(1.16)
    assert rows_5m[t0]["volume"] == pytest.approx(12.0)
    assert rows_5m[t0 + 10 * MIN]["close"] == pytest.approx(1.22)

