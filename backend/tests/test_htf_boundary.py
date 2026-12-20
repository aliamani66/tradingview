from datetime import datetime, timezone

from cache_service import CacheService
from htf_boundary import (
    broker_time_to_utc_ms,
    ny_bucket_start_ms,
    ny_offset_ms,
)
from mt5_service import MT5Service, _resample_candles
import mt5_service as mt5_mod

H_MS = 3_600_000
DAY_MS = 86_400_000
DAY_SEC = 86_400
WEEK_SEC = 7 * DAY_SEC


def _ts(y, m, d, hh=0, mm=0):
    return int(datetime(y, m, d, hh, mm, tzinfo=timezone.utc).timestamp() * 1000)


def _bar(ts_ms, spread=15):
    return {
        "timestamp": ts_ms,
        "open": 1.0,
        "high": 2.0,
        "low": 0.5,
        "close": 1.5,
        "volume": 100.0,
        "spread": spread,
    }


def test_ny_offset_ms_handles_us_dst():
    assert ny_offset_ms(_ts(2024, 1, 10, 12)) == -5 * H_MS
    assert ny_offset_ms(_ts(2024, 7, 10, 12)) == -4 * H_MS


def test_ny_bucket_day_winter_and_summer():
    assert ny_bucket_start_ms(_ts(2024, 1, 10, 12), DAY_SEC) == _ts(2024, 1, 9, 22)
    assert ny_bucket_start_ms(_ts(2024, 7, 10, 12), DAY_SEC) == _ts(2024, 7, 9, 21)


def test_ny_bucket_day_across_spring_forward():
    # 2024-03-10: DST switch at 02:00 local; day opens 21:00Z instead of 22:00Z
    assert ny_bucket_start_ms(_ts(2024, 3, 9, 12), DAY_SEC) == _ts(2024, 3, 8, 22)
    # 12:00Z on Mar 10 is still inside the trading day that opened Mar 9 22:00Z
    assert ny_bucket_start_ms(_ts(2024, 3, 10, 12), DAY_SEC) == _ts(2024, 3, 9, 22)
    assert ny_bucket_start_ms(_ts(2024, 3, 11, 12), DAY_SEC) == _ts(2024, 3, 10, 21)


def test_ny_bucket_week_opens_sunday_ny_close():
    # Winter: Sunday open 22:00Z
    assert ny_bucket_start_ms(_ts(2024, 1, 10, 12), WEEK_SEC) == _ts(2024, 1, 7, 22)
    # Spring DST week: Sunday Mar 10 2024 opens 21:00Z
    assert ny_bucket_start_ms(_ts(2024, 3, 11, 12), WEEK_SEC) == _ts(2024, 3, 10, 21)
    # Fall DST week: Sunday Nov 3 17:00 NY is after the fallback -> EST, 22:00Z
    assert ny_bucket_start_ms(_ts(2024, 11, 4, 12), WEEK_SEC) == _ts(2024, 11, 3, 22)


def test_ny_bucket_small_tfs_stay_epoch():
    assert ny_bucket_start_ms(_ts(2024, 3, 10, 12, 34), 3600) == _ts(2024, 3, 10, 12)
    assert ny_bucket_start_ms(_ts(2024, 3, 10, 12, 34), 300) == _ts(2024, 3, 10, 12, 30)


def test_resample_candles_mt5_direct_uses_ny_close():
    base = _ts(2024, 3, 8)
    hourly = [_bar(base + i * H_MS) for i in range(4 * 24)]
    out = _resample_candles(hourly, DAY_SEC, 2)
    stamps = [c["timestamp"] for c in out]
    assert stamps[0] == _ts(2024, 3, 7, 22)  # Mar 8 00:00Z is in the prior NY day
    assert _ts(2024, 3, 10, 21) in stamps  # post-DST day open
    assert _ts(2024, 3, 11, 21) in stamps


def test_broker_time_dst_correction():
    # Broker server = UTC + 2h fixed + NY DST. Offset probed "now" (winter) is 7h.
    now_ms = _ts(2024, 1, 15, 12)
    base_offset_ms = 7 * H_MS
    true_utc = _ts(2024, 7, 10, 12)
    broker_ms = true_utc + 6 * H_MS  # summer: UTC + 2h + EDT 4h
    # Without correction a fixed offset lands 1h early
    assert broker_ms - base_offset_ms == true_utc - H_MS
    assert broker_time_to_utc_ms(broker_ms, base_offset_ms, now_ms) == true_utc
    # Winter candle: correction is a no-op
    winter_broker = _ts(2024, 1, 10, 12) + 7 * H_MS
    assert broker_time_to_utc_ms(winter_broker, base_offset_ms, now_ms) == _ts(
        2024, 1, 10, 12
    )


