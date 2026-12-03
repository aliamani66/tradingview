# Pro-Charts (tradingview) — orientation for Claude

Read this instead of exploring. Open source files only for the task at hand.

## What it is

A TradingView-like charting app with an in-house indicator, **FlagPro**, mainly used on XAUUSD.
FlagPro finds "nodes" (boxes) on several timeframes, simulates a limit-order trade on each node,
and a dashboard measures which node types win. Owner is a trader, not a programmer: reply in
Persian, short, no jargon.

- `frontend/` — React + TypeScript + Vite, tests with Vitest. Nearly all FlagPro logic lives here.
- `backend/` — Python FastAPI (uvicorn, port 8000): candle cache, MT5/Dukascopy/Yahoo import,
  backtest 1m store (DuckDB) and stored runs (SQLite). Tests with pytest in `backend/tests`.
- Start both: `launch-pro-charts.ps1` in the repo root (frontend http://localhost:5173).

## Commands

```powershell
cd frontend; npx vitest run src/flagpro/__tests__/<file>.test.ts   # one area
cd frontend; npx vitest run                                        # all (323 tests on 2026-12-03)
cd frontend; npx tsc --noEmit
cd backend;  .\.venv\Scripts\python.exe -m pytest tests -q
```

Vitest hides `console.log`; to inspect values write them to a file or assert on them.

## Where things are (`frontend/src/flagpro/`)

| Topic | Files |
|---|---|
| Data shapes (`FlagBoxItem`, `SimulatedTradeSetup`, `SingleSlModeOutcome`, settings) | `types.ts` |
| Chart pipeline: zigzag -> pivots -> boxes -> roles/names -> trades | `engine/pipeline.ts`, `zigzagEngine.ts`, `independentPivots.ts`, `boxDetector.ts`, `boxExtension.ts`, `flagNamingEngine.ts`, `nodeIdentity.ts`, `chainEngine.ts`, `mouthEngine.ts`, `edgeBreakEngine.ts`, `reactionEngine.ts` |
| Trade simulation of one node (departure, entry, 3 exit tracks, MAE/MFE) | `engine/singleNodeSim.ts` (`simulateSlTrack`, `simulateSingleNodeTrade`) |
| Stop-loss modes (4) and ATR | `engine/tradeStopLoss.ts` |
| Live-chart trade list and filters | `engine/tradeSimulator.ts`, `tradeFilters.ts` |
| Keeping entered trades across recomputes ("frozen" boxes) | `engine/tradeLedger.ts` |
| Walk-forward backtest (1m steps, no look-ahead) | `backtest/runner.ts`, `asOfSlicer.ts`, `htfBuilder.ts`, `nodeTimeline.ts`, `tradePass.ts`, `backtest.worker.ts`, `backtestApi.ts` |
| Dashboard numbers (R per exit model, money, KPIs, drawdown, equity curve) | `dashboard/analyticsEngine.ts` (`resolveEffectiveRForExitModel`, `computePortfolioSimulation`) |
| Dashboard tables | `dashboard/nodeTypeTable.ts`, `mouthDpTable.ts`, `dataSource.ts` |
| Smart analyzer / optimizer ("بررسی هوشمند") | `dashboard/backtestAnalyzer.ts` (`analyzeBacktestRun`, `extractTopStrategies`), UI in `BacktestAnalyzerView.tsx` |
| Dashboard shell and filter wiring (`activeSetups`, `analyzerFilter`) | `dashboard/FlagProDashboardApp.tsx`, `DashboardHeaderKpis.tsx` |
| Drawing on the chart | `overlay/flagProCanvasLayer.ts`, `useFlagProChartMount.tsx`, `inspectTrade.ts` |
| Tests | `__tests__/` (one file per area; fixtures in `__tests__/fixtures/`) |

## Domain in ten lines

- **Node / box**: price zone between two zigzag pivots on a timeframe (`M1, M5, M15, H1, H4, D1, W1`).
- **Roles**: Origin, DP (last node before a break), Mouth, Swap, RS, LS, plain Flag. A node can hold several.
  `nodeTypeKey` (e.g. `M5 Origin(H4) BU`) is the grouping key everywhere in the dashboard.
- **Direction**: bullish node -> BUY only, bearish -> SELL only.
- **Trade**: price must leave the box by 15% of its height (departure), then return to the edge (entry, limit order).
- **SL modes**: `fixed_pips`, `atr_buffer`, `pure_atr`, `box_percent`; every trade carries all four in `slModes`.
- **TP levels**: entry +/- R x [1, 2, 3, 4, 6, 10] (`TP_COUNT` = 6).
- **Exit tracks** per SL mode: `fixed` (SL never moves), `scale_out` (25% per TP, trailing), `be_only` (SL to entry after TP1).
  Exit models in `EXIT_STRATEGY_MODELS` map onto these tracks.
- **Money**: fixed lot, no compounding: `R x riskPips x pipValue x lot`, commission once per closed trade.
- **Win rate** = wins / (wins + losses); break-even (R = 0) and open trades are outside the denominator.
- **Optimizer**: zones are chosen on the first 70% of time, last 30% is the stability check; small samples ranking high is intended by the owner.

## Data map: where each number comes from (`docs/data-map/`)

Before changing how a number or data item is calculated, stored or shown (win rate, profit,
drawdown, R, lot / pip value, node boxes, trade list, candles, ...), read
`docs/data-map/README.md` and then only the topic file you need (e.g. `win-rate.md`). Its table
lists every file that computes, carries, uses or shows it; change them together.

`src/flagpro/__tests__/dataMap.test.js` fails when the map and the code differ. When it does,
fix the map as its message says (README, "Keeping it current") in the same commit as the code.
`cd frontend; node scripts/dataMapCheck.mjs` prints the same list without running the suite.

## Authoritative documents (read the one you need, not all)

- `docs/FLAGPRO_FEATURES_LOG.md` — the owner's fixed rules and every requested feature. Wins over code comments.
- `docs/superpowers/specs/2026-12-01-flagpro-phase1-mouth-walkforward-design.md` — phase 1 design.
- `docs/superpowers/specs/2026-12-02-flagpro-smart-optimizer-tp-design.md` — optimizer design.
- `docs/superpowers/plans/` — plans 1-3, roadmap, audit bugfix plan.
- `docs/superpowers/plans/2026-12-03-flagpro-logic-review-fix-tasks.md` — **open fix tasks from the 2026-12-03 logic review** (S-xx simulator, D-xx dashboard, O-xx optimizer, C-01 chart label).
- `docs/NEXT_TASKS.md` — older open items (N-xx).

## Working rules

- Test first: failing test in `__tests__/`, then the fix. Add or update the entry in `FLAGPRO_FEATURES_LOG.md`.
- A new use of a mapped number or a changed formula: update `docs/data-map/` in the same commit.
- Commit messages in English with the reason; one local commit per task; never push without being asked.
- Do not judge logic from the locally stored data: this machine may serve synthetic candles, and
  `backend/data/flagpro_analytics.sqlite` holds old snapshots. Reason from the code and small hand-made test cases.
- A running Vite dev server can lock folders during `git checkout` ("cannot stat ... Permission denied"); retry.
- `frontend/src/__probe__.test.ts` and `frontend/vitest.probe.config.ts` are untracked leftovers; leave them.
- When delegating, give subagents the file list from the table above so they do not re-explore.
