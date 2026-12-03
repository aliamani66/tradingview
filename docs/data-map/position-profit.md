# position-profit — سود لحظه‌ای پوزیشن‌های دستی و حساب بروکر

- Meaning: Money profit/loss of manual trades, not FlagPro simulation. Broker side: `profit` of an MT5 position (from `mt5.positions_get`) and projected SL/TP profit via `order_calc_profit` or the spec formula `(diff / tick_size) * tick_value * volume`. Paper (replay) side: `pnl_money = realized_r * risk_amount` and `pnl_pips = rawDiff / pipSize` with `pipSize = point * 10`.
- Detect: `calc_?profit|floating_?pnl|open_?pnl|currency_profit|pnl_?pips|profit_?per_?price|money_?per_?lot|tick_?value`

## Flow

- Broker account: `mt5_service` reads positions/orders and the symbol spec (`tick_size`, `tick_value*`, `contract_size`, `currency_profit`), computes `sl_profit`/`tp_profit` in `_calc_profit_locked` (exact `order_calc_profit`, else `_estimate_profit_from_spec`), `main.py` returns them; `BottomTradingDock` shows `pos.profit` and projected P/L.
- Spec path to the UI: `get_symbol_spec` -> `SymbolMetadata`/`SymbolInfo` in `useChartStore.symbolInfo` -> `estimateTradeMoney` in `ChartContainer`, `ChartContextMenu`, `InteractiveTradeLayer` for SL/TP money estimates in editors and tickets.
- Risk/reward drawing: `riskRewardOverlay` uses `getMoneyPerLotPerPrice` (`tickValue / tickSize` per price unit) for qty, projected profit/loss and `openPnl`.
- Paper trading (independent of MT5 money): `useChartStore` opens a paper trade with `risk_amount = balance * riskPct / 100`, `replayEngine.simulatePaperBarTick` and the close action compute `pnl_pips`, `realized_r`, `pnl_money` per bar; stored in `paperAccount.trades` and persisted by the backend `cache_service` in `backtest_trades` (`pnl_money`, `pnl_pips`).
- `BottomTradingDock` `floatingPnl` = `account.profit` (MT5) or `paperAccount.equity - paperAccount.balance` (paper).
- FlagPro dashboard money (see `money-config`, `net-profit`) is a separate world and shares no code with this one.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/AccountLoginModal.tsx` | unrelated | — | Only imports the money formatter `formatAccountMoney` from the `calcProfit` util file. |
| `frontend/src/components/BottomTradingDock.tsx` | show | `floatingPnl`, `sl_profit`, `tp_profit` | Shows floating P/L (MT5 `account.profit` or paper equity minus balance) and projected SL/TP P/L. |
| `frontend/src/components/ChartContainer.tsx` | carry, use | `estimateTradeMoney`, `tick_value_profit`, `editorValSpec` | Stores symbol spec from API into `symbolInfo` and feeds it to `estimateTradeMoney` for editor SL/TP money. |
| `frontend/src/components/ChartContextMenu.tsx` | use, show | `estimateTradeMoney`, `tickValueProfit` | Order ticket SL/TP money estimates using `estimateTradeMoney` (null when spec missing). |
| `frontend/src/components/InteractiveTradeLayer.tsx` | carry, use, show | `estimateTradeMoney`, `tickValueProfit`, `tick_value_profit` | Passes per-position tick values to `estimateTradeMoney` for on-chart SL/TP money labels. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | unrelated | — | Only imports `formatAccountMoney` from the `calcProfit` util file. |
| `frontend/src/overlays/riskRewardOverlay.ts` | compute, show | `getMoneyPerLotPerPrice`, `openPnl`, `profitPerPrice` | Variant B: money per price unit = tickValue/tickSize, falls back to 1 per price unit without spec. |
| `frontend/src/services/api.ts` | define, carry | `calcProfit`, `tick_value` | Typed `calcProfit` client for backend `calc-profit` (no caller found) and spec fields in the candles response type. |
| `frontend/src/services/replayEngine.ts` | compute | `pnlPips` | Paper bar simulation: `pnlPips = rawDiff / pipSize` (pipSize = point*10), money = R * `risk_amount`. |
| `frontend/src/store/useChartStore.ts` | define, compute | `pnlPips`, `pnl_pips`, `tick_value_profit`, `currency_profit` | Holds `symbolInfo` spec and closes paper trades with the same pips/R/money formula as `replayEngine`. |
| `frontend/src/types/chart.ts` | define | `tick_value_profit`, `currency_profit`, `pnl_pips` | Types for symbol spec, position/order projected profit fields and paper trade pips. |
| `frontend/src/utils/calcProfit.ts` | compute | `estimateTradeMoney`, `getMoneyPerLotPerPrice` | Variant A: `(delta / tickSize) * tickValue(profit or loss) * volume`, else `delta * contractSize * volume`, else null. |
| `backend/cache_service.py` | carry | `pnl_pips` | Persists paper trade `pnl_money`/`pnl_pips` in the `backtest_trades` DuckDB table and lists closed paper trades. |
| `backend/main.py` | carry | `calc_trade_profit`, `tick_value_profit`, `currency_profit` | Exposes `/api/mt5/trade/calc-profit` and copies spec fields into symbol responses. |
| `backend/models.py` | define | `CalcProfitRequest`, `CalcProfitResponse`, `tick_value_profit`, `currency_profit`, `pnl_pips` | Pydantic schemas for calc-profit, symbol spec and paper trade rows. |
| `backend/mt5_service.py` | compute | `_calc_profit_locked`, `_estimate_profit_from_spec`, `_extract_live_valuation_spec`, `_mock_valuation_spec`, `order_calc_profit` | Variant C: exact `order_calc_profit` when connected, else the spec formula rounded to 2 decimals. |

## Inconsistencies

- `utils/calcProfit.ts:estimateTradeMoney` returns `null` when no tick/contract spec exists, but `getMoneyPerLotPerPrice` in the same file falls back to 1 money unit per price unit (`hasSpec: false`), and `riskRewardOverlay.ts` uses that fallback, so the overlay shows a number where editors/tickets show nothing.
- Paper trades (`replayEngine.ts:simulatePaperBarTick`, `useChartStore.ts` close actions) compute money as `realized_r * risk_amount`, not via tick value like MT5 projections; with no SL, R falls back to `pnlPips / 20` (a hard-coded 20-pip risk).
- Paper `pipSize = (point || 0.01) * 10` in `replayEngine.ts` and `useChartStore.ts` always multiplies by 10, while FlagPro `engine/pipeline.ts` uses `point * 10` only when digits is 2, 3 or 5 and `point` otherwise, so pips differ for 4-digit/other symbols.
- `api.ts:calcProfit` and backend `calc_trade_profit` are defined but no frontend code calls `calcProfit`; money estimates are computed locally by `estimateTradeMoney` and by `mt5_service` in the trade-state payload.