def test_cache_resample_between_tfs_uses_ny_close(tmp_path):
    cache = CacheService(db_path=str(tmp_path / "cache.duckdb"))
    base = _ts(2024, 3, 8)
    m1 = [_bar(base + i * 60_000) for i in range(4 * 24 * 60)]
    cache.upsert_candles("XAUUSD", "1m", m1)
    cache.resample_between_tfs("XAUUSD", "1m", "1D")
    rows = cache.conn.execute(
        "SELECT timestamp FROM ohlcv_candles WHERE symbol='XAUUSD' AND timeframe='1D' ORDER BY timestamp"
    ).fetchall()
    stamps = [r[0] for r in rows]
    assert stamps[0] == _ts(2024, 3, 7, 22)  # Mar 8 00:00Z is in the prior NY day
    assert _ts(2024, 3, 10, 21) in stamps
    assert _ts(2024, 3, 11, 21) in stamps

    cache.resample_between_tfs("XAUUSD", "1m", "1W")
    week_rows = cache.conn.execute(
        "SELECT timestamp FROM ohlcv_candles WHERE symbol='XAUUSD' AND timeframe='1W' ORDER BY timestamp"
    ).fetchall()
    week_stamps = [r[0] for r in week_rows]
    assert week_stamps == [_ts(2024, 3, 3, 22), _ts(2024, 3, 10, 21)]


def test_cache_resample_window_from_finer_uses_ny_close(tmp_path):
    cache = CacheService(db_path=str(tmp_path / "cache.duckdb"))
    base = _ts(2024, 3, 10, 21)
    m1 = [_bar(base + i * 60_000) for i in range(2 * 24 * 60)]
    cache.upsert_candles("XAUUSD", "1m", m1)
    inserted = cache._resample_window_from_finer(
        "XAUUSD", "1D", DAY_MS // 1000, base, base + DAY_MS
    )
    assert inserted > 0
    rows = cache.conn.execute(
        "SELECT timestamp FROM ohlcv_candles WHERE symbol='XAUUSD' AND timeframe='1D' ORDER BY timestamp"
    ).fetchall()
    stamps = [r[0] for r in rows]
    assert stamps[0] == _ts(2024, 3, 10, 21)


def test_mt5_offset_rejects_stale_tick_when_fresh_symbol_exists_and_drops_future_bars(monkeypatch):
    import numpy as np
    from types import SimpleNamespace

    svc = MT5Service()
    svc.connected = True
    svc._cached_broker_offset_sec = None
    svc._cached_broker_offset_at = 0.0

    # Real UTC now = 2026-12-18 05:30:00Z; broker clock is UTC+2 (07:30:00)
    now_sec = float(_ts(2026, 12, 18, 5, 30) // 1000)
    monkeypatch.setattr(mt5_mod.time, "time", lambda: now_sec)
    monkeypatch.setattr(svc, "resolve_broker_symbol", lambda s: s)

    # Simulate EURUSD having a 5.5h stale tick (-19800s diff) while XAUUSD has the live tick (+7200s diff)
    stale_eurusd_tick = SimpleNamespace(time=int(now_sec - 19800))
    live_xauusd_tick = SimpleNamespace(time=int(now_sec + 7200))

    class FakeMt5:
        @staticmethod
        def symbol_info_tick(sym):
            return stale_eurusd_tick if sym == "EURUSD" else live_xauusd_tick

    monkeypatch.setattr(mt5_mod, "MT5_IMPORTED", True)
    monkeypatch.setattr(mt5_mod, "mt5", FakeMt5())

    assert svc._get_broker_utc_offset_sec() == 7200

    # Even if ALL symbols had a stale -19800 tick, _rates_to_dicts must not project recent broker bars +7h30m into the future
    svc._cached_broker_offset_sec = -19800
    svc._cached_broker_offset_at = now_sec
    broker_bar_sec = int(now_sec + 7200) - 3600  # true UTC 04:30, broker 06:30
    dt_type = np.dtype([
        ("time", "i8"),
        ("open", "f8"),
        ("high", "f8"),
        ("low", "f8"),
        ("close", "f8"),
        ("tick_volume", "i8"),
        ("spread", "i4"),
    ])
    rates = np.array([(broker_bar_sec, 3670.0, 3680.0, 3665.0, 3675.0, 100, 15)], dtype=dt_type)
    converted = svc._rates_to_dicts(rates, 2)
    assert all(c["timestamp"] <= int(now_sec * 1000) + 300_000 for c in converted)
