from datetime import datetime, timezone

from cache_service import CacheService
import cache_service as cache_mod


def _ts(y: int, m: int, d: int, hh: int, mm: int) -> int:
    return int(datetime(y, m, d, hh, mm, tzinfo=timezone.utc).timestamp() * 1000)


def _bar(ts_ms: int, low: float = 3610.0, high: float = 3620.0, spread: int = 15):
    return {
        "timestamp": ts_ms,
        "open": 3615.0,
        "high": high,
        "low": low,
        "close": 3616.0,
        "volume": 100.0,
        "spread": spread,
    }


def test_get_candles_and_window_heal_interior_15m_hole_from_1m(tmp_path, monkeypatch):
    cache = CacheService(db_path=str(tmp_path / "cache.duckdb"))
    cache.set_feed_mode("dukascopy")
    monkeypatch.setattr(cache_mod.mt5_service, "connected", False)

    # Seed 1m bars covering Mon Nov 30 19:00 .. Tue Dec 1 03:30 UTC (including 3587.26 low at 02:02)
    start_1m = _ts(2026, 11, 30, 19, 0)
    m1_bars = []
    for i in range(510):
        t = start_1m + i * 60_000
        # Normal metals rollover 21:00..22:59
        dt = datetime.fromtimestamp(t / 1000, tz=timezone.utc)
        if 21 <= dt.hour < 23:
            continue
        low = 3587.26 if (dt.day == 1 and dt.hour == 2 and dt.minute == 2) else 3610.0
        m1_bars.append(_bar(t, low=low))
    cache.upsert_candles("XAUUSD", "1m", m1_bars)

    # Seed 15m bars WITH an interior hole: 19:45..02:30 completely missing
    m15_bars = [
        _bar(_ts(2026, 11, 30, 19, 0)),
        _bar(_ts(2026, 11, 30, 19, 15)),
        _bar(_ts(2026, 11, 30, 19, 30)),
        # 7.25h hole!
        _bar(_ts(2026, 12, 1, 2, 45)),
        _bar(_ts(2026, 12, 1, 3, 0)),
        _bar(_ts(2026, 12, 1, 3, 15)),
    ]
    cache.upsert_candles("XAUUSD", "15m", m15_bars)

    # 1) get_candles should heal the interior hole from 1m
    candles, _ = cache.get_candles("XAUUSD", "15m", limit=100)
    ts_map = {c["timestamp"]: c for c in candles}
    target_bucket = _ts(2026, 12, 1, 2, 0)
    assert target_bucket in ts_map
    assert ts_map[target_bucket]["low"] == 3587.26

    # 2) Repeat check directly via get_candles_window on fresh missing window
    cache.delete_candles_in_window("XAUUSD", "15m", _ts(2026, 11, 30, 19, 45), _ts(2026, 12, 1, 2, 45))
    cache._healed_gaps.clear()
    win_candles, _ = cache.get_candles_window(
        "XAUUSD", "15m", center_ts=_ts(2026, 12, 1, 2, 45), before_bars=100, after_bars=100
    )
    win_map = {c["timestamp"]: c for c in win_candles}
    assert target_bucket in win_map
    assert win_map[target_bucket]["low"] == 3587.26


def test_connected_mt5_heals_interior_hole_via_fetch_candles_range(tmp_path, monkeypatch):
    cache = CacheService(db_path=str(tmp_path / "cache.duckdb"))
    cache.set_feed_mode("dukascopy")
    monkeypatch.setattr(cache_mod.mt5_service, "connected", True)
    monkeypatch.setattr(
        cache_mod.mt5_service, "get_latest_broker_timestamp_ms", lambda: _ts(2026, 12, 1, 6, 0)
    )
    monkeypatch.setattr(cache_mod.mt5_service, "fetch_latest_candles", lambda *a, **kw: [])

    calls = []

    def fake_range(symbol, tf, start_ms, end_ms):
        calls.append((symbol, tf, start_ms, end_ms))
        return [_bar(_ts(2026, 12, 1, 2, 0), low=3587.26)]

    monkeypatch.setattr(cache_mod.mt5_service, "fetch_candles_range", fake_range)

    # Seed 15m with 7.25h hole and max_ts == broker now so delta sync wouldn't touch earlier bars
    cache.upsert_candles(
        "XAUUSD",
        "15m",
        [
            _bar(_ts(2026, 11, 30, 19, 30)),
            _bar(_ts(2026, 12, 1, 6, 0)),
        ],
    )

    candles, _ = cache.get_candles("XAUUSD", "15m", limit=100)
    assert any(c["low"] == 3587.26 for c in candles)
    assert len(calls) == 1


