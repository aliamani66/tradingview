# money-config — ورودی‌های پولی: لات، ارزش پیپ، کمیسیون، سواپ شبانه

- Meaning: Three user-set inputs for the FlagPro dashboard money simulation: `lotSize` (default `0.06` to match 6 equal `0.01`-lot tranches), `pipValuePerStdLot` (money per pip per 1.00 lot, default 10) and `commissionPerLot` (default 6 per 1.00 lot, charged once per closed trade as `commissionPerLot * lot`). Plus overnight swap `swapBuyPerLotPerNight` / `swapSellPerLotPerNight` in `DashboardMoneyConfig` (default 0 = off, see formula below). Separately the broker-account side carries a real `commission` per position/deal from MT5, and the live-chart filter has its own `brokerCommissionPerLot`.
- Detect: `pip_?value|lot_?size|commission`

## Flow

- Dashboard: `FlagProDashboardApp` holds `lotSize`/`pipValuePerStdLot`/`commissionPerLot` in React state (not persisted), pip value is reset by `defaultPipValuePerStdLot(symbol)` when the symbol changes, inputs are edited in `DashboardHeaderKpis`.
- `FlagProDashboardApp` bundles them with balance and exit model into `moneyCfg` (`DashboardMoneyConfig`) and passes it to `computePortfolioSimulation` and to `BacktestAnalyzerView` / `analyzeBacktestRun`.
- Formula (both engines): `riskMoney = max(1.5, riskPips) * pipVal * lot`; `gross = effectiveR * riskMoney`; `net = gross - commPerTrade - tradeSwap` for closed trades only; `commPerTrade = commissionPerLot * lot`; `tradeSwap = countSwapNights(entry, exit) * swapPerLotPerNight * lot` (`analyticsEngine.ts:countSwapNights` — UTC-midnight rollover crossings, weekend nights (Sat/Sun) charge nothing, Wednesday→Thursday night ×3; default swap 0 keeps money unchanged). Note `backtestAnalyzer.ts` does not apply swap. For partial scale-out models, both `computePortfolioSimulation` and Stage-1 `backtestAnalyzer.extractTopStrategies` re-weight `effectiveR` by broker volume step (`floorToVolumeStep` / `resolveSteppedVolumes`, default step `DEFAULT_VOLUME_STEP` 0.01 in `exitModelEvaluator.ts`): each fraction's volume floors to the step, the remainder closes at the runner (final fraction) price, and a fraction that floors to 0 volume flags the model as `infeasible` in `buildScaleOutComparison` (which also uses `resolveSixStageSteppedVolumes` for `scale_out_be`, warning when `lot < 0.06`).
- Live-chart filter (independent): `FlagProSettings.brokerCommissionPerLot` (default 6) is turned into pips in `isRewardLessThanFriction` and only decides whether a trade is filtered out.
- Broker account (independent): MT5 deals/positions give a real `commission` -> `mt5_service.py` / `journal_service.py` -> `models.py` -> `TradingAnalyticsModal` and `BottomTradingDock` display it. It is not related to the dashboard inputs.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BottomTradingDock.tsx` | show | `commission` | Shows the real MT5 position commission in a tooltip; unrelated to dashboard lot/commission inputs. |
| `frontend/src/components/TradingAnalyticsModal.tsx` | show | `commission`, `total_commission` | Shows per-trade and total real broker commission from the journal. |
| `frontend/src/flagpro/dashboard/patternLab/research.ts` | use | `research` | Runs time-sliced discovery, frozen model replay and out-of-sample risk accounting. |
| `frontend/src/flagpro/engine/patternRisk.ts` | use | `validPatternRisk` | Checks versioned account settings and admission caps. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, define | `computePortfolioSimulation`, `DashboardMoneyConfig`, `DEFAULT_LOT_SIZE`, `DEFAULT_RISK_PER_TRADE_USD`, `PositionSizingMode`, `defaultPipValuePerStdLot`, `commissionMoney`, `appliedLot` | Variant A: risk floor 1.5 pips, commission only on closed trades, lot floor 0.01 (`DEFAULT_LOT_SIZE` 0.06, or fixed-$ risk mode computing per-trade 0.01-step `appliedLot`), pipVal floor 0.1. |
| `frontend/src/flagpro/backtest/headlessRunner.ts` | use | `executeHeadlessBacktest`, `DEFAULT_LOT_SIZE`, `defaultPipValuePerStdLot`, `lotSize`, `pipValuePerStdLot`, `commissionPerLot` | Passes `DEFAULT_LOT_SIZE`, `defaultPipValuePerStdLot(symbol)`, and `brokerCommissionPerLot` into `computePortfolioSimulation`. |
| `frontend/src/flagpro/dashboard/validationLab.ts` | use | `selectSliceStrategy`, `evaluateSliceFilter`, `runWalkForwardValidation`, `lotSize`, `pipValuePerStdLot`, `commissionPerLot` | Validation Lab reuses the user money config unchanged for every train/OOS/baseline slice simulation; empty pool only gets the default config for an empty sim. |
| `frontend/src/flagpro/dashboard/DashboardValidationTab.tsx` | use | `buildValidationExecSig`, `moneyCfg`, `startingBalance`, `lotSize`, `commissionPerLot`, `pipValuePerStdLot` | Folds the money config (balance, lot, commission, pip value, min stop, swaps) into the run signature `buildValidationExecSig`; config changes mark the run button dirty instead of auto-running. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | compute | `analyzeBacktestRun`, `moneyCfg`, `commPerTrade`, `resolveSteppedVolumes` | Re-implements the same money formula and Stage-1 stepped partial volume logic (floors 0.01 / 0.1 / 1.5 pips) for the optimizer sweep. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | carry | `moneyCfg` | Passes the money config to the analyzer and re-runs it when lot, pip value or commission change. |
| `frontend/src/flagpro/dashboard/DashboardHeaderKpis.tsx` | carry, show | `lotSize`, `sizingMode`, `riskPerTradeUsd`, `commissionPerLot`, `pipValuePerStdLot`, `onChangeLotSize` | Input boxes & sizing mode toggle (`fixed_lot` / `fixed_risk_usd` with default $10) plus oversized-stop banner; calls change handlers. |
| `frontend/src/flagpro/dashboard/DashboardOptimizationTabs.tsx` | show | `lotSize` | Only prints the lot size in a section title. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | define, carry | `lotSize`, `sizingMode`, `riskPerTradeUsd`, `pipValuePerStdLot`, `commissionPerLot`, `moneyCfg`, `defaultPipValuePerStdLot` | Owns sizing/money state (defaults `fixed_risk_usd` $10 / `DEFAULT_LOT_SIZE` 0.06 / 10 / 6), builds `moneyCfg`, and writes `AppliedLot` to CSV. |
| `frontend/src/flagpro/engine/tradeFilters.ts` | use | `isRewardLessThanFriction`, `brokerCommissionPerLot` | Converts commission to pips as `brokerCommissionPerLot / 10` and filters trades whose risk is too small. |
| `frontend/src/flagpro/types.ts` | define | `brokerCommissionPerLot` | Field in `FlagProSettings` with default 6.0 in the default settings object. |
| `frontend/src/types/chart.ts` | define | `commission` | Types of broker position and journal trade/KPI commission. |
| `backend/journal_service.py` | compute | `commission`, `total_commission` | Sums MT5 deal commissions per closed position and totals them for the journal. |
| `backend/models.py` | define | `commission` | Pydantic fields for position and journal trade commission. |
| `frontend/src/flagpro/dashboard/monteCarloEngine.ts` | use, define | `runMonteCarloStressTest`, `MonteCarloStressConfig`, `baseLotSize`, `pipValuePerStdLot` | Applies `extraSlippagePips x pipValuePerStdLot x tradeLot` per simulated fill and steps `recommendedSafeLot` in `0.01` increments. |
| `frontend/src/flagpro/dashboard/validation.worker.ts` | carry | `executeCheckupCore`, `baseLotSize`, `pipValuePerStdLot` | Forwards `moneyCfg.lotSize` (`baseLotSize`) and `pipValuePerStdLot` to `runMonteCarloStressTest` off-thread. |
| `backend/mt5_service.py` | carry | `commission` | Copies MT5 position commission into the open-position payload. |
| `frontend/src/flagpro/dashboard/patternLab/contracts.ts` | define | `PatternLabMoneyConfig`, `lotSize`, `pipValuePerStdLot`, `commissionPerLot` | Declares isolated money/cost fields without `zoneFilter` or manual model overrides. |
| `frontend/src/flagpro/dashboard/patternLab/config.ts` | carry, use | `copyMoneyConfigForPatternLab`, `DEFAULT_LOT_SIZE`, `lotSize`, `pipValuePerStdLot`, `commissionPerLot` | Copies and validates money/cost settings (`0` commission and `0` minStopPips allowed). |

## Inconsistencies

- `DashboardHeaderKpis.tsx` input handlers fall back to `DEFAULT_LOT_SIZE` (`0.06`) for lot, `0` for commission and `1` for pip value on invalid input, while `FlagProDashboardApp.tsx` and `computePortfolioSimulation` default the pip value to 10; an empty pip-value box becomes 1.
- `tradeFilters.ts:isRewardLessThanFriction` converts commission to pips with a hard-coded `/ 10`, ignoring the dashboard `pipValuePerStdLot` and the symbol; its `brokerCommissionPerLot` (types.ts default 6.0) is a separate setting from the dashboard `commissionPerLot` (also 6) and the two are never synchronised.
| `frontend/src/flagpro/dashboard/patternLab/basket.ts` | use | `basket` | Pattern Lab (commissionPerLot, pipValuePerStdLot) |
| `frontend/src/flagpro/dashboard/patternLab/costStress.ts` | use | `CostStressTradeInput` | Pattern Lab (PCT_COMMISSION, commissionPerLot, pipValuePerStdLot) |
| `frontend/src/flagpro/dashboard/patternLab/outcomes.ts` | use | `CompactOutcomeTrade` | Pattern Lab (lotSize, pipValuePerStdLot, commissionPerLot) |
| `frontend/src/flagpro/dashboard/patternLab/selectStableModel.ts` | use | `selectStableModel` | Pattern Lab (lotSize, pipValuePerStdLot, commissionPerLot) |
| `frontend/src/flagpro/dashboard/patternLab/session.ts` | use | `session` | Pattern Lab (commissionPerLot) |
| `frontend/src/flagpro/dashboard/patternLab/stress.ts` | use | `stress` | Pattern Lab (commissionPerLot, pipValuePerStdLot) |
| `frontend/src/flagpro/dashboard/patternLab/train.ts` | use | `train` | Pattern Lab (commissionPerLot, pipValuePerStdLot) |
| `frontend/src/flagpro/dashboard/patternLab/PatternLabWorkspace.tsx` | use | `PatternLabWorkspace` | Pattern Lab (commissionPerLot) |
| `frontend/src/flagpro/dashboard/patternLab/headlessPatternLab.ts` | use | `runHeadlessPatternLabCli` | Apply CLI money and risk inputs and report frozen basket metrics. |
| `frontend/src/flagpro/backtest/warmupCacheKey.ts` | use | `TRADE_ONLY_WARMUP_DENYLIST`, `extractStructuralSettingsForWarmup` | Excludes proven trade-only `brokerCommissionPerLot` from structural warm-up cache hash. |
