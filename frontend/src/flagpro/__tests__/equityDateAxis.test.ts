import { describe, expect, it } from 'vitest';
import {
  buildEquityDateTicks,
  formatEquityAxisLabel,
  formatEquityDateTime,
  getEquityTimeSpan,
} from '../dashboard/equityDateAxis';

describe('equityDateAxis helpers', () => {
  it('formats UTC date-time and guards invalid timestamps', () => {
    const ts = Date.UTC(2026, 10, 28, 14, 35, 0); // 2026-11-28 14:35
    expect(formatEquityDateTime(ts)).toBe('2026-11-28 14:35');
    expect(formatEquityDateTime(0)).toBe('');
    expect(formatEquityDateTime(Number.NaN)).toBe('');
  });

  it('chooses intraday vs daily format cleanly based on total curve span', () => {
    const ts = Date.UTC(2026, 10, 28, 9, 15, 0);
    expect(formatEquityAxisLabel(ts, 12 * 3_600_000)).toBe('11-28 09:15');
    expect(formatEquityAxisLabel(ts, 10 * 86_400_000)).toBe('2026-11-28');
  });

  it('computes time span ignoring missing or zero timestamps', () => {
    const t1 = Date.UTC(2026, 9, 1, 8, 0, 0);
    const t2 = Date.UTC(2026, 10, 15, 16, 0, 0);
    const span = getEquityTimeSpan([
      { timestampMs: 0 },
      { timestampMs: t1 },
      { timestampMs: t2 },
    ]);
    expect(span.minTs).toBe(t1);
    expect(span.maxTs).toBe(t2);
    expect(span.spanMs).toBe(t2 - t1);
  });

  it('builds non-overlapping ticks across wide and narrow containers', () => {
    const start = Date.UTC(2026, 9, 1, 0, 0, 0);
    const points = Array.from({ length: 120 }, (_, i) => ({
      timestampMs: start + i * 8 * 3_600_000,
    }));

    const wideTicks = buildEquityDateTicks({
      points,
      padL: 54,
      plotW: 1100,
    });
    expect(wideTicks.length).toBeGreaterThanOrEqual(4);
    expect(wideTicks[0].index).toBe(0);
    expect(wideTicks[0].align).toBe('left');
    expect(wideTicks[0].label).toBe('2026-10-01');
    expect(wideTicks[wideTicks.length - 1].index).toBe(119);
    expect(wideTicks[wideTicks.length - 1].align).toBe('right');
    for (let i = 1; i < wideTicks.length; i++) {
      expect(wideTicks[i].x - wideTicks[i - 1].x).toBeGreaterThanOrEqual(105);
    }

    const narrowTicks = buildEquityDateTicks({
      points,
      padL: 54,
      plotW: 160,
    });
    expect(narrowTicks.length).toBe(2);
    expect(narrowTicks[0].align).toBe('left');
    expect(narrowTicks[1].align).toBe('right');
  });
});