def test_weekend_close_gap_is_not_treated_as_hole(tmp_path, monkeypatch):
    cache = CacheService(db_path=str(tmp_path / "cache.duckdb"))
    cache.set_feed_mode("dukascopy")
    monkeypatch.setattr(cache_mod.mt5_service, "connected", True)
    monkeypatch.setattr(
        cache_mod.mt5_service, "get_latest_broker_timestamp_ms", lambda: _ts(2026, 11, 30, 0, 0)
    )
    monkeypatch.setattr(cache_mod.mt5_service, "fetch_latest_candles", lambda *a, **kw: [])

    range_calls = []
    monkeypatch.setattr(
        cache_mod.mt5_service,
        "fetch_candles_range",
        lambda *a, **kw: range_calls.append(a) or [],
    )

    # Friday 2026-11-27 20:45 -> Sunday 2026-11-29 23:00 (normal weekend market close)
    cache.upsert_candles(
        "XAUUSD",
        "15m",
        [
            _bar(_ts(2026, 11, 27, 20, 45)),
            _bar(_ts(2026, 11, 29, 23, 0)),
            _bar(_ts(2026, 11, 30, 0, 0)),
        ],
    )

    candles, _ = cache.get_candles("XAUUSD", "15m", limit=100)
    assert len(candles) == 3
    assert range_calls == []


def test_heals_two_hour_15m_hole_from_local_5m_without_mt5_call(tmp_path, monkeypatch):
    cache = CacheService(db_path=str(tmp_path / "cache.duckdb"))
    cache.set_feed_mode("dukascopy")
    monkeypatch.setattr(cache_mod.mt5_service, "connected", True)
    monkeypatch.setattr(
        cache_mod.mt5_service, "get_latest_broker_timestamp_ms", lambda: _ts(2026, 12, 15, 2, 0)
    )
    monkeypatch.setattr(cache_mod.mt5_service, "fetch_latest_candles", lambda *a, **kw: [])

    range_calls = []
    monkeypatch.setattr(
        cache_mod.mt5_service,
        "fetch_candles_range",
        lambda *a, **kw: range_calls.append(a) or [],
    )

    # Seed 5m bars covering 2026-12-14 23:00 .. 2026-12-15 01:30 including the 3652.72 wick at 23:30
    m5_bars = []
    start_5m = _ts(2026, 12, 14, 23, 0)
    for i in range(30):
        t = start_5m + i * 300_000
        low = 3652.72 if t == _ts(2026, 12, 14, 23, 30) else 3660.0
        m5_bars.append(_bar(t, low=low))
    cache.upsert_candles("XAUUSD", "5m", m5_bars)

    # Seed 15m with a 2-hour interior hole: 23:30..01:00 missing (< 3h MT5 threshold)
    cache.upsert_candles(
        "XAUUSD",
        "15m",
        [
            _bar(_ts(2026, 12, 14, 23, 0), low=3657.24),
            _bar(_ts(2026, 12, 14, 23, 15), low=3658.32),
            # 2-hour hole (23:30..01:00 missing in 15m while present in 5m)
            _bar(_ts(2026, 12, 15, 1, 15), low=3667.95),
            _bar(_ts(2026, 12, 15, 1, 30), low=3669.65),
        ],
    )

    candles, _ = cache.get_candles("XAUUSD", "15m", limit=100)
    ts_map = {c["timestamp"]: c for c in candles}
    assert _ts(2026, 12, 14, 23, 30) in ts_map
    assert ts_map[_ts(2026, 12, 14, 23, 30)]["low"] == 3652.72
    assert range_calls == []
