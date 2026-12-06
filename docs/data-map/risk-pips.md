# risk-pips — اندازهٔ ریسک (فاصلهٔ استاپ به پیپ و پول)

- Meaning: Size of the risk = distance between entry and stop. Price distance is `risk` (at least 2 points), pips = `risk / pipSize` (`riskPips`, rounded to 1 decimal when stored); in the dashboard the money risk of 1R is `riskMoney = max(1.5, riskPips) x pipValuePerStdLot x lotSize`.
- Detect: `risk_?pips|risk_?money`

## Flow

FlagPro world:
- `tradeStopLoss.calculateSetupStopLoss` picks the SL price (4 modes, then `slMinPips` / `slMaxPips` clamps and a protective-side guarantee).
- `singleNodeSim.simulateSingleNodeTrade` computes `risk = max(2 x pointSize, abs(entry - sl))` and `riskPips = risk / pipSize` for the active mode and for every SL mode; they are stored in `SimulatedTradeSetup.risk` / `.riskPips` and `SingleSlModeOutcome.riskPrice` / `.riskPips`.
- `tradeFilters` uses the unrounded active riskPips for the friction filter and the smart score (`calculateSmartSetupScore`).
- `analyticsEngine.computePortfolioSimulation` takes the riskPips of the chosen SL mode, skips setups with `riskPips < minStopPips` when `minStopPips > 0` (default 2.2), floors it at 1.5 pips and turns it into `riskMoney`; money = R x riskMoney. `backtestAnalyzer.extractTopStrategies` repeats the same `minStopPips` check and `slRiskMoneyArr` formula.
- Chart execution (`singleNodeSim.ts`, `tradeSimulator.ts`) also skips setups whose effective SL `riskPips < settings.minStopPips` (unless `settings.minStopPips <= 0`, e.g. raw stored backtests via `runSettings.ts`); user controls `minStopPips` in `FlagProSidebarPanel`, `DashboardHeaderKpis` and `BacktestAnalyzerView`.
- Shown: chart label `SL price (Np)`, journal column Risk (pips), average SL pips in the SL battle.
- Legacy anti-SL friction filter (`ANTI_SL_FILTER_DEFS`) also removes setups with riskPips below 2.2.

Manual trading (independent): `riskRewardOverlay.ts` (risk money from account size and percent) and `mt5_service.py` (`_calculate_risk_volume`, lot size from risk money) use the word risk money for the paper / live order size, not the FlagPro stop distance.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, use, carry | `computePortfolioSimulation`, `EvaluatedMoneyTrade`, `resolveEffectiveRForExitModel`, `buildFourSlModeBattle`, `ANTI_SL_FILTER_DEFS`, `setupMatchesAnyAntiSlFilter` | safeRiskPips = max(1.5, riskPips or setup riskPips or 5); riskMoney = safeRiskPips x pipVal x lot; also average SL pips and the friction filter below 2.2. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute | `extractTopStrategies`, `slRiskMoneyArr` | Optimizer copy of the formula: max(1.5, riskPips or 5) x pipVal x lot per SL mode. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `DashboardMonitoringTabs`, `riskPips` | Journal column Risk (pips) with sorting. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry | `normalizeStoredTrade`, `riskPips` | Reads riskPips of stored backtest runs; missing value becomes 0. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | carry | `resolveEffectiveRForExitModel`, `evaluateTradeWithExitModel`, `riskPips` | Extracts `riskPips` of the selected SL mode (falling back to setup `riskPips`) for trade execution metadata. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | compute, define | `simulateSingleNodeTrade`, `simulateSingleModeLifecycle`, `activeRiskPips`, `mRiskPips` | riskPips = max(2 x pointSize, abs(entry - sl)) / pipSize, per SL mode and for the active mode, rounded to 1 decimal when stored. |
| `frontend/src/flagpro/engine/tradeFilters.ts` | use | `isRewardLessThanFriction`, `calculateSmartSetupScore`, `evaluateSetupFilterRejection` | Rejects setups whose riskPips is not above (spread + commission/10) x minNetProfitRatioTP1; score -15 below 2.0 pips and +5 from 4.0 pips. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | carry, show | `advanceEnteredTrade`, `riskPips` | Passes the stored riskPips of each SL mode into the re-simulation and writes RiskPips to the CSV. |
| `frontend/src/flagpro/engine/tradeStopLoss.ts` | compute, use | `calculateSetupStopLoss` | Computes the stop price; clamps the distance to slMinPips / slMaxPips measured in pips. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | show | `ensureFlagProIndicatorRegistered` | Draws the stop label with riskPips next to the SL line on the chart. |
| `frontend/src/flagpro/types.ts` | define | `SingleSlModeOutcome`, `SimulatedTradeSetup` | Fields riskPips (and risk price) on the setup and on every SL mode outcome. |
| `frontend/src/overlays/riskRewardOverlay.ts` | unrelated | — | Manual risk-reward drawing tool: riskMoney is account size x risk percent for order size, not the FlagPro stop distance. |
| `backend/mt5_service.py` | unrelated | — | Live order sizing: risk_money = equity x risk percent used to compute lot volume, not the FlagPro stop distance. |
| `frontend/src/flagpro/dashboard/reactionTable.ts` | use | `buildReactionTable` | Buckets setups into size classes by `riskPips` (<30/<80/<200/≥200) for the size feature. |

## Inconsistencies

- Floor mismatch: `engine/singleNodeSim.ts` floors the price distance at `2 x pointSize`, while `dashboard/analyticsEngine.ts` (`computePortfolioSimulation`) and `dashboard/backtestAnalyzer.ts` (`extractTopStrategies`) floor the money risk at 1.5 pips and fall back to 5 pips when riskPips is 0; the chart and the journal can show a smaller riskPips than the money was calculated with.
- Three different "small risk" thresholds: `engine/tradeFilters.ts` `isRewardLessThanFriction` (settings based, default about 1.4 pips), `calculateSmartSetupScore` (2.0 and 4.0), and `dashboard/analyticsEngine.ts` `ANTI_SL_FILTER_DEFS` friction filter (hard-coded 2.2).
- `engine/singleNodeSim.ts` `simulateSingleNodeTrade` passes the unrounded `activeRiskPips` to the filters, but stores `riskPips` rounded to 1 decimal; filters in `dashboard/analyticsEngine.ts` read the rounded stored value.
- Default when missing: `dashboard/dataSource.ts` `normalizeStoredTrade` uses 0, `dashboard/analyticsEngine.ts` uses 5.
