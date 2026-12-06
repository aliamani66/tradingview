"""Shared NY-close HTF bucket boundaries (Python mirror of flagpro/backtest/htfBuilder.ts).

Day/week buckets open at 17:00 America/New_York with correct US DST handling;
`4h` slices count from that open; timeframes below 4h stay on epoch buckets.
"""

from datetime import date, datetime, timedelta, timezone
from typing import Dict

HOUR_MS = 3_600_000
DAY_MS = 86_400_000
H4_MS = 4 * HOUR_MS
WEEK_MS = 7 * DAY_MS

_ny_day_open_cache: Dict[int, int] = {}


def _us_dst_active(utc_ms: int) -> bool:
    """US daylight saving: 2:00 local 2nd Sunday of March .. 2:00 local 1st Sunday of November."""
    dt = datetime.fromtimestamp(utc_ms / 1000.0, tz=timezone.utc)
    year = dt.year

    def nth_sunday(month: int, n: int) -> date:
        first = date(year, month, 1)
        return first + timedelta(days=(6 - first.weekday()) % 7 + (n - 1) * 7)

    start_utc = datetime.combine(nth_sunday(3, 2), datetime.min.time(), tzinfo=timezone.utc) + timedelta(
        hours=2 + 5
    )  # 02:00 EST == 07:00 UTC
    end_utc = datetime.combine(nth_sunday(11, 1), datetime.min.time(), tzinfo=timezone.utc) + timedelta(
        hours=2 + 4
    )  # 02:00 EDT == 06:00 UTC
    return start_utc <= dt < end_utc


def ny_offset_ms(utc_ms: int) -> int:
    return -4 * HOUR_MS if _us_dst_active(utc_ms) else -5 * HOUR_MS


def ny_day_open_ms(utc_day: int) -> int:
    """17:00 New York on the calendar date of UTC day `utc_day` (offset read at 21:00Z)."""
    hit = _ny_day_open_cache.get(utc_day)
    if hit is not None:
        return hit
    day_start = utc_day * DAY_MS
    open_ms = day_start + 17 * HOUR_MS - ny_offset_ms(day_start + 21 * HOUR_MS)
    _ny_day_open_cache[utc_day] = open_ms
    return open_ms


def ny_trading_day_start_ms(ts_ms: int) -> int:
    utc_day = ts_ms // DAY_MS
    open_ms = ny_day_open_ms(utc_day)
    return open_ms if ts_ms >= open_ms else ny_day_open_ms(utc_day - 1)


def ny_bucket_start_ms(ts_ms: int, tf_sec: int) -> int:
    tf_ms = tf_sec * 1000
    if tf_ms < H4_MS:
        return (ts_ms // tf_ms) * tf_ms
    day_start = ny_trading_day_start_ms(ts_ms)
    if tf_ms == DAY_MS:
        return day_start
    if tf_ms == H4_MS:
        return day_start + ((ts_ms - day_start) // H4_MS) * H4_MS
    if tf_ms == WEEK_MS:
        open_utc_day = day_start // DAY_MS
        # 1970-01-01 was a Thursday -> Sunday=0 weekday of a UTC day
        weekday_sunday0 = (open_utc_day + 4) % 7
        return ny_day_open_ms(open_utc_day - weekday_sunday0)
    # other multi-day buckets: epoch fallback
    return (ts_ms // tf_ms) * tf_ms


def broker_time_to_utc_ms(broker_ms: int, base_offset_ms: int, now_ms: int) -> int:
    """Convert a broker-server timestamp to UTC, correcting for US DST drift.

    The fixed `base_offset_ms` is probed at `now_ms`; brokers that follow the New York
    session shift by 1h across the US DST switch, so history on the other side of the
    switch would be shifted wrongly by a constant.
    """
    raw_utc = broker_ms - base_offset_ms
    return raw_utc + (ny_offset_ms(raw_utc) - ny_offset_ms(now_ms))
