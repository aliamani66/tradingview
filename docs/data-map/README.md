# Data map — where every important number comes from and where it goes

One file per number or data item. Before you change how a number is calculated, stored or
shown, open its file here: the table lists **every** source file that touches it, so you know
all the places that must change together.

A test keeps this folder true. It scans the code for each topic's `Detect` pattern and fails
when a file uses the topic but is not in its table, or a row points at something that is gone.

```powershell
cd frontend; node scripts/dataMapCheck.mjs                 # same check as the test, plain list
cd frontend; node scripts/dataMapCheck.mjs --hits win-rate # every matching file and line for one topic
cd frontend; npx vitest run src/flagpro/__tests__/dataMap.test.js
```

## Topics

### Result numbers

| Topic | What |
|---|---|
| [win-rate](win-rate.md) | وین‌ریت — percent of winning trades |
| [trade-outcome](trade-outcome.md) | how a trade is classed as win / loss / break-even |
| [net-profit](net-profit.md) | سود و زیان پولی — net and gross money |
| [profit-factor](profit-factor.md) | gross profit / gross loss |
| [drawdown](drawdown.md) | دراودان — fall from the peak, money and percent |
| [equity-balance](equity-balance.md) | equity curve, starting / final balance |
| [r-result](r-result.md) | trade result in R, average and total R |
| [expectancy](expectancy.md) | expectancy, average win / loss, payoff, Sharpe, streaks |
| [mae-mfe](mae-mfe.md) | largest move against / in favour of a trade |
| [weekly-stats](weekly-stats.md) | profitable weeks, worst week |
| [stagnation-monthly](stagnation-monthly.md) | حداکثر روزهای رکورد اکوییتی (`maxStagnationDays`) و ماه‌های سودده (`profitableMonths`) |
| [dashboard-breakdowns](dashboard-breakdowns.md) | pattern kings, anti-SL filter audit, period and chain tables |

### Inputs of the money calculation

| Topic | What |
|---|---|
| [money-config](money-config.md) | lot, pip value, commission |
| [risk-pips](risk-pips.md) | stop distance in pips and in money |
| [sl-modes](sl-modes.md) | the four stop-loss modes |
| [exit-model](exit-model.md) | exit models and the tracks they map to |
| [tp-levels](tp-levels.md) | take-profit levels and hits |
| [position-profit](position-profit.md) | live profit of manual positions and the broker account |

### Data

| Topic | What |
|---|---|
| [node-boxes](node-boxes.md) | گره‌ها / ناحیه‌ها — the boxes FlagPro finds |
| [node-type-key](node-type-key.md) | the grouping key of the dashboard |
| [trade-setups](trade-setups.md) | the simulated trade list that feeds every table |
| [trade-ledger](trade-ledger.md) | entered trades kept across recomputes |
| [dashboard-snapshot](dashboard-snapshot.md) | dashboard data source: live chart or a stored run |
| [candles](candles.md) | where candles come from, are cached and stored |
| [risk-class](risk-class.md) | low / medium / high risk classes |
| [zone-lock](zone-lock.md) | zone lock |
| [optimizer](optimizer.md) | smart analyzer / optimizer |
| [reaction-rate](reaction-rate.md) | احتمال واکنش گره — reach +1R before the stop, per feature |
| [entry-context](entry-context.md) | زمینهٔ لحظهٔ ورود — مانع روبرو، روند زنده و خاستگاه حرکت |

## Format of a topic file

```markdown
# <id> — <Persian name>

- Meaning: what the number is and its exact formula.
- Detect: `regex`            <- case-insensitive; `_?` covers both camelCase and snake_case

## Flow
Short chain from raw input to the screen.

## Files
| File | Role | Where | Note |
|---|---|---|---|
| `frontend/src/...` | compute | `functionName` | what this file does with it |

## Known differences      <- optional: differences the owner decided to keep. Intentional: do not fix.

## Inconsistencies        <- optional: places that calculate the same number differently (not decided yet)
```

Roles (comma-separate when a file has several):

| Role | Meaning |
|---|---|
| `compute` | the number is calculated / the data is created here |
| `define` | type, shape, default value, DB schema |
| `carry` | passes it along unchanged (API client, store, sync bus) |
| `use` | reads it to decide something (filter, sort, rank, classify) |
| `show` | displays it to the user |
| `unrelated` | the word matches but it is a different thing; Where is `—`, Note says what it is |

`Where` holds exact identifiers from that file in backticks; the test fails if one disappears.

## Keeping it current

- **The test says a file "uses this topic but is not in the map"**: you added a new use. Read
  what the file does with it and add the row the message shows. If it is a new `compute` row,
  first check the other `compute` rows of the topic — reuse one of them instead of writing the
  formula again, and if you must write it, use the same formula.
- **"is listed but no longer contains the topic" / "file does not exist"**: remove or fix the row.
- **"no longer contains \`symbol\`"**: a function was renamed or removed; update the Where cell.
- **You changed a formula**: update `Meaning`, the Note of that row, and every other `compute`
  row of the topic (or record the difference under `Inconsistencies`).
- **A new important number**: add `<id>.md` in this format and a row in the tables above.
- Never loosen a `Detect` pattern or mark a row `unrelated` just to make the test pass.
