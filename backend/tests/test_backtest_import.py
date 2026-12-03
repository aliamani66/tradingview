import asyncio
import datetime as dt
import lzma
import struct
import time

import pytest

from backtest_import_service import BacktestImportService
from backtest_store import BacktestStore
from cache_service import CacheService
from dukascopy_service import DUKASCOPY_INSTRUMENTS, fetch_dukascopy_day

DAY_MS = 86_400_000
MARKER_TS = 1_000 * 60_000


def bar(ts, close=1.5):
    return {
        "timestamp": ts, "open": 1.0, "high": 2.0, "low": 0.5, "close": close,
        "volume": 10.0, "spread": 3,
    }


def day_start_ms(d):
    return int(dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc).timestamp() * 1000)


async def fake_day_fetcher(client, sem, base_url, instrument, day):
    base = day_start_ms(day)
    return day, [bar(base), bar(base + 60_000), bar(base + 120_000)], "ok"


@pytest.fixture
def store():
    s = BacktestStore()
    yield s
    s.close()


@pytest.fixture
def cache():
    c = CacheService()
    yield c


def make_service(store, cache, **kw):
    return BacktestImportService(store, cache, **kw)


def wait_done(svc, timeout=10.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        st = svc.get_status()
        if not st["running"]:
            return st
        time.sleep(0.02)
    raise AssertionError("import job did not finish in time")


def chart_rows(cache, symbol):
    with cache._lock:
        return cache.conn.execute(
            "SELECT COUNT(*) FROM ohlcv_candles WHERE symbol = ?", (symbol,)
        ).fetchone()[0]


def test_import_writes_only_to_store(store, cache):
    cache.upsert_candles("XAUUSD", "1m", [bar(MARKER_TS)])
    mode_before = cache.get_feed_mode()
    svc = make_service(store, cache, day_fetcher=fake_day_fetcher)
    res = svc.start("XAUUSD", "2024-01-02", "2024-01-03")
    assert res["started"] is True
    wait_done(svc)
    assert store.data_range("XAUUSD")["bars"] == 6
    assert chart_rows(cache, "XAUUSD") == 1
    assert cache.get_feed_mode() == mode_before
    assert set(store.get_m1("XAUUSD", 0, 2**60)[0]) == {
        "timestamp", "open", "high", "low", "close", "volume"
    }


def test_status_reports_progress_and_finish(store, cache):
    svc = make_service(store, cache, day_fetcher=fake_day_fetcher)
    svc.start("XAUUSD", "2024-01-02", "2024-01-03")
    st = wait_done(svc)
    assert st["completed_days"] == st["total_days"] == 2
    assert st["running"] is False
    assert st["error"] == ""
    assert st["bars_imported"] == 6
    assert st["progress_pct"] == 100.0
    assert st["finished_at_ms"] >= st["started_at_ms"] > 0
    assert st["symbol"] == "XAUUSD"


def test_second_start_while_running_is_refused(store, cache):
    async def slow(client, sem, base_url, instrument, day):
        await asyncio.sleep(0.3)
        return await fake_day_fetcher(client, sem, base_url, instrument, day)

    svc = make_service(store, cache, day_fetcher=slow)
    assert svc.start("XAUUSD", "2024-01-02", "2024-01-02")["started"] is True
    second = svc.start("XAUUSD", "2024-01-02", "2024-01-02")
    assert second["started"] is False
    wait_done(svc)


def test_cancel_stops_job(store, cache):
    async def slow(client, sem, base_url, instrument, day):
        await asyncio.sleep(0.05)
        return await fake_day_fetcher(client, sem, base_url, instrument, day)

    svc = make_service(store, cache, day_fetcher=slow)
    svc.start("XAUUSD", "2023-01-01", "2023-12-31")
    time.sleep(0.2)
    assert svc.cancel()["cancelled"] is True
    st = wait_done(svc)
    assert st["running"] is False
    assert st["bars_imported"] < 365 * 3
    assert svc.cancel()["cancelled"] is False


def test_unknown_symbol_refused(store, cache):
    svc = make_service(store, cache, day_fetcher=fake_day_fetcher)
    res = svc.start("NOPE", "2024-01-02", "2024-01-03")
    assert res["started"] is False
    assert svc.get_status()["running"] is False


def test_invalid_dates_and_source_refused(store, cache):
    svc = make_service(store, cache, day_fetcher=fake_day_fetcher)
    assert svc.start("XAUUSD", "garbage", "2024-01-03")["started"] is False
    assert svc.start("XAUUSD", "2024-01-02", "2024-01-03", source="bogus")["started"] is False


def test_failed_day_is_reported_not_fatal(store, cache):
    async def flaky(client, sem, base_url, instrument, day):
        if day == dt.date(2024, 1, 3):
            return day, [], "http_404"
        return await fake_day_fetcher(client, sem, base_url, instrument, day)

    svc = make_service(store, cache, day_fetcher=flaky)
    svc.start("XAUUSD", "2024-01-02", "2024-01-04")
    st = wait_done(svc)
    assert st["error"] == ""
    assert st["bars_imported"] == 6
    assert st["completed_days"] == st["total_days"] == 3
    assert "1 day(s) failed" in st["message"]


def test_bad_bars_are_skipped_not_fatal(store, cache):
    async def dirty(client, sem, base_url, instrument, day):
        base = day_start_ms(day)
        bad_nan = bar(base + 60_000)
        bad_nan["close"] = float("nan")
        return day, [bar(base), bar(base + 30_000), bad_nan, bar(base + 120_000)], "ok"

    svc = make_service(store, cache, day_fetcher=dirty)
    svc.start("XAUUSD", "2024-01-02", "2024-01-02")
    st = wait_done(svc)
    assert st["error"] == ""
    assert st["bars_imported"] == 2
    assert store.data_range("XAUUSD")["bars"] == 2


def test_local_hcc_without_files_reports_error(store, cache, monkeypatch):
    import backtest_import_service as mod

    monkeypatch.setattr(mod, "discover_local_mt5_hcc_sources", lambda: {})
    svc = make_service(store, cache)
    svc.start("XAUUSD", "2024-01-02", "2024-01-03", source="local_hcc")
    st = wait_done(svc)
    assert st["error"] != ""
    assert store.data_range("XAUUSD")["bars"] == 0


def test_local_hcc_imports_range_into_store(store, cache, monkeypatch):
    import backtest_import_service as mod

    inside = day_start_ms(dt.date(2024, 1, 2))
    outside = day_start_ms(dt.date(2024, 2, 2))
    monkeypatch.setattr(
        mod, "discover_local_mt5_hcc_sources",
        lambda: {"XAUUSD": [{"server": "S", "raw_symbol": "XAUUSD", "files": ["x.hcc"]}]},
    )
    monkeypatch.setattr(
        mod, "decode_mt5_hcc_files_for_symbol",
        lambda files, y0, y1, digits, spread: (
            [inside, inside + 60_000, outside],
            [1.0] * 3, [2.0] * 3, [0.5] * 3, [1.5] * 3, [5.0] * 3, [3] * 3,
        ),
    )
    svc = make_service(store, cache)
    svc.start("XAUUSD", "2024-01-02", "2024-01-03", source="local_hcc")
    st = wait_done(svc)
    assert st["error"] == ""
    assert store.data_range("XAUUSD")["bars"] == 2
    assert chart_rows(cache, "XAUUSD") == 0


def test_local_hcc_supplements_newer_bars_from_connected_mt5(store, cache, monkeypatch):
    import backtest_import_service as mod

    d1 = day_start_ms(dt.date(2024, 1, 2))
    d2 = day_start_ms(dt.date(2024, 1, 5))
    monkeypatch.setattr(
        mod, "discover_local_mt5_hcc_sources",
        lambda: {"XAUUSD": [{"server": "S", "raw_symbol": "XAUUSD", "files": ["x.hcc"]}]},
    )
    monkeypatch.setattr(
        mod, "decode_mt5_hcc_files_for_symbol",
        lambda files, y0, y1, digits, spread: (
            [d1], [1.0], [2.0], [0.5], [1.5], [5.0], [3],
        ),
    )

    class FakeMt5:
        connected = True

        def fetch_candles_range(self, symbol, tf, start_ms, end_ms):
            return [bar(d1), bar(d2), bar(d2 + 60_000)]

    svc = make_service(store, cache, mt5_service=FakeMt5())
    svc.start("XAUUSD", "2024-01-02", "2024-01-06", source="local_hcc")
    st = wait_done(svc)
    assert st["error"] == ""
    assert store.data_range("XAUUSD")["bars"] == 3
    assert "live MT5" in st["message"]


def test_local_hcc_ignores_disconnected_mt5_to_avoid_mock_candles(store, cache, monkeypatch):
    import backtest_import_service as mod

    monkeypatch.setattr(mod, "discover_local_mt5_hcc_sources", lambda: {})

    class DisconnectedMt5:
        connected = False

        def fetch_candles_range(self, symbol, tf, start_ms, end_ms):
            raise AssertionError("must not call fetch_candles_range when disconnected")

    svc = make_service(store, cache, mt5_service=DisconnectedMt5())
    svc.start("XAUUSD", "2024-01-02", "2024-01-03", source="local_hcc")
    st = wait_done(svc)
    assert st["error"] != ""
    assert store.data_range("XAUUSD")["bars"] == 0


def test_local_hcc_picks_archive_covering_12_year_range_over_partial_server(store, cache, monkeypatch):
    import backtest_import_service as mod

    seen_files = []
    d_old = day_start_ms(dt.date(2014, 1, 2))
    monkeypatch.setattr(
        mod, "discover_local_mt5_hcc_sources",
        lambda: {
            "XAUUSD": [
                {
                    "server": "Opogroup-Server1",
                    "raw_symbol": "XAUUSD!",
                    "files": ["opo.hcc"],
                    "years": list(range(2018, 2027)),
                    "size_mb": 100.0,
                    "score": 2026500,
                },
                {
                    "server": "MetaQuotes-Demo",
                    "raw_symbol": "XAUUSD",
                    "files": ["mq_full.hcc"],
                    "years": list(range(2004, 2027)),
                    "size_mb": 410.0,
                    "score": 2026070,
                },
            ]
        },
    )

    def fake_decode(files, y0, y1, digits, spread):
        seen_files.append(list(files))
        return ([d_old], [1.0], [2.0], [0.5], [1.5], [5.0], [3])

    monkeypatch.setattr(mod, "decode_mt5_hcc_files_for_symbol", fake_decode)
    svc = make_service(store, cache)
    svc.start("XAUUSD", "2014-01-01", "2025-12-31", source="local_hcc")
    st = wait_done(svc)
    assert st["error"] == ""
    assert seen_files == [["mq_full.hcc"]]
    assert store.data_range("XAUUSD")["bars"] == 1


# ---- yahoo source ----

def test_yahoo_imports_only_into_store(store, cache):
    calls = []
    now = int(time.time())
    base = (now // 60 - 600) * 60

    async def fake_yahoo(client, ticker, p1, p2, digits, spread):
        calls.append((ticker, p1, p2))
        bars = [bar(base * 1000), bar((base + 60) * 1000)]
        return bars, "ok"

    cache.upsert_candles("XAUUSD", "1m", [bar(MARKER_TS)])
    mode_before = cache.get_feed_mode()
    svc = make_service(store, cache, yahoo_fetcher=fake_yahoo)
    today = dt.datetime.now(dt.timezone.utc).date()
    start = (today - dt.timedelta(days=10)).isoformat()
    res = svc.start("XAUUSD", start, today.isoformat(), source="yahoo")
    assert res["started"] is True
    st = wait_done(svc)
    assert st["error"] == ""
    assert calls and all(c[0] == DUKASCOPY_INSTRUMENTS["XAUUSD"]["yahoo_ticker"] for c in calls)
    assert st["completed_days"] == st["total_days"] == len(calls)
    assert "window" in st["message"]
    # identical windows return identical bars, so the store holds the 2 distinct timestamps
    assert store.data_range("XAUUSD")["bars"] == 2
    assert chart_rows(cache, "XAUUSD") == 1
    assert cache.get_feed_mode() == mode_before


def test_yahoo_skips_non_minute_bar(store, cache):
    now = int(time.time())
    base = (now // 60 - 600) * 60

    async def fake_yahoo(client, ticker, p1, p2, digits, spread):
        return [bar(base * 1000), bar((base + 60) * 1000 + 17_000)], "ok"

    svc = make_service(store, cache, yahoo_fetcher=fake_yahoo)
    today = dt.datetime.now(dt.timezone.utc).date().isoformat()
    svc.start("XAUUSD", today, today, source="yahoo")
    st = wait_done(svc)
    assert st["error"] == ""
    assert store.data_range("XAUUSD")["bars"] == 1
    assert st["bars_imported"] == 1


def test_yahoo_windows_are_at_most_7_days_and_within_29_days(store, cache):
    calls = []

    async def fake_yahoo(client, ticker, p1, p2, digits, spread):
        calls.append((p1, p2))
        return [], "ok"

    svc = make_service(store, cache, yahoo_fetcher=fake_yahoo)
    before = int(time.time())
    svc.start("XAUUSD", "2000-01-01", "2100-01-01", source="yahoo")
    st = wait_done(svc)
    after = int(time.time())
    assert st["error"] == ""
    assert len(calls) >= 4
    assert all(p2 - p1 <= 7 * 86400 for p1, p2 in calls)
    assert all(p1 > 0 and p1 >= before - 29 * 86400 - 1 for p1, _ in calls)
    assert all(p2 <= after for _, p2 in calls)
    assert calls == sorted(calls)


def test_yahoo_range_entirely_too_old_reports_error(store, cache):
    async def fake_yahoo(client, ticker, p1, p2, digits, spread):
        raise AssertionError("must not be called")

    svc = make_service(store, cache, yahoo_fetcher=fake_yahoo)
    svc.start("XAUUSD", "2020-01-01", "2020-01-31", source="yahoo")
    st = wait_done(svc)
    assert st["error"] != ""


def test_yahoo_failed_window_is_reported_not_fatal(store, cache):
    now = int(time.time())
    base = (now // 60 - 600) * 60
    n = {"i": 0}

    async def fake_yahoo(client, ticker, p1, p2, digits, spread):
        n["i"] += 1
        if n["i"] == 1:
            return [], "http_429"
        return [bar((base + n["i"] * 60) * 1000)], "ok"

    svc = make_service(store, cache, yahoo_fetcher=fake_yahoo)
    today = dt.datetime.now(dt.timezone.utc).date()
    svc.start("XAUUSD", (today - dt.timedelta(days=20)).isoformat(), today.isoformat(), source="yahoo")
    st = wait_done(svc)
    assert st["error"] == ""
    assert "1 day(s) failed" in st["message"] or "1 window(s) failed" in st["message"]
    assert st["bars_imported"] >= 1


# ---- refactored dukascopy day fetch ----

def _bi5_payload(records):
    raw = b"".join(struct.pack(">5If", *r) for r in records)
    return lzma.compress(raw)


class _Resp:
    def __init__(self, status, content=b""):
        self.status_code = status
        self.content = content


class _Client:
    def __init__(self, resp):
        self.resp = resp
        self.urls = []

    async def get(self, url):
        self.urls.append(url)
        return self.resp


def test_refactored_fetch_decodes_known_payload():
    inst = DUKASCOPY_INSTRUMENTS["EURUSD"]
    payload = _bi5_payload([(0, 110000, 110050, 109990, 110020, 5.0)])
    client = _Client(_Resp(200, payload))
    day = dt.date(2024, 1, 2)

    async def run():
        return await fetch_dukascopy_day(client, asyncio.Semaphore(2), "http://x", inst, day)

    d, bars, status = asyncio.run(run())
    assert d == day and status == "ok"
    assert len(bars) == 1
    assert bars[0]["timestamp"] == day_start_ms(day)
    assert bars[0]["spread"] == inst["spread"]
    assert client.urls[0].startswith("http://x/") and "/2024/00/02/" in client.urls[0]


def test_refactored_fetch_404_and_saturday():
    inst = DUKASCOPY_INSTRUMENTS["EURUSD"]

    async def run(resp, day):
        return await fetch_dukascopy_day(_Client(resp), asyncio.Semaphore(2), "http://x", inst, day)

    assert asyncio.run(run(_Resp(404), dt.date(2024, 1, 2)))[1:] == ([], "http_404")
    assert asyncio.run(run(_Resp(500), dt.date(2024, 1, 3)))[1:] == ([], "http_500")
    saturday = dt.date(2024, 1, 6)
    assert asyncio.run(run(_Resp(404), saturday))[1:] == ([], "ok")
