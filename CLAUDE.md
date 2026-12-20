# Pro-Charts (tradingview) — orientation for Claude

Read this instead of exploring. Open source files only for the task at hand.
Spec/plan/roadmap document list: `docs/claude-docs-index.md` (read only when a task needs one).

## What it is

A TradingView-like charting app with an in-house indicator, **FlagPro**, mainly used on XAUUSD.
FlagPro finds "nodes" (boxes) on several timeframes, simulates a limit-order trade on each node,
and a dashboard measures which node types win. Owner is a trader, not a programmer: reply in
Persian, short, no jargon.

- `frontend/` — React + TypeScript + Vite, tests with Vitest. Nearly all FlagPro logic lives here.
- `backend/` — Python FastAPI (uvicorn, port 8000): candle cache & DuckDB (`backend/data/market_cache.duckdb`) + MT5, backtest 1m store and stored runs (`backend/data/flagpro_analytics.sqlite`). Tests with pytest in `backend/tests`.
  - **DuckDB lock:** while `uvicorn main:app` (port 8000) runs, `market_cache.duckdb` is locked. Inspect live state via HTTP (`http://127.0.0.1:8000/api/...`), always pass `tmp_path` in `pytest`, restart backend after `.py` edits unless running with `--reload`.
- Start both: `launch-pro-charts.ps1` in the repo root (frontend http://localhost:5173).
- Owner permanent rules are mirrored here from `../GEMINI.md` (do not read GEMINI.md).

## Commands

```powershell
cd frontend; node scripts/dataMapCheck.mjs                         # data-map parity check (must exit 0)
cd frontend; npx vitest run src/flagpro/__tests__/<file>.test.ts   # one area
cd frontend; npx vitest run                                        # full frontend tests
cd frontend; npx tsc --noEmit                                      # TypeScript check
cd frontend; npm run build                                         # production build
backend\.venv\Scripts\python.exe -m pytest backend\tests -q        # backend tests (from Pro-Charts\)
```

Vitest hides `console.log`; write values to a file or assert on them.

## Where things are (`frontend/src/flagpro/`)

| Topic | Files |
|---|---|
| Data shapes (`FlagBoxItem`, `SimulatedTradeSetup`, `SingleSlModeOutcome`, settings) | `types.ts` |
| Chart pipeline: zigzag -> pivots -> boxes -> roles/names -> trades | `engine/pipeline.ts`, `zigzagEngine.ts`, `independentPivots.ts`, `boxDetector.ts`, `boxExtension.ts`, `flagNamingEngine.ts`, `nodeIdentity.ts`, `chainEngine.ts`, `mouthEngine.ts`, `edgeBreakEngine.ts`, `reactionEngine.ts` |
| Trade simulation of one node (departure, entry, 3 exit tracks, MAE/MFE) | `engine/singleNodeSim.ts` (`simulateSlTrack`, `simulateSingleNodeTrade`), exit models in `engine/exitModelEvaluator.ts` (`EXIT_STRATEGY_MODELS`) |
| Entry-moment context, motifs & pattern rules | `engine/entryContextEngine.ts`, `subChainMotifEngine.ts`, `patternRule.ts`, `patternFeatures.ts`, `patternEligibility.ts`, `patternRisk.ts` |
| Stop-loss modes (4) and ATR | `engine/tradeStopLoss.ts` |
| Live-chart trade list and filters | `engine/tradeSimulator.ts`, `tradeFilters.ts` |
| Keeping entered trades across recomputes ("frozen" boxes) | `engine/tradeLedger.ts` |
| Walk-forward backtest (1m steps, no look-ahead) | `backtest/runner.ts`, `chunkedRunner.ts` (chunked + carry), `asOfSlicer.ts`, `htfBuilder.ts`, `nodeTimeline.ts`, `tradePass.ts`, `runSettings.ts`, `backtest.worker.ts`, `backtestApi.ts`, `headlessRunner.ts` (`npm run backtest:cli`) |
| Dashboard numbers (R per exit model, money, KPIs, drawdown, equity curve) | `dashboard/analyticsEngine.ts` (`resolveEffectiveRForExitModel`, `computePortfolioSimulation`) |
| Dashboard tables | `dashboard/nodeTypeTable.ts`, `mouthDpTable.ts`, `dataSource.ts` |
| Smart analyzer / optimizer ("بررسی هوشمند") | `dashboard/backtestAnalyzer.ts` (`analyzeBacktestRun`, `extractTopStrategies`), UI in `BacktestAnalyzerView.tsx` |
| Validation lab & truth scan (4-pillar checkup, CPCV, Monte Carlo, Regimes, 36-model truth audit, setup discovery) | `dashboard/validationLab.ts`, `monteCarloEngine.ts`, `regimeValidationEngine.ts`, `truthAuditEngine.ts`, `setupDiscoveryEngine.ts`, UI `DashboardValidationTab.tsx`, `DashboardTruthScanTab.tsx`, `ValidationHelpModal.tsx`, `NodeInspectorModal.tsx` |
| Pattern Lab (`F-10` + `N-29..N-36`, discovery, 36-model plateau, transfer, SQLite checkpoints & CLI) | `dashboard/patternLab/` (`research.ts`, `PatternLabWorkspace.tsx`, `patternLabApi.ts`, `headlessPatternLab.ts` via `npm run patternlab:cli`), UI `DashboardPatternLabTab.tsx` |
| Dashboard tabs (ids in `dashboardTypes.ts`, menu in `DashboardSidebar.tsx`) | `BacktestPanel.tsx` (`backtest`), `BacktestAnalyzerView.tsx` (`analyzer`), `DashboardValidationTab.tsx` (`validation`), `DashboardTruthScanTab.tsx` (`truth_scan`), `DashboardPatternLabTab.tsx` (`pattern_lab`), `DashboardEquityTab.tsx` (`equity`), `DashboardKingsTab.tsx` (`kings`), `DashboardReactionTab.tsx` + `reactionTable.ts` (`reaction`), `DashboardOptimizationTabs.tsx` (`scaleout` / `sl_battle` / `timeframes`), `DashboardMonitoringTabs.tsx` (`weekly` / `journal`) |
| Dashboard shell, basket & filter wiring (`activeSetups`, `analyzerFilter`, scenarios) | `dashboard/FlagProDashboardApp.tsx`, `DashboardHeaderKpis.tsx`, `sync/flagProSyncBus.ts`, `store/useFlagProStore.ts` |
| Zone lock & rules UI | `engine/zoneLock.ts`, `ui/ZoneLockRulesCard.tsx`, `ui/zoneLockSummary.ts`, `ui/FlagProSidebarPanel.tsx` |
| Drawing on the chart | `overlay/flagProCanvasLayer.ts`, `useFlagProChartMount.tsx`, `inspectTrade.ts` |
| Tests | `__tests__/` (one file per area; fixtures in `__tests__/fixtures/`) |

## Fixed Owner & Strategy Rules (change only when the user instructs)

1. **Real boxes only, no synthetic nodes.** `engine/reactionEngine.ts` (`detectBoxStructuralReactions`, `resolveIndepPivotSourceNodes`) must never create synthetic boxes (`FTR-BU` / `FTR-BE`, `findSurgicalFtrBaseBoxForPivot`) or temporary ZigZag pivots with fake settings (`swingBars: 2, depth: 4`). If no real `1m`/`5m` node exists under user settings, attribute the reaction to the real higher-TF box.
2. **Chart, backtest & polarity parity.**
   - Official backtests (`backtest/runSettings.ts`: `buildBacktestSettings`): `enableReactionRadar = false`, `autoRevealM1Reactions = false`.
   - `excludeH4Plus`: `H4`, `D1`, `W1` stay in structural parent/pivot chains (`useAsIndepPivot`) but are excluded from trade simulation/optimization unless explicitly selected.
   - Polarity always matches box direction (bullish -> `BUY` only, bearish -> `SELL` only) in `nodeIdentity.ts`, `boxExtension.ts`, `flagNamingEngine.ts`, `boxDetector.ts`.
   - True departure (`didDepart`, no `c.close < entryPrice` shortcut in `singleNodeSim.ts`) and entry-bar `SL` check.
3. **Optimizer & models:** joint optimization over filters + `EXIT_STRATEGY_MODELS`, MT5 `Max Equity Drawdown`, `70%` train / `30%` out-of-sample stability scoring; all 4 SL modes simulated together.
4. **Strategy basket (`سبد انتخاب`), full dashboard sync, per-rule execution:**
   - Each basket rule keeps and executes its own `slMode` and `exitModel` in BOTH the dashboard simulation and the Chart FlagPro Indicator, which also exposes an `exitModel` setting next to `slMode`.
   - **First match wins:** a node matching several basket rules executes and counts once, under the first matching rule in basket order, everywhere (Equity, Weekly, Journal, KPIs, Tables, Ledger, Chart).
   - **All-tab sync:** applying a basket updates Equity, KPIs, Trade Journal (`D1`/`W1` filter + rule/SL/Exit badges + resolved SL), Week-by-Week, Kings/Node-Types/`Mouth-DP` tables, Chains, SL Battle, CSV export, Saved Scenarios. On the chart, locked TFs/boxes (e.g. `1m` even with `showBoxes: false`) must force-load, compute, render and trade, bypassing legacy sidebar blockers. Spec: `docs/superpowers/specs/2026-12-03-flagpro-strategy-basket-sync-design.md`.
5. **Whole-dollar display only:** every `$` amount in dashboard UI, KPIs, equity curve & tooltips, AI summaries, tables, `CSV` (`NetMoney`) and `BacktestReportModal.tsx` renders as a rounded whole number, never `-$0` (`dashboard/dashboardFormat.ts`: `formatWholeDollar` / `roundWholeDollar`). Internal arithmetic stays unrounded so win/loss, PF, R sums and equity stay exact. `calcProfit.ts` `formatAccountMoney` (MT5 live/cent accounts) is separate.
6. **Chart cache, replay & overlays:**
   - `_heal_interior_gaps` (`backend/cache_service.py`) heals non-weekend gaps in `ohlcv_candles`.
   - TF switch (`15m <-> 1m`) keeps the visible viewport in live (`ChartContainer.tsx`) and replay (`reloadReplayForTimeframe` + `services/replayChartView.ts`).
   - `resolveOverlayCoordinates` (`overlays/index.ts`) extrapolates out-of-range timestamps linearly instead of clamping.
7. **Node & swap naming standard (2026-12-02, `nodeIdentity.ts` / `chainEngine.ts`):**
   - `▲` / `▼` replace `BU` / `BE` at role start (`M5 ▲ Flag`, `M15 ▼ LS(H4)`).
   - Multi-role separator `/` (`M5 ▲ Origin(H4,H1)/Swap1[Flag]`), TFs comma-separated in parentheses.
   - Multi-gen swaps `Swap1[...]`, `Swap2[...]`, `Swap3[...]` replace `S-` / `S-Swap-G2` (`[H4 ▼] ⊃ M5 ▼ Flag ➔ M5 ▲ Origin(H4)/Swap1[Flag]`).
8. **Zero selection bias / zero look-ahead rule (2026-12-18):** No plan, feature, dashboard rule, or validation workflow may ever be designed or logged with selection bias, data leakage, or look-ahead. Every discovery/optimization (zones, sub-chains, SL/TP models) must happen strictly inside past `Train` windows after `Purge/Embargo`, pass anti-luck shields (`H1/H2` + `CI95 > 0`), and be evaluated only on unseen `OOS` data—never treat rules selected on a full span as unbiased validation on that same span.

## Domain in ten lines

- **Node / box**: price zone between two zigzag pivots on a timeframe (`M1, M5, M15, H1, H4, D1, W1`).
- **Roles**: Origin, DP (last node before a break), Mouth, Swap, RS, LS, plain Flag; several per node.
  `nodeTypeKey` (e.g. `M5 ▲ Origin(H4)`) is the grouping key everywhere in the dashboard.
- **Direction**: bullish node -> BUY only, bearish -> SELL only.
- **Trade**: price leaves the box by 15% of its height (departure), then returns to the edge (entry, limit order).
- **SL modes**: `fixed_pips`, `atr_buffer`, `pure_atr`, `box_percent`; every trade carries all four in `slModes`.
- **TP levels**: entry +/- R x [1, 2, 3, 4, 6, 10] (`TP_COUNT` = 6).
- **Exit tracks** per SL mode: `fixed` (SL never moves), `scale_out` (25% per TP, trailing), `be_only` (SL to entry after TP1). `EXIT_STRATEGY_MODELS` map onto these tracks.
- **Money**: fixed lot, no compounding: `R x riskPips x pipValue x lot`, commission once per closed trade.
- **Win rate** = wins / (wins + losses); break-even (R = 0) and open trades are outside the denominator.
- **Optimizer**: zones chosen on the first 70% of time, last 30% is the stability check; small samples ranking high is intended by the owner.

## Working rules

- **ponytail** simplicity (smallest complete fix) and **strict TDD**: failing test in `__tests__/` first, then the minimal fix. Log feature/rule changes in `docs/FLAGPRO_FEATURES_LOG.md`.
- Any new use of a mapped number or changed formula: update `docs/data-map/*.md` in the same change and make `node scripts/dataMapCheck.mjs` exit `0`.
- **NEVER `git commit`, alter git history, or push without the user explicitly asking.**
- **Reply in Persian**, concise and trader-friendly; keep Persian text RTL and code blocks LTR.
- Do not judge logic from locally stored data (this machine may serve synthetic candles; `flagpro_analytics.sqlite` holds old snapshots). Reason from code and small hand-made test cases.
- A running Vite dev server can lock folders during `git checkout` ("cannot stat ... Permission denied"); retry.
- `frontend/src/__probe__.test.ts` and `frontend/vitest.probe.config.ts` are untracked leftovers; leave them.
- When delegating, give subagents the file list from the table above so they do not re-explore.
- "تسکش رو بزن" = only write a ready-to-run task block in `docs/NEXT_TASKS.md` (6 parts: goal, code location, exact change, pitfalls, TDD test, verify commands); do not touch code. Last task id used: `N-38`.
- Open tasks live in the `## باز` section of `docs/NEXT_TASKS.md` (around line 95). Note: **`F-11`** at the top of `NEXT_TASKS.md` is the owner's #1 strategic research/design problem (deep investigation of which zones, causal chains, and sub-chains genuinely work without zero-output over-complexity and without selection bias) — do NOT auto-code `F-11` with a cheap model without an explicit design session with the owner.
