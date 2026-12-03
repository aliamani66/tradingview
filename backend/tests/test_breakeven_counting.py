"""M-07: a trade with profit exactly 0 is break-even, not a loss.

Win = pnl > 0, loss = pnl < 0, break-even counted separately and kept out of the
win-rate denominator, loss list (avg loss / gross loss / payoff) and streaks.
"""
import backtest_service
import journal_service
from models import BacktestSessionSyncRequest, BacktestTradeModel


# ---------------------------------------------------------------- backtest

def _bt_trade(i, pnl, side="BUY", session="LONDON", tag=""):
    return BacktestTradeModel(
        id=f"t{i}",
        session_id="s1",
        symbol="XAUUSD",
        timeframe="M5",
        side=side,
        entry_price=2000.0,
        status="CLOSED_TP" if pnl > 0 else "CLOSED_SL",
        setup_time_ms=1_000 + i,
        close_time_ms=10_000 + i,
        trading_session=session,
        pnl_money=pnl,
        realized_r=pnl / 10.0,
        strategy_tag=tag,
    )


def _run_backtest(monkeypatch, tmp_path, pnls, **kw):
    monkeypatch.setattr(backtest_service, "BACKTESTS_DIR", str(tmp_path))
    monkeypatch.setattr(
        backtest_service.cache_service, "save_backtest_session", lambda **_k: None
    )
    req = BacktestSessionSyncRequest(
        session_id="s1",
        symbol="XAUUSD",
        timeframe="M5",
        trades=[_bt_trade(i, p, **kw) for i, p in enumerate(pnls)],
    )
    return backtest_service.compute_and_export_backtest(req)


def test_backtest_breakeven_not_a_loss(monkeypatch, tmp_path):
    a = _run_backtest(monkeypatch, tmp_path, [10.0, 0.0, -10.0])
    assert a["wins"] == 1
    assert a["losses"] == 1
    assert a["breakeven"] == 1
    assert a["win_rate"] == 50.0
    assert a["total_trades"] == 3
    # average loss is over real losses only (R = -1.0), not diluted by the 0 trade
    assert a["avg_loss_r"] == 1.0
    assert a["gross_loss"] == -10.0


def test_backtest_only_breakeven_has_zero_win_rate(monkeypatch, tmp_path):
    a = _run_backtest(monkeypatch, tmp_path, [0.0, 0.0])
    assert (a["wins"], a["losses"], a["breakeven"]) == (0, 0, 2)
    assert a["win_rate"] == 0.0


def test_backtest_breakdowns_exclude_breakeven_from_denominator(monkeypatch, tmp_path):
    a = _run_backtest(monkeypatch, tmp_path, [10.0, 0.0, -10.0], tag="x")
    for bd in (
        a["session_breakdown"]["LONDON"],
        a["direction_breakdown"]["BUY"],
        a["tag_breakdown"]["x"],
    ):
        assert bd["trades"] == 3
        assert bd["wins"] == 1
        assert bd["breakeven"] == 1
        assert bd["win_rate"] == 50.0


# ----------------------------------------------------------------- journal

def _jr_trade(i, pnl, side="BUY", symbol="XAUUSD", close_ms=None):
    # 2024-01-01 is a Monday; one trade per hour keeps them on the same day
    base = 1_704_067_200_000
    close_ms = close_ms if close_ms is not None else base + i * 3_600_000
    return {
        "trade_key": f"k{i}",
        "symbol": symbol,
        "side": side,
        "volume": 0.1,
        "open_time_ms": close_ms - 60_000,
        "close_time_ms": close_ms,
        "close_date": "2024-01-01",
        "hold_seconds": 60,
        "pips": pnl,
        "gross_profit": pnl,
        "commission": 0.0,
        "swap": 0.0,
        "net_pnl": pnl,
        "setup_tag": "",
        "mistake_tag": "",
    }


def _run_journal(monkeypatch, pnls, **kw):
    trades = [_jr_trade(i, p, **kw) for i, p in enumerate(pnls)]
    monkeypatch.setattr(
        journal_service,
        "_fetch_paper_closed_trades",
        lambda: (1, "Paper", "USD", 10000.0, 10000.0, trades),
    )
    monkeypatch.setattr(
        journal_service.cache_service, "get_daily_notes_map", lambda _login: {}
    )
    return journal_service.get_journal_analytics(source="paper", days=0)


def test_journal_breakeven_not_a_loss(monkeypatch):
    k = _run_journal(monkeypatch, [10.0, 0.0, -10.0])["kpis"]
    assert k["win_count"] == 1
    assert k["loss_count"] == 1
    assert k["breakeven_count"] == 1
    assert k["win_rate_pct"] == 50.0
    assert k["total_trades"] == 3
    assert k["avg_loss_money"] == -10.0
    assert k["payoff_ratio"] == 1.0


def test_journal_breakeven_does_not_touch_streaks(monkeypatch):
    # W, BE, W -> win streak 2; L, BE, L -> loss streak 2
    k = _run_journal(monkeypatch, [5.0, 0.0, 5.0, -5.0, 0.0, -5.0])["kpis"]
    assert k["max_consecutive_wins"] == 2
    assert k["max_consecutive_losses"] == 2


def test_journal_breakdowns_exclude_breakeven_from_denominator(monkeypatch):
    r = _run_journal(monkeypatch, [10.0, 0.0, -10.0])
    sym = r["by_symbol"][0]
    assert sym["trades"] == 3 and sym["win_rate"] == 50.0 and sym["breakeven"] == 1
    mon = next(d for d in r["by_day_of_week"] if d["day"] == "Mon")
    assert mon["trades"] == 3 and mon["win_rate"] == 50.0 and mon["breakeven"] == 1
    day = r["calendar_days"]["2024-01-01"]
    assert (day["win_count"], day["loss_count"], day["breakeven_count"]) == (1, 1, 1)
    assert day["win_rate"] == 50.0
    assert r["kpis"]["long_win_rate_pct"] == 50.0


def test_journal_long_short_win_rate_excludes_breakeven(monkeypatch):
    trades_pnl = [10.0, 0.0, -10.0]
    k = _run_journal(monkeypatch, trades_pnl, side="SELL")["kpis"]
    assert k["short_win_rate_pct"] == 50.0
    assert k["long_win_rate_pct"] == 0.0
