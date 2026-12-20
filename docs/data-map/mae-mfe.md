# mae-mfe — MAE / MFE (بیشترین حرکت خلاف و موافق)

- Meaning: MAE is the largest move against the entry while a trade is open; MFE is the largest move in favour. FlagPro stores both in R (multiples of the initial risk distance): MAE is capped at 1R, except on a candle that gaps through the stop (fill at the bar open), where it can exceed 1R; MFE is not capped. The manual paper backtest stores both in pips (price distance / pip size) over every bar of the open trade.
- Detect: `mae|mfe`

## Flow

Two independent worlds; they share names only.

- FlagPro: `simulateSlTrack` (singleNodeSim.ts) scans bars after entry and keeps `maxAdverseR` (clamped 0..1; on a stop it is at least 1 — the real adverse R of the gap-open fill, which can exceed 1, when a candle gaps through the stop) and `maxFavorableR` (`(high - entry) / risk`). Results go into per-stop-loss-mode outcomes (`maeR`, `mfeR`, `scaleOutMaeR`, `beOnlyMaeR`, `maeBeforeTp`) inside `SimulatedTradeSetup.slModes`; the trade ledger keeps the fresh `mfeR` for open trades.
- `resolveEffectiveRForExitModel` picks the MAE of the chosen exit model (at least 1R when that model lost). `computePortfolioSimulation` turns MAE R into money (`maeR * riskMoney`), sums it over open trades (`openMaeSum`) to build floating equity, and stores `tradeMaeMoney`/`tradeMaeR` per curve point.
- FlagPro MFE aggregates: `buildPatternKingsLeaderboard` and `buildNodeTypeTable` compute `avgMfeR`/`maxMfeR` per group; shown in node/mouth breakdown tab, zone table, analyzer big-mover list, journal/loss tabs, and exported to the trades CSV as `MFE_R`.
- Paper backtest: `simulatePaperBarTick` (replayEngine.ts) updates `mfe_pips`/`mae_pips` on every bar of an OPEN trade; the store creates them as 0; trades are posted to the backend, saved in the `backtest_trades` table, and `compute_and_export_backtest` averages them into `mfe_mae_diagnostics`.
- Paper UI: `BottomTradingDock` and `BacktestReportModal` show per-trade pips; the report modal reads `mfe_mae_diagnostics`.

## Files

| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/components/BacktestReportModal.tsx` | show | `mfe_mae_diagnostics`, `mfe_pips`, `mae_pips` | Trade log columns MFE and MAE in pips; reads the diagnostics object only for average bars held. |
| `frontend/src/components/BottomTradingDock.tsx` | show | `mfe_pips`, `mae_pips` | Shows MFE / MAE pips per paper trade row. |
| `frontend/src/flagpro/dashboard/patternLab/researchTransport.ts` | use | `packResearch` | Transfers finite model data in Float64 columns and preserves missing values. |
| `frontend/src/flagpro/dashboard/analyticsEngine.ts` | compute, carry, use | `resolveEffectiveRForExitModel`, `computePortfolioSimulation`, `buildPatternKingsLeaderboard`, `openMaeSum`, `tradeMaeMoney`, `tradeMaeR`, `avgMfeR`, `maxMfeR`, `mfeR`, `maeR` | Picks exit-model MAE (min 1R on a loss), converts to money, sums over open trades for floating equity; MFE per trade falls back to the TP level in R, Kings row averages and maxes it. |
| `frontend/src/flagpro/dashboard/truthAuditEngine.ts` | use | `buildForensicDiagnostics`, `mfeGiveback`, `mfeR` | Reads `modeRes.mfeR ?? s.mfeR ?? tpLevelToR(rawHit)` to count +2R trades choked below +0.35R and losers that visited +0.5R. |
| `frontend/src/flagpro/dashboard/DashboardTruthScanTab.tsx` | show | `truthAudit`, `mfeGiveback`, `MFE` | Displays the forensic MFE >= 2R choked-profit count and percentage in the standalone truth-scan tab. |
| `frontend/src/flagpro/engine/exitModelEvaluator.ts` | compute, use | `resolveEffectiveRForExitModel`, `evaluateTradeWithExitModel`, `maeR`, `scaleOutMaeR`, `beOnlyMaeR` | Resolves the exit-model MAE R (clamped to >= 1R on losses) and exposes `maeR` on `EvaluatedTradeExecution`. |
| `frontend/src/flagpro/dashboard/backtestAnalyzer.ts` | use | `bigMoverZones`, `avgMfeR`, `maxMfeR` | Big-mover recommendation keeps zones with average MFE of at least 2R (or TP4/TP5 hits) and sorts by MFE. |
| `frontend/src/flagpro/dashboard/dataSource.ts` | carry | `normalizeStoredTrade`, `mfeR`, `mfeTimeMs` | Preserves MFE R and timestamp (alongside TP5/TP6 targets and times) when loading saved backtest runs. |
| `frontend/src/flagpro/dashboard/BacktestAnalyzerView.tsx` | show | `avgMfeR`, `maxMfeR` | Shows average and max MFE in R on zone cards and the big-mover section. |
| `frontend/src/flagpro/dashboard/DashboardMonitoringTabs.tsx` | show, use | `DashboardMonitoringTabs`, `mfeR` | Journal table column and sort key per trade MFE in R, fallback to TP level in R. |
| `frontend/src/flagpro/dashboard/EquityCurveCanvas.tsx` | show | `tradeMaeR`, `tradeMaeMoney` | Hover tooltip shows the trade's MAE in money and R, coloured by 0.7R. |
| `frontend/src/flagpro/dashboard/nodeTypeTable.ts` | compute | `buildNodeTypeTable`, `avgMfeR`, `maxMfeR`, `sumMfeR` | Per zone: mean and max of per-trade MFE in R over all trades (null when none), rounded to 2 decimals. |
| `frontend/src/flagpro/dashboard/NodeTypeTableView.tsx` | show, use | `avgMfeR`, `maxMfeR` | Sortable zone table columns for average and max MFE. |
| `frontend/src/flagpro/engine/singleNodeSim.ts` | compute, define | `simulateSlTrack`, `simulateSingleModeLifecycle`, `maxAdverseR`, `maxFavorableR`, `maeBeforeTp`, `maeR`, `mfeR` | Bar scan after entry: adverse R clamped to 1 (the real gap-open fill R, which can exceed 1, when a candle gaps through the stop) and only counted before first TP unless policy is fixed; favourable R uncapped until the stop is hit. |
| `frontend/src/flagpro/engine/tradeLedger.ts` | carry | `withFreshOutcome`, `mfeR`, `mfeTimeMs` | For a still-open recorded trade the ledger refreshes MFE from the new simulation; closed trades keep their recorded value. |
| `frontend/src/flagpro/engine/tradeSimulator.ts` | carry, show | `advanceEnteredTrade`, `buildFlagProTradesCsv`, `mfeR` | Copies active-outcome MFE onto the trade and exports it as the MFE_R CSV column. |
| `frontend/src/flagpro/types.ts` | define | `SingleSlModeOutcome`, `SimulatedTradeSetup`, `maeR`, `mfeR`, `scaleOutMaeR`, `beOnlyMaeR`, `maeBeforeTp` | Types of per-mode MAE/MFE (R and timestamps) and the trade-level MFE. |
| `frontend/src/services/replayEngine.ts` | compute | `simulatePaperBarTick`, `mfe_pips`, `mae_pips` | Each bar of an OPEN paper trade: running max of favourable and adverse distance (high/low vs entry) divided by pip size, 1 decimal, uncapped. |
| `frontend/src/store/useChartStore.ts` | define | `mfe_pips`, `mae_pips`, `placePaperOrder` | New paper trades start with 0 / 0. |
| `frontend/src/types/chart.ts` | define | `PaperTrade`, `mfe_pips`, `mae_pips`, `mfe_mae_diagnostics`, `avg_mfe_pips_on_sl_trades`, `avg_mae_pips_on_tp_trades` | Paper trade fields and the analytics diagnostics object shape. |
| `backend/backtest_service.py` | compute, show | `compute_and_export_backtest`, `mfe_mae_diagnostics`, `avg_mfe_on_sl`, `avg_mae_on_tp` | Average MFE over SL-closed trades and average MAE over TP-closed trades in pips (1 decimal); also printed in the markdown report and trade log. |
| `backend/cache_service.py` | carry, define | `save_backtest_session`, `backtest_trades`, `mfe_pips`, `mae_pips` | DB column definitions and insert of per-trade MFE/MAE pips. |
| `frontend/src/flagpro/dashboard/monteCarloEngine.ts` | define | `emptyEquityPoint`, `tradeMaeMoney`, `tradeMaeR` | Zeroes `tradeMaeMoney` and `tradeMaeR` on resampled sample curve `EquityPoint` nodes constructed from closed trades. |
| `frontend/src/flagpro/dashboard/FlagProDashboardApp.tsx` | show, carry | `buildJournalCsvRows`, `mfeR`, `slModeMfe` | Journal row and CSV export carry each trade's MFE in R (and its SL-mode variant) through the trade-journal columns. |
| `backend/models.py` | define | `BacktestTradeModel`, `mfe_pips`, `mae_pips`, `mfe_mae_diagnostics` | Trade request fields (default 0.0) and diagnostics dict in the response. |
| `frontend/src/flagpro/dashboard/patternLab/split.ts` | compute | `maskSlTrackAsOf`, `maeR`, `mfeR`, `scaleOutMaeR`, `beOnlyMaeR`, `maeTimeMs` | Zeroes/strips excursion fields on masked setup clones when any track crosses the cutoff. |

## Inconsistencies

- Units and definition differ between worlds: FlagPro `simulateSlTrack` stores MAE/MFE in R with MAE clamped to 1R and (except the fixed policy) frozen after the first TP; `simulatePaperBarTick` stores pips, uncapped, until the trade closes. Values are not comparable.
- MFE fallback chain differs: `computePortfolioSimulation` uses `modeRes.mfeR`, then `s.mfeR`, then TP level in R; `buildNodeTypeTable` inserts an extra `t.mfeR` before `setup.mfeR`; `buildPatternKingsLeaderboard` reads the already evaluated `it.mfeR` and uses the raw TP hit for the fallback.
- Empty groups: `buildNodeTypeTable` gives `avgMfeR`/`maxMfeR` null, `buildPatternKingsLeaderboard` gives 0.
