import { describe, expect, it } from 'vitest';
import { createDefaultPatternLabConfig } from '../dashboard/patternLab/config';
import { buildResearchProfile } from '../dashboard/patternLab/profile';

const calModules = import.meta.glob('../dashboard/patternLab/calendar.ts', {
  eager: true,
}) as Record<string, Record<string, any>>;

describe('PL-05: anchored UTC expanding walk-forward calendar', () => {
  it('handles month-end clamping and leap years from origin without cumulative drift', () => {
    const mod = calModules['../dashboard/patternLab/calendar.ts'];
    expect(mod?.addUtcMonthsClamped).toBeTypeOf('function');

    const jan31_2024 = Date.UTC(2024, 0, 31, 12, 0, 0); // leap year
    const feb_2024 = new Date(mod!.addUtcMonthsClamped(jan31_2024, 1));
    expect(feb_2024.getUTCFullYear()).toBe(2024);
    expect(feb_2024.getUTCMonth()).toBe(1);
    expect(feb_2024.getUTCDate()).toBe(29);

    const mar_2024 = new Date(mod!.addUtcMonthsClamped(jan31_2024, 2));
    expect(mar_2024.getUTCFullYear()).toBe(2024);
    expect(mar_2024.getUTCMonth()).toBe(2);
    expect(mar_2024.getUTCDate()).toBe(31); // no drift to 29!

    const jan31_2025 = Date.UTC(2025, 0, 31, 12, 0, 0); // non-leap year
    const feb_2025 = new Date(mod!.addUtcMonthsClamped(jan31_2025, 1));
    expect(feb_2025.getUTCDate()).toBe(28);
  });

  it('builds 12 disjoint OOS steps for 48m, 2 steps + remainder for 19m, 1 for 15m, 2 for 18m, inner-only for 12m/14m, insufficient for 5m', () => {
    const mod = calModules['../dashboard/patternLab/calendar.ts'];
    expect(mod?.buildSchedule).toBeTypeOf('function');

    const profile = buildResearchProfile(createDefaultPatternLabConfig());
    const origin = Date.UTC(2024, 0, 1, 0, 0, 0);
    const at = (months: number) => mod!.addUtcMonthsClamped(origin, months);

    // 48 months -> 12 complete non-overlapping OOS steps
    const s48 = mod!.buildSchedule({ originMs: origin, researchEndMs: at(48), profile });
    expect(s48.status).toBe('sufficient_for_method');
    expect(s48.steps).toHaveLength(12);
    expect(s48.remainder).toBeNull();
    for (let i = 1; i < s48.steps.length; i += 1) {
      expect(s48.steps[i].discoveryStartMs).toBe(origin);
      expect(s48.steps[i].oosStartMs).toBe(s48.steps[i - 1].oosEndMs);
    }

    // 19 months -> 2 complete steps + partial month 19 remainder
    const s19 = mod!.buildSchedule({ originMs: origin, researchEndMs: at(19), profile });
    expect(s19.status).toBe('sufficient_for_method');
    expect(s19.steps).toHaveLength(2);
    expect(s19.steps[0].discoveryEndMs).toBe(at(9));
    expect(s19.steps[0].innerStartMs).toBe(at(9));
    expect(s19.steps[0].innerEndMs).toBe(at(12));
    expect(s19.steps[0].oosStartMs).toBe(at(12));
    expect(s19.steps[0].oosEndMs).toBe(at(15));
    expect(s19.steps[1].discoveryStartMs).toBe(origin);
    expect(s19.steps[1].discoveryEndMs).toBe(at(12));
    expect(s19.steps[1].innerStartMs).toBe(at(12));
    expect(s19.steps[1].oosStartMs).toBe(at(15));
    expect(s19.steps[1].oosEndMs).toBe(at(18));
    expect(s19.remainder).toEqual({ startMs: at(18), endMs: at(19) });

    // 18 months -> 2 complete steps, no remainder
    const s18 = mod!.buildSchedule({ originMs: origin, researchEndMs: at(18), profile });
    expect(s18.steps).toHaveLength(2);
    expect(s18.remainder).toBeNull();

    // 15 months -> 1 complete step
    const s15 = mod!.buildSchedule({ originMs: origin, researchEndMs: at(15), profile });
    expect(s15.steps).toHaveLength(1);
    expect(s15.status).toBe('single_oos_step');

    // 14 months -> no complete OOS step, inner-only today basket
    const s14 = mod!.buildSchedule({ originMs: origin, researchEndMs: at(14), profile });
    expect(s14.steps).toHaveLength(0);
    expect(s14.status).toBe('inner_only');
    expect(s14.todayWindow?.innerStartMs).toBe(at(11));
    expect(s14.todayWindow?.innerEndMs).toBe(at(14));

    // 12 months exact -> inner-only today basket
    const s12 = mod!.buildSchedule({ originMs: origin, researchEndMs: at(12), profile });
    expect(s12.steps).toHaveLength(0);
    expect(s12.status).toBe('inner_only');
    expect(s12.todayWindow?.discoveryStartMs).toBe(origin);
    expect(s12.todayWindow?.innerStartMs).toBe(at(9));
    expect(s12.todayWindow?.innerEndMs).toBe(at(12));

    // 5 months -> insufficient history
    const s5 = mod!.buildSchedule({ originMs: origin, researchEndMs: at(5), profile });
    expect(s5.steps).toHaveLength(0);
    expect(s5.todayWindow).toBeNull();
    expect(s5.status).toBe('insufficient_history');

    // Raw boundaries: purgeHours is NOT subtracted inside calendar
    expect(s19.steps[0].discoveryEndMs).toBe(s19.steps[0].innerStartMs);
    expect(s19.steps[0].innerEndMs).toBe(s19.steps[0].oosStartMs);
  });
});
