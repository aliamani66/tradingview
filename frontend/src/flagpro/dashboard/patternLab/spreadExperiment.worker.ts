import { runBacktestSync, unpackCandlesFromFloat64 } from '../../backtest/runner';
import { compareSpread, type SpreadExperiment } from './spreadExperiment';

self.onmessage = ({ data }: { data: SpreadExperiment }) => {
  const { input, spec, rules } = data;
  try {
    const m1 = unpackCandlesFromFloat64(data.candles);
    const result = compareSpread(input, rules, multiplier => {
      if (!m1.length || spec.fromMs !== input.originMs || spec.toMs !== input.cutoffMs ||
        m1.some(c => c.timestamp >= input.cutoffMs) || spec.runoffMs !== 0) return null;
      return runBacktestSync({ spec: { ...spec, spreadPips: spec.spreadPips * multiplier }, m1 }).trades;
    });
    self.postMessage({ result });
  } catch (error) { self.postMessage({ error: String(error) }); }
};
