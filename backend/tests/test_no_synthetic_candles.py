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


def test_connected_mt5_live_tick_never_falls_back_to_mock_when_rates_or_tick_missing(monkeypatch):
    import mt5_service as mt5_mod

    class FakeMT5:
        @staticmethod
        def symbol_select(_sym, _enable):
            return True

        @staticmethod
        def symbol_info_tick(_sym):
            return None

        @staticmethod
        def copy_rates_from_pos(_sym, _tf, _pos, _count):
            return None

        @staticmethod
        def symbol_info(_sym):
            return None

    svc = mt5_mod.MT5Service()
    svc.connected = True

    monkeypatch.setattr(mt5_mod, "MT5_IMPORTED", True)
    monkeypatch.setattr(mt5_mod, "mt5", FakeMT5())
    monkeypatch.setattr(mt5_mod, "get_mt5_timeframe", lambda _tf: 15)
    monkeypatch.setattr(svc, "resolve_broker_symbol", lambda s: s)
    monkeypatch.setattr(
        svc,
        "get_symbol_spec",
        lambda s: {"symbol": s, "digits": 2, "point": 0.01},
    )

    payload = svc.get_live_tick_and_candle("XAUUSD", "15m")
    assert payload is None


def test_mock_live_tick_is_tagged_as_mock():
    import mt5_service as mt5_mod

    svc = mt5_mod.MT5Service()
    svc.connected = False
    payload = svc.get_live_tick_and_candle("XAUUSD", "15m")
    assert payload is not None
    assert payload.get("is_mock") is True

