import type { StoredRunSummary } from '../../backtest/backtestApi';
import { addUtcMonthsClamped } from './calendar';
import { createDefaultPatternLabConfig } from './config';
const months = createDefaultPatternLabConfig().calendar.anchorMonths;
export function runIssue(r: StoredRunSummary) {
  if (r.rawStatus !== 'completed' || r.meta?.partial === true ||
      (r.completedUntilMs ?? r.toMs) < r.toMs || (r.chunksDone ?? 0) < (r.chunksTotal ?? 0))
    return 'اجرای ناقص یا وضعیت نامشخص';
  if (!r.tradesCount) return 'بدون فرصت';
  if (r.fromMs + Math.round((r.toMs - r.fromMs) * 0.8) < addUtcMonthsClamped(r.fromMs, months))
    return 'کمتر از ' + months + ' ماه در بخش پژوهش';
  return '';
}

