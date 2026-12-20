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
| `frontend/src/flagpro/dashboard/patternLab/researchTransport.ts` | use | `packResearch` | Transfers finite model data in Float64 columns and preserves missing values. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, use, carry | `computePortfolioSimulation`, `EvaluatedMoneyTrade`, `resolveEffectiveRForExitModel`, `buildFourSlModeBattle`, `sizingMode`, `riskPerTradeUsd`, `oversizedTradesCount`, `oversizedMaxRiskMoney` | safeRiskPips = max(1.5, riskPips or setup riskPips or 5); in fixed_lot mode `riskMoney = safeRiskPips x pipVal x lot`, in `fixed_risk_usd` mode computes per-trade 0.01-stepped `appliedLot` and flags oversized 0.01-min-lot stops (`riskMoney > 1.25 x riskPerTradeUsd`). |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | show, carry | `DashboardHeaderKpis`, `oversizedMaxRiskMoney`, `oversizedTradesCount`, `riskPerTradeUsd` | Lets the user switch `fixed_lot` / `fixed_risk_usd` in the capital drawer and displays the oversized-stop banner (`oversizedTradesCount`, `oversizedMaxRiskMoney`, `oversizedTradesNetMoney`). |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | use | `scanAllModelsTruthMatrix`, `riskPips` | Enforces `moneyCfg.minStopPips` against `modeRes.riskPips ?? s.riskPips` during the 36-model truth scan. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute | `extractTopStrategies`, `slRiskMoneyArr` | Optimizer copy of the formula: max(1.5, riskPips or 5) x pipVal x lot per SL mode. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `DashboardMonitoringTabs`, `riskPips` | Journal column Risk (pips) with sorting. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry | `normalizeStoredTrade`, `riskPips` | Reads riskPips of stored backtest runs; missing value becomes 0. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | carry | `resolveEffectiveRForExitModel`, `evaluateTradeWithExitModel`, `riskPips` | Extracts `riskPips` of the selected SL mode (falling back to setup `riskPips`) for trade execution metadata. |
| `frontend/src/flagpro/engine/subChainMotifEngine.ts` | use | `mineRecurringSubChains`, `riskPips` | Enforces `moneyCfg.minStopPips` against `riskPips` of each SL mode when scanning sub-chain combinations. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | compute, define | `simulateSingleNodeTrade`, `simulateSingleModeLifecycle`, `activeRiskPips`, `mRiskPips` | riskPips = max(2 x pointSize, abs(entry - sl)) / pipSize, per SL mode and for the active mode, rounded to 1 decimal when stored. |
| `frontend/src/flagpro/engine/tradeFilters.ts` | use | `isRewardLessThanFriction`, `calculateSmartSetupScore`, `evaluateSetupFilterRejection` | Rejects setups whose riskPips is not above (spread + commission/10) x minNetProfitRatioTP1; score -15 below 2.0 pips and +5 from 4.0 pips. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | carry, show | `advanceEnteredTrade`, `riskPips` | Passes the stored riskPips of each SL mode into the re-simulation and writes RiskPips to the CSV. |
| `frontend/src/flagpro/engine/tradeStopLoss.ts` | compute, use | `calculateSetupStopLoss` | Computes the stop price; clamps the distance to slMinPips / slMaxPips measured in pips. |
| `frontend/src/flagpro/overlay/flagProCanvasLayer.ts` | show | `ensureFlagProIndicatorRegistered` | Draws the stop label with riskPips next to the SL line on the chart. |
| `frontend/src/flagpro/types.ts` | define | `SingleSlModeOutcome`, `SimulatedTradeSetup` | Fields riskPips (and risk price) on the setup and on every SL mode outcome. |
| `frontend/src/overlays/riskRewardOverlay.ts` | unrelated | — | Manual risk-reward drawing tool: riskMoney is account size x risk percent for order size, not the FlagPro stop distance. |
| `backend/mt5_service.py` | unrelated | — | Live order sizing: risk_money = equity x risk percent used to compute lot volume, not the FlagPro stop distance. |
| `frontend/src/flagpro/dashboard/reactionTable.ts` | use | `buildReactionTable` | Buckets setups into size classes by `riskPips` (<30/<80/<200/≥200) for the size feature. |
| `frontend/src/flagpro/dashboard/monteCarloEngine.ts` | use, define | `runMonteCarloStressTest`, `maxRiskMoney`, `riskMoney` | Inspects `riskMoney` across closed trades when bounding single-trade loss capacity in zero-drawdown runs. |
| `frontend/src/flagpro/dashboard/regimeValidationEngine.ts` | use | `analyzeMarketRegimePerformance`, `priorRiskPipsSorted`, `pendingRiskPips`, `riskPips` | Uses strictly pre-entry `riskPips` (entries strictly earlier than current `entryTimeMs`) to compute causal 33rd/67th volatility terciles. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | show, carry | `buildJournalCsvRows`, `riskPips` | Journal row and CSV export carry each trade's resolved risk in pips into the trade-journal columns. |
| `frontend/src/flagpro/engine/patternEligibility.ts` | use | `resolveEligibleSlModesAtEntry`, `riskPips` | Excludes SL modes whose `riskPips` falls below `minStopPips` at entry time. |
| `frontend/src/flagpro/engine/patternFeatures.ts` | define | `PatternOutcomeRef`, `riskMoney` | Declares separate outcome carrier holding `riskMoney` outside `PatternFacts`. |

