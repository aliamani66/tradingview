import pytest

from backtest_store import BacktestStore

DAY = 86_400_000
JAN2 = 1_704_153_600_000  # 2024-01-02 00:00 UTC


def candle(ts, close=1.0):
    return {"timestamp": ts, "open": 1.0, "high": 2.0, "low": 0.5, "close": close, "volume": 10.0}


@pytest.fixture
def store():
    s = BacktestStore()
    yield s
    s.close()


def test_upsert_and_range_read(store):
    assert store.upsert_m1("XAUUSD", [candle(0), candle(60_000), candle(120_000)]) == 3
    rows = store.get_m1("XAUUSD", 60_000, 180_000)
    assert [r["timestamp"] for r in rows] == [60_000, 120_000]
    assert set(rows[0]) == {"timestamp", "open", "high", "low", "close", "volume"}


def test_upsert_is_idempotent(store):
    store.upsert_m1("XAUUSD", [candle(60_000, close=1.5)])
    store.upsert_m1("XAUUSD", [candle(60_000, close=2.5)])
    assert store.data_range("XAUUSD")["bars"] == 1
    assert store.get_m1("XAUUSD", 0, 120_000)[0]["close"] == 2.5


def test_coverage_counts_per_utc_day(store):
    store.upsert_m1("XAUUSD", [candle(JAN2), candle(JAN2 + 60_000), candle(JAN2 + DAY)])
    assert store.coverage("XAUUSD") == [
        {"day": "2024-01-02", "bars": 2},
        {"day": "2024-01-03", "bars": 1},
    ]


def test_rejects_non_minute_timestamp(store):
    with pytest.raises(ValueError):
        store.upsert_m1("XAUUSD", [candle(0), candle(30_000)])
    assert store.data_range("XAUUSD")["bars"] == 0


def test_symbols_are_isolated(store):
    store.upsert_m1("XAUUSD", [candle(0)])
    store.upsert_m1("EURUSD", [candle(60_000), candle(120_000)])
    assert [r["timestamp"] for r in store.get_m1("XAUUSD", 0, 10**9)] == [0]
    assert store.data_range("EURUSD")["bars"] == 2
    assert store.symbols() == ["EURUSD", "XAUUSD"]
    assert store.delete_symbol("EURUSD") == 2
    assert store.symbols() == ["XAUUSD"]


def test_empty_symbol(store):
    assert store.data_range("NOPE") == {"first_ms": 0, "last_ms": 0, "bars": 0}
    assert store.coverage("NOPE") == []
    assert store.get_m1("NOPE", 0, 10**9) == []
