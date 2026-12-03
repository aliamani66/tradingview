# expectancy — امید ریاضی، میانگین برد/باخت و نسبت‌های دیگر

- Meaning: Average result per trade and related ratios. Dashboard: `avgTradeMoney = netProfit / closedTrades` and `avgTradeR = totalNetR / closedTrades` (break-even included in the count), plus `maxConsecWins`/`maxConsecLosses`. Backend paper backtest: `expectancy_r = winProb*avgWinR - lossProb*avgLossR`, `expectancy_money = net_profit / total`. Journal: also `expectancy_pips`, `avg_win_money`, `avg_loss_money`, `payoff_ratio`, `sharpe_ratio`.
- Detect: `expectanc|avg_?(win|loss|trade)_?money|payoff|sharpe|streak`

## Flow

FlagPro dashboard: `computePortfolioSimulation` produces `PortfolioKpis.avgTradeMoney`, `avgTradeR`, `maxConsecWins`, `maxConsecLosses`; `DashboardHeaderKpis` and `DashboardMonitoringTabs` show them. There is no expectancy field in the dashboard.

Paper backtest: `backtest_service.compute_and_export_backtest` computes `expectancy_r`/`expectancy_money` and the verdict, returned as `BacktestAnalyticsResponse` (typed as `BacktestAnalytics` in the frontend) and shown by `BacktestReportModal`.

MT5/paper journal: `journal_service.get_journal_analytics` computes the ratios into a `kpis` dict; `TradingAnalyticsModal` shows it (typed loosely as `Record<string, any>`).

The three computations are independent.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show, use | `expectancy_r`, `expectancy_money`, `isProfitable` | Shows expectancy tile; profitable flag needs `profit_factor` >= 1.3 and `expectancy_r` > 0. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | show | `expectancy_money`, `expectancy_pips`, `payoff_ratio`, `avg_win_money`, `avg_loss_money`, `sharpe_ratio` | Shows journal expectancy, payoff, average win and loss, Sharpe. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computePortfolioSimulation`, `PortfolioKpis`, `avgTradeMoney`, `maxConsecWins`, `maxConsecLosses` | Average trade money and R over closed trades; streaks counted in entry order and break-even does not reset a streak. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show | `avgTradeMoney`, `avgTradeR` | Shows average trade money and R. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show | `maxConsecLosses`, `maxConsecWins` | Shows longest losing and winning streaks. |
| `frontend/src/types/chart.ts` | define | `BacktestAnalytics`, `expectancy_money`, `expectancy_r` | Type of backtest report expectancy fields. |
| `backend/backtest_service.py` | compute, use | `compute_and_export_backtest`, `expectancy_r`, `expectancy_money`, `verdict` | Expectancy in R from rounded average win and loss R and probabilities; money = net profit / closed trades; feeds the verdict. |
| `backend/journal_service.py` | compute | `get_journal_analytics`, `expectancy_money`, `expectancy_pips`, `payoff_ratio`, `avg_win_money`, `avg_loss_money`, `sharpe`, `max_cw`, `max_cl` | Money and pips expectancy = total / trades; Sharpe from per-trade returns times sqrt(n) (not annualized). |
| `backend/models.py` | define | `BacktestAnalyticsResponse`, `expectancy_money`, `expectancy_r` | Response shape with expectancy fields. |

## Inconsistencies

- Win and loss sets differ: `backtest_service.py` and `journal_service.py` treat `pnl <= 0` as loss (break-even is a loss in `avg_loss_*`, probabilities and streaks), while `analyticsEngine.ts` `classifyOutcome` keeps R = 0 outside wins and losses.
- Streaks: `analyticsEngine.ts` `computePortfolioSimulation` counts `maxConsecWins`/`maxConsecLosses` in entry order and a break-even trade does not reset the streak; `journal_service.py` counts in close-time order and any `net_pnl <= 0` resets the win streak.
- Different units: dashboard has no `expectancy_r` (only `avgTradeR`); backend `expectancy_r` uses averages rounded to 2 decimals before multiplying, so it can differ slightly from `net R / trades`.
