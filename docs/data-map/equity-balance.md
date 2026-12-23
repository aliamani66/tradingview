# equity-balance — منحنی سرمایه و موجودی

- Meaning: Account money over time: balance is realised cash after closed trades (starting balance plus the sum of closed net PnL); equity is balance plus floating PnL of open trades; the peak balance is the running high-water mark of balance. FlagPro replaces real floating PnL with a worst-case estimate: floating equity = balance minus the sum of the open trades MAE money (never below 0).
- Detect: `equity|(starting|final|peak|current)_?balance`

## Flow

Four independent worlds; they share names only.

- FlagPro dashboard: user sets `startingBalance` (min 10, default `DEFAULT_STARTING_BALANCE` = 200); `computePortfolioSimulation` rolls `evBal` by closed net money ordered by exit time, keeps `evHwm`, and builds `EquityPoint` (`balance`, `hwm`, `floatingEquity`, `equityHwm`) plus `PortfolioKpis` (`startingBalance`, `finalBalance`, `peakBalance`). Shown by `EquityCurveCanvas`, header KPIs, optimizer tables; the analyzer reuses the simulator for every candidate.
- Manual paper replay: store holds `paperAccount` (start 10000). `simulatePaperBarTick` and the close actions set `balance` from closed PnL and `equity = balance + sum of open pnl_money`. Shown in the replay toolbar and trading dock; `syncPaperBacktest` posts it to `/backtest/sync`.
- Python backtest: `compute_and_export_backtest` recomputes `final_balance = starting_balance + net_profit` and a balance curve per closed trade (ignores the posted `current_balance`); saved in `backtest_sessions`; shown by `BacktestReportModal`.
- Broker account and journal: MT5 `get_account_and_positions` returns live `balance`/`equity` (mock engine: `_mock_balance` + open PnL), shown in the login modal and trading dock; `get_journal_analytics` builds a closed-trade balance curve from `initial_deposit` to `current_balance`, shown by `TradingAnalyticsModal`. MT5 equity also sizes lots by risk percent.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/AccountLoginModal.tsx` | show | `account` | Shows broker account equity next to the balance. |
| `frontend/src/components/BacktestReportModal.tsx` | show | `equity_curve`, `final_balance`, `startingBalance` | Draws the backtest balance curve and the start to final balance title; falls back to the paper balance. |
| `frontend/src/components/BottomTradingDock.tsx` | show, use | `paperAccount`, `floatingPnl` | Shows equity (paper or broker) and derives paper floating PnL as equity minus balance. |
| `frontend/src/components/ReplayToolbar.tsx` | show, use | `paperAccount` | Shows paper equity, green when it is at least the starting balance. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | show | `equity_curve`, `current_balance` | Draws the journal balance curve and the current balance. |
| `frontend/src/flagpro/dashboard/patternLab/research.ts` | use | `research` | Runs time-sliced discovery, frozen model replay and out-of-sample risk accounting. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computePortfolioSimulation`, `DEFAULT_STARTING_BALANCE`, `EquityPoint`, `PortfolioKpis`, `evBal`, `evHwm`, `floatingEquity`, `equityHwm`, `startingBalance`, `finalBalance`, `peakBalance` | Balance = start (default `DEFAULT_STARTING_BALANCE` 200) plus closed net money by exit time (commission included); high-water mark of that balance; floating equity = balance minus open MAE sum, min 0. |
| `frontend/src/flagpro/backtest/headlessRunner.ts` | use, show | `executeHeadlessBacktest`, `DEFAULT_STARTING_BALANCE`, `startingBalance`, `maxEquityDdPct` | Passes `DEFAULT_STARTING_BALANCE` into `computePortfolioSimulation` and prints `maxEquityDdPct` in the headless CLI summary. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `runWalkForwardValidation`, `emptySeries`, `startingBalance` | Walk-Forward validation passes the user money config (starting balance included) into `computePortfolioSimulation` for stitched OOS and baseline sims; no new balance math. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | use | `scanAllModelsTruthMatrix`, `maxEquityDdPct` | Reads `sim.kpis.maxEquityDdPct` for each survivor zone's drawdown. |
| `frontend/src/flagpro/dashboard/setupDiscoveryEngine.ts` | use | `discoverContextualSetups`, `maxEquityDdPct` | Reads `sim.kpis.maxEquityDdPct` from `computePortfolioSimulation` for discovered contextual setups. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | use, show | `EquityCurveCanvas`, `EquityPoint`, `startingBalance` | Renders the multi-series OOS equity curves (rolling / anchored / baseline) over the account starting balance. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use, carry | `searchStrategies`, `maxEquityDdCapPct`, `startBal` | Runs the simulator per candidate with the user starting balance; uses 5 percent of it as the floor for the return-to-DD ratio. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | carry, show | `moneyCfg`, `maxEqDdCapPct`, `EquityCurveCanvas` | Passes starting balance into the analyzer and the curve, and the equity DD cap. |
| `frontend/src/flagpro/dashboard/DashboardEquityTab.tsx` | carry, show | `DashboardEquityTab`, `startingBalance`, `curve` | Equity tab wrapper that gives the curve and starting balance to the canvas. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show, define | `startingBalance`, `onChangeStartingBalance`, `finalBalance`, `peakBalance` | Input for starting balance (min 10, fallback `DEFAULT_STARTING_BALANCE` 200) and cards for final and peak balance. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | carry, show | `EquityPoint`, `startingBalance`, `maxEquityDdMoney` | Draws comparison curves and shows equity DD columns. |
| `frontend/src/flagpro/dashboard/DashboardSidebar.tsx` | show | `equity` | Sidebar entry label for the equity tab. |
| `frontend/src/flagpro/dashboard/dashboardTypes.ts` | define | `DashboardTabId` | Tab id string equity; not a number. |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show | `EquityCurveCanvas`, `startingBalance`, `floatingEquity`, `balance`, `hwm` | Plots balance, high-water mark and floating equity; baseline at the starting balance. |
| `frontend/src/flagpro/dashboard/equityDateAxis.ts` | show | `formatEquityDateTime`, `getEquityTimeSpan`, `buildEquityDateTicks` | Only the time axis of the equity chart; no money values. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | define, carry | `startingBalance`, `moneyCfg`, `DashboardEquityTab` | Owns the starting balance state (default `DEFAULT_STARTING_BALANCE` 200) and distributes it to the simulator and tabs. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | use | `buildNodeTypeTable`, `maxEquityDdPct` | Zone DD is the simulator's `maxEquityDdPct` for the zone's trades alone, run with the dashboard money config (its starting balance included). |
| `frontend/src/flagpro/dashboard/riskClasses.ts` | use | `lowMaxEquityDdPct`, `medMaxEquityDdPct` | Thresholds on equity drawdown percent for the risk class; no balance values. |
| `frontend/src/overlays/riskRewardOverlay.ts` | use | `startingBalance`, `rrAccountSize` | Default account size of the risk-reward box: paper starting balance during replay, else broker balance or 1000. |
| `frontend/src/services/api.ts` | carry, define | `syncBacktestSession`, `starting_balance`, `current_balance` | Request shape and call that posts the paper account to the backend. |
| `frontend/src/services/pine/pineRuntime.ts` | unrelated | — | Pine script strategy.equity constant (10000) and percent_of_equity enum; not the app account. |
| `frontend/src/services/replayEngine.ts` | compute | `simulatePaperBarTick`, `equity` | Paper equity = updated balance + sum of open trades pnl_money, 2 decimals. |
| `frontend/src/store/useChartStore.ts` | compute, define | `paperAccount`, `resetPaperAccount`, `startingBalance`, `syncPaperBacktest`, `equity` | Initial paper account 10000; close actions recompute balance and equity = balance + floating; reset sets both to the starting balance. |
| `frontend/src/types/chart.ts` | define | `AccountSummary`, `PaperAccountState`, `BacktestAnalytics`, `MyfxbookReportData`, `equity_curve`, `final_balance`, `current_balance` | Shapes of broker account, paper account and the two analytics responses. |
| `backend/backtest_service.py` | compute | `compute_and_export_backtest`, `final_balance`, `equity_curve`, `peak_bal` | Final = starting balance + net profit of closed trades; curve per closed trade by close time; the posted current balance is not used. |
| `backend/cache_service.py` | define, carry | `backtest_sessions`, `save_backtest_session`, `starting_balance`, `final_balance` | DB columns and read/write of start and final balance per session. |
| `backend/journal_service.py` | compute | `get_journal_analytics`, `initial_deposit`, `current_balance`, `equity_curve`, `_downsample_equity_curve` | Curve from initial deposit plus net PnL per deal; initial deposit from balance deals, else current balance minus total net (at least 100); curve downsampled to 300 points. |
| `backend/models.py` | define | `AccountSummary`, `BacktestSessionSyncRequest`, `BacktestAnalyticsResponse`, `MyfxbookReportResponse`, `starting_balance`, `final_balance`, `current_balance`, `equity_curve` | Pydantic shapes for broker account, backtest sync and journal analytics. |
| `frontend/src/flagpro/dashboard/monteCarloEngine.ts` | compute, define | `runMonteCarloStressTest`, `emptyEquityPoint`, `EquityPoint`, `startingBalance`, `finalBalance` | Builds resampled simulated equity curves starting from `startingBalance` across Monte Carlo runs. |
| `frontend/src/flagpro/dashboard/validation.worker.ts` | carry | `executeCheckupCore`, `startingBalance` | Passes `moneyCfg.startingBalance` into `runMonteCarloStressTest` inside the background Web Worker. |
| `backend/mt5_service.py` | compute, use | `get_account_and_positions`, `_calculate_risk_volume`, `_mock_balance`, `equity` | Reads equity and balance from MT5 account info (mock: balance plus open PnL); risk-percent lot size uses equity. |
| `frontend/src/flagpro/dashboard/patternLab/contracts.ts` | define | `PatternLabMoneyConfig`, `startingBalance`, `maxEquityDrawdown` | Defines isolated Pattern Lab capital and equity-cap contracts. |
| `frontend/src/flagpro/dashboard/patternLab/config.ts` | carry, use | `copyMoneyConfigForPatternLab`, `DEFAULT_STARTING_BALANCE`, `startingBalance`, `maxEquityDrawdown` | Copies starting balance and validates drawdown caps for `flagpro_pattern_lab_v1`. |
| `frontend/src/flagpro/dashboard/patternLab/profile.ts` | carry | `buildResearchProfile`, `maxEquityDrawdown` | Freezes starting capital and drawdown cap inside the read-only research profile signature. |
| `frontend/src/flagpro/dashboard/monthlyConsistentScreener.ts` | use | `evaluateCandidateOnTrack`, `maxEquityDdPct`, `maxEquityDdMoney` | Uses `computePortfolioSimulation` KPIs with the dashboard money config to score 80% monthly candidates. |

