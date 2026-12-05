# Pro-Charts (tradingview) — orientation for Claude

Read this instead of exploring. Open source files only for the task at hand.

## What it is

A TradingView-like charting app with an in-house indicator, **FlagPro**, mainly used on XAUUSD.
FlagPro finds "nodes" (boxes) on several timeframes, simulates a limit-order trade on each node,
and a dashboard measures which node types win. Owner is a trader, not a programmer: reply in
Persian, short, no jargon.

- `frontend/` — React + TypeScript + Vite, tests with Vitest. Nearly all FlagPro logic lives here.
- `backend/` — Python FastAPI (uvicorn, port 8000): candle cache & DuckDB (`backend/data/market_cache.duckdb`) + MT5, backtest 1m store and stored runs (`backend/data/flagpro_analytics.sqlite`). Tests with pytest in `backend/tests`.
  - **DuckDB lock note:** When the backend server (`uvicorn main:app` on port `8000`) is running, `market_cache.duckdb` is locked. Inspect live DB state via HTTP endpoints (`http://127.0.0.1:8000/api/...`) and always pass `tmp_path` in `pytest`. Also restart backend after `.py` edits if running without `--reload`.
- Start both: `launch-pro-charts.ps1` in the repo root (frontend http://localhost:5173).
- Keep aligned with owner permanent rules in `../GEMINI.md` (Mirrored in this file so Claude stays 100% synced even inside `Pro-Charts/` alone).

## Commands

```powershell
cd frontend; node scripts/dataMapCheck.mjs                         # data-map parity check (dataMap.test.js)
cd frontend; npx vitest run src/flagpro/__tests__/<file>.test.ts   # one area
cd frontend; npx vitest run                                        # full frontend test suite
cd frontend; npx tsc --noEmit                                      # TypeScript check
cd frontend; npm run build                                         # production Vite build
backend\.venv\Scripts\python.exe -m pytest backend\tests -q        # backend tests (from Pro-Charts\)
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
| Dashboard shell, basket & filter wiring (`activeSetups`, `analyzerFilter`, scenarios) | `dashboard/FlagProDashboardApp.tsx`, `DashboardHeaderKpis.tsx`, `sync/flagProSyncBus.ts`, `store/useFlagProStore.ts` |
| Zone lock & rules UI | `engine/zoneLock.ts`, `ui/ZoneLockRulesCard.tsx`, `ui/zoneLockSummary.ts`, `ui/FlagProSidebarPanel.tsx` |
| Drawing on the chart | `overlay/flagProCanvasLayer.ts`, `useFlagProChartMount.tsx`, `inspectTrade.ts` |
| Tests | `__tests__/` (one file per area; fixtures in `__tests__/fixtures/`) |

## Fixed Owner & Strategy Rules (Synced with `../GEMINI.md`)

1. **Real Boxes Only (no synthetic nodes):**
   - `engine/reactionEngine.ts` (`detectBoxStructuralReactions`, `resolveIndepPivotSourceNodes`) MUST NEVER create synthetic boxes (`FTR-BU` / `FTR-BE`, `findSurgicalFtrBaseBoxForPivot`) or temporary ZigZag pivots with fake settings (`swingBars: 2, depth: 4`).
   - If no real `1m` or `5m` node exists under user settings, do not invent one — attribute the reaction to the real higher-TF box.
2. **Chart, Backtest & Polarity Parity:**
   - Official backtests (`backtest/runSettings.ts`: `buildBacktestSettings`) run with `enableReactionRadar = false` and `autoRevealM1Reactions = false`.
   - `excludeH4Plus`: `4h` and higher TFs (`H4`, `D1`, `W1`) remain in structural parent/pivot chains (`useAsIndepPivot`) but are excluded from trade simulation/optimization unless explicitly selected.
   - Trade polarity always matches box direction (`BUY` bullish only, `SELL` bearish only across `nodeIdentity.ts`, `boxExtension.ts`, `flagNamingEngine.ts`, `boxDetector.ts`).
   - True departure (`didDepart` without `c.close < entryPrice` shortcut in `singleNodeSim.ts`) and entry-bar `SL` check.
3. **Optimizer & Models:** Joint optimization over filters + `EXIT_STRATEGY_MODELS`, MT5 `Max Equity Drawdown`, `70%` train / `30%` Out-of-Sample stability scoring; all 4 SL modes simulated simultaneously.
4. **Strategy Basket (`سبد انتخاب`), Full Dashboard Sync & Per-Rule Indicator Execution:**
   - **Per-Rule `slMode` & `exitModel` Independence:** Each rule added to the basket retains and executes its own `slMode` and `exitModel` across BOTH Dashboard simulation and the Chart `FlagPro` Indicator. The Indicator itself also exposes an `exitModel` setting & selector alongside `slMode`.
   - **First-Match-Wins Single Entry:** When a node matches multiple rules in the basket, **only the first matching rule** (in ordered basket priority) executes and counts **once** across Equity, Weekly, Journal, KPIs, Tables, Ledger, and Chart.
   - **All-Tab Sync & Indicator Override Authority:** Applying a basket updates Equity, KPIs, **Trade Journal** (`D1`/`W1` filter + rule/SL/Exit badges + resolved SL), **Week-by-Week Report**, Kings/Node-Types/`Mouth-DP` tables, `loss_intel`, Chains, SL Battle, CSV export, and Saved Scenarios; on the Chart Indicator, locked TFs/boxes (e.g. `1m` even with `showBoxes: false`) MUST force-load, compute, render, and trade while bypassing legacy sidebar blockers (see `docs/superpowers/specs/2026-12-03-flagpro-strategy-basket-sync-design.md` & plan `2026-12-03-flagpro-strategy-basket-sync.md`).
5. **Whole-Dollar UI Display Only (Owner Permanent Rule):**
   - Every `$` / monetary display across FlagPro Dashboard UI, KPIs, Equity Curve & tooltips, narrative/AI summaries, tables, `CSV` (`NetMoney`), and `BacktestReportModal.tsx` MUST render as a rounded whole integer dollar with zero decimal places (e.g. `+$2031`, `-$877`, `$0`, never `-$0`) via `flagpro/dashboard/dashboardFormat.ts` (`formatWholeDollar` / `roundWholeDollar`). Internal simulation & analytics arithmetic stays unrounded so win/loss classification, PF, R sums, and cumulative equity remain exact. (`calcProfit.ts` `formatAccountMoney` for MT5 live/cent accounts remains separate.)
6. **Chart Cache, Replay & Overlays:**
   - `_heal_interior_gaps` (`backend/cache_service.py`) heals non-weekend gaps in `ohlcv_candles`.
   - Switching TF (`15m <-> 1m`) preserves visible viewport bounds in both live (`ChartContainer.tsx`) and replay (`reloadReplayForTimeframe` + `services/replayChartView.ts`).
   - `resolveOverlayCoordinates` (`overlays/index.ts`) linearly extrapolates out-of-range timestamps instead of clamping to first/last loaded bar.
7. **Approved Node & Swap Naming Standard (implemented 2026-12-02 in `nodeIdentity.ts` / `chainEngine.ts`; change only when the user instructs):**
   - Direction arrows `▲` / `▼` replace `BU` / `BE` at role start (e.g. `M5 ▲ Flag`, `M15 ▼ LS(H4)`).
   - Multi-role separator `/` (`M5 ▲ Origin(H4,H1)/Swap1[Flag]`), parenthesized TFs comma-separated.
   - Multi-gen swaps use `Swap1[...]`, `Swap2[...]`, `Swap3[...]` replacing `S-` / `S-Swap-G2` (`[H4 ▼] ⊃ M5 ▼ Flag ➔ M5 ▲ Origin(H4)/Swap1[Flag]`).

## Domain in ten lines

- **Node / box**: price zone between two zigzag pivots on a timeframe (`M1, M5, M15, H1, H4, D1, W1`).
- **Roles**: Origin, DP (last node before a break), Mouth, Swap, RS, LS, plain Flag. A node can hold several.
  `nodeTypeKey` (e.g. `M5 ▲ Origin(H4)`) is the grouping key everywhere in the dashboard.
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
- `docs/superpowers/plans/2026-12-03-flagpro-logic-review-fix-tasks.md` — fix tasks from the 2026-12-03 logic review (S-xx simulator, D-xx dashboard, O-xx optimizer, C-01 chart label); all done on 2026-12-03, kept as the record of what changed and why.
- `docs/superpowers/specs/2026-12-03-flagpro-strategy-basket-sync-design.md` — strategy basket full-dashboard sync & per-rule indicator execution spec (approved by owner).
- `docs/superpowers/plans/2026-12-03-flagpro-strategy-basket-sync.md` — 9-task TDD implementation plan for the strategy basket sync & indicator execution work.
- `docs/superpowers/plans/2026-12-05-flagpro-live-parity-review-and-reaction-table.md` — **open tasks from the 2026-12-05 backtest live-parity review** (E-xx trade engine, K-xx chunked engine, P-xx chart/replay parity) and the node reaction-probability table (W-xx); includes the "checked and correct, do not touch" list.
- `docs/superpowers/specs/2026-12-05-flagpro-holdout-test-design.md` + `docs/superpowers/plans/2026-12-05-flagpro-holdout-test.md` — design and tasks (H-xx) for the dashboard "holdout test" section (one run, lock date, hidden trades revealed only in the new section); designed only, not built.
- `docs/NEXT_TASKS.md` — **official roadmap & future tasks** (`F-01`..`F-07`) + open/resolved `N-xx` items.

### Owner Roadmap Priority (details in `docs/NEXT_TASKS.md`, synced with `../GEMINI.md`; order set by the owner on 2026-12-05)
- **Short-term (in order):** `K-01` urgent fix, open trades lost at chunk borders of the chunked deep backtest (pulled out of `F-05`) -> `F-02` + `F-05` backtest engine behaving exactly like the live market (`F-02` builds the tests, `F-05` fixes the defects E-xx / K-xx / P-xx) -> `F-06` node reaction-probability table (W-xx) -> `F-07` dashboard holdout test (H-xx). `F-03` (chunked deep backtest) is done; its K-xx part is reopened under `F-05`.
- **Later (owner's decision on 2026-12-05):** `F-01` ZigZag engine (all small & large nodes in both indicator & backtest); no spec or task list written yet.
- **Long-term (final step, only after `F-01`, `F-02` and `F-05` pass):** `F-04` convert final FlagPro indicator & strategy into an MT5 Expert Advisor (`EA`).

## Working rules

- Follow **`ponytail` simplicity** (smallest complete fix, zero bloat) and **strict TDD**: write failing test in `__tests__/` first, then minimal fix; update `docs/FLAGPRO_FEATURES_LOG.md` for feature/rule changes.
- Any new use of a mapped number or changed formula: update `docs/data-map/*.md` immediately and verify `node scripts/dataMapCheck.mjs` exits `0`.
- **NEVER run `git commit` or alter git history without the user explicitly asking.** Never push unless asked.
- **Reply in Persian** (concise, trader-friendly); when rendering in environments supporting HTML/Markdown RTL, keep Persian text cleanly RTL (`<div dir="rtl">` + `<div dir="ltr">` for code blocks).
- Do not judge logic from the locally stored data: this machine may serve synthetic candles, and
  `backend/data/flagpro_analytics.sqlite` holds old snapshots. Reason from the code and small hand-made test cases.
- A running Vite dev server can lock folders during `git checkout` ("cannot stat ... Permission denied"); retry.
- `frontend/src/__probe__.test.ts` and `frontend/vitest.probe.config.ts` are untracked leftovers; leave them.
- When delegating, give subagents the file list from the table above so they do not re-explore.
