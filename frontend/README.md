# Name
### pro-charts-frontend

# Synopsis
Free open-source TradingView alternative powered by live MetaTrader 5 execution, Pine Script v6 engine, and multi-timeframe Forex Bar Replay.

# Description

# Example

# Install:
`npm install pro-charts-frontend`

# Test:
`npm test`

#License:
MIT

## PatternLab CLI

Run these commands from `Pro-Charts/frontend` after restarting the updated backend. The default API root is `http://127.0.0.1:8000`. Set `PROCHARTS_API_BASE` to change it.

```powershell
npm run patternlab:cli -- run --latest --symbol EURUSD --concurrency 2
npm run patternlab:cli -- run --run-id BACKTEST_ID --no-save
npm run --silent patternlab:cli -- list --run-id BACKTEST_ID --json
npm run patternlab:cli -- show --id LAB_ID
npm run patternlab:cli -- run --resume LAB_ID
```

Replace `BACKTEST_ID` and `LAB_ID` with the corresponding identifiers. Use `--json` with npm's `--silent` for machine-readable stdout. Progress goes to stderr. Saved jobs checkpoint completed steps. An interrupted job may still appear as running. Resume it only after the previous process has stopped.

The two caps are `--max-open-risk` and `--max-dd`. Each takes a positive number with `--max-open-risk-unit` or `--max-dd-unit` set to `pct` (default) or `usd`. A missing cap keeps results in preview mode. Optional money inputs are `--lot`, `--balance`, `--commission` and `--min-stop-pips`. Resume restores the saved settings and rejects conflicting changes. The final 20% can only be evaluated manually in the dashboard.