## Inconsistencies

- Floating equity is not the same quantity: `computePortfolioSimulation` uses balance minus the summed MAE of all open trades (worst case, clamped at 0); the paper account (`simulatePaperBarTick`, `useChartStore`) and MT5 use balance plus actual floating PnL.
- Default starting balance differs: 200 in `FlagProDashboardApp` and the simulator (min 10), 10000 in `useChartStore` paper account and `BacktestSessionSyncRequest`, and `riskRewardOverlay` falls back to broker balance or 1000.
- `compute_and_export_backtest` recomputes `final_balance` from `starting_balance` and closed PnL and ignores the posted `current_balance`, while `BacktestReportModal` falls back to `paperAccount.balance` when analytics are missing.
- `get_journal_analytics` can only estimate `initial_deposit` when no balance deal exists (current balance minus total net, min 100), so its curve start is a guess; FlagPro and backtest start from a user-supplied value.
| `frontend/src/flagpro/dashboard/patternLab/basket.ts` | use | `basket` | Pattern Lab (maxEquityDdMoney, startingBalance, maxEquityDd) |
| `frontend/src/flagpro/dashboard/patternLab/modelGrid.ts` | use | `ExitPeerStatus` | Pattern Lab (exactMaxEquityDdMoney, exactMaxEquityDdPct) |
| `frontend/src/flagpro/dashboard/patternLab/outcomes.ts` | use | `CompactOutcomeTrade` | Pattern Lab (exactMaxEquityDdMoney, exactMaxEquityDdPct, startingBalance) |
| `frontend/src/flagpro/dashboard/patternLab/RunPanel.tsx` | show | `RunPanel` | Pattern Lab (maxEquityDdPct) |
| `frontend/src/flagpro/dashboard/patternLab/selectStableModel.ts` | use | `selectStableModel` | Pattern Lab (exactMaxEquityDdPct, startingBalance, rawMaxEquityDdPct) |
| `frontend/src/flagpro/dashboard/patternLab/train.ts` | use | `train` | Pattern Lab (maxEquityDd, maxEquityDrawdown, startingBalance) |
| `frontend/src/flagpro/dashboard/patternLab/walkForward.ts` | use | `WalkForwardStepInput` | Pattern Lab (startingBalance, finalBalance, maxEquityDd) |
| `frontend/src/flagpro/engine/patternRisk.ts` | use | `RiskCapSpec` | Pattern Lab (finalBalance, peakBalance, equityDdCapBreached) |
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | use | `PatternLabWorkspace` | Pattern Lab (maxEquityDrawdown) |
| `frontend/src/flagpro/dashboard/patternLab/headlessPatternLab.ts` | use | `runHeadlessPatternLabCli` | Apply CLI money and risk inputs and report frozen basket metrics. |
| `frontend/src/flagpro/server/runAnalyticsServerCore.ts` | carry, use | `slimEquityCurve`, `computeRunOverview`, `EquityPoint`, `formatEquityDateTime`, `getEquityTimeSpan` | Strips trade references from `EquityPoint`, downsamples while keeping curve extremes, and returns `equityDateSpan`. |
