# Documents index (moved out of `Pro-Charts/CLAUDE.md` on 2026-12-05 to save context)

Read only the entry you need, not the whole list.

## Data map: where each number comes from (`docs/data-map/`)

Before changing how a number or data item is calculated, stored or shown (win rate, profit,
drawdown, R, lot / pip value, node boxes, trade list, candles, ...), read
`docs/data-map/README.md` and then only the topic file you need (e.g. `win-rate.md`). Its table
lists every file that computes, carries, uses or shows it; change them together.

`src/flagpro/__tests__/dataMap.test.js` fails when the map and the code differ. When it does,
fix the map as its message says (README, "Keeping it current") in the same commit as the code.
`cd frontend; node scripts/dataMapCheck.mjs` prints the same list without running the suite.

## Authoritative documents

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
