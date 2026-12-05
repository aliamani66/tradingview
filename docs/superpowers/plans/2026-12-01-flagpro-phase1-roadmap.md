# FlagPro Phase 1 — Roadmap

Start here. This page says what the whole job is, which document holds what, what is done, and what to do next.

## What the job is

The user is a trader. The chart draws "nodes" (flag boxes) on seven timeframes and gives them roles (Origin, LS, RS, Swap, and now DP and Mouth). The goal is to show on the chart only the node types that produced profitable trades in the past.

- **Phase 1 (these plans): measure.** Build every node on every timeframe, trade each one with the existing rules, and show in the dashboard the win rate and the other statistics of each node type — computed without using information from the future.
- **Phase 2 (not designed yet): display.** After the user has read the numbers, settings will choose which node types are drawn. The user picks the "kings" himself; nothing in Phase 1 picks them automatically.

## Documents

| Document | Language | Holds |
|---|---|---|
| `docs/superpowers/specs/2026-12-01-flagpro-phase1-mouth-walkforward-design.md` | Persian | The approved design: why, what the user said, goals and anti-goals, the design in seven parts (6.1–6.7), and the 28 decisions made on the user's behalf (section 7). **The binding authority.** |
| `docs/superpowers/plans/2026-12-01-flagpro-phase1-plan1-chart-engine.md` | English | Plan 1 — task list for design parts 6.1–6.4 |
| `docs/superpowers/plans/2026-12-01-flagpro-phase1-plan2-backtest-engine.md` | English | Plan 2 — task list for design part 6.5 |
| `docs/superpowers/plans/2026-12-01-flagpro-phase1-plan3-dashboard.md` | English | Plan 3 — task list for design parts 6.6–6.7 |

## Status

| Plan | What it delivers | Status | Branch |
|---|---|---|---|
| 1. Chart engine | zigzag registers points on closed candles only; independent pivots as soon as the node shape completes (timely Origin); short structured node names; DP role; mouth node | **Done** — 105/105 frontend tests, type-check and build clean; pushed | `feat/flagpro-phase1-engine` |
| 2. Backtest data and engine | separate real-1m store + import job; walk-forward engine that labels each trade with the node's name at entry | **Done** — store, import, API, HTF builder, slicer, timelines, trade pass, worker & API client verified | `main` |
| 3. Dashboard and inspection | dashboard reads a stored run; node-type table; mouth/DP table; "deep backtest" tab; open a trade on the chart in replay | **Done** — linear concurrency, node-type & mouth/DP tables, deep-backtest tab, inspect-window & replay overlay verified | `main` |

Order is fixed: 3 needs 2, 2 needs 1.

**Update 2026-12-05:** all three plans are finished. The current to-do list is `docs/NEXT_TASKS.md`. Of the carried-forward points below: the chain text now prints the approved naming (`nodeIdentity.ts` / `chainEngine.ts`); higher-timeframe alignment and backtest spread are tracked as `P-04` and `E-03` under `F-05`; the zigzag tie question is still undecided (`F-01` is postponed by the owner).

## How to continue (for whoever picks this up)

1. Read the design document, at least sections 1–3 and the part your plan implements.
2. Open the next plan that is "Not started". Its header names the sections of the design it implements; its "Global Constraints" bind every task; each task lists files, interfaces, tests and steps.
3. Do the tasks in the order given at the bottom of the plan ("Model split" also says which tasks need a stronger model).
4. Test-first, one commit per task, never push unless the user asks.
5. Tasks marked as a gate (Plan 2 Task 7) or as needing real data (Plan 2 Task 12 step 5, Plan 3 Task 8 step 2) end with a report to the user — in Persian, short, numbers first.

## Working rules the user has set

- Talk to the user in Persian; short messages; one question at a time with lettered options.
- Commit messages in English with the reason in the body. Commit or push only when the user asks.
- End each task with test output and a plain summary, not screenshots.
- UI text is Persian; code and comments are English.

## Environment notes

- Windows 10. Frontend: `cd frontend && npm install && npm test` (Vitest, node environment, no jsdom). Backend: Python venv in `backend/.venv`, `pip install -r requirements.txt`, `python -m pytest -q`; `backend/tests/conftest.py` forces DuckDB to `:memory:`.
- As of 2026-12-01 the backend has not been installed or run on the user's machine and no candle data exists (`backend/data/` is absent). Everything in Plan 1 was verified on synthetic data only.
- The frontend calls the backend at `http://localhost:8000/api` (hard-coded in `frontend/src/services/api.ts` and `frontend/src/flagpro/sync/flagProSyncBus.ts`).

## Open points for the user (carried forward)

- **Zigzag stability.** When two neighbouring candles have equal highs or lows, the zigzag moves an already-registered point by one bar. Measured only on synthetic data so far; Plan 2 Task 12 measures it on real data. Fixing it changes the zigzag's output relative to the MT5 original — the user decides.
- **Higher-timeframe alignment.** Plan 2 assumes New-York-close alignment for H4/D1/W1 and checks it against the live feed in Task 12; the result must be reported.
- **Backtest spread.** One number per run, default 0.8 pip; it must match the broker's real spread, especially for 1m nodes.
- **Saved settings and DP.** Timeframes saved as "Origin only" now also show and trade DP-only nodes (the new `dp` tick defaults to on).
- **Passport chain text** still prints the legacy role strings (`engine/chainEngine.ts`); deferred to Phase 2.