## Inconsistencies

- Floor mismatch: `engine/singleNodeSim.ts` floors the price distance at `2 x pointSize`, while `dashboard/analyticsEngine.ts` (`computePortfolioSimulation`) and `dashboard/backtestAnalyzer.ts` (`extractTopStrategies`) floor the money risk at 1.5 pips and fall back to 5 pips when riskPips is 0; the chart and the journal can show a smaller riskPips than the money was calculated with.
- Three different "small risk" thresholds: `engine/tradeFilters.ts` `isRewardLessThanFriction` (settings based, default about 1.4 pips), `calculateSmartSetupScore` (2.0 and 4.0), and `dashboard/analyticsEngine.ts` `ANTI_SL_FILTER_DEFS` friction filter (hard-coded 2.2).
- `engine/singleNodeSim.ts` `simulateSingleNodeTrade` passes the unrounded `activeRiskPips` to the filters, but stores `riskPips` rounded to 1 decimal; filters in `dashboard/analyticsEngine.ts` read the rounded stored value.
- Default when missing: `dashboard/dataSource.ts` `normalizeStoredTrade` uses 0, `dashboard/analyticsEngine.ts` uses 5.
| `frontend/src/flagpro/dashboard/patternLab/basket.ts` | use | `basket` | Pattern Lab (maxSingleTradeRiskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/concentration.ts` | use | `concentration` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/confirmation.ts` | use | `ConfirmationTradeInput` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/contrast.ts` | use | `contrast` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/costStress.ts` | use | `CostStressTradeInput` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/execute.ts` | use | `FrozenRuleEntry` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/finalEvaluation.ts` | use | `VaultTradeInput` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/forward.ts` | use | `forward` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/netQuality.ts` | use | `ProfitFactorKind` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/outcomes.ts` | use | `CompactOutcomeTrade` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/packedData.ts` | use | `PackedOutcomeColumnar` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/spreadReplay.ts` | use | `SpreadReplayTradeRow` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/transfer.ts` | use | `transfer` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/dashboard/patternLab/walkForward.ts` | use | `WalkForwardStepInput` | Pattern Lab (riskMoney) |
| `frontend/src/flagpro/engine/patternRisk.ts` | use | `RiskCapSpec` | Pattern Lab (riskMoney, maxSingleTradeRiskMoney) |
