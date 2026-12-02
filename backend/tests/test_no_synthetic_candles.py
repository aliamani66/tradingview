from cache_service import CacheService


def test_never_fabricates_synthetic_subcandles_from_coarser_bars():
    cache = CacheService()
    base_ms = 1_700_000_000_000
    cache.upsert_candles(
        "XAUUSD",
        "1D",
        [
            {
                "timestamp": base_ms,
                "open": 2000.0,
                "high": 2020.0,
                "low": 1990.0,
                "close": 2015.0,
                "volume": 5000.0,
                "spread": 10,
            }
        ],
    )

    cache._ensure_window_subcandles("XAUUSD", "1m", base_ms, base_ms + 86_400_000)

    cnt = cache.conn.execute(
        "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = 'XAUUSD' AND timeframe = '1m'"
    ).fetchone()[0]
    assert cnt == 0


def test_still_resamples_upward_from_real_finer_bars():
    cache = CacheService()
    base_ms = 1_700_000_400_000  # 5m-aligned
    m1_bars = [
        {
            "timestamp": base_ms + i * 60_000,
            "open": 2000.0 + i,
            "high": 2002.0 + i,
            "low": 1999.0 + i,
            "close": 2001.0 + i,
            "volume": 10.0,
            "spread": 5,
        }
        for i in range(20)
    ]
    cache.upsert_candles("XAUUSD", "1m", m1_bars)

    cache._ensure_window_subcandles("XAUUSD", "5m", base_ms, base_ms + 20 * 60_000)

    cnt_5m = cache.conn.execute(
        "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = 'XAUUSD' AND timeframe = '5m'"
    ).fetchone()[0]
    assert cnt_5m == 4
